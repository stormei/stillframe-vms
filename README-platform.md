# Stillframe camera platform

Open http://127.0.0.1:7080 on the recorder host. On the first visit create the Stillframe owner account. This account controls access to the application. Camera credentials are independently used by the recorder.

## Run locally on macOS

Launch **Start-Stillframe.command**. It runs the Go recorder with MediaMTX and FFmpeg. On a development Mac, Homebrew supplies missing tools and the launcher builds the recorder with Go and a C compiler. A prebuilt binary at `.stillframe-build/stillframe` can run with the media tools and no Go installation. Fresh installs start with an empty inventory. Add a camera in Administration after creating the owner. Test with Administration → Cameras → Connection settings → Test saved connection. RTSP socket connectivity and authenticated JPEG retrieval are reported independently. The definitive video test is playing live footage and reopening a recorded interval.

## Containers

Run docker compose up --build -d. The application and MediaMTX share a private network namespace. By default, only the application port is published on the host loopback interface. To enable direct HTTP access on a trusted LAN, set `STILLFRAME_LAN_IP` to the server’s private IPv4 address in the Compose project’s `.env` file and rebuild. Both the embedded frontend and API are served from `http://<server-ip>:7080`. The configured address must belong to the server. HTTP carries sign-in and video traffic without encryption. Create the platform owner, then add the Hikvision in Administration with its LAN IPv4 address, RTSP port 554, channel 101, camera username and password. Enable recording to retain footage. Docker uses a named volume distinct from the native installation.

## Application

The Go executable embeds the browser application and uses SQLite for local accounts, camera configuration and event history. The Go demo in cmd/camera and the static review preview share the Angular recording-review workspace. This release uses HLS for live video and the playback API for recorded intervals. The Viewer places the selected camera, playback controls and recording timeline in one workspace. Choose Playback to open recent footage or select a time on the timeline. Use the camera directory on desktop or the camera selector on smaller screens. The player provides ten-second jumps, previous and next recording, full screen and speeds from 0.5× to 4×. Set the timeline window to 15 minutes, one hour or six hours. Switching cameras during playback keeps the selected instant. Blue intervals indicate available footage. Live returns to the selected stream. Expand Export or review a clip to mark a continuous recorded interval. Review opens a clip in the visual change finder. In Administration, select a camera beside its editor. Choose Off, Continuous or Motion recording, set retention, or expand Connection settings to edit the stream. Search network for cameras is available beneath the editor. Manage local accounts in Administration → Users. The status line reports source connectivity, detector health, recording activity and the last observed write. The MediaMTX admin API and its media services are bound to loopback and use an application-generated service password.

New native installations use the user configuration directory (on macOS, `~/Library/Application Support/Stillframe`). Set `STILLFRAME_DATA` or pass `-data` to select a specific installation. Credentials are stored in the protected local database and media configuration and are readable by the recorder host account. Keep the entire data directory out of source control, downloads and shared backups. This build uses time-based retention; free-space quotas and notifications are pending. Services are local-only by default and intended for evaluation.

### Missing camera after moving the project

The Go launcher recognizes the previous `../.stillframe-local/platform.sqlite` location. On first adoption it creates a persistent link from the stable location to the existing data directory. Keep that directory in place. If the checkout already moved before adoption, select its original data directory explicitly with `STILLFRAME_DATA`. If two databases are present, the launcher asks you to select one. Compare the two inventories before running discovery again. To recover one legacy Off or Continuous camera, run `python3 tools/recover_legacy_camera.py OLD_DB CURRENT_DB CAMERA_NAME` for a read-only preview. Stop the recorder, repeat with `--apply`, then restart Stillframe. Recovery keeps the original camera ID, skips an already-configured stream and preserves current accounts and grants. Historical footage stays in its original archive. Users with scoped access need a grant for the restored camera.

## Local users and camera access

In **Administration → Users → Add user**, select a role. Existing accounts keep their roles, grants and group memberships.

| Role | Access |
|---|---|
| Administrator | Full access to every camera, discovery, recording settings, users and groups. Can appoint other administrators. |
| Operator | Uses direct and group camera grants. Can also test the saved connection of an assigned camera from Viewer. The test returns connection status. |
| Viewer | Uses direct and group grants for live viewing, playback and export. |

