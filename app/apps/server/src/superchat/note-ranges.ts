import type { schema as t } from "@agenteschat/db";
import type { Doc } from "yjs";
import { Problem, requireValue } from "./core";
import { anchorAt, linesOf, locate } from "./text";

// A single discussion and notification can span multiple text nodes. Keep the first
// Yjs anchor at the root so existing single-range comments need no migration.
type Anchor = t.ScAnchor;
type NoteAnchor = Anchor & { rest?: Anchor[]; quote?: string };
type Range = { block: string; through?: string; offset: number; expected: string; text: string };
export function fragments({ rest, quote, ...first }: NoteAnchor) {
  return { parts: [first, ...(rest ?? [])], quote: quote ?? first.text };
}
export function joinFragments(parts: Anchor[], quote: string): NoteAnchor {
  const first = requireValue(parts[0]);
  return parts.length === 1 ? first : { ...first, rest: parts.slice(1), quote };
}

export function noteAnchor(doc: Doc, order: string[], r: Range) {
  const from = order.indexOf(r.block);
  const end = r.through ? order.indexOf(r.through) : from;
  const stale = () => new Problem(409, "原文已变更，请重新选中文字", "conflict");
  if (from < 0 || end < from || r.offset >= r.expected.length) throw stale();
  const rows = linesOf(doc, order.slice(from, end + 1));
  if (rows[0]?.text !== r.expected) throw stale();
  const parts: Anchor[] = [];
  let cursor = 0;
  for (const [index, row] of rows.entries()) {
    const offset = index ? 0 : r.offset;
    if (index !== 0 && r.text[cursor++] !== "\n") throw stale();
    const last = index === rows.length - 1;
    const value = last ? r.text.slice(cursor) : row.text.slice(offset);
    if (
      (last && !value) ||
      r.text.slice(cursor, cursor + value.length) !== value ||
      row.text.slice(offset, offset + value.length) !== value
    )
      throw stale();
    if (value) parts.push(anchorAt(doc, row.id, offset, value));
    cursor += value.length;
  }
  return joinFragments(parts, r.text);
}
export function notePosition(doc: Doc, anchor?: NoteAnchor | null) {
  if (!anchor) return { position: null };
  const { parts, quote } = fragments(anchor);
  if (parts.length === 1) return { position: locate(doc, anchor), quote };
  const positions = parts.flatMap((p) => locate(doc, p) ?? []);
  return { position: positions[0] ?? null, quote, positions, partial: positions.length < parts.length };
}
