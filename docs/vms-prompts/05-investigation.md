# Event search, bookmarks and region-based investigation

Implement this milestone in the existing Stillframe repository. Read AGENTS.md and docs/vms-prompts/00-master.md first. Inspect the current implementation and retain unrelated edits.

Build the collapsible Events panel and a searchable historical view. Filter by authorized cameras, time range and event type. Show thumbnail, camera, event type, exact time and duration. Keep filtering, selection, scroll and playback context when opening a result or returning from clip review. Selecting motion opens available pre-roll; distinguish missing footage from a failed thumbnail. Separate motion observations from actionable faults. Integrate acknowledgement with the health workflow.

Add persistent bookmarks with title, note, camera IDs, start/end, author and creation time. Enforce current camera access on metadata, thumbnails and playback. Clearly label expired footage. Make bookmark visibility and edit permissions explicit. Add region search as a second deliverable within this milestone. Let an operator draw a rectangle on archived footage, search a bounded camera/time range and reopen matches. Inspect the existing clip-level Find a change implementation. Define whether results represent change from a reference or motion within a region. Cap resource use, show progress and support cancellation. Keep the recorder responsive during analysis.

## Acceptance checks

Find a synthetic event on Bakside, play its lead-in, bookmark it, switch views and reopen it. Revoke access and verify the result, thumbnail and bookmark no longer expose the camera. Use a fixture with movement inside and outside a rectangle and report hits, misses and elapsed time. Cancel a search during recording.

Deliver working code, appropriate tests, operator documentation and the verification results. Identify anything requiring physical hardware or deployment validation.
