import type { Viewer, Workspace, AdminSection } from "../workspaces/views";
import type { CameraEditor } from "../workspaces/camera-editor";
import type { CameraMap } from "../workspaces/camera-map";
import type { CameraDiscovery } from "../workspaces/discovery";
import type { DashboardEditor } from "../workspaces/dashboard";
import type { AccountsEditor } from "../workspaces/accounts";
import type { SingleHistory } from "../workspaces/single-history";
import type { CameraDirectory } from "../workspaces/directory";
import type { Source } from "../workspaces/layout";
import type { RecorderApi } from "./api";
type Camera = Source &
  Partial<NonNullable<Parameters<CameraEditor["open"]>[0]>>;
interface Span {
  start: number;
  end: number;
}
interface Motion extends Span {
  kind: string;
}
interface User {
  name: string;
  role: string;
}
export interface Session {
  setup: boolean;
  user: User | null;
  motionRecording?: boolean;
  systemHealth?: boolean;
  dashboardDesigner?: boolean;
  cameraMap?: boolean;
}
interface RecorderContext {
  singleHistory: SingleHistory;
  cameraEditor: CameraEditor;
  discovery: CameraDiscovery;
  accountsEditor: AccountsEditor;
  directory: CameraDirectory;
  renderDirectory: () => void;
  loadHealth: () => Promise<unknown>;
  client: RecorderApi;
  views: {
    mapping: (active: boolean) => void;
    session: (state: Session, embedded: boolean) => void;
    authentication: (mode: "login" | "setup" | null) => void;
    showPage: (page: Workspace) => void;
    showAdminSection: (section: AdminSection) => void;
  };
  appearance: { open: () => Promise<void>; toggle: () => void };
  createCameraWall: Viewer["connect"];
  designer: DashboardEditor;
  siteMap: CameraMap;
}
import { CameraState, statusText } from "../workspaces/camera-status";
export function connectRecorder({
  singleHistory,
  cameraEditor,
  discovery,
  accountsEditor,
  directory,
  renderDirectory,
  loadHealth,
  client,
  views,
  appearance,
  createCameraWall,
  designer,
  siteMap,
}: RecorderContext) {
  const $ = (id: string) => document.getElementById(id)!;
  const field = (id: string) => $(id) as HTMLInputElement | HTMLSelectElement;
  const button = (id: string) => $(id) as HTMLButtonElement;
  const dialog = (id: string) => $(id) as HTMLDialogElement;
  const form = (id: string) => $(id) as HTMLFormElement;

  const embeddedCamera =
    window.parent !== window
      ? new URLSearchParams(location.search).get("mapCamera")
      : null;
  if (embeddedCamera) {
    document.body.classList.add("mapCameraView");
    document.addEventListener("keydown", (event) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector("dialog[open]") &&
        !document.fullscreenElement
      ) {
        parent.postMessage("stillframe-close-map-camera", location.origin);
      }
    });
  }

  let user: User | null = null,
    setup = false,
    cameras: Camera[] = [],
    selected = "",
    editing = "",
    generation = 0,
    imageURL: string | null = null;
  async function api<T>(path: string, data?: unknown): Promise<T> {
    const health = path.match(/^cameras\/([^/]+)\/status$/);
    try {
      const body = await client.request<T>(path, data);
      if (health) directoryHealth(health[1], body as CameraState);
      return body;
    } catch (error) {
      if (health) directoryHealth(health[1], null);
      throw error;
    }
  }
  function notice(message: string) {
    $("message").hidden = !message;
    $("message").textContent = message;
  }
  function run(action: () => unknown) {
    return async (e?: Event) => {
      e?.preventDefault();
      try {
        await action();
      } catch (error) {
        notice((error as Error).message);
      }
    };
  }
  function node(tag: string, text = "") {
    const n = document.createElement(tag);
    n.textContent = text;
    return n;
  }
  async function session() {
    const state = await api<Session>("session");
    cameraEditor.supportsMotion.set(state.motionRecording === true);
    user = state.user;
    client.authenticated = !!user;
    setup = state.setup;
    views.session(state, !!embeddedCamera);
    views.authentication(user ? null : setup ? "setup" : "login");
    if (user) {
      await loadCameras();
      if (!$("siteMap").hidden) return;
      if (embeddedCamera) {
        if (!cameras.some((c) => c.id === embeddedCamera)) {
          notice("Camera unavailable.");
          return;
        }
        selected = embeddedCamera;
        showEvents = false;
      }
      await workspace(false);
      if (wall && !embeddedCamera) {
        await wall.refreshViews().catch(() => {});
        if (cameras.length > 1 && !$("watch").hidden) wall.openAll();
      }
    }
  }
  async function loadCameras() {
    applyCameraList(await api("cameras"));
  }
  function applyCameraList(list: Camera[]) {
    cameras = list;
    if (!cameras.some((c) => c.id === selected))
      selected = cameras[0]?.id || "";
    directory.cameras.set(
      cameras.map((camera) => ({
        ...camera,
        permissions: camera.permissions ?? [],
        policy: policyText(camera),
      })),
    );
    directory.selected.set(selected);
    renderDirectory();
    $("cameraPane").classList.toggle("singleCamera", cameras.length === 1);
  }
  directory.choose = (id, admin) => {
    const camera = cameras.find((c) => c.id === id);
    if (!camera) return;
    if (admin)
      requestCameraChange(() => {
        selected = id;
        edit(camera);
      }, id);
    else {
      openCamera(id, viewerInstant()).catch((error) =>
        notice((error as Error).message),
      );
    }
  };

  const lastDirectoryCheck = new Map<string, number>();
  function directoryHealth(id: string, state: CameraState | null) {
    lastDirectoryCheck.set(id, Date.now());
    const camera = cameras.find((c) => c.id === id);
    if (!camera) return;
    const checked = new Date().toLocaleTimeString();
    directory.updateHealth(id, {
      fault: [
        "Recording stopped",
        "Recording buffer or storage unavailable",
      ].includes(state?.activity || ""),
      text: [
        state?.source === "Receiving" ? "Live" : state?.source,
        state?.activity || "Status unavailable",
        "checked " + checked,
      ]
        .filter(Boolean)
        .join(" · "),
    });
    renderDirectory();
  }
  async function refreshDirectory(skip: string | null) {
    const queue = cameras.filter(
      (c) =>
        c.id !== skip &&
        c.permissions?.includes("live") &&
        Date.now() - (lastDirectoryCheck.get(c.id) || 0) > 15000,
    );
    async function read() {
      while (queue.length) {
        const cam = queue.shift()!;
        try {
          await api("cameras/" + cam.id + "/status");
        } catch {
          directoryHealth(cam.id, null);
        }
      }
    }
    await Promise.all([read(), read()]);
  }
  function modeOf(camera?: Camera) {
    return camera?.mode || (camera?.record ? "continuous" : "off");
  }
  function policyText(camera?: Camera) {
    const policies: Record<string, string> = {
      motion: "Motion recording",
      continuous: "Continuous recording",
      off: "Recording off",
    };
    return policies[modeOf(camera)] || policies.off;
  }
  function setMedia(child: Node) {
    if (imageURL) {
      URL.revokeObjectURL(imageURL);
      imageURL = null;
    }
    $("video").replaceChildren(child);
  }
  const desktopEvents = matchMedia("(min-width: 1200px)");
  const sheetEvents = matchMedia("(max-width: 850px)");
  let showEvents = desktopEvents.matches;
  function layoutEvents(focusClose = false) {
    const panel = $("eventsPanel"),
      sheet = dialog("eventsSheet"),
      toggle = $("eventsToggle");
    const open = showEvents && !toggle.hidden && !$("watch").hidden;
    const modal = open && sheetEvents.matches;
    const hadFocus = panel.contains(document.activeElement);
    if (sheet.open && !modal) sheet.close();
    const parent = modal ? sheet : $("eventsDock");
    if (panel.parentElement !== parent) parent.append(panel);
    panel.hidden = !open;
    $("eventsDock").hidden = !open || modal;
    toggle.setAttribute("aria-expanded", String(open));
    $("wallPanel").setAttribute("aria-expanded", String(open));
    $("mapActivity")?.setAttribute("aria-expanded", String(open));
    if (modal && !sheet.open) sheet.showModal();
    if (open && (focusClose || hadFocus)) $("eventsClose").focus();
    if (!open && hadFocus && !toggle.hidden) toggle.focus();
  }
  function closeEvents() {
    showEvents = false;
    layoutEvents();
    (
      $("mapActivity") || (wall?.active() ? $("wallPanel") : $("eventsToggle"))
    ).focus();
  }
  const handleEventsToggle = () => {
    if (showEvents) return closeEvents();
    showEvents = true;
    layoutEvents(true);
  };
  const handleEventsClose = closeEvents;
  const handleCancelSheet = (e: Event) => {
    e.preventDefault();
    closeEvents();
  };
  const handleEventsKey = (e: Event) => {
    if ((e as KeyboardEvent).key === "Escape") {
      e.preventDefault();
      closeEvents();
    }
  };
  desktopEvents.addEventListener("change", () => {
    showEvents = desktopEvents.matches;
    layoutEvents();
  });
  sheetEvents.addEventListener("change", () => layoutEvents());
  let reviewing = false;
  async function workspace(admin: boolean, destination = "live", play?: boolean) {
    closeMap();
    cameraEditor.clearClip();
    if (wall?.active()) wall.stop();
    const autoplay = play ?? playIntent();
    generation++;
    historyKey = "";
    motionItems = [];
    stopPlayback();
    views.showPage(admin ? "administration" : "viewer");
    const camera = cameras.find((c) => c.id === selected);
    if (admin) {
      layoutEvents();
      showUserSection(false);
      setMedia(node("span", ""));
      edit(camera, false);
      return;
    }
    $("operatorTest").hidden = user?.role !== "operator";
    button("operatorTest").disabled = false;
    $("operatorResult").hidden = true;
    const rights = camera?.permissions || [];
    const playback = rights.includes("playback"),
      live = rights.includes("live");
    $("eventsToggle").hidden = !playback || !cameraEditor.supportsMotion();
    layoutEvents();
    singleHistory.reset();
    reviewing = destination === "recordings" || (playback && !live);
    for (const id of ["backLive", "preview"]) $(id).hidden = !live;
    for (const id of ["browse", "archivePane"]) $(id).hidden = !playback;
    $("exportClip").closest("details")!.hidden = !rights.includes("export");
    directory.selected.set(selected);
    renderDirectory();
    field("cameraSelect").value = selected;
    $("empty").hidden = !!camera;
    $("cameraPane").hidden = !camera;
    if (!camera) {
      const canManage = ["owner", "administrator"].includes(user?.role || "");
      $("emptyMessage").textContent = canManage
        ? "No cameras configured."
        : "No cameras assigned. Ask your administrator for camera access.";
      $("emptyAdd").hidden = !canManage;
      setMedia(node("span", ""));
      return;
    }
    $("cameraName").textContent = camera.name;
    $("recordState").textContent = policyText(camera);
    $("checked").textContent = "";
    $("state").textContent = reviewing ? "Playback" : "Checking source…";
    $("video").hidden = reviewing;
    $("playbackMessage").hidden = !reviewing;
    $("playbackMessage").textContent = "Loading recordings…";
    setPlayerMode(reviewing, playback);
    if (reviewing && !playback) {
      $("archiveTools").hidden = true;
      $("archiveMenuTools").hidden = true;
      $("playbackMessage").textContent = "Playback access unavailable.";
    }
    $("live").hidden = reviewing;
    $("expandPlayer").hidden = !document.fullscreenEnabled;
    if (!reviewing) instant = Date.now();
    setMedia(node("span", ""));
    await Promise.all([
      reviewing ? null : watch(),
      playback ? archives(generation, autoplay) : null,
    ]);
  }
  cameraEditor.health().observed = directoryHealth;
  cameraEditor.health().review = (id, time) =>
    requestCameraChange(async () => {
      selected = id;
      await workspace(false, "recordings");
      seek(time, false);
    });
  interface Draft {
    label: string;
    save: () => Promise<boolean | undefined | void>;
    discard: () => void;
  }
  let pending: { draft: Draft; next: () => unknown } | null = null;
  function currentDraft(): Draft | null {
    if (!$("siteMap").hidden && siteMap.dirty)
      return {
        label: "the camera map",
        save: () => siteMap.save(),
        discard: () => siteMap.discard(),
      };
    if (
      !$("management").hidden &&
      !$("userAdmin").hidden &&
      accountsEditor.dirty
    )
      return {
        label:
          accountsEditor.name ||
          (accountsEditor.group ? "this group" : "this user"),
        save: () => accountsEditor.save(),
        discard: () => accountsEditor.discard(),
      };
    if (
      !$("management").hidden &&
      !$("cameraAdmin").hidden &&
      directory.dirty()
    )
      return {
        label:
          (form("edit").elements.namedItem("name") as HTMLInputElement).value ||
          "this camera",
        save: async () =>
          form("edit").reportValidity() && (await cameraEditor.save()),
        discard: () =>
          edit(
            cameras.find((c) => c.id === editing),
            false,
          ),
      };
    return null;
  }
  function requestChange(next: () => unknown, draft = currentDraft()) {
    if (
      siteMap.saving() ||
      accountsEditor.committing ||
      cameraEditor.saving() ||
      pending
    )
      return;
    if (!draft) return next();
    pending = { draft, next };
    $("switchMessage").textContent =
      "Save changes to " + draft.label + " before leaving?";
    dialog("switchCameraDialog").showModal();
  }
  accountsEditor.guard = requestChange;
  function requestCameraChange(next: () => unknown, id?: string) {
    if (id && id === editing) {
      (form("edit").elements.namedItem("name") as HTMLInputElement).focus();
      return;
    }
    return requestChange(next);
  }
  const handleKeepCamera = () => {
    pending = null;
    dialog("switchCameraDialog").close();
  };
  const handleCancelSwitch = () => {
    pending = null;
  };
  const handleDiscardCamera = run(async () => {
    const choice = pending;
    handleKeepCamera();
    if (choice) {
      choice.draft.discard();
      await choice.next();
    }
  });
  const handleSaveSwitchCamera = run(async () => {
    const choice = pending;
    handleKeepCamera();
    if (choice && (await choice.draft.save())) await choice.next();
  });
  window.addEventListener("beforeunload", (e) => {
    if (currentDraft() || designer.dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  function edit(camera: Camera | null | undefined, focus = true) {
    editing = camera?.id || "";
    cameraEditor.open(camera ?? undefined, focus);
    renderDirectory();
  }
  async function watch() {
    const g = generation,
      c = cameras.find((c) => c.id === selected);
    $("empty").hidden = !!c;
    $("cameraPane").hidden = !c;
    if (!c) return;
    $("cameraName").textContent = c.name;
    $("state").textContent = "Checking source…";
    setMedia(node("span", "Checking camera connection…"));
    let s;
    try {
      s = await api<CameraState>("cameras/" + c.id + "/status");
    } catch {
      s = { source: "Source status unavailable" };
    }
    if (g !== generation || reviewing || $("video").querySelector("img"))
      return;
    renderSource(s, c);
  }
  function renderSource(s: CameraState, c?: Camera) {
    $("recordState").textContent = statusText(s) || policyText(c);
    if ($("video").querySelector("img")) return;
    $("checked").textContent = "Checked " + new Date().toLocaleTimeString();
    const receiving = s.source === "Receiving";
    $("state").textContent = receiving ? "Live" : s.source;
    $("live").hidden = receiving;
    if (receiving) {
      if (!$("video").querySelector("iframe")) live();
      return;
    }
    const hint =
      s.source === "Media service unreachable"
        ? "Start the media service, then select Retry live."
        : "Select Retry live to reconnect.";
    const message = node("div");
    message.className = "sourceNotice";
    message.append(node("strong", s.source), node("p", hint));
    setMedia(message);
  }
  function live() {
    const f = document.createElement("iframe");
    f.title = "Live camera player";
    f.src = "/api/cameras/" + selected + "/live/";
    setMedia(f);
  }
  let historyKey = "",
    motionItems: Motion[] = [],
    historySerial = 0;
  let intervals: Span[] = [],
    instant = NaN,
    playbackBase = 0,
    playbackEnd = 0,
    archiveRequest = 0;
  const recorded = $("recordedVideo") as HTMLVideoElement;
  function localValue(ms: number) {
    const time = new Date(ms);
    return new Date(ms - time.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 19);
  }
  function stopPlayback() {
    button("singlePlay").disabled = true;
    $("singlePlay").textContent = "Play";
    recorded.onended = null;
    recorded.ontimeupdate = null;
    recorded.onerror = null;
    recorded.pause();
    recorded.removeAttribute("src");
    recorded.load();
    recorded.hidden = true;
  }
  function clipURL(start: number, end: number, action = "clip") {
    return (
      "/api/cameras/" +
      selected +
      "/" +
      action +
      "?" +
      new URLSearchParams({
        start: new Date(start).toISOString(),
        duration: String((end - start) / 1000),
      })
    );
  }
  function setPlayerMode(archive: boolean, canPlay?: boolean) {
    $("backLive").setAttribute("aria-pressed", String(!archive));
    $("browse").setAttribute("aria-pressed", String(archive));
    $("backLive").textContent = archive ? "Back to live" : "Live";
    $("archiveTools").hidden = !archive;
    $("archiveMenuTools").hidden = !archive;
    $("playerClock").hidden = !archive;
    if (!archive || !Number.isFinite(instant))
      $("playerClock").textContent = "";
    else $("playerClock").textContent = playbackTimestamp.format(instant);
    $("preview").hidden = archive || $("backLive").hidden;
    $("replay").hidden = archive || !canPlay;
    if (archive) {
      $("live").hidden = true;
      $("recordState").textContent = "";
    }
  }
  function playIntent() {
    return !reviewing || !!recorded.hidden || !recorded.paused;
  }
  function previousRecording() {
    const current = intervals.find(
      (s) => s.start <= instant && instant < s.end,
    );
    return [...intervals]
      .reverse()
      .find((s) => s.start < (current?.start ?? instant));
  }
  const playbackTimestamp = new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "shortOffset",
  });
  function syncCursor() {
    if (reviewing)
      $("playerClock").textContent = playbackTimestamp.format(instant);
    $("playTime").textContent = new Date(instant).toLocaleTimeString();
    field("scrubber").value = String(Math.floor((instant - trackStart) / 1000));
    $("scrubber").setAttribute(
      "aria-valuetext",
      new Date(instant).toLocaleString(),
    );
    button("previousSpan").disabled = !previousRecording();
    button("nextSpan").disabled = !intervals.some((s) => s.start > instant);
  }
  async function loadHistory(start: number, end: number) {
    if (!cameraEditor.supportsMotion()) return;
    const key = selected + "-" + start + "-" + end;
    if (historyKey === key) return;
    historyKey = key;
    motionItems = [];
    const serial = ++historySerial;
    singleHistory.reset();
    try {
      const result = await api<{
        intervals: Motion[];
        projectedSeconds: number;
      }>(
        "cameras/" +
          selected +
          "/motion-history?" +
          new URLSearchParams({
            start: String(start / 1000),
            end: String(end / 1000),
          }),
      );
      if (serial !== historySerial || historyKey !== key) return;
      motionItems = result.intervals;
      singleHistory.update(
        motionItems,
        result.projectedSeconds,
        start,
        intervals,
      );
      drawTrack();
      if (
        reviewing &&
        intervals.length &&
        !intervals.some((r) => r.start <= instant && instant < r.end)
      )
        showGap(instant);
    } catch {
      if (serial === historySerial && historyKey === key) {
        singleHistory.summary.set("Motion history unavailable.");
        singleHistory.retry.set(true);
      }
    }
  }
  singleHistory.play = (t) => {
    closeMap();
    seek(t);
    if (dialog("eventsSheet").open) closeEvents();
  };
  const handleRetryHistory = () => {
    historyKey = "";
    loadHistory(trackStart, trackStart + trackDuration);
  };
  let trackStart = 0,
    trackDuration = 3600000;
  function drawTrack() {
    const minutes = Number(field("timelineWindow").value);
    const anchor = new Date(instant);
    const offset = (anchor.getHours() * 60 + anchor.getMinutes()) % minutes;
    const start =
      instant -
      (offset * 60 + anchor.getSeconds()) * 1000 -
      anchor.getMilliseconds();
    trackDuration = minutes * 60000;
    const end = start + trackDuration;
    trackStart = start;
    const scrubber = $("scrubber") as HTMLInputElement;
    scrubber.min = "0";
    scrubber.max = String(minutes * 60 - 1);
    $("leftTime").textContent = new Date(start).toLocaleTimeString();
    $("rightTime").textContent = new Date(end).toLocaleTimeString();
    loadHistory(start, end);
    singleHistory.draw(motionItems, intervals, start, end);
    syncCursor();
  }
  function showGap(time: number) {
    const h = motionItems.find(
      (r) =>
        r.start * 1000 <= time &&
        time < r.end * 1000 &&
        r.kind !== "motion" &&
        r.kind !== "preview",
    );
    $("archiveStatus").textContent = h
      ? h.kind === "monitored"
        ? "Monitored · no retained footage"
        : h.kind
      : "No footage · monitoring status unknown";
  }
  function seek(time: number, autoplay = true) {
    if (!Number.isFinite(time))
      throw Error("Choose a valid local date and time.");
    reviewing = true;
    setMedia(node("span", ""));
    $("video").hidden = true;
    $("checked").textContent = "";
    $("state").textContent = "Playback";
    setPlayerMode(true, true);
    stopPlayback();
    instant = time;
    field("jumpTime").value = localValue(time);
    drawTrack();
    const span = intervals.find((s) => s.start <= time && time < s.end);
    $("playbackMessage").hidden = !!span;
    $("playbackMessage").textContent = "No footage at this time";
    if (!span) {
      showGap(time);
      return;
    }
    playbackBase = time;
    playbackEnd = Math.min(time + 60000, span.end);
    recorded.hidden = false;
    button("singlePlay").disabled = false;
    recorded.onplay = () => {
      $("singlePlay").textContent = "Pause";
    };
    recorded.onpause = () => {
      $("singlePlay").textContent = "Play";
    };
    recorded.src = clipURL(time, playbackEnd, "playback");
    $("archiveStatus").textContent =
      "Recorded footage · " + new Date(time).toLocaleDateString();
    recorded.ontimeupdate = () => {
      instant = Math.min(
        playbackEnd,
        playbackBase + recorded.currentTime * 1000,
      );
      if (instant >= trackStart + trackDuration) drawTrack();
      else syncCursor();
    };
    recorded.onended = () => seek(playbackEnd);
    recorded.onerror = () => {
      button("singlePlay").disabled = true;
      $("archiveStatus").textContent =
        "Playback failed. Refresh recordings and retry this time.";
    };
    recorded.playbackRate = Number(field("speed").value);
    if (autoplay) recorded.play().catch(() => {});
  }
  async function archives(g = generation, autoplay = playIntent()) {
    historyKey = "";
    motionItems = [];
    const request = ++archiveRequest;
    singleHistory.reset();
    const controls = [
      "timelineWindow",
      "backTen",
      "forwardTen",
      "previousSpan",
      "nextSpan",
      "speed",
      "jump",
      "scrubber",
      "markStart",
      "markEnd",
      "exportClip",
      "reviewClip",
      "reviewMarked",
    ];
    controls.forEach((id) => (button(id).disabled = true));
    field("clipStart").value = "";
    field("clipEnd").value = "";
    $("leftTime").textContent = "";
    $("rightTime").textContent = "";
    $("playTime").textContent = "";
    $("timeTrack").hidden = true;
    $("coverage").hidden = true;
    $("refresh").textContent = "Refresh recordings";
    intervals = [];
    stopPlayback();
    singleHistory.bars.set([]);
    $("archiveStatus").textContent = "Loading recordings…";
    try {
      const list = await api<{ start: string; duration: number }[]>(
        "cameras/" + selected + "/recordings",
      );
      if (g !== generation || request !== archiveRequest) return;
      intervals = list
        .map((s) => ({
          start: Date.parse(s.start),
          end: Math.round(Date.parse(s.start) + s.duration * 1000),
        }))
        .sort((a, b) => a.start - b.start);
      controls.forEach((id) => (button(id).disabled = false));
      $("timeTrack").hidden = false;
      $("coverage").hidden = false;
      const latest = intervals[intervals.length - 1];
      const time = reviewing
        ? Number.isFinite(instant)
          ? instant
          : latest
            ? Math.max(
                latest.start,
                Math.floor(latest.end / 1000) * 1000 - 120000,
              )
            : Date.now()
        : Date.now();
      if (reviewing) seek(time, autoplay);
      else {
        instant = time;
        drawTrack();
        field("jumpTime").value = localValue(time);
        $("archiveStatus").textContent = "";
      }
      if (!intervals.length) {
        for (const id of controls) button(id).disabled = true;
        $("archiveStatus").textContent = "No recordings for this camera.";
      }
      const span =
        intervals.find((s) => s.start <= time && time < s.end) ?? latest;
      if (span) {
        const from =
          Math.ceil(
            (span.start <= time && time < span.end ? time : span.start) / 1000,
          ) * 1000;
        const to = Math.min(from + 120000, Math.floor(span.end / 1000) * 1000);
        if (to > from) {
          field("clipStart").value = localValue(from);
          field("clipEnd").value = localValue(to);
        }
      }
    } catch (error) {
      if (g === generation && request === archiveRequest) {
        singleHistory.summary.set(
          "Event window unavailable. Retry recordings.",
        );
        $("archiveStatus").textContent = (error as Error).message;
        $("refresh").textContent = "Retry recordings";
        if (reviewing) {
          $("playbackMessage").hidden = false;
          $("playbackMessage").textContent = "Recordings unavailable";
        }
      }
    }
  }
  const handleTimelineWindow = () => {
    if (Number.isFinite(instant)) drawTrack();
  };
  function chosenClip() {
    const start = field("clipStart").value
        ? Date.parse(field("clipStart").value)
        : NaN,
      end = Date.parse(field("clipEnd").value);
    if (!(end > start && end - start <= 3600000))
      throw Error("Choose a clip longer than zero and up to one hour.");
    if (!intervals.some((s) => s.start <= start && end <= s.end))
      throw Error(
        "Both marks must fall within one continuous recorded interval.",
      );
    return clipURL(start, end);
  }
  function findChange(
    camera: Source | undefined,
    spans: Span[],
    time: number,
    marks?: number[],
  ) {
    if (!camera?.permissions?.includes("playback"))
      throw Error("Select a camera with playback access.");
    const span = spans.find((s) => s.start <= time && time < s.end);
    if (!span)
      throw Error(
        "No footage at this time. Select a recorded interval on the timeline.",
      );
    const end = marks
      ? marks[1]
      : Math.min(span.end, Math.max(time + 30000, span.start + 60000));
    const start = marks ? marks[0] : Math.max(span.start, end - 60000);
    if (!(end > start && end <= span.end && end - start <= 60000))
      throw Error("Select up to 60 seconds within one recording.");
    const url =
      "/api/cameras/" +
      camera.id +
      "/playback?" +
      new URLSearchParams({
        start: new Date(start).toISOString(),
        duration: String((end - start) / 1000),
      });
    window.open(
      "/review?" + new URLSearchParams({ source: url, name: camera.name }),
      "_blank",
      "noopener",
    );
  }
  const handleReviewClip = run(() =>
    findChange(
      cameras.find((c) => c.id === selected),
      intervals,
      reviewing ? instant : Date.now(),
    ),
  );
  const handleJumpToTime = run(() => seek(Date.parse(field("jumpTime").value)));
  const handleScrubber = run(() =>
    movePlayback(trackStart + Number(field("scrubber").value) * 1000),
  );
  const handleMarkStart = () => {
    field("clipStart").value = localValue(instant);
  };
  const handleMarkEnd = () => {
    field("clipEnd").value = localValue(instant);
  };
  function movePlayback(time: number) {
    const autoplay = !!recorded.hidden || !recorded.paused;
    seek(time, autoplay);
  }
  const handlePreviousSpan = run(() => {
    const span = previousRecording();
    if (span) movePlayback(span.start);
  });
  const handleNextSpan = run(() => {
    const span = intervals.find((s) => s.start > instant);
    if (span) movePlayback(span.start);
  });
  const handleBackTen = run(() => movePlayback(instant - 10000));
  const handleForwardTen = run(() => movePlayback(instant + 10000));
  const handleSpeed = () => {
    recorded.defaultPlaybackRate = recorded.playbackRate = Number(
      field("speed").value,
    );
  };
  const handleExpandPlayer = run(() =>
    document.fullscreenElement
      ? document.exitFullscreen()
      : $("playerStage").requestFullscreen(),
  );
  document.addEventListener("fullscreenchange", () => {
    $("expandPlayer").textContent = document.fullscreenElement
      ? "Exit full screen"
      : "Full screen";
  });
  const handleViewSelected = run(() => workspace(false));
  const handleRecordSelected = run(() => {
    instant = NaN;
    return workspace(false, "recordings");
  });
  const handleBackLive = run(() => {
    if (!reviewing && $("video").querySelector("iframe")) return;
    return workspace(false);
  });
  const handleReplay = run(() => {
    instant = Date.now() - 30000;
    return workspace(false, "recordings");
  });
  const handleExportClip = run(() => {
    const link = document.createElement("a");
    link.href = chosenClip();
    link.download =
      cameras.find((c) => c.id === selected)?.name ||
      "Camera" + "-" + field("clipStart").value.replaceAll(":", "-") + ".mp4";
    link.click();
  });
  const handleReviewMarked = run(() =>
    window.open(
      "/review?" +
        new URLSearchParams({
          source: chosenClip(),
          name: cameras.find((c) => c.id === selected)?.name || "Camera",
        }),
      "_blank",
      "noopener",
    ),
  );
  const handleLogout = run(async () => {
    await api("logout", {});
    location.reload();
  });
  const handleViewCameras = run(async () => {
    if (!$("siteMap").hidden) return returnToView();
    await loadCameras();
    if (wall && !embeddedCamera) await wall.refreshViews();
    if (wall?.active()) return;
    await workspace(false, reviewing ? "recordings" : "live");
  });
  const handleAdministration = run(() => workspace(true));
  const handleCameraSelect = run(() => {
    return openCamera(field("cameraSelect").value, viewerInstant());
  });
  const handleBrowse = run(() => {
    if (reviewing) return;
    instant = NaN;
    return workspace(false, "recordings");
  });
  const handleCancelEdit = () => {
    edit(
      cameras.find((c) => c.id === selected),
      false,
    );
    $("add").focus();
  };
  const handleLive = run(() => workspace(false));
  const handleRefresh = run(() => archives());
  const handleAdd = run(() => requestCameraChange(() => edit(null)));
  const handlePreview = run(async () => {
    const g = generation;
    const resp = await fetch("/api/cameras/" + selected + "/snapshot", {
      cache: "no-store",
    });
    if (!resp.ok) throw Error((await resp.json()).error);
    const blob = await resp.blob();
    if (g !== generation) return;
    reviewing = false;
    stopPlayback();
    $("video").hidden = false;
    $("playbackMessage").hidden = true;
    setPlayerMode(
      false,
      cameras.find((c) => c.id === selected)?.permissions?.includes("playback"),
    );
    $("backLive").setAttribute("aria-pressed", "false");
    $("state").textContent = "Snapshot";
    $("checked").textContent = "";
    const img = new Image();
    const fetched = new Date().toLocaleTimeString();
    $("checked").textContent = "Fetched " + fetched;
    img.alt = "Snapshot fetched at " + fetched;
    setMedia(img);
    imageURL = URL.createObjectURL(blob);
    img.src = imageURL;
    notice(img.alt);
  });
  cameraEditor.saved = async (id) => {
    selected = id;
    editing = id;
    await loadCameras();
    field("cameraSelect").value = id;
    if (!$("management").hidden)
      edit(
        cameras.find((c) => c.id === id),
        false,
      );
  };
  const handleOperatorTest = async () => {
    const request = generation;
    button("operatorTest").disabled = true;
    $("operatorResult").hidden = false;
    $("operatorResult").textContent = "Testing saved connection…";
    try {
      const result = await api<{ rtsp: string; snapshot: string }>(
        "cameras/" + selected + "/test",
        {},
      );
      if (request === generation)
        $("operatorResult").textContent =
          "RTSP: " + result.rtsp + ". Snapshot: " + result.snapshot + ".";
    } catch (error) {
      if (request === generation)
        $("operatorResult").textContent = (error as Error).message;
    } finally {
      if (request === generation) button("operatorTest").disabled = false;
    }
  };
  let polling = false,
    directoryBusy = false,
    nextDirectoryCheck = 0;
  setInterval(async () => {
    if (!user || document.hidden || polling) return;
    polling = true;
    const g = generation;
    try {
      const inAdmin = !$("management").hidden && !$("cameraAdmin").hidden;
      const inViewer = !$("watch").hidden;
      if ((!inViewer && !inAdmin) || !$("siteMap").hidden) return;
      const active = inAdmin
        ? editing
        : !wall?.active() && !reviewing
          ? selected
          : null;
      if (
        !embeddedCamera &&
        !directoryBusy &&
        Date.now() >= nextDirectoryCheck
      ) {
        directoryBusy = true;
        nextDirectoryCheck = Date.now() + 20000;
        refreshDirectory(active).finally(() => {
          directoryBusy = false;
        });
      }
      if (g !== generation || wall?.active()) return;
      if (inAdmin && editing) await cameraEditor.health().refresh();
      else if (!$("watch").hidden && selected && !reviewing) {
        const state = await api<CameraState>("cameras/" + selected + "/status");
        if (g === generation && !reviewing)
          renderSource(
            state,
            cameras.find((c) => c.id === selected),
          );
      }
    } catch {
      if (g === generation) $("recordState").textContent = "Status unavailable";
    } finally {
      polling = false;
    }
  }, 4000);
  function showUserSection(open: boolean) {
    views.showAdminSection(open ? "users" : "cameras");
  }
  const handleCameraTab = () => showUserSection(false);
  const handleUsersTab = () => {
    showUserSection(true);
    return accountsEditor.open(user!.name);
  };
  const handleAppearanceSettings = () => appearance.open();
  const handleSwitchTheme = run(() => appearance.toggle());
  const handleChangePassword = () => dialog("passwordDialog").showModal();
  const handleClosePassword = () => dialog("passwordDialog").close();
  const handlePasswordClosed = () => {
    form("ownPassword").reset();
    $("passwordStatus").textContent = "";
    $("identity").focus();
  };
  const handleSavePassword = async (event: Event) => {
    event.preventDefault();
    try {
      await api(
        "password",
        Object.fromEntries(new FormData(form("ownPassword"))),
      );
      location.reload();
    } catch (error) {
      $("passwordStatus").textContent = (error as Error).message;
    }
  };
  function viewerInstant(): number | null {
    return wall?.active() ? wall.instant() : reviewing ? instant : null;
  }
  function closeMap() {
    if ($("siteMap").hidden) return;
    siteMap.leave();
    views.mapping(false);
  }
  async function openCamera(id: string, time: number | null, play?: boolean) {
    selected = id;
    if (time !== null) instant = time;
    await workspace(false, time === null ? "live" : "recordings", play);
  }
  function returnToView() {
    const time = viewerInstant();
    closeMap();
    if (wall?.active()) wall.resume();
    else void openCamera(selected, time);
    $("mapNav").focus();
  }
  siteMap.navigate = (id, time, play) => {
    closeMap();
    if (!wall?.showCamera(id, time, play)) {
      void openCamera(id, time, play);
      $("cameraName").focus();
    }
  };
  const handleOpenMap = run(async () => {
    if (!$("siteMap").hidden) return returnToView();
    wall?.pauseForMap();
    siteMap.playbackInstant.set(viewerInstant());
    generation++;
    historyKey = "";
    stopPlayback();
    setMedia(node("span", ""));
    views.mapping(true);
    $("cameraPane").hidden = false;
    $("empty").hidden = true;
    layoutEvents();
    $("mapWindow").focus();
    await siteMap.open(["owner", "administrator"].includes(user?.role || ""));
  });
  designer.afterSave = () => wall?.refreshViews();
  const handleDashboardTab = run(async () => {
    views.showAdminSection("dashboards");
    await designer.open();
  });
  const wall = createCameraWall?.({
    api,
    cameras: () => cameras,
    applyCameraList,
    findChange,
    getInstant: () => (reviewing ? instant : null),
    leaveMap: closeMap,
    finishReview: () => {
      if (dialog("eventsSheet").open) closeEvents();
    },
    openMap: async (id) => {
      await handleOpenMap();
      if (id && !$("siteMap").hidden) siteMap.openPin(id);
    },
    enter: () => {
      reviewing = false;
      $("empty").hidden = true;
      $("cameraPane").hidden = false;
      generation++;
      stopPlayback();
      setMedia(node("span", ""));
      $("eventsToggle").hidden = false;
      layoutEvents();
    },
    leave: (id, time) => {
      void openCamera(id || selected, time);
    },
    notify: notice,
  });
  const handleOpenWall = () => wall?.openAll();
  const handleEmptyAdd = run(async () => {
    await workspace(true);
    edit(null);
  });
  const handleWallPanel = () => {
    showEvents = !showEvents;
    layoutEvents(showEvents);
  };
  const handleStorageTab = run(async () => {
    views.showAdminSection("system");
    await loadHealth();
  });
  run(session)();

  discovery.configure = (camera, username, password) =>
    requestCameraChange(() => {
      edit(null);
      cameraEditor.configure(camera.name, camera.host, username, password);
    });
  discovery.imported = async (count) => {
    await loadCameras();
    if (!editing && !directory.dirty() && count)
      edit(
        cameras.find((c) => c.id === selected),
        false,
      );
  };

  function guard(action: (event: Event) => unknown) {
    return (event: Event) => {
      return requestChange(() => action(event));
    };
  }

  // Native disclosures keep the same tab order as the playback commands.
  for (const menu of document.querySelectorAll<HTMLDetailsElement>(
    ".consoleMore, .layoutFiles, .accountMenu",
  )) {
    const trigger = menu.querySelector("summary")!;
    function close(returnFocus: boolean) {
      if (!menu.open) return;
      menu.open = false;
      if (returnFocus) trigger.focus();
    }
    menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && menu.open) {
        event.preventDefault();
        close(true);
      }
    });
    menu.addEventListener(
      "click",
      (event) => {
        if ((event.target as Element).closest("button")) close(true);
      },
      true,
    );
    menu.addEventListener("change", () => close(true));
    menu.addEventListener("focusout", (event) => {
      if (event.relatedTarget && !menu.contains(event.relatedTarget as Node))
        close(false);
    });
    document.addEventListener("pointerdown", (event) => {
      if (!menu.contains(event.target as Node)) close(false);
    });
  }

  return {
    eventsToggle: handleEventsToggle,
    eventsClose: handleEventsClose,
    cancelSheet: handleCancelSheet,
    eventsKey: handleEventsKey,
    keepCamera: handleKeepCamera,
    cancelSwitch: handleCancelSwitch,
    discardCamera: handleDiscardCamera,
    saveSwitchCamera: handleSaveSwitchCamera,
    retryHistory: handleRetryHistory,
    timelineWindow: handleTimelineWindow,
    reviewClip: handleReviewClip,
    jumpToTime: handleJumpToTime,
    scrubber: handleScrubber,
    markStart: handleMarkStart,
    markEnd: handleMarkEnd,
    previousSpan: handlePreviousSpan,
    nextSpan: handleNextSpan,
    playPause: run(() =>
      recorded.paused ? recorded.play() : recorded.pause(),
    ),
    backTen: handleBackTen,
    forwardTen: handleForwardTen,
    speed: handleSpeed,
    expandPlayer: handleExpandPlayer,
    viewSelected: guard(handleViewSelected),
    recordSelected: guard(handleRecordSelected),
    backLive: handleBackLive,
    replay: handleReplay,
    exportClip: handleExportClip,
    reviewMarked: handleReviewMarked,
    logout: guard((e) =>
      designer.dirty
        ? requestChange(() => handleLogout(e), {
            label: designer.draft.name || "this view",
            save: async () => {
              await designer.save(true);
              if (designer.dirty) notice(designer.status);
              return !designer.dirty;
            },
            discard: () => designer.discard(),
          })
        : handleLogout(e),
    ),
    viewCameras: guard(handleViewCameras),
    administration: guard(handleAdministration),
    cameraSelect: handleCameraSelect,
    browse: handleBrowse,
    cancelEdit: handleCancelEdit,
    live: handleLive,
    refresh: handleRefresh,
    add: handleAdd,
    preview: handlePreview,
    operatorTest: handleOperatorTest,
    cameraTab: guard(handleCameraTab),
    usersTab: guard(handleUsersTab),
    appearanceSettings: handleAppearanceSettings,
    switchTheme: handleSwitchTheme,
    changePassword: handleChangePassword,
    closePassword: handleClosePassword,
    passwordClosed: handlePasswordClosed,
    savePassword: handleSavePassword,
    openMap: (e: Event) => {
      return requestChange(() => handleOpenMap(e));
    },
    dashboardTab: guard(handleDashboardTab),
    openWall: handleOpenWall,
    emptyAdd: handleEmptyAdd,
    wallPanel: handleWallPanel,
    storageTab: guard(handleStorageTab),
  };
}
