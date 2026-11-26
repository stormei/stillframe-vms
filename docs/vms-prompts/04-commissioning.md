# Camera commissioning and diagnostics

Implement this milestone in the existing Stillframe repository. Read AGENTS.md and docs/vms-prompts/00-master.md first. Inspect the current implementation and retain unrelated edits.

Implement an administrator workflow for discovery or manual entry, authentication, main-stream selection, optional detector substream and recording policy. Query ONVIF profiles when supported. Allow manual RTSP paths and editable vendor presets. Include D-Link DCS-4605EV examples /live1.sdp and /live2.sdp alongside Hikvision channel paths. Verify the operator-selected URI on the target camera. Treat preset values as candidates.

Display explicit pass, failed, skipped or unsupported results for reachability, authentication, main-stream frame decode, substream decode, detector observation and first playable archive. Explain the remedy beside each failed step. Support cameras without snapshots or native events. For a motion test, tell the operator when to move and show which detector triggered, last motion, pre/post-roll and a link to the resulting interval. Require an explicit action for a test recording and identify its retention. Keep drafts on failure. Editing stream paths must preserve the camera ID, grants and archive. Keep credentials out of UI diagnostics, URLs displayed to users and logs.

## Acceptance checks

Commission two synthetic devices with different RTSP paths. Exercise wrong password, reachable port with invalid stream, absent ONVIF, local detector fallback and successful recorded playback. Cancel a new draft and fail an edit to an existing camera. Verify inventory and historical references after retry.

Deliver working code, appropriate tests, operator documentation and the verification results. Identify anything requiring physical hardware or deployment validation.
