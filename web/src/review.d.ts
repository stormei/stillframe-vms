export function mountReview(demoURL: string | null, initialSource?: {name: string; url: string; demo: boolean}): () => void;
export function rankChanges(samples: Array<{ t: number; d: number }>, step: number): Array<{ t: number; score: number }>;
