# Stillframe operator and recovery guide

## Monitor and investigate

1. Sign in and open **Viewer → All cameras**. The wall opens automatically when two or more cameras are visible. Open **Design view**. Start with **New blank view** or edit a saved layout. Choose one to nine tiles and up to four columns. Drag cameras from the directory or camera buttons onto tiles. Drag one tile heading onto another to swap their positions and widths. To use the keyboard, focus a tile, choose a camera button, or use **Move earlier** and **Move later**. Set the selected tile’s width to make a camera span multiple columns. **Save view** stores the layout under your local account. Saving a new name for an existing view renames it. Cameras beyond the ninth stay in the directory. Double-click a tile or focus it and press Enter to maximize it. Repeat to return. A configured secondary stream supplies the live grid and the main stream supplies the maximized view.
2. Select **Playback**. All tiles follow one absolute time. Orange marks the playhead, blue shows retained footage, amber marks movement and hatching identifies gaps. An affected tile reports the known observation or unknown coverage. Use the shared scrubber, speed, ten-second jumps and direct time entry. In live view use **Replay tile 30 s** for a single camera.
3. Open **Events** and filter by camera and type. Search up to 24 hours of history per request. Select a result to open the shared time. Motion results use up to five seconds of available lead-in. A fault can be investigated even when the camera produced no image.
4. Under **Investigate and export**, mark the start and end. A private bookmark saves the cameras, title, note and range under your account. It can outlive the clip. **My bookmarks** checks current retained coverage. For a continuous interval of up to 60 seconds, open **Find a change**, draw a rectangle and run the search. It compares sampled pixels with a reference frame. Processing runs in the review browser tab, supports cancellation and leaves the original wall in place.
5. Choose **Export** and inspect each camera’s coverage. Submit up to one hour. Refresh jobs for progress, cancellation, retry or download. A ZIP contains separate MP4s plus a manifest with camera IDs, requested and retained intervals, offsets from the request start, gaps and SHA-256 digests. The digests check file bytes. Segment boundaries come from the recorder index. A single-camera MP4 remains available in the single-camera viewer.

## Copy a layout to another operator

Open the layout and choose **Design view → Export layout**. The versioned JSON file carries the view name, grid dimensions, tile widths and stable camera IDs. Give the file to the other operator. Under their own login, **Import layout** opens a draft. Cameras they can view live or play back are assigned to the same slots. Unavailable slots stay empty and the importer reports how many were skipped. Choose a unique name and **Save view** to keep the copy. Further edits belong to that operator. Camera IDs refer to the originating recorder.

The designer regression suite exercises camera drag, tile swaps, keyboard assignment, custom widths, export, reduced-access import and invalid-file recovery. Go tests exercise owner isolation, permission revocation, malformed dimensions and rename. An independent code review identified late saves and directory highlighting by name. The UI now associates saves with the submitted view and identifies directory entries by saved ID.

## Commission and supervise

In **Administration → Cameras**, discover a device or add its LAN address manually. Select the main path and an optional substream. The D-Link and Hikvision presets are editable. Save the camera, then choose **Verify saved streams** to check reachability, decoded frames, available ONVIF profiles and an existing playable interval. A returned profile can populate the stream-path field. Save and retest it. Editing the existing camera keeps its ID, grants and recordings.

**Record 5 s test clip** captures a temporary main-stream MP4 in the browser. Leaving the camera releases the preview. It does not change the camera’s recording policy.

Use **Test saved detector**, move through its field of view and inspect the detector and timestamp. A retained interval becomes available to review once the saved recording policy writes it. A detector check with recording off does not enable retention. In **Administration → System health** inspect ingest, detector, buffer, archive writes, disk use and fault history separately. Acknowledgement records who investigated an incident. Recovery records when the observed condition cleared. Disk warnings start at 10% available and critical at 5%. Critical clears above or at 8% and warning clears at 15%. A quiet motion camera does not require a recent archive write.

Local grants apply independently to live, playback and export. Administrators manage accounts, groups, camera settings, storage and audit history. Private views and bookmarks belong to their author. Changing membership changes subsequent authorization checks. The wall refreshes inventory approximately every 20 seconds. Export authorization is checked before reading camera segments, before publication and again when a download starts. A download already in progress can finish. Only one export runs at once, with a 512 MiB media limit, a 15-minute deadline and up to four completed packages across the recorder. Copy evidence that needs longer retention to an approved destination.

## Operate unattended

Initialize the installation once with its intended service account and data directory. Verify the owner login and camera inventory before enabling unattended startup. Install the compiled Go binary and the supported MediaMTX and FFmpeg executables. Stop other launchers for this installation. The recorder locks the canonical data directory. An existing-installation service must use `-require-existing` so a missing database cannot open a new setup screen.

