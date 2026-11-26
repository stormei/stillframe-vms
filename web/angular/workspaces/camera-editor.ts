import { CameraStatus } from "./camera-status";
import { RecorderControls } from "../recorder/controls";
import {
  Component,
  ElementRef,
  inject,
  signal,
  viewChild,
  ChangeDetectorRef,
} from "@angular/core";
import { MotionMask } from "./motion-mask";
import { CameraDirectory } from "./directory";
import { RecorderApi } from "../recorder/api";
interface Camera {
  id: string;
  name: string;
  host?: string;
  port?: number;
  username?: string;
  channel?: string;
  stream_path?: string;
  days?: number;
  mode?: string;
  record?: boolean;
  motion?: {
    pre?: number;
    post?: number;
    sensitivity?: number;
    substream?: string;
    preview?: boolean;
    masks?: number[][];
  };
}
interface Check {
  name: string;
  state: string;
  detail: string;
}
@Component({
  selector: "form[cameraEditor]",
  imports: [CameraStatus, MotionMask],
  templateUrl: "./camera-editor.html",
  host: {
    "(input)": "dirty()",
    "(change)": "dirty()",
    "(submit)": "submit($event)",
    "[inert]": "saving()",
  },
})
export class CameraEditor {
  readonly controls = inject(RecorderControls);
  private api = inject(RecorderApi);
  private cd = inject(ChangeDetectorRef);
  readonly directory = inject(CameraDirectory);
  readonly health = viewChild.required(CameraStatus);
  readonly masks = viewChild.required(MotionMask);
  private form = inject<ElementRef<HTMLFormElement>>(ElementRef).nativeElement;
  private camera?: Camera;
  private version = 0;
  private clipEpoch = 0;
  saved: (id: string) => Promise<void> = async () => {};
  readonly supportsMotion = signal(false);
  readonly mode = signal("off");
  readonly saving = signal(false);
  readonly status = signal("");
  readonly retry = signal(false);
  readonly testing = signal(false);
  readonly testStatus = signal("");
  readonly commissioning = signal("");
  readonly checks = signal<Check[]>([]);
  readonly profiles = signal<string[]>([]);
  readonly recording = signal(false);
  readonly clip = signal("");
  get id() {
    return this.camera?.id || "";
  }
  get heading() {
    return this.camera ? "Configure " + this.camera.name : "Add camera";
  }
  private field(name: string) {
    return this.form.elements.namedItem(name) as HTMLInputElement;
  }
  dirty() {
    this.directory.dirty.set(true);
    this.mode.set(this.field("policy").value);
    this.cd.detectChanges();
  }
  clearClip() {
    this.clipEpoch++;
    this.recording.set(false);
    if (this.clip()) URL.revokeObjectURL(this.clip());
    this.clip.set("");
  }
  open(camera?: Camera, focus = true) {
    this.version++;
    this.clearClip();
    this.camera = camera;
    this.health().setCamera(camera);
    this.directory.dirty.set(false);
    this.directory.editing.set(this.id);
    this.status.set("");
    this.retry.set(false);
    this.testing.set(false);
    this.testStatus.set("");
    this.commissioning.set("");
    this.checks.set([]);
    this.profiles.set([]);
    this.form.hidden = false;
    this.form.reset();
    const c = camera ?? ({} as Partial<Camera>),
      m = c.motion ?? {};
    const values = {
      name: c.name || "",
      host: c.host || "",
      stream_path: c.stream_path || "",
      port: c.port ?? 554,
      channel: c.channel ?? "101",
      username: c.username ?? "admin",
      days: c.days ?? 1,
      policy: c.mode || (c.record ? "continuous" : "off"),
      pre: m.pre ?? 5,
      post: m.post ?? 20,
      sensitivity: m.sensitivity ?? 50,
      substream: m.substream ?? "",
    };
    for (const [key, value] of Object.entries(values))
      this.field(key).value = String(value);
    this.field("stream_path").required = false;
    this.field("eventPreview").checked = !!m.preview;
    this.mode.set(values.policy);
    this.connection().nativeElement.open = !camera;
    this.masks().changed = () => this.dirty();
    this.masks().reset(this.id, m.masks || []);
    this.cd.detectChanges();
    if (focus) this.field("name").focus();
  }
  private connection =
    viewChild.required<ElementRef<HTMLDetailsElement>>("connection");
  configure(name: string, host: string, username: string, password: string) {
    for (const [key, value] of Object.entries({
      name,
      host,
      username,
      password,
    }))
      this.field(key).value = value;
    this.field("stream_path").required = true;
    this.field("stream_path").focus();
    this.dirty();
  }
  preset(value: string) {
    const path = this.field("stream_path"),
      sub = this.field("substream");
    if (value === "dlink") {
      path.value = "/live1.sdp";
      sub.value = "/live2.sdp";
    } else if (value === "hik") {
      path.value = "/Streaming/Channels/" + this.field("channel").value;
      sub.value = path.value.slice(0, -1) + "2";
    }
  }
  useProfile(path: string) {
    this.field("stream_path").value = path;
    this.connection().nativeElement.open = true;
    this.dirty();
  }
  submit(e: Event) {
    e.preventDefault();
    return this.save();
  }
  async save() {
    if (this.saving() || !this.form.reportValidity()) return false;
    const f = Object.fromEntries(new FormData(this.form)) as Record<
      string,
      string
    >;
    const {
      pre,
      post,
      sensitivity,
      substream,
      eventPreview,
      masks,
      policy,
      ...rest
    } = f;
    const id = this.id,
      version = this.version;
    this.saving.set(true);
    this.status.set("");
    try {
      const result = await this.api.request<{ id: string }>("cameras", {
        ...rest,
        id: id || null,
        mode: policy,
        record: policy === "continuous",
        motion: {
          pre: +pre,
          post: +post,
          sensitivity: +sensitivity,
          substream,
          preview: !!eventPreview,
          masks: masks.trim()
            ? masks
                .trim()
                .split("\n")
                .map((row) => row.trim().split(/[ ,]+/).map(Number))
            : [],
        },
      });
      if (version !== this.version) return false;
      // A successful create must retain its identifier even if refreshing the list fails.
      this.camera = { ...this.camera, id: result.id, name: f["name"] };
      this.field("password").value = "";
      this.directory.editing.set(result.id);
      this.directory.dirty.set(false);
      this.retry.set(false);
      try {
        await this.saved(result.id);
        this.status.set(id ? "Camera settings saved." : "Camera added.");
      } catch {
        this.status.set(
          "Camera saved. Reopen Administration to refresh the camera list.",
        );
      }
      return true;
    } catch (error) {
      if (version === this.version) {
        this.status.set((error as Error).message);
        this.retry.set(true);
      }
      return false;
    } finally {
      this.saving.set(false);
    }
  }
  async test() {
    if (!this.id || this.testing()) return;
    const version = this.version;
    this.testing.set(true);
    this.testStatus.set("Testing saved connection…");
    try {
      const result = await this.api.request<{ rtsp: string; snapshot: string }>(
        "cameras/" + this.id + "/test",
        {},
      );
      if (version === this.version)
        this.testStatus.set(
          "RTSP: " + result.rtsp + ". Snapshot: " + result.snapshot + ".",
        );
    } catch (e) {
      if (version === this.version) this.testStatus.set((e as Error).message);
    } finally {
      if (version === this.version) this.testing.set(false);
    }
  }
  async verify() {
    const version = this.version;
    this.checks.set([]);
    this.profiles.set([]);
    this.commissioning.set("Verifying saved streams…");
    try {
      const report = await this.api.request<{
        checks: Check[];
        profiles?: string[];
      }>("cameras/" + this.id + "/commission", {});
      if (version === this.version) {
        this.checks.set(report.checks);
        this.profiles.set(report.profiles || []);
        this.commissioning.set("");
      }
    } catch (e) {
      if (version === this.version)
        this.commissioning.set((e as Error).message);
    }
  }
  async record() {
    if (!this.id || this.recording()) return;
    this.clearClip();
    const epoch = this.clipEpoch;
    this.recording.set(true);
    try {
      const response = await fetch(
        "/api/cameras/" + this.id + "/test-recording",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      );
      if (!response.ok)
        throw Error((await response.json()).error || "Test recording failed.");
      const blob = await response.blob();
      if (epoch === this.clipEpoch && this.form.getClientRects().length)
        this.clip.set(URL.createObjectURL(blob));
    } catch (e) {
      if (epoch === this.clipEpoch)
        this.commissioning.set((e as Error).message);
    } finally {
      if (epoch === this.clipEpoch) this.recording.set(false);
    }
  }
}
