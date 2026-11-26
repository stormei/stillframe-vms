import { Injectable, computed, signal } from "@angular/core";
import type { Session, connectRecorder } from "./recorder";

type Actions = ReturnType<typeof connectRecorder>;
type TemplateActions = {
  [K in keyof Actions]: (event: Event) => ReturnType<Actions[K]>;
};
@Injectable({ providedIn: "root" })
export class RecorderControls {
  readonly session = signal<Session | null>(null);
  readonly mapping = signal(false);
  readonly embedded = signal(false);
  readonly user = computed(() => this.session()?.user);
  readonly admin = computed(() =>
    ["owner", "administrator"].includes(this.user()?.role || ""),
  );
  readonly roleName = computed(() => {
    const role = this.user()?.role || "";
    return role.charAt(0).toUpperCase() + role.slice(1);
  });
  readonly actions = signal<TemplateActions | null>(null);
}