- **macOS**. The example in `deploy/local.stillframe.recorder.plist` runs as a per-user LaunchAgent at login. Adjust executable paths for the installation. For a nondefault archive, add `-data` and its absolute path to ProgramArguments. Install the plist in the service account’s Library/LaunchAgents directory and load it with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.stillframe.recorder.plist`.
- **Linux**. The example in `deploy/stillframe.service` assumes a dedicated stillframe account with access to the initialized archive in /var/lib/stillframe and a private tmpfs at /run/stillframe-motion. Follow the RAM mount requirements in README-platform.md. Install the unit in /etc/systemd/system, run `systemctl daemon-reload` and enable it with `systemctl enable --now stillframe.service`.
- **Docker**. Keep the original Compose project name and volume bindings. After initialization start with `docker compose -f compose.yaml -f deploy/compose.existing.yaml up -d`. The service healthcheck tests API liveness so MediaMTX can start. Monitor `/api/ready` for SQLite and media readiness. Native mode restarts MediaMTX after 1–30 seconds of backoff while the API remains available.

## Back up, restore and upgrade

Stop the recorder and its media service before taking a backup, including both Compose services for a Docker installation. Run maintenance with the recorder host account and explicit paths. Docker paths for these commands must refer to the mounted data and backup directories in the maintenance container.

```sh
stillframe -data /absolute/path/to/recorder -backup /private/backups/settings.zip
stillframe -data /absolute/path/to/recorder -backup /private/backups/full.zip -include-footage
stillframe -restore /private/backups/full.zip -data /absolute/path/to/empty-restore
```

The backup requires a new filename and includes a SQLite snapshot with camera secrets and account records. Store it on access-controlled, encrypted media. Only the full backup includes retained MP4s. Job audit entries survive restore. Downloadable evidence ZIPs and volatile pre-roll are excluded. Restore checks space, manifest version, checksums, schema and SQLite integrity before publishing the staged directory. Restored sessions require a new sign-in. After a cold restart, motion pre-roll rebuilds from newly received segments.

Before upgrade, preserve the existing binary and a full backup. Restore to a separate directory, start that copy with isolated media endpoints or on a separate host, sign in as a scoped viewer, compare camera IDs and grants, and reopen a known recording. Verify a new recording before switching service configuration. For rollback, stop the upgraded service and point the previous binary at the preserved pre-upgrade archive. Startup regenerates media configuration using the selected data directory. Recovery time for a deployment depends on archive size, disk throughput and the interval since its last backup.

## Implementation and verification record

| Milestone | Implementation and evidence |
| --- | --- |
| Viewer | Embedded operator shell, camera directory, events dock/sheet and transport. Browser fixture opened Perimeter with three assigned cameras and displayed a gap on Terrasse. See perimeter-view.jpg. |
| Multi-camera | Private SQLite views and absolute wall clock. The 1/4/9-tile deterministic fixture tests cross the Oslo autumn time change, restore a delayed player and release inactive players. The model aligns currentTime to within 1 ms after correction. The wall polls every 250 ms and corrects deviations over 450 ms running or 40 ms paused. Actual displayed-frame skew, memory use and decode throughput require workstation measurements. |
| Health | Independent source, detector, RAM buffer, archive and space checks, persistent fault transitions and administrator acknowledgement. Tests cover repeated observations, recovery, camera visibility and threshold hysteresis. |
| Commissioning | Saved-path diagnostics and ONVIF profile discovery with manual fallback. Media integration uses a synthetic RTSP publisher, software motion detection and a reopened archive. Camera-specific ONVIF, codec and firmware behavior requires device commissioning. |
| Investigation | Authorized event queries, thumbnails, private bookmarks and bounded region review. Tests cover bookmark scope after revocation. Region hit/miss rates on representative footage require a separate validation dataset. |
| Evidence | Asynchronous ZIP jobs, per-camera permissions, atomic publication, checksums and audit history. The integration test downloads a real synthetic motion clip, checks its digest and decodes the packaged MP4 independently with FFmpeg. Frame-accurate evidence boundaries require validation with timestamped sources. |
| Recovery | Stopped-recorder backup, verified staged restore, native locking and process supervision. A macOS temporary-directory drill verifies the restored fixture clip and view, exclusion of a second writer, and rejection of a corrupt backup and occupied destination. Native system service registration and Docker host failover were not exercised. |

A separate AI code review was used during implementation. Release qualification still includes target-host service restart, restoration under the production service identity, and a sustained multi-stream playback measurement.
