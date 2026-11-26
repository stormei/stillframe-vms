import {
  Component,
  ChangeDetectorRef,
  ElementRef,
  inject,
  signal,
  viewChildren,
} from "@angular/core";
import { RecorderApi } from "../recorder/api";
import { MapLookback, type MapLayout } from "./camera-map";
import { WallHistory } from "./wall-history";
import { Source, Widget, styleOf } from "./layout";
interface WallView {
  columns: number;
  widths: number[];
  cameras: string[];
  widgets?: Widget[];
}
@Component({
  selector: "div[wallGrid]",
  templateUrl: "./wall-grid.html",
  host: {
    "[class.maximized]": "maximized",
    "[class.dashboardWall]": "dashboard",
    "[style.--columns]": "maximized?1:columns",
  },
})
export class WallGrid {
  readonly history = inject(WallHistory);
  private api = inject(RecorderApi);
  readonly lookback = inject(MapLookback);
  readonly map = signal<MapLayout | null>(null);
  readonly mapStatus = signal("");
  cameraName = (_id: string) => "Camera";
  openMap = (_id?: string) => {};
  async refreshMap(version: number, current: () => number) {
    try {
      const map = await this.api.request<MapLayout>("map");
      if (current() !== version) return;
      this.map.set(map);
      this.mapStatus.set(map.revision ? "" : "No camera map available.");
    } catch {
      if (current() !== version) return;
      this.map.set(null);
      this.mapStatus.set("Map unavailable.");
    }
  }
  private cd = inject(ChangeDetectorRef);
  private tiles = viewChildren<ElementRef<HTMLElement>>("tile");
  models: { title: string; widget?: Widget; camera?: Source; width: number }[] =
    [];
  columns = 1;
  focused = 0;
  maximized = false;
  dashboard = false;
  select = (_i: number) => {};
  maximize = () => {};
  show(
    view: WallView,
    cameras: Source[],
    select: (i: number) => void,
    maximize: () => void,
  ) {
    this.cameraName = (id) =>
      cameras.find((c) => c.id === id)?.name || "Camera";
    this.select = select;
    this.maximize = maximize;
    this.dashboard = !!view.widgets;
    this.columns = view.columns;
    this.models = view.cameras.map((id, i) => {
      const camera = cameras.find((c) => c.id === id),
        widget = view.widgets?.[i];
      const title =
        camera?.name ||
        (widget
          ? {
              map: "Map",
              activity: "Activity",
              clock: "Local time",
              note: "Note",
              camera: "Camera unavailable",
            }[widget.type]
          : "Unassigned");
      return { camera, widget, title, width: view.widths[i] };
    });
    this.cd.detectChanges();
    return this.tiles().map(({ nativeElement: tile }, i) => {
      const { camera: c, title, widget } = this.models[i],
        body = tile.querySelector<HTMLElement>(".tileBody")!;
      if (widget && widget.type !== "camera") {
        const s = styleOf(widget);
        Object.assign(body.style, {
          fontSize:
            s.size === "small"
              ? "0.875rem"
              : s.size === "large"
                ? "1.5rem"
                : "1rem",
          color: s.ink,
          backgroundColor: s.paper,
          textAlign: s.align,
          justifyItems:
            s.align === "left"
              ? "start"
              : s.align === "right"
                ? "end"
                : "center",
        });
      }
      if (!c)
        body.textContent = widget?.type === "note" ? widget.text || "" : title;
      return {
        tile,
        title,
        widget,
        body,
        mode: tile.querySelector("small")!,
        activity: tile.querySelector<HTMLElement>(".tileActivity")!,
        c,
        i,
      };
    });
  }
  toggleTile(i: number) {
    this.select(i);
    this.maximize();
  }
  update(focused: number, maximized: boolean) {
    this.focused = focused;
    this.maximized = maximized;
    this.cd.detectChanges();
  }
  clear() {
    this.map.set(null);
    this.mapStatus.set("");
    this.models = [];
    this.dashboard = false;
    this.cd.detectChanges();
  }
}
