import {
  Component,
  DestroyRef,
  ElementRef,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { Match, searchFrames, timestamp } from "../recorder/frame-search";
export interface Recording {
  name: string;
  url: string;
  demo: boolean;
}
const clamp = (v: number) => Math.max(0, Math.min(1, v));
@Component({
  selector: "sf-recording-review",
  templateUrl: "./recording-review.html",
})
export class RecordingReview {
  readonly sources = signal(false);
  readonly catalog = signal<Recording[]>([]);
  readonly selected = signal<Recording | null>(null);
  private player = viewChild.required<ElementRef<HTMLVideoElement>>("player");
  private surface = viewChild.required<ElementRef<HTMLElement>>("surface");
  readonly region = signal([0.25, 0.25, 0.5, 0.5]);
  readonly coords = ["Left", "Top", "Width", "Height"];
  readonly round = Math.round;
  readonly status = signal("Loading recording…");
  readonly ready = signal(false);
  readonly playing = signal(false);
  readonly position = signal(0);
  readonly duration = signal(0);
  readonly details = signal("Recorded footage");
  readonly matches = signal<Match[]>([]);
  readonly searched = signal(false);
  readonly progress = signal<number | null>(null);
  readonly lead = signal("2");
  readonly preference = signal("Applies when you open a search result.");
  readonly format = timestamp;
  private job?: AbortController;
  private drag?: number[];
  private observer?: ResizeObserver;
  private owned: string[] = [];
  private nav = new AbortController();
  appearance = () => {};
  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.cancel();
      this.nav.abort();
      this.observer?.disconnect();
      this.owned.forEach((url) => URL.revokeObjectURL(url));
    });
  }
  start(
    url: string | null,
    source: Recording | undefined,
    appearance: () => void,
  ) {
    this.appearance = appearance;
    const first = source ?? {
      name: "Workshop bench",
      url: url || "",
      demo: true,
    };
    try {
      const saved = localStorage.getItem("stillframe.lead");
      if (saved && ["1", "2", "5"].includes(saved)) this.lead.set(saved);
    } catch {}
    for (const [id, admin] of [
      ["viewer", false],
      ["sources", true],
    ] as const)
      document
        .getElementById(id)
        ?.addEventListener("click", () => this.workspace(admin), {
          signal: this.nav.signal,
        });
    this.observer = new ResizeObserver(() => this.fit());
    this.observer.observe(this.surface().nativeElement.parentElement!);
    this.catalog.set([first]);
    this.open(first);
  }
  workspace(admin: boolean) {
    this.sources.set(admin);
    document
      .querySelector(".skipLink")
      ?.setAttribute("href", admin ? "#manage" : "#view");
    document
      .getElementById("sources")
      ?.setAttribute("aria-current", admin ? "page" : "false");
    document
      .getElementById("viewer")
      ?.setAttribute("aria-current", admin ? "false" : "page");
    if (admin) this.player().nativeElement.pause();
    else requestAnimationFrame(() => this.fit());
  }
  open(s: Recording) {
    this.cancel();
    this.selected.set(s);
    this.ready.set(false);
    this.position.set(0);
    this.duration.set(0);
    this.details.set("Recorded footage");
    this.reset();
    this.workspace(false);
    const v = this.player().nativeElement;
    v.pause();
    v.src = s.url;
    this.status.set("Loading recording…");
    v.load();
  }
  importFile(input: HTMLInputElement) {
    const f = input.files?.[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    this.owned.push(url);
    const s = { name: f.name, url, demo: false };
    this.catalog.update((list) => [...list, s]);
    this.open(s);
    input.value = "";
  }
  saveLead(value: string) {
    this.lead.set(value);
    try {
      localStorage.setItem("stillframe.lead", value);
      this.preference.set("Saved for this browser.");
    } catch {
      this.preference.set("Applied for this session.");
    }
  }
  fit() {
    const v = this.player().nativeElement;
    if (!v.videoWidth) return;
    const s = this.surface().nativeElement,
      box = s.parentElement!.getBoundingClientRect(),
      ratio = Math.min(box.width / v.videoWidth, box.height / v.videoHeight);
    s.style.width = v.videoWidth * ratio + "px";
    s.style.height = v.videoHeight * ratio + "px";
  }
  metadata(v: HTMLVideoElement) {
    if (!Number.isFinite(v.duration)) {
      this.status.set(
        "This recording has no seekable duration. Open a finalized video file.",
      );
      return;
    }
    this.fit();
    this.duration.set(v.duration);
    this.details.set(
      v.videoWidth +
        " × " +
        v.videoHeight +
        "  ·  " +
        (this.selected()?.demo ? "Generated workshop fixture" : "Local file"),
    );
    v.currentTime = this.selected()?.demo
      ? Math.min(15, v.duration)
      : Math.max(0, v.duration - 0.15);
  }
  loaded() {
    if (this.duration()) {
      this.ready.set(true);
      this.status.set("Reference is the current frame.");
    }
  }
  failed() {
    this.cancel();
    this.ready.set(false);
    this.status.set(
      "The browser could not decode this recording. Try H.264 MP4 or VP9 WebM.",
    );
  }
  toggle(v: HTMLVideoElement) {
    if (v.paused)
      v.play().catch(() => this.status.set("Playback unavailable."));
    else v.pause();
  }
  setRegion(values: number[]) {
    this.cancel();
    const x = Math.min(0.98, clamp(values[0])),
      y = Math.min(0.98, clamp(values[1]));
    this.region.set([
      x,
      y,
      Math.max(0.02, Math.min(1 - x, values[2])),
      Math.max(0.02, Math.min(1 - y, values[3])),
    ]);
    this.matches.set([]);
    this.searched.set(false);
  }
  coordinate(i: number, v: string) {
    const box = [...this.region()];
    box[i] = clamp(Number(v) / 100);
    this.setRegion(box);
  }
  reset() {
    this.setRegion(
      this.selected()?.demo ? [0.36, 0.55, 0.28, 0.26] : [0.25, 0.25, 0.5, 0.5],
    );
  }
  point(e: PointerEvent) {
    const r = this.surface().nativeElement.getBoundingClientRect();
    return [
      clamp((e.clientX - r.left) / r.width),
      clamp((e.clientY - r.top) / r.height),
    ];
  }
  down(e: PointerEvent) {
    if (e.button !== 0) return;
    this.player().nativeElement.pause();
    this.cancel();
    this.drag = this.point(e);
    this.surface().nativeElement.setPointerCapture(e.pointerId);
  }
  move(e: PointerEvent) {
    if (!this.drag) return;
    const [x, y] = this.point(e);
    this.setRegion([
      Math.min(x, this.drag[0]),
      Math.min(y, this.drag[1]),
      Math.abs(x - this.drag[0]),
      Math.abs(y - this.drag[1]),
    ]);
  }
  release() {
    this.drag = undefined;
  }
  cancel() {
    if (this.job) this.status.set("Search cancelled.");
    this.job?.abort();
    this.job = undefined;
    this.progress.set(null);
  }
  async search(span: number) {
    const s = this.selected();
    if (this.job || !s || !this.ready()) return;
    const v = this.player().nativeElement;
    v.pause();
    const ref = v.currentTime,
      start = span ? Math.max(0, ref - span) : 0;
    if (ref - start < 3) {
      this.status.set(
        "Choose a reference at least three seconds into the recording.",
      );
      return;
    }
    const job = (this.job = new AbortController());
    this.progress.set(0);
    this.matches.set([]);
    this.searched.set(false);
    this.status.set("Comparing decoded frames…");
    try {
      const result = await searchFrames(
        s.url,
        [...this.region()],
        start,
        ref,
        job.signal,
        (value) => {
          if (this.job === job) this.progress.set(value);
        },
      );
      if (this.job !== job) return;
      this.matches.set(result.matches);
      this.searched.set(true);
      this.status.set(
        "Search complete · " + result.count + " frames compared.",
      );
    } catch (e) {
      if (this.job === job) this.status.set((e as Error).message);
    } finally {
      if (this.job === job) {
        this.job = undefined;
        this.progress.set(null);
      }
    }
  }
  playMatch(time: number) {
    const v = this.player().nativeElement;
    v.currentTime = Math.max(0, time - Number(this.lead()));
    v.play().catch(() => this.status.set("Playback unavailable."));
  }
}
