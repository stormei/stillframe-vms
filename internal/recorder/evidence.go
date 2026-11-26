package recorder

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type exportPlan struct {
	Cameras    []string
	Start, End time.Time
}
type evidencePart struct {
	Camera, Name, File, SHA256 string
	Start, End                 time.Time
	OffsetSeconds              float64
	Gap                        bool
}

func (s *Server) exportPermit(token string, ids []string) error {
	u, e := s.session(token)
	if e != nil {
		return e
	}
	if u == nil {
		return denied
	}
	for _, c := range ids {
		if !u.admin() && !slices.Contains(u.rights[c], "export") {
			return denied
		}
	}
	return nil
}
func (s *Server) evidence(w http.ResponseWriter, r *http.Request, u *principal, d object, token string) error {
	tail := strings.TrimPrefix(r.URL.Path, "/api/exports")
	dir := filepath.Join(s.root, "exports")
	if tail == "" && r.Method == "GET" {
		rows, e := records(s.reads, "SELECT id,state,progress,cameras,created,start,end FROM exports WHERE owner=? ORDER BY created DESC LIMIT 30", u.name)
		if e != nil {
			return e
		}
		out := []object{}
		for _, row := range rows {
			var ids []string
			if json.Unmarshal([]byte(str(row["cameras"])), &ids) == nil && s.exportPermit(token, ids) == nil {
				row["cameras"] = ids
				out = append(out, row)
			}
		}
		return respond(w, 200, out)
	}
	if tail != "" {
		ident := strings.TrimPrefix(tail, "/")
		if !cameraID.MatchString(ident) {
			return missing
		}
		var raw, state string
		if e := s.reads.QueryRow("SELECT cameras,state FROM exports WHERE id=? AND owner=?", ident, u.name).Scan(&raw, &state); e != nil {
			return missing
		}
		var ids []string
		if e := json.Unmarshal([]byte(raw), &ids); e != nil {
			return e
		}
		if e := s.exportPermit(token, ids); e != nil {
			return e
		}
		if r.Method == "POST" {
			s.exportMu.Lock()
			cancel := s.exports[ident]
			if cancel != nil {
				cancel()
			}
			s.exportMu.Unlock()
			return respond(w, 200, object{"cancelled": cancel != nil})
		}
		if state != "ready" {
			return bad("Package is unavailable.")
		}
		f, e := os.Open(filepath.Join(dir, ident+".zip"))
		if e != nil {
			return missing
		}
		defer f.Close()
		if _, e = s.db.Exec("INSERT INTO audit VALUES(?,?,?,?)", u.name, "export.download", ident, unix(time.Now())); e != nil {
			return e
		}
		w.Header().Set("Content-Disposition", "attachment; filename=stillframe-"+ident+".zip")
		http.ServeContent(w, r, "evidence.zip", time.Time{}, f)
		return nil
	}
	list, ok := d["cameras"].([]any)
	if !ok || len(list) < 1 || len(list) > 10 {
		return bad("Choose 1–10 cameras.")
	}
	p := exportPlan{}
	for _, v := range list {
		ident := str(v)
		if !cameraID.MatchString(ident) || slices.Contains(p.Cameras, ident) {
			return bad("Invalid camera selection.")
		}
		p.Cameras = append(p.Cameras, ident)
	}
	var e error
	p.Start, e = time.Parse(time.RFC3339Nano, str(d["start"]))
	if e != nil {
		return bad("Invalid start.")
	}
	p.End, e = time.Parse(time.RFC3339Nano, str(d["end"]))
	if e != nil || !p.End.After(p.Start) || p.End.Sub(p.Start) > time.Hour {
		return bad("Select a range up to one hour.")
	}
	if e = s.exportPermit(token, p.Cameras); e != nil {
		return e
	}
	for _, camera := range p.Cameras {
		var exists bool
		if e = s.reads.QueryRow("SELECT EXISTS(SELECT 1 FROM cameras WHERE id=?)", camera).Scan(&exists); e != nil {
			return e
		}
		if !exists {
			return missing
		}
	}
	s.exportMu.Lock()
	defer s.exportMu.Unlock()
	if len(s.exports) > 0 {
		return problem{409, "Another export is running."}
	}
	if e = os.MkdirAll(dir, 0700); e != nil {
		return e
	}
	// Retain up to four completed packages and at most one in-progress package.
	rows, e := records(s.reads, "SELECT id FROM exports WHERE state='ready' ORDER BY created DESC LIMIT -1 OFFSET 3")
	if e != nil {
		return e
	}
	for _, row := range rows {
		old := str(row["id"])
		if e = os.Remove(filepath.Join(dir, old+".zip")); e != nil && !os.IsNotExist(e) {
			return e
		}
		if _, e = s.db.Exec("UPDATE exports SET state='expired' WHERE id=?", old); e != nil {
			return e
		}
	}
	ident := id()
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if _, e = tx.Exec("INSERT INTO exports(id,owner,cameras,state,progress,created,start,end) VALUES(?,?,?,'running',0,?,?,?)", ident, u.name, encoded(p.Cameras), unix(time.Now()), p.Start.Format(time.RFC3339Nano), p.End.Format(time.RFC3339Nano)); e != nil {
		return e
	}
	if _, e = tx.Exec("INSERT INTO audit VALUES(?,?,?,?)", u.name, "export.create", ident, unix(time.Now())); e != nil {
		return e
	}
	if e = tx.Commit(); e != nil {
		return e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	s.exports[ident] = cancel
	s.exportWG.Add(1)
	go func() {
		defer s.exportWG.Done()
		defer cancel()
		e := s.buildEvidence(ctx, dir, ident, token, p)
		state := "ready"
		if e != nil {
			state = "failed"
			if ctx.Err() == context.Canceled {
				state = "cancelled"
			}
		}
		s.db.Exec("UPDATE exports SET state=? WHERE id=?", state, ident)
		s.db.Exec("INSERT INTO audit VALUES(?,?,?,?)", u.name, "export."+state, ident, unix(time.Now()))
		s.exportMu.Lock()
		delete(s.exports, ident)
		s.exportMu.Unlock()
	}()
	return respond(w, 202, object{"id": ident})
}
func (s *Server) buildEvidence(ctx context.Context, dir, ident, token string, p exportPlan) error {
	f, e := os.CreateTemp(dir, ".partial-")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	defer f.Close()
	z := zip.NewWriter(f)
	parts := []evidencePart{}
	remaining := int64(512 << 20)
	for i, c := range p.Cameras {
		if e = s.exportPermit(token, p.Cameras); e != nil {
			return e
		}
		var name string
		if e = s.reads.QueryRow("SELECT name FROM cameras WHERE id=?", c).Scan(&name); e != nil {
			return e
		}
		resp, e := s.media(ctx, "9996", "/list?path="+c, "")
		if e != nil {
			return e
		}
		var spans []struct {
			Start    time.Time
			Duration float64
		}
		if resp.StatusCode == 200 {
			e = json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&spans)
		} else if _, statErr := os.Stat(filepath.Join(s.root, "recordings", c)); resp.StatusCode != 404 && !(resp.StatusCode == 400 && os.IsNotExist(statErr)) {
			e = errors.New("recording inventory unavailable")
		}
		resp.Body.Close()
		if e != nil {
			return e
		}
		cursor := p.Start
		for k, span := range spans {
			if e = s.exportPermit(token, p.Cameras); e != nil {
				return e
			}
			start := span.Start
			if start.Before(cursor) {
				start = cursor
			}
			end := span.Start.Add(time.Duration(span.Duration * float64(time.Second)))
			if end.After(p.End) {
				end = p.End
			}
			if !end.After(start) {
				continue
			}
			if start.After(cursor) {
				parts = append(parts, evidencePart{Camera: c, Name: name, Start: cursor, End: start, Gap: true})
			}
			stamp := start.Format(time.RFC3339Nano)
			q := url.Values{"path": {c}, "start": {stamp}, "duration": {fmt.Sprintf("%.6f", end.Sub(start).Seconds())}, "format": {"mp4"}}
			res, e := s.media(ctx, "9996", "/get?"+q.Encode(), "")
			if e != nil {
				return e
			}
			if res.StatusCode != 200 {
				res.Body.Close()
				return errors.New("clip unavailable")
			}
			filename := fmt.Sprintf("%s/%04d.mp4", c, k)
			w, e := z.CreateHeader(&zip.FileHeader{Name: filename, Method: zip.Store})
			if e != nil {
				res.Body.Close()
				return e
			}
			h := sha256.New()
			n, e := io.Copy(io.MultiWriter(w, h), io.LimitReader(res.Body, remaining+1))
			res.Body.Close()
			if e != nil {
				return e
			}
			remaining -= n
			if remaining < 0 || n == 0 {
				return errors.New("package size outside allowed range")
			}
			parts = append(parts, evidencePart{Camera: c, Name: name, Start: start, End: end, File: filename, SHA256: hex.EncodeToString(h.Sum(nil))})
			cursor = end
		}
		if cursor.Before(p.End) {
			parts = append(parts, evidencePart{Camera: c, Name: name, Start: cursor, End: p.End, Gap: true})
		}
		s.db.Exec("UPDATE exports SET progress=? WHERE id=?", 100*(i+1)/len(p.Cameras), ident)
	}
	for i := range parts {
		parts[i].OffsetSeconds = parts[i].Start.Sub(p.Start).Seconds()
	}
	w, e := z.Create("manifest.json")
	if e != nil {
		return e
	}
	if e = json.NewEncoder(w).Encode(object{"version": 1, "requested": p, "coverage": parts, "integrity": "SHA-256 verifies the packaged file bytes. Coverage times are recorder archive intervals."}); e != nil {
		return e
	}
	if e = z.Close(); e != nil {
		return e
	}
	if e = f.Sync(); e != nil {
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	if e = ctx.Err(); e != nil {
		return e
	}
	if e = s.exportPermit(token, p.Cameras); e != nil {
		return e
	}
	return os.Rename(f.Name(), filepath.Join(dir, ident+".zip"))
}
