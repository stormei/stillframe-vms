package recorder

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"sort"
	"time"

	sqlite "github.com/mattn/go-sqlite3"
)

type principal struct {
	name, role string
	rights     permissions
}

func (u *principal) admin() bool { return u.role == "owner" || u.role == "administrator" }
func digest(v string) string     { h := sha256.Sum256([]byte(v)); return hex.EncodeToString(h[:]) }
func passwordHash(v string, salt []byte) string {
	b, e := pbkdf2.Key(sha256.New, v, salt, 600000, 32)
	if e != nil {
		panic(e)
	}
	return "pbkdf2_sha256$600000$" + hex.EncodeToString(b)
}
func credentials(v any) ([]byte, string, error) {
	p, ok := v.(string)
	if !ok || len([]rune(p)) < 10 || len([]rune(p)) > 256 {
		return nil, "", bad("Choose a password of 10–256 characters.")
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	return salt, passwordHash(p, salt), nil
}
func actor(q queryer, t string) (*principal, error) {
	var u principal
	var raw string
	e := q.QueryRow("SELECT u.name,u.role,u.permissions FROM users u JOIN sessions s ON s.name=u.name WHERE u.enabled=1 AND token=? AND expires>?", digest(t), time.Now().Unix()).Scan(&u.name, &u.role, &raw)
	if errors.Is(e, sql.ErrNoRows) {
		return nil, nil
	}
	if e != nil {
		return nil, e
	}
	if e = json.Unmarshal([]byte(raw), &u.rights); e != nil {
		return nil, e
	}
	if u.rights == nil {
		u.rights = permissions{}
	}
	rows, e := q.Query("SELECT g.permissions FROM access_groups g JOIN memberships m ON m.group_id=g.id WHERE g.enabled=1 AND m.name=?", u.name)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	for rows.Next() {
		var p permissions
		if e = rows.Scan(&raw); e != nil {
			return nil, e
		}
		if e = json.Unmarshal([]byte(raw), &p); e != nil {
			return nil, e
		}
		for c, rs := range p {
			for _, r := range rs {
				if !slices.Contains(u.rights[c], r) {
					u.rights[c] = append(u.rights[c], r)
				}
			}
		}
	}
	return &u, rows.Err()
}
func (s *Server) session(t string) (*principal, error) {
	if t == "" {
		return nil, nil
	}
	tx, e := s.reads.Begin()
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	return actor(tx, t)
}
func (s *Server) limited(key string) bool {
	now := time.Now()
	s.failures[key] = slices.DeleteFunc(s.failures[key], func(t time.Time) bool { return now.Sub(t) >= time.Minute })
	return len(s.failures[key]) >= 10
}
func (s *Server) login(w http.ResponseWriter, d object, setup bool) error {
	s.auth.Lock()
	defer s.auth.Unlock()
	if s.limited("login") {
		return problem{429, "Too many attempts. Retry in one minute."}
	}
	name, e := required(d["name"], 60)
	if e != nil {
		return e
	}
	p := str(d["password"])
	var salt []byte
	var hash string
	var rev, enabled int
	if setup {
		var exists int
		if e = s.db.QueryRow("SELECT count(*) FROM users").Scan(&exists); e != nil {
			return e
		}
		if exists != 0 {
			return bad("Setup already completed.")
		}
		salt, hash, e = credentials(d["password"])
		if e != nil {
			return e
		}
	} else {
		e = s.db.QueryRow("SELECT salt,digest,revision,enabled FROM users WHERE name=?", name).Scan(&salt, &hash, &rev, &enabled)
		if errors.Is(e, sql.ErrNoRows) {
			salt = make([]byte, 16)
		} else if e != nil {
			return e
		}
		if len([]rune(p)) > 256 || subtle.ConstantTimeCompare([]byte(passwordHash(p, salt)), []byte(hash)) != 1 || enabled != 1 {
			s.failures["login"] = append(s.failures["login"], time.Now())
			return problem{401, "Invalid sign-in."}
		}
	}
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if setup {
		res, e := tx.Exec("INSERT INTO users(name,salt,digest,role,cameras) SELECT ?,?,?,'owner','[]' WHERE NOT EXISTS(SELECT 1 FROM users)", name, salt, hash)
		if e != nil {
			return e
		}
		n, _ := res.RowsAffected()
		if n != 1 {
			return bad("Setup already completed.")
		}
	}
	now := time.Now().Unix()
	if _, e = tx.Exec("DELETE FROM sessions WHERE expires<=?", now); e != nil {
		return e
	}
	t := token(32)
	res, e := tx.Exec("INSERT INTO sessions SELECT ?,name,? FROM users WHERE name=? AND enabled=1 AND revision=? AND digest=?", digest(t), now+43200, name, rev, hash)
	if e != nil {
		return e
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return problem{401, "Account changed. Sign in again."}
	}
	if _, e = tx.Exec("INSERT INTO audit VALUES(?,?,?,?)", name, "sign-in", "", now); e != nil {
		return e
	}
	if e = tx.Commit(); e != nil {
		return e
	}
	cookie(w, t, 43200)
	return respond(w, 200, object{"ok": true})
}

func list(v any) ([]string, error) {
	xs, ok := v.([]any)
	if !ok {
		return nil, bad("Expected a list.")
	}
	ss := []string{}
	for _, v := range xs {
		s, ok := v.(string)
		if !ok {
			return nil, bad("Expected text.")
		}
		if !slices.Contains(ss, s) {
			ss = append(ss, s)
		}
	}
	sort.Strings(ss)
	return ss, nil
}
func grants(q queryer, d object) (permissions, error) {
	values, ok := d["permissions"].(map[string]any)
	if !ok {
		return nil, bad("Expected camera permissions.")
	}
	result := permissions{}
	for c, v := range values {
		var exists int
		if e := q.QueryRow("SELECT count(*) FROM cameras WHERE id=?", c).Scan(&exists); e != nil {
			return nil, e
		}
		if exists != 1 {
			return nil, bad("Unknown camera.")
		}
		rs, e := list(v)
		if e != nil {
			return nil, e
		}
		for _, r := range rs {
			if !slices.Contains(allRights, r) {
				return nil, bad("Unknown permission.")
			}
		}
		for _, r := range allRights {
			if slices.Contains(rs, r) || (r == "playback" && slices.Contains(rs, "export")) {
				result[c] = append(result[c], r)
			}
		}
	}
	return result, nil
}
func unique(e error, msg string) error {
	var err sqlite.Error
	if errors.As(e, &err) && (err.ExtendedCode == sqlite.ErrConstraintUnique || err.ExtendedCode == sqlite.ErrConstraintPrimaryKey) {
		return bad(msg)
	}
	return e
}
func conflict() error { return problem{409, "Account or group changed. Reload before editing."} }
func (s *Server) manage(w http.ResponseWriter, r *http.Request, d object, u *principal, t string) error {
	path := r.URL.Path
	post := r.Method == "POST"
	if path == "/api/password" {
		if !post {
			return problem{405, "Unsupported method."}
		}
		return s.changePassword(w, d, u, t)
	}
	if !u.admin() {
		return denied
	}
	var salt []byte
	var hash string
	var e error
	if post && path != "/api/groups" && (path != "/api/users/update" || d["password"] != nil) {
		salt, hash, e = credentials(d["password"])
		if e != nil {
			return e
		}
	}
	pool := s.db
	if !post {
		pool = s.reads
	}
	tx, e := pool.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	current, e := actor(tx, t)
	if e != nil {
		return e
	}
	if current == nil || !current.admin() {
		return denied
	}
	if !post {
		var rows []object
		switch path {
		case "/api/groups":
			rows, e = records(tx, "SELECT * FROM access_groups ORDER BY name")
		case "/api/users":
			rows, e = records(tx, "SELECT name,role,cameras,enabled,revision,permissions FROM users ORDER BY role,name")
		default:
			return problem{405, "Unsupported method."}
		}
		if e != nil {
			return e
		}
		for _, row := range rows {
			row["enabled"] = row["enabled"] == int64(1)
			var p permissions
			if e = dbJSON(row, "permissions", &p); e != nil {
				return e
			}
			if path == "/api/users" {
				var cs []string
				if e = dbJSON(row, "cameras", &cs); e != nil {
					return e
				}
				members, e := records(tx, "SELECT group_id FROM memberships WHERE name=? ORDER BY group_id", row["name"])
				if e != nil {
					return e
				}
				gs := []string{}
				for _, m := range members {
					gs = append(gs, str(m["group_id"]))
				}
				row["groups"] = gs
			}
		}
		if e = tx.Commit(); e != nil {
			return e
		}
		return respond(w, 200, rows)
	}
	name, e := required(d["name"], 60)
	if e != nil {
		return e
	}
	enabled, ok := d["enabled"].(bool)
	if !ok {
		if _, exists := d["enabled"]; exists || path == "/api/users/update" || path == "/api/groups" {
			return bad("Select an account or group status.")
		}
		enabled = true
	}
	if path == "/api/groups" {
		p, e := grants(tx, d)
		if e != nil {
			return e
		}
		g := str(d["id"])
		if _, exists := d["id"]; !exists {
			g = id()
			_, e = tx.Exec("INSERT INTO access_groups VALUES(?,?,?,?,0)", g, name, encoded(p), enabled)
		} else {
			res, err := tx.Exec("UPDATE access_groups SET name=?,permissions=?,enabled=?,revision=revision+1 WHERE id=? AND revision=?", name, encoded(p), enabled, g, d["revision"])
			e = err
			if e == nil {
				n, _ := res.RowsAffected()
				if n != 1 {
					return conflict()
				}
			}
		}
		if e != nil {
			return unique(e, "That group name is already in use.")
		}
		if _, e = tx.Exec("INSERT INTO audit VALUES(?,?,?,?)", current.name, path, name, unix(time.Now())); e != nil {
			return e
		}
		if e = tx.Commit(); e != nil {
			return e
		}
		return respond(w, 200, object{"id": g})
	}
	updating := path == "/api/users/update"
	role := str(d["role"])
	oldRole := ""
	if updating {
		var oldGrants string
		var memberships int
		e = tx.QueryRow("SELECT role,permissions,(SELECT count(*) FROM memberships WHERE name=users.name) FROM users WHERE name=?", name).Scan(&oldRole, &oldGrants, &memberships)
		if errors.Is(e, sql.ErrNoRows) || oldRole == "owner" {
			return conflict()
		}
		if e != nil {
			return e
		}
		if name == current.name {
			return denied
		}
		if _, given := d["role"]; !given {
			if oldRole != "viewer" {
				return bad("Reload the account editor.")
			}
			role = oldRole
		}
		if _, given := d["permissions"]; !given {
			var old permissions
			if e = json.Unmarshal([]byte(oldGrants), &old); e != nil {
				return e
			}
			if memberships > 0 {
				return bad("Reload the account editor.")
			}
			for _, rs := range old {
				if len(rs) != 3 {
					return bad("Reload the account editor.")
				}
			}
		}
	} else if path == "/api/viewers" {
		role = "viewer"
	}
	if !slices.Contains([]string{"administrator", "operator", "viewer"}, role) {
		return bad("Choose Administrator, Operator or Viewer.")
	}
	if c, legacy := d["cameras"]; legacy {
		if _, present := d["permissions"]; present {
			return bad("Use one permission format.")
		}
		cs, e := list(c)
		if e != nil {
			return e
		}
		values := object{}
		for _, c := range cs {
			values[c] = []any{"live", "playback", "export"}
		}
		d["permissions"] = values
	}
	if _, present := d["permissions"]; !present && role == "administrator" {
		d["permissions"] = object{}
	}
	p, e := grants(tx, d)
	if e != nil {
		return e
	}
	gs := []string{}
	if v, ok := d["groups"]; ok {
		gs, e = list(v)
		if e != nil {
			return e
		}
	}
	if role == "administrator" && (len(gs) > 0 || len(p) > 0) {
		return bad("Administrators have full access. Remove scoped grants and groups.")
	}
	legacy := []string{}
	for c, rs := range p {
		if len(rs) == 3 {
			legacy = append(legacy, c)
		}
	}
	sort.Strings(legacy)
	if updating {
		res, e := tx.Exec("UPDATE users SET enabled=?,role=?,cameras=?,permissions=?,revision=revision+1 WHERE name=? AND revision=?", enabled, role, encoded(legacy), encoded(p), name, d["revision"])
		if e != nil {
			return e
		}
		n, _ := res.RowsAffected()
		if n != 1 {
			return conflict()
		}
		if _, e = tx.Exec("DELETE FROM memberships WHERE name=?", name); e != nil {
			return e
		}
		if salt != nil {
			if _, e = tx.Exec("UPDATE users SET salt=?,digest=? WHERE name=?", salt, hash, name); e != nil {
				return e
			}
		}
		if !enabled || role != oldRole || salt != nil {
			if _, e = tx.Exec("DELETE FROM sessions WHERE name=?", name); e != nil {
				return e
			}
		}
	} else {
		_, e = tx.Exec("INSERT INTO users(name,salt,digest,role,cameras,permissions,enabled) VALUES(?,?,?,?,?,?,?)", name, salt, hash, role, encoded(legacy), encoded(p), enabled)
		if e != nil {
			return unique(e, "That username is already in use.")
		}
	}
	for _, g := range gs {
		if _, e = tx.Exec("INSERT INTO memberships VALUES(?,?)", name, g); e != nil {
			var se sqlite.Error
			if errors.As(e, &se) && se.ExtendedCode == sqlite.ErrConstraintForeignKey {
				return bad("Unknown group.")
			}
			return e
		}
	}
	if _, e = tx.Exec("INSERT INTO audit VALUES(?,?,?,?)", current.name, path, name, unix(time.Now())); e != nil {
		return e
	}
	if e = tx.Commit(); e != nil {
		return e
	}
	status := 201
	if updating {
		status = 200
	}
	return respond(w, status, object{"ok": true})
}
func (s *Server) changePassword(w http.ResponseWriter, d object, u *principal, t string) error {
	s.auth.Lock()
	defer s.auth.Unlock()
	key := "password:" + u.name
	if s.limited(key) {
		return problem{429, "Too many attempts. Retry in one minute."}
	}
	var salt []byte
	var old string
	var rev int
	e := s.db.QueryRow("SELECT salt,digest,revision FROM users WHERE name=?", u.name).Scan(&salt, &old, &rev)
	if e != nil {
		return e
	}
	p := str(d["current"])
	if len([]rune(p)) > 256 || subtle.ConstantTimeCompare([]byte(passwordHash(p, salt)), []byte(old)) != 1 {
		s.failures[key] = append(s.failures[key], time.Now())
		return bad("Current password is incorrect.")
	}
	salt, h, e := credentials(d["password"])
	if e != nil {
		return e
	}
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	who, e := actor(tx, t)
	if e != nil {
		return e
	}
	if who == nil {
		return denied
	}
	res, e := tx.Exec("UPDATE users SET salt=?,digest=?,revision=revision+1 WHERE name=? AND revision=?", salt, h, u.name, rev)
	if e != nil {
		return e
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return conflict()
	}
	if _, e = tx.Exec("DELETE FROM sessions WHERE name=?", u.name); e != nil {
		return e
	}
	if e = tx.Commit(); e != nil {
		return e
	}
	delete(s.failures, key)
	cookie(w, "", -1)
	return respond(w, 200, object{"ok": true})
}
