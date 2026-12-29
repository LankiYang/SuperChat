import type { Executor } from "@agenteschat/db";
import { z } from "zod";
import { addCommentIn, checkRecipient } from "./comments";
import { type Actor, audit, loginName, Problem, roster } from "./core";
import { type Credential, nativeDocument } from "./document-access";
import { allow, audience, fullFile, role, save } from "./documents";
import { asMarkdown, type DraftInput, draftInput, invalid, makePatch, patchStats, writePatch } from "./patch";
import { editLine, type Line, linesOf, unpack } from "./text";

const span = z
  .string()
  .max(10000)
  .regex(/^[^\r\n]*$/u);
const note = z.strictObject({
  quote: span.min(1),
  block: z.number().int().min(1).max(500).optional(),
  body: z
    .string()
    .trim()
    .min(1)
    .max(3000)
    .refine((s) => !s.includes("\u0000")),
  mention: loginName.optional(),
});
function complete(value: unknown): boolean {
  if (typeof value === "string") return !value.includes("\u0000") && !/[\uD800-\uDFFF]/u.test(value);
  return !value || typeof value !== "object" || Object.values(value).every(complete);
}
export const writeInput = draftInput
  .extend({
    version: z.number().int().positive(),
    append: z.string().min(1).max(60000).optional(),
    replacements: z
      .array(z.strictObject({ find: span.min(1), text: span }))
      .min(1)
      .max(500)
      .optional(),
    comment: note.optional(),
    dryRun: z.boolean().default(false),
  })
  .superRefine((r, ctx) => {
    const operations = [r.markdown, r.edits, r.append, r.replacements].filter((x) => x !== undefined).length;
    if (operations > 1 || (!operations && !r.comment))
      ctx.addIssue({
        code: "custom",
        message: "请选择 edits、replacements、append、markdown 之一，或单独传入 comment",
      });
    if (!complete(r)) ctx.addIssue({ code: "custom", message: "请使用完整的 Unicode 字符" });
  });
