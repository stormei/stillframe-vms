import { Component, Injectable, inject, input, signal } from "@angular/core";

export interface CameraSummary {
  id: string;
  name: string;
  permissions: string[];
  policy: string;
  host?: string;
  port?: number;
  channel?: string;
}
interface HealthLine {
  text: string;
  fault: boolean;
}

@Injectable({ providedIn: "root" })
export class CameraDirectory {
  readonly cameras = signal<CameraSummary[]>([]);
  readonly health = signal<Record<string, HealthLine>>({});
  readonly selected = signal("");
  readonly editing = signal("");
  readonly dirty = signal(false);
  choose: (id: string, administration: boolean) => void = () => {};
  updateHealth(id: string, line: HealthLine) {
    this.health.update((current) => ({ ...current, [id]: line }));
  }
}

@Component({
  selector: "div[sfDirectory]",
  template: `
    @for (camera of directory.cameras(); track camera.id) {
      <button
        type="button"
        [attr.data-camera]="camera.id"
        [draggable]="
          !administration() &&
          (camera.permissions.includes('live') ||
            camera.permissions.includes('playback'))
        "
        [attr.aria-pressed]="
          camera.id ===
          (administration() ? directory.editing() : directory.selected())
        "
        (click)="directory.choose(camera.id, administration())"
      >
        {{ camera.name }}
        <small
          [attr.data-fault]="directory.health()[camera.id]?.fault || null"
          >{{
            directory.health()[camera.id]?.text || "Mode: " + camera.policy
          }}</small
        >
        @if (
          administration() &&
          directory.dirty() &&
          camera.id === directory.editing()
        ) {
          <span class="draftBadge">Unsaved</span>
        }
      </button>
    } @empty {
      @if (administration()) {
        <p>No cameras configured.</p>
      }
    }
  `,
})
export class DirectoryList {
  readonly directory = inject(CameraDirectory);
  readonly administration = input(false);
}
