import type { Line, SelectionRange } from "./types";

// Exclude decorations and discussions. Leading or trailing empty selections
// have no Yjs positions of their own, but blank lines inside a quote are kept.
export function selectRange(lines: Line[], from: number, to: number): SelectionRange | undefined {
  const selected = lines.map((line, i) => line.text.slice(i === 0 ? from : 0, i === lines.length - 1 ? to : undefined));
  const start = selected.findIndex(Boolean);
  let last = selected.length - 1;
  while (last > start && !selected[last]) last--;
  const first = lines[start],
    final = lines[last];
  if (!first || !final) return;
  const text = selected.slice(start, last + 1).join("\n");
  if (!text.trim()) return;
  return {
    block: first.id,
    through: first.id === final.id ? undefined : final.id,
    offset: start === 0 ? from : 0,
    expected: first.text,
    text,
  };
}