The original owner retains full rights and is protected from demotion, disabling and administrative password resets. A named administrator can be managed by the owner or another administrator. Changing a role signs the affected user out on all devices. Promotion clears scoped grants. On demotion, choose the groups and camera rights the account should retain.

Open **Administration → Users → Add group** as an administrator. Name the group, choose its permissions for each camera and save. Select **Add user** or open an existing viewer, tick their groups and save. A viewer can belong to multiple groups. Use direct grants for individual exceptions. The **Effective access** column previews the union of direct permissions and enabled groups. A cleared direct checkbox can still correspond to inherited access.

| Permission | What it allows |
|---|---|
| Live view | Live stream, snapshot and source status for the selected camera |
| Playback | Recording timeline, motion history and playback in the viewer |
| Export | Playback plus marked MP4 clips and clip review |

For example, grant a shift group live view of the workshop, then give an incident investigator playback on that camera through a second group. Grant export separately to people who need to produce clips. Users with no grants can sign in and see an empty camera list.

To revoke a group's contribution for everyone, clear **Group enabled** and save. To remove one viewer, open their account and clear that membership. Remaining memberships and direct grants still apply. The recorder checks rights on each request. Select **Viewer** again to refresh the open camera list and controls.

Select an existing viewer to change camera access, reset their password or clear **Account enabled**. Disabling a viewer or changing a password signs out all sessions for that account. Grant edits take effect on the next camera request. To change your own password, select your username in the header and enter your current password.

The existing owner and viewers migrate automatically. Use one named viewer per person and reserve the owner for recovery. The [local user architecture and recovery notes](docs/features/local-users.md) describe the authorization boundary, future directory integration and rollback.

## Motion recording and calibration

In **Administration → Cameras**, select a camera. To calibrate an existing continuous camera, leave **Continuous** selected, enable **Preview motion events**, and save. Walk into the scene, pause briefly, and move again. Check the active detector and last motion time. **Recordings** shows the event windows for the selected hour. Select an event to play its lead-in. The projection counts the union of pre-roll and post-roll windows in that hour. The actual recording can extend to the surrounding keyframes. The administration summary covers the past 60 minutes. **Test saved detector** runs for 90 seconds even with recording off.

Choose **Motion** and save when ready. Defaults are 5 seconds before motion and 20 seconds after the last trigger. Set the local sensitivity and excluded rectangles under **Motion detection settings**. Each rectangle uses left, top, right and bottom percentages of the image. The recorder tries the configured low-resolution path or the matching Hikvision substream, then falls back to decoding the main stream. Exclusions apply to the local detector. Camera-originated event regions are managed on the camera. Full-resolution video always comes from the configured recording stream.

The worker checks for delivered, source-matched ONVIF PullPoint or Hikvision motion notifications. The local detector stays available for failover. Live view uses the original camera path in every mode. The timeline separates monitored time, detected events, recorded footage and outages. Time outside recorded monitoring observations has unknown detector coverage. The archive lists completed native segments. The recorder accepts MediaMTX segment timestamps in UTC (Z) and with numeric timezone offsets. Click **Refresh recordings** after the post-roll to see the complete interval.

MediaMTX 1.21.4 records a second loopback-only path into verified volatile storage. The worker retains compressed, keyframe-aligned fMP4 segments in a shared 512 MiB macOS RAM disk or Docker shared memory, and atomically copies complete event segments into the original camera archive. Idle video expires from RAM. SQLite persists event times and health observations. A cold restart loses the volatile pre-buffer and a brief warmup follows reconnection. Surviving RAM segments can complete a persisted event window after a process restart. The owner sees a save error if the recorder cannot provision the RAM volume. Short camera keyframe intervals (typically 1–2 seconds) give finer timing. Ten high-bitrate cameras with long pre-roll can exhaust the shared volume. Docker mounts one private tmpfs in both services. Set `STILLFRAME_TMPFS_OPTIONS` to adjust its size. Linux hosts running natively can set `STILLFRAME_RAM` to a dedicated tmpfs. When Linux swap is active, the mount must have the `noswap` option. On older kernels without that option, the shared volume can use `size=512m,mode=0700` on a host with swap disabled.

