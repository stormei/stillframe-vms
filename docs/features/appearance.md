# Workspace appearance

Stillframe uses the display modes, ten palette definitions, swatch layout, custom color fields and preview/save interaction from Factory Intelligence. The shared appearance controller applies browser preferences before the shell renders. The recorder and its recording-review route share preferences on the same origin. Standalone builds embed the same controller and stylesheet.

The account menu exposes the mode shortcut, and administrators can open App settings. The recording-review workspace exposes Appearance alongside its local review preferences. Mode is saved immediately. Palette changes preview in the current page until saved, and closing the editor restores the saved colors. Custom header and button colors require 4.5:1 contrast with white text.

## Verification

An isolated recorder browser session saved Ocean in dark mode and reopened Appearance in recording review with both selections active. A DOM regression test exercises all twenty palette/mode combinations, preview rollback, invalid custom contrast and persistence. Independent AI source review identified dark-mode label contrast and inconsistent navigation indicators. The shared stylesheet and preview now use themed label colors and matching indicators.

## Suite navigation and controls

Factory Intelligence is the reference for the shared shell. Stillframe uses its two-line suite/product identity, account name and role, 64 px header, 800 px mobile navigation breakpoint, and locally bundled Inter font weights. The recorder and recording review use one navigation controller and stylesheet. Mobile navigation operates the existing workspace commands so role visibility and pending-edit checks apply at both widths. Configuration forms use the reference control height, field labels, focus treatment and compact geometry inputs.

Verification included opening Administration and the dashboard designer in an isolated recorder, changing the display mode from the account menu, and testing mobile focus, Escape, command activation and skip destinations in both shell templates. Independent AI review identified missing mobile viewport declarations and recording-review navigation semantics. The review pages now declare their viewport and expose the current workspace with aria-current.

## Angular migration

Stillframe compiles its workspace templates with Angular 22.2 and strict TypeScript. The versioned `@twynix/suite-ui` package contains the shell, Appearance dialog and palette model. Both use the reference application's semantic CSS tokens. Product names and browser preference keys are supplied by the host. Factory Intelligence can adopt the package in a separate release.

The recorder mounts the Viewer, camera map, Administration and dashboard editor once. Angular signals select the active workspace and administration section. Angular components own camera forms, directory selection, health, dashboard tiles, map pins, archive actions and recording review. Strict TypeScript adapters synchronize media and bridge the Angular dashboard to GridStack. The recording-review component also retains its video element when preferences or source selection change.

From `web/`, `npm ci` installs the locked build dependencies and `npm run build` emits the recorder bundle, static recording-review preview under `build/`, and the partially compiled Angular library under `angular/.compiled/library/`. Run `python3 tools/portable.py` from the repository root after building to update the standalone HTML. The Go and Python servers serve the local bundle without a Node runtime.

### Sign-in and workspace acceptance

The sign-in and first-owner screens use the local Factory Intelligence login layout, responsive breakpoint, field styles and validation feedback. They submit to the recorder's existing local session endpoints. The branding names Stillframe, the identity field accepts a local username and the secondary link opens the recording demo.

The dashboard keeps surviving tile elements and their live previews when an operator removes another widget. Keyboard removal, undo, empty layouts, assignment, import and failed saves have DOM regression coverage. Account tests exercise group creation, membership, inherited permissions and disabling an account. Recording review uses the same Angular component for the recorder, standalone file and camera-test viewer.

An isolated browser check exercised first-owner validation and searched the synthetic workshop recording. It compared 31 frames and found the transition at 00:10. A separate test drove the embedded Go frontend against a temporary SQLite database through owner creation, sign-out, rejected and successful login, dashboard deletion and undo, a saved-layout API read, and the account and system-health screens. All 34 frontend tests, 26 platform tests and Go tests passed. The decoded-fixture check also verified removal, unchanged regions and the brightness-shift case. Independent AI review found stale request risks in map editing, wall history and export jobs, and a mismatch in dashboard note-length validation. The editor now protects its draft, asynchronous lists reject stale results and note validation uses the recorder’s byte limit. Physical streams and pixel-by-pixel parity across every screen remain outside these fixture checks.
