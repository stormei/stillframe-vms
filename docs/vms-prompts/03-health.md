# Recorder health and storage supervision

Implement this milestone in the existing Stillframe repository. Read AGENTS.md and docs/vms-prompts/00-master.md first. Inspect the current implementation and retain unrelated edits.

Implement separate health observations for camera ingest, detector, recording buffer, archive writes and storage capacity. Report observed time, last good time, active fault start, recovery and unknown or stale coverage. Base recording health on recording mode and actual writes expected for that mode. A quiet motion camera can be healthy for hours. Expose present health in the viewer and history alongside the footage timeline. Give administrators a storage page with archive location, free/used space, configured retention and oldest playable footage per camera. Define warning and critical thresholds with hysteresis and restart-safe fault history. Show active actionable faults, acknowledgement and recovery as distinct states. Apply camera-scoped visibility and administrator-only storage details.

## Acceptance checks

Simulate source loss, decoder failure, missing volatile buffer, low free space and refused archive writes using fixtures. Exercise a quiet camera and an explicitly disabled camera. Demonstrate one fault and one recovery per incident across restarts. Open the recorded interval before and after each fault. Use injectable storage measurements to verify critical thresholds safely.

Deliver working code, appropriate tests, operator documentation and the verification results. Identify anything requiring physical hardware or deployment validation.
