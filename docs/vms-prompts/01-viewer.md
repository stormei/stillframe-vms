# Viewer layout, interaction and color theme

Implement this milestone in the existing Stillframe repository. Read AGENTS.md and docs/vms-prompts/00-master.md first. Inspect the current implementation and retain unrelated edits.

Implement the operator shell in the existing embedded Viewer. Use the supplied Stillframe mockup when available. Its reference scene is a saved Perimeter view at 17:42:10 with Hikvision, Terrasse and Bakside, a selected Bakside tile, a Terrasse footage gap, and an empty fourth slot. Use synthetic imagery only in development fixtures. At runtime render genuine source state. “Add camera” in a tile assigns an already authorized camera to the view. Device commissioning belongs in Administration.

Keep Viewer and Administration in a single 64 px navy header. On a 1440 × 900 desktop use a roughly 210 px left directory for Views and Cameras, a flexible center canvas, and a collapsible 270–310 px Events panel. Put the transport directly under video and the aligned timeline below it. Keep playback time visible in full screen. At laptop widths collapse Events first. At narrow widths use a camera picker and a dismissible events sheet. A single camera should occupy the available canvas. Preserve the investigation position when panels open or close. Keep focus visible and return it to the invoking control when a panel closes.

Use Inter or the existing offline system fallback. Reuse the existing semantic tokens. Header #072746, workspace #F3F6FA, panels #FFFFFF, text #273449, dividers #C6D0DF, actions #007CBB, active navigation and playhead #E96032. Use a blue outline and a textual or accessible selected state for the focused tile. Pair amber motion marks, red faults and hatched gaps with labels or distinct shapes. Keep video pixels unfiltered. Provide accessible button text and checked contrast for small labels. Administration uses the same header, compact directory and adjacent editor.

Ship the shell around currently working controls. Introduce extension points for multi-camera tiles and events. Surface functional controls as each milestone lands. Preserve existing account, group and camera administration.

## Acceptance checks

Verify at desktop, laptop and phone sizes with one camera, three cameras and an empty inventory. Navigate from Viewer to Administration and back by keyboard. Open and close panels, inspect focus and capture a screenshot of the populated synthetic Viewer plus one gap state.

Deliver working code, appropriate tests, operator documentation and the verification results. Identify anything requiring physical hardware or deployment validation.
