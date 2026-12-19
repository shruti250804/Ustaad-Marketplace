const groups = [
  ["cleaner", "cleaning", "sweeper", "safai", "housekeeping", "maid", "janitor"],
  ["carpenter", "carpentry", "woodworker", "furniture repair"],
  ["electrician", "electrical", "wiring", "bijli"],
  ["plumber", "plumbing", "pipe", "tap repair"],
  ["painter", "painting", "wall paint", "whitewash"],
  ["mechanic", "vehicle repair", "car repair", "bike repair"],
];
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
export function semanticServiceScore(query: string, names: string[]): number {
  if (!query.trim()) return 100;
  const q = words(query), corpus = words(names.join(" "));
  if (q.some(x => corpus.some(y => y.includes(x) || x.includes(y)))) return 100;
  for (const group of groups) {
    const qMatch = group.some(x => q.some(y => x.includes(y) || y.includes(x)));
    const cMatch = group.some(x => corpus.some(y => x.includes(y) || y.includes(x)));
    if (qMatch && cMatch) return 90;
  }
  return 0;
}
