import { Injectable, inject, signal } from "@angular/core";
import { RecorderApi } from "../recorder/api";
import { Source } from "./layout";

interface Slot {
  c?: Source;
  loaded: boolean;
  spans: { start: number; end: number }[];
}
interface Bookmark {
  id: string;
  name: string;
  note: string;
  author: string;
  start: number;
  end: number;
  cameras: string[];
}
interface ExportJob {
  id: string;
  state: string;
  progress: number;
  start: string;
  end: string;
  cameras: string[];
}
interface MarkedRange {
  start: string;
  end: string;
}
interface Selection {
  camera: Source;
  checked: boolean;
  coverage: string;
}
interface ArchiveContext {
  range: () => MarkedRange;
  slots: () => Slot[];
  reopen: (b: Bookmark) => Promise<void>;
  notify: (message: string) => void;
}
@Injectable({ providedIn: "root" })
export class Archive {
  private api = inject(RecorderApi);
  private context?: ArchiveContext;
  readonly bookmarks = signal<(Bookmark & { coverage: string })[]>([]);
  readonly jobs = signal<ExportJob[]>([]);
  readonly candidates = signal<Selection[]>([]);
  readonly bookmarkError = signal("");
  readonly exportError = signal("");
  readonly saving = signal(false);
  private period?: MarkedRange;
  private scope: string[] = [];
  private epoch = 0;
  private jobRequest = 0;
  readonly time = (t: number) => new Date(t * 1000).toLocaleTimeString();
  readonly date = (t: number) => new Date(t * 1000).toLocaleString();
  clear() {
    this.epoch++;
    this.jobRequest++;
    this.period = undefined;
    this.scope = [];
    this.jobs.set([]);
    this.bookmarks.set([]);
    this.candidates.set([]);
  }
  bind(context: ArchiveContext) {
    this.context = context;
  }
  private notify(e: unknown) {
    this.context?.notify((e as Error).message);
  }
  private distinct(right: string) {
    const seen = new Set<string>();
    return this.context!.slots().filter((s): s is Slot & { c: Source } => {
      if (!s.c?.permissions?.includes(right) || seen.has(s.c.id)) return false;
      seen.add(s.c.id);
      return true;
    });
  }
  private coverage(start: number, end: number, slot: Slot) {
    if (!slot.loaded) return "Coverage unavailable";
    const chunks: string[] = [];
    let cursor = start;
    const label = (name: string, left: number, right: number) =>
      chunks.push(
        name + " " + this.time(left / 1000) + "–" + this.time(right / 1000),
      );
    for (const r of slot.spans) {
      const left = Math.max(start, r.start, cursor),
        right = Math.min(end, r.end);
      if (right <= left) continue;
      if (cursor < left) label("Gap", cursor, left);
      label("Recorded", left, right);
      cursor = right;
    }
    if (cursor < end) label("Gap", cursor, end);
    return chunks.join(", ");
  }
  open(dialog: HTMLDialogElement, exporting: boolean) {
    if (!this.context || this.saving()) return;
    try {
      this.period = this.context.range();
      if (exporting) {
        this.exportError.set("");
        const slots = this.distinct("export");
        this.candidates.set(
          slots.map((s) => ({
            camera: s.c,
            checked: true,
            coverage: this.coverage(
              Date.parse(this.period!.start),
              Date.parse(this.period!.end),
              s,
            ),
          })),
        );
      } else {
        this.bookmarkError.set("");
        this.scope = this.distinct("playback").map((s) => s.c.id);
      }
      dialog.showModal();
    } catch (e) {
      this.notify(e);
    }
  }
  async saveBookmark(
    e: Event,
    dialog: HTMLDialogElement,
    name: string,
    note: string,
  ) {
    e.preventDefault();
    if (!this.period || this.saving()) return;
    this.saving.set(true);
    try {
      await this.api.request("bookmarks", {
        start: Date.parse(this.period.start) / 1000,
        end: Date.parse(this.period.end) / 1000,
        name,
        note,
        cameras: this.scope,
      });
      dialog.close();
      await this.listBookmarks();
    } catch (err) {
      this.bookmarkError.set((err as Error).message);
    } finally {
      this.saving.set(false);
    }
  }
  async listBookmarks() {
    const epoch = ++this.epoch;
    try {
      const rows = await this.api.request<Bookmark[]>("bookmarks");
      if (epoch !== this.epoch) return;
      this.bookmarks.set(
        rows.map((b) => ({ ...b, coverage: "Checking retained footage…" })),
      );
      for (const row of rows) {
        let retained = 0,
          unavailable = false;
        for (const id of row.cameras) {
          if (epoch !== this.epoch) return;
          try {
            const spans = await this.api.request<
              { start: string; duration: number }[]
            >("cameras/" + encodeURIComponent(id) + "/recordings");
            if (
              spans.some(
                (p) =>
                  Date.parse(p.start) < row.end * 1000 &&
                  Date.parse(p.start) + p.duration * 1000 > row.start * 1000,
              )
            )
              retained++;
          } catch {
            unavailable = true;
          }
        }
        if (epoch !== this.epoch) return;
        const coverage = unavailable
          ? "Archive unavailable"
          : retained
            ? retained + " of " + row.cameras.length + " cameras have footage"
            : "Footage expired or absent";
        this.bookmarks.update((list) =>
          list.map((b) => (b.id === row.id ? { ...b, coverage } : b)),
        );
      }
    } catch (e) {
      if (epoch === this.epoch) this.notify(e);
    }
  }
  async reopen(b: Bookmark) {
    try {
      await this.context?.reopen(b);
    } catch (e) {
      this.notify(e);
    }
  }
  async remove(b: Bookmark) {
    try {
      await this.api.request("bookmarks", { id: b.id, delete: true });
      await this.listBookmarks();
    } catch (e) {
      this.notify(e);
    }
  }
  async listJobs() {
    const version = ++this.jobRequest;
    try {
      const rows = await this.api.request<ExportJob[]>("exports");
      if (version === this.jobRequest) this.jobs.set(rows);
    } catch (e) {
      if (version === this.jobRequest) this.notify(e);
    }
  }
  async jobAction(j: ExportJob, cancel: boolean) {
    try {
      await this.api.request(
        cancel ? "exports/" + encodeURIComponent(j.id) : "exports",
        cancel ? {} : { start: j.start, end: j.end, cameras: j.cameras },
      );
      await this.listJobs();
    } catch (e) {
      this.notify(e);
    }
  }
  async export(e: Event, dialog: HTMLDialogElement) {
    e.preventDefault();
    if (!this.period || this.saving()) return;
    const cameras = this.candidates()
      .filter((c) => c.checked)
      .map((c) => c.camera.id);
    if (!cameras.length) {
      this.exportError.set("Select at least one camera.");
      return;
    }
    this.saving.set(true);
    try {
      await this.api.request("exports", { ...this.period, cameras });
      dialog.close();
      await this.listJobs();
    } catch (err) {
      this.exportError.set((err as Error).message);
    } finally {
      this.saving.set(false);
    }
  }
}
