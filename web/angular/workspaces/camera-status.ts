import { Component, inject, signal } from "@angular/core";
import { RecorderApi } from "../recorder/api";

export interface CameraState {
  source: string;
  activity?: string;
  detector?: string;
  lastWrite?: number;
  lastMotion?: number;
  actualLead?: number;
}
export function statusText(s: CameraState, activity = true) {
  const parts = [activity && s.activity, s.detector];
  if (s.lastWrite)
    parts.push(
      "Last write " + new Date(s.lastWrite * 1000).toLocaleTimeString(),
    );
  if (s.lastMotion)
    parts.push(
      "Last motion " + new Date(s.lastMotion * 1000).toLocaleTimeString(),
    );
  if (s.actualLead != null)
    parts.push("Saved lead-in " + s.actualLead.toFixed(1) + " s");
  return parts.filter(Boolean).join(" · ");
}
interface Camera {
  id: string;
  mode?: string;
  motion?: { preview?: boolean };
}
@Component({
  selector: "div[cameraStatus]",
  template: `
    @if (state(); as s) {
      <div class="healthReading">
        <small>Stream</small
        ><strong [attr.data-live]="s.source === 'Receiving'">{{
          s.source === "Receiving" ? "Live" : s.source
        }}</strong>
      </div>
      <div class="healthReading">
        <small>Recording</small
        ><strong [attr.data-stopped]="s.activity === 'Recording stopped'">{{
          s.activity || "Status unavailable"
        }}</strong>
      </div>
      <small>{{ details() }}</small>
      @if (preview()) {
        <span>{{ preview() }}</span>
      }
    } @else if (camera) {
      <strong>{{ error() || "Checking source…" }}</strong>
    }
  `,
})
export class CameraStatus {
  private api = inject(RecorderApi);
  private serial = 0;
  private trial?: { id: string; started: number };
  camera?: Camera;
  readonly state = signal<CameraState | null>(null);
  readonly details = signal("");
  readonly preview = signal("");
  readonly error = signal("");
  readonly result = signal("");
  readonly interval = signal<number | null>(null);
  observed: (id: string, state: CameraState | null) => void = () => {};
  review: (id: string, time: number) => void = () => {};
  setCamera(camera?: Camera) {
    this.camera = camera;
    this.serial++;
    this.state.set(null);
    this.preview.set("");
    this.error.set("");
    this.result.set("");
    this.interval.set(null);
    if (camera) void this.refresh();
  }
  async refresh() {
    const camera = this.camera;
    if (!camera) return;
    const serial = ++this.serial;
    try {
      const s = await this.api.request<CameraState>(
        "cameras/" + camera.id + "/status",
      );
      if (serial !== this.serial) return;
      this.state.set(s);
      this.observed(camera.id, s);
      this.details.set(
        [statusText(s, false), "Checked " + new Date().toLocaleTimeString()]
          .filter(Boolean)
          .join(" · "),
      );
      if (
        this.trial?.id === camera.id &&
        s.lastMotion &&
        s.lastMotion >= this.trial.started
      ) {
        const t = s.lastMotion * 1000;
        this.result.set(
          (s.detector || "Detector") +
            " · motion at " +
            new Date(t).toLocaleString(),
        );
        if (camera.mode !== "off") {
          const spans = await this.api
            .request<{ start: string; duration: number }[]>(
              "cameras/" + camera.id + "/recordings",
            )
            .catch(() => []);
          if (serial !== this.serial) return;
          const span = spans.find(
            (v) =>
              Date.parse(v.start) <= t &&
              Date.parse(v.start) + v.duration * 1000 > t,
          );
          this.interval.set(span ? Date.parse(span.start) : null);
          if (!span)
            this.result.update(
              (text) => text + " Waiting for a retained interval.",
            );
        }
      }
      if (camera.mode === "continuous" && camera.motion?.preview) {
        const end = Math.floor(Date.now() / 1000);
        const h = await this.api
          .request<{ projectedSeconds: number }>(
            "cameras/" +
              camera.id +
              "/motion-history?start=" +
              (end - 3600) +
              "&end=" +
              end,
          )
          .catch(() => null);
        if (serial === this.serial)
          this.preview.set(
            h
              ? "Preview · " +
                  Math.round(h.projectedSeconds) +
                  " s projected in the past hour"
              : "Preview history unavailable",
          );
      }
    } catch {
      if (serial === this.serial) {
        this.observed(camera.id, null);
        this.state.set(null);
        this.error.set("Source status unavailable");
      }
    }
  }
  async test() {
    const camera = this.camera;
    if (!camera) return;
    const started = Date.now() / 1000;
    try {
      await this.api.request("cameras/" + camera.id + "/detector-test", {});
      if (this.camera !== camera) return;
      this.trial = { id: camera.id, started };
      this.interval.set(null);
      this.result.set(
        "Move through the scene within 90 seconds. " +
          (camera.mode === "motion"
            ? "Motion footage follows the saved pre-roll, post-roll and retention settings."
            : "The saved recording policy applies."),
      );
      await this.refresh();
    } catch (e) {
      if (this.camera === camera) this.result.set((e as Error).message);
    }
  }
  open() {
    const t = this.interval();
    if (this.camera && t !== null) this.review(this.camera.id, t);
  }
}
