import { RecorderApi, RecorderError } from "../recorder/api";
import {
  Component,
  ElementRef,
  Injectable,
  afterNextRender,
  inject,
  signal,
} from "@angular/core";

@Injectable({ providedIn: "root" })
export class LoginState {
  readonly mode = signal<"setup" | "login" | null>(null);
}

// Only the recorder validates credentials and issues the session cookie.
@Component({
  selector: "sf-login",
  templateUrl: "./login.html",
  styleUrl: "./login.css",
})
export class LoginPage {
  readonly state = inject(LoginState);
  readonly busy = signal(false);
  readonly error = signal("");
  private readonly api = inject(RecorderApi);
  readonly usernameMissing = signal(false);
  readonly passwordInvalid = signal(false);
  private readonly host = inject(ElementRef<HTMLElement>);
  constructor() {
    afterNextRender(() =>
      this.host.nativeElement.querySelector("input")?.focus(),
    );
  }
  async submit(event: SubmitEvent, form: HTMLFormElement) {
    event.preventDefault();
    if (this.busy()) return;
    const fields = new FormData(form);
    const name = String(fields.get("name") ?? "").trim();
    const password = String(fields.get("password") ?? "");
    const mode = this.state.mode();
    if (!mode) return;
    this.usernameMissing.set(!name);
    this.passwordInvalid.set(
      !password || (mode === "setup" && password.length < 10),
    );
    if (this.usernameMissing() || this.passwordInvalid()) {
      form
        .querySelector<HTMLInputElement>(
          this.usernameMissing() ? "[name=name]" : "[name=password]",
        )
        ?.focus();
      return;
    }
    this.busy.set(true);
    this.error.set("");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      await this.api.request(mode, { name, password }, controller.signal);
      form.reset();
      location.reload();
    } catch (error) {
      this.error.set(
        controller.signal.aborted
          ? "Sign in timed out. Check the recorder connection and try again."
          : error instanceof RecorderError
            ? error.status === 401
              ? "The username or password was not accepted."
              : error.message
            : "Could not reach the recorder. Check the connection and try again.",
      );
    } finally {
      clearTimeout(timeout);
      this.busy.set(false);
    }
  }
}
