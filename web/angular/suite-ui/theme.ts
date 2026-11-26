import { signal } from "@angular/core";

export type Mode = "light" | "dark";
export type Colors = readonly [accent: string, buttons: string, header: string];

export const palettes = [
  ["Brunvoll", "#00859b", "#005587", "#005587"],
  ["TwynIX Studio", "#007cbb", "#0f4c81", "#072746"],
  ["Ocean", "#138a90", "#116c73", "#0b2942"],
  ["Blue", "#4c91d6", "#205e9a", "#142d4a"],
  ["Slate", "#93a5b5", "#475569", "#1e293b"],
  ["Emerald", "#269b79", "#12634e", "#102d28"],
  ["Indigo", "#7884df", "#424fa3", "#212447"],
  ["Violet", "#a181d5", "#70449d", "#30223f"],
  ["Copper", "#cf9064", "#995324", "#33251e"],
  ["Rose", "#ce8199", "#99405f", "#38232c"],
] as const;

function readable(hex: string): boolean {
  const channels = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return (
    1.05 /
      (0.05 +
        channels[0] * 0.2126 +
        channels[1] * 0.7152 +
        channels[2] * 0.0722) >=
    4.5
  );
}

export function validColors(value: unknown): value is Colors {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((c) => typeof c === "string" && /^#[a-f\d]{6}$/i.test(c)) &&
    readable(value[1]) &&
    readable(value[2])
  );
}

export class Theme {
  readonly mode = signal<Mode>("light");
  private baseline: string | null = null;
  private editing = false;
  constructor(
    private readonly page: Window,
    private readonly modeKey: string,
    private readonly paletteKey: string,
  ) {
    this.refreshMode();
    this.paint(this.saved());
    page.addEventListener("storage", (event) => {
      if (!event.key || event.key === this.modeKey) this.refreshMode();
      if ((!event.key || event.key === this.paletteKey) && !this.editing)
        this.paint(this.saved());
    });
  }
  private read(key: string) {
    try {
      return this.page.localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  private write(key: string, value: string) {
    try {
      this.page.localStorage.setItem(key, value);
    } catch {
      throw Error("Theme could not be saved in this browser.");
    }
  }
  private saved(): Colors {
    try {
      const value: unknown = JSON.parse(this.read(this.paletteKey) ?? "null");
      if (validColors(value)) return value;
    } catch {
      /* Use suite defaults for unreadable preferences. */
    }
    const [, ...colors] = palettes[1];
    return colors;
  }
  refreshMode() {
    this.mode.set(this.read(this.modeKey) === "dark" ? "dark" : "light");
    this.page.document.documentElement.dataset["theme"] = this.mode();
  }
  setMode(mode: Mode) {
    this.write(this.modeKey, mode);
    this.refreshMode();
  }
  paint(colors: Colors) {
    const style = this.page.document.documentElement.style;
    style.setProperty("--tx-color-primary", colors[0]);
    style.setProperty("--tx-color-primary-strong", colors[1]);
    style.setProperty("--tx-surface-header", colors[2]);
  }
  begin() {
    this.editing = true;
    this.baseline = this.read(this.paletteKey);
    return this.saved();
  }
  save(colors: Colors) {
    if (!validColors(colors))
      throw Error(
        "Button and header colors must provide readable contrast with white text.",
      );
    if (this.read(this.paletteKey) !== this.baseline)
      throw Error(
        "Theme changed in another tab. Close and reopen Appearance before saving.",
      );
    this.write(this.paletteKey, JSON.stringify(colors));
  }
  finish() {
    this.editing = false;
    this.paint(this.saved());
  }
}
