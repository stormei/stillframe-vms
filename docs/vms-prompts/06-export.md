# Multi-camera evidence export and audit history

Implement this milestone in the existing Stillframe repository. Read AGENTS.md and docs/vms-prompts/00-master.md first. Inspect the current implementation and retain unrelated edits.

Build a range-selection workflow on the shared timeline. Mark in/out, choose authorized cameras, preview the exact coverage and gaps, then queue an export. Keep existing single-camera MP4 export. For multiple cameras create a documented package with independently playable media, a readable manifest containing stable camera identifiers, names, requested and actual time ranges, offsets, gaps and SHA-256 checksums. State what those checksums verify. Expose job progress, cancellation, failure and retry. Bound temporary storage, clean abandoned jobs and publish completed artifacts atomically.

Authorize export per camera at submission and download. Define handling of mid-job revocation. Record actor, action, target, time, result and job ID in a durable audit history. Include account/grant edits, camera configuration changes, export creation and download. Restrict audit access and omit credentials and tokens. Keep ordinary motion events in their own history.

## Acceptance checks

Export a three-camera interval spanning a gap and a timezone offset change. Reopen every MP4 independently, compare actual frame times with the manifest and verify checksums. Exercise disk failure, cancellation, restart, repeated download and revoked export access. Demonstrate that the audit record identifies who exported which interval.

Deliver working code, appropriate tests, operator documentation and the verification results. Identify anything requiring physical hardware or deployment validation.
