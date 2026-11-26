# Stillframe camera management

This workspace uses the engineering guidelines from [stormei/project-boilerplate](https://github.com/stormei/project-boilerplate), reviewed at commit `e4db07a8f1ea257251aac35f020f0789df82e669`. Apply them selectively to the existing application.

## Start in the application

This directory is the sole development root. Edit, build and test Stillframe here. Read the [platform guide](README-platform.md) and the frontend design contract below before changing the relevant components.

The recorder entry point is `cmd/stillframe`. It uses Go, SQLite, MediaMTX and FFmpeg. Run `go test ./...` for recorder changes. The running frontend is served from `web/static/platform/`. The Go and static recording-review previews share the Angular components in web/angular/. Trace the requested behavior from its actual entry point before choosing files or dependencies.

## Design and implementation

- Inspect the relevant code, callers, tests and existing edits. Preserve unrelated work. Resolve routine choices locally and surface decisions that affect product behavior, security, compatibility or scope.
- For larger features, maintain one plan under `docs/features/` in the application tree. Record scope, acceptance criteria, affected components, implementation steps and verification. Keep durable architecture decisions with the project and use the existing issue tracker if available.
- Keep changes focused. Preserve saved camera IDs, configuration, permissions and recording references across edits and restarts. When a change requires migration, document and verify recovery.
- Keep credentials, authenticated stream URLs, private recorder state and real footage out of examples, logs and tests. Enforce camera permissions on the server for live video, recordings and exports. Verify integrations using synthetic footage, temporary databases and isolated services. Physical-camera checks require explicit authorization for the target and action.

## Verification and review

- Run focused checks first. For implementation changes, run the platform suite with `python3 -m unittest discover -s tests`. Also exercise the entry points affected by the change. Record skipped or blocked checks and distinguish fixture results from physical-camera results.
- For UI changes, exercise the operator workflow, keyboard focus and a relevant failure or empty state. Follow the existing Stillframe visual contract. For recorder changes, verify the affected failure and recovery paths, including whether a user can reopen the expected footage.
- Review the full diff. For substantial changes, use a separate AI review when available and identify the reviewer type. Before merge or release, obtain qualified human review for changes that weaken or alter the security trust model, materially change sensitive-data handling, introduce destructive migrations or lack a proven recovery path, or affect safety-critical behavior or equipment control.
- Update the affected documentation. Close larger feature plans with the result of each acceptance check, review findings and remaining gaps. Report only checks actually performed. Never weaken a check merely to obtain a pass.
- Obtain authorization for destructive operations. Commit, push, merge, publication and deployment each require authorization for that action and scope.
- Use Conventional Commits for all new commits. Write the subject as `type(optional-scope): description`, for example `feat(auth): add local user management`. Mark breaking changes with `!` before the colon or a `BREAKING CHANGE:` footer.

# Stillframe frontend design

Use Factory Intelligence as the visual and navigation reference for Stillframe. TwynIX HMI demonstrates how the same system applies to a desktop workbench. Follow this contract for Viewer, Administration, the offline demo and the Hikvision test viewer. Keep Stillframe’s own name, camera terminology and Angular architecture.

## Design references

Paths below are relative to the named reference repositories. They are design-time references. Stillframe must build and run independently of both checkouts.

| Reference repository | Consult |
|---|---|
| Factory Intelligence (local checkout named `factory-inteligence`) | `UX_DESIGN_AUTHORITY.md` and `docs/product-design.md` for UX decisions. `src/styles/_tokens.scss` for token names and values. `src/styles/twynix/` for list, editor, dialog, form and navigation patterns. `src/app/core/layout/app-shell.html` for the shell. |
| TwynIX HMI (local checkout named `twynix HMI editor`) | `docs/ux-foundation.md` for contextual tools, inspectors, feedback and focus handling. `apps/editor/src/styles/tokens.css` for the framework-independent CSS token contract. |

## Shared appearance

Treat Stillframe as a TwynIX suite product. For new screens, match the corresponding Factory Intelligence navigation, form, selection, feedback and keyboard interactions. Reuse the local suite shell and semantic styles across recorder and review entry points. Keep camera-specific language and controls where the operator task differs.

- Use the shared `--tx-*` semantic token names for chrome, typography, space, borders, focus, controls and state. Maintain the applicable values in a local shared stylesheet as UI work proceeds. The reference light theme uses a 64 px navy header (`--tx-surface-header`, #072746), orange active-navigation marker (`--tx-navigation-accent`, #e96032), blue actions (`--tx-color-primary`, #007cbb), and a neutral workspace (`--tx-app-background`, #f3f6fa).
- Use Inter with a system fallback, compact labelled controls, thin dividers, small radii and the reference icon conventions. Standard and compact controls use the 38 px and 28 px height tokens. Keep fonts and icons available offline.
- Use one top navigation row for Viewer and Administration, with the active destination visible. Put workspace commands beside the content they affect. Treat video as source material: theme and selection changes may style the surrounding controls and region outline, but must preserve the captured pixels.

## Apply the UX to camera tasks

| Workspace | Interaction |
|---|---|
| Viewer | Give one camera the full player area. Use a selectable grid for multiple cameras. Keep playback, time and **Back to live** beside the image. Preserve the selected instant when switching cameras during playback. |
| Find a change | Select a region directly in the image. Put region coordinates and search options in a contextual inspector. Selecting a result opens its lead-in in the same player. Preserve camera, region and search context when returning to results. |
| Administration | Use compact camera lists with selection and an adjacent detail editor where space permits. Use labelled fields, inline validation and one primary Save per edited section. Preserve pending edits on failure and put Retry beside the failed operation. |
| Status | Show stream freshness and recording health independently. A camera may show **Live** and **Recording stopped** together. Pair semantic color with text and a relevant timestamp. Show footage gaps explicitly. |

## Review before shipping UI changes

Compare changed screens with the relevant Factory Intelligence pattern. Verify active navigation, keyboard access, visible focus, dialog focus return, and a usable desktop layout with the inspector open. Exercise the normal state and a relevant failure or empty state. Apply shared changes in the source used by the server, offline and camera-test views, then regenerate affected outputs. The first preview’s green palette is legacy styling; use the shared tokens when touching those surfaces.