### Migration and recovery

On first startup the recorder adds settings to the existing SQLite database in a transaction. The previous recording flag maps to Continuous or Off. Camera IDs, grants, retention and archive paths keep their original values. Back up the private data directory using the existing host backup procedure before upgrading. When reverting to an older binary, first select Continuous for any Motion camera that should keep recording. Older binaries interpret its legacy flag as Off. A stopped-recorder backup restores the prior configuration as a unit. Existing footage remains in the camera's archive.

## Validation

Run `go test -race ./...` for local account, authorization, data migration and launcher checks. With MediaMTX 1.21.4 and FFmpeg installed, run `STILLFRAME_TEST_MEDIA=1 go test -count=1 ./internal/recorder` for synthetic motion detection, live HLS, playback and decoded MP4 export. The integration test uses isolated loopback ports and a temporary staging directory. Run `python3 -m unittest discover -s tests` to verify the legacy implementation used for rollback.

### Switching an existing installation to Go

Stop the existing recorder and media service, then back up the complete private data directory. Launch Stillframe with the same data location. Check the expected camera IDs and names, sign in as a scoped user, and reopen a known recorded interval. To roll back, stop the Go recorder, preserve any new footage and restore the stopped-recorder backup to its original path before launching `python3 platform/server.py --data "/absolute/path/to/data" --native-media`.

### Using the Viewer Activity panel

Select a camera in Viewer, then open **Activity** beside **Playback**. The panel lists motion, preview and outage intervals reported for that camera in the timeline window. Choose a motion entry with retained footage to play it. Choose an outage to inspect that instant. On a phone, selection dismisses the sheet so the player is visible. **Close** or **Escape** dismisses the panel and returns keyboard focus to **Activity**. Opening or closing it keeps the playback position. **Back to live** reconnects to the selected camera.

The Activity panel starts open at desktop widths of 1200 px and above. At 850 px and below the camera picker replaces the directory. Activity requires playback permission and recorder support for motion history. **Retry activity** reloads the current window after a history request fails.

For the camera wall, investigation workflow, evidence packages, system health and unattended service configuration, see the [Stillframe operator and recovery guide](docs/features/professional-vms.md).

### Camera map

Open **Viewer → Map → Edit map** as an administrator. Choose a PNG or JPEG floor plan, site map or campus image (up to 5 MiB and 16 megapixels). Drag camera icons from the list onto the image. You can also select a camera, click its location, or use the arrow keys on its focused marker. **Save map** shares the image and positions across recorder sessions. Anyone granted a placed camera can see the entire background image and their assigned markers.

Choose **5 minutes**, **15 minutes**, **1 hour** or **2 hours** to highlight cameras with recent detector events. An orange marker with an exclamation point indicates motion. Hover or focus the marker for its camera name and event time. The map checks for updates every ten seconds. Indicators require playback permission and use detection times from Motion recording or Continuous recording with preview events enabled. Select a marker to watch live, open the current playback instant, or play the latest event from its first retained footage. Return to view closes the map. The motion lookback persists when you reopen it. Map highlights always describe recent activity relative to the recorder clock.

### Interface styling

The recorder uses Angular 22 standalone components, strict TypeScript and local CSS with the Factory Intelligence design tokens. Angular handles local sign-in, the camera editor, map, dashboard designer, accounts, archive tools and recording review. TypeScript adapters synchronize media playback and connect the dashboard canvas to GridStack. Navigation, playback and camera-management controls use embedded Font Awesome Free 6.7.2 SVG icons (CC BY 4.0). Icons inherit the control color and labelled actions retain their text. The recording review, standalone demo and Hikvision viewer use the same Angular template in `web/angular/workspaces/recording-review.html`. From `web/`, run `npm ci` and `npm run build` to compile the recorder bundle and static preview. From the repository root, run `python3 tools/portable.py` to regenerate the standalone viewer. The Go recorder embeds the compiled bundle and serves it offline.

