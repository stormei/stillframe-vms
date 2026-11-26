import {
  Component,
  ElementRef,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { RecorderApi } from "../recorder/api";
import { CameraDirectory } from "./directory";
interface Device {
  name: string;
  host: string;
  model?: string;
  status?: string;
}
interface Candidate extends Device {
  known: boolean;
  added: boolean;
  selected: boolean;
}
@Component({
  selector: "details[cameraDiscovery]",
  templateUrl: "./discovery.html",
})
export class CameraDiscovery {
  private api = inject(RecorderApi);
  private directory = inject(CameraDirectory);
  private form = viewChild.required<ElementRef<HTMLFormElement>>("form");
  readonly busy = signal(false);
  readonly status = signal("");
  readonly candidates = signal<Candidate[]>([]);
  configure: (device: Device, username: string, password: string) => void =
    () => {};
  imported: (count: number) => Promise<void> = async () => {};
  clear() {
    this.candidates.set([]);
    this.status.set("");
  }
  eligible(c: Candidate) {
    return (
      !c.known &&
      !c.added &&
      c.status !== "wrong_credentials" &&
      c.status !== "stream_path_required"
    );
  }
  get available() {
    return this.candidates().some((c) => this.eligible(c));
  }
  fields() {
    return Object.fromEntries(
      new FormData(this.form().nativeElement),
    ) as Record<string, string>;
  }
  async search(event: Event) {
    event.preventDefault();
    if (this.busy()) return;
    const query = this.fields();
    this.clear();
    this.busy.set(true);
    this.status.set("Searching the selected addresses…");
    try {
      const found = await this.api.request<Device[]>("discover", query);
      this.candidates.set(
        found.map((c) => ({
          ...c,
          added: false,
          selected: false,
          known: this.directory
            .cameras()
            .some(
              (camera) =>
                camera.host === c.host &&
                camera.port === 554 &&
                camera.channel === "101",
            ),
        })),
      );
      this.status.set(
        found.length
          ? found.length +
              " found." +
              (found.some((c) => c.status === "wrong_credentials")
                ? " Update the login and search again for flagged addresses."
                : "")
          : "No cameras responded. Check the IP range, ONVIF discovery setting and network interface.",
      );
    } catch (e) {
      this.status.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
  edit(c: Candidate) {
    const f = this.fields();
    this.configure(c, f["username"], f["password"]);
  }
  async save() {
    if (this.busy()) return;
    const selected = this.candidates().filter(
      (c) => this.eligible(c) && c.selected,
    );
    if (!selected.length) {
      this.status.set("Select at least one camera.");
      return;
    }
    const { username, password } = this.fields();
    this.busy.set(true);
    const failures: string[] = [];
    let count = 0;
    try {
      for (const c of selected) {
        try {
          await this.api.request("cameras", {
            name: c.name,
            host: c.host,
            username,
            password,
            port: 554,
            channel: "101",
            days: 1,
            record: false,
          });
          c.added = true;
          c.selected = false;
          count++;
        } catch (e) {
          failures.push(c.host + " — " + (e as Error).message);
        }
      }
      this.candidates.update((rows) => [...rows]);
      if (!this.available)
        (
          this.form().nativeElement.elements.namedItem(
            "password",
          ) as HTMLInputElement
        ).value = "";
      this.status.set(count + " imported. " + failures.join(" "));
      await this.imported(count);
    } catch (e) {
      this.status.update((message) => message + " " + (e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
