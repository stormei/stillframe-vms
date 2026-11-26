export function rankChanges(
  samples: readonly { t: number; d: number }[],
  step: number,
) {
  const result = [];
  for (let i = 3; i + 2 < samples.length; i++) {
    const before = samples.slice(i - 3, i).map((s) => s.d);
    const after = samples.slice(i, i + 3).map((s) => s.d);
    const improvement = Math.min(...before) - Math.max(...after);
    if (improvement > 10 && Math.max(...after) < 22)
      result.push({ t: samples[i].t, score: improvement });
  }
  const chosen: { t: number; score: number }[] = [];
  for (const item of result.sort((a, b) => b.score - a.score)) {
    if (chosen.every((c) => Math.abs(c.t - item.t) > 3 * step))
      chosen.push(item);
    if (chosen.length === 3) break;
  }
  return chosen;
}
