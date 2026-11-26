import { Theme } from "./theme";
import {
  ViewEncapsulation,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  Renderer2,
  signal,
  viewChild,
} from "@angular/core";

@Component({
  styleUrl: "./shell.css",
  encapsulation: ViewEncapsulation.None,
  selector: "header.suiteHeader",
  template: `
    <span class="brand"
      ><i aria-hidden="true"></i
      ><span class="brandCopy">
        <strong>{{ suite() }}</strong
        ><small>{{ product() }}</small>
      </span></span
    >
    <button
      #toggle
      type="button"
      class="navToggle"
      aria-label="Workspace navigation"
      aria-controls="workspaceNav"
      [attr.aria-expanded]="expanded()"
      (click)="toggleNavigation()"
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
        <path
          d="M3 6h18M3 12h18M3 18h18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        />
      </svg>
    </button>
    <ng-content />
  `,
  host: {
    "(keydown.escape)": "close(true)",
    "(document:focusin)": "outside($event)",
    "(document:pointerdown)": "outside($event)",
  },
})
export class SuiteShell {
  readonly suite = input.required<string>();
  readonly product = input.required<string>();
  readonly expanded = signal(false);
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly toggle =
    viewChild.required<ElementRef<HTMLButtonElement>>("toggle");
  private readonly narrow = matchMedia("(max-width: 800px)");
  private readonly changes = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  private readonly renderer = inject(Renderer2);
  private get nav() {
    return this.host.querySelector<HTMLElement>("#workspaceNav")!;
  }
  constructor() {
    const theme = inject(Theme);
    effect(() => {
      const text =
        theme.mode() === "dark"
          ? "Switch to light theme"
          : "Switch to dark theme";
      const shortcut = this.host.querySelector("#switchTheme");
      if (shortcut) shortcut.textContent = text;
    });
  }
  ngAfterViewInit() {
    this.destroy.onDestroy(
      this.renderer.listen(this.narrow, "change", () => this.close(false)),
    );
    this.destroy.onDestroy(
      this.renderer.listen(
        this.nav,
        "click",
        (e: Event) => {
          if ((e.target as Element).closest("button,a")) this.close(true);
        },
        { capture: true },
      ),
    );
  }
  toggleNavigation() {
    if (this.expanded()) {
      this.close(true);
      return;
    }
    const account = this.host.querySelector<HTMLDetailsElement>(".accountMenu");
    if (account) account.open = false;
    this.expanded.set(true);
    // Show the mobile nav before moving focus to its first available command.
    this.changes.detectChanges();
    this.nav.querySelector<HTMLElement>("button:not([hidden]), a")?.focus();
  }
  close(focus: boolean) {
    if (!this.expanded()) return;
    this.expanded.set(false);
    if (focus && this.narrow.matches) this.toggle().nativeElement.focus();
  }
  outside(event: Event) {
    const target = event.target as Node;
    if (
      this.expanded() &&
      !this.nav.contains(target) &&
      !this.toggle().nativeElement.contains(target)
    )
      this.close(false);
  }
}
