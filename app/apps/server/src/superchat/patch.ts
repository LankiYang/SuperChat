import type { schema as t } from "@agenteschat/db";
import type { Doc } from "yjs";
import { z } from "zod";
import { Problem, requireValue } from "./core";
import type { FileRow } from "./documents";
import { anchorAt, editLine, formatBlock, insertLine, type Line, linesOf, markdownLine, removeLine } from "./text";

export type Patch = t.ScPatch;
type Row = Patch["rows"][number];
const index = z.number().int().min(0).max(500);
const printable = z
  .string()
  .max(10000)
  .refine((s) => !s.includes("\u0000") && !/[\r\n]/u.test(s));
export const draftInput = z.strictObject({
  edits: z
    .array(
      z.strictObject({
        op: z.enum(["edit", "insert", "delete", "move"]),
        block: index.describe("原文段号，insert 时表示插入到此段之后，0 表示开头"),
        find: printable.optional().describe("edit 可指定该段内精确且唯一的短语，保留其余文字"),
        text: printable.optional().describe("替换短语或完整段落，可用 # 标题、- 列表、1. 编号"),
        after: index.optional().describe("move 移到此原文段号之后，0 为开头"),
      }),
    )
    .min(1)
    .max(500)
    .optional(),
  markdown: z
    .string()
    .min(1)
    .max(60000)
    .optional()
    .describe("重构全文时的完整新正文，不含文件名。每行一段，省略的段落会被删除"),
});
export type DraftInput = z.infer<typeof draftInput>;
export function invalid(message: string): never {
  throw new Problem(400, message, "tool");
}
export function asMarkdown(line: Line) {
  const prefix = line.heading
    ? `${"#".repeat(line.heading)} `
    : "  ".repeat(line.level ?? 0) + (line.list === "bullet" ? "- " : line.list ? "1. " : "");
  return prefix + line.text;
}
const shape = (l: Line) => [l.heading ?? 0, l.list ?? "", l.level ?? 0].join("/");
const same = (a: Line, b: Line) => a.id === b.id && a.text === b.text && shape(a) === shape(b);
function rewrite(base: Line[], body: string) {
  if (body.includes("\u0000") || /^\s*```/u.test(body)) invalid("请直接填写 Markdown 正文，无需代码围栏");
  const next = body
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((x) => x.trim())
    .map((s) => markdownLine(s.trimEnd()));
  // Retain the identity of unchanged paragraphs, including ones moved to a different section.
  const used = new Set<string>();
  const pieces = next.map((line) => {
    const found = base.find((old) => !used.has(old.id) && old.text === line.text && shape(old) === shape(line));
    if (found) used.add(found.id);
    return found;
  });
  // A moved section often also gets renumbered or a numeric value changes.
  // Match only unique counterparts so old discussions never attach to an unrelated paragraph.
  const skeleton = (line: Line) =>
    line.text
      .replace(/^\s*\d+[.、]\s*/u, "")
      .replace(/\d+(?:\.\d+)?/gu, "#")
      .trim();
  return next.map((line, i) => {
    const kept = pieces[i];
    if (kept) return kept;
    const key = skeleton(line);
    const matches =
      key.length >= 2
        ? base.filter(
            (candidate) => !used.has(candidate.id) && shape(candidate) === shape(line) && skeleton(candidate) === key,
          )
        : [];
    const old = matches.length === 1 ? matches[0] : undefined;
    if (old) {
      used.add(old.id);
      return { ...line, id: old.id };
    }
    return line;
  });
}
function operations(base: Line[], edits: NonNullable<DraftInput["edits"]>, seen: Set<number>) {
  const result = base.slice();
  const tails = new Map<number, string>();
  for (const e of edits) {
    const { block, op, find, text, after } = e;
    if ((block !== 0 && !seen.has(block)) || (after !== undefined && after !== 0 && !seen.has(after)))
      invalid("请先读取涉及的段落，再使用原文段号");
    const id = base[block - 1]?.id;
    const i = result.findIndex((l) => l.id === id);
    const old = result[i];
    if (op !== "insert" && !old) invalid("不存在该段或已被删除");
    if (op === "edit") {
      if (!old || text === undefined || after !== undefined) invalid("edit 需要段号和 text");
      if (find !== undefined) {
        if (!find || !old.text.includes(find) || old.text.indexOf(find) !== old.text.lastIndexOf(find))
          invalid(`第 ${block} 段找不到唯一的 find，请复制原文或用完整段落替换`);
        result[i] = { ...old, text: old.text.replace(find, () => text) };
      } else {
        const parsed = markdownLine(text, old.id);
        result[i] = !parsed.heading && !parsed.list ? { ...old, text } : parsed;
      }
    } else if (op === "delete") {
      if (text !== undefined || find !== undefined || after !== undefined) invalid("delete 只需要段号");
      result.splice(i, 1);
    } else {
      const dest = op === "move" ? after : block;
      if (
        dest === undefined ||
        find !== undefined ||
        (op === "move" && (dest === block || text !== undefined)) ||
        (op === "insert" && (text === undefined || after !== undefined))
      )
        invalid("insert 需要 block、text，move 需要 block、after");
      if (op === "move") result.splice(i, 1);
      const ref = tails.get(dest) ?? base[dest - 1]?.id;
      const j = ref ? result.findIndex((l) => l.id === ref) : -1;
      if (j < 0 && (dest !== 0 || ref)) invalid("插入位置已删除，请调整操作次序");
      const line = op === "move" ? requireValue(old) : markdownLine(requireValue(text));
      result.splice(j + 1, 0, line);
      tails.set(dest, line.id);
    }
  }
  return result;
}

// Longest retained subsequence. Inserting a heading must not count every section below it as moved.
function stationary(before: Line[], after: Line[]) {
  const byId = new Map(before.map((l, i) => [l.id, i]));
  const rows = after.filter((l) => byId.has(l.id));
  const lengths: number[] = [],
    prev: number[] = [];
  let winner = -1;
  for (const [i, row] of rows.entries()) {
    let length = 1,
      from = -1;
    const current = requireValue(byId.get(row.id));
    for (let j = 0; j < i; j++) {
      if ((lengths[j] ?? 0) >= length && requireValue(byId.get(requireValue(rows[j]).id)) < current) {
        length = (lengths[j] ?? 0) + 1;
        from = j;
      }
    }
    lengths.push(length);
    prev.push(from);
    if (length > (lengths[winner] ?? 0)) winner = i;
  }
  const kept = new Set<string>();
  for (let i = winner; i >= 0; i = prev[i] ?? -1) kept.add(requireValue(rows[i]).id);
  return kept;
}
export function makePatch(base: Line[], version: number, input: DraftInput, seen: Set<number>): Patch {
  if (!!input.edits === !!input.markdown) invalid("请传 edits 或 markdown 其中一种");
  if (input.markdown && seen.size !== base.length) invalid("重构前需读完全文，请继续读取剩余段落");
  const next = input.markdown ? rewrite(base, input.markdown) : operations(base, requireValue(input.edits), seen);
  if (!next.some((x) => x.text.trim()) || next.length > 500 || next.some((x) => x.text.length > 10000))
    invalid("需保留非空正文，最多 500 段，每段不超过一万字");
  const kept = stationary(base, next);
  const rows: Row[] = [];
  for (const [i, line] of next.entries()) {
    const j = base.findIndex((x) => x.id === line.id);
    const old = base[j];
    if (!old) rows.push({ after: line, to: i + 1 });
    else if (!kept.has(line.id) || !same(old, line)) rows.push({ before: old, after: line, from: j + 1, to: i + 1 });
  }
  for (const [j, line] of base.entries())
    if (!next.some((l) => l.id === line.id)) rows.push({ before: line, from: j + 1 });
  if (rows.length === 0) invalid("草稿与原文一致，无需执行写入");
  if (JSON.stringify(rows).length > 180000) invalid("本次改动过长，请缩小重构范围");
  return { base: version, rows };
}
export function invert(patch: Patch, base: number): Patch {
  return {
    base,
    rows: patch.rows.map(({ before, after, from, to }) => ({ before: after, after: before, from: to, to: from })),
  };
}
export function projected(base: Line[], patch: Patch) {
  const touched = new Set<string>();
  for (const row of patch.rows) {
    if (!row.before) continue;
    const old = base[(row.from ?? 0) - 1];
    if (!old || !same(old, row.before)) throw new Problem(409, "文档已变化，请重新核对", "conflict");
    touched.add(old.id);
  }
  const next = base.filter((l) => !touched.has(l.id));
  for (const row of patch.rows.slice().sort((a, b) => (a.to ?? 0) - (b.to ?? 0))) {
    if (row.after && row.to) next.splice(row.to - 1, 0, row.after);
  }
  if (!next.length || new Set(next.map((l) => l.id)).size !== next.length)
    throw new Problem(409, "段落顺序冲突", "conflict");
  return next;
}
export function patchStats(patch: Patch) {
  let edit = 0,
    insert = 0,
    remove = 0,
    move = 0;
  for (const row of patch.rows) {
    if (!row.before) insert++;
    else if (!row.after) remove++;
    else if (same(row.before, row.after)) move++;
    else edit++;
  }
  return [
    edit && `修改 ${edit} 段`,
    insert && `新增 ${insert} 段`,
    remove && `删除 ${remove} 段`,
    move && `移动 ${move} 段`,
  ]
    .filter(Boolean)
    .join(" · ");
}
// Recover only an unambiguous verbatim span. Formatting separators may differ between Markdown
// and the native block. The persisted anchor always contains the original, exact Yjs text.
function normalizedSpan(text: string, quote: string) {
  const compact = (value: string) => value.normalize("NFKC").replace(/[\s*`]/gu, "");
  const needle = compact(quote);
  if (!needle) return;
  let clean = "",
    offset = 0;
  const offsets: { start: number; end: number }[] = [];
  for (const char of text) {
    const part = compact(char);
    for (let i = 0; i < part.length; i++) offsets.push({ start: offset, end: offset + char.length });
    clean += part;
    offset += char.length;
  }
  const index = clean.indexOf(needle);
  if (index < 0 || index !== clean.lastIndexOf(needle)) return;
  const from = offsets[index]?.start,
    end = offsets[index + needle.length - 1]?.end;
  if (from === undefined || end === undefined) return;
  return text.slice(from, end);
}
export function focusPatch(lines: Line[], patch: Patch, quote?: string, paragraph?: number) {
  const matches = lines.filter(
    (line, i) =>
      (!paragraph || paragraph === i + 1) && line.text.trim() && patch.rows.some((r) => r.after?.id === line.id),
  );
  let target = matches[0] ?? (!quote && !paragraph ? lines.find((l) => l.text.trim()) : undefined);
  let selection: string | undefined;
  if (quote) {
    const exact = matches.filter((l) => l.text.includes(quote));
    if (exact.length === 1 && exact[0]?.text.indexOf(quote) === exact[0]?.text.lastIndexOf(quote)) {
      target = exact[0];
      selection = quote;
    } else if (!exact.length) {
      const normalized = matches
        .map((line) => ({ line, span: normalizedSpan(line.text, quote) }))
        .filter((m) => m.span);
      if (normalized.length === 1) {
        target = normalized[0]?.line;
        selection = normalized[0]?.span;
      }
    }
    if (!selection)
      invalid("评论需引用改后正文的一处精确短语。请从草稿的 anchors 复制 quote 和 paragraph，不含列表符或标题标记");
  }
  if (!target) invalid("请选改动后的有效段落");
  selection ??= target.text.slice(0, 240);
  const before = patch.rows.find((r) => r.after?.id === target.id)?.before;
  return {
    block: target.id,
    where: String(target.text.indexOf(selection)),
    line: before?.text,
    replacement: selection,
  };
}
export function checkVersion(f: FileRow, patch: Patch) {
  if (f.version !== patch.base)
    throw new Problem(409, "文档已有新版本，本次改动未写入。请基于最新内容重新检查。", "conflict");
}
export function writePatch(doc: Doc, file: FileRow, patch: Patch, applyText: typeof editLine = editLine) {
  checkVersion(file, patch);
  const base = linesOf(doc, file.order);
  const next = projected(base, patch);
  doc.transact(() => {
    for (const { before, after } of patch.rows) {
      if (before && (!after || before.heading !== after.heading)) removeLine(doc, before.id);
      if (after && (!before || before.heading !== after.heading)) insertLine(doc, after);
      if (before && after && before.heading === after.heading) {
        if (before.text !== after.text) applyText(doc, after.id, after.text);
        if (shape(before) !== shape(after)) formatBlock(doc, after.id, after.level ?? 0, after.list);
      }
    }
  }, "agent");
  file.order = next.map((l) => l.id);
  const check = linesOf(doc, file.order);
  if (check.some((l, i) => !same(l, requireValue(next[i]))))
    throw new Problem(409, "写入校验失败，本次未保存", "conflict");
  const block = requireValue(patch.rows.find((row) => row.after)?.after ?? next[0]).id;
  const describe = (before: boolean) =>
    patch.rows
      .slice()
      .sort((a, b) => (before ? (a.from ?? 0) - (b.from ?? 0) : (a.to ?? 0) - (b.to ?? 0)))
      .flatMap((r) =>
        before
          ? r.before
            ? [`第 ${r.from} 段　${asMarkdown(r.before)}`]
            : []
          : r.after
            ? [`第 ${r.to} 段　${asMarkdown(r.after)}`]
            : [],
      )
      .join("\n") || null;
  return { block, before: describe(true), after: describe(false) };
}
export function applyPatch(
  doc: Doc,
  file: FileRow,
  patch: Patch,
  point: Pick<t.ScPlan, "block" | "where" | "replacement">,
) {
  const change = writePatch(doc, file, patch);
  const block = requireValue(point.block);
  const offset = Number(point.where);
  const anchor = anchorAt(doc, block, offset, requireValue(point.replacement));
  return { anchor, offset, change: { ...change, block } };
}
