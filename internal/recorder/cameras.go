package recorder

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

var cameraID = regexp.MustCompile("^[a-f0-9]{16}$")
var channelID = regexp.MustCompile("^[1-9][0-9]{0,3}0[12]$")
var streamPath = regexp.MustCompile("^/[A-Za-z0-9_./%?=&+~-]{1,512}$")

func integer(v any, lo, hi int) (int, error) {
	var n int
	switch x := v.(type) {
	case string:
		var e error
		n, e = strconv.Atoi(x)
		if e != nil {
			return 0, bad("Invalid integer.")
		}
	case float64:
		if math.Trunc(x) != x {
			return 0, bad("Invalid integer.")
		}
		n = int(x)
	case int:
		n = x
	default:
		return 0, bad("Invalid integer.")
	}
	if n < lo || n > hi {
		return 0, bad("Value outside allowed range.")
	}
	return n, nil
}
func motionDefaults() object {
	return object{"pre": 5, "post": 20, "sensitivity": 50, "masks": []any{}, "preview": false, "substream": ""}
}
func options(raw string, changes any) (object, error) {
	opts := motionDefaults()
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &opts); err != nil {
			return nil, err
		}
	}
	if changes != nil {
		m, ok := changes.(map[string]any)
		if !ok {
			return nil, bad("Invalid motion settings.")
		}
		for k, v := range m {
			if _, ok := opts[k]; !ok {
				return nil, bad("Unknown motion setting.")
			}
			opts[k] = v
		}
	}
	for _, f := range []struct {
		k      string
		lo, hi int
	}{{"pre", 0, 30}, {"post", 1, 120}, {"sensitivity", 1, 100}} {
		v, e := integer(opts[f.k], f.lo, f.hi)
		if e != nil {
			return nil, e
		}
		opts[f.k] = v
	}
	if _, ok := opts["preview"].(bool); !ok {
		return nil, bad("Invalid preview setting.")
	}
	p, ok := opts["substream"].(string)
	if !ok || !validPath(p) {
		return nil, bad("Invalid substream.")
	}
	masks, ok := opts["masks"].([]any)
	if !ok || len(masks) > 12 {
		return nil, bad("Invalid exclusion rectangles.")
	}
	for _, rect := range masks {
		coords, ok := rect.([]any)
		if !ok || len(coords) != 4 {
			return nil, bad("Invalid exclusion rectangle.")
		}
		var v [4]float64
		for i, c := range coords {
			f, ok := c.(float64)
			if !ok || f < 0 || f > 100 {
				return nil, bad("Invalid exclusion coordinates.")
			}
			v[i] = f
		}
		if v[0] >= v[2] || v[1] >= v[3] {
			return nil, bad("Invalid exclusion bounds.")
		}
	}
	return opts, nil
}
func validPath(s string) bool {
	return s == "" || (!strings.HasPrefix(s, "//") && streamPath.MatchString(s))
}
func (s *Server) inventory(w http.ResponseWriter, u *principal) error {
	rows, e := records(s.db, "SELECT id,name,mode,record,days,host,channel,username,port,stream_path,motion FROM cameras ORDER BY name,id")
	if e != nil {
		return e
	}
	out := []object{}
	for _, r := range rows {
		ident := str(r["id"])
		rights := u.rights[ident]
		if u.admin() {
			rights = allRights
		} else if len(rights) == 0 {
			continue
		}
		r["permissions"] = rights
		if u.admin() {
			o, e := options(str(r["motion"]), nil)
			if e != nil {
				return e
			}
			r["motion"] = o
		} else {
			for _, k := range []string{"days", "host", "channel", "username", "port", "stream_path", "motion"} {
				delete(r, k)
			}
		}
		out = append(out, r)
	}
	return respond(w, 200, out)
}
func (s *Server) saveCamera(w http.ResponseWriter, d object, u *principal) error {
	if !u.admin() {
		return denied
	}
	name, e := required(d["name"], 80)
	if e != nil {
		return e
	}
	username, e := required(d["username"], 80)
	if e != nil {
		return e
	}
	addr, e := netip.ParseAddr(str(d["host"]))
	if e != nil || !addr.Is4() || !addr.IsPrivate() {
		return bad("Enter a private LAN IPv4 address.")
	}
	channel := str(d["channel"])
	if !channelID.MatchString(channel) {
		return bad("Invalid camera channel.")
	}
	if _, ok := d["port"]; !ok {
		d["port"] = 554
	}
	if _, ok := d["days"]; !ok {
		d["days"] = 1
	}
	port, e := integer(d["port"], 1, 65535)
	if e != nil {
		return e
	}
	days, e := integer(d["days"], 1, 90)
	if e != nil {
		return e
	}
	path := str(d["stream_path"])
	if !validPath(path) {
		return bad("Invalid RTSP path.")
	}
	s.config.Lock()
	defer s.config.Unlock()
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	ident := str(d["id"])
	oldSecret, mode, raw := "", "off", "{}"
	if ident != "" {
		e = tx.QueryRow("SELECT password,mode,motion FROM cameras WHERE id=?", ident).Scan(&oldSecret, &mode, &raw)
		if errors.Is(e, sql.ErrNoRows) {
			return missing
		}
		if e != nil {
			return e
		}
	} else {
		var count int
		if e = tx.QueryRow("SELECT count(*) FROM cameras").Scan(&count); e != nil {
			return e
		}
		if count >= 10 {
			return bad("Ten cameras are already configured.")
		}
		ident = id()
	}
	var dup int
	if e = tx.QueryRow("SELECT count(*) FROM cameras WHERE host=? AND port=? AND channel=? AND stream_path=? AND id<>?", addr.String(), port, channel, path, ident).Scan(&dup); e != nil {
		return e
	}
	if dup > 0 {
		return bad("This camera stream is already configured.")
	}
	secret := str(d["password"])
	if secret == "" {
		secret = oldSecret
	}
	if secret == "" || len([]rune(secret)) > 256 {
		return bad("Enter the camera password.")
	}
	if v, ok := d["mode"]; ok {
		mode = str(v)
	} else if record, ok := d["record"]; ok {
		mode = "off"
		if record == true {
			mode = "continuous"
		}
	}
	if !slices.Contains([]string{"off", "continuous", "motion"}, mode) {
		return bad("Unknown recording mode.")
	}
	opts, e := options(raw, d["motion"])
	if e != nil {
		return e
	}
	_, e = tx.Exec(`INSERT INTO cameras(id,name,host,port,channel,username,password,record,days,stream_path,mode,motion)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,host=excluded.host,port=excluded.port,channel=excluded.channel,username=excluded.username,password=excluded.password,record=excluded.record,days=excluded.days,stream_path=excluded.stream_path,mode=excluded.mode,motion=excluded.motion`, ident, name, addr.String(), port, channel, username, secret, mode == "continuous", days, path, mode, encoded(opts))
	if e != nil {
		return e
	}
	if _, e = tx.Exec("INSERT INTO audit VALUES(?,?,?,?)", u.name, "camera.save", ident, unix(time.Now())); e != nil {
		return e
	}
	if e = s.mediaConfig(tx, mode == "motion"); e != nil {
		return e
	}
	if e = tx.Commit(); e != nil {
		tx.Rollback()
		s.mediaConfig(s.db, false)
		return e
	}
	if e = s.syncWorkers(""); e != nil {
		return e
	}
	return respond(w, 200, object{"id": ident})
}
func (s *Server) mediaConfig(q queryer, requireRAM bool) error {
	var key string
	if e := q.QueryRow("SELECT value FROM settings WHERE key='media_key'").Scan(&key); e != nil {
		return e
	}
	rows, e := records(q, "SELECT * FROM cameras")
	if e != nil {
		return e
	}
	paths := object{}
	needsRTSP := false
	for _, c := range rows {
		ident := str(c["id"])
		if !cameraID.MatchString(ident) {
			return errors.New("invalid stored camera ID")
		}
		path := str(c["stream_path"])
		if path == "" {
			path = "/Streaming/Channels/" + str(c["channel"])
		}
		source := fmt.Sprintf("rtsp://%s@%s:%d%s", url.UserPassword(str(c["username"]), str(c["password"])).String(), c["host"], c["port"], path)
		paths[ident] = object{"source": source, "rtspTransport": "tcp", "record": c["mode"] == "continuous", "recordFormat": "fmp4", "recordPath": filepath.Join(s.root, "recordings", "%path", "%Y-%m-%d_%H-%M-%S-%f%z"), "recordSegmentDuration": "10s", "recordDeleteAfter": fmt.Sprintf("%dh", c["days"].(int64)*24)}
		opts, _ := options(str(c["motion"]), nil)
		if low := str(opts["substream"]); low != "" {
			paths["preview-"+ident] = object{"source": streamURI(c, low), "sourceOnDemand": true, "rtspTransport": "tcp", "record": false}
		}
		if c["mode"] == "motion" {
			ram, e := s.stage(key)
			if e != nil {
				if !requireRAM {
					continue
				}
				return e
			}
			needsRTSP = true
			paths["buffer-"+ident] = object{"source": "rtsp://platform:" + key + "@127.0.0.1:8554/" + ident, "rtspTransport": "tcp", "record": true, "recordFormat": "fmp4", "recordPath": filepath.Join(ram, "%path", "%Y-%m-%d_%H-%M-%S-%f%z"), "recordSegmentDuration": "1s", "recordPartDuration": "250ms", "recordDeleteAfter": "2m"}
		}

	}
	cfg := object{"api": true, "apiAddress": "127.0.0.1:9997", "hls": true, "hlsAddress": "127.0.0.1:8888", "playback": true, "playbackAddress": "127.0.0.1:9996", "rtsp": false, "rtmp": false, "srt": false, "webrtc": false, "moq": false, "hlsVariant": "fmp4", "hlsAllowOrigins": []string{}, "playbackAllowOrigins": []string{}, "logLevel": "warn", "authInternalUsers": []object{{"user": "platform", "pass": key, "ips": []string{"127.0.0.1"}, "permissions": []object{{"action": "read"}, {"action": "playback"}, {"action": "api"}}}}, "paths": paths}
	if needsRTSP {
		cfg["rtsp"] = true
		cfg["rtspAddress"] = "127.0.0.1:8554"
		cfg["rtspTransports"] = []string{"tcp"}
	}
	b, e := json.MarshalIndent(cfg, "", "  ")
	if e != nil {
		return e
	}
	target := filepath.Join(s.root, "mediamtx.yml")
	old, _ := os.ReadFile(target)
	if bytes.Equal(old, b) {
		return nil
	}
	return writePrivate(target, b)
}
func (s *Server) ConfigureMedia() error {
	s.config.Lock()
	defer s.config.Unlock()
	return s.mediaConfig(s.db, false)
}
