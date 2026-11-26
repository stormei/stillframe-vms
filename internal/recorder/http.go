package recorder

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"stillframe.local/vms/web"
)

type Server struct {
	healthMu     sync.Mutex
	observations map[string]observationState
	analytics    chan struct{}
	exportMu     sync.Mutex
	exports      map[string]context.CancelFunc
	exportWG     sync.WaitGroup
	reads        *sql.DB
	db           *sql.DB
	root         string
	authority    string
	lanAuthority string
	auth         sync.Mutex
	failures     map[string][]time.Time
	mediaClient  *http.Client
	config       sync.Mutex
	discovery    sync.Mutex
	ramMu        sync.Mutex
	ram          *os.File
	workerMu     sync.Mutex
	jobs         map[string]*motionJob
	stopWorkers  context.CancelFunc
	workersDone  chan struct{}
}

func New(root, authority string) (*Server, error) {
	var lanAuthority string
	if configured := os.Getenv("STILLFRAME_LAN_IP"); configured != "" {
		ip, err := netip.ParseAddr(configured)
		if err != nil || !ip.Is4() || !(ip.IsPrivate() || ip.IsLoopback()) {
			return nil, errors.New("STILLFRAME_LAN_IP must be a private or loopback IPv4 address")
		}
		_, port, err := net.SplitHostPort(authority)
		if err != nil {
			return nil, err
		}
		lanAuthority = net.JoinHostPort(ip.String(), port)
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	db, err := openStore(root)
	if err != nil {
		return nil, err
	}
	readURL := url.URL{Scheme: "file", Path: filepath.Join(root, "platform.sqlite"), RawQuery: "mode=ro&_busy_timeout=10000"}
	reads, err := sql.Open("sqlite3", readURL.String())
	if err != nil {
		db.Close()
		return nil, err
	}
	partials, _ := filepath.Glob(filepath.Join(root, "exports", ".partial-*"))
	for _, partial := range partials {
		os.Remove(partial)
	}
	packages, _ := filepath.Glob(filepath.Join(root, "exports", "*.zip"))
	for _, file := range packages {
		ident := strings.TrimSuffix(filepath.Base(file), ".zip")
		if !cameraID.MatchString(ident) {
			continue
		}
		var ready bool
		if err := reads.QueryRow("SELECT EXISTS(SELECT 1 FROM exports WHERE id=? AND state='ready')", ident).Scan(&ready); err == nil && !ready {
			os.Remove(file)
		}
	}
	return &Server{analytics: make(chan struct{}, 2), observations: map[string]observationState{}, exports: map[string]context.CancelFunc{}, reads: reads, jobs: map[string]*motionJob{}, db: db, root: root, authority: authority, lanAuthority: lanAuthority, failures: map[string][]time.Time{}, mediaClient: &http.Client{Transport: &http.Transport{Proxy: nil, ResponseHeaderTimeout: 8 * time.Second}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (s *Server) Close() error {
	s.exportMu.Lock()
	for _, cancel := range s.exports {
		cancel()
	}
	s.exportMu.Unlock()
	s.exportWG.Wait()
	if s.stopWorkers != nil {
		s.stopWorkers()
		<-s.workersDone
	}
	s.workerMu.Lock()
	for _, j := range s.jobs {
		j.cancel()
		<-j.done
	}
	s.workerMu.Unlock()
	if s.ram != nil {
		s.ram.Close()
	}
	s.mediaClient.CloseIdleConnections()
	s.reads.Close()
	return s.db.Close()
}

type problem struct {
	status  int
	message string
}

func (p problem) Error() string { return p.message }
func bad(s string) error        { return problem{400, s} }

var denied = problem{403, "Permission required."}
var missing = problem{404, "Camera unavailable."}

func respond(w http.ResponseWriter, status int, v any) error {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	return json.NewEncoder(w).Encode(v)
}

var assets = map[string]string{
	"/gridstack-all.js": "static/platform/vendor/gridstack/gridstack-all.js", "/gridstack.min.css": "static/platform/vendor/gridstack/gridstack.min.css", "/": "static/platform/index.html", "/platform.js": "static/platform/platform.js", "/platform.css": "static/platform/platform.css", "/review": "static/platform/review-page.html", "/review.js": "src/review.js", "/suite-ui.js": "static/platform/suite-ui.js", "/inter.css": "static/platform/inter.css", "/theme.css": "static/platform/theme.css", "/review.css": "src/style.css", "/review.html": "src/view.html", "/workbench.webm": "static/workbench.webm"}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	if err := s.route(w, r); err != nil {
		p := problem{500, "Recorder operation failed."}
		errors.As(err, &p)
		respond(w, p.status, object{"error": p.message})
	}
}
func (s *Server) route(w http.ResponseWriter, r *http.Request) error {
	if (s.lanAuthority == "" || r.Host != s.lanAuthority) && r.Host != s.authority && r.Host != strings.Replace(s.authority, "127.0.0.1:", "localhost:", 1) {
		return denied
	}
	post := r.Method == "POST"
	if !post && r.Method != "GET" {
		return problem{405, "Unsupported method."}
	}
	path := r.URL.Path
	if asset, ok := assets[path]; ok && !post {
		file, e := web.Files.Open(asset)
		if e != nil {
			return e
		}
		defer file.Close()
		http.ServeContent(w, r, asset, time.Time{}, file.(io.ReadSeeker))
		return nil
	}
	var data object
	if post {
		origin := r.Header.Get("Origin")
		kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if (origin != "" && origin != "http://"+r.Host) || kind != "application/json" {
			return denied
		}
		limit := int64(16384)
		if path == "/api/dashboards" {
			limit = 128 << 10
		}
		if path == "/api/map" {
			c, err := r.Cookie("stillframe")
			if err != nil {
				return denied
			}
			editor, err := s.session(c.Value)
			if err != nil {
				return err
			}
			if editor == nil || !editor.admin() {
				return denied
			}
			limit = 8 << 20
		}
		b, e := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
		if e != nil || json.Unmarshal(b, &data) != nil || data == nil {
			return bad("Invalid JSON request.")
		}
	}
	sessionToken := ""
	if c, e := r.Cookie("stillframe"); e == nil {
		sessionToken = c.Value
	}
	if post && (path == "/api/setup" || path == "/api/login") {
		return s.login(w, data, path == "/api/setup")
	}
	if post && path == "/api/logout" {
		_, e := s.db.Exec("DELETE FROM sessions WHERE token=?", digest(sessionToken))
		if e != nil {
			return e
		}
		cookie(w, "", -1)
		return respond(w, 200, object{})
	}
	u, err := s.session(sessionToken)
	if err != nil {
		return err
	}
	if !post && path == "/api/ready" {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := s.reads.PingContext(ctx); err != nil {
			return problem{503, "Metadata unavailable."}
		}
		response, e := s.media(ctx, "9997", "/v3/paths/list?itemsPerPage=1", "")
		if e != nil {
			return problem{503, "Media unavailable."}
		}
		response.Body.Close()
		if response.StatusCode != 200 {
			return problem{503, "Media unavailable."}
		}
		return respond(w, 200, object{"ready": true})
	}
	if !post && path == "/api/session" {
		var count int
		if err = s.db.QueryRow("SELECT count(*) FROM users").Scan(&count); err != nil {
			return err
		}
		var who any
		if u != nil {
			who = object{"name": u.name, "role": u.role}
		}
		return respond(w, 200, object{"setup": count == 0, "dashboardDesigner": true, "systemHealth": true, "cameraMap": true, "motionRecording": true, "user": who})
	}
	if u == nil {
		return problem{401, "Sign in to continue."}
	}
	if path == "/api/exports" || strings.HasPrefix(path, "/api/exports/") {
		return s.evidence(w, r, u, data, sessionToken)
	}
	switch path {
	case "/api/map", "/api/map/image":
		return s.cameraMap(w, r, u, data)
	case "/api/dashboards":
		return s.dashboardEditor(w, r, u, data, sessionToken)
	case "/api/events":
		return s.searchEvents(w, r, u)
	case "/api/faults":
		return s.faults(w, r, u, data)
	case "/api/views", "/api/bookmarks", "/api/storage", "/api/audit":
		return s.workbench(w, r, u, data)
	case "/api/discover":
		return s.discover(w, r, data, u)
	case "/api/users", "/api/viewers", "/api/users/update", "/api/groups", "/api/password":
		return s.manage(w, r, data, u, sessionToken)
	case "/api/cameras":
		if post {
			return s.saveCamera(w, data, u)
		}
		return s.inventory(w, u)
	}
	if strings.HasPrefix(path, "/api/cameras/") {
		return s.cameraRoute(w, r, u)
	}
	return problem{404, "Unknown route."}
}
func cookie(w http.ResponseWriter, value string, age int) {
	http.SetCookie(w, &http.Cookie{Name: "stillframe", Value: value, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: age})
}
func writePrivate(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".stillframe-config-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	ce := f.Close()
	if err != nil {
		return err
	}
	if ce != nil {
		return ce
	}
	return os.Rename(f.Name(), path)
}
