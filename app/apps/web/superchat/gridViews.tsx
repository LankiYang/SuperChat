import { boardRows, colIndexOf, formatA1, type GridSheet, parseA1Range } from "@agenteschat/live/spreadsheet";
import { type CSSProperties, useState } from "react";
import { session as s } from "./session";
import { Avatar, B, cx, Empty, I, IB } from "./ui";

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 5 });
export function Chart({ tab, edit, close }: { tab: GridSheet; edit?: () => void; close: () => void }) {
  const chart = tab.chart,
    range = chart && parseA1Range(chart.range);
  if (!range || !chart) return null;
  const items = Array.from({ length: range.r2 - range.r1 }, (_, i) => {
    const r = range.r1 + 1 + i;
    return {
      id: r,
      label: tab.cells[formatA1(r, range.c1)]?.text || `第 ${r + 1} 行`,
      value: tab.cells[formatA1(r, range.c2)]?.number,
    };
  }).flatMap((v) => (v.value === undefined ? [] : [{ ...v, value: v.value }]));
  const lo = Math.min(0, ...items.map((i) => i.value)),
    hi = Math.max(0, ...items.map((i) => i.value)),
    span = hi - lo || 1;
  const at = (n: number) => (100 * (n - lo)) / span;
  const dots = items.map((v, i) => ({
    x: items.length === 1 ? 140 : 8 + (264 * i) / Math.max(items.length - 1, 1),
    y: 124 - at(v.value),
    ...v,
  }));
  const aggregate = items.reduce((n, v) => n + v.value, 0);
  return (
    <aside className="book-chart" aria-label="表格图表">
      <div className="grid-tools">
        <I name="chart" size={16} />
        <b>{chart.title}</b>
        <span className="spacer" />
        {edit && <IB label="设置图表" icon="edit" onClick={edit} />}
        <IB label="收起图表" icon="close" onClick={close} />
      </div>
      <small>
        {chart.range} · {items.length} 组
      </small>
      {!items.length ? (
        <Empty title="当前范围内没有数值" />
      ) : (
        <>
          <strong className="chart-total">
            <small>合计</small>
            {number.format(aggregate)}
          </strong>
          {chart.type === "line" && (
            <svg viewBox="0 0 280 135" role="img" aria-label={`${chart.title} 折线图`}>
              {[24, 74, 124].map((y) => (
                <path key={y} stroke="var(--edge)" d={`M 8 ${y} H 272`} />
              ))}
              <polyline
                stroke="var(--accent)"
                fill="none"
                strokeWidth="2"
                points={dots.map((d) => `${d.x},${d.y}`).join(" ")}
              />
              {dots.map((d) => (
                <circle key={d.id} cx={d.x} cy={d.y} r={items.length > 30 ? 1.5 : 3} fill="var(--accent)">
                  <title>{`${d.label} ${number.format(d.value)}`}</title>
                </circle>
              ))}
            </svg>
          )}
          <div className="chart-points">
            {items.map((v) => (
              <div key={v.id}>
                <div>
                  <span>{v.label}</span>
                  <b>{number.format(v.value)}</b>
                </div>
                {chart.type === "bar" && (
                  <div className="chart-track">
                    <i
                      style={{ left: `${Math.min(at(0), at(v.value))}%`, width: `${Math.abs(at(v.value) - at(0))}%` }}
                      className={cx(v.value < 0 && "negative")}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </aside>
  );
}

export function Board({
  tab,
  today,
  edit,
  move,
  open,
}: {
  tab: GridSheet;
  today: string;
  edit: boolean;
  move: (row: number, value: string) => void;
  open: (row: number) => void;
}) {
  const [drag, setDrag] = useState<number>();
  const [over, hover] = useState<string>();
  const b = tab.board;
  if (!b) return <Empty title="还没有看板" />;
  const field = tab.fields[b.groupBy];
  const rows = boardRows(tab, b, today);
  const groups = new Map<string, number[]>();
  for (const option of field?.options ?? []) groups.set(option, []);
  for (const row of rows) {
    const key = tab.cells[b.groupBy + (row + 1)]?.text ?? "";
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const person = Object.keys(tab.fields).find((k) => tab.fields[k]?.type === "person");
  const status = Object.keys(tab.fields).find((k) => tab.fields[k]?.type === "select");
  const due = Object.keys(tab.fields).find((k) => tab.fields[k]?.type === "date");
  const rel = Object.keys(tab.fields).find((k) => tab.fields[k]?.type === "relation");
  const canMove = edit && colIndexOf(b.groupBy) > 0 && field?.type !== "relation";
  const names = Object.fromEntries(s.data.people.map((p) => [p.name, p.id]));
  const desc = (k: string) => tab.cells[`${k}1`]?.text ?? k;
  return (
    <div className="board-wrap">
      <div className="board-meta">
        <b>{b.name}</b>
        <span>按{desc(b.groupBy)}分组</span>
        <span>{rows.length} 条记录</span>
        {b.filters.map((f) => (
          <span key={JSON.stringify(f)} className="board-tag">
            {desc(f.column)}
            {
              {
                eq: "等于",
                neq: "不等于",
                contains: "含",
                gte: "不早于",
                lte: "不晚于",
                week: "在本周",
                month: "在本月",
              }[f.op]
            }
            {f.value}
          </span>
        ))}
      </div>
      {!rows.length ? (
        <Empty title="当前筛选下没有记录" icon="grid" />
      ) : (
        <div className="board-scroll">
          {[...groups].map(([name, list], i) => (
            <fieldset
              key={name}
              aria-label={name || "未分组"}
              data-column={name}
              className={cx("board-lane", over === name && "drag-target")}
              style={
                {
                  "--lane-tone": ["var(--accent-ink)", "var(--green)", "var(--agent-ink)", "var(--muted)"][i % 4],
                } as CSSProperties
              }
              onDragOver={(e) => {
                if (drag && canMove) {
                  e.preventDefault();
                  hover(name);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hover(undefined);
              }}
              onDrop={(e) => {
                e.preventDefault();
                hover(undefined);
                if (!drag || !canMove) return;
                if ((tab.cells[b.groupBy + (drag + 1)]?.text ?? "") !== name) move(drag, name);
                setDrag(undefined);
              }}
            >
              <h3>
                <i />
                {name || "未分组"} <small>{list.length}</small>
              </h3>
              {list.map((r) => {
                const get = (c?: string) => (c ? tab.cells[c + (r + 1)]?.text : undefined);
                const assignee = get(person),
                  stage = get(status),
                  day = get(due),
                  link = get(rel);
                return (
                  <B
                    flat
                    key={r}
                    className="record-card"
                    onClick={() => open(r)}
                    draggable={canMove}
                    onDragStart={(e) => {
                      setDrag(r);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", String(r));
                    }}
                    onDragEnd={() => {
                      setDrag(undefined);
                      hover(undefined);
                    }}
                  >
                    <b>{get("A") ?? "未命名记录"}</b>
                    {stage && b.groupBy !== status && <span className="record-pill">{stage}</span>}
                    {link && (
                      <small>
                        <I name="link" size={14} />
                        {link}
                      </small>
                    )}
                    <span className="record-foot">
                      {assignee && (
                        <>
                          <Avatar person={names[assignee]} size={20} />
                          <span>{assignee}</span>
                        </>
                      )}
                      {day && (
                        <small className={cx(day < today && stage !== "已完成" && "late")}>
                          <I name="calendar" size={14} />
                          {day === today ? "今天" : day}
                        </small>
                      )}
                    </span>
                  </B>
                );
              })}
              {!list.length && <small className="empty-lane">暂无记录</small>}
            </fieldset>
          ))}
        </div>
      )}
    </div>
  );
}
