# Unified Viewer

Bring layout selection, spatial navigation and camera activity into Viewer. Keep the existing IDs, grants, layout formats and shared map. Administration owns shared view design and system logs.

Implement contextual navigation, preserve the playback instant through camera and surface changes, group assigned and private views, and support map and activity widgets. Verify layout persistence, scoped history, retained footage, gaps, focus and empty states with isolated fixtures.

## Verification

| Acceptance check | Result |
|---|---|
| Select assigned and private layouts from Viewer | Angular fixture verified both groups and opened the assigned Patrol view. |
| Follow motion between cameras | Activity played the first retained instant. A map marker opened Driveway at that instant, displayed its gap, and preserved Patrol. Back to live restored live mode. |
| Design and persist views | GridStack editing, assignment, retry and import passed in the frontend fixtures. The Go fixture reopened Map and Activity widgets after a recorder restart and verified camera grants and assignment revocation. |
| Separate camera activity and system logs | Go fixtures verified view-scoped event queries, successful sign-in auditing and denial of the audit endpoint to viewers. |
| Map editing and recovery | Fixture verified keyboard placement, focus return, failed save, retry, discard and unavailable map. |

An independent AI source review identified map draft loss, implicit live fallback, mobile inspector dismissal, stale search scope and inconsistent event lead-in. The implementation addresses these findings. The full Angular build and 35 DOM tests passed. The recorder compiled and its Go suite passed with two socket-based tests explicitly excluded. The unrestricted Go and legacy Python suite runs encountered sandbox loopback binding restrictions. The Python run passed 15 of 26 tests. A Chrome launch stopped before visual checks could run. No physical camera or running recorder was used.
