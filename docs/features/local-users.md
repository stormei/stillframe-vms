# Local user management

## Scope and acceptance

Extend the recorder's existing owner and viewer accounts. The owner and named administrators can create an administrator, operator or viewer, inspect access, change grants, reset a viewer password and disable or re-enable an account. All signed-in users can change their own password with their current password. Verify authorization on the HTTP boundary, concurrent edits, session revocation, migration, empty states and keyboard operation.

## Architecture

The browser presents the effective account settings. The Python API identifies the actor from an opaque session cookie and accepts the owner and administrator roles for account administration. SQLite holds local identities, salted PBKDF2 password verifiers, hashed session tokens and viewer grants referencing stable camera IDs. Original camera grants migrate to all three actions. See [group and camera permissions](group-access.md) for the current authorization model. The owner has all-camera access. Usernames stay fixed. Changing a role revokes active sessions. The original owner role is protected. Deactivation preserves identity and grants. Account changes operate independently of recorder workers and camera credentials.

Use one named account per viewer and grant only the cameras that person needs. Keep the owner account for administration. Future directory sign-in should map an external issuer and subject to a stable local identity while retaining the recorder's camera authorization.

## Implementation and recovery

Add account status and revision columns transactionally. Existing users start enabled at revision zero. Reject stale administrative saves. Check the current password for self-service changes. Resetting a password or disabling an account invalidates all its sessions in the same transaction. Grant changes take effect on subsequent media requests. Bytes already delivered or buffered can still be viewed.

Back up the stopped recorder's private data before upgrade. Restore the entire backup with the associated application version for rollback. An old binary ignores disabled status. After a restore, review grants and account status before reopening the recorder because the backup may predate a revocation.

## Verification and review

- A legacy SQLite fixture migrated and reopened with its password and original camera grants. The HTTP lifecycle fixture covered owner protection, grant removal, password changes, disable/re-enable, session invalidation and stale revision rejection.
- The standard suite ran 24 tests. Fifteen passed and nine required a loopback listener that the sandbox refused. A separate in-process HTTP transport exercised the real request handler with temporary databases. All nine tests in the platform test module passed through this harness, including the standalone migration test.
- Separate AI source review identified password verification holding a database write lock, repeated password attempts, stale camera inventory, asynchronous selection, narrow-screen password access and sign-out after revocation. The implementation addresses these issues. A browser walkthrough, including keyboard focus and save failure, remains pending because local browser launch and fixture navigation were restricted.
- The list and adjacent editor use the existing Factory Intelligence layout. Account management lives in the authenticated recorder frontend. The standalone footage review demo and camera test viewer have no account database.
- Qualified human security review is pending before merge or release.


## Named administrator and operator roles

The existing role column accepts three assignable roles. Initial setup is the only route that creates the owner. The account editor defaults to Viewer. Promotion removes scoped assignments, and demotion accepts explicit grants in the same transaction. User and group mutations recheck the acting administrator session inside the write transaction. The legacy viewer creation endpoint continues to create viewers. Server-side diagnostics permit an operator to test only a currently assigned camera. Stored camera credentials remain on the recorder.

Verified with all 26 platform tests and an isolated browser walkthrough from owner to named administrator to scoped operator. The HTTP tests exercise all three assignable roles, disabled creation, owner protection, operator diagnostics, demotion and a privileged write racing with demotion. Separate AI source review identified inactive-account provisioning, hidden administrator grants and concurrent revocation. Regression checks cover each correction. The browser verified keyboard entry and the empty group state. Physical cameras were outside the fixture. Qualified human security review remains pending before release.
