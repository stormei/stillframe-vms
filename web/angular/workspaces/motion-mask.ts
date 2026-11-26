import {
  Component,
  ChangeDetectorRef,
  ElementRef,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { RecorderApi } from "../recorder/api";
type Point = [number, number];
const bounds = ([x, y]: Point, [u, v]: Point) => [
  Math.min(x, u),
  Math.min(y, v),
  Math.max(x, u),
  Math.max(y, v),
];
const valid = (r: number[]) =>
  r.length === 4 &&
  r.every((v) => Number.isFinite(v) && v >= 0 && v <= 100) &&
  r[0] < r[2] &&
  r[1] < r[3];
@Component({
  selector: "sf-motion-mask",
  templateUrl: "./motion-mask.html",
  styles: [":host {display:contents}"],
})
export class MotionMask {
  private api = inject(RecorderApi);
  private cd = inject(ChangeDetectorRef);
  private field = viewChild.required<ElementRef<HTMLTextAreaElement>>("field");
  private overlay = viewChild.required<ElementRef<HTMLElement>>("overlay");
  camera = "";
  src = signal("");
  status = signal("");
  caption = signal("Load camera preview");
  visible = signal(false);
  boxes = signal<number[][]>([]);
  private version = 0;
  private recorded = "";
  private drag?: { id: number; start: Point; end: Point };
  changed = () => {};
  reset(camera: string, rectangles: number[][]) {
    this.version++;
    this.camera = camera;
    this.drag = undefined;
    this.src.set("");
    this.status.set("");
    this.visible.set(false);
    this.caption.set("Load camera preview");
    this.field().nativeElement.value = rectangles
      .map((rect) => rect.join(", "))
      .join("\n");
    this.paint();
    this.cd.markForCheck();
  }
  private rectangles() {
    const text = this.field().nativeElement.value.trim();
    return text
      ? text.split("\n").map((line) => line.trim().split(/[ ,]+/).map(Number))
      : [];
  }
  paint() {
    const list = this.rectangles();
    this.field().nativeElement.setCustomValidity(
      list.length <= 12 && list.every(valid)
        ? ""
        : "Use up to 12 rectangles with increasing coordinates between 0 and 100.",
    );
    if (this.drag) list.push(bounds(this.drag.start, this.drag.end));
    this.boxes.set(list.filter(valid));
  }
  load() {
    if (!this.camera) return;
    this.version++;
    this.recorded = "";
    this.drag = undefined;
    this.status.set("Loading saved camera preview…");
    this.visible.set(false);
    this.src.set(
      "/api/cameras/" +
        encodeURIComponent(this.camera) +
        "/snapshot?t=" +
        Date.now(),
    );
  }
  loaded(url: string) {
    if (url !== this.src()) return;
    this.visible.set(true);
    this.paint();
    this.status.set(
      (this.recorded
        ? "Recorded frame · " + new Date(this.recorded).toLocaleString() + ". "
        : "") + "Drag to exclude an area, or edit the coordinates below.",
    );
    this.caption.set("Refresh preview");
  }
  async failed(url: string) {
    if (url !== this.src()) return;
    const version = this.version;
    if (!this.recorded) {
      try {
        const list = await this.api.request<{ start: string }[]>(
          "cameras/" + encodeURIComponent(this.camera) + "/recordings",
        );
        if (version !== this.version) return;
        const latest = list.reduce(
          (last, s) =>
            Date.parse(s.start) > Date.parse(last.start) ? s : last,
          list[0],
        );
        if (latest) {
          this.recorded = latest.start;
          this.src.set(
            "/api/cameras/" +
              encodeURIComponent(this.camera) +
              "/thumbnail?start=" +
              encodeURIComponent(latest.start),
          );
          return;
        }
      } catch {
        if (version !== this.version) return;
      }
    }
    this.status.set(
      "Preview unavailable. You can still edit the coordinates below.",
    );
    this.caption.set("Retry preview");
  }
  private point(e: PointerEvent): Point {
    const b = this.overlay().nativeElement.getBoundingClientRect();
    const pct = (p: number) => Math.max(0, Math.min(100, Math.round(100 * p)));
    return [
      pct((e.clientX - b.left) / b.width),
      pct((e.clientY - b.top) / b.height),
    ];
  }
  down(e: PointerEvent) {
    if (e.button !== 0 || this.drag) return;
    const list = this.rectangles();
    if (list.length >= 12 || !list.every(valid)) {
      this.status.set(
        "Correct the coordinates or remove a rectangle before adding another (maximum 12).",
      );
      return;
    }
    const start = this.point(e);
    this.drag = { id: e.pointerId, start, end: start };
    this.overlay().nativeElement.setPointerCapture(e.pointerId);
  }
  move(e: PointerEvent) {
    if (this.drag && this.drag.id === e.pointerId) {
      this.drag.end = this.point(e);
      this.paint();
    }
  }
  up(e: PointerEvent) {
    if (!this.drag || this.drag.id !== e.pointerId) return;
    const rect = bounds(this.drag.start, this.point(e));
    this.drag = undefined;
    if (valid(rect)) {
      const field = this.field().nativeElement;
      field.value = [field.value.trim(), rect.join(", ")]
        .filter(Boolean)
        .join("\n");
      this.changed();
      this.status.set("Exclusion added. Save camera changes to apply it.");
    }
    this.paint();
    this.cd.detectChanges();
  }
  cancel() {
    this.drag = undefined;
    this.paint();
  }
}
