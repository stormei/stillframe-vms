# Operator workspace and playback

Keep camera selection, viewing mode and playback time visible together. Give the image the available width for one camera, add a directory for multiple cameras and use a selector on narrow screens. Share the workspace navigation and selection styles with the administration editors.

The embedded browser assets implement the workspace. Archive navigation uses recorder timestamps across media chunks, preserves the selected instant across cameras, and exposes explicit gaps. The native video element retains play, pause and audio controls. The recorder continues to authorize all footage requests.

The browser check used two synthetic cameras and a local MP4. It exercised playback, speed selection, previous recording, timeline zoom, keyboard camera selection, an empty archive and administration navigation. Separate AI source review identified paused playback, archive loading and interval navigation issues addressed in the implementation.

## Milestone 01 · Viewer shell

Scope covers the embedded operator shell, camera directory, transport and event history. The current view is single camera. Saved layouts and synchronized tiles belong to milestone 02. The supplied Perimeter mockup guided panel placement, navigation and colors. Camera inventory, event intervals, coverage and media come from the existing authorized endpoints.

Implementation changed the embedded HTML, CSS and JavaScript. Events docks beside the canvas on desktop, starts collapsed on laptops and uses a native modal sheet on narrow screens. Player controls and the local timestamp including offset stay inside the fullscreen stage. Unknown coverage, outages, motion and unrecorded time use distinct timeline marks.

| Acceptance check | Result |
| --- | --- |
| Directory, camera selection and panel defaults | DOM fixtures passed at simulated widths 1440, 1024 and 390 with 0, 1, 3 and 10 cameras. |
| Panel focus, close and navigation | DOM checks passed for Escape, focus return, preservation of the live player element, and Viewer → Administration → Viewer. Native keyboard traversal, modal containment and rendered layout still need browser verification. |
| Role-specific access, history retries and source recovery | Synthetic mixed-permission checks passed. History failure and retry, event selection from the phone sheet, and restoring the live player after source loss passed. |
| Repository suites | Current macOS verification passed all 26 legacy tests and the Go race suite, including loopback ONVIF and MediaMTX fixtures. |
| Screenshot evidence | The [Perimeter playback capture](perimeter-view.jpg) shows the populated fixture and one camera without retained footage. |
| Independent source review | A separate Codex reviewer found stale event actions during archive refresh, mobile selection leaving the sheet open, and reconnection updating text without replacing the player. All three were addressed. |

Run the focused regression suite with Node and jsdom available to Node's module resolver using `node --test tests/viewer-shell.cjs`. The suite simulates media methods and breakpoint queries. Physical cameras, production restart and deployment were outside this verification run.
