# Administrator dashboard designer

Administration owns a widget palette, a 12-column snap grid, geometry controls, named layouts and account assignment. Viewer opens assigned layouts and existing private views. Dashboard assignment conveys no camera rights. Camera widgets use the existing wall media and playback paths; additional widget types are a local clock and a text note.

Implement additive SQLite tables and revision-checked saves, then the grid editor, read-only wall rendering and template interchange. Verify placement, resize, bounds, overlapping tiles, failed saves, assignment, camera grant revocation, and legacy view access with isolated fixtures.

## Delivery and verification

The Go recorder adds dashboards and account assignments in the existing schema transaction. Existing workspace items and camera identifiers are retained. Dashboards and assignments reopened after a recorder restart in a temporary database. Assignment and geometry changes commit together. Invalid recipients, overlapping widgets and stale revisions were rejected in API fixtures. An unassigned dashboard was removed from Viewer, and an assigned dashboard exposed only authorized camera IDs.

The 26 synthetic browser-DOM tests passed, including drag placement, pointer and keyboard resizing, selection focus, assignment, save retry, import/export, mobile navigation and empty/unavailable camera states. Seven non-network recorder tests passed. The full Go run stopped at the ONVIF test because its fixture could not open a socket. The Python suite passed 15 of 26; the other 11 could not bind local test sockets. Graphical inspection and physical-camera checks remain unverified.

Independent AI source review covered authorization, revision handling and the two frontends. Fixes included a bounded larger save request, refreshing assignments when entering Viewer, preserving tile reading order on mobile, separate save/refresh feedback, and explicit reload after an edit conflict. Human review of dashboard authorization is required before release.

## GridStack and camera previews

GridStack 11.5.1 runs locally in the administrator canvas. Saved layouts retain the 12-column coordinates. The palette uses authorized JPEG snapshots as drag previews. Cameras without a supported snapshot show “Snapshot unavailable”; placing one on the canvas still uses the authenticated live-wall endpoint. Moving tiles retains the mounted player. Leaving the editor releases players and the clock timer.

Clock and text tiles support three font sizes, alignment, foreground and background colors. The server validates these optional fields and returns the saved values to Viewer. Existing layouts use type-specific defaults. The dashboard DOM fixture loaded the distributed GridStack library, checked position and size changes, camera-player identity, preview teardown, appearance edits and export/import. Independent AI review identified an asynchronous editor-close race and the snapshot compatibility limit; visibility guards and explicit snapshot feedback address those findings.

## Removing widgets

Use the × in a tile header, the inspector’s Remove button, or Delete or Backspace while the tile has keyboard focus. Undo restores the last removed tile before the next edit or save. Save dashboard commits the layout, including an empty canvas. Camera configuration, recordings and account assignments are independent of tile removal. Import, export and reload are under Layout tools.
