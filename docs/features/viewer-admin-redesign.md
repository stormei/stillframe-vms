# Viewer and Administration redesign

Apply the approved two-screen mockup to the Python-served platform. Keep camera IDs, access checks, recording policy and media endpoints intact. The recorder supports continuous recording or off.

1. Move camera selection, live controls, playback and coverage into one Viewer.
2. Pair the Administration inventory with a camera editor. Retain discovery and viewer grants.
3. Align shared review chrome and regenerate the portable output.
4. Verify selection, playback gaps, draft recovery, keyboard access, responsive layout and the platform tests with isolated fixtures.

## Verification results

- Passed synthetic DOM workflows for camera selection, recorded-media URL selection, playback time across cameras, explicit gaps, failed coverage lookup and retry, return to live, camera editor selection, retry with preserved inputs, add/cancel focus and an empty inventory.
- Reviewed the implementation against the Factory Intelligence list/detail layout, header and focus patterns. Updated the shared review header and rebuilt Stillframe.html. Visual inspection at desktop and narrow widths remains pending. Browser launch and local-file preview were restricted.
- Independent AI code review identified asynchronous save and connection-test races and unavailable coverage presented as a gap. Guarded editor responses, blocked duplicate saves and disabled timeline actions until coverage loads successfully.
- Platform suite ran 12 tests. Five passed. Seven HTTP fixture tests could not bind loopback sockets in the sandbox. Physical cameras and real footage were not used.

## Graphite camera wall and camera health editor

The active Go frontend now presents a graphite wall and a compact primary-detail camera editor. Selection, keyboard focus and drag targets have distinct outlines. Wall headings show the latest source and recording activity during live viewing. The editor groups these readings with their check time. The review, Hikvision test and portable viewer use the updated shared review stylesheet.

The [offline comparison template](stillframe-design-comparison.html) shows this direction alongside a Tabler-inspired alternative with the same four synthetic cameras.

Verification covered all 24 DOM fixture checks, including keyboard tile selection, maximization, an offline source, and a live source reporting stopped recording in both workspaces. The recorder binary rebuilt successfully. The platform suite passed 15 of 26 tests directly; 11 socket-dependent checks were blocked by the sandbox. A separate in-process run passed all 11 platform-module tests. Graphical browser launch was blocked, so final visual inspection remains pending. Independent AI code review identified redundant activity updates on the playback timer and a selected-tile drop outline conflict. Both were corrected.

### Operator workflow update

Acceptance checks covered switching away from unsaved camera settings, explicit playback step labels, independent stream and recording status in the directory, timeline investigation in both views, and local exclusion rectangles drawn in image coordinates. The synthetic browser session verified keyboard focus on Keep editing, saving before switching, and simultaneous Live and Recording stopped labels. Automated fixture checks covered rectangle drawing and validation, discard, playback-only review and footage gaps. A separate AI source review identified marked-range recovery, health polling latency and camera snapshot compatibility. The implementation retains marked-range review, runs directory polling independently, and falls back to a dated recording thumbnail. Physical-camera behavior was not exercised.
