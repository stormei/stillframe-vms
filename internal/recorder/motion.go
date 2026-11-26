package recorder

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"math"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type motionJob struct {
	s                *Server
	c, opts          object
	ident, signature string
	ctx              context.Context
	cancel           context.CancelFunc
	done             chan struct{}
	events           chan observation
	mu               sync.RWMutex
	state            object
	until            time.Time
}
type observation struct {
	source                          string
	motion, held, clear, disconnect bool
}

func escapeUser(user, password string) string { return url.UserPassword(user, password).String() }
func unix(t time.Time) float64                { return float64(t.UnixMicro()) / 1e6 }
func wait(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}
func (s *Server) StartWorkers() {
	s.workerMu.Lock()
	if s.stopWorkers != nil {
		s.workerMu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.stopWorkers = cancel
	s.workersDone = make(chan struct{})
	s.workerMu.Unlock()
	go func() {
		defer close(s.workersDone)
		var key string
		if s.reads.QueryRow("SELECT value FROM settings WHERE key='media_key'").Scan(&key) == nil {
			s.ramMu.Lock()
			if s.ram == nil {
				s.ram, _ = openRAM(s.root, key, false)
			}
			s.ramMu.Unlock()
		}
		var cleaned time.Time
		for {
			s.ConfigureMedia()
			s.expireStaging()
			s.syncWorkers("")
			s.collectHealth(ctx)
			if time.Since(cleaned) >= time.Hour {
				s.prune()
				cleaned = time.Now()
			}
			if !wait(ctx, 5*time.Second) {
				return
			}
		}
	}()
}
func (s *Server) syncWorkers(test string) error {
	s.workerMu.Lock()
	defer s.workerMu.Unlock()
	cams, e := records(s.db, "SELECT * FROM cameras")
	if e != nil {
		return e
	}
	for _, c := range cams {
		ident := str(c["id"])
		opts, e := options(str(c["motion"]), nil)
		if e != nil {
			return e
		}
		monitor := c["mode"] == "motion" || c["mode"] == "continuous" && opts["preview"] == true
		signature := encoded(c)
		job := s.jobs[ident]
		until := time.Time{}
		if job != nil {
			until = job.until
		}
		if test == ident {
			until = time.Now().Add(90 * time.Second)
		}
		needed := monitor || time.Now().Before(until)
		if job != nil && (job.signature != signature || !needed) {
			job.cancel()
			<-job.done
			delete(s.jobs, ident)
			job = nil
		}
		if needed && job == nil {
			ctx, cancel := context.WithCancel(context.Background())
			job = &motionJob{s: s, c: c, opts: opts, ident: ident, signature: signature, ctx: ctx, cancel: cancel, done: make(chan struct{}), events: make(chan observation, 64), state: object{"detector": "Starting detector", "activity": "Checking recording"}}
			s.jobs[ident] = job
			go job.run()
		}
		if job != nil {
			job.until = until
		}
	}
	return nil
}

// Retire native segments left behind after a camera leaves Motion mode.
func (s *Server) expireStaging() {
	s.ramMu.Lock()
	defer s.ramMu.Unlock()
	if !validRAM(s.ram) {
		return
	}
	cams, e := records(s.reads, "SELECT id FROM cameras WHERE mode!='motion'")
	if e != nil {
		return
	}
	for _, c := range cams {
		ident := str(c["id"])
		if !cameraID.MatchString(ident) {
			continue
		}
		folder := filepath.Join(s.ram.Name(), "buffer-"+ident)
		entries, _ := os.ReadDir(folder)
		for _, f := range entries {
			if !f.Type().IsRegular() || !strings.HasSuffix(f.Name(), ".mp4") {
				continue
			}
			if _, e := segmentTime(f.Name()); e != nil {
				continue
			}
			if i, e := f.Info(); e == nil && time.Since(i.ModTime()) > 2*time.Minute {
				os.Remove(filepath.Join(folder, f.Name()))
			}
		}
	}
}
func (s *Server) prune() {
	rows, e := records(s.db, "SELECT id,days,mode FROM cameras")
	if e != nil {
		return
	}
	for _, c := range rows {
		ident := str(c["id"])
		if !cameraID.MatchString(ident) {
			continue
		}
		cut := unix(time.Now()) - number(c["days"])*86400
		tx, e := s.db.Begin()
		if e != nil {
			return
		}
		_, e = tx.Exec("DELETE FROM motion_log WHERE camera=? AND end<=?", ident, cut)
		if e == nil {
			_, e = tx.Exec("UPDATE motion_log SET start=? WHERE camera=? AND start<?", cut, ident, cut)
		}
		if e != nil {
			tx.Rollback()
		} else {
			tx.Commit()
		}
		folder := filepath.Join(s.root, "recordings", ident)
		files, _ := filepath.Glob(filepath.Join(folder, ".motion-*"))
		for _, f := range files {
			if info, e := os.Stat(f); e == nil && time.Since(info.ModTime()) > time.Hour {
				os.Remove(f)
			}
		}
	}
}
func (j *motionJob) send(e observation) {
	select {
	case j.events <- e:
	case <-j.ctx.Done():
	}
}
func (j *motionJob) decode(path, source string) {
	ctx, cancel := context.WithCancel(j.ctx)
	defer cancel()
	uri := streamURI(j.c, path)
	cmd := exec.CommandContext(ctx, "ffmpeg", "-loglevel", "error", "-f", "concat", "-safe", "0", "-probesize", "32768", "-analyzeduration", "100000", "-threads", "1", "-protocol_whitelist", "pipe,file,rtsp,tcp,udp,rtp", "-i", "pipe:0", "-an", "-vf", "fps=3,scale=96:54", "-threads", "1", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1")
	cmd.Stdin = strings.NewReader("ffconcat version 1.0\nfile '" + strings.ReplaceAll(uri, "'", "'\\''") + "'\noption rtsp_transport tcp\noption analyzeduration 100000\noption probesize 32768\noption timeout 4000000\n")
	pipe, e := cmd.StdoutPipe()
	if e != nil {
		return
	}
	if cmd.Start() != nil {
		return
	}
	defer func() { cancel(); cmd.Wait() }()
	timer := time.AfterFunc(12*time.Second, cancel)
	defer timer.Stop()
	pixels := []int{}
	for y := 0; y < 54; y++ {
		for x := 0; x < 96; x++ {
			included := true
			px, py := (float64(x)+.5)*100/96, (float64(y)+.5)*100/54
			for _, r := range j.opts["masks"].([]any) {
				v := r.([]any)
				if px >= number(v[0]) && px < number(v[2]) && py >= number(v[1]) && py < number(v[3]) {
					included = false
					break
				}
			}
			if included {
				pixels = append(pixels, y*96+x)
			}
		}
	}
	threshold := max(2, int(math.Round(float64(len(pixels))*(101-number(j.opts["sensitivity"]))/1500)))
	a, b := make([]byte, 96*54), make([]byte, 96*54)
	first := true
	for {
		if _, e = io.ReadFull(pipe, b); e != nil {
			return
		}
		timer.Reset(8 * time.Second)
		changed := 0
		if !first {
			for _, i := range pixels {
				delta := int(a[i]) - int(b[i])
				if delta >= 18 || delta <= -18 {
					changed++
				}
			}
		}
		j.send(observation{source: source, motion: changed >= threshold})
		a, b = b, a
		first = false
	}
}
func (j *motionJob) localReader() {
	main := str(j.c["stream_path"])
	if main == "" {
		main = "/Streaming/Channels/" + str(j.c["channel"])
	}
	low := str(j.opts["substream"])
	if low == "" {
		low = main
		if j.c["stream_path"] == "" {
			low = main[:len(main)-1] + "2"
		}
	}
	for j.ctx.Err() == nil {
		if low != main {
			j.decode(low, "Local · substream")
		}
		if j.ctx.Err() == nil {
			j.decode(main, "Local · main stream")
		}
		if !wait(j.ctx, 3*time.Second) {
			return
		}
	}
}
func extend(db *sql.DB, ident, kind string, a, b, last float64) error {
	tx, e := db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var lo, hi sql.NullFloat64
	if e = tx.QueryRow("SELECT MIN(start),MAX(end) FROM motion_log WHERE camera=? AND kind=? AND end>=? AND start<=?", ident, kind, a, b).Scan(&lo, &hi); e != nil {
		return e
	}
	if lo.Valid {
		if _, e = tx.Exec("DELETE FROM motion_log WHERE camera=? AND kind=? AND end>=? AND start<=?", ident, kind, a, b); e != nil {
			return e
		}
		a = min(a, lo.Float64)
		b = max(b, hi.Float64)
	}
	if _, e = tx.Exec("INSERT INTO motion_log VALUES(?,?,?,?)", ident, kind, a, b); e != nil {
		return e
	}
	if (kind == "motion" || kind == "preview") && last > 0 {
		if _, e = tx.Exec("INSERT OR REPLACE INTO settings VALUES(?,?)", "map-motion-"+ident, last); e != nil {
			return e
		}
	}
	if last > 0 {
		if _, e = tx.Exec("INSERT OR REPLACE INTO settings VALUES(?,?)", "last-motion-"+ident, last); e != nil {
			return e
		}
	}
	return tx.Commit()
}
func (j *motionJob) harvest(now, first float64, promoted map[string]segment) (buffer, saved, lead float64, err error) {
	j.s.ramMu.Lock()
	defer j.s.ramMu.Unlock()
	if !validRAM(j.s.ram) {
		err = os.ErrInvalid
		return
	}
	folder := filepath.Join(j.s.ram.Name(), "buffer-"+j.ident)
	windows, e := records(j.s.reads, "SELECT start,end FROM motion_log WHERE camera=? AND kind='motion' AND end>=? AND start<=?", j.ident, now-130, now+120)
	if e != nil {
		err = e
		return
	}
	files, e := os.ReadDir(folder)
	if os.IsNotExist(e) {
		return
	}
	if e != nil {
		err = e
		return
	}
	for _, entry := range files {
		name := entry.Name()
		if !strings.HasSuffix(name, ".mp4") || !entry.Type().IsRegular() {
			continue
		}
		t, e := segmentTime(name)
		if e != nil {
			continue
		}
		f, e := os.Open(filepath.Join(folder, name))
		if e != nil {
			continue
		}
		seg, ok := inspectSegment(f, unix(t))
		if !ok {
			// A finalized movie header with damaged fragments is a recording gap.
			if seg.end > seg.start {
				for _, w := range windows {
					if seg.start < number(w["end"]) && seg.end > number(w["start"]) {
						err = os.ErrInvalid
						break
					}
				}
			}
			f.Close()
			continue
		}
		buffer = max(buffer, seg.end)
		for _, w := range windows {
			if _, exists := promoted[name]; exists {
				break
			}
			if seg.start < number(w["end"]) && seg.end > number(w["start"]) {
				e = publishSegment(f, filepath.Join(j.s.root, "recordings", j.ident, name))
				if e != nil {
					f.Close()
					err = e
					return
				}
				promoted[name] = seg
				saved = now
				break
			}
		}
		f.Close()
		if seg.end < now-number(j.opts["pre"])-6 {
			os.Remove(filepath.Join(folder, name))
		}
	}
	var seq []segment
	for name, s := range promoted {
		seq = append(seq, s)
		if s.end < now-number(j.opts["pre"])-12 {
			delete(promoted, name)
		}
	}
	sort.Slice(seq, func(a, b int) bool { return seq[a].start < seq[b].start })
	var previous segment
	var earliest float64
	for _, s := range seq {
		if previous.stream != s.stream || previous.seq+1 != s.seq {
			earliest = s.start
		}
		if s.start <= first && first < s.end {
			lead = first - earliest
		}
		previous = s
	}
	return
}
func (j *motionJob) run() {
	defer close(j.done)
	var readers sync.WaitGroup
	for _, fn := range []func(){j.localReader, j.hikReader, j.onvifReader} {
		readers.Add(1)
		go func(f func()) { defer readers.Done(); f() }(fn)
	}
	defer readers.Wait()
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	pre, post := number(j.opts["pre"]), number(j.opts["post"])
	mode := str(j.c["mode"])
	monitor := mode == "motion" || mode == "continuous" && j.opts["preview"] == true
	var last, first, saved, lead, local, buffer, healthStart float64
	if l := latest(j.s.root, j.ident); l != nil {
		saved = *l
	}
	var lastText string
	if j.s.db.QueryRow("SELECT value FROM settings WHERE key=?", "last-motion-"+j.ident).Scan(&lastText) == nil {
		last = number(lastText)
	}
	localName := "Local"
	native := map[string]float64{}
	held := false
	promoted := map[string]segment{}
	health := ""
	sourceState := "source unknown"
	var check time.Time
	defer func() {
		if health != "" {
			extend(j.s.db, j.ident, health, healthStart, unix(time.Now()), 0)
		}
	}()
	verify := func(now float64) string {
		for _, s := range []string{"Camera · ONVIF", "Camera · Hikvision"} {
			ttl := 9.
			if strings.HasSuffix(s, "Hikvision") {
				ttl = 38
			}
			if now-native[s] < ttl {
				return s
			}
		}
		return ""
	}
	trigger := func(now float64) error {
		if first == 0 || now-last > post {
			first, lead = now, 0
		}
		last = now
		if monitor {
			kind := "preview"
			if mode == "motion" {
				kind = "motion"
			}
			return extend(j.s.db, j.ident, kind, now-pre, now+post, now)
		}
		_, e := j.s.db.Exec("INSERT OR REPLACE INTO settings VALUES(?,?)", "last-motion-"+j.ident, now)
		return e
	}
	var storageError bool
	for {
		select {
		case <-j.ctx.Done():
			return
		case obs := <-j.events:
			now := unix(time.Now())
			isNative := strings.HasPrefix(obs.source, "Camera")
			if obs.disconnect {
				delete(native, obs.source)
				if obs.source == "Camera · ONVIF" {
					held = false
				}
				continue
			}
			if isNative {
				if obs.motion || native[obs.source] != 0 {
					native[obs.source] = now
				}
				if obs.held {
					held = true
				}
				if obs.clear {
					held = false
				}
			} else {
				local, localName = now, obs.source
			}
			if obs.motion && (isNative || verify(now) == "") {
				storageError = trigger(now) != nil
			}
		case t := <-ticker.C:
			now := unix(t)
			if held && now-native["Camera · ONVIF"] < 9 && now-last >= .5 {
				storageError = trigger(now) != nil
			}
			detector := verify(now)
			if detector == "" {
				detector = "Detector unavailable"
				if now-local < 8 {
					detector = localName
				}
			}
			activity := "Recording off"
			state := "monitored"
			if time.Since(check) >= 4*time.Second {
				check = t
				sourceState = "source unknown"
				ctx, cancel := context.WithTimeout(j.ctx, 4*time.Second)
				resp, e := j.s.media(ctx, "9997", "/v3/paths/get/"+j.ident, "")
				if e == nil {
					var v struct {
						Online *bool
						Ready  bool
					}
					if resp.StatusCode == 200 && json.NewDecoder(resp.Body).Decode(&v) == nil {
						if v.Online != nil {
							v.Ready = *v.Online
						}
						sourceState = "monitored"
						if !v.Ready {
							sourceState = "camera outage"
						}
					}
					resp.Body.Close()
				}
				cancel()
			}
			if mode == "motion" {
				b, s, l, e := j.harvest(now, first, promoted)
				buffer = max(buffer, b)
				saved = max(saved, s)
				lead = max(lead, l)
				switch {
				case e != nil || storageError:
					activity = "Recording buffer or storage unavailable"
					state = "recorder outage"
				case now-buffer > 8:
					activity = "Waiting for recording buffer"
					state = "recorder outage"
				case now <= last+post:
					activity = "Recording motion"
					if saved < first {
						activity = "Motion · saving segment"
					}
				case detector == "Detector unavailable":
					activity = "Recording stopped"
				default:
					activity = "Armed · waiting for motion"
				}
			}
			if mode == "continuous" {
				if l := latest(j.s.root, j.ident); l != nil {
					saved = *l
				}
				activity = "Recording continuous"
				if now-saved > 12 {
					activity = "Recording stopped"
					state = "recorder outage"
				}
			}
			if detector == "Detector unavailable" {
				state = "detector outage"
			}
			if sourceState != "monitored" {
				state = sourceState
			}
			if monitor {
				if health != "" && (health != state || now-healthStart >= 10) {
					if extend(j.s.db, j.ident, health, healthStart, now, 0) == nil {
						healthStart = now
					}
				}
				if health == "" {
					healthStart = now
				}
				health = state
			}
			v := object{"bufferTime": buffer, "activity": activity, "detector": detector}
			if last > 0 {
				v["lastMotion"] = last
			}
			if saved > 0 {
				v["lastWrite"] = saved
			}
			if lead > 0 {
				v["actualLead"] = lead
			}
			j.mu.Lock()
			j.state = v
			j.mu.Unlock()
		}
	}
}
