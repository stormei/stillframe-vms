package recorder

import (
	"strings"
	"testing"
)

func TestPrivateViewsBookmarksAndFaults(t *testing.T) {
	s, e := New(t.TempDir(), "localhost:7080")
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	anon := apiFixture{T: t, s: s}
	owner := anon
	owner.tkn = anon.call("/api/setup", object{"name": "owner", "password": "fixture-password"}, 200).Result().Cookies()[0]
	ident := field(owner.call("/api/cameras", object{"host": "192.168.1.2", "username": "fixture", "password": "fixture", "port": 554, "channel": "101", "name": "Test", "mode": "off"}, 200), "id")
	data := object{"name": "fixture", "role": "viewer", "password": "fixture-password", "permissions": object{ident: []string{"playback"}}, "groups": []string{}}
	owner.call("/api/users", data, 201)
	viewer := anon
	viewer.tkn = anon.call("/api/login", data, 200).Result().Cookies()[0]
	item := object{"name": "Perimeter", "layout": 4, "cameras": []string{ident, "", "", ""}}
	owner.call("/api/views", item, 200)
	viewer.call("/api/views", item, 403)
	viewer.call("/api/bookmarks", object{"name": "Motion", "start": 10, "end": 20, "note": "note", "cameras": []string{ident}}, 200)
	viewer.call("/api/storage", nil, 403)
	viewer.call("/api/audit", nil, 403)
	if !strings.Contains(owner.call("/api/audit", nil, 200).Body.String(), "sign-in") {
		t.Fatal("successful sign-in missing from admin logs")
	}
	if e = extend(s.db, ident, "motion", 10, 20, 15); e != nil {
		t.Fatal(e)
	}
	search := "/api/events?type=motion&start=1970-01-01T00:00:00Z&end=1970-01-01T00:01:00Z&cameras="
	if !strings.Contains(viewer.call(search+ident, nil, 200).Body.String(), ident) || strings.Contains(viewer.call(search+"another-camera", nil, 200).Body.String(), ident) {
		t.Fatal("event search ignored the view scope")
	}
	if owner.call("/api/bookmarks", nil, 200).Body.String() != "[]\n" {
		t.Fatal("private bookmark leaked")
	}
	for _, v := range []string{"offline", "offline", "ok"} {
		if e = s.observe(ident, "Camera ingest", v, 50); e != nil {
			t.Fatal(e)
		}
	}
	var n int
	if e = s.db.QueryRow("SELECT COUNT(*) FROM faults WHERE ended IS NOT NULL").Scan(&n); e != nil || n != 1 {
		t.Fatal("fault lifecycle")
	}
	_, e = s.db.Exec("UPDATE users SET permissions='{}' WHERE name='fixture'")
	if e != nil {
		t.Fatal(e)
	}
	for _, p := range []string{"views", "bookmarks", "faults"} {
		if strings.Contains(viewer.call("/api/"+p, nil, 200).Body.String(), ident) {
			t.Fatal("revoked identifier exposed")
		}
	}
	owner.call("/api/storage", nil, 200)
	if !strings.Contains(owner.call("/api/audit", nil, 200).Body.String(), "camera.save") {
		t.Fatal("missing audit")
	}
	if diskLevel(6, "critical") != "critical" || diskLevel(14, "warning") != "warning" || diskLevel(16, "warning") != "ok" {
		t.Fatal("storage hysteresis")
	}
}

func TestViewDesignOwnershipAndGeometry(t *testing.T) {
	s, err := New(t.TempDir(), "localhost:7080")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	owner := apiFixture{T: t, s: s}
	owner.tkn = owner.call("/api/setup", object{"name": "owner", "password": "fixture-password"}, 200).Result().Cookies()[0]
	const a = "1111111111111111"
	const b = "2222222222222222"
	if _, err = s.db.Exec("INSERT INTO cameras(id,name) VALUES(?,?),(?,?)", a, "Gate", b, "Quay"); err != nil {
		t.Fatal(err)
	}
	data := object{"name": "viewer", "role": "viewer", "password": "fixture-password", "permissions": object{a: []string{"live"}}, "groups": []string{}}
	owner.call("/api/users", data, 201)
	viewer := apiFixture{T: t, s: s}
	viewer.tkn = viewer.call("/api/login", data, 200).Result().Cookies()[0]
	layout := object{"name": "Patrol", "layout": 3, "columns": 2, "widths": []int{2, 1, 1}, "cameras": []string{a, b, ""}}
	ident := field(owner.call("/api/views", layout, 200), "id")
	viewer.call("/api/views", layout, 403)
	layout["id"] = ident
	layout["cameras"] = []string{a, "", ""}
	viewer.call("/api/views", layout, 403)
	layout["name"] = "Desk"
	owner.call("/api/views", layout, 200)
	if _, err = s.db.Exec("INSERT INTO workspace_items VALUES(?,?,?,?,?)", id(), "viewer", "views", "Legacy desk", encoded(layout)); err != nil {
		t.Fatal(err)
	}
	result := viewer.call("/api/views", nil, 200).Body.String()
	if !strings.Contains(result, `"widths":[2,1,1]`) || !strings.Contains(result, `"name":"Legacy desk"`) || strings.Contains(result, `"id":"`+ident+`"`) {
		t.Fatal("invalid legacy view", result)
	}
	layout["widths"] = []int{3, 1, 1}
	owner.call("/api/views", layout, 400)
	if _, err = s.db.Exec("UPDATE users SET permissions='{}' WHERE name='viewer'"); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(viewer.call("/api/views", nil, 200).Body.String(), a) {
		t.Fatal("revoked camera visible in view")
	}
}

