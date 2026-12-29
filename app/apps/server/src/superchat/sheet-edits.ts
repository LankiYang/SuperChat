import {
  addSheet,
  boardRows,
  type CellInput,
  cleanSheetName,
  colIndexOf,
  colName,
  deleteRows,
  formatA1,
  type GridBoard,
  type GridBook,
  type GridConfig,
  type GridDiff,
  type GridField,
  type GridPreview,
  type GridSheet,
  gridColumn,
  gridRows,
  parseA1,
  parseA1Range,
  renameSheet,
  setValues,
} from "@agenteschat/live/spreadsheet";
import type { Doc } from "yjs";
import { z } from "zod";
import { Problem, requireValue } from "./core";
import {
  bounds,
  configure,
  gridAnchor,
  gridBook,
  gridError,
  gridInvalid,
  gridOrigin,
  locale,
  validateBook,
} from "./workbook";

const short = z.string().trim().min(1).max(60);
export const tabName = z.string().trim().min(1).max(31);
const fieldSchema = z.strictObject({
  type: z.enum(["number", "select", "text", "person", "date", "relation"]),
  options: z.array(short).max(80).optional(),
  above: z.number().finite().optional(),
  below: z.number().finite().optional(),
});
export const chartSchema = z.strictObject({
  title: short,
  type: z.enum(["bar", "line"]),
  range: z.string().min(1).max(30).describe("例如 A1:B5，两列，首行为表头"),
});
export const boardSchema = z.strictObject({
  name: short,
  groupBy: short.describe("分组字段名或列号"),
  filters: z
    .array(
      z.strictObject({
        column: short,
        op: z.enum(["eq", "neq", "contains", "gte", "lte", "week", "month"]),
        value: z.string().max(200).optional(),
      }),
    )
    .max(6),
});
export const cellWrite = z.strictObject({
  cell: z
    .string()
    .regex(/^[A-Za-z]{1,2}[1-9][0-9]{0,3}$/u)
    .describe("左上角地址，如 B2"),
  values: z
    .array(
      z
        .array(z.union([z.string().max(bounds.chars), z.number().finite(), z.boolean(), z.null()]))
        .min(1)
        .max(bounds.cols),
    )
    .min(1)
    .max(bounds.rows)
    .describe("二维数组，公式以 = 开头，null 清空"),
});
export const writeSchema = z.strictObject({
  type: z.literal("write"),
  sheet: tabName,
  edits: z.array(cellWrite).max(200),
  create: z.boolean().optional(),
  chart: chartSchema.optional(),
});
export const changeSchema = z.discriminatedUnion("type", [
  writeSchema,
  z.strictObject({ type: z.literal("add"), sheet: tabName }),
  z.strictObject({ type: z.literal("removeRecord"), sheet: tabName, id: z.string().min(1).max(40) }),
  z.strictObject({ type: z.literal("rename"), sheet: tabName, name: tabName }),
  z.strictObject({
    type: z.literal("field"),
    sheet: tabName,
    column: short,
    name: short,
    field: fieldSchema.nullable(),
  }),
  z.strictObject({ type: z.literal("chart"), sheet: tabName, chart: chartSchema.nullable() }),
  z.strictObject({ type: z.literal("board"), sheet: tabName, board: boardSchema }),
]);
export const gridInput = z.strictObject({
  op: z.literal("grid"),
  version: z.number().int().positive(),
  change: changeSchema,
  expected: z
    .string()
    .max(bounds.chars + 1)
    .optional(),
  block: z.string().max(40).optional(),
});
export type GridOperation = z.infer<typeof changeSchema>;
type Fill = z.infer<typeof cellWrite>;
type Guard = { seen: Set<string>; replaceFormula: boolean };
const requiredSheet = (s: GridSheet | undefined) => {
  if (!s) gridInvalid("请使用 read_sheet 返回的完整工作表名");
  return s;
};
export function findSheet(book: GridBook, name?: string) {
  return requiredSheet(name ? book.sheets.find((t) => t.name === name) : book.sheets[0]);
}
export function gridConflict(): never {
  throw new Problem(409, "表格已有新版本，请对照最新内容再操作", "conflict");
}
export function strictDay(v: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(v)) return false;
  const date = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v;
}
function typed(s: GridSheet, row: number, col: number, value: CellInput, base: boolean): CellInput {
  if (value === null || value === "") return null;
  const raw = String(value);
  if (raw.includes("\u0000")) gridInvalid("单元格包含无效字符");
  if (base && row === 0) return `'${raw}`;
  const field = row ? s.fields[colName(col)] : undefined;
  const name = s.cells[`${colName(col)}1`]?.text || colName(col);
  if (!base && raw.startsWith("=")) return raw;
  if (field?.type === "number") {
    if (typeof value === "boolean" || !raw.trim() || !Number.isFinite(Number(raw))) gridInvalid(`${name} 只接受数字`);
    return Number(raw);
  }
  if (field?.type === "date") {
    if (!strictDay(raw)) gridInvalid(`${name} 需要有效日期，如 2026-12-31`);
    if (!base) return raw;
  }
  if (field?.type === "select" && !field.options?.includes(raw))
    gridInvalid(`${name} 可选 ${(field.options ?? []).join("、")}`);
  if (field?.type === "relation") {
    const ids = gridRows(s).filter(
      (i) => i !== row && s.cells[`A${i + 1}`]?.text && (s.rows[i] === raw || s.cells[`A${i + 1}`]?.text === raw),
    );
    if (ids.length !== 1) gridInvalid("请关联另一条已存在且唯一的记录");
    return `'${s.rows[requireValue(ids[0])]}`;
  }
  return base || field ? `'${raw}` : value;
}
function checkValues(s: GridSheet, base: boolean) {
  if (base) {
    const headers = new Set<string>();
    for (let c = 0; c < s.width; c++) {
      const name = s.cells[`${colName(c)}1`]?.text.trim();
      if (!name || name.length > 60 || headers.has(name)) gridInvalid("每个字段需要唯一的名称，不能超过 60 字");
      headers.add(name);
    }
    for (const row of gridRows(s)) {
      if (!s.cells[`A${row + 1}`]?.text.trim()) gridInvalid(`第 ${row + 1} 行缺少事项名称，请先填写第一列`);
    }
  }
  for (const [key, cell] of Object.entries(s.cells)) {
    if (!cell.input) continue;
    const pos = parseA1(key);
    if (!pos?.row) continue;
    const field = s.fields[colName(pos.col)];
    if (!field) continue;
    const label = `${key} 的值不符合字段类型`;
    if (field.type === "number" && cell.number === undefined) gridInvalid(`${label}，需要数字`);
    if (field.type === "date" && !strictDay(cell.text)) gridInvalid(`${label}，需要有效日期`);
    if (field.type === "select" && !field.options?.includes(cell.text)) gridInvalid(`${label}，请先补充选项`);
    if (
      field.type === "relation" &&
      (!s.rows.includes(cell.input) ||
        !s.cells[`A${s.rows.indexOf(cell.input) + 1}`]?.input ||
        s.rows[pos.row] === cell.input)
    )
      gridInvalid(`${key} 的关联记录无效，请先解除关联`);
  }
}
function column(s: GridSheet, label: string) {
  const c = gridColumn(s, label);
  if (!c) gridInvalid(`找不到唯一字段“${label}”，请使用实际字段名称或列号`);
  return c;
}
function setBoard(s: GridSheet, b: GridBoard): GridBoard {
  const groupBy = column(s, b.groupBy);
  const filters = b.filters.map((f) => {
    const c = column(s, f.column);
    if (f.op === "week" || f.op === "month") {
      if (s.fields[c]?.type !== "date") gridInvalid("本周或本月筛选需要日期字段");
    } else if (f.value === undefined) gridInvalid("筛选缺少比较值");
    return { ...f, column: c };
  });
  return { ...b, groupBy, filters };
}
function setField(
  doc: Doc,
  s: GridSheet,
  config: GridConfig,
  c: string,
  name: string,
  field: GridField | null,
  base: boolean,
) {
  const i = colIndexOf(c);
  if (i < 0 || i >= bounds.cols || (base && i > s.width)) gridInvalid("请从相邻的空列新增字段");
  if (field?.type === "select" && (!field.options?.length || new Set(field.options).size !== field.options.length))
    gridInvalid("请填写不重复的选项");
  if (base && (!field || (!i && field.type !== "text"))) gridInvalid("第一列须保留文本名称");
  if (!base && field?.type === "relation") gridInvalid("关联记录需要多维表格");
  if (
    field?.type === "relation" &&
    s.fields[c]?.type !== "relation" &&
    gridRows(s).some((r) => s.cells[c + (r + 1)]?.input)
  )
    gridInvalid("请在空列中建立关联");
  if (
    s.fields[c]?.type === "relation" &&
    field?.type !== "relation" &&
    gridRows(s).some((r) => s.cells[c + (r + 1)]?.input)
  )
    gridInvalid("请先解除这列的关联");
  if (field) config.fields[c] = field;
  else delete config.fields[c];
  if (s.cells[`${c}1`]?.text !== name)
    setValues(doc, { sheet: s.id, row: 0, col: i }, [[`'${name}`]], locale, gridOrigin);
}
export function gridRuleLabel(field?: GridField) {
  if (!field) return "未设置";
  const type = { text: "文本", number: "数字", person: "人员", date: "日期", select: "单选", relation: "关联记录" }[
    field.type
  ];
  return [
    type,
    field.options?.join("、"),
    field.above !== undefined ? `大于 ${field.above} 高亮` : "",
    field.below !== undefined ? `小于 ${field.below} 高亮` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function write(doc: Doc, s: GridSheet, edits: Fill[], base: boolean, guard?: Guard) {
  const cells = new Set<string>();
  for (const edit of edits) {
    const at = parseA1(edit.cell);
    if (!at) gridInvalid("请提供有效的起始地址");
    if (at.row + edit.values.length > bounds.rows || edit.values.some((r) => at.col + r.length > bounds.cols))
      gridInvalid("单次写入超过表格范围");
    const values = edit.values.map((line, i) =>
      line.map((value, j) => {
        const row = at.row + i,
          col = at.col + j,
          addr = formatA1(row, col);
        if (cells.has(addr)) gridInvalid(`${addr} 被多次指定，请合并为一次写入`);
        if (base && (col >= s.width || row === 0)) gridInvalid("不可用单元格写入改变字段，请通过字段设置调整");
        const prev = s.cells[addr];
        if (guard && prev?.input && !guard.seen.has(`${s.name}!${addr}`))
          gridInvalid(`请先用 read_sheet 读取 ${s.name}!${addr} 再修改`);
        if (guard && prev?.input.startsWith("=") && !guard.replaceFormula && value !== prev.input)
          gridInvalid(`${addr} 含原有公式，请保留公式或向用户确认替换公式`);
        cells.add(addr);
        return typed(s, row, col, value, base);
      }),
    );
    if (cells.size > (guard ? 1200 : 12000)) gridInvalid("单次写入单元格较多，请拆分范围");
    setValues(doc, { sheet: s.id, row: at.row, col: at.col }, values, locale, guard ? { kind: "agent" } : gridOrigin);
  }
  return [...cells];
}
export function describeGrid(diff: GridPreview) {
  const before = diff.changes.map((v) => `${v.cell} ${v.before || "空"}`).join("\n");
  const after = diff.changes.map((v) => `${v.cell} ${v.after || "空"}`).join("\n");
  return { before: `${diff.sheet}\n${before}`.slice(0, 9200), after: `${diff.summary}\n${after}`.slice(0, 9200) };
}
export function applyGrid(doc: Doc, kind: "sheet" | "base", version: number, op: GridOperation, guard?: Guard) {
  try {
    const base = kind === "base",
      book = gridBook(doc);
    const create = op.type === "add" || (op.type === "write" && op.create);
    const changes: GridDiff[] = [];
    if (create) {
      if (base) gridInvalid("多维表格当前使用一张数据表");
      if (cleanSheetName(op.sheet) !== op.sheet) gridInvalid("工作表名称含无效字符");
      if (book.sheets.some((s) => s.name.toLowerCase() === op.sheet.toLowerCase()))
        gridInvalid("工作表名称已存在，请换一个新名称");
      addSheet(doc, op.sheet, gridOrigin);
      changes.push({ sheet: op.sheet, cell: "工作表", before: "", after: op.sheet });
    }
    const s = findSheet(create ? gridBook(doc) : book, op.sheet);
    const cfg: GridConfig = { fields: { ...s.fields }, chart: s.chart, board: s.board };
    let addresses: string[] = [],
      focus = "A1",
      sheet = s.name;
    if (op.type === "write") {
      addresses = write(doc, s, op.edits, base, guard);
      focus = addresses[0] ?? focus;
    } else if (op.type === "removeRecord") {
      if (!base || guard) gridInvalid("仅支持在多维表格中手动删除记录");
      const row = s.rows.indexOf(op.id);
      const title = s.cells[`A${row + 1}`]?.text;
      if (row <= 0 || !title) gridConflict();
      const incoming = Object.entries(s.cells).some(([key, value]) => {
        const loc = parseA1(key);
        return !!loc?.row && s.fields[colName(loc.col)]?.type === "relation" && value.input === op.id;
      });
      if (incoming) gridInvalid("仍有其他记录关联这条记录，请先解除关联");
      deleteRows(doc, s.id, row, 1, gridOrigin);
      focus = `A${Math.min(row + 1, s.height - 1)}`;
      changes.push({ sheet, cell: `第 ${row} 条记录`, before: title, after: "" });
    } else if (op.type === "rename") {
      if (cleanSheetName(op.name) !== op.name) gridInvalid("工作表名称含无效字符");
      renameSheet(doc, s.id, op.name, gridOrigin);
      sheet = op.name;
      changes.push({ sheet, cell: "工作表名称", before: s.name, after: sheet });
    } else if (op.type === "field") {
      const c = op.column.toUpperCase();
      setField(doc, s, cfg, c, op.name, op.field, base);
      focus = `${c}1`;
      changes.push({
        sheet,
        cell: focus,
        before: [s.cells[focus]?.text, gridRuleLabel(s.fields[c])].filter(Boolean).join(" · "),
        after: `${op.name} · ${gridRuleLabel(op.field ?? undefined)}`,
      });
    } else if (op.type === "board") {
      if (!base) gridInvalid("看板需要多维表格");
      cfg.board = setBoard(s, op.board);
      focus = `${cfg.board.groupBy}1`;
      const describe = (b?: GridBoard) =>
        b
          ? [
              b.name,
              `按${s.cells[`${b.groupBy}1`]?.text || b.groupBy}分组`,
              ...b.filters.map(
                (f) =>
                  (s.cells[`${f.column}1`]?.text || f.column) +
                  {
                    eq: "等于",
                    neq: "不等于",
                    contains: "包含",
                    lte: "不晚于",
                    gte: "不早于",
                    week: "在本周",
                    month: "在本月",
                  }[f.op] +
                  (f.value ?? ""),
              ),
            ].join(" · ")
          : "";
      changes.push({ sheet, cell: "看板", before: describe(s.board), after: describe(cfg.board) });
    }
    const chart = op.type === "write" || op.type === "chart" ? op.chart : undefined;
    if (chart !== undefined) {
      if (base) gridInvalid("请在电子表格中生成图表");
      if (chart) {
        const range = parseA1Range(chart.range);
        if (
          !range ||
          range.whole ||
          range.sheet ||
          range.c2 !== range.c1 + 1 ||
          range.r2 <= range.r1 ||
          range.r2 - range.r1 > 80 ||
          range.r2 >= bounds.rows ||
          range.c2 >= bounds.cols
        )
          gridInvalid("图表需要包含表头的相邻两列，最多 80 行数据，例如 A1:B5");
        if (!addresses.length) focus = formatA1(range.r1 + 1, range.c2);
      }
      cfg.chart = chart ?? undefined;
      const desc = (g?: GridConfig["chart"]) =>
        g ? `${g.title} · ${g.range} · ${g.type === "bar" ? "条形图" : "折线图"}` : "";
      changes.push({ sheet, cell: "图表", before: desc(s.chart), after: desc(cfg.chart) });
    }
    if (op.type === "field" || op.type === "board" || chart !== undefined) configure(doc, s.id, cfg);
    validateBook(doc);
    const after = gridBook(doc);
    const next = findSheet(after, sheet);
    if (base && op.type === "write" && gridRows(s).some((row) => !next.cells[`A${row + 1}`]?.input))
      gridInvalid("已有记录需要保留名称，移除整条记录请在编辑记录中确认删除");
    checkValues(next, base);
    if (chart) {
      const range = requireValue(parseA1Range(chart.range));
      let numeric = 0;
      for (let row = range.r1 + 1; row <= range.r2; row++) {
        if (typeof next.cells[formatA1(row, range.c2)]?.number === "number") numeric++;
      }
      if (!numeric) gridInvalid("图表第二列至少需要一个有效数字");
    }
    const describe = (v?: GridSheet["cells"][string]) =>
      v?.input.startsWith("=") ? `${v.input} → ${v.text}` : (v?.text ?? "");
    for (const addr of addresses) {
      const before = s.cells[addr],
        after = next.cells[addr];
      if (guard && after?.error) gridInvalid(`${addr} 返回 ${after.error}，请修正公式后再提交`);
      if (before?.input !== after?.input || before?.text !== after?.text)
        changes.push({ sheet, cell: addr, before: describe(before), after: describe(after) });
    }
    const uniqueChanges = changes.filter((x) => x.before !== x.after);
    if (!uniqueChanges.length) gridInvalid("当前内容已符合要求，无需重复写入");
    if (guard && JSON.stringify(uniqueChanges).length > 95000) gridInvalid("草稿过长，请缩小编辑范围");
    const pieces = [
      create ? "新增工作表" : "",
      addresses.length ? `更新 ${addresses.length} 格` : "",
      op.type === "rename" ? "重命名" : "",
      op.type === "removeRecord" ? "删除记录" : "",
      op.type === "field" ? "更新字段" : "",
      chart === null ? "移除图表" : chart ? "生成图表" : "",
      op.type === "board" && next.board ? `看板 · ${boardRows(next, next.board, after.today).length} 条记录` : "",
    ].filter(Boolean);
    const diff: GridPreview = {
      base: version,
      sheet,
      cell: focus,
      summary: [sheet, ...pieces].join(" · "),
      changes: uniqueChanges,
      board: op.type === "board",
      chart: !!chart,
    };
    const anchor = gridAnchor(after, sheet, focus);
    return { book: after, diff, anchor, change: { block: anchor.block, ...describeGrid(diff) } };
  } catch (e) {
    gridError(e);
  }
}