On desktop, camera administration pairs the directory and editor in one divided workspace. The Viewer places playback commands on a dark strip below the footage and shows events as a compact list beside the player.

In the single-camera Viewer, an outlined Activity button indicates the inspector is open. Event rows align the timestamp on the right. If the source disconnects, the player shows the reported state above a recovery instruction, with **Retry live** in the transport strip. On narrow screens the workspace destinations share a row below the account controls.

The player strip keeps the camera name, mode and playback timestamp together. Live shows the last source check time. Scrub directly on the timeline or expand **Jump to time** for an exact local time. Both timelines use blue for footage, amber for motion and red for outages. The wall distinguishes system faults from coverage gaps. Camera diagnostics use saved settings and appear inside **Connection settings** and **Motion detection settings**. The detector test remains available on saved cameras with recording off.

The Viewer groups the camera wall and transport on a graphite stage. A blue outline identifies the selected tile and a dashed outline marks keyboard focus. Live tiles show the latest reported stream and recording activity separately. Administration → Cameras uses the same distinction in the selected camera’s detail editor. The last status check is shown beside the available detector and recording timestamps.

The recorder, recording review, offline demo and camera-test viewer share the local Factory Intelligence light theme in `web/static/platform/theme.css`. Camera headings sit on white surfaces above the footage. Green identifies a confirmed live stream; a red recording label identifies a stopped recorder.

### Design and assign views

Open **Administration → Views → New**. Drag cameras, the shared map, an activity list, a local clock or a text note from the widget library onto the 12-column canvas. Drag a tile to move it and drag its lower-right corner to resize it. Selecting a library item also places it in the first available space. Arrow keys move a focused widget; Shift with an arrow resizes it. The inspector accepts exact cell positions and dimensions. GridStack can move neighboring tiles when dragging. Exact inspector edits and keyboard moves require free cells. Camera palette items show authorized snapshots; after dropping a camera, the canvas uses the same live preview endpoint as the camera wall. Select a clock or text widget to change its font size, alignment, text color and background. The Viewer and exported dashboard use the saved appearance. GridStack 11.5.1 is bundled locally for offline use.

Remove a tile using the × in its header or press Delete while the tile has focus. Undo restores the last removal before the next edit or save. You can save a dashboard with an empty canvas.

Name the view, select its users and choose **Save view**. Select your own account to open it in your Viewer. The Viewer selector groups layouts under **Assigned to me** and **My views**. Camera tiles share one playback instant. Open **Activity** for the selected camera or select **All cameras in this view**. Open **Administration → Logs** for successful sign-ins, configuration saves and recorder diagnostics. Existing camera grants govern every media tile. A missing grant leaves an unavailable camera tile; assignment never adds live, playback or export rights. Exported layout files omit account assignments. The editor can also import legacy Stillframe view JSON as a new dashboard.

### Camera editing and investigation

Changing cameras with pending edits offers **Save and switch**, **Discard changes** and **Keep editing**. In **Motion detection settings**, use **Load camera preview** to draw an exclusion on the saved camera's image. The numbered overlays follow the rectangles in the coordinate field. Edit or remove a line there for keyboard-only adjustments. Saving applies the exclusions to local motion detection.

The camera directory shows observed stream and recording health with its check time when live access permits. **Find a change** beside either recording timeline opens up to one minute of retained footage around the selected instant. Select a recorded interval if the time falls in a gap. The wall searches the focused camera. Both timelines also expose **Jump to time**. Use **Review marked range** on the wall to analyze an explicitly marked interval. Single-camera transport steps between recordings and wall transport steps between events.

The Viewer keeps playback controls on one strip below the image. Open the **•••** camera or wall commands for playback speed, previous/next recording or event, full screen and view-specific tools. On the wall, choose **Playback** to show Play/Pause and ten-second steps. Escape closes the commands and returns keyboard focus to the strip.

### Appearance

Open the account menu to switch between light and dark. Owners and administrators can open **App settings** to preview all ten Factory Intelligence palettes, customize accent, button and header colors, and select **Save theme**. Display mode takes effect immediately. Closing Appearance discards an unsaved palette preview. Settings belong to the current browser and recorder address. Recording review also provides Appearance under its review preferences.
