# Saved layouts and synchronized playback

Implement this milestone in the existing Stillframe repository. Read AGENTS.md and docs/vms-prompts/00-master.md first. Inspect the current implementation and retain unrelated edits.

Implement private, named views with single, 2×2 and 3×3 layouts. Save tile assignments by stable camera ID, order and layout per user. Permit duplicate names across users. Recheck current permissions on load and media requests. Support selection, reassignment, maximizing a tile and returning to the same grid. Keep the tenth camera available through the directory or another view.

Give Stillframe one visible transport and an absolute playback clock shared across tiles. Integrate authenticated live and archived media behind a common player interface. Support play/pause, speed, ten-second jumps, previous/next event when data exists, go-to-time, zoom, full screen and Go live. Use a common ruler with one coverage track per camera. A gap keeps the shared time; the affected tile displays its state. Handle buffering, stale responses and clock drift independently per tile. Measure drift with timestamped fixtures and document the correction policy. Preserve pause and speed across media chunks. In live mode allow one tile to replay the last 30 seconds independently, label it Playback and provide a one-click return to live.

Use configured low-resolution streams in the grid where available and full quality for a maximized tile. Limit decoder and request concurrency; release resources on removal or navigation. Preserve archive recording quality.

## Acceptance checks

Save Perimeter, restart the fixture recorder and reopen it. Pause three different timestamped recordings at the same instant, maximize Bakside and return. Scrub across a chunk boundary, a motion gap, midnight and a DST transition. Delay one stream, revoke one camera grant and compare rendered timestamps. Report measured sync error and resource use for 1, 4 and 9 visible tiles.

Deliver working code, appropriate tests, operator documentation and the verification results. Identify anything requiring physical hardware or deployment validation.
