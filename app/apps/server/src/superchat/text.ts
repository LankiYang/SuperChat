import type { schema as t } from "@agenteschat/db";
import {
  blockIndex,
  blockText,
  deleteBlocks,
  documentBody,
  insertBlocks,
  readBlock,
  readDocument,
  writeDocument,
} from "@agenteschat/live/document";
import * as Y from "yjs";
import { Problem, requireValue, uuid } from "./core";

export const inlineKinds = ["bold", "italic", "underline", "strike"] as const;
export type InlineStyle = { from: number; to: number; kind: (typeof inlineKinds)[number] };
export type Line = t.ScParagraph & { styles?: InlineStyle[] };
const paragraph = ({ id, text, list, level, heading }: Line) =>
  heading
    ? { type: "heading" as const, id, level: heading, runs: [{ text }] }
    : { type: "paragraph" as const, id, list, level, runs: [{ text }] };
export function markdownLine(text: string, id = uuid()): Line {
  const head = text.match(/^(#{1,3})\s+(.+)$/u);
  if (head?.[1] && head[2]) return { id, text: head[2], heading: head[1].length as 1 | 2 | 3 };
  const list = text.match(/^( *)([-*]|\d+\.)\s+(.+)$/u);
  if (list?.[2] && list[3])
    return {
      id,
      text: list[3],
      list: /\d/.test(list[2]) ? "ordered" : "bullet",
      level: Math.min(4, Math.floor((list[1] ?? "").length / 2)),
    };
  return { id, text };
}
export function formatBlock(doc: Y.Doc, id: string, level: number, list?: "bullet" | "ordered") {
  const para = documentBody(doc).get(blockIndex(doc, id));
  if (!(para instanceof Y.XmlElement) || para.nodeName !== "paragraph")
    throw new Problem(400, "仅正文段落可设置列表或缩进");
  doc.transact(() => {
    para.setAttribute("level", level as unknown as string);
    if (list) para.setAttribute("list", list);
    else para.removeAttribute("list");
  }, "person");
}
export function unpack(state?: string) {
  const doc = new Y.Doc();
  if (state) Y.applyUpdate(doc, Buffer.from(state, "base64"));
  return doc;
}
export function pack(doc: Y.Doc) {
  const encoded = Buffer.from(Y.encodeStateAsUpdate(doc));
  if (encoded.byteLength > 8 * 1024 * 1024) throw new Problem(413, "文档超过当前容量限制");
  return { state: encoded.toString("base64"), stateBytes: encoded.byteLength };
}
export function initial(lines: Line[]) {
  const doc = unpack();
  try {
    writeDocument(
      doc,
      lines.map((l) => paragraph(l.text.includes("\n") ? { ...l, text: "" } : l)),
      "initial",
    );
    for (const line of lines) {
      if (line.text.includes("\n")) editLine(doc, line.id, line.text);
      if (line.styles?.length) styleLine(doc, line.id, line.styles);
    }
    return pack(doc);
  } finally {
    doc.destroy();
  }
}
export function linesOf(doc: Y.Doc, order: string[]): Line[] {
  const blocks = new Map(readDocument(doc).map((b) => [b.id, b]));
  return order.map((id) => {
    const b = requireValue(blocks.get(id), "文档段落标识无效", 409);
    const line: Line = { id, text: blockText(b) };
    if (b.type === "paragraph") {
      if (b.level) line.level = b.level;
      if (b.list) line.list = b.list;
    }
    if (b.type === "heading") line.heading = b.level;
    if (b.type === "paragraph" || b.type === "heading") {
      const styles: InlineStyle[] = [];
      for (const kind of inlineKinds) {
        let offset = 0;
        for (const run of b.runs) {
          if (run[kind]) {
            const last = styles.at(-1);
            if (last?.kind === kind && last.to === offset) last.to += run.text.length;
            else styles.push({ kind, from: offset, to: offset + run.text.length });
          }
          offset += run.text.length;
        }
      }
      if (styles.length) line.styles = styles;
    }
    return line;
  });
}
function node(doc: Y.Doc, id: string) {
  if (!readBlock(doc, id)) return null;
  const parent = documentBody(doc).get(blockIndex(doc, id));
  if (!(parent instanceof Y.XmlElement) || parent.length !== 1) return null;
  const child = parent.get(0);
  return child instanceof Y.XmlText ? child : null;
}
// XmlText.toString() includes formatting tags. Positions and assistant text always use plain UTF-16 offsets.
function plain(x: Y.XmlText) {
  return (x.toDelta() as { insert: string }[]).map((part) => part.insert).join("");
}
function marksWithin(x: Y.XmlText, from: number, to: number) {
  let pos = 0;
  const shared = new Set(inlineKinds);
  for (const part of x.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]) {
    const start = pos;
    pos += part.insert.length;
    if (start >= to) break;
    if (pos <= from) continue;
    for (const kind of shared) if (!part.attributes?.[kind]) shared.delete(kind);
  }
  return Object.fromEntries(Array.from(shared, (kind) => [kind, {}]));
}
export function styleLine(doc: Y.Doc, id: string, styles: InlineStyle[] = []) {
  let x = node(doc, id);
  if (!x && styles.length) {
    const block = readBlock(doc, id);
    if (block) {
      editLine(doc, id, blockText(block));
      x = node(doc, id);
    }
  }
  if (!x?.length) return;
  const delta = x.toDelta() as { insert: string; attributes?: Record<string, unknown> }[];
  doc.transact(() => {
    for (const kind of inlineKinds) {
      const existing: InlineStyle[] = [];
      let start = 0;
      for (const part of delta) {
        const end = start + part.insert.length;
        if (part.attributes?.[kind]) {
          const last = existing.at(-1);
          if (last?.to === start) last.to = end;
          else existing.push({ kind, from: start, to: end });
        }
        start = end;
      }
      const desired = styles.filter((s) => s.kind === kind);
      if (
        existing.length === desired.length &&
        existing.every((s, i) => s.from === desired[i]?.from && s.to === desired[i]?.to)
      )
        continue;
      if (existing.length) x.format(0, x.length, { [kind]: null });
      for (const span of desired) x.format(span.from, span.to - span.from, { [kind]: {} });
    }
  }, "person");
}
export function anchorAt(doc: Y.Doc, id: string, offset: number, text: string): t.ScAnchor {
  const x = node(doc, id);
  if (!x || !text || offset < 0 || plain(x).slice(offset, offset + text.length) !== text)
    throw new Problem(409, "原文已变更，请重新选择文字", "conflict");
  return {
    block: id,
    text,
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(x, offset, 0)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(x, offset + text.length, -1)),
  };
}
export function locate(doc: Y.Doc, ref?: t.ScAnchor | null) {
  if (!ref) return null;
  const start = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(ref.start), doc);
  const end = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(ref.end), doc);
  if (!start || !end || start.type !== end.type || start.index >= end.index) return null;
  const x = node(doc, ref.block);
  if (x !== start.type || plain(x).slice(start.index, end.index) !== ref.text) return null;
  return { block: ref.block, offset: start.index, text: ref.text };
}
export function replace(doc: Y.Doc, expected: string, ref: t.ScAnchor, replacement: string) {
  const pos = locate(doc, ref);
  const x = node(doc, ref.block);
  if (!pos || !x || plain(x) !== expected) throw new Problem(409, "待修改段落已变化，请查看最新原文", "conflict");
  const after = expected.slice(0, pos.offset) + replacement + expected.slice(pos.offset + ref.text.length);
  if (after.length > 10000) throw new Problem(413, "段落超过一万字，请拆分后再试");
  const marks = marksWithin(x, pos.offset, pos.offset + pos.text.length);
  doc.transact(() => {
    x.delete(pos.offset, pos.text.length);
    x.insert(pos.offset, replacement, marks);
  }, "agent");
  return { after, offset: pos.offset, anchor: anchorAt(doc, ref.block, pos.offset, replacement) };
}
export function editLine(doc: Y.Doc, id: string, text: string) {
  const x = node(doc, id);
  if (!x) {
    const parent = documentBody(doc).get(blockIndex(doc, id));
    if (
      !(parent instanceof Y.XmlElement) ||
      !parent
        .toArray()
        .every(
          (child) => child instanceof Y.XmlText || (child instanceof Y.XmlElement && child.nodeName === "hard_break"),
        )
    )
      throw new Problem(409, "段落格式已改变");
    // Older documents may contain one Y.XmlText per soft line. A first edit
    // normalizes just this row so later offsets include soft breaks.
    if (parent.length) parent.delete(0, parent.length);
    const next = new Y.XmlText();
    next.insert(0, text);
    parent.insert(0, [next]);
    return;
  }
  // Preserve existing Yjs items outside the changed range, including multi-unit characters.
  const before = Array.from(plain(x)),
    after = Array.from(text);
  let left = 0,
    right = 0;
  while (left < Math.min(before.length, after.length) && before[left] === after[left]) left++;
  while (
    left + right < Math.min(before.length, after.length) &&
    before[before.length - 1 - right] === after[after.length - 1 - right]
  )
    right++;
  const offset = before.slice(0, left).join("").length;
  const count = before.slice(left, before.length - right).join("").length;
  const add = after.slice(left, after.length - right).join("");
  const marks = count && add ? marksWithin(x, offset, offset + count) : undefined;
  doc.transact(() => {
    if (count) x.delete(offset, count);
    if (add) x.insert(offset, add, marks);
  }, "person");
}
export function insertLine(doc: Y.Doc, line: Line, origin: "person" | "agent" = "agent") {
  // One Y.XmlText keeps soft breaks and comment offsets in a single coordinate system.
  insertBlocks(doc, [paragraph(line.text.includes("\n") ? { ...line, text: "" } : line)], {}, origin);
  if (line.text.includes("\n")) editLine(doc, line.id, line.text);
  if (line.styles?.length) styleLine(doc, line.id, line.styles);
}
export function addLine(doc: Y.Doc, text: string) {
  const id = uuid();
  insertLine(doc, markdownLine(text, id), "person");
  return id;
}
export function removeLine(doc: Y.Doc, id: string) {
  deleteBlocks(doc, id, undefined, "person");
}
