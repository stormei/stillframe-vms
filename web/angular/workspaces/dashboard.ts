import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  viewChild,
} from "@angular/core";
import { DomSanitizer, SafeResourceUrl } from "@angular/platform-browser";
import { RecorderApi } from "../recorder/api";
import {
  Dashboard,
  Dimension,
  Geometry,
  Source,
  Widget,
  WidgetStyle,
  dimensions,
  oversizedNote,
  fits,
  fresh,
  importLayout,
  styleOf,
} from "./layout";

interface GridNode extends Geometry {
  el: HTMLElement;
}
interface Grid {
  batchUpdate(start?: boolean): void;
  makeWidget(el: HTMLElement, geometry: Geometry): void;
  removeWidget(el: HTMLElement, removeDOM: boolean): void;
  update(el: HTMLElement, patch: Partial<Geometry>): void;
  destroy(removeDOM: boolean): void;
  on(event: "change", callback: (e: unknown, nodes: GridNode[]) => void): void;
  on(
    event: "dragstart resizestart",
    callback: (e: unknown, el: HTMLElement) => void,
  ): void;
}
declare global {
  interface Window {
    GridStack: { init(options: object, canvas: HTMLElement): Grid };
  }
}
type Seed = Pick<Widget, "type" | "camera">;
const clone = (v: Dashboard): Dashboard => JSON.parse(JSON.stringify(v));
const delta: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

