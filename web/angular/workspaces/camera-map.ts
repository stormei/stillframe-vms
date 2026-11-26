import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  Injectable,
  computed,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { DatePipe } from "@angular/common";
import { RecorderApi } from "../recorder/api";
import { CameraDirectory } from "./directory";

export type Pin = {
  camera: string;
  x: number;
  y: number;
  lastMotion?: number | null;
  eventStart?: number;
  eventEnd?: number;
};
export interface MapLayout {
  revision: number;
  pins: Pin[];
  now: number;
}
const empty = (): MapLayout => ({ revision: 0, pins: [], now: 0 });

@Injectable({ providedIn: "root" })
export class MapLookback {
  readonly minutes = signal(5);
  recent(pin: Pin, now: number) {
    return (
      pin.lastMotion != null &&
      pin.lastMotion <= now &&
      pin.lastMotion >= now - this.minutes() * 60
    );
  }
}

@Component({
  imports: [DatePipe],
  selector: "section[cameramap]",
  templateUrl: "./camera-map.html",
})
export class CameraMap {
  readonly NaN = Number.NaN;
  private api = inject(RecorderApi);
  readonly directory = inject(CameraDirectory);
  private changes = inject(ChangeDetectorRef);
  readonly canvas = viewChild.required<ElementRef<HTMLElement>>("canvas");
  readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>("dialog");
  readonly eventTime = signal<number | null>(null);
  readonly recordingStatus = signal("");
  readonly playbackInstant = signal<number | null>(null);
  navigate = (_id: string, _time: number | null, _play: boolean) => {};
  private pinRequest = 0;
  allowed(right: string) {
    return this.directory
      .cameras()
      .find((c) => c.id === this.opened())
      ?.permissions.includes(right);
  }
  showCamera(time: number | null, play = false) {
    const id = this.opened();
    this.dialog().nativeElement.close();
    this.navigate(id, time, play);
  }
  readonly file = viewChild.required<ElementRef<HTMLInputElement>>("file");
  readonly editButton =
    viewChild.required<ElementRef<HTMLButtonElement>>("editButton");
  readonly lookback =
    viewChild.required<ElementRef<HTMLSelectElement>>("lookback");
  readonly status = signal("");
  readonly layout = signal<MapLayout>(empty());
  private original: MapLayout = empty();
  get dirty() {
    return (
      this.editing() &&
      (!!this.background() ||
        this.reading() ||
        JSON.stringify(this.layout().pins) !==
          JSON.stringify(this.original.pins))
    );
  }
  discard() {
    this.layout.set(this.original);
    this.endEdit();
  }
  readonly editing = signal(false);
  readonly ready = signal(false);
  readonly editor = signal(false);
  readonly saving = signal(false);
  readonly reading = signal(false);
  readonly retry = signal(false);
  readonly chosen = signal("");
  readonly lookbackState = inject(MapLookback);
  readonly minutes = this.lookbackState.minutes;
  readonly background = signal("");
  readonly imageRequest = signal(0);
  readonly source = computed(
    () =>
      this.background() ||
      (this.layout().revision
        ? "/api/map/image?revision=" +
          this.layout().revision +
          (this.imageRequest() ? "&retry=" + this.imageRequest() : "")
        : null),
  );
  readonly canRemove = computed(() =>
    this.layout().pins.some((pin) => pin.camera === this.chosen()),
  );
  readonly opened = signal("");
  private opener?: HTMLElement;
  private timer?: number;
  private request = 0;
  private fileRequest = 0;
  private imageFailed = false;
  constructor() {
    inject(DestroyRef).onDestroy(() => window.clearTimeout(this.timer));
  }
  name(id: string) {
    return this.directory.cameras().find((c) => c.id === id)?.name ?? "Camera";
  }
  recent(p: Pin) {
    return this.lookbackState.recent(p, this.layout().now);
  }
  motion(p: Pin) {
    return this.recent(p)
      ? "Motion at " + new Date(p.lastMotion! * 1000).toLocaleTimeString()
      : Object.hasOwn(p, "lastMotion")
        ? "No recent motion event"
        : "Motion history unavailable";
  }
  async open(editor: boolean) {
    this.editor.set(editor);
    this.ready.set(false);
    this.layout.set(empty());
    this.status.set("Loading map…");
    await this.refresh();
  }
  async refresh() {
    clearTimeout(this.timer);
    const token = ++this.request;
    try {
      const layout = await this.api.request<MapLayout>("map");
      if (token !== this.request) return;
      const oldPin = this.layout().pins.find((p) => p.camera === this.opened());
      this.layout.set(layout);
      const pin = layout.pins.find((p) => p.camera === this.opened());
      if (
        pin &&
        (oldPin?.eventStart !== pin.eventStart ||
          oldPin?.eventEnd !== pin.eventEnd)
      ) {
        this.eventTime.set(null);
        this.recordingStatus.set("");
        void this.loadEvent();
      }
      this.ready.set(true);
      if (this.opened() && !layout.pins.some((p) => p.camera === this.opened()))
        this.dialog().nativeElement.close();
      this.retry.set(this.imageFailed);
      this.status.set(
        this.imageFailed
          ? "Background image unavailable."
          : layout.revision
            ? layout.pins.length
              ? "Orange ! indicates recent motion. Updated " +
                new Date(layout.now * 1000).toLocaleTimeString()
              : "No cameras placed on this map."
            : "",
      );
    } catch (e) {
      if (token !== this.request) return;
      this.ready.set(false);
      this.layout.set(empty());
      this.retry.set(true);
      this.status.set("Map unavailable. " + (e as Error).message);
      if (this.dialog().nativeElement.open) this.dialog().nativeElement.close();
    } finally {
      if (token === this.request)
        this.timer = window.setTimeout(() => this.refresh(), 10000);
    }
  }
  retryImage() {
    if (this.editing()) return;
    this.imageFailed = false;
    this.imageRequest.update((x) => x + 1);
    return this.refresh();
  }
  imageError() {
    this.imageFailed = true;
    this.retry.set(!this.editing());
    this.status.set("Background image unavailable.");
  }
  startEdit() {
    this.original = this.layout();
    ++this.request;
    clearTimeout(this.timer);
    this.retry.set(false);
    this.editing.set(true);
    this.chosen.set("");
    this.status.set("");
    this.changes.detectChanges();
    this.file().nativeElement.focus();
  }
  leave() {
    ++this.request;
    clearTimeout(this.timer);
    this.endEdit();
    if (this.dialog().nativeElement.open) this.dialog().nativeElement.close();
  }
  private endEdit() {
    ++this.fileRequest;
    this.reading.set(false);
    this.saving.set(false);
    this.editing.set(false);
    this.background.set("");
    this.chosen.set("");
    this.file().nativeElement.value = "";
  }
  async cancel() {
    this.endEdit();
    await this.refresh();
    this.changes.detectChanges();
    this.editButton().nativeElement.focus();
  }
  pickFile(input: HTMLInputElement) {
    const serial = ++this.fileRequest,
      file = input.files?.[0];
    this.background.set("");
    this.reading.set(false);
    if (!file) return;
    if (
      file.size > 5 * 1024 * 1024 ||
      !["image/png", "image/jpeg"].includes(file.type)
    ) {
      input.value = "";
      this.status.set("Choose a PNG or JPEG up to 5 MiB.");
      return;
    }
    const reader = new FileReader();
    this.reading.set(true);
    reader.onload = () => {
      if (serial === this.fileRequest) {
        this.background.set(String(reader.result));
        this.status.set("");
        this.imageFailed = false;
      }
    };
    reader.onerror = () => {
      if (serial === this.fileRequest)
        this.status.set("Could not read image. Choose it again.");
    };
    reader.onloadend = () => {
      if (serial === this.fileRequest) this.reading.set(false);
    };
    reader.readAsDataURL(file);
  }
  place(id: string, x: number, y: number) {
    if (
      !this.editing() ||
      this.saving() ||
      !this.directory.cameras().some((c) => c.id === id)
    )
      return;
    const pin = {
      camera: id,
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
    };
    this.layout.update((l) => ({
      ...l,
      pins: l.pins.some((p) => p.camera === id)
        ? l.pins.map((p) => (p.camera === id ? { ...p, ...pin } : p))
        : [...l.pins, pin],
    }));
    this.chosen.set(id);
  }
  palette(id: string) {
    this.chosen.set(id);
    if (this.source() && !this.layout().pins.some((p) => p.camera === id))
      this.place(id, 0.5, 0.5);
    this.changes.detectChanges();
    Array.from(
      this.canvas().nativeElement.querySelectorAll<HTMLButtonElement>(
        ".mapMarker",
      ),
    )
      .find((p) => p.dataset["camera"] === id)
      ?.focus();
  }
  remove() {
    this.layout.update((l) => ({
      ...l,
      pins: l.pins.filter((p) => p.camera !== this.chosen()),
    }));
  }
  drag(event: DragEvent, id: string) {
    if (this.editing() && event.dataTransfer) {
      this.chosen.set(id);
      event.dataTransfer.setData("application/x-stillframe-camera", id);
      event.dataTransfer.effectAllowed = "move";
    }
  }
  point(id: string, event: MouseEvent) {
    const r = this.canvas().nativeElement.getBoundingClientRect();
    if (r.width && r.height)
      this.place(
        id,
        (event.clientX - r.left) / r.width,
        (event.clientY - r.top) / r.height,
      );
  }
  drop(event: DragEvent) {
    event.preventDefault();
    this.point(
      event.dataTransfer?.getData("application/x-stillframe-camera") || "",
      event,
    );
  }
  key(event: KeyboardEvent, pin: Pin) {
    const delta: Record<string, [number, number]> = {
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
    };
    if (this.editing() && delta[event.key]) {
      event.preventDefault();
      this.place(
        pin.camera,
        pin.x + delta[event.key][0] / 100,
        pin.y + delta[event.key][1] / 100,
      );
    }
  }
  openPin(id: string) {
    this.changes.detectChanges();
    const marker = Array.from(
      this.canvas().nativeElement.querySelectorAll<HTMLButtonElement>(
        ".mapMarker",
      ),
    ).find((button) => button.dataset["camera"] === id);
    marker?.click();
  }
  clickPin(event: MouseEvent, button: HTMLElement, id: string) {
    event.stopPropagation();
    if (this.editing()) {
      this.chosen.set(id);
      return;
    }
    this.opener = button;
    this.opened.set(id);
    this.eventTime.set(null);
    this.recordingStatus.set("");
    this.dialog().nativeElement.showModal();
    void this.loadEvent();
  }
  async loadEvent() {
    const token = ++this.pinRequest;
    const id = this.opened();
    const pin = this.layout().pins.find((p) => p.camera === id);
    if (
      pin?.eventStart == null ||
      pin.eventEnd == null ||
      !this.allowed("playback")
    )
      return;
    const start = pin.eventStart * 1000,
      end = pin.eventEnd * 1000;
    this.recordingStatus.set("Checking retained footage…");
    try {
      const spans = await this.api.request<
        { start: string; duration: number }[]
      >("cameras/" + encodeURIComponent(id) + "/recordings");
      if (token !== this.pinRequest) return;
      const retained = spans
        .map((s) => ({ start: Date.parse(s.start), duration: s.duration }))
        .filter((s) => s.start < end && s.start + s.duration * 1000 > start);
      this.eventTime.set(
        retained.length
          ? Math.max(start, Math.min(...retained.map((s) => s.start)))
          : null,
      );
      this.recordingStatus.set(
        retained.length ? "" : "No retained footage for the latest motion.",
      );
    } catch {
      if (token === this.pinRequest)
        this.recordingStatus.set("Recording history unavailable.");
    }
  }
  lastMotion() {
    const time = this.layout().pins.find(
      (p) => p.camera === this.opened(),
    )?.lastMotion;
    return time == null ? "" : new Date(time * 1000).toLocaleString();
  }
  closed() {
    ++this.pinRequest;
    this.opened.set("");
    (this.opener?.isConnected
      ? this.opener
      : this.lookback().nativeElement
    ).focus();
  }
  async save() {
    if (this.saving() || this.reading() || !this.editing()) return;
    const token = this.request;
    this.saving.set(true);
    try {
      await this.api.request("map", {
        revision: this.layout().revision,
        pins: this.layout().pins.map(({ camera, x, y }) => ({ camera, x, y })),
        ...(this.background()
          ? { image: this.background().split(",")[1] }
          : {}),
      });
      if (token !== this.request) return false;
      await this.cancel();
      return true;
    } catch (e) {
      if (token === this.request) {
        this.saving.set(false);
        this.status.set((e as Error).message);
      }
    }
  }
}
