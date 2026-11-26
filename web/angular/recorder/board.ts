import type { WallGrid } from "../workspaces/wall-grid";
import type { Archive } from "../workspaces/archive";
import type { WallHistory } from "../workspaces/wall-history";
import type { Source, Widget } from "../workspaces/layout";
interface WallCamera extends Source {
  mode?: string;
}
interface View {
  id?: string;
  revision?: number;
  builtin?: boolean;
  name: string;
  columns?: number;
  widths?: number[];
  layout: number;
  cameras: string[];
  widgets?: Widget[];
}
interface Span {
  start: number;
  end: number;
}
interface Incident extends Span {
  kind: string;
  systemFault?: boolean;
}
type Slot = ReturnType<WallGrid["show"]>[number] & {
  spans: Span[];
  history: Incident[];
  loaded: boolean;
  failed?: boolean;
  source?: string;
  replay: number;
  replayAt: number;
  key: string;
  base: number;
  end: number;
  live?: HTMLIFrameElement | null;
  video?: HTMLVideoElement | null;
};
interface Options {
  api: <T>(path: string) => Promise<T>;
  cameras: () => WallCamera[];
  applyCameraList: (c: WallCamera[]) => void;
  findChange: (
    c: Source | undefined,
    spans: Span[],
    t: number,
    marks?: number[],
  ) => void;
  enter: () => void;
  finishReview?: () => void;
  getInstant: () => number | null;
  leaveMap: () => void;
  openMap: (id?: string) => void;
  leave: (id: string | undefined, time: number | null) => void;
  notify: (message: string) => void;
}
// The wall clock advances independently of media loading or an individual tile.
export function createCameraWall(
  grid: WallGrid,
  archiveTools: Archive,
  history: WallHistory,
  {
    api,
    cameras,
    applyCameraList,
    findChange,
    enter,
    leave,
    notify,
    getInstant = () => null,
    leaveMap = () => {},
    openMap = () => {},
    finishReview,
  }: Options,
) {
  const el = (id: string) => document.getElementById(id)!;
  const input = (id: string) => el(id) as HTMLInputElement | HTMLSelectElement;
  let view: (View & { columns: number; widths: number[] }) | null = null,
    focused = 0,
    maximized = false,
    archive = false,
    playing = false,
    clock = 0,
    tick = 0,
    rate = 1,
    epoch = 0,
    searchVersion = 0,
    timer: number | undefined;
  let mapping = false;
  let slots: Slot[] = [],
    events: (Incident & { c: Source })[] = [],
    saved: (View & { id: string })[] = [],
    marks: number[] = [],
    windowStart = 0,
    windowEnd = 0,
    nextRefresh = 0;
  const now = () => clock + (playing ? (performance.now() - tick) * rate : 0);
  const canDisplay = (c: Source) =>
    c.permissions?.includes("live") || c.permissions?.includes("playback");
  const displayableCameras = () => cameras().filter(canDisplay);
  const defaultColumns = (n: number) => (n <= 1 ? 1 : n <= 4 ? 2 : 3);
  const stamp = (t: number) => new Date(t).toLocaleTimeString();
  function move(t: number, play = playing) {
    if (!Number.isFinite(t)) return;
    clock = t;
    tick = performance.now();
    playing = play;
    sync();
  }
  function stop() {
    epoch++;
    events = [];
    mapping = false;
    searchVersion++;
    history.clear();
    clearInterval(timer);
    for (const s of slots) release(s);
    slots = [];
    grid.clear();
    view = null;
    updateDirectory();
    playing = false;
    el("wall").hidden = true;
    el("wallEvents").hidden = true;
    el("eventHistory").hidden = false;
    document.querySelector<HTMLElement>(".monitor")!.hidden = false;
  }
  function release(s: Slot) {
    s.live = null;
    if (s.video) {
      s.video.pause();
      s.video.removeAttribute("src");
      s.video.load();
      s.video = null;
    }
    s.body.replaceChildren();
    s.key = "";
  }

  async function refreshViews() {
    saved = await api("views");
    if (!Array.isArray(saved)) return;
    history.saved.set(saved);
    history.loaded.set(true);
    updateDirectory();
  }
  history.choose = (id) => {
    const v = saved.find((row) => row.id === id);
    if (v || id === "all") open(v || allView());
  };
  function updateDirectory() {
    history.active.set(view?.id || (view?.builtin ? "all" : ""));
  }
  function allView() {
    const list = displayableCameras()
      .slice(0, 9)
      .map((c) => c.id);
    const layout = list.length <= 1 ? 1 : list.length <= 4 ? 4 : 9;
    return {
      builtin: true,
      name: "All cameras",
      layout,
      cameras: Array.from({ length: layout }, (_, i) => list[i] || ""),
    };
  }
  function open(v: View, keepMap = false) {
    const previousCamera = slots[focused]?.c?.id;
    const time = view ? (archive ? now() : null) : getInstant();
    if (!keepMap) leaveMap();
    stop();
    mapping = keepMap;
    enter();
    nextRefresh = performance.now() + 20000;
    windowEnd = 0;
    view = {
      ...v,
      cameras: v.cameras.map((id) =>
        displayableCameras().some((c) => c.id === id) ? id : "",
      ),
      columns: v.columns || defaultColumns(v.layout),
      widths: v.widths?.slice() || Array(v.layout).fill(1),
    };

    updateDirectory();
    archive = time !== null || (!hasRight("live") && hasRight("playback"));
    playing = false;
    const previousIndex = previousCamera
      ? view.cameras.indexOf(previousCamera)
      : -1;
    focused =
      previousIndex >= 0
        ? previousIndex
        : Math.max(0, view.cameras.findIndex(Boolean));
    maximized = false;
    marks = [];
    clock = time ?? Date.now();
    el("wall").hidden = false;
    document.querySelector<HTMLElement>(".monitor")!.hidden = true;
    el("wallEvents").hidden = false;
    el("eventHistory").hidden = true;
    el("wallName").textContent = v.name;

    el("wallMarks").textContent = "";
    const local = (t: number) =>
      new Date(t - new Date(t).getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 19);
    input("eventEnd").value = local(Date.now());
    input("eventStart").value = local(Date.now() - 3600000);
    input("boardDate").value = local(Date.now());
    updateFilters();
    input("boardFilter").value = "@selected";
    render();
    timer = setInterval(sync, 250);
    loadData();
    return view;
  }
  function hasRight(right: string) {
    return cameras().some(
      (c) => view?.cameras.includes(c.id) && c.permissions?.includes(right),
    );
  }
  function render() {
    if (!view) return;
    for (const s of slots) release(s);
    slots = [];
    const empty = view.widgets?.length === 0;
    el("wallMode").hidden = empty || !hasRight("playback");
    el("wallLive").hidden = empty || !hasRight("live");
    el("maximizeTile").closest("details")!.hidden = empty;
    el("wallTracks").closest("section")!.hidden = empty;
    slots = grid.show(view, cameras(), select, maximize).map((slot) => ({
      ...slot,
      spans: [],
      history: [],
      loaded: false,
      replay: 0,
      replayAt: 0,
      base: 0,
      end: 0,
      key: "",
    }));
    grid.openMap = openMap;
    select(focused);
    sync();
  }
  function updateFilters() {
    history.filters.set(
      cameras().filter(
        (c) =>
          view?.cameras.includes(c.id) && c.permissions?.includes("playback"),
      ),
    );
  }
  function filterId() {
    const value = input("boardFilter").value;
    return value === "@selected" ? slots[focused]?.c?.id || "@none" : value;
  }
  function clearSearch() {
    ++searchVersion;
    history.results.set([]);
    history.searchMessage.set("");
  }
  function changeFilter() {
    clearSearch();
    drawEvents();
  }
  function select(i: number) {
    if (i !== focused && input("boardFilter").value === "@selected")
      clearSearch();
    focused = i;
    drawEvents();
    grid.update(focused, maximized);
  }
  function maximize() {
    maximized = !maximized;
    grid.update(focused, maximized);
    el("maximizeTile").textContent = maximized ? "Restore grid" : "Maximize";
    sync();
  }
  function bounds(t: number) {
    const minutes = Number(input("wallZoom").value);
    windowStart = Math.floor(t / (minutes * 60000)) * minutes * 60000;
    windowEnd = windowStart + minutes * 60000;
  }
  async function loadData() {
    if (!view) return;
    nextRefresh = performance.now() + 20000;
    const version = ++epoch;
    bounds(archive ? now() : Date.now());
    const start = windowStart,
      end = windowEnd;
    events = [];
    if (view.widgets?.some((w) => w.type === "map"))
      void grid.refreshMap(version, () => epoch);
    try {
      const current = await api<WallCamera[]>("cameras");
      if (version !== epoch) return;
      if (view.widgets) {
        await refreshViews();
        if (version !== epoch) return;
        const latest = saved.find((v) => v.id === view?.id);
        if (!latest) {
          applyCameraList(current);
          open(allView(), mapping);
          return;
        }
        if (
          latest.revision !== view.revision ||
          JSON.stringify(
            latest.cameras.map((id) =>
              current.some((c) => c.id === id && canDisplay(c)) ? id : "",
            ),
          ) !== JSON.stringify(view.cameras)
        ) {
          applyCameraList(current);
          open(latest, mapping);
          return;
        }
      }
      const signature = (list: WallCamera[]) =>
        JSON.stringify(list.map((c) => [c.id, c.name, c.permissions, c.mode]));
      if (signature(current) !== signature(cameras())) {
        applyCameraList(current);
        view.cameras = view.cameras.map((id) =>
          current.some((c) => c.id === id && canDisplay(c)) ? id : "",
        );
        updateFilters();
        searchVersion++;
        history.clear();
        archiveTools.clear();
        render();
        refreshViews().catch(() => {});
      }
    } catch {
      if (version !== epoch) return;
      for (const s of slots) {
        if (s.c) {
          release(s);
          s.loaded = false;
          s.failed = true;
          s.activity.textContent = "";
          s.activity.removeAttribute("title");
          s.source = "Source status unavailable";
          s.spans = [];
          s.history = [];
        }
      }
      drawTracks();
      drawEvents();
      sync();
      return;
    }
    let queue = slots.filter((s) => s.c);
    async function worker() {
      while (queue.length && version === epoch) {
        const s = queue.shift();
        if (!s?.c) continue;
        if (s.c.permissions?.includes("live")) {
          try {
            const st = await api<{ source: string; activity?: string }>(
              "cameras/" + s.c.id + "/status",
            );
            if (version !== epoch) return;
            s.source = st.source;
            s.activity.textContent = st.activity || "";
            s.activity.dataset.stopped = String(
              st.activity === "Recording stopped",
            );
            s.activity.title = "Checked " + new Date().toLocaleTimeString();
          } catch {
            if (version !== epoch) return;
            s.activity.textContent = "";
            s.activity.removeAttribute("title");
            s.source = "Source status unavailable";
          }
        }
        if (!s.c.permissions?.includes("playback")) continue;
        try {
          const [spans, h] = await Promise.all([
            api<{ start: string; duration: number }[]>(
              "cameras/" + s.c.id + "/recordings",
            ),
            api<{ intervals: Incident[] }>(
              "cameras/" +
                s.c.id +
                "/motion-history?start=" +
                start / 1000 +
                "&end=" +
                end / 1000,
            ),
          ]);
          if (version !== epoch) return;
          s.spans = spans
            .map((v) => ({
              start: Date.parse(v.start),
              end: Date.parse(v.start) + v.duration * 1000,
            }))
            .sort((a, b) => a.start - b.start);
          s.history = h.intervals;
          s.loaded = true;
          s.failed = false;
          if (s.video?.error) release(s);
          for (const event of h.intervals)
            if (
              ["motion", "preview"].includes(event.kind) ||
              event.kind.includes("outage")
            )
              events.push({ ...event, c: s.c });
        } catch {
          if (version === epoch) {
            s.failed = true;
            s.loaded = false;
            s.spans = [];
            s.history = [];
          }
        }
      }
    }
    const faults = api<(Incident & { camera: string })[]>(
      "events?" +
        new URLSearchParams({
          type: "fault",
          cameras: history
            .filters()
            .map((c) => c.id)
            .join(","),
          start: new Date(start).toISOString(),
          end: new Date(end).toISOString(),
        }),
    ).catch(() => null);
    await Promise.all([worker(), worker(), worker()]);
    const incidents = await faults;
    if (version !== epoch) return;
    for (const incident of incidents || []) {
      const s = slots.find((s) => s.c?.id === incident.camera);
      if (s?.c) {
        s.history.unshift({ ...incident, systemFault: true });
        events.push({ ...incident, c: s.c });
      }
    }
    if (version !== epoch) return;
    drawTracks();
    drawEvents();
    sync();
  }
  function drawTracks() {
    history.drawTracks(slots, windowStart, windowEnd);
    el("wallFrom").textContent = stamp(windowStart);
    el("wallTo").textContent = stamp(windowEnd);
  }
  function leadIn(slot: Slot | undefined, event: Incident) {
    const instant = event.start * 1000;
    if (!["motion", "preview"].includes(event.kind)) return instant;
    const span = slot?.spans.find(
      (p) => p.end > instant && p.start < event.end * 1000,
    );
    return span ? Math.max(span.start, instant) : instant;
  }
  function drawEvents() {
    history.drawEvents(events, slots, input("eventType").value, filterId());
  }
  history.seekFraction = (fraction) => {
    archive = true;
    move(windowStart + (windowEnd - windowStart) * fraction, false);
  };
  history.review = async (row, search) => {
    leaveMap();
    mapping = false;
    finishReview?.();
    try {
      const i = slots.findIndex(s => s.c?.id === row.camera);
      if (i < 0) return;
      const slot = slots[i];
      select(i);
      if (search && !slot.loaded) {
        await loadData();
        if (slots[i] !== slot || focused !== i || mapping) return;
      }
      const time = leadIn(slot, row);
      const play = ["motion", "preview"].includes(row.kind) && slot.spans.some(span => span.start <= time && time < span.end);
      await jump(time, play);
    } catch (e) {
      notify((e as Error).message);
    }
  };
  function message(s: Slot, text: string) {
    if (s.key === text) return;
    release(s);
    s.key = text;
    s.body.textContent = text;
  }
  function media(s: Slot, t: number) {
    if (s.widget?.type === "clock" && !s.tile.hidden) {
      const time = new Date().toLocaleTimeString();
      if (s.body.textContent !== time) s.body.textContent = time;
    }
    if (!s.c || s.tile.hidden || mapping) {
      if (s.video || s.live) release(s);
      return;
    }
    const replay = !archive && s.replay > 0;
    if (replay) t = s.replay + performance.now() - s.replayAt;
    const watchingLive =
      !archive && !replay && s.c.permissions?.includes("live");
    const hideActivity = !watchingLive || !s.activity.textContent;
    if (s.activity.hidden !== hideActivity) s.activity.hidden = hideActivity;
    let label = "Playback";
    if (!archive && !replay) {
      label = watchingLive ? s.source || "Checking source…" : "No live access";
      if (label === "Receiving") label = "Live";
    }
    if (s.mode.textContent !== label) {
      s.mode.textContent = label;
      s.mode.dataset.live = String(watchingLive && s.source === "Receiving");
    }
    if (!archive && !replay) {
      if (!s.c.permissions?.includes("live"))
        return message(s, "Live access unavailable");
      if (s.source && s.source !== "Receiving") {
        return message(s, s.source);
      }
      const key = maximized ? "main" : "grid";
      if (s.key === key) return;
      release(s);
      const f = document.createElement("iframe");
      f.title = s.c.name + " live";
      f.src =
        "/api/cameras/" +
        s.c.id +
        "/" +
        (maximized ? "live" : "grid-live") +
        "/";
      s.body.append(f);
      s.live = f;
      s.key = key;
      return;
    }
    if (!s.c.permissions?.includes("playback"))
      return message(s, "Playback access unavailable");
    if (!s.loaded)
      return message(s, s.failed ? "Archive unavailable" : "Loading archive…");
    const span = s.spans.find((p) => p.start <= t && t < p.end);
    if (!span) {
      const h = s.history.find(
        (v) =>
          v.start * 1000 <= t &&
          t < v.end * 1000 &&
          !["motion", "preview"].includes(v.kind),
      );
      return message(
        s,
        "No footage at " + stamp(t) + " · " + (h?.kind || "coverage unknown"),
      );
    }
    if (!s.video || t < s.base || t >= s.end) {
      release(s);
      const v = document.createElement("video");
      v.playsInline = true;
      v.muted = true;
      s.base = Math.max(span.start, Math.floor(t / 30000) * 30000);
      s.end = Math.min(span.end, s.base + 60000);
      s.video = v;
      v.src =
        "/api/cameras/" +
        s.c.id +
        "/playback?" +
        new URLSearchParams({
          start: new Date(s.base).toISOString(),
          duration: String((s.end - s.base) / 1000),
        });
      s.body.append(v);
      v.onerror = () => {
        if (s.video === v) {
          s.mode.textContent = "Playback unavailable";
          v.hidden = true;
        }
      };
    }
    const v = s.video;
    if (v.error) {
      s.mode.textContent = "Playback unavailable";
      return;
    }
    if (v.readyState < 1) return;
    const desired = (t - s.base) / 1000;
    if (
      !v.seeking &&
      Math.abs(v.currentTime - desired) > (playing || replay ? 0.45 : 0.04)
    )
      v.currentTime = desired;
    v.playbackRate = replay ? 1 : rate;
    if (playing || replay) {
      if (v.paused) v.play().catch(() => {});
    } else if (!v.paused) v.pause();
  }
  function sync() {
    if (!view) return;
    const t = archive ? now() : Date.now();
    if (
      (windowEnd && t >= windowEnd && (playing || !archive)) ||
      performance.now() > nextRefresh
    )
      loadData();
    for (const s of slots) media(s, t);
    el("boardTime").textContent = new Date(t).toLocaleString(undefined, {
      timeZoneName: "shortOffset",
    });
    el("wallPlaybackKeys").hidden = !archive;
    el("wallPlay").textContent = playing ? "Pause" : "Play";
    el("wallLive").textContent = archive ? "Back to live" : "Live";
    el("wallLive").setAttribute("aria-pressed", String(!archive));
    el("wallMode").setAttribute("aria-pressed", String(archive));
    el("tileReplay").textContent = slots[focused]?.replay
      ? "Return tile to live"
      : "Replay tile 30 s";
    (el("tileReplay") as HTMLButtonElement).disabled =
      archive || !slots[focused]?.c?.permissions?.includes("playback");
    input("wallScrub").value = String(
      Math.round((10000 * (t - windowStart)) / (windowEnd - windowStart)),
    );
    el("wallTracks").style.setProperty(
      "--pos",
      Math.max(
        0,
        Math.min(100, (100 * (t - windowStart)) / (windowEnd - windowStart)),
      ) + "%",
    );
  }
  async function setMode(playback: boolean) {
    if (archive === playback) return;
    if (!playback) {
      archive = false;
      playing = false;
      slots.forEach((s) => (s.replay = 0));
      await loadData();
    } else {
      archive = true;
      const last = Math.max(
        0,
        ...slots.flatMap((s) => s.spans.map((p) => p.end)),
      );
      move(last ? last - 1000 : Date.now(), false);
      await loadData();
    }
  }
  async function jump(t: number, play = false) {
    archive = true;
    move(t, play);
    if (t < windowStart || t >= windowEnd) await loadData();
  }
  const playPauseControl = () => {
    if (!archive) return setMode(true);
    move(now(), !playing);
  };
  const backControl = () =>
    jump((archive ? now() : Date.now()) - 10000, playing);
  const forwardControl = () =>
    jump((archive ? now() : Date.now()) + 10000, playing);
  const speedControl = () => {
    const t = now();
    rate = Number(input("wallSpeed").value);
    move(t, playing);
  };
  const scrubControl = () => {
    archive = true;
    move(
      windowStart +
        (Number(input("wallScrub").value) / 10000) * (windowEnd - windowStart),
      false,
    );
  };

  const replayControl = () => {
    const s = slots[focused];
    if (!s?.c || archive) return;
    if (s.replay) s.replay = 0;
    else {
      s.replay = Date.now() - 30000;
      s.replayAt = performance.now();
      loadData();
    }
    sync();
  };
  const singleControl = () => {
    const c = slots[focused]?.c;
    const time = archive ? now() : null;
    stop();
    leave(c?.id, time);
  };
  const goToControl = () => jump(Date.parse(input("boardDate").value));
  const previousEventControl = () => {
    const e = events
      .filter((e) => e.start * 1000 < now() - 500)
      .sort((a, b) => b.start - a.start)[0];
    if (e) jump(e.start * 1000);
  };
  const nextEventControl = () => {
    const e = events
      .filter((e) => e.start * 1000 > now() + 500)
      .sort((a, b) => a.start - b.start)[0];
    if (e) jump(e.start * 1000);
  };
  const fullscreenControl = () =>
    document.fullscreenElement
      ? document.exitFullscreen()
      : el("wall").requestFullscreen();
  const markInControl = () => {
    marks = [archive ? now() : Date.now()];
    el("wallMarks").textContent = "Start " + stamp(marks[0]);
  };
  const markOutControl = () => {
    if (!marks.length) return notify("Mark a start first.");
    marks[1] = archive ? now() : Date.now();
    el("wallMarks").textContent = stamp(marks[0]) + " – " + stamp(marks[1]);
  };
  const range = () => {
    if (!(marks[1] > marks[0] && marks[1] - marks[0] <= 3600000))
      throw Error("Mark a range up to one hour.");
    return {
      start: new Date(marks[0]).toISOString(),
      end: new Date(marks[1]).toISOString(),
    };
  };
  const searchHistoryControl = async () => {
    const search = ++searchVersion;
    try {
      const start = new Date(input("eventStart").value).toISOString(),
        end = new Date(input("eventEnd").value).toISOString();
      const results = await api<(Incident & { camera: string })[]>(
        "events?" +
          new URLSearchParams({
            start,
            end,
            type: input("eventType").value,
            camera: filterId(),
            cameras: history
              .filters()
              .map((c) => c.id)
              .join(","),
          }),
      );
      if (search === searchVersion)
        history.search(
          results.filter((r) =>
            history.filters().some((c) => c.id === r.camera),
          ),
          history.filters(),
        );
    } catch (e) {
      if (search === searchVersion) {
        history.results.set([]);
        history.searchMessage.set((e as Error).message);
      }
    }
  };
  const reviewRegionControl = () => {
    try {
      const slot = slots[focused];
      findChange(slot?.c, slot?.spans || [], archive ? now() : Date.now());
    } catch (e) {
      notify((e as Error).message);
    }
  };
  const reviewRangeControl = () => {
    try {
      range();
      const slot = slots[focused];
      findChange(slot?.c, slot?.spans || [], marks[0], marks);
    } catch (e) {
      notify((e as Error).message);
    }
  };
  archiveTools.bind({
    range,
    slots: () => slots,
    notify,
    reopen: async (bookmark) => {
      const layout =
        bookmark.cameras.length <= 1 ? 1 : bookmark.cameras.length <= 4 ? 4 : 9;
      open({
        name: bookmark.name,
        layout,
        cameras: Array.from(
          { length: layout },
          (_, i) => bookmark.cameras[i] || "",
        ),
      });
      await jump(bookmark.start * 1000);
      await loadData();
    },
  });
  return {
    instant: () => (archive ? now() : null),
    pauseForMap() {
      mapping = true;
      if (archive) move(now(), false);
      sync();
    },
    resume() {
      mapping = false;
      void loadData();
      sync();
    },
    showCamera(id: string, time: number | null, play: boolean) {
      const i = slots.findIndex((s) => s.c?.id === id);
      if (!view || i < 0 || (time !== null && !Number.isFinite(time)))
        return false;
      mapping = false;
      select(i);
      if (time === null) {
        void setMode(false);
        sync();
      } else void jump(time, play);
      slots[i].tile.focus();
      return true;
    },
    setMode,
    playPause: playPauseControl,
    back: backControl,
    forward: forwardControl,
    speed: speedControl,
    scrub: scrubControl,
    zoom: loadData,
    filterEvents: changeFilter,
    filterCamera: changeFilter,
    maximize: maximize,
    replay: replayControl,
    single: singleControl,
    goTo: goToControl,
    refresh: loadData,
    previousEvent: previousEventControl,
    nextEvent: nextEventControl,
    fullscreen: fullscreenControl,
    markIn: markInControl,
    markOut: markOutControl,
    searchHistory: searchHistoryControl,
    reviewRegion: reviewRegionControl,
    reviewRange: reviewRangeControl,
    openAll: () => open(allView()),
    stop,
    refreshViews,
    active: () => !!view,
  };
}
