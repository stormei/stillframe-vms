package recorder

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
)

var dashboardColor = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)

type widgetAppearance struct {
	Size  string `json:"size,omitempty"`
	Align string `json:"align,omitempty"`
	Ink   string `json:"ink,omitempty"`
	Paper string `json:"paper,omitempty"`
}

func (a *widgetAppearance) valid() bool {
	return a == nil || (slices.Contains([]string{"", "small", "medium", "large"}, a.Size) &&
		slices.Contains([]string{"", "left", "center", "right"}, a.Align) &&
		(a.Ink == "" || dashboardColor.MatchString(a.Ink)) && (a.Paper == "" || dashboardColor.MatchString(a.Paper)))
}

type dashboardWidget struct {
	Appearance *widgetAppearance `json:"appearance,omitempty"`

	Type   string `json:"type"`
	Camera string `json:"camera,omitempty"`
	Text   string `json:"text,omitempty"`
	X      int    `json:"x"`
	Y      int    `json:"y"`
	W      int    `json:"w"`
	H      int    `json:"h"`
}

func (s *Server) dashboardList(u *principal, editing bool) ([]object, error) {
	query := "SELECT id,name,revision,widgets FROM dashboards"
	var args []any
	if !editing {
		query += " WHERE id IN (SELECT dashboard FROM dashboard_users WHERE username=?)"
		args = append(args, u.name)
	}
	tx, err := s.reads.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := records(tx, query+" ORDER BY name", args...)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		var widgets []dashboardWidget
		if err = json.Unmarshal([]byte(str(row["widgets"])), &widgets); err != nil {
			return nil, err
		}
		if editing {
			entries, e := records(tx, "SELECT username FROM dashboard_users WHERE dashboard=? ORDER BY username", row["id"])
			if e != nil {
				return nil, e
			}
			users := []string{}
			for _, entry := range entries {
				users = append(users, str(entry["username"]))
			}
			row["users"] = users
		} else {
			cameras := make([]string, len(widgets))
			for i, widget := range widgets {
				rights := u.rights[widget.Camera]
				if !u.admin() && !slices.Contains(rights, "live") && !slices.Contains(rights, "playback") {
					widgets[i].Camera = ""
				}
				cameras[i] = widgets[i].Camera
			}
			row["cameras"] = cameras
			row["layout"] = len(widgets)
			row["columns"] = 12
		}
		row["widgets"] = widgets
	}
	return rows, nil
}

func (s *Server) dashboardEditor(w http.ResponseWriter, r *http.Request, u *principal, d object, token string) error {
	if !u.admin() {
		return denied
	}
	if r.Method == "GET" {
		rows, err := s.dashboardList(u, true)
		if err != nil {
			return err
		}
		return respond(w, 200, rows)
	}
	name, err := required(d["name"], 80)
	if err != nil {
		return err
	}
	var widgets []dashboardWidget
	if json.Unmarshal([]byte(encoded(d["widgets"])), &widgets) != nil || widgets == nil || len(widgets) > 32 {
		return bad("Provide a list of up to 32 widgets.")
	}
	var cells [24][12]bool
	for i := range widgets {
		v := &widgets[i]
		if v.X < 0 || v.X >= 12 || v.Y < 0 || v.Y >= 24 || v.W < 1 || v.W > 12-v.X || v.H < 1 || v.H > 24-v.Y {
			return bad("Widget outside the view.")
		}
		for y := v.Y; y < v.Y+v.H; y++ {
			for x := v.X; x < v.X+v.W; x++ {
				if cells[y][x] {
					return bad("Widgets overlap.")
				}
				cells[y][x] = true
			}
		}
		if !v.Appearance.valid() {
			return bad("Invalid widget appearance.")
		}
		switch v.Type {
		case "camera":
			v.Appearance = nil
			if !cameraID.MatchString(v.Camera) {
				return bad("Select an existing camera.")
			}
			v.Text = ""
		case "note":
			v.Camera = ""
			v.Text = strings.TrimSpace(v.Text)
			if len(v.Text) > 1024 {
				return bad("Note exceeds 1024 bytes.")
			}
		case "map", "activity":
			v.Appearance = nil
			fallthrough
		case "clock":
			v.Camera = ""
			v.Text = ""
		default:
			return bad("Unknown widget type.")
		}
	}
	var users []string
	if d["users"] == nil || json.Unmarshal([]byte(encoded(d["users"])), &users) != nil {
		return bad("Invalid view assignment.")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	current, err := actor(tx, token)
	if err != nil {
		return err
	}
	if current == nil || !current.admin() {
		return denied
	}
	for _, v := range widgets {
		if v.Type == "camera" {
			var exists int
			err = tx.QueryRow("SELECT 1 FROM cameras WHERE id=?", v.Camera).Scan(&exists)
			if errors.Is(err, sql.ErrNoRows) {
				return bad("Camera no longer exists.")
			}
			if err != nil {
				return err
			}
		}
	}
	ident := str(d["id"])
	revision := 1
	if ident == "" {
		ident = id()
		_, err = tx.Exec("INSERT INTO dashboards VALUES(?,?,?,1)", ident, name, encoded(widgets))
	} else {
		prev, e := integer(d["revision"], 1, 2147483646)
		if e != nil {
			return bad("Missing view revision.")
		}
		var res sql.Result
		res, err = tx.Exec("UPDATE dashboards SET name=?,widgets=?,revision=revision+1 WHERE id=? AND revision=?", name, encoded(widgets), ident, prev)
		if err == nil {
			n, e := res.RowsAffected()
			if e != nil {
				return e
			}
			if n != 1 {
				return problem{409, "View changed. Reopen the saved layout before editing."}
			}
		}
		revision = prev + 1
	}
	if err != nil {
		return unique(err, "Choose a unique view name.")
	}
	if _, err = tx.Exec("DELETE FROM dashboard_users WHERE dashboard=?", ident); err != nil {
		return err
	}
	for _, user := range users {
		if _, err = tx.Exec("INSERT INTO dashboard_users VALUES(?,?)", ident, user); err != nil {
			return bad("Invalid or duplicate user assignment.")
		}
	}
	if _, err = tx.Exec("INSERT INTO audit VALUES(?,?,?,unixepoch())", current.name, "view.save", ident); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	return respond(w, 200, object{"id": ident, "revision": revision})
}
