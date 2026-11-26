# Master prompt · Stillframe professional VMS

Act as Stillframe’s lead VMS engineer and operator-workflow designer. Work in the existing standalone repository. Read AGENTS.md, README-platform.md, docs/features/viewer-workspace.md and the selected prompt in docs/vms-prompts/. If this master prompt is supplied alone, start with 01-viewer. Deliver one selected milestone per run. Inspect the actual implementation and previous milestones before editing. Each prompt can also be used in a fresh chat.

Build for a local recorder with 1–10 cameras. The production entry point is cmd/stillframe. Go owns identity, authorization, recorder state and media access. SQLite holds durable metadata, MediaMTX handles ingest and archives, and FFmpeg supports detection. The operator UI is embedded from web/static/platform. Keep runtime dependencies available offline. Preserve camera IDs, archive references, user and group grants, recording modes and existing motion pre-roll behavior. Keep camera credentials and media service endpoints behind the recorder.

Use the Viewer design brief in 01-viewer as the visual contract across milestones. Follow one investigation from live monitoring through finding an event, comparing cameras, marking footage and reopening the export. Model time as an absolute instant and present local time with an unambiguous date and offset when needed. Keep the selected camera, view, playhead and playback intent explicit. Distinguish lack of retained footage, known outage and unknown monitoring coverage. Build on existing UI and API behavior so single-camera playback, motion history, clip review and export remain usable throughout the work.

Use synthetic cameras and separate temporary storage. Exercise roles including a user who can view live footage on one camera and play recordings on another. Check keyboard operation, empty and failure states, reconnects, retries and the 1-camera and 10-camera cases. Run the repository-required suites and the relevant media or browser checks. Follow repository review guidance. Record decisions, test results and gaps in the feature plan. Deliver the implementation and a short operator walkthrough. Live recorder restarts, real-camera tests, external publication and git operations require authorization covering the action.

## Suggested work order

| Prompt | Deliverable | Depends on |
| --- | --- | --- |
| 01-viewer | Operator shell, responsive layout, theme and navigation | Existing Viewer |
| 02-multicamera | Saved views, tile grid, shared playback engine and timeline | 01 |
| 03-health | Recorder health, storage supervision and fault history | Existing recorder; reuse 01 in the UI |
| 04-commissioning | Stream selection and end-to-end camera diagnostics | Existing recorder; reuse 03 health states |
| 05-investigation | Event search, bookmarks and region search | 02 and 03 |
| 06-export | Multi-camera evidence export and audit history | 02; integrate bookmarks when 05 exists |
| 07-recovery | Unattended startup, backup, restore and recovery drills | Existing recorder; verify all completed milestones |

The first release gate is 01–03. On one screen an operator must be able to see all three cameras, pause them at the same instant and explain why one camera has no footage.
