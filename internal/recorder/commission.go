package recorder

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func cameraProfiles(ctx context.Context, c object) []string {
	j := motionJob{ctx: ctx, c: c}
	client := cameraHTTP(c, 3*time.Second)
	x, e := j.soap(client, "http://"+str(c["host"])+"/onvif/device_service", devNS+"/GetCapabilities", "<d:GetCapabilities><d:Category>Media</d:Category></d:GetCapabilities>", "")
	if e != nil {
		return nil
	}
	addr := x.find("Media").value("XAddr")
	profiles, e := j.soap(client, addr, mediaNS+"/GetProfiles", `<GetProfiles xmlns="`+mediaNS+`"/>`, "")
	if e != nil {
		return nil
	}
	var paths []string
	for i, p := range profiles.all("Profiles") {
		if i >= 16 || ctx.Err() != nil {
			break
		}
		x, e := j.soap(client, addr, mediaNS+"/GetStreamUri", `<GetStreamUri xmlns="`+mediaNS+`"><StreamSetup xmlns:t="http://www.onvif.org/ver10/schema"><t:Stream>RTP-Unicast</t:Stream><t:Transport><t:Protocol>RTSP</t:Protocol></t:Transport></StreamSetup><ProfileToken>`+esc(p.attr("token"))+`</ProfileToken></GetStreamUri>`, "")
		if e != nil {
			continue
		}
		u, e := url.Parse(x.value("Uri"))
		if e == nil && u.Scheme == "rtsp" && u.Hostname() == str(c["host"]) && u.Path != "" && validPath(u.RequestURI()) && (u.Port() == "" && number(c["port"]) == 554 || u.Port() == strconv.Itoa(int(number(c["port"])))) {
			paths = append(paths, u.RequestURI())
		}
	}
	return paths
}
func verifyFrame(ctx context.Context, c object, path string) bool {
	ctx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "concat", "-safe", "0", "-protocol_whitelist", "pipe,file,rtsp,tcp,udp,rtp", "-i", "pipe:0", "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1")
	uri := strings.ReplaceAll(streamURI(c, path), "'", "'\\''")
	cmd.Stdin = strings.NewReader("ffconcat version 1.0\nfile '" + uri + "'\noption rtsp_transport tcp\noption timeout 3500000\n")
	out, e := cmd.Output()
	return e == nil && len(out) == 1
}
func (s *Server) commission(w http.ResponseWriter, r *http.Request, c object) error {
	ctx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
	defer cancel()
	checks := []object{}
	add := func(name, state, detail string) {
		checks = append(checks, object{"name": name, "state": state, "detail": detail})
	}
	conn, e := (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(str(c["host"]), strconv.Itoa(int(number(c["port"])))))
	reachable := e == nil
	if reachable {
		conn.Close()
		add("RTSP reachability", "Pass", "Connection established.")
	} else {
		add("RTSP reachability", "Failed", "Check the LAN address, port and route.")
	}
	main := str(c["stream_path"])
	if main == "" {
		main = "/Streaming/Channels/" + str(c["channel"])
	}
	opts, _ := options(str(c["motion"]), nil)
	mainOK := reachable && verifyFrame(ctx, c, main)
	if mainOK {
		add("RTSP session", "Pass", "The configured login and path allowed video access.")
		add("Main stream", "Pass", "Decoded a video frame.")
	} else {
		add("RTSP session", "Unverified", "Check the account and selected profile.")
		add("Main stream", "Failed", "Verify the stream path, codec and login.")
	}
	sub := str(opts["substream"])
	if sub == "" {
		add("Configured substream", "Skipped", "No explicit substream path.")
	} else if reachable && verifyFrame(ctx, c, sub) {
		add("Configured substream", "Pass", "Decoded a video frame.")
	} else {
		add("Configured substream", "Failed", "Verify the secondary profile.")
	}
	profileCtx, done := context.WithTimeout(ctx, 5*time.Second)
	profiles := cameraProfiles(profileCtx, c)
	done()
	if len(profiles) == 0 {
		add("ONVIF profiles", "Unavailable", "Use a manual RTSP path.")
	} else {
		add("ONVIF profiles", "Pass", "Select a returned path to edit the draft.")
	}
	ident := str(c["id"])
	var last string
	if s.reads.QueryRow("SELECT value FROM settings WHERE key=?", "last-motion-"+ident).Scan(&last) == nil {
		add("Motion observation", "Historical", "Last observed "+time.Unix(int64(number(last)), 0).Format(time.RFC3339))
	} else {
		add("Motion observation", "Unverified", "Start Test saved detector and move through the scene.")
	}
	stamp := ""
	res, e := s.media(ctx, "9996", "/list?path="+ident, "")
	if e == nil {
		var spans []struct{ Start string }
		if res.StatusCode == 200 && json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&spans) == nil && len(spans) > 0 {
			stamp = spans[len(spans)-1].Start
		}
		res.Body.Close()
	}
	if e != nil || res.StatusCode >= 500 {
		add("Playable archive", "Unavailable", "Check the media service.")
	} else if stamp == "" {
		add("Playable archive", "Skipped", "No retained interval was reported.")
	} else if _, e = s.archiveThumb(ctx, ident, stamp); e == nil {
		add("Existing archive", "Pass", "Reopened a frame from the latest interval.")
	} else {
		add("Playable archive", "Failed", "Check archive access and media service health.")
	}
	return respond(w, 200, object{"checks": checks, "profiles": profiles, "recording": stamp})
}
func (s *Server) archiveThumb(ctx context.Context, ident, stamp string) ([]byte, error) {
	if _, e := time.Parse(time.RFC3339Nano, stamp); e != nil {
		return nil, bad("Choose an archive timestamp.")
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	res, e := s.media(ctx, "9996", "/get?"+url.Values{"path": {ident}, "start": {stamp}, "duration": {"2"}, "format": {"mp4"}}.Encode(), "")
	if e != nil {
		return nil, e
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, missing
	}
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "mov", "-i", "pipe:0", "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=240:-2", "-threads", "1", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1")
	cmd.Stdin = io.LimitReader(res.Body, 12<<20)
	out, e := cmd.Output()
	if e != nil || len(out) == 0 {
		return nil, missing
	}
	return out, nil
}

// A technician explicitly requests this volatile test. It never changes archive policy.
func commissioningClip(ctx context.Context, c object) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	path := str(c["stream_path"])
	if path == "" {
		path = "/Streaming/Channels/" + str(c["channel"])
	}
	uri := strings.ReplaceAll(streamURI(c, path), "'", "'\\''")
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "concat", "-safe", "0", "-protocol_whitelist", "pipe,file,rtsp,tcp,udp,rtp", "-i", "pipe:0", "-t", "5", "-map", "0:v:0", "-an", "-c:v", "copy", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1")
	cmd.Stdin = strings.NewReader("ffconcat version 1.0\nfile '" + uri + "'\noption rtsp_transport tcp\noption timeout 3500000\n")
	pipe, e := cmd.StdoutPipe()
	if e != nil {
		return nil, e
	}
	if e = cmd.Start(); e != nil {
		return nil, e
	}
	const limit = 12 << 20
	data, e := io.ReadAll(io.LimitReader(pipe, limit+1))
	if e != nil || len(data) > limit {
		cancel()
	}
	if err := cmd.Wait(); err != nil || e != nil || len(data) == 0 || len(data) > limit {
		return nil, bad("Could not capture test video. Verify the main stream and codec.")
	}
	return data, nil
}
