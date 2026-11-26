package recorder

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"net/http"
	"slices"
	"strconv"
	"time"
)

type mapPin struct {
	Camera string   `json:"camera"`
	X      *float64 `json:"x"`
	Y      *float64 `json:"y"`
}

func (s *Server) cameraMap(w http.ResponseWriter, r *http.Request, u *principal, d object) error {
	if r.Method == "POST" {
		if !u.admin() || r.URL.Path != "/api/map" {
			return denied
		}
		return s.saveMap(w, d, u.name)
	}
	var rev int
	var raw string
	tx, err := s.reads.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	err = tx.QueryRow("SELECT revision,pins FROM camera_map WHERE id=1").Scan(&rev, &raw)
	var pins []mapPin
	if err == nil {
		if err = json.Unmarshal([]byte(raw), &pins); err != nil {
			return err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	visible := []object{}
	for _, pin := range pins {
		rights := u.rights[pin.Camera]
		if !u.admin() && len(rights) == 0 {
			continue
		}
		row := object{"camera": pin.Camera, "x": pin.X, "y": pin.Y}
		if r.URL.Path == "/api/map" && (u.admin() || slices.Contains(rights, "playback")) {
			var last sql.NullFloat64
			// Prior installations already store the latest detector trigger. Use it only
			// when covered by a persisted recording-mode detection window.
			err = tx.QueryRow(`SELECT COALESCE((SELECT value FROM settings WHERE key='map-motion-'||?),
    (SELECT CAST(value AS REAL) FROM settings WHERE key='last-motion-'||? AND EXISTS
    (SELECT 1 FROM motion_log WHERE camera=? AND kind IN ('motion','preview') AND CAST(value AS REAL) BETWEEN start AND end)))`, pin.Camera, pin.Camera, pin.Camera).Scan(&last)
			if err != nil {
				return err
			}
			row["lastMotion"] = nil
			if last.Valid {
				row["lastMotion"] = last.Float64
				var start, end float64
				err = tx.QueryRow("SELECT start,end FROM motion_log WHERE camera=? AND kind IN ('motion','preview') AND start<=? AND end>=? ORDER BY start DESC LIMIT 1", pin.Camera, last.Float64, last.Float64).Scan(&start, &end)
				if err == nil {
					row["eventStart"], row["eventEnd"] = start, end
				} else if !errors.Is(err, sql.ErrNoRows) {
					return err
				}
			}
		}
		visible = append(visible, row)
	}
	available := rev > 0 && (u.admin() || len(visible) > 0)
	if r.URL.Path == "/api/map/image" {
		if !available {
			return denied
		}
		if version := r.URL.Query().Get("revision"); version != "" && version != strconv.Itoa(rev) {
			return problem{409, "Map changed. Reload the plan."}
		}
		var b []byte
		if err = tx.QueryRow("SELECT image FROM camera_map WHERE id=1").Scan(&b); err != nil {
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
		w.Header().Set("Content-Type", http.DetectContentType(b))
		_, err = w.Write(b)
		return err
	}
	if !available {
		rev = 0
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	return respond(w, 200, object{"revision": rev, "pins": visible, "now": float64(time.Now().UnixMilli()) / 1000})
}

func (s *Server) saveMap(w http.ResponseWriter, d object, actor string) error {
	var pins []mapPin
	if _, ok := d["pins"].([]any); !ok {
		return bad("Camera positions are required.")
	}
	if err := json.Unmarshal([]byte(encoded(d["pins"])), &pins); err != nil {
		return bad("Invalid camera positions.")
	}
	var b []byte
	if field, exists := d["image"]; exists {
		src, ok := field.(string)
		if !ok {
			return bad("Choose a PNG or JPEG image.")
		}
		var err error
		b, err = base64.StdEncoding.DecodeString(src)
		if err != nil || len(b) > 5<<20 {
			return bad("Choose a PNG or JPEG up to 5 MiB.")
		}
		cfg, format, err := image.DecodeConfig(bytes.NewReader(b))
		if err != nil || (format != "jpeg" && format != "png") || int64(cfg.Width)*int64(cfg.Height) > 16000000 {
			return bad("Choose a PNG or JPEG up to 16 megapixels.")
		}
		if _, _, err = image.Decode(bytes.NewReader(b)); err != nil {
			return bad("Image could not be decoded.")
		}
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var rev int
	err = tx.QueryRow("SELECT revision FROM camera_map WHERE id=1").Scan(&rev)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	expected, ok := d["revision"].(float64)
	if !ok || expected != float64(rev) {
		return problem{409, "Map changed. Cancel editing and reload before saving."}
	}
	seen := map[string]bool{}
	for _, pin := range pins {
		if pin.X == nil || pin.Y == nil || *pin.X < 0 || *pin.X > 1 || *pin.Y < 0 || *pin.Y > 1 || seen[pin.Camera] {
			return bad("Invalid camera position.")
		}
		var exists bool
		if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM cameras WHERE id=?)", pin.Camera).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return bad("Camera no longer exists.")
		}
		seen[pin.Camera] = true
	}
	switch {
	case b != nil:
		_, err = tx.Exec("INSERT OR REPLACE INTO camera_map VALUES(1,?,?,?)", rev+1, b, encoded(pins))
	case rev > 0:
		_, err = tx.Exec("UPDATE camera_map SET revision=?,pins=? WHERE id=1", rev+1, encoded(pins))
	default:
		return bad("Choose a background image first.")
	}
	if err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO audit VALUES(?,?,?,unixepoch())", actor, "map.save", ""); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	return respond(w, 200, object{"revision": rev + 1})
}
