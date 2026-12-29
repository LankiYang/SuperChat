import type { ChangeRow, Line, Patch } from "./types";
import { B, cx } from "./ui";

function marker(l: Line) {
  return l.heading ? `${"#".repeat(l.heading)} ` : l.list === "ordered" ? "1. " : l.list ? "- " : "";
}
function text(l: Line) {
  return "  ".repeat(l.level ?? 0) + marker(l) + l.text;
}
function isMove(row: ChangeRow) {
  return row.before && row.after && text(row.before) === text(row.after);
}
function describe(row: ChangeRow) {
  if (!row.before) return `新增 · 第 ${row.to} 段`;
  if (!row.after) return `删除 · 原第 ${row.from} 段`;
  if (row.from !== row.to) return `第 ${row.from} 段 → 第 ${row.to} 段`;
  return `第 ${row.to} 段`;
}
function Difference({ before, after }: { before: string; after: string }) {
  const a = Array.from(before),
    b = Array.from(after);
  let left = 0,
    right = 0;
  const length = Math.min(a.length, b.length);
  while (left < length && a[left] === b[left]) left++;
  while (left + right < length && a[a.length - right - 1] === b[b.length - right - 1]) right++;
  while (left > 0 && /\d/u.test(a[left - 1] ?? "")) left--;
  while (right > 0 && /[\d%％]/u.test(a[a.length - right] ?? "")) right--;
  const old = a.slice(left, a.length - right).join("");
  const next = b.slice(left, b.length - right).join("");
  return (
    <span className="line-delta">
      {a.slice(0, left).join("")}
      {old && <del>{old}</del>}
      {next && <ins>{next}</ins>}
      {b.slice(b.length - right).join("")}
    </span>
  );
}
export function ChangeText({ row, inline = false }: { row: ChangeRow; inline?: boolean }) {
  const render = (l: Line) => (inline ? l.text : text(l));
  if (!row.before) return <ins>{row.after ? render(row.after) : ""}</ins>;
  if (!row.after) return <del>{render(row.before) || "空段落"}</del>;
  if (isMove(row))
    return (
      <span>
        {inline && <small className="moved-label">原第 {row.from} 段</small>}
        {render(row.after)}
      </span>
    );
  if (inline && row.before.text === row.after.text) return <ins>{row.after.text}</ins>;
  return <Difference before={render(row.before)} after={render(row.after)} />;
}
export function Changes({ patch, details, onMore }: { patch: Patch; details: boolean; onMore: () => void }) {
  const rows = patch.rows;
  const add = rows.filter((x) => !x.before).length,
    remove = rows.filter((x) => !x.after).length,
    move = rows.filter(isMove).length;
  const edit = rows.length - add - remove - move;
  const stats = [
    edit && `修改 ${edit} 段`,
    add && `新增 ${add} 段`,
    remove && `删除 ${remove} 段`,
    move && `移动 ${move} 段`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={cx("change-set", details && "all-changes")}>
      <div className="change-stats">{stats}</div>
      {(details ? rows : rows.slice(0, 2)).map((row) => (
        <div className="change-entry" key={row.after?.id ?? row.before?.id}>
          <small>{describe(row)}</small>
          <div>
            <ChangeText row={row} />
          </div>
        </div>
      ))}
      {!details && rows.length > 2 && (
        <B flat className="linkbtn more-changes" onClick={onMore}>
          查看全部 {rows.length} 处改动
        </B>
      )}
    </div>
  );
}
export function previewLines(original: Line[], patch?: Patch) {
  if (!patch) return original;
  const touched = new Set(patch.rows.map((row) => row.before?.id));
  const result = original.filter((l) => !touched.has(l.id));
  for (const row of patch.rows.slice().sort((a, b) => (a.to ?? 0) - (b.to ?? 0)))
    if (row.to && row.after) result.splice(row.to - 1, 0, row.after);
  for (const row of patch.rows.filter((r) => !r.after).sort((a, b) => (a.from ?? 0) - (b.from ?? 0)))
    if (row.from && row.before) result.splice(row.from - 1, 0, row.before);
  return result;
}
