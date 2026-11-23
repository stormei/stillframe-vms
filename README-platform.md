# Stillframe camera platform

Open http://127.0.0.1:7080 on the recorder host. On the first visit create the Stillframe owner account. This account controls access to the application. Camera credentials are independently used by the recorder.

## Run locally on macOS

Launch Start-Stillframe.command. Homebrew supplies MediaMTX and FFmpeg if needed. The launcher uses Python 3 and the system SQLite library. It seeds one Hikvision at 192.168.1.64 on channel 101 using a hidden terminal prompt on fresh installs. Existing saved credentials are reused. Test with Administration → Cameras → Test saved connection. RTSP socket connectivity and authenticated JPEG retrieval are reported independently. The definitive video test is playing live footage and reopening a recorded interval.

## Containers

Run docker compose up --build -d. The application and MediaMTX share a private network namespace. Only the application port is published on the host loopback interface. Create the platform owner, then add the Hikvision in Administration with its LAN IPv4 address, RTSP port 554, channel 101, camera username and password. Enable recording to retain footage. Docker uses a named volume distinct from the native installation.

## Application

The runnable backend is Python with SQLite. The desktop frontend is served as static browser modules with Factory Intelligence styling. The earlier Go/SvelteKit review preview is retained in cmd/ and web/src/routes/. This release uses HLS for live video and the playback API for recorded intervals. The Viewer places the selected camera, playback controls and recording timeline in one workspace. Choose Recordings to open recent footage or select a time on the timeline. Switching cameras during playback keeps the selected instant. Blue intervals indicate available footage. Back to live returns to the selected stream. Expand Export or review a clip to mark a continuous recorded interval. Review opens a clip in the visual change finder. In Administration, select a camera beside its editor. Choose Off, Continuous or Motion recording, set retention, or expand Connection settings to edit the stream. Search network for cameras is available beneath the editor. Manage local accounts in Administration → Users. The status line reports source connectivity, detector health, recording activity and the last observed write. The MediaMTX admin API and its media services are bound to loopback and use an application-generated service password.

Native private state lives beside the project under .stillframe-local unless STILLFRAME_DATA is set. Credentials are stored in the protected local database and media configuration and are readable by the recorder host account. Keep the entire data directory out of source control, downloads and shared backups. The test camera defaults to one day of continuous recording. This build uses time-based retention; free-space quotas and notifications are pending. Services are local-only by default and intended for evaluation.

## Local users and camera access

Sign in as the owner and open **Administration → Users → Add viewer**. Enter a unique username and password, select the cameras the person needs, and save. An empty selection permits sign-in with no footage access. Each selected camera grants live view, playback and MP4 export together.

Select an existing viewer to change camera access, reset their password or clear **Account enabled**. Disabling a viewer or changing a password signs out all sessions for that account. Grant edits take effect on the next camera request. To change your own password, select your username in the header and enter your current password.

The existing owner and viewers migrate automatically. Use one named viewer per person and reserve the owner for administration. The [local user architecture and recovery notes](docs/features/local-users.md) describe the authorization boundary, future directory integration and rollback.

## Motion recording and calibration

In **Administration → Cameras**, select a camera. To calibrate an existing continuous camera, leave **Continuous** selected, enable **Preview motion events**, and save. Walk into the scene, pause briefly, and move again. Check the active detector and last motion time. **Recordings** shows the event windows for the selected hour. Select an event to play its lead-in. The projection counts the union of pre-roll and post-roll windows in that hour. The actual recording can extend to the surrounding keyframes. The administration summary covers the past 60 minutes. **Test saved detector** runs for 90 seconds even with recording off.

Choose **Motion** and save when ready. Defaults are 5 seconds before motion and 20 seconds after the last trigger. Set the local sensitivity and excluded rectangles under **Motion detection settings**. Each rectangle uses left, top, right and bottom percentages of the image. The recorder tries the configured low-resolution path or the matching Hikvision substream, then falls back to decoding the main stream. Exclusions apply to the local detector. Camera-originated event regions are managed on the camera. Full-resolution video always comes from the configured recording stream.

The worker checks for delivered, source-matched ONVIF PullPoint or Hikvision motion notifications. The local detector stays available for failover. Live view uses the original camera path in every mode. The timeline separates monitored time, detected events, recorded footage and outages. Time outside recorded monitoring observations has unknown detector coverage. The archive lists completed native segments. Click **Refresh recordings** after the post-roll to see the complete interval.

MediaMTX 1.21.4 records a second loopback-only path into verified volatile storage. The worker retains compressed, keyframe-aligned fMP4 segments in a shared 512 MiB macOS RAM disk or Docker shared memory, and atomically copies complete event segments into the original camera archive. Idle video expires from RAM. SQLite persists event times and health observations. A cold restart loses the volatile pre-buffer and a brief warmup follows reconnection. Surviving RAM segments can complete a persisted event window after a process restart. The owner sees a save error if the recorder cannot provision the RAM volume. Short camera keyframe intervals (typically 1–2 seconds) give finer timing. Ten high-bitrate cameras with long pre-roll can exhaust the shared volume. Docker mounts one private tmpfs in both services. Set `STILLFRAME_TMPFS_OPTIONS` to adjust its size. Linux hosts running natively can set `STILLFRAME_RAM` to a dedicated tmpfs. When Linux swap is active, the mount must have the `noswap` option. On older kernels without that option, the shared volume can use `size=512m,mode=0700` on a host with swap disabled.

### Migration and recovery

On first startup the recorder adds settings to the existing SQLite database in a transaction. The previous recording flag maps to Continuous or Off. Camera IDs, grants, retention and archive paths keep their original values. Back up the private data directory using the existing host backup procedure before upgrading. When reverting to an older binary, first select Continuous for any Motion camera that should keep recording. Older binaries interpret its legacy flag as Off. A stopped-recorder backup restores the prior configuration as a unit. Existing footage remains in the camera's archive.

## Validation

Run python3 -m unittest discover -s tests. HTTP tests use a temporary database and independent sessions. They check setup, access control, masked credentials, persistence and authenticated media routing using fixture responses. The camera smoke test is separate: Test Hikvision.command verifies a physical RTSP stream, decoded HLS frames and a playable MP4 on a LAN-connected Mac. A passing fixture test does not establish physical connectivity.

Run `python3 tools/verify_motion.py` on the recorder host for the isolated loopback detection and MP4 export check. It uses a temporary camera database, synthetic H.264 input, independent media ports and its own RAM workspace.
