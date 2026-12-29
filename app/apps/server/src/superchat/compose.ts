import { and, type Executor, eq, isNull, schema as t } from "@agenteschat/db";
import { diffChars } from "diff";
import type { Doc } from "yjs";
import { z } from "zod";
import { Problem, requireValue } from "./core";
import type { FileRow } from "./documents";
import { fragments, joinFragments } from "./note-ranges";
import {
  anchorAt,
  editLine,
  formatBlock,
  inlineKinds,
  insertLine,
  type Line,
  linesOf,
  locate,
  removeLine,
  styleLine,
} from "./text";

const key = z.string().regex(/^[a-z0-9_-]{1,40}$/i);
const attribute = z.strictObject({
  kind: z.enum(inlineKinds),
  from: z.number().int().min(0),
  to: z.number().int().max(10000),
});
const line = z.strictObject({
  id: key,
  text: z
    .string()
    .max(10000)
    .refine((value) => !value.includes("\0") && !/[\ud800-\udfff]/u.test(value)),
  heading: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  list: z.enum(["ordered", "bullet"]).optional(),
  level: z.number().int().min(0).max(4).optional(),
  styles: z.array(attribute).max(1000).optional(),
});
export const composeInput = z.strictObject({
  op: z.literal("compose"),
  version: z.number().int().positive(),
  order: z.array(key).min(1).max(500).optional(),
  updates: z.array(line).max(500),
});
type Composition = z.infer<typeof composeInput>;

function validate(item: Line) {
  if (item.heading && (item.level || item.list)) throw new Problem(400, "标题不能同时设置列表或缩进");
  const ends = new Map<string, number>();
  const splitsPair = (k: number) => /[\udc00-\udfff]/.test(item.text.charAt(k));
  for (const { kind, from, to } of item.styles ?? []) {
    if (from < (ends.get(kind) ?? 0) || from >= to || to > item.text.length || splitsPair(from) || splitsPair(to))
      throw new Problem(400, "文字格式范围无效");
    ends.set(kind, to);
  }
}
function equal(a: Line, b: Line) {
  return (
    a.id === b.id &&
    a.text === b.text &&
    a.heading === b.heading &&
    a.list === b.list &&
    (a.level ?? 0) === (b.level ?? 0) &&
    JSON.stringify(a.styles ?? []) === JSON.stringify(b.styles ?? [])
  );
}
function describe(rows: Line[]) {
  return rows
    .map(
      (l) =>
        (l.heading
          ? `${"#".repeat(l.heading)} `
          : "  ".repeat(l.level ?? 0) + (l.list === "ordered" ? "1. " : l.list ? "- " : "")) + l.text,
    )
    .join("\n")
    .slice(0, 20000)
    .replace(/[\ud800-\udbff]$/u, "");
}

// A split, join or heading change can move intact text into another Y.XmlText.
// Transfer anchors only through unchanged character ranges, never through a global search for the quote.
function unchanged(before: Line[], after: Line[]) {
  const flatten = (lines: Line[]) => lines.map((l) => l.text).join("\n");
  const a = flatten(before),
    b = flatten(after);
  if (a.length + b.length > 500000) return [];
  const chunks = diffChars(a, b, { maxEditLength: 1000, timeout: 45 });
  let oldPos = 0,
    newPos = 0;
  return (chunks ?? []).flatMap((part) => {
    const length = part.value.length;
    const match = { oldPos, newPos, length };
    if (!part.added) oldPos += length;
    if (!part.removed) newPos += length;
    return part.added || part.removed ? [] : [match];
  });
}
function offsets(rows: Line[]) {
  let start = 0;
  return rows.map((row) => {
    const offset = start;
    start += row.text.length + 1;
    return { ...row, offset };
  });
}
async function preserve(
  tx: Executor,
  orgId: string,
  file: FileRow,
  doc: Doc,
  before: Line[],
  after: Line[],
  apply: () => void,
) {
  const notes = await tx
    .select({ id: t.scComments.id, anchor: t.scComments.anchor })
    .from(t.scComments)
    .where(and(eq(t.scComments.orgId, orgId), eq(t.scComments.fileId, file.id), isNull(t.scComments.parentId)));
  const source = new Map(offsets(before).map((row) => [row.id, row]));
  const saved = notes.flatMap(({ id, anchor }) => {
    if (!anchor) return [];
    const range = fragments(anchor);
    return range.parts.flatMap((part, index) => {
      const row = source.get(part.block);
      const position = row && locate(doc, part);
      return row && position ? [{ id, range, index, anchor: part, position, at: row.offset + position.offset }] : [];
    });
  });
  apply();
  const lost = saved.filter(({ anchor }) => !locate(doc, anchor));
  if (!lost.length) return;
  const spans = unchanged(before, after);
  const target = offsets(after);
  const kept = new Set(after.map((l) => l.id));
  const remapped = new Map<string, ReturnType<typeof fragments>>();
  for (const { id, range, index, position, at } of lost) {
    const length = position.text.length;
    const span = spans.find((x) => x.oldPos <= at && at + length <= x.oldPos + x.length);
    if (!span) continue;
    const dest = span.newPos + at - span.oldPos;
    const row = target.find((l) => l.offset <= dest && dest + length <= l.offset + l.text.length);
    if (!row) continue;
    if (row.id !== position.block) {
      // A split moves a suffix forward to a new row. A join moves it back
      // into an earlier surviving row. Never transfer a deleted quote into
      // an unrelated surviving row just because both contain the same words.
      const targetBefore = source.get(row.id);
      const originalAfter = target.find((x) => x.id === position.block);
      const split = originalAfter && !targetBefore && row.offset > originalAfter.offset;
      const join =
        !kept.has(position.block) &&
        targetBefore &&
        targetBefore.offset < at &&
        dest - row.offset >= targetBefore.text.length;
      if (!split && !join) continue;
    }
    range.parts[index] = anchorAt(doc, row.id, dest - row.offset, position.text);
    remapped.set(id, range);
  }
  for (const [id, range] of remapped) {
    const anchor = joinFragments(range.parts, range.quote);
    await tx
      .update(t.scComments)
      .set({ anchor })
      .where(and(eq(t.scComments.orgId, orgId), eq(t.scComments.fileId, file.id), eq(t.scComments.id, id)));
  }
}

