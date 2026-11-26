package main

import (
	"archive/zip"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"stillframe.local/vms/internal/recorder"
)

func TestRecoveryDrill(t *testing.T) {
	root := t.TempDir()
	s, e := recorder.New(root, "localhost:0")
	if e != nil {
		t.Fatal(e)
	}
	const cameraID = "aaaaaaaaaaaaaaaa"
	call := func(server *recorder.Server, method, path, data string, cookie *http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "http://localhost:0/api/"+path, strings.NewReader(data))
		if data != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		server.ServeHTTP(w, r)
		if w.Code < 200 || w.Code > 299 {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		return w
	}
	owner := call(s, "POST", "setup", `{"name":"owner","password":"fixture-password"}`, nil).Result().Cookies()[0]
	db, e := sql.Open("sqlite3", filepath.Join(root, "platform.sqlite"))
	if e != nil {
		t.Fatal(e)
	}
	if _, e = db.Exec("INSERT INTO cameras(id,name,mode) VALUES(?,?,'off')", cameraID, "Practice camera"); e != nil {
		t.Fatal(e)
	}
	// Retain a private view written by older recorders before dashboard authoring moved to Administration.
	if _, e = db.Exec(`INSERT INTO workspace_items VALUES('bbbbbbbbbbbbbbbb','reviewer','views','Perimeter','{"layout":1,"cameras":["aaaaaaaaaaaaaaaa"]}')`); e != nil {
		t.Fatal(e)
	}
	db.Close()
	group := call(s, "POST", "groups", `{"name":"Reviewers","enabled":true,"permissions":{"aaaaaaaaaaaaaaaa":["playback"]}}`, owner)
	var g struct{ ID string }
	if e = json.Unmarshal(group.Body.Bytes(), &g); e != nil {
		t.Fatal(e)
	}
	call(s, "POST", "users", `{"name":"reviewer","password":"fixture-password","role":"viewer","groups":["`+g.ID+`"],"permissions":{}}`, owner)
	const login = `{"name":"reviewer","password":"fixture-password"}`
	viewer := call(s, "POST", "login", login, nil).Result().Cookies()[0]
	call(s, "POST", "dashboards", `{"name":"Desk clock","users":["reviewer"],"widgets":[{"type":"clock","x":0,"y":0,"w":3,"h":2,"appearance":{"ink":"#abcdef"}}]}`, owner)
	call(s, "POST", "bookmarks", `{"name":"Gate crossing","start":1,"end":4,"note":"Fixture","cameras":["aaaaaaaaaaaaaaaa"]}`, viewer)
	s.Close()
	const name = "recordings/aaaaaaaaaaaaaaaa/2026-01-01_12-00-00-000000+0000.mp4"
	clip, e := os.ReadFile("../../fixtures/motion-pattern.mp4")
	if e != nil {
		t.Fatal(e)
	}
	if e = os.MkdirAll(filepath.Dir(filepath.Join(root, name)), 0700); e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(filepath.Join(root, name), clip, 0600); e != nil {
		t.Fatal(e)
	}
	tmp := t.TempDir()
	target := filepath.Join(tmp, "archive.zip")
	lock, e := lockArchive(root)
	if e != nil {
		t.Fatal(e)
	}
	if e = backup(root, target, true); e == nil {
		t.Fatal("accepted active recorder")
	}
	lock.Close()
	if e = backup(root, target, true); e != nil {
		t.Fatal(e)
	}
	dest := filepath.Join(tmp, "restore")
	if e = os.Mkdir(dest, 0700); e != nil {
		t.Fatal(e)
	}
	if e = restore(target, dest); e != nil {
		t.Fatal(e)
	}
	saved, e := os.ReadFile(filepath.Join(dest, name))
	if e != nil || string(saved) != string(clip) {
		t.Fatal("archive mismatch")
	}
	db, e = sql.Open("sqlite3", filepath.Join(dest, "platform.sqlite"))
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	var v string
	if e = db.QueryRow("SELECT name FROM workspace_items WHERE kind='views'").Scan(&v); e != nil || v != "Perimeter" {
		t.Fatal("metadata mismatch")
	}
	restored, e := recorder.New(dest, "localhost:0")
	if e != nil {
		t.Fatal(e)
	}
	scoped := call(restored, "POST", "login", login, nil).Result().Cookies()[0]
	inventory := call(restored, "GET", "cameras", "", scoped).Body.String()
	if !strings.Contains(inventory, cameraID) || !strings.Contains(inventory, "playback") || strings.Contains(inventory, `"export"`) {
		t.Fatalf("incorrect restored grants: %s", inventory)
	}
	restoredViews := call(restored, "GET", "views", "", scoped).Body.String()
	if !strings.Contains(restoredViews, "#abcdef") || !strings.Contains(restoredViews, "Perimeter") || !strings.Contains(call(restored, "GET", "bookmarks", "", scoped).Body.String(), "Gate crossing") {
		t.Fatal("workspace missing")
	}
	var actions int
	if err := db.QueryRow("SELECT COUNT(*) FROM audit").Scan(&actions); err != nil || actions < 2 {
		t.Fatal("audit not restored")
	}
	restored.Close()
	if restore(target, dest) == nil {
		t.Fatal("overwrote destination")
	}
	bad := filepath.Join(tmp, "bad.zip")
	f, e := os.Create(bad)
	if e != nil {
		t.Fatal(e)
	}
	w := zip.NewWriter(f)
	entry, _ := w.Create("manifest.json")
	entry.Write([]byte(`{"Version":1,"Files":{"platform.sqlite":"bad"}}`))
	entry, _ = w.Create("platform.sqlite")
	entry.Write([]byte("corrupt"))
	w.Close()
	f.Close()
	if restore(bad, filepath.Join(tmp, "broken")) == nil {
		t.Fatal("accepted bad digest")
	}
	if _, e = os.Stat(filepath.Join(tmp, "broken")); !os.IsNotExist(e) {
		t.Fatal("published corrupt backup")
	}
}

func TestMediaRestartsAfterExit(t *testing.T) {
	dir := t.TempDir()
	binary := filepath.Join(dir, "fixture-media")
	logPath := filepath.Join(dir, "starts")
	if e := os.WriteFile(binary, []byte("#!/bin/sh\necho started >> \"$1\"\nexit 1\n"), 0700); e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() { superviseMedia(ctx, binary, logPath); close(done) }()
	for ctx.Err() == nil {
		b, _ := os.ReadFile(logPath)
		if strings.Count(string(b), "started") >= 2 {
			cancel()
			<-done
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	<-done
	t.Fatal("media child did not restart")
}
