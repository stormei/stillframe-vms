package recorder

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type apiFixture struct {
	*testing.T
	s   *Server
	tkn *http.Cookie
}

func (f apiFixture) call(path string, data object, code int) *httptest.ResponseRecorder {
	f.Helper()
	method := "GET"
	var b []byte
	if data != nil {
		method = "POST"
		b = []byte(encoded(data))
	}
	r := httptest.NewRequest(method, "http://"+f.s.authority+path, bytes.NewReader(b))
	if data != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	if f.tkn != nil {
		r.AddCookie(f.tkn)
	}
	w := httptest.NewRecorder()
	f.s.ServeHTTP(w, r)
	if w.Code != code {
		f.Fatalf("%s %s returned %d, want %d: %s", method, path, w.Code, code, w.Body.String())
	}
	return w
}
func field(w *httptest.ResponseRecorder, k string) string {
	var v object
	json.Unmarshal(w.Body.Bytes(), &v)
	return str(v[k])
}
func TestAccountAndCameraWorkflow(t *testing.T) {
	s, e := New(t.TempDir(), "localhost:7080")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	anon := apiFixture{T: t, s: s}
	anon.call("/api/session", nil, 200)
	anon.call("/api/cameras", nil, 401)
	ow := anon.call("/api/setup", object{"name": "owner", "password": "fixture-password"}, 200)
	owner := anon
	owner.tkn = ow.Result().Cookies()[0]
	cam := object{"host": "192.168.1.4", "name": "Fixture", "port": 554, "username": "fixture", "password": "private-camera-fixture", "channel": "101", "mode": "off"}
	ident := field(owner.call("/api/cameras", cam, 200), "id")
	cam["host"] = "192.168.1.5"
	cam["name"] = "Second"
	owner.call("/api/cameras", cam, 200)
	if b := owner.call("/api/cameras", nil, 200).Body.String(); strings.Contains(b, "private-camera-fixture") || !strings.Contains(b, "Second") {
		t.Fatal("inventory mismatch")
	}
	g := object{"name": "Shift", "enabled": true, "permissions": object{ident: []string{"live"}}}
	groupID := field(owner.call("/api/groups", g, 200), "id")
	data := object{"name": "tech", "role": "operator", "password": "other-password", "groups": []string{groupID}, "permissions": object{}}
	owner.call("/api/users", data, 201)
	user := anon
	user.tkn = anon.call("/api/login", data, 200).Result().Cookies()[0]
	if b := user.call("/api/cameras", nil, 200).Body.String(); strings.Contains(b, "Second") || strings.Contains(b, "host") || !strings.Contains(b, ident) {
		t.Fatal("scoped inventory mismatch")
	}
	user.call("/api/cameras/"+ident+"/clip", nil, 403)
	user.call("/api/groups", g, 403)
	g["id"] = groupID
	g["enabled"] = false
	g["revision"] = 0
	owner.call("/api/groups", g, 200)
	owner.call("/api/groups", g, 409)
	if b := user.call("/api/cameras", nil, 200).Body.String(); strings.TrimSpace(b) != "[]" {
		t.Fatal("group revocation failed")
	}
	data["role"] = "administrator"
	data["groups"] = []string{}
	data["enabled"] = true
	data["revision"] = 0
	delete(data, "password")
	owner.call("/api/users/update", data, 200)
	user.call("/api/users", nil, 401)
	data["password"] = "other-password"
	user.tkn = anon.call("/api/login", data, 200).Result().Cookies()[0]
	user.call("/api/groups", nil, 200)
	user.call("/api/password", object{"current": "other-password", "password": "new-fixture-password"}, 200)
	user.call("/api/users", nil, 401)
	for _, path := range []string{"/", "/platform.js", "/review", "/review.js", "/review.html", "/workbench.webm"} {
		anon.call(path, nil, 200)
	}
}
func TestLegacyDatabaseReopens(t *testing.T) {
	root := t.TempDir()
	p := filepath.Join(root, "platform.sqlite")
	db, e := sql.Open("sqlite3", p)
	if e != nil {
		t.Fatal(e)
	}
	_, e = db.Exec(`CREATE TABLE users(name TEXT PRIMARY KEY,salt BLOB,digest TEXT,role TEXT,cameras TEXT);
 INSERT INTO users VALUES('legacy',x'000102030405060708090a0b0c0d0e0f','pbkdf2_sha256$600000$08519f45c67ef3bcf2f161062f07379af5a4b644f5e981c27c02e9ce99857b3b','viewer','["aabbccddeeff0011"]');
 CREATE TABLE cameras(id TEXT PRIMARY KEY,name TEXT,host TEXT,port INTEGER,channel TEXT,username TEXT,password TEXT,record INTEGER,days INTEGER);
 INSERT INTO cameras VALUES('aabbccddeeff0011','Saved camera','192.168.1.4',554,'101','fixture','unused',1,5);`)
	db.Close()
	if e != nil {
		t.Fatal(e)
	}
	var c *http.Cookie
	for i := 0; i < 2; i++ {
		s, e := New(root, "localhost:7080")
		if e != nil {
			t.Fatal(e)
		}
		f := apiFixture{t, s, c}
		if c == nil {
			c = f.call("/api/login", object{"name": "legacy", "password": "fixture-password"}, 200).Result().Cookies()[0]
			f.tkn = c
		}
		var rows []object
		if e = json.Unmarshal(f.call("/api/cameras", nil, 200).Body.Bytes(), &rows); e != nil || len(rows) != 1 || rows[0]["mode"] != "continuous" || len(rows[0]["permissions"].([]any)) != 3 {
			t.Fatal("legacy grants or mode lost")
		}
		s.Close()
	}
}
func TestCameraConfigWriteFailureRollsBack(t *testing.T) {
	s, e := New(t.TempDir(), "localhost:7080")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	f := apiFixture{T: t, s: s}
	f.tkn = f.call("/api/setup", object{"name": "owner", "password": "fixture-password"}, 200).Result().Cookies()[0]
	if e = os.Mkdir(filepath.Join(s.root, "mediamtx.yml"), 0700); e != nil {
		t.Fatal(e)
	}
	f.call("/api/cameras", object{"name": "Fixture", "username": "fixture", "host": "192.168.1.4", "channel": "101", "password": "fixture"}, 500)
	if strings.TrimSpace(f.call("/api/cameras", nil, 200).Body.String()) != "[]" {
		t.Fatal("partial camera save")
	}
}

func TestConfiguredLANAccess(t *testing.T) {
	t.Setenv("STILLFRAME_LAN_IP", "192.168.1.134")
	s, err := New(t.TempDir(), "127.0.0.1:7080")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for _, c := range []struct {
		method, host, path, origin string
		status                     int
	}{
		{"GET", "192.168.1.134:7080", "/", "", 200},
		{"GET", "192.168.1.134:7080", "/suite-ui.js", "", 200},
		{"GET", "localhost:7080", "/api/session", "", 200},
		{"GET", "192.168.1.135:7080", "/", "", 403},
		{"POST", "192.168.1.134:7080", "/api/setup", "http://other.host:7080", 403},
		{"POST", "192.168.1.134:7080", "/api/setup", "http://192.168.1.134:7080", 200},
	} {
		r := httptest.NewRequest(c.method, "http://"+c.host+c.path, strings.NewReader(`{"name":"owner","password":"fixture-password"}`))
		r.Header.Set("Origin", c.origin)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != c.status {
			t.Errorf("%s %s%s origin %q: got %d, want %d", c.method, c.host, c.path, c.origin, w.Code, c.status)
		}
	}
}
