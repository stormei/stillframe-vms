package recorder

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// This exercises real recording and decoding with isolated ports, a synthetic
// publisher and a temporary staging directory standing in for the RAM mount.
func TestMotionArchiveIntegration(t *testing.T) {
	if os.Getenv("STILLFRAME_TEST_MEDIA") != "1" {
		t.Skip("set STILLFRAME_TEST_MEDIA=1 to run the synthetic MediaMTX/FFmpeg integration")
	}
	s, e := New(t.TempDir(), "localhost:7080")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	stage := t.TempDir()
	s.ram, e = os.Open(stage)
	if e != nil {
		t.Fatal(e)
	}
	const ident = "aabbccddeeff0011"
	f := apiFixture{T: t, s: s}
	f.tkn = f.call("/api/setup", object{"name": "owner", "password": "fixture-password"}, 200).Result().Cookies()[0]
	opts := object{"pre": 2, "post": 2, "sensitivity": 90}
	_, e = s.db.Exec("INSERT INTO cameras(id,name,host,port,channel,username,password,record,days,stream_path,mode,motion) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", ident, "Synthetic", "127.0.0.1", 554, "101", "platform", "unused", 0, 1, "", "motion", encoded(opts))
	if e != nil {
		t.Fatal(e)
	}
	if e = s.ConfigureMedia(); e != nil {
		t.Fatal(e)
	}
	b, e := os.ReadFile(filepath.Join(s.root, "mediamtx.yml"))
	if e != nil {
		t.Fatal(e)
	}
	var config object
	if e = json.Unmarshal(b, &config); e != nil {
		t.Fatal(e)
	}
	ports := map[string]string{}
	var listeners []net.Listener
	for k, v := range map[string]string{"apiAddress": "9997", "rtspAddress": "8554", "playbackAddress": "9996", "hlsAddress": "8888"} {
		ln, e := net.Listen("tcp4", "127.0.0.1:0")
		if e != nil {
			t.Fatal(e)
		}
		listeners = append(listeners, ln)
		config[k] = ln.Addr().String()
		ports[v] = ln.Addr().String()
	}
	for _, ln := range listeners {
		ln.Close()
	}
	paths := config["paths"].(map[string]any)
	main := paths[ident].(map[string]any)
	main["source"] = "publisher"
	delete(main, "rtspTransport")
	file, e := filepath.Abs("../../fixtures/motion-pattern.mp4")
	if e != nil {
		t.Fatal(e)
	}
	main["alwaysAvailable"] = true
	main["alwaysAvailableFile"] = file
	var key string
	if e = s.db.QueryRow("SELECT value FROM settings WHERE key='media_key'").Scan(&key); e != nil {
		t.Fatal(e)
	}
	buffer := paths["buffer-"+ident].(map[string]any)
	buffer["source"] = "rtsp://platform:" + key + "@" + ports["8554"] + "/" + ident
	configPath := filepath.Join(s.root, "synthetic.yml")
	if e = writePrivate(configPath, []byte(encoded(config))); e != nil {
		t.Fatal(e)
	}
	cmd := exec.Command("mediamtx", configPath)
	if e = cmd.Start(); e != nil {
		t.Fatal(e)
	}
	defer func() { cmd.Process.Signal(os.Interrupt); cmd.Wait() }()
	dial := net.Dialer{Timeout: time.Second}
	s.mediaClient.Transport = &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		_, p, _ := net.SplitHostPort(address)
		return dial.DialContext(ctx, network, ports[p])
	}}
	// No ONVIF or Hikvision requests leave this fixture.
	fake := httptest.NewServer(http.NotFoundHandler())
	defer fake.Close()
	fakeURL, _ := url.Parse(fake.URL)
	oldTransport := cameraTransport
	cameraTransport = &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		return dial.DialContext(ctx, network, fakeURL.Host)
	}}
	defer func() { cameraTransport.CloseIdleConnections(); cameraTransport = oldTransport }()
	_, rtspPort, _ := net.SplitHostPort(ports["8554"])
	port, _ := strconv.Atoi(rtspPort)
	if _, e = s.db.Exec("UPDATE cameras SET stream_path=?,password=?,port=? WHERE id=?", "/"+ident, key, port, ident); e != nil {
		t.Fatal(e)
	}
	if e = s.syncWorkers(""); e != nil {
		t.Fatal(e)
	}
	j := s.jobs[ident]
	defer func() { j.cancel(); <-j.done }()
	deadline := time.Now().Add(70 * time.Second)
	prefix := "/api/cameras/" + ident
	var clip []byte
	var exportStart string
	for time.Now().Before(deadline) {
		time.Sleep(600 * time.Millisecond)
		req := httptest.NewRequest("GET", "http://"+s.authority+prefix+"/recordings", nil)
		req.AddCookie(f.tkn)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, req)
		if w.Code != 200 {
			continue
		}
		var spans []struct {
			Start    string
			Duration float64
		}
		if e = json.Unmarshal(w.Body.Bytes(), &spans); e != nil {
			t.Fatal(e)
		}
		j.mu.RLock()
		last := number(j.state["lastMotion"])
		lead := number(j.state["actualLead"])
		j.mu.RUnlock()
		if last == 0 || lead <= 0 || unix(time.Now())-last < 4 {
			continue
		}
		for _, span := range spans {
			if span.Duration < 5 {
				continue
			}
			query := "?" + url.Values{"start": {span.Start}, "duration": {fmt.Sprint(span.Duration)}}.Encode()
			exportStart = span.Start
			clip = f.call(prefix+"/clip"+query, nil, 200).Body.Bytes()
			f.call(prefix+"/playback"+query, nil, 200)
			break
		}
		if len(clip) > 0 {
			break
		}
	}
	if len(clip) == 0 {
		j.mu.RLock()
		defer j.mu.RUnlock()
		t.Fatalf("no completed motion clip with lead-in; status %v", j.state)
	}
	if img := f.call(prefix+"/thumbnail?start="+url.QueryEscape(exportStart), nil, 200).Body.Bytes(); !bytes.HasPrefix(img, []byte{0xff, 0xd8}) {
		t.Fatal("invalid JPEG preview")
	}
	start, err := time.Parse(time.RFC3339Nano, exportStart)
	if err != nil {
		t.Fatal(err)
	}
	job := field(f.call("/api/exports", object{"start": start.Add(-time.Second), "end": start.Add(4 * time.Second), "cameras": []string{ident}}, 202), "id")
	s.exportWG.Wait()
	payload := f.call("/api/exports/"+job, nil, 200).Body.Bytes()
	archive, err := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		t.Fatal(err)
	}
	var manifest struct{ Coverage []evidencePart }
	manifestFile, err := archive.Open("manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	err = json.NewDecoder(manifestFile).Decode(&manifest)
	manifestFile.Close()
	if err != nil {
		t.Fatal(err)
	}
	var mediaFiles int
	for _, part := range manifest.Coverage {
		if part.Gap {
			continue
		}
		file, err := archive.Open(part.File)
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(file)
		file.Close()
		if err != nil || fmt.Sprintf("%x", sha256.Sum256(b)) != part.SHA256 {
			t.Fatal("packaged checksum mismatch")
		}
		decode := exec.Command("ffmpeg", "-v", "error", "-i", "pipe:0", "-map", "0:v:0", "-f", "null", "-")
		decode.Stdin = bytes.NewReader(b)
		if err := decode.Run(); err != nil {
			t.Fatal(err)
		}
		mediaFiles++
	}
	if mediaFiles == 0 {
		t.Fatal("no playable files in evidence")
	}
	temporary := f.call(prefix+"/test-recording", object{}, 200).Body.Bytes()
	verify := exec.Command("ffmpeg", "-v", "error", "-i", "pipe:0", "-map", "0:v:0", "-frames:v", "1", "-f", "null", "-")
	verify.Stdin = bytes.NewReader(temporary)
	if err := verify.Run(); err != nil {
		t.Fatal("commissioning capture is unplayable", err)
	}
	playlist := f.call(prefix+"/live/index.m3u8", nil, 200).Body.Bytes()
	if !bytes.HasPrefix(playlist, []byte("#EXTM3U")) {
		t.Fatal("invalid live HLS playlist")
	}
	decode := exec.Command("ffmpeg", "-v", "error", "-i", "pipe:0", "-map", "0:v:0", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1")
	decode.Stdin = bytes.NewReader(clip)
	frames, e := decode.Output()
	if e != nil {
		t.Fatal(e)
	}
	phases := []bool{}
	for i := 0; i+256 <= len(frames); i += 256 {
		bright := false
		for _, b := range frames[i : i+256] {
			bright = bright || b > 140
		}
		phases = append(phases, bright)
	}
	moving := false
	for _, v := range phases {
		moving = moving || v
	}
	if len(phases) == 0 || phases[0] || !moving || phases[len(phases)-1] {
		t.Fatalf("decoded clip lacks quiet/moving/quiet phases (%d frames): %v", len(phases), phases)
	}
	t.Logf("reopened motion export and decoded %d frames", len(phases))
}
