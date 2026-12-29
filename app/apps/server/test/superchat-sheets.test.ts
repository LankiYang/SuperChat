import { afterEach, beforeEach, expect, test } from "bun:test";
import { readWorkbook, writeXlsx } from "@agenteschat/engine";
import { boardRows, type GridBook, gridKey, gridTarget } from "@agenteschat/live/spreadsheet";
import { configureTool } from "../src/superchat/accounts";
import { addComment } from "../src/superchat/comments";
import { requireValue, uuid } from "../src/superchat/core";
import { createFile, editFile, fullFile, share, viewFile } from "../src/superchat/documents";
import { history, send } from "../src/superchat/messages";
import type { AgentTurn } from "../src/superchat/planner";
import { newRoom, workspace } from "../src/superchat/rooms";
import type { GridOperation } from "../src/superchat/sheet-edits";
import { unpack } from "../src/superchat/text";
import { exportBook, gridBook, initialBook } from "../src/superchat/workbook";
import { workflow } from "../src/superchat/workflow";
import { type Fixture, fixture } from "./superchat-fixture";

let f: Fixture, room: string, file: string;
const online = () => true;
const create = (kind: "sheet" | "base", title: string) =>
  f.db.transaction((tx) => createFile(tx, f.editor, { kind, title, sample: true, space: "产品", lines: [] }));
beforeEach(async () => {
  f = await fixture();
  room = await f.db.transaction((tx) =>
    newRoom(tx, f.editor, { members: [f.mention.userId, f.observer.userId], name: "销售协作" }),
  );
  file = await create("sheet", "销售台账");
  await f.db.transaction((tx) => share(tx, f.editor, file, { role: "comment", userId: f.mention.userId }));
  await configureTool(f.db, f.editor, f.official, { mode: "ask" });
});
afterEach(() => f.close());
const view = () => viewFile(f.db, f.editor, file);
const book = async () => requireValue((await view()).book);
const tab = (b: GridBook, n = 0) => requireValue(b.sheets[n]);
const edit = (version: number, change: GridOperation, extra?: { block: string; expected: string }) =>
  editFile(f.db, f.editor, file, { op: "grid", version, change, ...extra });
