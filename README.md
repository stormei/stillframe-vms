# Stillframe

Stillframe is a standalone Go recorder with an embedded browser UI, local accounts and camera-scoped access. MediaMTX handles streaming and recording. FFmpeg handles local motion detection.

Start the camera management platform with **Start-Stillframe.command** or Docker Compose. See [platform setup and operation](README-platform.md).

## Offline recording preview
Open **Stillframe.html** in a current desktop browser. The footage and application are embedded. No installer, account, network or server is required. Open the bundled workshop reference at 00:15 and click **Find a change**. Review the before and after images and play the lead-in. Drag the region in the picture or edit its coordinates. Open a local MP4 or WebM from Viewer or Administration to review your own footage.

## Offline preview scope
This section describes the single-file recording-review demo. Administration manages playback lead-in and local files for the current browser session. Media decoding and analysis run locally in the browser in both editions. Search samples a maximum of approximately 481 frames and checks for three successive matching samples preceded by three different samples. Wider intervals reduce time resolution and may miss short events. The full recorder supplies authenticated camera administration, RTSP ingest, recording and clip export. This preview accepts local files meeting browser codec support. Personal footage stays on the device. Nothing is uploaded.

## Original test fixture
The procedural workshop scene has a blue case present from 10 through just before 20 seconds. Short foreground obstructions pass at 3.6 and 16 seconds. Use a reference at 15 seconds for arrival and 25 seconds for removal. The wall above the bench is an unchanged-area negative control. Recreate the WebM with tools/fixture.py using Pillow and an FFmpeg binary with the MJPEG decoder and VP9 encoder. Rebuild the HTML after changing the fixture.

## Validation on the bundled recording
Using 150 decoded frames, the application ranker found arrival at 00:10 and removal at 00:20. Brief obstruction and unchanged wall tests returned no candidates. Arrival was still found after an artificial 10% brightness increase. These are synthetic fixture results. Browser interaction, the Docker build and the home camera need verification on a local host.

## Run the real Hikvision platform test on macOS
Double-click **Test Hikvision.command** on the Mac connected to the camera LAN, or run `bash "Test Hikvision.command"`. The test targets 192.168.1.64 on RTSP port 554. Enter the camera login in Terminal. If the camera is reachable, Homebrew installs missing MediaMTX and FFmpeg tools. Camera credentials stay in the temporary private MediaMTX configuration. This launcher uses the same Stillframe viewer controller as the offline and server builds.

The launcher pulls the selected RTSP channel over TCP, waits for at least five seconds of recording, downloads an MP4 through MediaMTX playback, decodes video frames and independently checks live HLS. The review page opens with the real captured clip selected. Use **Live camera** for the ongoing feed and **Find a change** to review the sample. The report records codec, resolution and the outcome of each check. It is written as hikvision-test-result.json when the session ends. Ctrl+C stops the temporary recorder and removes test video. Viewing is restricted to the local Mac. Browser codec support and unplug/reconnect recovery still require a separate physical check.
