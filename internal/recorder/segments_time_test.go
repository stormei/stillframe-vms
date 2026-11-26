package recorder

import (
	"testing"
	"time"
)

func TestSegmentTimeZones(t *testing.T) {
	want := time.Date(2026, 11, 26, 18, 14, 28, 174561000, time.UTC)
	for _, name := range []string{
		"2026-11-26_18-14-28-174561Z.mp4",
		"2026-11-26_18-14-28-174561+0000.mp4",
		"2026-11-26_19-14-28-174561+0100.mp4",
		"2026-11-26_13-14-28-174561-0500.mp4",
	} {
		got, err := segmentTime(name)
		if err != nil || !got.Equal(want) {
			t.Errorf("segmentTime(%q) = %v, %v; want %v", name, got, err, want)
		}
	}
}
