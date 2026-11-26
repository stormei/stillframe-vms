import {
  ViewEncapsulation,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  signal,
} from "@angular/core";
import { Colors, Mode, palettes, Theme, validColors } from "./theme";

@Component({
  styleUrl: "./appearance.css",
  encapsulation: ViewEncapsulation.None,
  selector: "dialog[txAppearance]",
  templateUrl: "./appearance.html",
  host: { class: "appearanceDialog", "aria-labelledby": "appearanceTitle" },
})
export class Appearance {
  readonly product = input.required<string>();
  readonly theme = inject(Theme);
  private readonly dialog =
    inject<ElementRef<HTMLDialogElement>>(ElementRef).nativeElement;
  readonly presets = palettes.map(([name, ...colors]) => ({ name, colors }));
  readonly modes = ["light", "dark"] as const;
  readonly fields = ["Accent", "Buttons", "Header"];
  readonly draft = signal(this.theme.begin());
  readonly valid = computed(() => validColors(this.draft()));
  readonly error = signal("");
  preview(colors: Colors) {
    this.draft.set(colors);
    this.error.set(
      this.valid()
        ? ""
        : "Button and header colors must provide readable contrast with white text.",
    );
    if (this.valid()) this.theme.paint(colors);
  }
  custom(index: number, value: string) {
    const colors: [string, string, string] = [...this.draft()];
    colors[index] = value;
    this.preview(colors);
  }
  selected(colors: Colors) {
    return colors.every((c, i) => c === this.draft()[i]);
  }
  setMode(mode: Mode) {
    try {
      this.theme.setMode(mode);
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }
  save() {
    try {
      this.theme.save(this.draft());
      this.close();
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }
  close() {
    this.dialog.close();
  }
}