type Write = z.infer<typeof writeInput>;
function uniqueBlock(base: Line[], find: string, number?: number) {
  const matches = base.filter((row, i) => (!number || i === number - 1) && row.text.includes(find));
  const target = matches[0];
  if (!target || matches.length !== 1 || target.text.indexOf(find) !== target.text.lastIndexOf(find))
    invalid("找不到唯一的原文，请使用更长的精确短语，或指定段号");
  return { row: target, block: base.indexOf(target) + 1, offset: target.text.indexOf(find) };
}
// Resolve every substitution against the original text. A swap (A→B, B→A)
// must not chase text inserted earlier. Applying right-to-left also preserves
// Yjs anchors and formatting between two edits in the same paragraph.
type Span = { offset: number; end: number; text: string };
type Replacements = Map<string, { source: string; spans: Span[] }>;
function substitute(source: string, span: Span) {
  return source.slice(0, span.offset) + span.text + source.slice(span.end);
}
function draft(input: Write, base: Line[], changes: Replacements): DraftInput | undefined {
  if (input.append !== undefined) {
    const rows = input.append
      .replace(/\r\n?/gu, "\n")
      .split("\n")
      .filter((x) => x.trim());
    if (!rows.length || rows.some((s) => s.includes("\u0000"))) invalid("请提供要追加的正文");
    if (base.length === 1 && !base[0]?.text) return { markdown: input.append };
    return draftInput.parse({ edits: rows.map((text) => ({ op: "insert", block: base.length, text })) });
  }
  if (input.replacements) {
    for (const { find, text } of input.replacements) {
      const { row, offset } = uniqueBlock(base, find);
      let target = changes.get(row.id);
      if (!target) {
        target = { source: row.text, spans: [] };
        changes.set(row.id, target);
      }
      target.spans.push({ offset, end: offset + find.length, text });
    }
    const edits: NonNullable<DraftInput["edits"]> = [];
    for (const [index, row] of base.entries()) {
      const target = changes.get(row.id);
      if (!target) continue;
      const length = target.spans.reduce((size, s) => size + s.text.length - (s.end - s.offset), row.text.length);
      if (length > 10000) invalid("替换结果超过单段一万字的限制");
      target.spans.sort((a, b) => b.offset - a.offset);
      let end = row.text.length,
        text = row.text;
      for (const span of target.spans) {
        if (span.end > end) invalid("同一段内的替换范围不能重叠");
        end = span.offset;
        text = substitute(text, span);
      }
      edits.push({ op: "edit", block: index + 1, find: row.text, text });
    }
    return { edits };
  }
  if (input.markdown || input.edits) return { markdown: input.markdown, edits: input.edits };
}
function content(lines: Line[]) {
  return { markdown: lines.map(asMarkdown).join("\n"), blocks: lines.map((l, i) => ({ number: i + 1, ...l })) };
}
async function commentAt(
  tx: Executor,
  a: Actor,
  file: Awaited<ReturnType<typeof fullFile>>,
  rows: Line[],
  input: z.infer<typeof note>,
) {
  const { quote, body, mention } = input;
  const { row, offset } = uniqueBlock(rows, quote, input.block);
  let recipientId: string | undefined;
  if (mention) {
    recipientId = (await roster(tx, a.orgId)).find((p) => p.login === mention)?.id;
    if (!recipientId || role(file, recipientId) === "none")
      throw new Problem(403, "提及对象不存在或没有文档权限", "recipient");
    await checkRecipient(tx, a.orgId, file, recipientId);
  }
  return { body, recipientId, range: { block: row.id, offset, expected: row.text, text: quote } };
}
// Load the current ACL in the same transaction as the actual write. Neither
// a public link nor an existing browser session gives this endpoint authority.
export async function documentAPI(tx: Executor, a: Actor, key: Credential, id: string, input?: Write) {
  const file = await fullFile(tx, a, id, !!input);
  nativeDocument(file);
  const canEdit = key.access === "edit" && role(file, a.userId) === "edit";
  if (input) {
    if (key.access !== "edit") throw new Problem(403, "此密钥仅可读取文档", "denied");
    allow(file, a.userId, "edit");
    if (input.version !== file.version)
      throw new Problem(409, "版本已变化，请重新 GET 全文并核对改动后再提交", "conflict");
  }
  const doc = unpack(file.state);
  try {
    const base = linesOf(doc, file.order);
    if (!input) return { data: { id, title: file.title, version: file.version, canEdit, ...content(base) } };
    const changes: Replacements = new Map();
    const change = draft(input, base, changes);
    const applyText: typeof editLine = (doc, id, value) => {
      const item = changes.get(id);
      if (!item || item.spans.length === 1) return editLine(doc, id, value);
      let current = item.source;
      for (const span of item.spans) {
        current = substitute(current, span);
        editLine(doc, id, current);
      }
    };
    const patch = change ? makePatch(base, file.version, change, new Set(base.map((_, i) => i + 1))) : undefined;
    const written = patch ? writePatch(doc, file, patch, applyText) : undefined;
    const rows = written ? linesOf(doc, file.order) : base;
    const comment = input.comment ? await commentAt(tx, a, file, rows, input.comment) : undefined;
    const summary = patch ? patchStats(patch) : "仅评论";
    if (input.dryRun) return { data: { id, version: file.version, dryRun: true, summary, ...content(rows) } };
    const version = written ? await save(tx, a, file, doc, { ...written, externalName: key.label }) : file.version;
    const posted = comment ? await addCommentIn(tx, a, id, comment, key.label) : undefined;
    await audit(tx, a, "document.api", "document", id, {
      keyId: key.id,
      label: key.label,
      version,
      comment: posted?.id,
    });
    return {
      data: { id, version, dryRun: false, summary, commentId: posted?.id },
      users: audience(file),
      recipientId: posted?.recipientId,
    };
  } finally {
    doc.destroy();
  }
}
