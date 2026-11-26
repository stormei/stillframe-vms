export interface Geometry {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface WidgetStyle {
  size: string;
  align: string;
  ink: string;
  paper: string;
}
export interface Widget extends Geometry {
  type: "camera" | "clock" | "note" | "map" | "activity";
  camera?: string;
  text?: string;
  appearance?: Partial<WidgetStyle>;
}
export interface Dashboard {
  id?: string;
  revision?: number;
  name: string;
  users: string[];
  widgets: Widget[];
}
export interface Source {
  id: string;
  name: string;
  permissions?: string[];
}
export const dimensions = ["x", "y", "w", "h"] as const;
export type Dimension = (typeof dimensions)[number];
export const fresh = (): Dashboard => ({
  name: "Untitled view",
  users: [],
  widgets: [],
});
export function fits(v: Geometry, others: Geometry[], ignore = -1) {
  return (
    dimensions.every((k) => Number.isInteger(v[k])) &&
    v.w > 0 &&
    v.h > 0 &&
    v.x >= 0 &&
    v.y >= 0 &&
    v.x + v.w <= 12 &&
    v.y + v.h <= 24 &&
    !others.some(
      (w, i) =>
        i !== ignore &&
        v.x < w.x + w.w &&
        v.x + v.w > w.x &&
        v.y < w.y + w.h &&
        v.y + v.h > w.y,
    )
  );
}
export function styleOf(
  widget: Pick<Widget, "type" | "appearance">,
): WidgetStyle {
  const a = widget.appearance ?? {};
  const clock = widget.type === "clock";
  const color = (c: string | undefined, fallback: string) =>
    c && /^#[a-f\d]{6}$/i.test(c) ? c : fallback;
  return {
    size:
      a.size && ["small", "medium", "large"].includes(a.size)
        ? a.size
        : clock
          ? "large"
          : "medium",
    align:
      a.align && ["left", "center", "right"].includes(a.align)
        ? a.align
        : clock
          ? "center"
          : "left",
    ink: color(a.ink, "#17243a"),
    paper: color(a.paper, "#ffffff"),
  };
}
export const oversizedNote = (value: string) => new Blob([value]).size > 1024;
export function importLayout(raw: string, cameras: Source[]) {
  const data = JSON.parse(raw);
  let widgets: unknown = data?.widgets;
  if (
    data?.format === "stillframe-view" &&
    data.version === 1 &&
    Array.isArray(data.cameras) &&
    data.cameras.length <= 9 &&
    Number.isInteger(data.columns) &&
    data.columns >= 1 &&
    data.columns <= 4
  ) {
    let x = 0,
      y = 0;
    widgets = data.cameras
      .map((camera: unknown, i: number) => {
        const w = (data.widths?.[i] || 1) * Math.floor(12 / data.columns);
        if (x + w > 12) {
          x = 0;
          y += 3;
        }
        const v = { type: "camera", camera, x, y, w, h: 3 };
        x += w;
        return v;
      })
      .filter((v: { camera: unknown }) => v.camera);
  } else if (data?.format !== "stillframe-dashboard" || data.version !== 1)
    throw Error("Invalid view file.");
  if (
    typeof data.name !== "string" ||
    !data.name.trim() ||
    data.name.length > 80 ||
    !Array.isArray(widgets) ||
    widgets.length > 32
  )
    throw Error("Invalid view file.");
  const accepted: Widget[] = [];
  for (const v of widgets) {
    if (
      !v ||
      !["camera", "clock", "note", "map", "activity"].includes(v.type) ||
      !fits(v, accepted) ||
      (v.type === "note" && typeof (v.text ?? "") !== "string")
    )
      throw Error("Invalid widget geometry or content.");
    if (v.type === "note" && oversizedNote(v.text || ""))
      throw Error("Notes may contain up to 1,024 UTF-8 bytes.");
    if (v.type === "camera" && !cameras.some((c) => c.id === v.camera))
      continue;
    const { x, y, w, h, type } = v;
    accepted.push({
      type,
      x,
      y,
      w,
      h,
      ...(type === "camera"
        ? { camera: v.camera }
        : type === "note"
          ? { text: v.text || "" }
          : {}),
      ...(type !== "camera" && v.appearance ? { appearance: styleOf(v) } : {}),
    });
  }
  return {
    draft: { name: data.name, users: [], widgets: accepted },
    skipped: widgets.length - accepted.length,
  };
}
