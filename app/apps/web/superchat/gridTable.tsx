import { colName, formatA1, type GridSheet, gridKey, gridRows, parseA1 } from "@agenteschat/live/spreadsheet";
import { type KeyboardEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { session as s, useView } from "./session";
import type { Doc } from "./types";
import { B, cx, I } from "./ui";
export type SortKey = { col: number; direction: number };
type Props = {
  doc: Doc;
  tab: GridSheet;
  cell: string;
  preview: boolean;
  changed: Set<string>;
  filter: string;
  column?: string;
  sort?: SortKey;
  pick: (address: string, focus?: boolean) => void;
  edit: (address: string, initial?: string) => void;
  paste: (text: string) => void;
};
function navigate(
  e: KeyboardEvent<HTMLButtonElement>,
  cell: string,
  rows: number[],
  width: number,
  pick: Props["pick"],
  edit: Props["edit"],
  base: boolean,
) {
  if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
  const current = parseA1(cell);
  if (!current) return;
  const index = rows.indexOf(current.row);
  let row = current.row,
    col = current.col;
  switch (e.key) {
    case "ArrowRight":
      col++;
      break;
    case "ArrowLeft":
      col--;
      break;
    case "ArrowDown":
      row = rows[index + 1] ?? row + 1;
      break;
    case "ArrowUp":
      row = rows[index - 1] ?? row - 1;
      break;
    case "Home":
      col = 0;
      break;
    case "End":
      col = width - 1;
      break;
    case "Enter":
    case "F2":
      e.preventDefault();
      edit(cell);
      return;
    case "Delete":
    case "Backspace":
      e.preventDefault();
      edit(cell, "");
      return;
    default:
      if (e.key.length === 1) {
        e.preventDefault();
        edit(cell, e.key);
      }
      return;
  }
  e.preventDefault();
  if (col < 0 || col >= width || row < (base ? 1 : 0) || row >= 5000 || (base && !rows.includes(row))) return;
  pick(formatA1(row, col), true);
}
export function GridTable({ doc, tab, cell, preview, changed, filter, column, sort, pick, edit, paste }: Props) {
  const view = useView();
  const base = doc.kind === "base";
  const current = parseA1(cell);
  const width = base ? tab.width : Math.min(100, Math.max(16, tab.width + 5, (current?.col ?? 0) + 5));
  const count = base ? tab.height : Math.min(5000, Math.max(60, tab.height + 24, (current?.row ?? 0) + 12));
  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const data = base || q || sort ? gridRows(tab) : Array.from({ length: count - 1 }, (_, i) => i + 1);
    const matches = !q
      ? data
      : data.filter((row) => {
          if (column) return tab.cells[column + (row + 1)]?.text.toLowerCase().includes(q);
          for (let i = 0; i < tab.width; i++)
            if (tab.cells[formatA1(row, i)]?.text.toLowerCase().includes(q)) return true;
          return false;
        });
    if (sort)
      matches.sort((r1, r2) => {
        const a = tab.cells[formatA1(r1, sort.col)],
          b = tab.cells[formatA1(r2, sort.col)];
        if (!a?.text || !b?.text) return !a?.text ? (!b?.text ? 0 : 1) : -1;
        return (
          sort.direction *
          (a.number !== undefined && b.number !== undefined
            ? a.number - b.number
            : a.text.localeCompare(b.text, "zh-CN", { numeric: true }))
        );
      });
    return base ? matches : [0, ...matches];
  }, [tab, filter, column, count, base, sort]);
  const viewport = useRef<HTMLDivElement>(null);
  const [windowStart, setStart] = useState(0);
  const [rowHeight, setHeight] = useState(40);
  const [windowSize, setSize] = useState(38);
  const start = Math.min(windowStart, Math.max(0, rows.length - windowSize));
  const ref = useRef<HTMLTableRowElement>(null);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const measure = () => {
      const h = ref.current?.offsetHeight || 40;
      setHeight(h);
      setSize(Math.ceil(el.clientHeight / h) + 14);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  const rowIndex = rows.indexOf(current?.row ?? 0),
    col = current?.col ?? 0;
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || rowIndex < 0) return;
    const top = rowIndex * rowHeight,
      bottom = top + rowHeight * 2;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    const first = el.querySelector<HTMLElement>("[data-col='0']");
    const selected = el.querySelector<HTMLElement>(`[data-col='${col}']`);
    if (selected && first) {
      if (selected.offsetLeft - first.offsetLeft < el.scrollLeft)
        el.scrollLeft = selected.offsetLeft - first.offsetLeft;
      else if (selected.offsetLeft + selected.offsetWidth > el.scrollLeft + el.clientWidth)
        el.scrollLeft = selected.offsetLeft + selected.offsetWidth - el.clientWidth;
    }
    setStart(Math.max(0, Math.floor(el.scrollTop / rowHeight) - 5));
  }, [rowIndex, col, rowHeight]);
  const marks = new Set(doc.comments.filter((n) => !n.resolved && !n.parentId).map((n) => n.position?.block));
  const peers = new Map(view.peers.filter((p) => p.id !== s.data.me.userId && p.block).map((p) => [p.block, p.id]));
  const columns = Array.from({ length: width }, (_, i) => colName(i));
  const empty = base ? !rows.length : rows.length === 1;
  return (
    <div
      className="native-grid"
      ref={viewport}
      onScroll={(e) => setStart(Math.max(0, Math.floor(e.currentTarget.scrollTop / rowHeight) - 5))}
    >
      <table
        className={cx("matrix", base && "database")}
        aria-label={`${tab.name} 数据`}
        aria-rowcount={rows.length + 1}
        aria-colcount={width + 1}
        onCopy={(e) => {
          e.preventDefault();
          e.clipboardData.setData("text/plain", tab.cells[cell]?.text ?? "");
        }}
        onPaste={(e) => {
          e.preventDefault();
          paste(e.clipboardData.getData("text/plain"));
        }}
      >
        <thead>
          <tr className="matrix-head" ref={ref}>
            <th className="row-label" scope="col">
              #
            </th>
            {columns.map((key, i) => {
              const title = tab.cells[`${key}1`]?.text || key,
                field = tab.fields[key];
              return (
                <th scope="col" key={key} data-col={i}>
                  <B
                    flat
                    className={cx("column-label", i === col && "selected")}
                    tabIndex={-1}
                    onClick={() => pick(key + (base ? (current?.row || 1) + 1 : 1), true)}
                  >
                    {base && (
                      <I
                        name={
                          field?.type === "relation"
                            ? "link"
                            : field?.type === "date"
                              ? "calendar"
                              : field?.type === "person"
                                ? "members"
                                : field?.type === "select"
                                  ? "list"
                                  : field?.type === "number"
                                    ? "spreadsheet"
                                    : "textTool"
                        }
                        size={14}
                      />
                    )}
                    <span>{base ? title : key}</span>
                    {sort?.col === i && <I name={sort.direction === 1 ? "sortAsc" : "sortDesc"} size={14} />}
                    {field && !base && <i className="column-rule" role="img" aria-label="已设规则" />}
                  </B>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {start > 0 && (
            <tr>
              <td colSpan={width + 1} style={{ height: start * rowHeight }} />
            </tr>
          )}
          {rows.slice(start, start + windowSize).map((row, idx) => (
            <tr
              key={row}
              aria-rowindex={start + idx + 2}
              className={cx("matrix-row", !row && tab.height > 1 && "field-row")}
            >
              <th className={cx("row-label", current?.row === row && "selected")} scope="row">
                {base ? row : row + 1}
              </th>
              {columns.map((key, c) => {
                const addr = key + (row + 1),
                  data = tab.cells[addr],
                  block = gridKey(tab, row, c);
                const active = addr === cell,
                  mark = marks.has(block),
                  person = peers.get(block);
                const type = row ? tab.fields[key]?.type : undefined;
                const pill = data?.text && type === "select";
                return (
                  <td id={`cell-${addr}`} key={key}>
                    <B
                      flat
                      tabIndex={active ? 0 : -1}
                      aria-pressed={active}
                      onKeyDown={(e) => navigate(e, cell, rows, width, pick, edit, base)}
                      data-cell={addr}
                      aria-label={
                        addr +
                        (data?.text ? ` ${data.text}` : "") +
                        (mark ? " 有评论" : "") +
                        (person ? ` ${s.name(person)} 正在查看` : "")
                      }
                      className={cx(
                        "grid-value",
                        active && "selected",
                        data?.error && "error",
                        data?.bold && "bold",
                        data?.number !== undefined && type !== "date" && "number",
                        data?.highlighted && "highlighted",
                        preview && changed.has(addr) && "planned",
                        person && "peer",
                        view.agentCursor?.block === block && "agent-cell",
                      )}
                      onClick={() => pick(addr, true)}
                      onDoubleClick={() => edit(addr)}
                    >
                      {data?.text && type === "relation" && <I name="link" size={14} />}
                      <span className={cx(pill && "record-pill", pill && data.text === "已完成" && "complete")}>
                        {data?.text}
                      </span>
                      {mark && <i className="has-thread" />}
                    </B>
                  </td>
                );
              })}
            </tr>
          ))}
          {rows.length > start + windowSize && (
            <tr>
              <td colSpan={width + 1} style={{ height: (rows.length - start - windowSize) * rowHeight }} />
            </tr>
          )}
        </tbody>
      </table>
      {empty && <p className="grid-empty">{filter || sort ? "没有匹配的记录" : "暂无数据，请添加记录"}</p>}
    </div>
  );
}
