# Shared camera map

Add an administrator-configured raster plan with normalized camera locations, a permission-scoped operator screen, recent motion windows and the existing single-camera Viewer in a dialog.

Implement an additive SQLite layout, an atomic revision-checked save, authenticated image delivery and motion metadata. Add drag and keyboard placement, four lookback windows, polling and dialog teardown in the embedded recorder frontend. Verify persistence, permissions, editing, stale saves, motion timing and player selection with isolated fixtures.

The Go recorder serves the map. Its SQLite table is additive and included in a recorder database backup. An older recorder ignores the layout. Administrators share one background with everyone granted at least one placed camera. Only those cameras appear for that account. Playback permission controls the trigger timestamp. Motion and Continuous preview events count, and a detector-only commissioning test does not. The marker reports detection. Archive availability is checked in the Viewer.

Verification used an isolated database and synthetic images. Recorder checks covered saving and reopening the layout, stale revisions, invalid coordinates, image access after grant revocation, motion timestamps and restricted markers. DOM checks covered camera placement, keyboard movement, all four lookbacks, retry after a save failure, opening and closing the dialog and focus return. Separate AI code review identified file selection, fractional timestamps, image revisions, embedded layout and startup navigation races, addressed during implementation. The design uses Factory Intelligence's shared navigation and contextual edit controls. Real-browser visual acceptance and physical-camera footage were not verified.
