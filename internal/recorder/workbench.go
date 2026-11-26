package recorder

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

// Views and bookmarks belong to an authenticated local principal.
func (s *Server) workbench(w http.ResponseWriter, r *http.Request, u *principal, d object) error {
	path := strings.TrimPrefix(r.URL.Path, "/api/")
	if path == "storage" || path == "audit" {
		if !u.admin() {
			return denied
		}
		if r.Method != "GET" {
			return bad("Use GET.")
		}
		if path == "audit" {
			rows, e := records(s.reads, "SELECT a.actor,a.action,a.target,a.stamp,j.cameras,j.start,j.end FROM audit a LEFT JOIN exports j ON j.id=a.target ORDER BY a.rowid DESC LIMIT 500")
			if e != nil {
				return e
			}
			return respond(w, 200, rows)
		}
		var fs syscall.Statfs_t
		if err := syscall.Statfs(s.root, &fs); err != nil {
			return err
		}
		free, total := uint64(fs.Bavail)*uint64(fs.Bsize), uint64(fs.Blocks)*uint64(fs.Bsize)
		rows, e := records(s.reads, "SELECT id,name,days,mode FROM cameras ORDER BY name")
		if e != nil {
			return e
		}
		for _, c := range rows {
			dir := filepath.Join(s.root, "recordings", str(c["id"]))
			files, _ := os.ReadDir(dir)
			for _, f := range files {
				if f.Type().IsRegular() {
					if t, e := segmentTime(f.Name()); e == nil {
						c["oldestSegment"] = t
						break
					}
				}
			}
		}
		s.healthMu.Lock()
		obs := map[string]observationState{}
		for key, val := range s.observations {
			obs[key] = val
		}
		s.healthMu.Unlock()
		return respond(w, 200, object{"observations": obs, "path": s.root, "free": free, "total": total, "cameras": rows})
	}
	kind := path
	allows := func(camera, right string) bool {
		return u.admin() || right == "" && (slices.Contains(u.rights[camera], "live") || slices.Contains(u.rights[camera], "playback")) || slices.Contains(u.rights[camera], right)
	}
	if r.Method == "GET" {
		rows, e := records(s.reads, "SELECT id,name,body FROM workspace_items WHERE owner=? AND kind=? ORDER BY name", u.name, kind)
		if e != nil {
			return e
		}
		out := []object{}
		for _, row := range rows {
			var item struct {
				Cameras    []string `json:"cameras"`
				Layout     int      `json:"layout"`
				Columns    int
				Widths     []int
				Start, End float64
				Note       string
				Created    float64
			}
			body := []byte(str(row["body"]))
			if kind == "views" {
				var v struct {
					Cameras         []string
					Layout, Columns int
					Created         float64
					Widths          []int
				}
				if e = json.Unmarshal(body, &v); e != nil {
					continue
				}
				item.Cameras, item.Layout, item.Columns, item.Widths, item.Created = v.Cameras, v.Layout, v.Columns, v.Widths, v.Created
			} else if e = json.Unmarshal(body, &item); e != nil {
				return e
			}
			visible := true
			for i, c := range item.Cameras {
				if c == "" {
					continue
				}
				right := ""
				if kind == "bookmarks" {
					right = "playback"
				}
				if !allows(c, right) {
					if kind == "bookmarks" {
						visible = false
						break
					}
					item.Cameras[i] = ""
				}
			}
			if visible {
				entry := object{"id": row["id"], "name": row["name"], "cameras": item.Cameras, "layout": item.Layout, "start": item.Start, "end": item.End, "note": item.Note, "author": u.name, "created": item.Created}
				if kind == "views" && item.Columns > 0 {
					entry["columns"] = item.Columns
					entry["widths"] = item.Widths
				}
				out = append(out, entry)
			}
		}
		if kind == "views" {
			dashboards, err := s.dashboardList(u, false)
			if err != nil {
				return err
			}
			out = append(out, dashboards...)
		}
		return respond(w, 200, out)
	}
	if kind == "views" && !u.admin() {
		return denied
	}
	ident := str(d["id"])
	if ident != "" && !cameraID.MatchString(ident) {
		return bad("Invalid identifier.")
	}
	if d["delete"] == true {
		_, e := s.db.Exec("DELETE FROM workspace_items WHERE id=? AND owner=? AND kind=?", ident, u.name, kind)
		if e != nil {
			return e
		}
		return respond(w, 200, object{})
	}
	name, e := required(d["name"], 80)
	if e != nil {
		return e
	}
	list, ok := d["cameras"].([]any)
	if !ok || len(list) < 1 || len(list) > 10 {
		return bad("Choose cameras.")
	}
	if kind == "views" {
		layout, e := integer(d["layout"], 1, 9)
		if e != nil || len(list) != layout {
			return bad("Choose a supported layout.")
		}
		columns := 1
		if layout > 1 {
			columns = 2
		}
		if layout > 4 {
			columns = 3
		}
		if d["columns"] != nil {
			columns, e = integer(d["columns"], 1, min(4, layout))
			if e != nil {
				return bad("Invalid column count.")
			}
		}
		widths := make([]int, layout)
		for i := range widths {
			widths[i] = 1
		}
		if d["widths"] != nil {
			values, ok := d["widths"].([]any)
			if !ok || len(values) != layout {
				return bad("Invalid tile widths.")
			}
			for i, value := range values {
				widths[i], e = integer(value, 1, columns)
				if e != nil {
					return bad("Invalid tile width.")
				}
			}
		}
		d = object{"name": name, "layout": layout, "columns": columns, "widths": widths, "cameras": list}
	}
	if kind == "bookmarks" && (!(number(d["end"]) > number(d["start"]) && number(d["start"]) > 0) || len(str(d["note"])) > 2048) {
		return bad("Invalid bookmark range or note.")
	}
	for _, v := range list {
		c, ok := v.(string)
		if !ok {
			return bad("Invalid camera.")
		}
		if kind == "views" && c == "" {
			continue
		}
		right := ""
		if kind == "bookmarks" {
			right = "playback"
		}
		if !cameraID.MatchString(c) || !allows(c, right) {
			return denied
		}
		var found int
		if e := s.reads.QueryRow("SELECT 1 FROM cameras WHERE id=?", c).Scan(&found); e != nil {
			return missing
		}
	}
	d["created"] = unix(time.Now())
	if ident == "" {
		ident = id()
		_, e = s.db.Exec("INSERT INTO workspace_items VALUES(?,?,?,?,?)", ident, u.name, kind, name, encoded(d))
	} else {
		result, err := s.db.Exec("UPDATE workspace_items SET name=?,body=? WHERE id=? AND owner=? AND kind=?", name, encoded(d), ident, u.name, kind)
		if err != nil {
			return unique(err, "Choose a unique name.")
		}
		n, _ := result.RowsAffected()
		if n != 1 {
			return missing
		}
	}
	if e != nil {
		return problem{409, "Choose a unique name."}
	}
	return respond(w, 200, object{"id": ident})
}

