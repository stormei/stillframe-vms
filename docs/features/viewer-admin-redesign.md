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
