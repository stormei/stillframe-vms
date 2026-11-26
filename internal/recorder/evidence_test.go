package recorder

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// All media traffic goes to one isolated server. The middle camera has a gap.
func TestEvidenceAcrossClockChangeAndRevocation(t *testing.T) {
	s, e := New(t.TempDir(), "localhost:7080")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	owner := apiFixture{T: t, s: s}
	owner.tkn = owner.call("/api/setup", object{"name": "owner", "password": "fixture-password"}, 200).Result().Cookies()[0]
	ids := []string{"1111111111111111", "2222222222222222", "3333333333333333"}
	grants := object{}
	for _, id := range ids {
		if _, e = s.db.Exec("INSERT INTO cameras(id,name) VALUES(?,?)", id, id); e != nil {
			t.Fatal(e)
		}
		grants[id] = []string{"playback", "export"}
	}
	user := object{"name": "reviewer", "password": "fixture-password", "role": "viewer", "permissions": grants, "groups": []string{}}
	owner.call("/api/users", user, 201)
	viewer := apiFixture{T: t, s: s}
	viewer.tkn = viewer.call("/api/login", user, 200).Result().Cookies()[0]
	start := "2026-10-25T02:59:58+02:00"
	end := "2026-10-25T02:00:03+01:00"
	clip, e := os.ReadFile("../../fixtures/motion-pattern.mp4")
	if e != nil {
		t.Fatal(e)
	}
	waiting, resume := make(chan struct{}, 1), make(chan struct{}, 1)
	var pause atomic.Bool
	media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/list" {
			if r.URL.Query().Get("path") == ids[1] {
				http.NotFound(w, r)
				return
			}
			json.NewEncoder(w).Encode([]object{{"start": start, "duration": 5}})
			return
		}
		if pause.Load() {
			select {
			case waiting <- struct{}{}:
			default:
			}
			select {
			case <-resume:
			case <-r.Context().Done():
				return
			}
		}
		w.Write(clip)
	}))
	defer media.Close()
	s.mediaClient.Transport = &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, media.Listener.Addr().String())
	}}
	request := object{"cameras": ids, "start": start, "end": end}
	submit := func() string { return field(viewer.call("/api/exports", request, 202), "id") }
	job := submit()
	s.exportWG.Wait()
	payload := viewer.call("/api/exports/"+job, nil, 200).Body.Bytes()
	viewer.call("/api/exports/"+job, nil, 200)
	z, e := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if e != nil {
		t.Fatal(e)
	}
	f, e := z.Open("manifest.json")
	if e != nil {
		t.Fatal(e)
	}
	var m struct{ Coverage []evidencePart }
	e = json.NewDecoder(f).Decode(&m)
	f.Close()
	if e != nil || len(m.Coverage) != 3 || !m.Coverage[1].Gap || m.Coverage[1].End.Sub(m.Coverage[1].Start) != 5*time.Second {
		t.Fatalf("invalid gap: %v", m)
	}
	pause.Store(true)
	interrupted := submit()
	select {
	case <-waiting:
	case <-time.After(3 * time.Second):
		t.Fatal("export did not start")
	}
	if _, e = s.db.Exec("UPDATE users SET permissions='{}' WHERE name='reviewer'"); e != nil {
		t.Fatal(e)
	}
	resume <- struct{}{}
	s.exportWG.Wait()
	viewer.call("/api/exports/"+job, nil, 403)
	var state string
	if e = s.reads.QueryRow("SELECT state FROM exports WHERE id=?", interrupted).Scan(&state); e != nil || state != "failed" {
		t.Fatal("revoked export published", e, state)
	}
	if !strings.Contains(owner.call("/api/audit", nil, 200).Body.String(), job) {
		t.Fatal("audit lost export identity")
	}
}
