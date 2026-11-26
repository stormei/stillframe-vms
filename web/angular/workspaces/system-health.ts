import { Component, inject, signal } from "@angular/core";
import { RecorderApi } from "../recorder/api";

interface CameraStorage {
  id: string;
  name: string;
  days: number;
  oldestSegment?: string;
}
interface StorageReport {
  path: string;
  free: number;
  cameras: CameraStorage[];
  observations?: Record<
    string,
    { State: string; Seen: number; LastGood?: number }
  >;
}
interface Audit {
  stamp: number;
  actor: string;
  action: string;
  target: string;
  start?: string;
  end?: string;
  cameras?: string;
}
interface Fault {
  id: string;
  name: string;
  kind: string;
  started: number;
  ended?: number;
  ack?: string;
}

@Component({
  selector: "section[sfHealth]",
  template: `
    <h1>Logs</h1>
    <h2>Recorder diagnostics</h2>
    @if (error()) {
      <p role="alert">{{ error() }}</p>
      <button (click)="load()">Retry</button>
    }
    @if (loading()) {
      <p role="status">Loading system health…</p>
    }
    @if (report(); as data) {
      <div id="storageReport">
        <p>
          {{ data.storage.path }} ·
          {{ (data.storage.free / 1073741824).toFixed(1) }} GiB free of
          {{ (data.storage.total / 1073741824).toFixed(1) }} GiB
        </p>
        @for (camera of data.storage.cameras; track camera.id) {
          <p>
            {{ camera.name }} · {{ camera.days }} days retention · oldest
            segment {{ camera.oldestSegment || "none" }}
          </p>
        }
        @for (line of data.observations; track line) {
          <p>{{ line }}</p>
        }
      </div>
      <h2>Active and recent faults</h2>
      <div id="faultReport">
        @for (fault of data.faults; track fault.id) {
          <p>
            {{ fault.name || "Recorder" }} · {{ fault.kind }} ·
            {{ date(fault.started) }} ·
            {{ fault.ended ? "Recovered " + date(fault.ended) : "Active" }}
            @if (fault.ack) {
              · Acknowledged by {{ fault.ack }}
            } @else {
              <button
                [disabled]="pending().has(fault.id)"
                (click)="acknowledge(fault.id)"
              >
                Acknowledge
              </button>
            }
          </p>
        } @empty {
          No faults observed.
        }
      </div>
      <h2>Audit history</h2>
      <div id="auditReport">
        @for (entry of data.audit; track $index) {
          <p>
            {{ date(entry.stamp) }} · {{ entry.actor }} · {{ entry.action }} ·
            {{ entry.target
            }}{{
              entry.start
                ? " · " +
                  entry.start +
                  " – " +
                  entry.end +
                  " · " +
                  entry.cameras
                : ""
            }}
          </p>
        }
      </div>
    }
  `,
})
export class SystemHealth {
  private readonly api = inject(RecorderApi);
  private request = 0;
  readonly loading = signal(false);
  readonly error = signal("");
  readonly pending = signal(new Set<string>());
  readonly report = signal<{
    storage: StorageReport & { total: number };
    observations: string[];
    audit: Audit[];
    faults: Fault[];
  } | null>(null);
  date(seconds: number) {
    return new Date(seconds * 1000).toLocaleString();
  }
  async load() {
    const request = ++this.request;
    this.loading.set(true);
    this.error.set("");
    try {
      const [storage, audit, faults] = await Promise.all([
        this.api.request<StorageReport & { total: number }>("storage"),
        this.api.request<Audit[]>("audit"),
        this.api.request<Fault[]>("faults"),
      ]);
      if (request !== this.request) return;
      const observations = Object.entries(storage.observations ?? {}).map(
        ([key, value]) => {
          const [id, component] = key.split("/");
          return (
            (storage.cameras.find((c) => c.id === id)?.name || "Recorder") +
            " · " +
            component +
            " · " +
            value.State +
            " · observed " +
            this.date(value.Seen) +
            (value.LastGood ? " · last good " + this.date(value.LastGood) : "")
          );
        },
      );
      this.report.set({ storage, audit, faults, observations });
    } catch (error) {
      if (request === this.request) this.error.set((error as Error).message);
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }
  async acknowledge(id: string) {
    if (this.pending().has(id)) return;
    this.pending.update((set) => new Set(set).add(id));
    try {
      await this.api.request("faults", { id });
      await this.load();
    } catch (error) {
      this.error.set((error as Error).message);
    } finally {
      this.pending.update((set) => {
        const remaining = new Set(set);
        remaining.delete(id);
        return remaining;
      });
    }
  }
}
