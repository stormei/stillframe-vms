# Standalone Go recorder migration

Preserve the browser API, identity and archive formats. Use SQLite and the existing MediaMTX and FFmpeg processes. Port the recorder in independently verifiable stages. The existing Python recorder stays available for rollback until synthetic end-to-end parity is established.

1. Serve the embedded platform and review assets. Open the same private database and upgrade legacy schema in a transaction.
2. Verify local sign-in, groups, roles, scoped camera inventory and the protected playback/export routes against synthetic recordings and existing-format credentials.
3. Port administration, discovery, media configuration and continuous recording. Port volatile pre-roll, local detection, camera events and restart recovery. Exercise the operation and failure paths before replacing launchers.
4. Keep the data directory explicit when opening an existing installation. A cutover must stop the old recorder and use a stopped-recorder backup. Preserve the database, credentials, IDs, grants and recording paths as one unit.

## Implementation and acceptance

The default macOS launcher and Docker image start `cmd/stillframe`. The binary embeds the browser UI. The recorder package owns HTTP authorization, SQLite transactions, MediaMTX configuration and media requests. Per-camera workers consume local FFmpeg frames and camera events. MediaMTX owns the compressed archive format. The Python recorder is available for rollback.

| Acceptance check | Result |
| --- | --- |
| Reopen an existing-format SQLite fixture | Verified the Python-format password, camera ID, grants and persisted session. |
| Local administration and access | Verified camera inventory filtering, group revocation, stale edits, administrator promotion, password change and denied export. |
| Failed camera configuration write | Verified the database edit rolls back. |
| Camera identity across restart and checkout moves | Verified two cameras through the compiled HTTP server after restart, adoption of a legacy archive, and errors for competing or missing archives. |
| Isolated media workflow | Verified live HLS playlist, motion-triggered archive, authenticated playback and export. FFmpeg decoded quiet footage on both sides of the moving object. |
| Native event filtering | A synthetic ONVIF endpoint verified that one unavailable profile does not hide the next camera channel and that only notifications for the selected video source trigger recording. |
| Verification tools | Go race tests, go vet, shell syntax check and all 26 legacy tests passed on macOS. |
| Deployment checks | The test used a temporary staging directory. Hardware camera behavior, host RAM mounting and Docker deployment need host-side verification. |

A separate AI source review informed corrections to RAM failure handling, segment validation, SQLite read locking, multicast interface selection and file permissions. Synthetic media testing also exposed detector latency that shortened the effective pre-roll. The FFmpeg reader now limits startup probing and decodes using a single input thread. See the platform guide for the stopped-recorder backup and rollback procedure.
