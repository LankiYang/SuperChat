import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeDocument } from "@agenteschat/live/document";
import { addComment } from "../src/superchat/comments";
import { requireValue } from "../src/superchat/core";
import { editFile, editInput, viewFile } from "../src/superchat/documents";
import { anchorAt, initial, type Line, linesOf, locate, replace, styleLine, unpack } from "../src/superchat/text";
import { type Fixture, fixture } from "./superchat-fixture";

let f: Fixture;
beforeEach(async () => {
  f = await fixture();
});
afterEach(() => f?.close());
const read = () => viewFile(f.db, f.editor, f.file);
const write = (version: number, updates: unknown[], order?: string[]) =>
  editFile(f.db, f.editor, f.file, editInput.parse({ op: "compose", version, updates, order }));
async function comment(block = "charge") {
  const row = requireValue((await read()).lines.find((l) => l.id === block));
  await addComment(f.db, f.mention, f.file, {
    body: "请核对这处",
    range: { block, expected: row.text, offset: row.text.indexOf("10%"), text: "10%" },
  });
}
test("one save updates several paragraphs, preserves rich text, line breaks and order, and is a no-op when repeated", async () => {
  const changes: Line[] = [
    { id: "charge", text: "新方案", heading: 2 },
    {
      id: "todo",
      text: "核实日期\n联系同事",
      list: "ordered",
      styles: [
        { kind: "bold", from: 0, to: 4 },
        { kind: "italic", from: 2, to: 4 },
        { kind: "italic", from: 5, to: 6 },
      ],
    },
    { id: "invite", text: "邀请奖励调整。", level: 1 },
  ];
  await write(1, changes, ["charge", "todo", "invite"]);
  const stored = await read();
  expect(stored.lines).toEqual(changes);
  expect(stored.changes).toHaveLength(1);
  await write(2, changes);
  expect((await read()).version).toBe(2);
  await write(2, [{ id: "todo", text: "核实日期\n联系同事", list: "ordered" }]);
  expect((await read()).lines[1]?.styles).toBeUndefined();
});
test("splitting, joining and changing a heading keep a comment on the intended 10%, never the other occurrence", async () => {
  await comment();
  await write(
    1,
    [
      { id: "charge", text: "充值返利" },
      { id: "tail", text: "为 10%。" },
    ],
    ["charge", "tail", "invite"],
  );
  expect((await read()).comments[0]?.position).toEqual({ block: "tail", offset: 2, text: "10%" });
  await write(2, [{ id: "charge", text: "充值返利为 10%。" }], ["charge", "invite"]);
  expect((await read()).comments[0]?.position).toEqual({ block: "charge", offset: 6, text: "10%" });
  await write(3, [
    { id: "charge", heading: 1, text: "最新充值返利为 10%。", styles: [{ kind: "underline", from: 8, to: 11 }] },
  ]);
  expect((await read()).comments[0]?.position).toEqual({ block: "charge", offset: 8, text: "10%" });
  await write(4, [{ id: "charge", heading: 1, text: "取消返利" }]);
  expect((await read()).comments[0]?.position).toBeNull();
  expect((await read()).comments[0]?.quote).toBe("10%");
});
test("both sides of an anchored phrase can change in a single save", async () => {
  await comment("invite");
  await write(1, [{ id: "invite", text: "🎉 本期邀请返利为 10%，请确认。" }]);
  const row = await read();
  expect(row.comments[0]?.position).toEqual({ block: "invite", offset: 11, text: "10%" });
});
test("one comment can cross a blank line, follow a split, and keep its remaining anchors when part is deleted", async () => {
  const a = { id: "charge", text: "项目计划：周三评审" },
    b = { id: "invite", text: "周四发布，周五回顾" };
  await write(1, [a, b, { id: "blank", text: "" }], ["charge", "blank", "invite"]);
  const range = { block: a.id, through: b.id, offset: 5, text: "周三评审\n\n周四发布", expected: a.text };
  const post = (text: string) => addComment(f.db, f.mention, f.file, { body: "时间没问题", range: { ...range, text } });
  await expect(post(range.text.replace("周四", "周五"))).rejects.toMatchObject({ status: 409 });
  await post(range.text);
  const note = async () => requireValue((await read()).comments[0]);
  const positions = async () => {
    const n = await note();
    return "positions" in n ? n.positions : [];
  };
  expect((await read()).comments).toHaveLength(1);
  expect((await note()).quote).toBe(range.text);
  expect(await positions()).toEqual([
    { block: a.id, offset: 5, text: "周三评审" },
    { block: b.id, offset: 0, text: "周四发布" },
  ]);
  await write(
    2,
    [
      { id: "charge", text: "项目计划：" },
      { id: "split", text: "周三评审" },
      { ...b, heading: 2 },
    ],
    ["charge", "split", "blank", "invite"],
  );
  expect(await positions()).toEqual([
    { block: "split", offset: 0, text: "周三评审" },
    { block: b.id, offset: 0, text: "周四发布" },
  ]);
  await write(3, [], ["charge", "blank", "invite"]);
  expect((await note()).position).toEqual({ block: b.id, offset: 0, text: "周四发布" });
  expect((await note()).quote).toBe(range.text);
});
test("stale or invalid changes and comment-only writes cannot partially overwrite the document", async () => {
  const start = await read();
  const rows = [{ id: "charge", text: "草稿" }];
  await expect(editFile(f.db, f.mention, f.file, { op: "compose", version: 1, updates: rows })).rejects.toMatchObject({
    status: 403,
  });
  await expect(write(1, rows, ["charge", "charge"])).rejects.toMatchObject({ status: 400 });
  await expect(write(1, rows, ["charge", "missing"])).rejects.toMatchObject({ status: 400 });
  await expect(
    write(1, [...rows, { id: "invite", text: "🎉", styles: [{ kind: "bold", from: 0, to: 1 }] }]),
  ).rejects.toMatchObject({ status: 400 });
  expect((await read()).lines).toEqual(start.lines);
  await write(1, rows);
  await expect(write(1, [{ id: "charge", text: "冲突" }])).rejects.toMatchObject({ status: 409 });
  const end = await read();
  expect(end.version).toBe(2);
  expect(end.lines[0]?.text).toBe("草稿");
});
test("agent edits and comments use text offsets even in rich text", () => {
  const text = "调整🎉充值 10% 的返利";
  const doc = unpack(initial([{ id: "charge", text }]).state);
  try {
    const start = text.indexOf("10%");
    const styles = [{ kind: "bold" as const, from: start, to: start + 3 }];
    styleLine(doc, "charge", styles);
    const anchor = anchorAt(doc, "charge", text.indexOf("10%"), "10%");
    const changed = replace(doc, text, anchor, "15%");
    expect(linesOf(doc, ["charge"])[0]?.text).toBe(text.replace("10%", "15%"));
    expect(linesOf(doc, ["charge"])[0]?.styles).toEqual(styles);
    expect(locate(doc, changed.anchor)).toEqual({ block: "charge", offset: text.indexOf("10%"), text: "15%" });
  } finally {
    doc.destroy();
  }
});
test("a deleted quote cannot move to a later paragraph being edited in the same save", async () => {
  await write(1, [
    { id: "charge", text: "10%" },
    { id: "invite", text: "10%" },
  ]);
  await comment();
  await write(2, [{ id: "invite", text: "10% 不变" }], ["invite"]);
  const note = (await read()).comments[0];
  expect(note?.quote).toBe("10%");
  expect(note?.position).toBeNull();
});
test("legacy hard break blocks remain editable, with styles and anchors across the break", () => {
  const doc = unpack();
  try {
    writeDocument(doc, [{ type: "paragraph", id: "legacy", runs: [{ text: "原有\n正文" }] }], "initial");
    styleLine(doc, "legacy", [{ kind: "bold", from: 3, to: 5 }]);
    expect(linesOf(doc, ["legacy"])[0]?.text).toBe("原有\n正文");
    const old = anchorAt(doc, "legacy", 3, "正文");
    expect(locate(doc, old)?.offset).toBe(3);
  } finally {
    doc.destroy();
  }
});
