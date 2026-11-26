import { Navigation } from "./views";
import { Component, inject } from "@angular/core";
import { SuiteShell } from "../suite-ui/public-api";
import { RecorderControls } from "../recorder/controls";
@Component({
  selector: "sf-recorder-header",
  imports: [SuiteShell],
  templateUrl: "./recorder-header.html",
  styles: [":host {display:contents}"],
})
export class RecorderHeader {
  readonly navigation = inject(Navigation);
  readonly controls = inject(RecorderControls);
}