const write = (cell: string, value: string | number, sheet = "销售明细"): GridOperation => ({
  type: "write",
  sheet,
  edits: [{ cell, values: [[value]] }],
});
type Op = [string, Record<string, unknown>?];
function scripted(...ops: Op[]) {
  const invoked: string[] = [];
  const turn: AgentTurn = async (_a, _tool, req) => {
    const [name, input] = requireValue(ops.shift(), "unexpected inference");
    invoked.push(name);
    if (name === "answer") return { content: [{ type: "text", text: "合计 17840" }] };
    const data = JSON.parse(String(req.messages[0]?.content));
    const allowed = req.tools.map((t) => t.name);
    expect(allowed).toContain(name);
    const document =
      data.target ??
      data.recent ??
      JSON.parse(
        String(
          req.messages
            .flatMap((m) => (typeof m.content === "string" ? [] : m.content))
            .find((b) => b.type === "tool_result")?.content ?? "{}",
        ),
      ).documents?.[0]?.document;
    return {
      content: [
        {
          type: "tool_use",
          id: uuid(),
          name,
          input: { ...(!["search_documents", "submit_changes"].includes(name) ? { document } : {}), ...input },
        },
      ],
    };
  };
  const propose = Object.assign(
    async () => {
      throw Error("legacy");
    },
    { turn },
  );
  const flow = workflow(f.db, { online, selectOfficial: async () => propose });
  const issue = async (text: string, pin = true) => {
    const sent = await send(
      f.db,
      f.editor,
      { channelId: room, text: `@超信助手 ${text}`, clientId: uuid(), fileId: pin ? file : undefined },
      online,
    );
    return flow.start(f.editor, requireValue(sent.requestId));
  };
  return { flow, issue, invoked };
}
const summarize = {
  sheet: "销售明细",
  groupBy: "区域",
  amount: "销售额",
  period: "month",
  dateColumn: "订单日期",
  output: "月度汇总",
  chart: "bar",
};
const change = { sheet: "销售明细", edits: [{ cell: "C2", values: [[17], [11]] }] };
test("sales formulas recalculate and exports reimport with A1 formulas, dates, styles and permissions", async () => {
  const first = tab(await book());
  expect(first.cells.E2).toMatchObject({ number: 3840, input: "=C2*D2" });
  expect(first.cells.E3?.highlighted).toBeTrue();
  expect((await view()).kind).toBe("sheet");
  await edit(1, write("C2", 17));
  const changed = await view();
  expect(tab(requireValue(changed.book)).cells.E2?.number).toBe(5440);
  const bytes = exportBook((await fullFile(f.db, f.editor, file)).state);
  const raw = await readWorkbook(bytes, "sales.xlsx");
  expect(raw.sheets[0]?.cells.find((v) => v.r === 1 && v.c === 4)?.f).toBe("C2*D2");
  const copy = await f.db.transaction((tx) =>
    createFile(tx, f.editor, {
      kind: "sheet",
      title: "副本",
      space: "我的文档",
      lines: [],
      upload: { name: "sales.xlsx", data: Buffer.from(bytes).toString("base64") },
    }),
  );
  const read = tab(requireValue((await viewFile(f.db, f.editor, copy)).book));
  expect(read.cells.E2).toMatchObject({ number: 5440, input: "=C2*D2" });
  expect(read.cells.F2?.text).toBe(first.cells.F2?.text);
  await expect(viewFile(f.db, f.mention, copy)).rejects.toMatchObject({ status: 403 });
  await expect(
    editFile(f.db, f.mention, file, { op: "grid", version: 2, change: write("C2", 5) }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(editFile(f.db, f.editor, file, { op: "insert", text: "wrong type" })).rejects.toMatchObject({
    status: 400,
  });
});
test("validation, malformed formulas and invalid wide paste leave earlier cells untouched, including on import", async () => {
  await expect(
    edit(1, {
      type: "write",
      sheet: "销售明细",
      edits: [
        { cell: "D2", values: [[190]] },
        { cell: "C3", values: [["未知"]] },
      ],
    }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(edit(1, write("E2", "=SUM("))).rejects.toMatchObject({ status: 400 });
  await expect(edit(1, write("ZZ80", "禁止"))).rejects.toMatchObject({ status: 400 });
  expect((await view()).version).toBe(1);
  expect(tab(await book()).cells.D2?.number).toBe(320);
  const csv = Buffer.from("编号,金额,备注\n华东,3,=1+2\n").toString("base64");
  const data = await initialBook("sheet", false, { name: "文件.csv", data: csv });
  const doc = unpack(data.state);
  try {
    const csvCell = tab(gridBook(doc)).cells.C2;
    expect(csvCell?.text).toBe("=1+2");
    expect(csvCell?.input.startsWith("=")).toBeFalse();
  } finally {
    doc.destroy();
  }
  const invalid = writeXlsx({
    sheets: [
      { name: "合并", rows: 2, cols: 2, cells: [{ r: 0, c: 0, v: "值" }], merges: [{ r1: 0, c1: 0, r2: 0, c2: 1 }] },
    ],
  });
  await expect(
    initialBook("sheet", false, { name: "merge.xlsx", data: Buffer.from(invalid).toString("base64") }),
  ).rejects.toMatchObject({ status: 400 });
});
test("concurrent single-cell writers merge disjoint updates and reject stale same-cell and multi-cell updates", async () => {
  const first = tab(await book());
  const c = gridKey(first, 1, 2);
  const d = gridKey(first, 1, 3);
  await edit(1, write("C2", 15));
  await edit(1, write("D2", 200), { block: d, expected: "320" });
  expect(tab(await book()).cells.E2?.number).toBe(3000);
  await expect(edit(1, write("C2", 55), { block: c, expected: "12" })).rejects.toMatchObject({ status: 409 });
  await expect(edit(1, { type: "write", ...change }, { block: c, expected: "15" })).rejects.toMatchObject({
    status: 409,
  });
  await expect(edit(1, write("C2", 55), { block: d, expected: "200" })).rejects.toMatchObject({ status: 409 });
  expect((await view()).version).toBe(3);
});
test("cell discussion follows formula recalculation and sheet rename, blocked after loss of access", async () => {
  const s = tab(await book());
  const note = await addComment(f.db, f.mention, file, {
    body: "请确认",
    recipientId: f.editor.userId,
    range: { block: gridKey(s, 1, 4), offset: 0, text: "3840", expected: "3840" },
  });
  await edit(1, write("C2", 25));
  await edit(2, { type: "rename", sheet: s.name, name: "新明细" });
  const v = await view();
  const current = v.comments.find((c) => c.id === note.id);
  expect(current?.quote).toBe("3840");
  expect(current?.position?.text).toBe("8000");
  expect(gridTarget(requireValue(v.book), current?.position?.block)).toMatchObject({
    cell: "E2",
    sheet: { name: "新明细" },
  });
  await f.db.transaction((tx) => share(tx, f.editor, file, { userId: f.mention.userId, role: "none" }));
  await expect(addComment(f.db, f.mention, file, { body: "回复", parentId: note.id })).rejects.toMatchObject({
    status: 403,
  });
});
test("agent finds sales ledger, reviews a computed breakdown, writes one version, notifies once, undo is a new version", async () => {
  const bot = scripted(
    ["search_documents", { query: "销售台账" }],
    ["read_sheet"],
    ["summarize_sheet", summarize],
    ["submit_changes", { cell: "B2", note: "核对华东金额" }],
  );
  const r = await bot.issue("查找销售数据，按区域汇总本月销售额，生成图表，在华东金额上评论 @李四 请核对", false);
  expect(r.status).toBe("pending");
  expect(r.plan.grid?.summary).toContain("生成图表");
  expect(r.plan.grid?.changes.find((c) => c.cell === "B2")?.after).toContain("7920");
  expect((await book()).sheets).toHaveLength(1);
  const pending = JSON.stringify(await history(f.db, f.editor, room));
  expect(pending).not.toContain("gridState");
  expect(pending).not.toContain(requireValue(r.plan.gridState?.next).slice(0, 400));
  expect(JSON.stringify(await history(f.db, f.mention, room))).not.toContain("7920");
  const approved = await bot.flow.decide(f.editor, r.id, { op: "approve", revision: r.revision });
  expect(approved.status).toBe("done");
  await bot.flow.decide(f.editor, r.id, { op: "approve", revision: r.revision });
  expect(bot.invoked).toHaveLength(4);
  const result = await view();
  expect(result.version).toBe(2);
  const b = requireValue(result.book),
    out = tab(b, 1);
  expect(tab(b).cells.E2?.input).toBe("=C2*D2");
  expect(out.cells.B2?.number).toBe(7920);
  expect(out.cells.B3?.number).toBe(7040);
  expect(out.cells.B4?.number).toBe(2880);
  expect(out.chart?.range).toBe("A1:B4");
  expect(gridTarget(b, result.comments[0]?.position?.block)?.cell).toBe("B2");
  expect((await workspace(f.db, f.mention, online)).inbox).toHaveLength(1);
  expect(JSON.stringify(await history(f.db, f.observer, room))).not.toContain("7920");
  await bot.flow.decide(f.editor, r.id, { op: "revert", revision: approved.revision });
  const undone = await view();
  expect(undone.version).toBe(3);
  expect(undone.book?.sheets).toHaveLength(1);
  expect(undone.comments[0]?.position).toBeNull();
  expect((await workspace(f.db, f.mention, online)).inbox).toHaveLength(1);
});
test("read-only assistant can group and calculate without proposing writes", async () => {
  await configureTool(f.db, f.editor, f.official, { readOnly: true });
  const bot = scripted(["read_sheet"], ["summarize_sheet", summarize], ["answer"]);
  const r = await bot.issue("只分析这份销售表");
  expect(r.plan.answer).toContain("17840");
  expect(r.plan.grid).toBeUndefined();
  expect((await view()).version).toBe(1);
});
test("a stale approval and revoked assistant cannot change a spreadsheet", async () => {
  const request = () => scripted(["read_sheet"], ["draft_sheet", change], ["submit_changes"]);
  const bot = request(),
    pending = await bot.issue("改前两笔数量为 17、11");
  expect(pending.status).toBe("pending");
  await edit(1, write("C2", 20));
  const old = await bot.flow.decide(f.editor, pending.id, { op: "approve", revision: pending.revision });
  expect(old.status).toBe("conflict");
  const other = request(),
    p = await other.issue("把前两笔数量改成 17、11");
  await configureTool(f.db, f.editor, f.official, { readOnly: true });
  const stopped = await other.flow.decide(f.editor, p.id, { op: "approve", revision: p.revision });
  expect(stopped.status).toBe("blocked");
  expect(tab(await book()).cells.C2?.number).toBe(20);
  expect((await view()).version).toBe(2);
});
test("agent corrects an attempted formula overwrite and an unread write before saving multiple cells", async () => {
  await configureTool(f.db, f.editor, f.official, { mode: "auto" });
  const bad = { sheet: "销售明细", edits: [{ cell: "E2", values: [[12]] }] };
  const bot = scripted(
    ["read_sheet", { range: "A1:E2" }],
    ["draft_sheet", bad],
    ["draft_sheet", change],
    ["read_sheet"],
    ["draft_sheet", change],
    ["submit_changes"],
  );
  const r = await bot.issue("改两笔数量，保留原公式");
  expect(r.status).toBe("done");
  expect(r.plan.steps?.filter((v) => v.includes("校验未通过"))).toHaveLength(2);
  const v = await view();
  expect(v.version).toBe(2);
  const s = tab(requireValue(v.book));
  expect(s.cells.E2).toMatchObject({ input: "=C2*D2", number: 5440 });
  expect(s.cells.E3?.number).toBe(7480);
});
test("a filtered board uses live typed records and stable relations in either view", async () => {
  file = await create("base", "迭代事项");
  await configureTool(f.db, f.editor, f.official, { mode: "auto" });
  const bot = scripted(
    ["read_sheet"],
    [
      "draft_board",
      {
        sheet: "事项",
        name: "本周待办",
        groupBy: "负责人",
        filters: [
          { column: "截止日期", op: "week" },
          { column: "状态", op: "neq", value: "已完成" },
        ],
      },
    ],
    ["submit_changes"],
  );
  const r = await bot.issue("按负责人分组创建本周到期且未完成的看板");
  expect(r.status).toBe("done");
  let b = await book(),
    s = tab(b);
  expect(s.board?.groupBy).toBe("B");
  expect(boardRows(s, requireValue(s.board), b.today)).toEqual([2, 3]);
  await edit(2, write("B3", "陈明", "事项"));
  await edit(3, write("A2", "需求已确认", "事项"));
  await edit(4, write("C3", "已完成", "事项"));
  b = await book();
  s = tab(b);
  expect(s.cells.B3?.text).toBe("陈明");
  expect(s.cells.E3?.text).toBe("需求已确认");
  expect(boardRows(s, requireValue(s.board), b.today)).toEqual([3]);
  await expect(edit(5, write("D4", "2026-02-30", "事项"))).rejects.toMatchObject({ status: 400 });
  await expect(edit(5, write("E4", "找不到的记录", "事项"))).rejects.toMatchObject({ status: 400 });
  await expect(edit(5, write("C4", "任意状态", "事项"))).rejects.toMatchObject({ status: 400 });
  await edit(5, { type: "field", sheet: "事项", name: "工作量", column: "F", field: { type: "number", above: 5 } });
  await edit(6, write("F2", 10, "事项"));
  expect(tab(await book()).cells.F2?.highlighted).toBeTrue();
  expect(tab(await book()).fields.F?.type).toBe("number");
});

test("a model can recover a premature submit and a text-only draft confirmation without a duplicate write", async () => {
  await configureTool(f.db, f.editor, f.official, { mode: "auto" });
  const bot = scripted(["submit_changes"], ["read_sheet"], ["draft_sheet", change], ["answer"], ["submit_changes"]);
  const r = await bot.issue("把 C2 改成 17，C3 改成 11");
  expect(r.status).toBe("done");
  expect(r.plan.run?.turns).toBe(5);
  expect(r.plan.steps).toContain("工具校验未通过，正在修正");
  expect(r.plan.steps).toContain("草稿未提交，正在重新核对");
  expect((await view()).version).toBe(2);
  expect(tab(await book()).cells.E3?.number).toBe(7480);
  const stubborn = scripted(
    ["read_sheet"],
    ["draft_sheet", { ...change, edits: [{ cell: "C2", values: [[23]] }] }],
    ["answer"],
    ["answer"],
  );
  const failed = await stubborn.issue("把 C2 改为 23");
  expect(failed.status).toBe("nothing");
  expect(failed.plan.answer).toBeUndefined();
  expect(tab(await book()).cells.C2?.number).toBe(17);
  expect((await view()).version).toBe(2);
});

test("protected source can produce a live summary, but direct changes are rejected even in automatic mode", async () => {
  await configureTool(f.db, f.editor, f.official, { mode: "auto" });
  const bot = scripted(["read_sheet"], ["draft_sheet", change], ["summarize_sheet", summarize], ["submit_changes"]);
  const r = await bot.issue("不要改原表，按区域汇总本月销售额，在新工作表生成图表");
  expect(r.status).toBe("done");
  expect(r.plan.steps).toContain("工具校验未通过，正在修正");
  const b = await book();
  expect(tab(b).cells.C2?.number).toBe(12);
  expect(tab(b, 1).cells.B2?.number).toBe(7920);
  expect(tab(b, 1).cells.B2?.input).toContain("SUMIFS");
  await edit(2, write("C2", 17));
  expect(tab(await book(), 1).cells.B2?.number).toBe(9520);
  const noWrite = scripted(["read_sheet"], ["summarize_sheet", { ...summarize, output: "另一个表" }], ["answer"]);
  const answer = await noWrite.issue("分析销售额，先不修改。");
  expect(answer.plan.answer).toBeDefined();
  expect(answer.plan.grid).toBeUndefined();
  expect((await book()).sheets).toHaveLength(2);
});

test("record removal checks incoming links, keeps neighbours' threads and cannot reuse the deleted record id", async () => {
  file = await create("base", "交付计划");
  const s = tab(await book());
  const remove = (row: number): GridOperation => ({
    type: "removeRecord",
    sheet: "事项",
    id: requireValue(s.rows[row]),
  });
  await expect(edit(1, remove(1))).rejects.toMatchObject({ status: 400 });
  await expect(
    edit(1, { type: "write", sheet: "事项", edits: [{ cell: "A4", values: [[null, null, null, null, null]] }] }),
  ).rejects.toMatchObject({ status: 400 });
  expect((await view()).version).toBe(1);
  await edit(1, write("E4", "", "事项"));
  const discuss = async (row: number) => {
    const text = requireValue(s.cells[`A${row + 1}`]).text;
    return addComment(f.db, f.editor, file, {
      body: "请核对",
      range: { block: gridKey(s, row, 0), offset: 0, text, expected: text },
    });
  };
  const removed = await discuss(2),
    kept = await discuss(3);
  await expect(edit(1, remove(2))).rejects.toMatchObject({ status: 409 });
  await edit(2, remove(2));
  const v = await view();
  expect(v.version).toBe(3);
  const b = requireValue(v.book);
  expect(tab(b).cells.A3?.text).toBe("安排验收");
  expect(tab(b).rows[2]).toBe(s.rows[3]);
  expect(tab(b).rows).not.toContain(s.rows[2]);
  expect(v.comments.find((n) => n.id === removed.id)?.position).toBeNull();
  expect(gridTarget(b, v.comments.find((n) => n.id === kept.id)?.position?.block)?.cell).toBe("A3");
  await expect(edit(3, remove(2))).rejects.toMatchObject({ status: 409 });
});
