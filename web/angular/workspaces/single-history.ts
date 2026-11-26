import { Injectable, signal } from "@angular/core";
interface Span {
  start: number;
  end: number;
}
interface Motion extends Span {
  kind: string;
}
interface EventRow {
  label: string;
  time: number;
  target: number | null;
  fault: boolean;
}
interface Coverage {
  kind: string;
  left: number;
  width: number;
  title: string;
}
@Injectable({ providedIn: "root" })
export class SingleHistory {
  readonly events = signal<EventRow[]>([]);
  readonly bars = signal<Coverage[]>([]);
  readonly summary = signal("");
  readonly retry = signal(false);
  readonly clock = (t: number) => new Date(t).toLocaleTimeString();
  readonly iso = (t: number) => new Date(t).toISOString();
  play = (_t: number) => {};
  reset() {
    this.events.set([]);
    this.retry.set(false);
    this.summary.set("Loading event history…");
  }
  update(items: Motion[], projected: number, start: number, spans: Span[]) {
    const rows = items
      .filter(
        (r) =>
          ["motion", "preview"].includes(r.kind) || r.kind.includes("outage"),
      )
      .map((row) => {
        const time = Math.max(start, row.start * 1000),
          fault = row.kind.includes("outage"),
          span = spans.find((s) => s.end > time && s.start < row.end * 1000);
        return {
          time,
          label: fault
            ? row.kind
            : row.kind === "preview"
              ? "Preview"
              : "Motion",
          fault,
          target: fault ? time : span ? Math.max(time, span.start) : null,
        };
      });
    this.events.set(rows);
    this.summary.set(
      (rows.length
        ? rows.length +
          " event" +
          (rows.length === 1 ? "" : "s") +
          " in this window"
        : "No events in this time window.") +
        (rows.some((r) => r.label === "Preview")
          ? " · " + Math.round(projected) + " s projected in preview"
          : ""),
    );
  }
  draw(items: Motion[], spans: Span[], start: number, end: number) {
    const bars: Coverage[] = [];
    const add = (a: number, b: number, kind: string, label: string) => {
      const left = Math.max(start, a),
        right = Math.min(end, b);
      if (right <= left) return;
      bars.push({
        kind,
        left: ((left - start) * 100) / (end - start),
        width: ((right - left) * 100) / (end - start),
        title: label
          ? label + " · " + this.clock(left)
          : this.clock(left) + " – " + this.clock(right),
      });
    };
    for (const r of items)
      add(
        r.start * 1000,
        r.end * 1000,
        r.kind.includes("unknown")
          ? "unknown"
          : r.kind.includes("outage")
            ? "outage"
            : r.kind === "monitored"
              ? "monitored"
              : "event",
        r.kind,
      );
    for (const r of spans) add(r.start, r.end, "footage", "");
    this.bars.set(bars);
  }
}
