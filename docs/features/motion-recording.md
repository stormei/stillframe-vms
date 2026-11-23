# Per-camera motion recording

Scope covers the Python recorder, SQLite configuration, native and container media services, and the served Viewer and Administration pages. Frontdoor and terrasse retain their existing policy. The owner controls calibration and cutover.

## Implementation and acceptance

1. Migrate the legacy recording flag in place. Verify IDs, credentials, grants, retention and recording paths survive reopening the store.
2. Keep MediaMTX 1.21.4 as the live and playback server. Its recorder exposes recording format, segment duration and retention but no pre-trigger memory buffer. Stage short native fMP4 segments on a verified RAM volume and publish complete event segments atomically under the original camera ID. Verify quiet disk behavior, onset, tail extension, reconnect and restart.
3. Prefer delivered camera events and fall back to local CPU frame differencing. Track detector and recorder separately. Verify masks, failure, recovery and independent cameras.
4. Expose policy, settings, detector testing and calibration coverage. Check authorization, normal and empty states, keyboard operation, browser playback and MP4 export with an isolated fixture.

## Acceptance record

| Check | Result |
|---|---|
| Upgrade and recovery | Temporary legacy DB migrated and reopened with Off/Continuous, original IDs, retention and viewer grant. Simulated RAM and configuration-write failures preserved the previous policy. |
| Quiet, onset, extension and tail | A synthetic 15-second H.264 MP4 at 5 fps contains a moving block from 6 to 9 seconds. MediaMTX 1.21.4 produced genuine native fMP4 segments. The CPU decoder and local difference detector triggered from 6.0 through 9.0 seconds. With 3 seconds pre-roll and 2 seconds post-roll, the promoted archive decoded to 15 quiet frames, 15 moving frames and 10 quiet frames. The archive had zero segments before the first trigger. A parallel continuous path produced 14 segments during the same observation. This test used temporary staging in place of the OS RAM mount. |
| Camera separation and resilience | Deterministic tests covered independent event windows, overlap union, detector expiry, camera outage and return, low-stream failure and main-stream recovery, persisted event windows and idempotent promotion after worker restart. |
| Camera events | Synthetic Hikvision and ONVIF replies verified per-channel filtering, matching source tokens and active/inactive delivery. Physical subscription reliability remains unverified. |
| UI | Served HTML and JS exercised in a fixture DOM. Checked focus, mode selection, exclusion edits, failed save and retry, saved-detector test, opening an event in the normal player, footage gaps and focus return. An old-backend fixture retained Continuous and hid unavailable controls. |
| Platform tests | 22 tests ran. The standard suite passed 14 and eight HTTP tests could not bind loopback sockets here. A separate run of all 22 passed with in-process connected socket pairs for HTTP. The native recorder check used the installed binary. |
| Integration boundaries | The installed MediaMTX accepted the generated configuration. Independent decoding verified native H.264 media and the saved lead-in. The real FFmpeg RTSP input, mounted RAM disk, Docker deployment, browser presentation and authenticated MP4 download from a running playback service still require host verification. Local TCP listeners, native RAM disk creation and browser access to local fixture files were restricted. The full FFmpeg executable and Docker were unavailable. |
| Physical rollout | No device or running camera policy was changed. After host verification, leave terrasse on Continuous, enable preview, walk into and out of view, then wait through post-roll. Check one event, the detector source, visible lead-in and tail in the Viewer, and the exported MP4. The owner selects the final policy. |

An independent AI engineering reviewer inspected the worker, configuration, event attribution, native segment continuity and recovery. Changes from review include the required MediaMTX path placeholder, shared volatile storage, camera-source matching, verified detector heartbeats, truncated-segment checks, separation of RAM allocation from SQLite writes, volume identity checks, policy rollback on config-write failure and safe media-service relaunch. No production deployment or physical acceptance was performed.
