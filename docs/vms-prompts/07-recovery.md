# Unattended operation, backup and tested restore

Implement this milestone in the existing Stillframe repository. Read AGENTS.md and docs/vms-prompts/00-master.md first. Inspect the current implementation and retain unrelated edits.

Implement unattended startup and recovery for supported native and Docker deployments. Preserve the canonical data location and protect against two recorder instances using the same archive. Supervise media services with bounded restart and visible degraded health. Define readiness using the API, metadata store and media readiness. Preserve ongoing access to historical footage where possible during camera outages.

Provide an administrator backup and restore workflow for settings, accounts, grants, camera IDs, saved views, bookmarks, audit data and archive references. Distinguish configuration-only backups from backups containing footage. Use a consistent SQLite backup or a documented quiesced snapshot. Protect secrets and backup permissions. Include a versioned manifest, integrity checks, disk-space preflight, restore to an empty destination and rollback. Report the effect of a restart on volatile motion pre-roll. Document service installation, recovery objectives measured in tests and the upgrade procedure.

## Acceptance checks

In isolation stop and restart the recorder, kill the media process, simulate a missing data volume and restore to a fresh host directory. Compare inventory IDs, effective grants, views, audit records and bookmarks. Sign in as a scoped viewer, reopen a known clip and verify new recording resumes. Reject a corrupt or incompatible backup without damaging the destination. State which operating systems and deployment paths were exercised.

Deliver working code, appropriate tests, operator documentation and the verification results. Identify anything requiring physical hardware or deployment validation.
