package recorder

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"strings"
	"testing"
)

func TestCameraMapWorkflow(t *testing.T) {
	root := t.TempDir()
	s, err := New(root, "localhost:7080")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { s.Close() }()
	anon := apiFixture{T: t, s: s}
	admin := anon
	admin.tkn = anon.call("/api/setup", object{"name": "owner", "password": "map-fixture-password"}, 200).Result().Cookies()[0]
	for _, id := range []string{"one", "two"} {
		if _, err = s.db.Exec("INSERT INTO cameras(id,name) VALUES(?,?)", id, id); err != nil {
			t.Fatal(err)
		}
	}
	var buf bytes.Buffer
	if err = png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	data := object{"revision": 0, "image": base64.StdEncoding.EncodeToString(buf.Bytes()), "pins": []object{{"camera": "one", "x": 0.1, "y": 0.4}, {"camera": "two", "x": 0.8, "y": 0.9}}}
	anon.call("/api/map/image", nil, 401)
	admin.call("/api/map", data, 200)
	admin.call("/api/map", data, 409)
	delete(data, "image")
	data["revision"] = 1
	data["pins"] = []object{{"camera": "two", "x": 2, "y": 0.4}}
	admin.call("/api/map", data, 400)
	admin.call("/api/map/image?revision=2", nil, 409)
	for i, kind := range []string{"motion", "preview"} {
		if err = extend(s.db, "one", kind, 100, 150, 120+float64(i)); err != nil {
			t.Fatal(err)
		}
	}
	admin.call("/api/users", object{"name": "tech", "role": "viewer", "password": "map-user-password", "permissions": object{"one": []string{"live"}}}, 201)
	viewer := anon
	viewer.tkn = anon.call("/api/login", object{"name": "tech", "password": "map-user-password"}, 200).Result().Cookies()[0]
	got := viewer.call("/api/map", nil, 200).Body.String()
	if strings.Contains(got, "two") || strings.Contains(got, "lastMotion") || strings.Contains(got, "eventStart") || !strings.Contains(got, "one") {
		t.Fatal(got)
	}
	viewer.call("/api/map", data, 403)
	if !bytes.Equal(viewer.call("/api/map/image", nil, 200).Body.Bytes(), buf.Bytes()) {
		t.Fatal("image changed")
	}
	admin.call("/api/users/update", object{"name": "tech", "role": "viewer", "enabled": true, "revision": 0, "permissions": object{}}, 200)
	viewer.call("/api/map/image", nil, 403)
	s.Close()
	s, err = New(root, "localhost:7080")
	if err != nil {
		t.Fatal(err)
	}
	admin.s = s
	got = admin.call("/api/map", nil, 200).Body.String()
	if !strings.Contains(got, `"eventStart":100`) || !strings.Contains(got, `"eventEnd":150`) || !strings.Contains(got, `"lastMotion":121`) || !strings.Contains(got, `"x":0.8`) {
		t.Fatal(got)
	}
}
