# Group and camera permissions

Owner administration manages local viewer groups, membership and direct per-camera grants. Effective rights are the union of direct rights and active group rights. New assignments default to empty. Export includes playback so a viewer can locate the requested footage. Live viewing is independent. Disabled users cannot sign in. Disabling a group removes its contribution from every member, including active sessions.

Implementation covers SQLite migration, transactional membership updates, request-level authorization, distinct export and player routes, owner editors, viewer controls and regression fixtures. Acceptance includes legacy grant preservation, additive memberships, immediate revocation, stale edits and direct requests to unauthorized media routes.

## Persistence and recovery

SQLite stores per-camera rights by stable camera ID on users and groups. Membership rows refer to a fixed user name and a generated group ID so a group rename preserves assignments. The server reads the session and active grants from one SQLite snapshot on each request. Revisions reject concurrent writes to the same account or group. The protected owner and named administrators manage groups. Operators and viewers use scoped grants. Operators may also run a connection test on assigned cameras. Groups are flat and support reversible deactivation. Editing a viewer shows both direct and inherited rights.

The migration expands each existing camera grant to all three rights in one transaction. New viewers and groups start with no grants unless explicitly assigned. Back up the stopped recorder's private state before upgrading. Restore the complete backup with its matching binary for rollback and reconcile later revocations before restoring access.

Playback requests deliver up to sixty seconds of media each. Export authorizes the recorder's marked-clip download and clip review workflows. Clients can retain media they receive for playback. Removing access blocks future requests while already-delivered bytes remain available.

## Verification

All 25 platform tests passed, including migration, grant unions, immediate group revocation in an existing session, stale group updates, permission-specific HTTP routes and validation rollback. A browser walkthrough against an isolated recorder covered the empty group list, keyboard entry into the group editor, creating a live-only group, retaining a duplicate-name edit after failure, assigning the group to a viewer and signing in with only live controls visible. Media services and camera data were synthetic.

A separate AI source review identified disabled-account preview accuracy, stale viewer inventory and the browser's native download affordance. The editor now previews disabled access as empty, entering Viewer refreshes the inventory, and the playback control requests suppression of native download. Qualified human review remains pending before release.
