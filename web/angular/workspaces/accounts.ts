import {
  Component,
  ChangeDetectorRef,
  ElementRef,
  inject,
  viewChild,
} from "@angular/core";
import { RecorderApi } from "../recorder/api";

type Right = "live" | "playback" | "export";
type Grants = Record<string, Right[]>;
interface Principal {
  name: string;
  id?: string;
  role?: string;
  enabled: boolean;
  revision: number;
  permissions: Grants;
  groups?: string[];
}
@Component({
  selector: "section[accountsEditor]",
  templateUrl: "./accounts.html",
  host: { "[inert]": "busy" },
})
export class AccountsEditor {
  private api = inject(RecorderApi);
  private cd = inject(ChangeDetectorRef);
  private nameInput =
    viewChild.required<ElementRef<HTMLInputElement>>("principal");
  private saveButton =
    viewChild.required<ElementRef<HTMLButtonElement>>("saveButton");
  readonly rights: Right[] = ["live", "playback", "export"];
  readonly labels = {
    live: "Live view",
    playback: "Playback",
    export: "Export",
  };
  users: Principal[] = [];
  groups: Principal[] = [];
  cameras: { id: string; name: string }[] = [];
  selected?: Principal;
  group = false;
  busy = false;
  committing = false;
  opened = false;
  dirty = false;
  guard = (next: () => unknown): unknown => next();
  select(item: Principal, group = false) {
    if (this.selected === item && this.group === group) return;
    this.guard(() =>
      this.edit(
        group
          ? this.groups.find((g) => g.id === item.id)
          : this.users.find((u) => u.name === item.name),
        group,
      ),
    );
  }
  discard() {
    this.edit(this.selected, this.group);
  }

  status = "";
  retry = false;
  operator = "";
  name = "";
  role = "viewer";
  enabled = true;
  memberships: string[] = [];
  permissions: Grants = {};
  get protected() {
    return (
      !this.group &&
      !!this.selected &&
      (this.selected.role === "owner" || this.selected.name === this.operator)
    );
  }
  get admin() {
    return !this.group && this.role === "administrator";
  }
  get members() {
    return this.users
      .filter(
        (user) => this.selected?.id && user.groups?.includes(this.selected.id),
      )
      .map((user) => user.name)
      .join(", ");
  }
  edit(item?: Principal, group = false) {
    this.dirty = false;
    this.selected = item;
    this.group = group;
    this.opened = true;
    this.name = item?.name || "";
    this.role =
      item?.role === "owner" ? "administrator" : item?.role || "viewer";
    this.enabled = item?.enabled ?? true;
    this.memberships = [...(item?.groups || [])];
    this.permissions = Object.fromEntries(
      Object.entries(item?.permissions || {}).map(([camera, rights]) => [
        camera,
        [...rights],
      ]),
    );
    this.status = "";
    this.retry = false;
    this.cd.detectChanges();
    this.nameInput().nativeElement.value = this.name;
    this.password().nativeElement.value = "";
  }
  private password =
    viewChild.required<ElementRef<HTMLInputElement>>("password");
  add(group: boolean) {
    this.guard(() => {
      this.edit(undefined, group);
      this.nameInput().nativeElement.focus();
    });
  }
  membership(id: string, on: boolean) {
    this.memberships = on
      ? [...this.memberships, id]
      : this.memberships.filter((g) => g !== id);
  }
  grant(camera: string, right: Right, on: boolean) {
    const set = new Set(this.permissions[camera]);
    on ? set.add(right) : set.delete(right);
    if (right === "export" && on) set.add("playback");
    if (right === "playback" && !on) set.delete("export");
    if (set.size)
      this.permissions[camera] = this.rights.filter((r) => set.has(r));
    else delete this.permissions[camera];
  }
  effective(camera: string) {
    if (!this.enabled) return "None";
    const rights = this.rights.filter(
      (r) =>
        this.permissions[camera]?.includes(r) ||
        (!this.group &&
          this.groups.some(
            (g) =>
              g.id &&
              g.enabled &&
              this.memberships.includes(g.id) &&
              g.permissions?.[camera]?.includes(r),
          )),
    );
    return rights.map((r) => this.labels[r]).join(", ") || "None";
  }
  async open(operator: string) {
    this.operator = operator;
    await this.reload();
  }
  requestReload() {
    this.guard(() => this.reload());
  }
  async reload(key = this.group ? this.selected?.id : this.selected?.name) {
    if (this.busy) return;
    this.busy = true;
    try {
      [this.users, this.groups, this.cameras] = await Promise.all([
        this.api.request<Principal[]>("users"),
        this.api.request<Principal[]>("groups"),
        this.api.request<{ id: string; name: string }[]>("cameras"),
      ]);
      this.edit(
        this.group
          ? this.groups.find((g) => g.id === key)
          : (this.users.find((u) => u.name === key) ?? this.users[0]),
        this.group,
      );
      return true;
    } catch (error) {
      this.status = (error as Error).message;
      this.retry = true;
      return false;
    } finally {
      this.busy = false;
      this.cd.markForCheck();
    }
  }
  async save(event?: Event) {
    event?.preventDefault();
    if (!this.nameInput().nativeElement.form?.reportValidity()) return false;
    if (this.busy || this.protected) return;
    this.busy = true;
    this.committing = true;
    const name = this.name.trim(),
      password = this.password().nativeElement;
    try {
      const data = {
        name,
        enabled: this.enabled,
        permissions: this.admin ? {} : this.permissions,
        revision: this.selected?.revision,
        ...(this.group
          ? { id: this.selected?.id }
          : {
              role: this.role,
              groups: this.admin ? [] : this.memberships,
              password: password.value || undefined,
            }),
      };
      const result = await this.api.request<{ id?: string }>(
        this.group ? "groups" : this.selected ? "users/update" : "users",
        data,
      );
      password.value = "";
      this.dirty = false;
      this.busy = false;
      if (await this.reload(this.group ? result.id : name))
        this.status = this.group ? "Group saved." : "User saved.";
      return true;
    } catch (error) {
      this.status = (error as Error).message;
      this.retry = true;
      return false;
    } finally {
      this.busy = false;
      this.cd.detectChanges();
      this.committing = false;
      this.saveButton().nativeElement.focus();
    }
  }
}
