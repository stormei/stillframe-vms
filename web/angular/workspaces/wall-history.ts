import { Injectable, computed, signal } from "@angular/core";
import { Source } from "./layout";
interface Interval {
  start: number;
  end: number;
}
interface Incident extends Interval {
  kind: string;
  systemFault?: boolean;
}
interface Slot {
  c?: Source;
  spans: Interval[];
  history: Incident[];
  failed?: boolean;
}
interface Bar {
  kind: string;
  left: number;
  width: number;
}
interface Row {
  camera: string;
  name: string;
  kind: string;
  start: number;
  end: number;
  thumbnail: boolean;
}
@Injectable({ providedIn: "root" })
export class WallHistory {
  readonly tracks = signal<{ name: string; bars: Bar[] }[]>([]);
  readonly viewEvents = signal<Row[]>([]);
  readonly events = signal<Row[]>([]);
  readonly results = signal<Row[]>([]);
  readonly eventMessage = signal("");
  readonly searchMessage = signal("");
  readonly saved = signal<{ id: string; name: string; widgets?: unknown[] }[]>(
    [],
  );
  readonly groups = computed(() =>
    [
      { label: "Assigned to me", views: this.saved().filter((v) => v.widgets) },
      { label: "My views", views: this.saved().filter((v) => !v.widgets) },
    ].filter((group) => group.views.length),
  );
  readonly active = signal("");
  readonly loaded = signal(false);
  readonly filters = signal<Source[]>([]);
  readonly clock = (s: number) => new Date(s * 1000).toLocaleTimeString();
  readonly date = (s: number) => new Date(s * 1000).toLocaleString();
  readonly round = Math.round;
  readonly seek = (e: MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (rect.width) this.seekFraction((e.clientX - rect.left) / rect.width);
  };
  seekFraction = (_f: number) => {};
  review = (_row: Row, _search: boolean) => {};
  choose = (_id: string) => {};
  thumbnail(row: Row) {
    return (
      "/api/cameras/" +
      encodeURIComponent(row.camera) +
      "/thumbnail?start=" +
      encodeURIComponent(new Date(row.start * 1000).toISOString())
    );
  }
  hideThumbnail(row: Row, search: boolean) {
    const list = search ? this.results : this.events;
    list.update((rows) =>
      rows.map((r) => (r === row ? { ...r, thumbnail: false } : r)),
    );
  }
  drawTracks(slots: Slot[], start: number, end: number) {
    this.tracks.set(
      slots
        .filter((s) => s.c)
        .map((s) => {
          const bars: Bar[] = [];
          const add = (a: number, b: number, kind: string) => {
            const l = Math.max(a, start),
              r = Math.min(b, end);
            if (r > l)
              bars.push({
                kind,
                left: (100 * (l - start)) / (end - start),
                width: (100 * (r - l)) / (end - start),
              });
          };
          for (const span of s.spans) add(span.start, span.end, "footage");
          for (const p of s.history)
            add(
              p.start * 1000,
              p.end * 1000,
              p.kind.includes("outage")
                ? "outage"
                : p.systemFault
                  ? "fault"
                  : ["motion", "preview"].includes(p.kind)
                    ? "event"
                    : p.kind === "monitored"
                      ? "monitored"
                      : "unknown",
            );
          return { name: s.c!.name, bars };
        }),
    );
  }
  drawEvents(
    items: (Incident & { c: Source })[],
    slots: Slot[],
    type: string,
    filter: string,
  ) {
    const all = [...items]
      .sort((a, b) => b.start - a.start)
      .map((e) => ({
        ...e,
        camera: e.c.id,
        name: e.c.name,
        thumbnail: slots.some(
          (s) =>
            s.c?.id === e.c.id &&
            s.spans.some(
              (p) => p.end > e.start * 1000 && p.start < e.end * 1000,
            ),
        ),
      }));
    this.viewEvents.set(all.slice(0, 100));
    const rows = all.filter(
      (e) =>
        (!filter || filter === e.camera) &&
        (type === "all" ||
          (type === "motion") === ["motion", "preview"].includes(e.kind)),
    );
    this.events.set(rows.slice(0, 100));
    this.eventMessage.set(
      slots.some((s) => s.failed)
        ? "Some camera history is unavailable."
        : rows.length
          ? ""
          : "No matching events in this window.",
    );
  }
  search(rows: (Incident & { camera: string })[], cameras: Source[]) {
    this.results.set(
      rows.slice(0, 500).flatMap((row) => {
        const c = cameras.find((c) => c.id === row.camera);
        return c ? [{ ...row, name: c.name, thumbnail: true }] : [];
      }),
    );
    this.searchMessage.set(
      rows.length > 500
        ? "First 500 matches. Narrow the time range."
        : rows.length
          ? ""
          : "No matching events.",
    );
  }
  clear() {
    this.viewEvents.set([]);
    this.results.set([]);
    this.events.set([]);
    this.eventMessage.set("");
    this.searchMessage.set("");
  }
}
