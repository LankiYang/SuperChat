import type { schema as t } from "@agenteschat/db";
import { readWorkbook, writeXlsx } from "@agenteschat/engine";
import {
  addSheet,
  colIds,
  colName,
  formatA1,
  type GridBook,
  type GridConfig,
  type GridSheet,
  gridKey,
  gridTarget,
  isDateFormat,
  parseA1,
  rowIds,
  SheetEngine,
  SheetError,
  type SuperFileKind,
  serialDate,
  setValues,
  sheetIds,
  sheetLocale,
  sheetToData,
  spreadsheetFromData,
  spreadsheetToData,
  validateSpreadsheet,
  type WorkbookData,
} from "@agenteschat/live/spreadsheet";
import type { Doc } from "yjs";
import { z } from "zod";
import { Problem, requireValue } from "./core";
import { pack, unpack } from "./text";

export const locale = sheetLocale("zh-CN");
export const gridOrigin = { kind: "local" as const };
export const gridUpload = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/\.(xlsx|xls|ods|tsv|csv)$/iu),
  data: z
    .string()
    .min(4)
    .max(1880000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export const bounds = { sheets: 16, rows: 5000, cols: 100, cells: 35000, chars: 10000 };
export const gridDate = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
export function gridInvalid(message: string): never {
  throw new Problem(400, message, "tool");
}
export function gridError(e: unknown): never {
  if (e instanceof Problem) throw e;
  if (e instanceof SheetError) {
    if (e.reason === "formula") gridInvalid("公式格式有误，请检查单元格地址、函数名和括号");
    if (e.reason === "limit") gridInvalid("工作簿超过容量限制，请拆分后再试");
    gridInvalid("请核对工作表名称、单元格范围和输入值");
  }
  throw e;
}
export function config(doc: Doc, id: string): GridConfig {
  return doc.getMap<GridConfig>("sc-grid").get(id) ?? { fields: {} };
}
export function configure(doc: Doc, id: string, value: GridConfig) {
  // Clear any undefined optional properties and detach from the caller.
  doc.getMap<GridConfig>("sc-grid").set(id, JSON.parse(JSON.stringify(value)));
}
function validateInput(data: WorkbookData) {
  if (
    !data.sheets.length ||
    data.sheets.length > bounds.sheets ||
    data.sheets.reduce((n, s) => n + s.cells.length, 0) > bounds.cells
  )
    gridInvalid("请保留 1 至 16 张工作表，非空单元格不超过 35000 个");
  for (const s of data.sheets) {
    if (s.rows > bounds.rows || s.cols > bounds.cols || s.cells.some((c) => c.r >= bounds.rows || c.c >= bounds.cols))
      gridInvalid("表格最多 5000 行、100 列，请先删去远处的空白区或拆分文件");
    if (
      s.cells.some((c) =>
        [c.v, c.f, c.t].some((v) => typeof v === "string" && (v.length > bounds.chars || v.includes("\u0000"))),
      )
    )
      gridInvalid("单元格内容无效或超过一万字");
    if (s.merges?.length) gridInvalid("文件包含合并单元格，请先取消合并再导入，以免覆盖原数据");
  }
}
export function validateBook(doc: Doc) {
  const ids = sheetIds(doc);
  if (
    ids.length > bounds.sheets ||
    ids.some((id) => rowIds(doc, id).length > bounds.rows || colIds(doc, id).length > bounds.cols)
  )
    gridInvalid("请将每张工作表控制在 5000 行、100 列以内，最多 16 张工作表");
  if (validateSpreadsheet(doc).length) gridInvalid("表格内容无法保存，请核对格式");
}
function isoDate(n: number) {
  const v = serialDate(n);
  return [v.year, String(v.month).padStart(2, "0"), String(v.day).padStart(2, "0")].join("-");
}
export function gridBook(doc: Doc): GridBook {
  const engine = new SheetEngine(doc, { locale });
  try {
    const sheets = sheetIds(doc).map((id): GridSheet => {
      const s = sheetToData(doc, id, engine);
      const rows = rowIds(doc, id),
        cols = colIds(doc, id);
      const cfg = config(doc, id);
      const sheet: GridSheet = { id, name: s.name, rows, cols, cells: {}, width: 1, height: 1, ...cfg };
      const links: { key: string; id: string }[] = [];
      for (const c of s.cells) {
        const key = formatA1(c.r, c.c);
        const raw = c.f !== undefined ? `=${c.f}` : String(c.v ?? c.e ?? "");
        const field = c.r ? cfg.fields[colName(c.c)] : undefined;
        const numeric = typeof c.v === "number" ? c.v : undefined;
        const date =
          numeric !== undefined &&
          isDateFormat(c.s?.nf) &&
          numeric >= 1 &&
          numeric < 2958466 &&
          Number.isInteger(numeric) &&
          !/h|s/i.test(c.s?.nf ?? "")
            ? isoDate(numeric)
            : undefined;
        const input = c.f ? `=${c.f}` : (date ?? (typeof c.v === "string" && /^[='\\]/u.test(c.v) ? `'${c.v}` : raw));
        const text = date ?? c.t ?? String(c.v ?? c.e ?? "");
        const highlighted =
          numeric !== undefined &&
          ((field?.above !== undefined && numeric > field.above) ||
            (field?.below !== undefined && numeric < field.below));
        sheet.cells[key] = {
          text,
          input,
          number: numeric,
          error: c.e,
          bold: c.s?.b ? true : undefined,
          highlighted: highlighted || undefined,
        };
        if (raw && field?.type === "relation") links.push({ key, id: raw });
        if (input || c.e) {
          sheet.width = Math.max(sheet.width, c.c + 1);
          sheet.height = Math.max(sheet.height, c.r + 1);
        }
      }
      const index = new Map(rows.map((id, i) => [id, i]));
      for (const link of links) {
        const row = index.get(link.id),
          cell = sheet.cells[link.key];
        if (cell) cell.text = row ? sheet.cells[`A${row + 1}`]?.text || "未命名记录" : "原记录已移除";
      }
      return sheet;
    });
    if (sheets.reduce((n, s) => n + Object.keys(s.cells).length, 0) > bounds.cells)
      gridInvalid("工作簿最多 35000 个有内容的单元格");
    return { sheets, today: gridDate() };
  } finally {
    engine.destroy();
  }
}
export function gridExcerpt(book: GridBook) {
  return book.sheets
    .map(
      (s) =>
        s.name +
        " " +
        Object.values(s.cells)
          .slice(0, 16)
          .map((c) => c.text.slice(0, 45))
          .join(" "),
    )
    .join("\n")
    .slice(0, 500);
}
export async function initialBook(
  kind: Exclude<SuperFileKind, "document">,
  sample = false,
  upload?: z.infer<typeof gridUpload>,
) {
  const doc = unpack();
  try {
    if (upload) {
      if (kind !== "sheet") gridInvalid("外部文件请导入电子表格");
      let data: WorkbookData;
      try {
        data = await readWorkbook(Buffer.from(upload.data, "base64"), upload.name);
      } catch {
        gridInvalid("无法读取这份表格，请检查是否加密或损坏，并重新选择原始文件");
      }
      validateInput(data);
      spreadsheetFromData(doc, data, { kind: "system" });
      validateBook(doc);
      const mapped = gridBook(doc);
      for (const [i, s] of data.sheets.entries()) {
        const tab = requireValue(mapped.sheets[i]);
        if (s.cells.some((c) => c.f && !tab.cells[formatA1(c.r, c.c)]?.input.startsWith("=")))
          gridInvalid("文件包含无法保留的公式，请先转换这些公式再导入");
      }
      return { ...pack(doc), excerpt: gridExcerpt(mapped) };
    }
    const id = addSheet(doc, kind === "base" ? "事项" : sample ? "销售明细" : "工作表1", gridOrigin);
    const at = { sheet: id, row: 0, col: 0 };
    if (kind === "base") {
      const cfg: GridConfig = {
        fields: {
          A: { type: "text" },
          B: { type: "person" },
          C: { type: "select", options: ["待开始", "进行中", "已完成"] },
          D: { type: "date" },
          E: { type: "relation" },
        },
        board: { name: "按状态", groupBy: "C", filters: [] },
      };
      configure(doc, id, cfg);
      const today = gridDate();
      const rows = [["事项", "负责人", "状态", "截止日期", "关联事项"]];
      if (sample)
        rows.push(
          ["确认需求", "陈明", "已完成", today],
          ["完善原型", "李四", "进行中", today],
          ["安排验收", "陈明", "待开始", today],
        );
      setValues(
        doc,
        at,
        rows.map((r) => r.map((v) => `'${v}`)),
        locale,
        gridOrigin,
      );
      if (sample)
        setValues(
          doc,
          { ...at, row: 2, col: 4 },
          [[`'${rowIds(doc, id)[1]}`], [`'${rowIds(doc, id)[2]}`]],
          locale,
          gridOrigin,
        );
    } else if (sample) {
      const today = gridDate();
      setValues(
        doc,
        at,
        [
          ["区域", "产品", "数量", "单价", "销售额", "订单日期"],
          ["华东", "专业版", 12, 320, "=C2*D2", today],
          ["华南", "团队版", 8, 680, "=C3*D3", today],
          ["华东", "团队版", 6, 680, "=C4*D4", today],
          ["华北", "专业版", 9, 320, "=C5*D5", today],
          ["华南", "专业版", 5, 320, "=C6*D6", today],
        ],
        locale,
        gridOrigin,
      );
      configure(doc, id, {
        fields: {
          C: { type: "number" },
          D: { type: "number" },
          E: { type: "number", above: 4000 },
          F: { type: "date" },
        },
      });
    }
    return { ...pack(doc), excerpt: gridExcerpt(gridBook(doc)) };
  } catch (e) {
    gridError(e);
  } finally {
    doc.destroy();
  }
}
export function exportBook(state: string) {
  const doc = unpack(state);
  const engine = new SheetEngine(doc, { locale });
  try {
    const book = gridBook(doc);
    const data = spreadsheetToData(doc, engine);
    for (const [i, sheet] of data.sheets.entries()) {
      const view = requireValue(book.sheets[i]);
      for (const c of sheet.cells)
        if (c.r && view.fields[colName(c.c)]?.type === "relation") {
          const label = view.cells[formatA1(c.r, c.c)]?.text ?? "";
          c.v = label;
          c.t = label;
        }
    }
    return writeXlsx(data);
  } finally {
    engine.destroy();
    doc.destroy();
  }
}
export function gridAnchor(book: GridBook, sheet: string, address: string, expected?: string): t.ScAnchor {
  const s = book.sheets.find((tab) => tab.name === sheet);
  const loc = parseA1(address);
  if (!s || !loc) gridInvalid("工作表或单元格地址无效");
  const block = gridKey(s, loc.row, loc.col);
  const text = s.cells[formatA1(loc.row, loc.col)]?.text ?? "";
  if (!block || (expected !== undefined && text !== expected))
    throw new Problem(409, "单元格已修改，请重新选择", "conflict");
  return { block, text: text || address, start: {}, end: {} };
}
export function gridPosition(book: GridBook, anchor?: t.ScAnchor | null) {
  if (!anchor) return null;
  const loc = gridTarget(book, anchor.block);
  if (!loc) return null;
  return { block: anchor.block, offset: 0, text: loc.sheet.cells[loc.cell]?.text || loc.cell };
}