// Search recorder observations with a bounded time window and authorize cameras
// before querying, so another user's history cannot affect result pagination.
func (s *Server) searchEvents(w http.ResponseWriter, r *http.Request, u *principal) error {
	if r.Method != "GET" {
		return bad("Use GET.")
	}
	q := r.URL.Query()
	start, e := time.Parse(time.RFC3339Nano, q.Get("start"))
	if e != nil {
		return bad("Choose a start time.")
	}
	end, e := time.Parse(time.RFC3339Nano, q.Get("end"))
	if e != nil || !end.After(start) || end.Sub(start) > 24*time.Hour {
		return bad("Select up to one day.")
	}
	rows, e := records(s.reads, "SELECT id FROM cameras")
	if e != nil {
		return e
	}
	var marks []string
	var args []any
	scope := strings.Split(q.Get("cameras"), ",")
	for _, row := range rows {
		c := str(row["id"])
		if q.Has("cameras") && !slices.Contains(scope, c) {
			continue
		}
		if (q.Get("camera") == "" || q.Get("camera") == c) && (u.admin() || slices.Contains(u.rights[c], "playback")) {
			marks = append(marks, "?")
			args = append(args, c)
		}
	}
	if len(args) == 0 {
		return respond(w, 200, []object{})
	}
	in := strings.Join(marks, ",")
	stmt := "SELECT camera,kind,start,end FROM motion_log WHERE camera IN (" + in + ") AND kind IN ('motion','preview') AND end>? AND start<?"
	args = append(args, unix(start), unix(end))
	faultArgs := append([]any{}, args[:len(marks)]...)
	faultArgs = append(faultArgs, unix(end), unix(start))
	faults := "SELECT camera,kind||' · '||detail AS kind,started AS start,COALESCE(ended,unixepoch()) AS end FROM faults WHERE camera IN (" + in + ") AND started<? AND (ended IS NULL OR ended>?)"
	switch q.Get("type") {
	case "fault":
		stmt = faults
		args = faultArgs
	case "motion":
	case "all", "":
		stmt += " UNION ALL " + faults
		args = append(args, faultArgs...)
	default:
		return bad("Unknown event type.")
	}
	out, e := records(s.reads, stmt+" ORDER BY start DESC LIMIT 501", args...)
	if e != nil {
		return e
	}
	return respond(w, 200, out)
}
