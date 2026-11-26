package recorder

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"howett.net/plist"
)

func command(name string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, name, args...).Output()
}
func ramParent(root string, create bool) (string, error) {
	switch runtime.GOOS {
	case "darwin":
		label := "SF-" + digest(root)[:12]
		parent := filepath.Join("/Volumes", label)
		if _, e := os.Stat(parent); os.IsNotExist(e) && create {
			raw, e := command("hdiutil", "attach", "-nobrowse", "-nomount", "ram://1048576")
			if e != nil {
				return "", e
			}
			device := strings.TrimSpace(string(raw))
			if !regexp.MustCompile(`^/dev/disk[0-9]+$`).MatchString(device) {
				return "", errors.New("unexpected RAM device")
			}
			if _, e = command("diskutil", "eraseVolume", "HFS+", label, device); e != nil {
				command("hdiutil", "detach", device)
				return "", e
			}
		}
		raw, e := command("diskutil", "info", "-plist", parent)
		if e != nil {
			return "", e
		}
		var info struct{ MountPoint, DeviceNode string }
		if _, e = plist.Unmarshal(raw, &info); e != nil || info.MountPoint != parent {
			return "", errors.New("invalid RAM mount")
		}
		raw, e = command("hdiutil", "info", "-plist")
		if e != nil {
			return "", e
		}
		var images struct {
			Images []struct {
				Path    string `plist:"image-path"`
				Entries []struct {
					Device string `plist:"dev-entry"`
				} `plist:"system-entities"`
			} `plist:"images"`
		}
		if _, e = plist.Unmarshal(raw, &images); e != nil {
			return "", e
		}
		for _, image := range images.Images {
			if strings.HasPrefix(image.Path, "ram://") {
				for _, entry := range image.Entries {
					if entry.Device == info.DeviceNode {
						return parent, nil
					}
				}
			}
		}
	case "linux":
		parent := os.Getenv("STILLFRAME_RAM")
		if parent == "" {
			parent = "/dev/shm"
		}
		parent, e := filepath.EvalSymlinks(parent)
		if e != nil {
			return "", e
		}
		out, e := command("stat", "-f", "-c", "%T", parent)
		if e != nil || strings.TrimSpace(string(out)) != "tmpfs" {
			return "", errors.New("motion storage requires tmpfs")
		}
		swaps, e := os.ReadFile("/proc/swaps")
		if e != nil {
			return "", e
		}
		if len(strings.Split(strings.TrimSpace(string(swaps)), "\n")) <= 1 {
			return parent, nil
		}
		dev, e := command("stat", "-c", "%Hd:%Ld", parent)
		if e != nil {
			return "", e
		}
		mounts, e := os.ReadFile("/proc/self/mountinfo")
		if e != nil {
			return "", e
		}
		for _, line := range strings.Split(string(mounts), "\n") {
			a, b, ok := strings.Cut(line, " - ")
			before, after := strings.Fields(a), strings.Fields(b)
			if ok && len(before) > 2 && len(after) > 2 && before[2] == strings.TrimSpace(string(dev)) && strings.Contains(","+after[2]+",", ",noswap,") {
				return parent, nil
			}
		}
	}
	return "", errors.New("verified volatile storage unavailable")
}
func openRAM(root, key string, create bool) (*os.File, error) {
	parent, e := ramParent(root, create)
	if e != nil {
		return nil, e
	}
	path := filepath.Join(parent, "stillframe-"+digest(key)[:20])
	if create {
		if e = os.Mkdir(path, 0700); e != nil && !os.IsExist(e) {
			return nil, e
		}
	}
	p, e := os.Stat(parent)
	if e != nil {
		return nil, e
	}
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	i, e := f.Stat()
	l, le := os.Lstat(path)
	if e != nil || le != nil || !os.SameFile(i, l) || !i.IsDir() || i.Mode().Perm()&0077 != 0 || int(i.Sys().(*syscall.Stat_t).Uid) != os.Getuid() || i.Sys().(*syscall.Stat_t).Dev != p.Sys().(*syscall.Stat_t).Dev {
		f.Close()
		return nil, errors.New("invalid private motion storage")
	}
	return f, nil
}
func validRAM(f *os.File) bool {
	if f == nil {
		return false
	}
	a, e := f.Stat()
	b, err := os.Lstat(f.Name())
	return e == nil && err == nil && os.SameFile(a, b)
}
func (s *Server) stage(key string) (string, error) {
	s.ramMu.Lock()
	defer s.ramMu.Unlock()
	if s.ram != nil && runtime.GOOS == "linux" {
		if _, e := ramParent(s.root, false); e != nil {
			s.ram.Close()
			s.ram = nil
			return "", e
		}
	}
	if !validRAM(s.ram) {
		if s.ram != nil {
			s.ram.Close()
			s.ram = nil
		}
		f, e := openRAM(s.root, key, true)
		if e != nil {
			return "", bad("Cannot provision verified RAM for motion recording.")
		}
		s.ram = f
	}
	return s.ram.Name(), nil
}
func number(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case int64:
		return float64(x)
	case int:
		return float64(x)
	case string:
		n, _ := strconv.ParseFloat(x, 64)
		return n
	}
	return 0
}
func streamURI(c object, path string) string {
	return fmt.Sprintf("rtsp://%s@%s:%d%s", escapeUser(str(c["username"]), str(c["password"])), c["host"], c["port"], path)
}
