package recorder

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"syscall"
	"time"
)

type observationState struct {
	State          string
	Seen, LastGood float64
}

func (s *Server) observe(camera, kind, state string, now float64) error {
	key := camera + "/" + kind
	s.healthMu.Lock()
	defer s.healthMu.Unlock()
	old := s.observations[key]
	value := old
	value.State = state
	value.Seen = now
	if state == "ok" {
		value.LastGood = now
	}
	if old.State != state {
		tx, e := s.db.Begin()
		if e != nil {
			return e
		}
		defer tx.Rollback()
		if state == "ok" || state == "disabled" {
			_, e = tx.Exec("UPDATE faults SET ended=? WHERE camera=? AND kind=? AND ended IS NULL", now, camera, kind)
		} else {
			_, e = tx.Exec("INSERT OR IGNORE INTO faults(id,camera,kind,started,detail) VALUES(?,?,?,?,?)", id(), camera, kind, now, state)
			if e == nil {
				_, e = tx.Exec("UPDATE faults SET detail=? WHERE camera=? AND kind=? AND ended IS NULL", state, camera, kind)
			}
		}
		if e != nil {
			return e
		}
		if e = tx.Commit(); e != nil {
			return e
		}
	}
	s.observations[key] = value
	return nil
}
func diskLevel(pct float64, previous string) string {
	switch {
	case pct <= 5 || previous == "critical" && pct < 8:
		return "critical"
	case pct <= 10 || previous != "ok" && previous != "" && pct < 15:
		return "warning"
	default:
		return "ok"
	}
}
func (s *Server) collectHealth(ctx context.Context) {
	now := unix(time.Now())
	var fs syscall.Statfs_t
	if syscall.Statfs(s.root, &fs) == nil && fs.Blocks > 0 {
		s.healthMu.Lock()
		old := s.observations["/Storage capacity"].State
		s.healthMu.Unlock()
		if old == "" {
			s.reads.QueryRow("SELECT detail FROM faults WHERE camera='' AND kind='Storage capacity' AND ended IS NULL").Scan(&old)
		}
		s.observe("", "Storage capacity", diskLevel(100*float64(fs.Bavail)/float64(fs.Blocks), old), now)
	}
	cams, e := records(s.reads, "SELECT id,mode FROM cameras")
	if e != nil {
		return
	}
	bounded, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	resp, e := s.media(bounded, "9997", "/v3/paths/list?itemsPerPage=100", "")
	online := map[string]bool{}
	known := false
	if e == nil {
		var paths struct {
			Items []struct {
				Name   string
				Ready  bool
				Online *bool
			}
		}
		if resp.StatusCode == 200 && json.NewDecoder(resp.Body).Decode(&paths) == nil {
			known = true
			for _, p := range paths.Items {
				on := p.Ready
				if p.Online != nil {
					on = *p.Online
				}
				online[p.Name] = on
			}
		}
		resp.Body.Close()
	}
	for _, c := range cams {
		camera := str(c["id"])
		mode := str(c["mode"])
		source := "unknown"
		if known {
			source = "offline"
			if online[camera] {
				source = "ok"
			}
		}
		s.observe(camera, "Camera ingest", source, now)
		detector, buffer, writes := "disabled", "disabled", "disabled"
		s.workerMu.Lock()
		j := s.jobs[camera]
		s.workerMu.Unlock()
		if mode == "continuous" {
			writes = "no recent archive write"
			if last := latest(s.root, camera); last != nil && now-*last < 20 {
				writes = "ok"
			}
		}
		if mode == "motion" {
			buffer = "unknown"
			writes = "unknown"
			detector = "unknown"
		}
		if j != nil {
			j.mu.RLock()
			activity := str(j.state["activity"])
			det := str(j.state["detector"])
			lastBuf := number(j.state["bufferTime"])
			j.mu.RUnlock()
			if det == "Detector unavailable" {
				detector = "no detector frames or events"
			} else if det != "" && det != "Starting detector" {
				detector = "ok"
			}
			if mode == "motion" && activity != "" {
				buffer = "ok"
				if now-lastBuf > 8 {
					buffer = "no recent buffer segment"
				}
				writes = "ok"
				if activity == "Recording buffer or storage unavailable" {
					writes = "storage operation failed"
				}
			}
		}
		s.observe(camera, "Motion detector", detector, now)
		s.observe(camera, "Motion buffer", buffer, now)
		s.observe(camera, "Archive writes", writes, now)
	}
}
func (s *Server) faults(w http.ResponseWriter, r *http.Request, u *principal, d object) error {
	if r.Method == "POST" {
		if !u.admin() {
			return denied
		}
		_, e := s.db.Exec("UPDATE faults SET ack=?,ack_time=? WHERE id=? AND ack IS NULL", u.name, unix(time.Now()), str(d["id"]))
		if e != nil {
			return e
		}
		return respond(w, 200, object{})
	}
	rows, e := records(s.reads, "SELECT f.*,c.name FROM faults f LEFT JOIN cameras c ON c.id=f.camera ORDER BY f.ended IS NULL DESC,f.started DESC LIMIT 500")
	if e != nil {
		return e
	}
	out := []object{}
	for _, row := range rows {
		ident := str(row["camera"])
		if u.admin() || slices.Contains(u.rights[ident], "playback") {
			out = append(out, row)
		}
	}
	return respond(w, 200, out)
}
