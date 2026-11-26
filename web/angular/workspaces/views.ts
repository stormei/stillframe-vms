import { SingleHistory } from "./single-history";
import { RecorderControls } from "../recorder/controls";
import { WallHistory } from "./wall-history";
import { createCameraWall } from "../recorder/board";
import { Archive } from "./archive";
import { CameraEditor } from "./camera-editor";
import { CameraDiscovery } from "./discovery";
import { WallGrid } from "./wall-grid";
import { AccountsEditor } from "./accounts";
import { DashboardEditor } from "./dashboard";
import { CameraMap } from "./camera-map";
import { CameraDirectory, DirectoryList } from "./directory";
import { SystemHealth } from "./system-health";
import { LoginPage, LoginState } from "../auth/login";
import {
  Component,
  viewChild,
  Injectable,
  inject,
  signal,
} from "@angular/core";

export type Workspace = "viewer" | "administration";
export type AdminSection = "cameras" | "dashboards" | "users" | "system";

@Injectable({ providedIn: "root" })
export class Navigation {
  readonly page = signal<Workspace | null>(null);
  readonly section = signal<AdminSection>("cameras");
}

// Keep workspace hosts mounted across tab and theme changes. GridStack and the
// media controllers attach to stable elements and release their own resources.

@Component({
  selector: "section[administration]",
  imports: [
    CameraEditor,
    CameraDiscovery,
    AccountsEditor,
    DashboardEditor,
    DirectoryList,
    SystemHealth,
  ],
  templateUrl: "./administration.html",
})
export class Administration {
  readonly controls = inject(RecorderControls);
  readonly cameraEditor = viewChild.required(CameraEditor);
  readonly discovery = viewChild.required(CameraDiscovery);
  readonly accounts = viewChild.required(AccountsEditor);
  readonly dashboard = viewChild.required(DashboardEditor);
  readonly health = viewChild.required(SystemHealth);
  readonly navigation = inject(Navigation);
}

@Component({
  selector: "section[viewer]",
  imports: [WallGrid, DirectoryList, CameraMap],
  templateUrl: "./viewer.html",
})
export class Viewer {
  readonly singleHistory = inject(SingleHistory);
  readonly controls = inject(RecorderControls);
  readonly history = inject(WallHistory);
  wall?: ReturnType<typeof createCameraWall>;
  connect(options: Parameters<typeof createCameraWall>[3]) {
    return (this.wall = createCameraWall(
      this.grid(),
      this.archive,
      this.history,
      options,
    ));
  }
  readonly archive = inject(Archive);
  readonly map = viewChild(CameraMap);
  canShowActivity() {
    return this.wall?.active()
      ? this.history.filters().length > 0
      : this.controls.session()?.motionRecording &&
          this.directory
            .cameras()
            .some(
              (c) =>
                c.id === this.directory.selected() &&
                c.permissions.includes("playback"),
            );
  }
  readonly grid = viewChild.required(WallGrid);
  readonly directory = inject(CameraDirectory);
}

@Component({
  selector: "main#mainContent",
  imports: [Administration, Viewer, LoginPage],
  templateUrl: "./recorder.html",
})
export class RecorderWorkspace {
  readonly controls = inject(RecorderControls);
  readonly viewer = viewChild.required(Viewer);

  readonly administration = viewChild.required(Administration);
  readonly login = inject(LoginState);
  readonly navigation = inject(Navigation);
}

export { RecordingReview } from "./recording-review";
