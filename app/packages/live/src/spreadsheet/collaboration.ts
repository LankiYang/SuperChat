/** Typed presentation of a workbook. Cells keep their source coordinates in every view. */
import { colName, formatA1 } from "./a1";
export type SuperFileKind = "document" | "sheet" | "base";
export type GridFieldType = "text" | "number" | "date" | "select" | "person" | "relation";
export type GridField = {
  type: GridFieldType;
  options?: string[];
  above?: number;
  below?: number;
};
export type GridChart = { title: string; range: string; type: "bar" | "line" };
export type GridFilter = {
  column: string;
  op: "eq" | "neq" | "contains" | "gte" | "lte" | "week" | "month";
  value?: string;
};
export type GridBoard = { name: string; groupBy: string; filters: GridFilter[] };
export type GridConfig = { fields: Record<string, GridField>; chart?: GridChart; board?: GridBoard };
export type GridCell = {
  input: string;
  text: string;
  number?: number;
  error?: string;
  bold?: boolean;
  highlighted?: boolean;
};
export type GridSheet = GridConfig & {
  id: string;
  name: string;
  rows: string[];
  cols: string[];
  height: number;
  width: number;
  cells: Record<string, GridCell>;
};
export type GridBook = { sheets: GridSheet[]; today: string };
export type GridDiff = { sheet: string; cell: string; before: string; after: string };
export type GridPreview = {
  base: number;
  sheet: string;
  cell: string;
  summary: string;
  changes: GridDiff[];
  board?: boolean;
  chart?: boolean;
};
export function gridKey(s: GridSheet, row: number, col: number) {
  const r = s.rows[row],
    c = s.cols[col];
  return r && c ? `g_${s.id}_${r}_${c}` : "";
}
export function gridTarget(book: GridBook, key?: string) {
  const [prefix, id, r, c] = key?.split("_") ?? [];
  if (prefix !== "g" || !id || !r || !c) return;
  const sheet = book.sheets.find((s) => s.id === id);
  if (!sheet) return;
  const row = sheet.rows.indexOf(r),
    col = sheet.cols.indexOf(c);
  if (row < 0 || col < 0) return;
  return { sheet, row, col, cell: formatA1(row, col) };
}
export function gridPeriod(date: string, period: "week" | "month") {
  const day = new Date(`${date}T00:00:00Z`);
  const from = new Date(day);
  if (period === "week") from.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  else from.setUTCDate(1);
  const through = new Date(from);
  if (period === "week") through.setUTCDate(from.getUTCDate() + 6);
  else through.setUTCMonth(from.getUTCMonth() + 1, 0);
  return [from.toISOString().slice(0, 10), through.toISOString().slice(0, 10)] as const;
}
export function gridRows(sheet: GridSheet) {
  const rows = new Set<number>();
  for (const [cell, v] of Object.entries(sheet.cells)) {
    if (!v.input) continue;
    const r = Number(cell.replace(/^[A-Z]+/u, "")) - 1;
    if (r > 0) rows.add(r);
  }
  return [...rows].sort((a, b) => a - b);
}
export function gridCompare(cell: GridCell | undefined, filter: GridFilter, today: string) {
  const text = cell?.text ?? "",
    arg = filter.value ?? "";
  switch (filter.op) {
    case "eq":
      return text === arg;
    case "neq":
      return text !== arg;
    case "contains":
      return text.toLowerCase().includes(arg.toLowerCase());
    case "month":
    case "week": {
      const [a, b] = gridPeriod(today, filter.op);
      return text >= a && text <= b;
    }
    case "gte":
    case "lte": {
      if (!text) return false;
      const numeric = typeof cell?.number === "number" && Number.isFinite(Number(arg));
      const order = numeric ? (cell?.number ?? 0) - Number(arg) : text.localeCompare(arg);
      return filter.op === "gte" ? order >= 0 : order <= 0;
    }
  }
}
export function boardRows(sheet: GridSheet, board: GridBoard, today: string) {
  return gridRows(sheet).filter((row) =>
    board.filters.every((f) => gridCompare(sheet.cells[f.column + (row + 1)], f, today)),
  );
}
export function gridColumn(sheet: GridSheet, column: string) {
  const key = column.trim();
  const matches = Array.from({ length: sheet.width }, (_, i) => colName(i)).filter(
    (c) => sheet.cells[`${c}1`]?.text === key,
  );
  if (matches.length === 1) return matches[0];
  if (/^[A-Z]{1,2}$/i.test(key) && sheet.cols.slice(0, sheet.width).some((_, i) => colName(i) === key.toUpperCase()))
    return key.toUpperCase();
  return undefined;
}
