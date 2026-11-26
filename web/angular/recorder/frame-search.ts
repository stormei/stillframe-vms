import { rankChanges } from "./rank-changes";

export const timestamp = (t: number) =>
  new Date(Math.max(0, t || 0) * 1000)
    .toISOString()
    .slice(t >= 3600 ? 11 : 14, 19);
export interface Match {
  time: number;
  frames: { label: string; time: number; url: string }[];
}

function waitMedia(
  video: HTMLVideoElement,
  event: string,
  signal: AbortSignal,
  action: () => void,
) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      video.removeEventListener(event, ok);
      video.removeEventListener("error", bad);
      signal.removeEventListener("abort", abort);
      error ? reject(error) : resolve();
    };
    const ok = () => finish(),
      bad = () => finish(new Error("Could not decode frame.")),
      abort = () => finish(new DOMException("Cancelled", "AbortError"));
    const timer = setTimeout(bad, 10000);
    video.addEventListener(event, ok);
    video.addEventListener("error", bad);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else action();
  });
}

export async function searchFrames(
  url: string,
  box: number[],
  start: number,
  ref: number,
  signal: AbortSignal,
  progress: (value: number) => void,
) {
  const v = document.createElement("video");
  v.muted = true;
  v.preload = "auto";
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 24;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  async function seek(t: number) {
    signal.throwIfAborted();
    if (v.readyState >= 2 && Math.abs(v.currentTime - t) < 0.001) return;
    await waitMedia(v, "seeked", signal, () => {
      v.currentTime = t;
    });
  }
  function pixels() {
    ctx.drawImage(
      v,
      box[0] * v.videoWidth,
      box[1] * v.videoHeight,
      box[2] * v.videoWidth,
      box[3] * v.videoHeight,
      0,
      0,
      32,
      24,
    );
    return ctx.getImageData(0, 0, 32, 24).data;
  }
  async function thumb(t: number) {
    await seek(t);
    const c = document.createElement("canvas");
    c.width = 240;
    c.height = Math.round((240 * v.videoHeight) / v.videoWidth);
    const g = c.getContext("2d")!;
    g.drawImage(v, 0, 0, c.width, c.height);
    g.strokeStyle = "#d0f597";
    g.strokeRect(
      box[0] * c.width,
      box[1] * c.height,
      box[2] * c.width,
      box[3] * c.height,
    );
    return c.toDataURL("image/jpeg", 0.75);
  }
  try {
    await waitMedia(v, "loadeddata", signal, () => {
      v.src = url;
      v.load();
    });
    await seek(ref);
    const target = pixels(),
      samples: { t: number; d: number }[] = [];
    const step = Math.max(0.5, (ref - start) / 480);
    for (let t = start; t <= ref + 0.001; t += step) {
      await seek(t);
      const frame = pixels();
      let diff = 0;
      for (let i = 0; i < frame.length; i += 4)
        diff +=
          Math.abs(frame[i] - target[i]) +
          Math.abs(frame[i + 1] - target[i + 1]) +
          Math.abs(frame[i + 2] - target[i + 2]);
      samples.push({ t, d: diff / (32 * 24 * 3) });
      progress((t - start) / (ref - start));
    }
    const matches: Match[] = [];
    for (const hit of rankChanges(samples, step)) {
      const before = Math.max(start, hit.t - step),
        after = Math.min(ref, hit.t + step);
      matches.push({
        time: hit.t,
        frames: [
          { label: "Before", time: before, url: await thumb(before) },
          { label: "After", time: after, url: await thumb(after) },
        ],
      });
    }
    return { matches, count: samples.length };
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}
