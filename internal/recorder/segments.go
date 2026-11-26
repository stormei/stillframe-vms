package recorder

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func segmentTime(name string) (time.Time, error) {
	s := strings.TrimSuffix(name, ".mp4")
	if len(s) > 19 {
		s = s[:19] + "." + s[20:]
	}
	return time.Parse("2006-01-02_15-04-05.000000Z0700", s)
}

type segment struct {
	start, end float64
	stream     string
	seq        uint64
}

func inspectSegment(f *os.File, start float64) (segment, bool) {
	var result segment
	info, e := f.Stat()
	if e != nil {
		return result, false
	}
	size := info.Size()
	var header [8]byte
	var offset int64
	pending, seen := false, false
	for offset < size {
		if _, e = f.ReadAt(header[:], offset); e != nil {
			return result, false
		}
		length := int64(binary.BigEndian.Uint32(header[:]))
		if length < 8 || length > size-offset {
			return result, false
		}
		kind := string(header[4:])
		if offset == 0 && kind != "ftyp" {
			return result, false
		}
		switch kind {
		case "moov":
			if length > 1<<20 || length < 36 {
				return result, false
			}
			b := make([]byte, length)
			if _, e = f.ReadAt(b, offset); e != nil || string(b[12:16]) != "mvhd" || b[16] != 0 {
				return result, false
			}
			scale, ticks := binary.BigEndian.Uint32(b[28:32]), binary.BigEndian.Uint32(b[32:36])
			if scale == 0 || ticks == 0 {
				return result, false
			}
			i := bytes.Index(b, []byte{0, 0, 0, 52, 'm', 't', 'x', 'i', 0, 0, 0, 0})
			if i < 0 || i+52 > len(b) {
				return result, false
			}
			result = segment{start, start + float64(ticks)/float64(scale), hex.EncodeToString(b[i+12 : i+28]), binary.BigEndian.Uint64(b[i+28 : i+36])}
		case "moof":
			if pending {
				return result, false
			}
			pending = true
		case "mdat":
			if !pending {
				return result, false
			}
			pending = false
			seen = true
		}
		offset += length
	}
	return result, seen && !pending && result.end > start
}
func publishSegment(f *os.File, target string) error {
	if _, e := os.Stat(target); e == nil {
		return nil
	} else if !os.IsNotExist(e) {
		return e
	}
	dir := filepath.Dir(target)
	if e := os.MkdirAll(dir, 0700); e != nil {
		return e
	}
	out, e := os.CreateTemp(dir, ".motion-*")
	if e != nil {
		return e
	}
	defer os.Remove(out.Name())
	if _, e = io.Copy(out, f); e == nil {
		e = out.Sync()
	}
	ce := out.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return os.Rename(out.Name(), target)
}