export async function compose(
  tx: Executor,
  orgId: string,
  file: FileRow,
  doc: Doc,
  before: Line[],
  input: Composition,
) {
  if (input.version !== file.version) throw new Problem(409, "文档已有新版本，请先同步编辑内容", "conflict");
  const order = input.order ?? file.order;
  const ids = new Set(order);
  const updates = new Map(input.updates.map((item) => [item.id, item]));
  if (
    ids.size !== order.length ||
    updates.size !== input.updates.length ||
    input.updates.some((row) => !ids.has(row.id))
  )
    throw new Problem(400, "文档结构无效");
  for (const item of input.updates) validate(item);
  const old = new Map(before.map((row) => [row.id, row]));
  const next = order.map((id) => requireValue(updates.get(id) ?? old.get(id), "文档内容不完整", 400));
  const changed = new Set(
    next
      .filter((row) => {
        const existing = old.get(row.id);
        return !existing || !equal(existing, row);
      })
      .map((row) => row.id),
  );
  const removed = before.filter((l) => !ids.has(l.id));
  const moved = order.some((id, i) => id !== file.order[i]);
  if (!changed.size && !removed.length && !moved) return null;
  const prior = before.filter((l) => changed.has(l.id) || !ids.has(l.id));
  const current = next.filter((l) => changed.has(l.id));
  const apply = () =>
    doc.transact(() => {
      for (const row of removed) removeLine(doc, row.id);
      for (const row of current) {
        const origin = old.get(row.id);
        if (!origin || row.heading !== origin.heading) {
          if (origin) removeLine(doc, row.id);
          insertLine(doc, row, "person");
        } else {
          if (origin.text !== row.text) editLine(doc, row.id, row.text);
          if (row.list !== origin.list || (row.level ?? 0) !== (origin.level ?? 0))
            formatBlock(doc, row.id, row.level ?? 0, row.list);
          if (row.styles?.length || origin.styles?.length) styleLine(doc, row.id, row.styles);
        }
      }
    }, "person");
  if (prior.length && current.length) await preserve(tx, orgId, file, doc, prior, current, apply);
  else apply();
  file.order = [...order];
  const check = linesOf(doc, file.order);
  if (check.some((row, i) => !equal(row, requireValue(next[i])))) throw new Problem(400, "文字或格式超出限制，未保存");
  const single = !moved && !removed.length && current.length === 1 ? current[0] : undefined;
  if (
    single &&
    single.text !== prior[0]?.text &&
    single.heading === prior[0]?.heading &&
    single.list === prior[0]?.list
  )
    return { block: single.id, before: requireValue(prior[0]).text, after: single.text };
  const earlier = describe(prior);
  const later = describe(current);
  const block = current[0]?.id ?? order.find((id, i) => id !== before[i]?.id) ?? requireValue(order[0]);
  return {
    block: `$compose:${block}`,
    before: earlier || null,
    after: earlier !== later ? later || null : moved ? "调整正文顺序" : "调整文字格式",
  };
}
