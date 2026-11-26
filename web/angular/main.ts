import { RecorderHeader } from "./workspaces/recorder-header";
import { RecorderControls } from "./recorder/controls";
import { CameraDirectory } from "./workspaces/directory";
import { RecorderApi } from "./recorder/api";
import { Session, connectRecorder } from "./recorder/recorder";
import { createCameraWall } from "./recorder/board";
import type { Recording } from "./workspaces/recording-review";
import { rankChanges } from "./recorder/rank-changes";
import {
  AdminSection,
  RecorderWorkspace,
  RecordingReview,
  Workspace,
} from "./workspaces/views";
import {
  ComponentRef,
  createComponent,
  provideZonelessChangeDetection,
} from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { Appearance, SuiteShell, Theme } from "./suite-ui/public-api";

const theme = new Theme(
  window,
  "stillframe.display-mode.v1",
  "stillframe.appearance.v1",
);
const application = createApplication({
  providers: [
    provideZonelessChangeDetection(),
    { provide: Theme, useValue: theme },
  ],
});
let opening = false;
async function openAppearance() {
  if (opening) return;
  opening = true;
  try {
    const app = await application;
    const host = document.createElement("dialog");
    const component = createComponent(Appearance, {
      hostElement: host,
      environmentInjector: app.injector,
    });
    component.setInput("product", "Stillframe");
    app.attachView(component.hostView);
    component.changeDetectorRef.detectChanges();
    const cleanup = () => {
      app.detachView(component.hostView);
      component.destroy();
      host.remove();
      theme.finish();
      opening = false;
    };
    host.addEventListener("close", cleanup, { once: true });
    document.body.append(host);
    try {
      host.showModal();
    } catch (error) {
      cleanup();
      throw error;
    }
  } catch (error) {
    opening = false;
    throw error;
  }
}

function mountShell() {
  const header = document.querySelector<HTMLElement>("sf-recorder-header");
  if (header) {
    let dispose = () => {};
    let cancelled = false;
    const ready = application.then((app) => {
      if (cancelled) return;
      const component = createComponent(RecorderHeader, {
        hostElement: header,
        environmentInjector: app.injector,
      });
      app.attachView(component.hostView);
      component.changeDetectorRef.detectChanges();
      dispose = () => {
        app.detachView(component.hostView);
        component.destroy();
      };
    });
    return Object.assign(
      () => {
        cancelled = true;
        dispose();
      },
      { ready },
    );
  }
  const host = document.querySelector<HTMLElement>(".suiteHeader")!;
  let cancelled = false;
  let dispose: (() => void) | undefined;
  const ready = application.then((app) => {
    if (cancelled) return;
    const slots = Array.from(host.children);
    const component = createComponent(SuiteShell, {
      hostElement: host,
      environmentInjector: app.injector,
      projectableNodes: [slots],
    });
    component.setInput("suite", "TwynIX");
    component.setInput("product", "Stillframe");
    app.attachView(component.hostView);
    component.changeDetectorRef.detectChanges();
    dispose = () => {
      app.detachView(component.hostView);
      component.destroy();
      host.replaceChildren(...slots);
    };
  });
  return Object.assign(
    () => {
      cancelled = true;
      dispose?.();
    },
    { ready },
  );
}

// Keep display preferences on the shared shell across recorder and review entry points.
const appearance = {
  open: openAppearance,
  toggle() {
    theme.setMode(theme.mode() === "dark" ? "light" : "dark");
  },
};
Object.assign(window, {
  mountStillframeShell: mountShell,
  stillframeAppearance: appearance,
});

let recorderView: ComponentRef<RecorderWorkspace>;
function renderDirectory() {
  recorderView.changeDetectorRef.detectChanges();
}
function showPage(page: Workspace) {
  if (page !== "administration")
    recorderView.instance.administration().dashboard().leave();
  recorderView.instance.navigation.page.set(page);
  recorderView.changeDetectorRef.detectChanges();
}
function showAdminSection(section: AdminSection) {
  if (section !== "dashboards")
    recorderView.instance.administration().dashboard().leave();
  recorderView.instance.navigation.section.set(section);
  recorderView.changeDetectorRef.detectChanges();
}
async function mountRecorder() {
  const app = await application;
  const host = document.querySelector<HTMLElement>("main#mainContent")!;
  const view = (recorderView = createComponent(RecorderWorkspace, {
    environmentInjector: app.injector,
    hostElement: host,
  }));
  app.attachView(view.hostView);
  view.changeDetectorRef.detectChanges();
  return {
    whenStable: () => app.whenStable(),
    createCameraWall: (options: Parameters<typeof createCameraWall>[3]) =>
      view.instance.viewer().connect(options),
  };
}

async function mountRecordingReview(host: HTMLElement) {
  const app = await application;
  const view = createComponent(RecordingReview, {
    environmentInjector: app.injector,
    hostElement: host,
  });
  app.attachView(view.hostView);
  view.changeDetectorRef.detectChanges();
  return {
    start(url: string | null, source?: Recording) {
      view.instance.start(url, source, openAppearance);
    },
    showSources(active: boolean) {
      view.instance.sources.set(active);
    },
    destroy() {
      app.detachView(view.hostView);
      view.destroy();
    },
  };
}
const views = {
  mapping(active: boolean) {
    recorderView.instance.controls.mapping.set(active);
    renderDirectory();
  },
  session(state: Session, embedded: boolean) {
    const controls = recorderView.instance.controls;
    controls.session.set(state);
    controls.embedded.set(embedded);
  },
  authentication(mode: "setup" | "login" | null) {
    recorderView.instance.login.mode.set(mode);
  },
  recorder: mountRecorder,
  review: mountRecordingReview,
  showPage,
  showAdminSection,
};
let startup: Promise<void> | undefined;
async function startRecorder() {
  const app = await application;
  const wall = await mountRecorder();
  await mountShell().ready;
  app.injector.get(RecorderControls).actions.set(
    connectRecorder({
      singleHistory: recorderView.instance.viewer().singleHistory,
      cameraEditor: recorderView.instance.administration().cameraEditor(),
      discovery: recorderView.instance.administration().discovery(),
      accountsEditor: recorderView.instance.administration().accounts(),
      directory: app.injector.get(CameraDirectory),
      renderDirectory,
      loadHealth: () => recorderView.instance.administration().health().load(),
      client: app.injector.get(RecorderApi),
      views,
      appearance,
      createCameraWall: wall.createCameraWall,
      designer: recorderView.instance.administration().dashboard(),
      siteMap: recorderView.instance.viewer().map()!,
    }),
  );
}
function startReview(
  demoURL: string | null,
  source?: { name: string; url: string; demo: boolean },
) {
  const host = document.querySelector<HTMLElement>("sf-recording-review")!;
  const shell = mountShell();
  let closed = false;
  let cleanup: (() => void) | undefined;
  mountRecordingReview(host)
    .then((view) => {
      if (closed) {
        view.destroy();
        return;
      }
      cleanup = view.destroy;
      view.start(demoURL, source);
    })
    .catch((error) => {
      if (closed) return;
      console.error(error);
      const message = document.createElement("p");
      message.setAttribute("role", "alert");
      message.textContent = "The recording workspace could not open.";
      const retry = document.createElement("button");
      retry.textContent = "Retry";
      retry.onclick = () => location.reload();
      host.replaceChildren(message, retry);
    });
  return () => {
    closed = true;
    cleanup?.();
    shell();
  };
}
Object.assign(window, {
  stillframeViews: {
    ...views,
    start: () => (startup ??= startRecorder()),
    startReview,
    rankChanges,
  },
});