@Component({
  selector: "section[dashboard]",
  templateUrl: "./dashboard.html",
  host: { "[inert]": "busy" },
})
export class DashboardEditor {
  readonly api = inject(RecorderApi);
  private cd = inject(ChangeDetectorRef);
  private sanitizer = inject(DomSanitizer);
  private canvas = viewChild.required<ElementRef<HTMLElement>>("canvas");
  private undoButton =
    viewChild.required<ElementRef<HTMLButtonElement>>("undoButton");
  readonly keys = dimensions;
  readonly labels = { x: "Column", y: "Row", w: "Width", h: "Height" };
  readonly extras: Seed[] = [
    { type: "clock" },
    { type: "note" },
    { type: "map" },
    { type: "activity" },
  ];
  layouts: Dashboard[] = [];
  accounts: { name: string }[] = [];
  cameras: Source[] = [];
  draft = fresh();
  selected = -1;
  dirty = false;
  busy = false;
  ready = false;
  active = false;
  retryLoad = false;
  retrySave = false;
  status = "";
  clock = "";
  removed?: { widget: Widget; index: number };
  private timer?: number;
  private pendingOpen = false;
  private drag?: Seed;
  private grid?: Grid;
  private rebuilding = false;
  private mounted = new Map<Widget, HTMLElement>();
  private urls = new Map<string, SafeResourceUrl>();
  failedSnapshots = new Set<string>();
  afterSave?: () => Promise<unknown>;
  get current() {
    return this.draft.widgets[this.selected];
  }
  get appearance() {
    return this.current ? styleOf(this.current) : null;
  }
  constructor() {
    inject(DestroyRef).onDestroy(() => this.leave());
  }
  title(w: Seed) {
    return w.type === "camera"
      ? this.cameras.find((c) => c.id === w.camera)?.name ||
          "Camera unavailable"
      : w.type === "clock"
        ? "Local time"
        : { note: "Text note", map: "Map", activity: "Activity" }[w.type];
  }
  live(id: string | undefined) {
    return this.cameras.some(
      (c) => c.id === id && c.permissions?.includes("live"),
    );
  }
  snapshot(id: string) {
    return "/api/cameras/" + encodeURIComponent(id) + "/snapshot";
  }
  preview(id: string | undefined) {
    if (!id || !this.live(id)) return null;
    if (!this.urls.has(id))
      this.urls.set(
        id,
        this.sanitizer.bypassSecurityTrustResourceUrl(
          "/api/cameras/" + encodeURIComponent(id) + "/grid-live/",
        ),
      );
    return this.urls.get(id)!;
  }
  style(widget: Widget) {
    return styleOf(widget);
  }
  font(size: string) {
    return size === "small" ? "0.875rem" : size === "large" ? "1.5rem" : "1rem";
  }
  private changed() {
    this.dirty = true;
    this.removed = undefined;
    this.status = "Unsaved changes";
  }
  private canSwitch() {
    return !this.dirty || window.confirm("Discard unsaved view changes?");
  }
  private choose(value?: Dashboard) {
    this.draft = value ? clone(value) : fresh();
    this.selected = this.draft.widgets.length ? 0 : -1;
    this.dirty = false;
    this.removed = undefined;
    this.retrySave = false;
    this.status = "";
    this.draw();
  }
  switch(id: string, select: HTMLSelectElement) {
    if (this.canSwitch()) this.choose(this.layouts.find((v) => v.id === id));
    else select.value = this.draft.id || "";
  }
  create(input: HTMLInputElement) {
    if (this.canSwitch()) {
      this.choose();
      input.focus();
    }
  }
  rename(value: string) {
    this.draft.name = value;
    this.changed();
  }
  assign(name: string, checked: boolean) {
    this.draft.users = checked
      ? [...this.draft.users, name]
      : this.draft.users.filter((u) => u !== name);
    this.changed();
  }
  select(index: number) {
    this.selected = index;
    this.cd.detectChanges();
  }
  update(patch: Partial<Geometry>) {
    const w = this.current;
    if (!w || !this.grid) return;
    if (!fits({ ...w, ...patch }, this.draft.widgets, this.selected)) {
      this.status = "Choose free cells inside the canvas.";
      return;
    }
    const tile = this.mounted.get(w)!;
    this.grid.update(tile, patch);
    tile.focus();
  }
  geometry(key: Dimension, input: HTMLInputElement) {
    this.update({
      [key]: input.valueAsNumber - Number(key === "x" || key === "y"),
    });
    input.value = String(
      this.current[key] + Number(key === "x" || key === "y"),
    );
  }
  note(text: string) {
    if (this.current) {
      this.current.text = text;
      this.changed();
      if (oversizedNote(text))
        this.status = "Notes may contain up to 1,024 UTF-8 bytes.";
    }
  }
  setStyle(key: keyof WidgetStyle, value: string) {
    if (this.current) {
      this.current.appearance = { ...styleOf(this.current), [key]: value };
      this.changed();
    }
  }
  key(event: KeyboardEvent, index: number) {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (!event.repeat) this.remove(index);
      return;
    }
    const d = delta[event.key];
    if (!d) return;
    event.preventDefault();
    this.selected = index;
    const w = this.current;
    this.update(
      event.shiftKey
        ? { w: w.w + d[0], h: w.h + d[1] }
        : { x: w.x + d[0], y: w.y + d[1] },
    );
  }
  remove(index: number) {
    if (
      !this.ready ||
      this.busy ||
      index < 0 ||
      index >= this.draft.widgets.length
    )
      return;
    const [widget] = this.draft.widgets.splice(index, 1);
    this.selected = Math.min(index, this.draft.widgets.length - 1);
    this.changed();
    this.removed = { widget, index };
    this.status = this.title(widget) + " removed · Unsaved changes";
    this.draw(true);
    if (this.selected < 0) this.undoButton().nativeElement.focus();
  }
  undo() {
    if (!this.removed || this.busy) return;
    const { index, widget } = this.removed;
    this.draft.widgets.splice(index, 0, widget);
    this.selected = index;
    this.changed();
    this.draw(true);
  }
  add(seed: Seed, pos?: { x: number; y: number }) {
    if (this.draft.widgets.length >= 32) {
      this.status = "A view can contain 32 widgets.";
      return;
    }
    const w: Widget = {
      ...seed,
      x: 0,
      y: 0,
      w: seed.type === "camera" ? 4 : 3,
      h: seed.type === "camera" ? 3 : 2,
    };
    if (pos) Object.assign(w, pos);
    else {
      outer: for (let y = 0; y < 24; y++)
        for (let x = 0; x < 12; x++) {
          Object.assign(w, { x, y });
          if (fits(w, this.draft.widgets)) break outer;
        }
    }
    if (!fits(w, this.draft.widgets)) {
      this.status = "Drop the widget in a free area of the grid.";
      return;
    }
    this.draft.widgets.push(w);
    this.selected = this.draft.widgets.length - 1;
    this.changed();
    this.draw(true);
  }
  dragStart(seed: Seed, event: DragEvent) {
    this.drag = seed;
    event.dataTransfer?.setData("text/plain", this.title(seed));
    const b = event.currentTarget as HTMLElement;
    if (b.querySelector("img")?.naturalWidth)
      event.dataTransfer?.setDragImage(b, 12, 12);
  }
  dragEnd() {
    this.drag = undefined;
  }
  dragOver(event: DragEvent) {
    if (this.drag) event.preventDefault();
  }
  drop(event: DragEvent) {
    if (!this.drag) return;
    event.preventDefault();
    const r = this.canvas().nativeElement.getBoundingClientRect();
    this.add(this.drag, {
      x: Math.floor(((event.clientX - r.left) * 12) / r.width),
      y: Math.floor(((event.clientY - r.top) * 24) / r.height),
    });
    this.dragEnd();
  }
  private draw(focus = false) {
    if (!this.active) return;
    const canvas = this.canvas().nativeElement;
    if (!this.grid) {
      const factory = window.GridStack;
      this.grid = factory.init(
        {
          auto: false,
          column: 12,
          minRow: 24,
          maxRow: 24,
          cellHeight: 28,
          margin: 2,
          float: true,
          animate: false,
          alwaysShowResizeHandle: true,
          resizable: { handles: "se" },
        },
        canvas,
      );
      this.grid.on("change", (_, nodes) => {
        if (this.rebuilding) return;
        for (const n of nodes) {
          const w = this.draft.widgets[Number(n.el.dataset["index"])];
          if (w) Object.assign(w, { x: n.x, y: n.y, w: n.w, h: n.h });
        }
        this.changed();
        this.cd.detectChanges();
      });
      this.grid.on("dragstart resizestart", (_, tile) =>
        this.select(Number(tile.dataset["index"])),
      );
    }
    this.rebuilding = true;
    this.grid.batchUpdate();
    try {
      for (const [w, tile] of this.mounted)
        if (!this.draft.widgets.includes(w)) {
          this.grid.removeWidget(tile, false);
          this.mounted.delete(w);
        }
      this.cd.detectChanges();
      for (const tile of Array.from(
        canvas.querySelectorAll<HTMLElement>(".designTile"),
      )) {
        const w = this.draft.widgets[Number(tile.dataset["index"])];
        if (!this.mounted.has(w)) {
          this.mounted.set(w, tile);
          this.grid.makeWidget(tile, { x: w.x, y: w.y, w: w.w, h: w.h });
        }
      }
    } finally {
      this.grid.batchUpdate(false);
      this.rebuilding = false;
    }
    if (focus) this.mounted.get(this.current)?.focus();
  }
  leave() {
    this.active = false;
    this.ready = false;
    clearInterval(this.timer);
    this.timer = undefined;
    this.rebuilding = true;
    this.grid?.destroy(false);
    this.rebuilding = false;
    this.grid = undefined;
    this.mounted.clear();
    this.drag = undefined;
    this.cd.markForCheck();
  }
  private finish() {
    this.busy = false;
    if (this.pendingOpen) {
      this.pendingOpen = false;
      if (this.active) queueMicrotask(() => this.open());
    }
  }
  async open() {
    this.active = true;
    if (this.busy) {
      this.pendingOpen = true;
      return;
    }
    this.busy = true;
    try {
      [this.layouts, this.accounts, this.cameras] = await Promise.all([
        this.api.request<Dashboard[]>("dashboards"),
        this.api.request<{ name: string }[]>("users"),
        this.api.request<Source[]>("cameras"),
      ]);
      if (!this.active) return;
      this.failedSnapshots.clear();
      this.urls.clear();
      this.ready = true;
      this.retryLoad = false;
      if (!this.dirty)
        this.choose(
          this.layouts.find((v) => v.id === this.draft.id) || this.layouts[0],
        );
      else this.draw();
      const tick = () => {
        this.clock = new Date().toLocaleTimeString();
        this.cd.markForCheck();
      };
      tick();
      clearInterval(this.timer);
      this.timer = window.setInterval(tick, 1000);
    } catch (e) {
      this.ready = false;
      this.retryLoad = true;
      this.status = (e as Error).message;
    } finally {
      this.finish();
      this.cd.markForCheck();
    }
  }
  discard() {
    this.choose(this.layouts.find((layout) => layout.id === this.draft.id));
  }
  async save(pendingDraft = false) {
    if (
      (!this.ready && !(pendingDraft && this.dirty && !this.active)) ||
      this.busy
    )
      return;
    if (
      this.draft.widgets.some(
        (w) => w.type === "note" && oversizedNote(w.text || ""),
      )
    ) {
      this.status = "Notes may contain up to 1,024 UTF-8 bytes.";
      return;
    }
    if (!this.draft.name.trim()) {
      this.status = "Enter a view name.";
      return;
    }
    this.busy = true;
    try {
      Object.assign(
        this.draft,
        await this.api.request("dashboards", this.draft),
      );
      this.dirty = false;
      this.removed = undefined;
      this.retrySave = false;
      this.layouts = [
        ...this.layouts.filter((v) => v.id !== this.draft.id),
        clone(this.draft),
      ];
      this.status = "Dashboard saved.";
      try {
        await this.afterSave?.();
      } catch {
        this.status = "Dashboard saved. Reopen Viewer to refresh its list.";
      }
    } catch (e) {
      this.retrySave = true;
      this.status = (e as Error).message;
    } finally {
      this.finish();
      this.cd.markForCheck();
    }
  }
  async reload() {
    if (!this.draft.id || this.busy || !this.canSwitch()) return;
    this.busy = true;
    try {
      const latest = await this.api.request<Dashboard[]>("dashboards");
      const found = latest.find((v) => v.id === this.draft.id);
      if (!found) throw Error("Dashboard is no longer available.");
      this.layouts = latest;
      this.choose(found);
      this.status = "Saved view reloaded.";
    } catch (e) {
      this.status = (e as Error).message;
    } finally {
      this.finish();
      this.cd.markForCheck();
    }
  }
  export() {
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            {
              format: "stillframe-dashboard",
              version: 1,
              name: this.draft.name,
              widgets: this.draft.widgets,
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "stillframe-view.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async import(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file || this.busy || !this.canSwitch()) return;
    this.busy = true;
    try {
      if (file.size > 65536) throw Error("Layout file exceeds 64 KiB.");
      const { draft, skipped } = importLayout(await file.text(), this.cameras);
      this.choose(draft);
      this.changed();
      this.status =
        "Imported draft. " + skipped + " unavailable cameras skipped.";
    } catch (e) {
      this.status = (e as Error).message;
    } finally {
      this.finish();
      this.cd.markForCheck();
    }
  }
}