func TestDashboardAssignmentsAndRevision(t *testing.T) {
	dir := t.TempDir()
	s, err := New(dir, "localhost:7080")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { s.Close() }()
	owner := apiFixture{T: t, s: s}
	owner.tkn = owner.call("/api/setup", object{"name": "owner", "password": "fixture-password"}, 200).Result().Cookies()[0]
	const cam = "1111111111111111"
	if _, err = s.db.Exec("INSERT INTO cameras(id,name) VALUES(?,?)", cam, "Gate"); err != nil {
		t.Fatal(err)
	}
	login := object{"name": "viewer", "role": "viewer", "password": "fixture-password", "permissions": object{}, "groups": []string{}}
	owner.call("/api/users", login, 201)
	viewer := apiFixture{T: t, s: s}
	viewer.tkn = viewer.call("/api/login", login, 200).Result().Cookies()[0]
	camera := object{"type": "camera", "camera": cam, "x": 0, "y": 0, "w": 5, "h": 3}
	clock := object{"type": "clock", "appearance": object{"ink": "#ff9900", "size": "large", "align": "right"}, "x": 5, "y": 0, "w": 3, "h": 2}
	draft := object{"name": "Reception", "widgets": []object{camera, clock, {"type": "map", "x": 0, "y": 4, "w": 6, "h": 3}, {"type": "activity", "x": 6, "y": 4, "w": 6, "h": 3}}, "users": []string{"viewer"}}
	viewer.call("/api/dashboards", nil, 403)
	viewer.call("/api/dashboards", draft, 403)
	ident := field(owner.call("/api/dashboards", draft, 200), "id")
	draft["id"] = ident
	draft["revision"] = 1
	s.Close()
	s, err = New(dir, "localhost:7080")
	if err != nil {
		t.Fatal(err)
	}
	owner.s = s
	viewer.s = s
	body := viewer.call("/api/views", nil, 200).Body.String()
	if !strings.Contains(body, `"type":"map"`) || !strings.Contains(body, `"type":"activity"`) || !strings.Contains(body, "#ff9900") || strings.Contains(body, cam) || !strings.Contains(body, "Reception") || strings.Contains(body, `"users"`) {
		t.Fatal(body)
	}
	if _, err = s.db.Exec("UPDATE users SET permissions=? WHERE name='viewer'", encoded(object{cam: []string{"live"}})); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(viewer.call("/api/views", nil, 200).Body.String(), cam) {
		t.Fatal("granted camera unavailable")
	}
	clock["appearance"] = object{"ink": "invalid"}
	owner.call("/api/dashboards", draft, 400)
	delete(clock, "appearance")
	clock["x"] = 4
	owner.call("/api/dashboards", draft, 400)
	clock["x"] = 5
	draft["users"] = []string{"nonexistent"}
	owner.call("/api/dashboards", draft, 400)
	if !strings.Contains(viewer.call("/api/views", nil, 200).Body.String(), ident) {
		t.Fatal("failed save lost assignment")
	}
	draft["users"] = []string{}
	owner.call("/api/dashboards", draft, 200)
	owner.call("/api/dashboards", draft, 409)
	if strings.Contains(viewer.call("/api/views", nil, 200).Body.String(), ident) {
		t.Fatal("removed assignment visible")
	}
	draft["revision"] = 2
	draft["users"] = []string{"viewer"}
	draft["widgets"] = nil
	owner.call("/api/dashboards", draft, 400)
	draft["widgets"] = []object{}
	owner.call("/api/dashboards", draft, 200)
	if !strings.Contains(viewer.call("/api/views", nil, 200).Body.String(), `"widgets":[]`) {
		t.Fatal("assigned empty dashboard unavailable")
	}
	if !strings.Contains(owner.call("/api/cameras", nil, 200).Body.String(), cam) {
		t.Fatal("removing a widget affected the camera")
	}
}
