package recorder

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	httpdigest "github.com/icholy/digest"
)

var mediaName = regexp.MustCompile(`^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.(?:m3u8|mp4|m4s|ts|js|css)$`)
var byteRange = regexp.MustCompile(`^bytes=[0-9]*-[0-9]*$`)
var cameraTransport = &http.Transport{Proxy: nil, IdleConnTimeout: 30 * time.Second}

func cameraHTTP(c object, timeout time.Duration) *http.Client {
	return &http.Client{Timeout: timeout, Transport: &httpdigest.Transport{Username: str(c["username"]), Password: str(c["password"]), Transport: cameraTransport}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}
func snapshot(ctx context.Context, c object) ([]byte, error) {
	req, e := http.NewRequestWithContext(ctx, "GET", "http://"+str(c["host"])+"/ISAPI/Streaming/channels/"+str(c["channel"])+"/picture", nil)
	if e != nil {
		return nil, e
	}
	resp, e := cameraHTTP(c, 4*time.Second).Do(req)
	if e != nil {
		return nil, problem{503, "Snapshot unavailable."}
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, problem{502, fmt.Sprintf("Camera returned HTTP %d.", resp.StatusCode)}
	}
	b, e := io.ReadAll(io.LimitReader(resp.Body, 8<<20+1))
	if e != nil || len(b) < 4 || len(b) > 8<<20 || b[0] != 255 || b[1] != 216 || b[len(b)-2] != 255 || b[len(b)-1] != 217 {
		return nil, problem{502, "Invalid camera snapshot."}
	}
	return b, nil
}
func (s *Server) media(ctx context.Context, port, path, rangeHeader string) (*http.Response, error) {
	var key string
	if e := s.reads.QueryRow("SELECT value FROM settings WHERE key='media_key'").Scan(&key); e != nil {
		return nil, e
	}
	get := func(path string) (*http.Response, error) {
		req, e := http.NewRequestWithContext(ctx, "GET", "http://127.0.0.1:"+port+path, nil)
		if e != nil {
			return nil, e
		}
		req.SetBasicAuth("platform", key)
		if byteRange.MatchString(rangeHeader) {
			req.Header.Set("Range", rangeHeader)
		}
		return s.mediaClient.Do(req)
	}
	res, e := get(path)
	if e != nil {
		return nil, problem{503, "Media service unavailable."}
	}
	if res.StatusCode == 302 && port == "8888" {
		loc, e := url.Parse(res.Header.Get("Location"))
		original, _ := url.Parse(path)
		if e == nil && loc.Scheme == "" && loc.Host == "" && loc.Fragment == "" && loc.Path == original.Path && strings.HasSuffix(loc.Path, "/index.m3u8") && loc.Query().Has("cookieCheck") {
			res.Body.Close()
			res, e = get(loc.RequestURI())
			if e != nil {
				return nil, problem{503, "Media service unavailable."}
			}
		}
	}
	return res, nil
}
func (s *Server) cameraRoute(w http.ResponseWriter, r *http.Request, u *principal) error {
	path := strings.SplitN(strings.TrimPrefix(r.URL.Path, "/api/cameras/"), "/", 3)
	if len(path) < 2 || !cameraID.MatchString(path[0]) {
		return missing
	}
	ident, action := path[0], path[1]
	rights := u.rights[ident]
	if !u.admin() && len(rights) == 0 {
		return missing
	}
	needed := map[string]string{"test-recording": "admin", "commission": "admin", "thumbnail": "playback", "grid-live": "live", "live": "live", "snapshot": "live", "status": "live", "playback": "playback", "recordings": "playback", "motion-history": "playback", "clip": "export", "test": "admin", "detector-test": "admin"}
	right, exists := needed[action]
	if !exists || len(path) > 2 && action != "live" && action != "grid-live" {
		return missing
	}
	if !u.admin() && !(u.role == "operator" && action == "test") && !slices.Contains(rights, right) {
		return denied
	}
	if (r.Method == "POST") != (action == "test" || action == "detector-test" || action == "commission" || action == "test-recording") {
		return problem{405, "Unsupported method."}
	}
	cams, e := records(s.db, "SELECT * FROM cameras WHERE id=?", ident)
	if e != nil {
		return e
	}
	if len(cams) == 0 {
		return missing
	}
	c := cams[0]
	port, upstream := "9996", ""
	switch action {
	case "commission", "thumbnail", "test-recording":
		select {
		case s.analytics <- struct{}{}:
			defer func() { <-s.analytics }()
		case <-r.Context().Done():
			return r.Context().Err()
		}
		if action == "test-recording" {
			clip, e := commissioningClip(r.Context(), c)
			if e != nil {
				return e
			}
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Cache-Control", "no-store")
			_, e = w.Write(clip)
			return e
		}
		if action == "commission" {
			return s.commission(w, r, c)
		}
		b, e := s.archiveThumb(r.Context(), ident, r.URL.Query().Get("start"))
		if e != nil {
			return e
		}
		w.Header().Set("Content-Type", "image/jpeg")
		_, e = w.Write(b)
		return e
	case "snapshot":
		b, e := snapshot(r.Context(), c)
		if e != nil {
			return e
		}
		w.Header().Set("Content-Type", "image/jpeg")
		_, e = w.Write(b)
		return e
	case "test":
		report := object{"rtsp": "Unreachable", "snapshot": "Unavailable"}
		conn, e := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", c["host"], c["port"]), 3*time.Second)
		if e == nil {
			conn.Close()
			report["rtsp"] = "TCP connection established"
		}
		if _, e = snapshot(r.Context(), c); e == nil {
			report["snapshot"] = "Authenticated JPEG received"
		}
		return respond(w, 200, report)
	case "detector-test":
		if e = s.syncWorkers(ident); e != nil {
			return e
		}
		return respond(w, 200, object{"ok": true})
	case "motion-history":
		end := float64(time.Now().Unix())
		q := r.URL.Query()
		if q.Has("end") {
			end, e = strconv.ParseFloat(q.Get("end"), 64)
			if e != nil {
				return bad("Invalid time.")
			}
		}
		start := end - 86400
		if q.Has("start") {
			start, e = strconv.ParseFloat(q.Get("start"), 64)
			if e != nil {
				return bad("Invalid time.")
			}
		}
		if !(end-start > 0 && end-start <= 86400) {
			return bad("Choose up to one day.")
		}
		rows, e := records(s.db, "SELECT kind,start,end FROM motion_log WHERE camera=? AND end>=? AND start<=? ORDER BY start", ident, start, end)
		if e != nil {
			return e
		}
		var seconds float64
		for _, row := range rows {
			if row["kind"] == "preview" {
				seconds += max(0, math.Min(end, row["end"].(float64))-math.Max(start, row["start"].(float64)))
			}
		}
		return respond(w, 200, object{"intervals": rows, "projectedSeconds": seconds})
	case "status":
		source := "Media service unreachable"
		ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
		defer cancel()
		resp, e := s.media(ctx, "9997", "/v3/paths/get/"+ident, "")
		if e == nil {
			defer resp.Body.Close()
			var state struct {
				Online *bool
				Ready  bool
			}
			if resp.StatusCode == 200 && json.NewDecoder(resp.Body).Decode(&state) == nil {
				source = "Waiting for camera"
				if state.Online != nil {
					state.Ready = *state.Online
				}
				if state.Ready {
					source = "Receiving"
				}
			} else {
				source = "Camera path unavailable"
			}
		}
		s.workerMu.Lock()
		j := s.jobs[ident]
		s.workerMu.Unlock()
		if j != nil {
			j.mu.RLock()
			v := object{"source": source, "record": c["record"] == int64(1)}
			for k, val := range j.state {
				v[k] = val
			}
			j.mu.RUnlock()
			return respond(w, 200, v)
		}
		last := latest(s.root, ident)
		activity := "Recording off"
		if c["mode"] == "continuous" {
			activity = "Recording stopped"
			if last != nil && float64(time.Now().Unix())-*last < 12 {
				activity = "Recording continuous"
			}
		}
		return respond(w, 200, object{"source": source, "record": c["record"] == int64(1), "activity": activity, "detector": "Detector inactive", "lastWrite": last})
	case "recordings":
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		resp, e := s.media(ctx, port, "/list?path="+ident, "")
		if e != nil {
			return e
		}
		defer resp.Body.Close()
		_, fileErr := os.Stat(filepath.Join(s.root, "recordings", ident))
		if resp.StatusCode == 404 || resp.StatusCode == 400 && os.IsNotExist(fileErr) {
			return respond(w, 200, []object{})
		}
		if resp.StatusCode != 200 {
			return problem{502, "Recording list unavailable."}
		}
		var rows []struct {
			Start    string  `json:"start"`
			Duration float64 `json:"duration"`
		}
		if e = json.NewDecoder(resp.Body).Decode(&rows); e != nil {
			return e
		}
		if rows == nil {
			return respond(w, 200, []object{})
		}
		return respond(w, 200, rows)
	case "clip", "playback":
		q := r.URL.Query()
		stamp := q.Get("start")
		if _, e = time.Parse(time.RFC3339Nano, stamp); e != nil {
			return bad("Choose a timestamp with a timezone.")
		}
		duration, e := strconv.ParseFloat(q.Get("duration"), 64)
		if e != nil || !(duration > 0 && duration <= 3600) || (action == "playback" && duration > 60) {
			return bad("Invalid clip duration.")
		}
		upstream = "/get?" + url.Values{"path": {ident}, "start": {stamp}, "duration": {q.Get("duration")}, "format": {"mp4"}}.Encode()
	case "live", "grid-live":
		if action == "grid-live" {
			opts, _ := options(str(c["motion"]), nil)
			if str(opts["substream"]) != "" {
				ident = "preview-" + ident
			}
		}
		if len(path) != 3 || path[2] != "" && !mediaName.MatchString(path[2]) {
			return missing
		}
		port = "8888"
		upstream = "/" + ident + "/" + path[2]
		if r.URL.RawQuery != "" {
			upstream += "?" + r.URL.RawQuery
		}
	}
	resp, e := s.media(r.Context(), port, upstream, r.Header.Get("Range"))
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 && resp.StatusCode != 206 {
		return problem{502, "Requested footage unavailable."}
	}
	for _, key := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"} {
		if v := resp.Header.Get(key); v != "" {
			w.Header().Set(key, v)
		}
	}
	w.WriteHeader(resp.StatusCode)
	io.Copy(w, resp.Body)
	return nil
}
func latest(root, ident string) *float64 {
	entries, e := os.ReadDir(filepath.Join(root, "recordings", ident))
	if e != nil {
		return nil
	}
	for i := len(entries) - 1; i >= 0; i-- {
		if strings.HasSuffix(entries[i].Name(), ".mp4") {
			if info, e := entries[i].Info(); e == nil {
				v := float64(info.ModTime().UnixMilli()) / 1000
				return &v
			}
		}
	}
	return nil
}
