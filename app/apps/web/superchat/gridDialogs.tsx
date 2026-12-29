import {
  colIndexOf,
  colName,
  formatA1,
  type GridBoard,
  type GridField,
  type GridFieldType,
  type GridFilter,
  type GridSheet,
  gridRows,
  parseA1,
} from "@agenteschat/live/spreadsheet";
import { type ReactNode, useState } from "react";
import { session as s } from "./session";
import { type Doc, type Modal, modeName } from "./types";
import { Actions, B, Empty, IB, Input, Panel, Select, Textarea } from "./ui";

const fieldLabels: Record<GridFieldType, string> = {
  text: "文本",
  number: "数字",
  date: "日期",
  person: "人员",
  select: "单选",
  relation: "关联记录",
};
type DialogInput = Extract<Modal, { type: "grid" }>;
type Save = (change: unknown) => void;
type Option = { value: string; label: string };
const options = (labels: string[]) => labels.map((label) => ({ label, value: label }));
const colors: Option[] = [
  { value: "", label: "不高亮" },
  { value: "above", label: "大于阈值时高亮" },
  { value: "below", label: "小于阈值时高亮" },
];
export function AskFile({ doc, input }: { doc: Doc; input: Extract<Modal, { type: "askFile" }> }) {
  const assistants = s.data.tools.filter(
    (t) => t.allowed && t.online && (!t.documentIds || t.documentIds.includes(doc.id)),
  );
  const [chosen, setChosen] = useState(assistants[0]?.id ?? "");
  const tool = assistants.find((t) => t.id === chosen);
  const [text, change] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const examples =
    doc.kind === "sheet"
      ? ["检查这张表的公式，告诉我有没有异常，先不修改。", "按区域汇总本月销售额，在新工作表生成图表，保留原表公式。"]
      : doc.kind === "base"
        ? ["把本周到期且未完成的事项按负责人分组，创建一个看板。", "列出本周需要跟进的事项和负责人。"]
        : ["提炼这份文档的决策和待确认问题。", "重构为分层小节，保留业务规则和数值，先给我看预览。"];
  const context =
    input.context
      ?.trim()
      .slice(0, 480)
      .replace(/[\uD800-\uDBFF]$/u, "") || undefined;
  const update = (v: string) => {
    change(v);
    setKey(crypto.randomUUID());
  };
  return (
    <Panel title="问助手" hint="发送到你与助手的私聊，文件访问权限保持不变。">
      {!tool ? (
        <Empty title="当前没有可访问这份文件的在线助手" icon="sparkle">
          <B onClick={() => s.section("tools")}>查看助手设置</B>
        </Empty>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            void s.action(() => s.askFile(doc.id, tool.id, text.trim(), key, context));
          }}
        >
          <div className="grid-context">
            <b>{doc.title}</b>
            {context && <small>{context}</small>}
          </div>
          <label htmlFor="sc-doc-agent">
            使用助手
            <Select
              id="sc-doc-agent"
              value={chosen}
              onValueChange={(v) => {
                setChosen(v);
                setKey(crypto.randomUUID());
              }}
              aria-label="使用助手"
              options={assistants.map((t) => ({
                value: t.id,
                label: `${t.name} · ${t.readOnly ? "只读" : modeName(t.mode)}`,
              }))}
            />
          </label>
          <label htmlFor="sc-ask-file">
            私聊指令
            <Textarea
              id="sc-ask-file"
              autoFocus
              rows={4}
              placeholder="你想让助手做什么？"
              maxLength={3300}
              value={text}
              required
              onChange={(e) => update(e.target.value)}
            />
          </label>
          <div className="grid-hints">
            {examples.map((v) => (
              <B flat type="button" key={v} onClick={() => update(v)}>
                {v}
              </B>
            ))}
          </div>
          <Actions name="发送给助手" disabled={!text.trim()} />
        </form>
      )}
    </Panel>
  );
}

function DialogForm({
  children,
  save,
  name,
  disabled,
}: {
  children: ReactNode;
  save: () => void;
  name?: string;
  disabled?: boolean;
}) {
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled) save();
      }}
    >
      {children}
      <Actions name={name ?? "保存"} disabled={disabled} />
    </form>
  );
}
function columns(tab: GridSheet) {
  return Array.from({ length: tab.width }, (_, i) => {
    const c = colName(i);
    return { value: c, label: tab.cells[`${c}1`]?.text || c };
  });
}
function FieldForm({ tab, cell, save, base }: { tab: GridSheet; cell: string; save: Save; base: boolean }) {
  const key = colName(parseA1(cell)?.col ?? 0),
    field = tab.fields[key];
  const fresh = base && colIndexOf(key) >= tab.width;
  const [name, set] = useState(tab.cells[`${key}1`]?.text ?? "");
  const [type, choose] = useState<GridFieldType | "free">(field?.type ?? (base ? "text" : "free"));
  const [choices, change] = useState(field?.options?.join("，") ?? "");
  const [op, rule] = useState(field?.above !== undefined ? "above" : field?.below !== undefined ? "below" : "");
  const [value, limit] = useState(String(field?.above ?? field?.below ?? ""));
  const available = Object.entries(fieldLabels)
    .filter(([v]) => (base ? key !== "A" || v === "text" : v !== "relation"))
    .map(([value, label]) => ({ label, value }));
  const values = choices
    .split(/[,，、\n]/u)
    .map((v) => v.trim())
    .filter(Boolean);
  return (
    <Panel
      title={fresh ? "新增字段" : base ? "字段设置" : "列规则"}
      hint={base ? "字段名称和类型适用于全部记录。" : `${key} 列的第一行是表头，验证从第二行开始。`}
    >
      <DialogForm
        disabled={!name.trim() || (type === "select" && !values.length) || (type === "number" && !!op && !value)}
        save={() => {
          const field: GridField | null =
            type === "free"
              ? null
              : {
                  type,
                  options: type === "select" ? values : undefined,
                  ...(type === "number" && op ? { [op]: Number(value) } : {}),
                };
          save({ type: "field", column: key, field, name });
        }}
      >
        <label htmlFor="sc-col-name">
          名称
          <Input
            id="sc-col-name"
            autoFocus
            value={name}
            maxLength={60}
            required
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <label htmlFor="sc-col-type">
          {base ? "字段类型" : "数据验证"}
          <Select
            id="sc-col-type"
            aria-label="字段类型"
            options={base ? available : [{ value: "free", label: "不限类型" }, ...available]}
            value={type}
            onValueChange={(v) => choose(v as GridFieldType | "free")}
          />
        </label>
        {type === "select" && (
          <label htmlFor="sc-options">
            选项，用逗号分隔
            <Input
              id="sc-options"
              placeholder="待开始，进行中，已完成"
              value={choices}
              onChange={(e) => change(e.target.value)}
            />
          </label>
        )}
        {type === "number" && (
          <>
            <label htmlFor="sc-condition">
              条件格式
              <Select id="sc-condition" aria-label="条件格式" value={op} options={colors} onValueChange={rule} />
            </label>
            {op && (
              <label htmlFor="sc-threshold">
                阈值
                <Input
                  id="sc-threshold"
                  type="number"
                  step="any"
                  value={value}
                  onChange={(e) => limit(e.target.value)}
                  required
                />
              </label>
            )}
          </>
        )}
        {type === "relation" && <small>选择同一张表中的另一条记录。更名和切换视图不会断开关联。</small>}
      </DialogForm>
    </Panel>
  );
}
export function choicesFor(tab: GridSheet, column: string, row: number) {
  const field = tab.fields[column];
  if (!field || !row) return;
  let values: Option[];
  if (field.type === "relation")
    values = gridRows(tab)
      .filter((i) => i !== row)
      .map((i) => ({
        value: tab.rows[i] ?? "",
        label: `${tab.cells[`A${i + 1}`]?.text || "未命名记录"} · ${i + 1}`,
      }))
      .filter((v) => v.value);
  else if (field.type === "select") values = options(field.options ?? []);
  else if (field.type === "person") {
    const names = s.data.people.filter((p) => p.enabled).map((p) => p.name);
    values = options([
      ...new Set([
        ...names,
        ...gridRows(tab)
          .map((r) => tab.cells[column + (r + 1)]?.text ?? "")
          .filter(Boolean),
      ]),
    ]);
  } else return;
  return [{ value: "", label: "未设置" }, ...values];
}
function RecordForm({ tab, cell, save, version }: { tab: GridSheet; cell: string; save: Save; version: number }) {
  const row = parseA1(cell)?.row || tab.height;
  const [items, set] = useState(() => columns(tab).map(({ value }) => tab.cells[value + (row + 1)]?.input ?? ""));
  const fresh = row >= tab.height;
  const update = (i: number, v: string) => set(items.map((x, k) => (i === k ? v : x)));
  return (
    <Panel title={fresh ? "添加记录" : "编辑记录"}>
      <DialogForm
        name={fresh ? "添加记录" : "保存记录"}
        disabled={!items[0]?.trim()}
        save={() => {
          const edits = items.flatMap((v, c) => {
            const key = formatA1(row, c);
            return (tab.cells[key]?.input ?? "") === v ? [] : [{ cell: key, values: [[v]] }];
          });
          if (!edits.length) {
            s.modal();
            return;
          }
          save({ type: "write", edits });
        }}
      >
        {columns(tab).map(({ label, value }, i) => {
          const id = `sc-field-${value}`;
          const list = choicesFor(tab, value, row),
            type = tab.fields[value]?.type;
          return (
            <label htmlFor={id} key={value}>
              {label}
              {list ? (
                <Select
                  id={id}
                  aria-label={label}
                  options={list}
                  value={items[i] ?? ""}
                  onValueChange={(v) => update(i, v)}
                />
              ) : (
                <Input
                  id={id}
                  autoFocus={i === 0}
                  value={items[i] ?? ""}
                  required={i === 0}
                  type={type === "number" ? "number" : type === "date" ? "date" : "text"}
                  step={type === "number" ? "any" : undefined}
                  maxLength={10000}
                  onChange={(e) => update(i, e.target.value)}
                />
              )}
            </label>
          );
        })}
        {!fresh && tab.rows[row] && (
          <B
            type="button"
            sm
            flat
            className="red-action"
            onClick={() => {
              const id = tab.rows[row];
              if (!id) return;
              s.modal({
                type: "confirm",
                verb: "删除记录",
                message:
                  "将从表格和看板删除「" +
                  (tab.cells[`A${row + 1}`]?.text ?? "").slice(0, 60) +
                  "」。此操作无法直接撤销，原讨论会保留。",
                action: async () => {
                  await s.edit({ op: "grid", version, change: { type: "removeRecord", sheet: tab.name, id } });
                },
              });
            }}
          >
            删除记录
          </B>
        )}
      </DialogForm>
    </Panel>
  );
}
function BoardForm({ tab, save }: { tab: GridSheet; save: Save }) {
  const labels = columns(tab);
  const prev = tab.board;
  const [name, rename] = useState(prev?.name ?? "我的看板");
  const [groupBy, group] = useState(prev?.groupBy ?? labels[1]?.value ?? "A");
  const [filters, edit] = useState<(GridFilter & { id: string })[]>(() =>
    (prev?.filters ?? []).map((f) => ({ ...f, id: crypto.randomUUID() })),
  );
  const change = (i: number, patch: Partial<GridFilter>) =>
    edit(filters.map((v, n) => (n === i ? { ...v, ...patch } : v)));
  return (
    <Panel title="看板设置" hint="所有成员看到同样的分组和筛选，记录仍保留在原表。">
      <DialogForm
        name="保存看板"
        disabled={!name.trim()}
        save={() => {
          const board: GridBoard = { name, groupBy, filters: filters.map(({ id: _, ...f }) => f) };
          save({ type: "board", board });
        }}
      >
        <label htmlFor="sc-board-name">
          视图名称
          <Input id="sc-board-name" required maxLength={60} value={name} onChange={(e) => rename(e.target.value)} />
        </label>
        <label htmlFor="sc-group">
          分组字段
          <Select id="sc-group" aria-label="分组字段" value={groupBy} onValueChange={group} options={labels} />
        </label>
        {filters.map((f, i) => {
          const dates = tab.fields[f.column]?.type === "date";
          const list = tab.fields[f.column]?.type === "relation" ? undefined : choicesFor(tab, f.column, 1);
          return (
            <div className="board-rule" key={f.id}>
              <Select
                aria-label={`筛选字段 ${i + 1}`}
                value={f.column}
                onValueChange={(column) => change(i, { column, op: "eq", value: "" })}
                options={labels}
              />
              <Select
                aria-label={`筛选关系 ${i + 1}`}
                value={f.op}
                onValueChange={(op) =>
                  change(i, { op: op as GridFilter["op"], value: op === "week" || op === "month" ? undefined : "" })
                }
                options={[
                  { value: "eq", label: "等于" },
                  { value: "neq", label: "不等于" },
                  { value: "contains", label: "包含" },
                  { value: "gte", label: dates ? "不早于" : "大于等于" },
                  { value: "lte", label: dates ? "不晚于" : "小于等于" },
                  ...(dates
                    ? [
                        { value: "week", label: "在本周" },
                        { value: "month", label: "在本月" },
                      ]
                    : []),
                ]}
              />
              <IB
                type="button"
                icon="trash"
                label={`移除条件 ${i + 1}`}
                onClick={() => edit(filters.filter((_, n) => n !== i))}
              />
              {!["week", "month"].includes(f.op) && (
                <div>
                  {list ? (
                    <Select
                      aria-label={`筛选值 ${i + 1}`}
                      value={f.value ?? ""}
                      options={list}
                      onValueChange={(value) => change(i, { value })}
                    />
                  ) : (
                    <Input
                      aria-label={`筛选值 ${i + 1}`}
                      type={dates ? "date" : "text"}
                      maxLength={200}
                      value={f.value ?? ""}
                      onChange={(e) => change(i, { value: e.target.value })}
                    />
                  )}
                </div>
              )}
            </div>
          );
        })}
        {filters.length < 6 && (
          <B
            sm
            type="button"
            icon="plus"
            onClick={() => edit([...filters, { id: crypto.randomUUID(), column: "A", op: "eq", value: "" }])}
          >
            添加筛选条件
          </B>
        )}
      </DialogForm>
    </Panel>
  );
}
function ChartForm({ tab, cell, save, version }: { tab: GridSheet; cell: string; save: Save; version: number }) {
  const c = Math.max(0, Math.min(tab.width - 2, parseA1(cell)?.col ?? 0));
  const [name, title] = useState(tab.chart?.title ?? tab.cells[formatA1(0, c + 1)]?.text ?? "数据图表");
  const [range, choose] = useState(
    tab.chart?.range ?? `${formatA1(0, c)}:${formatA1(Math.max(1, Math.min(80, tab.height - 1)), c + 1)}`,
  );
  const [type, select] = useState<string>(tab.chart?.type ?? "bar");
  return (
    <Panel title="图表设置" hint="选择含表头的两列，第一列为标签，第二列为数值。">
      <DialogForm
        disabled={!name.trim() || !range.trim()}
        name="保存图表"
        save={() => save({ type: "chart", chart: { title: name, type, range: range.toUpperCase() } })}
      >
        <label htmlFor="sc-chart-title">
          标题
          <Input id="sc-chart-title" value={name} onChange={(e) => title(e.target.value)} maxLength={60} required />
        </label>
        <label htmlFor="sc-chart-range">
          数据范围
          <Input
            id="sc-chart-range"
            value={range}
            onChange={(e) => choose(e.target.value)}
            maxLength={30}
            placeholder="A1:B6"
            required
          />
        </label>
        <label htmlFor="sc-chart-type">
          图表类型
          <Select
            id="sc-chart-type"
            aria-label="图表类型"
            value={type}
            onValueChange={select}
            options={[
              { value: "bar", label: "条形图" },
              { value: "line", label: "折线图" },
            ]}
          />
        </label>
        {tab.chart && (
          <B
            sm
            type="button"
            onClick={() =>
              s.modal({
                type: "confirm",
                message: "这张工作表的数据会保留。",
                verb: "移除图表",
                action: async () => {
                  await s.edit({
                    op: "grid",
                    version: version,
                    change: { type: "chart", sheet: tab.name, chart: null },
                  });
                },
              })
            }
          >
            移除图表
          </B>
        )}
      </DialogForm>
    </Panel>
  );
}
export function GridDialog({ doc, input }: { doc: Doc; input: DialogInput }) {
  const tab = doc.book?.sheets.find((t) => t.id === input.sheet);
  const [name, set] = useState(
    input.action === "add" ? `工作表${(doc.book?.sheets.length ?? 0) + 1}` : (tab?.name ?? ""),
  );
  if (!tab || doc.version !== input.version || doc.role !== "edit")
    return (
      <Panel title="表格已更新">
        <Empty title="表格内容或权限已改变，请关闭后重新打开。" />
      </Panel>
    );
  const save = (change: unknown) =>
    void s.action(
      () => s.edit({ op: "grid", version: input.version, change: { sheet: tab.name, ...(change as object) } }),
      { close: true },
    );
  switch (input.action) {
    case "field":
      return <FieldForm tab={tab} save={save} cell={input.cell} base={doc.kind === "base"} />;
    case "chart":
      return <ChartForm tab={tab} save={save} cell={input.cell} version={input.version} />;
    case "record":
      return <RecordForm tab={tab} cell={input.cell} save={save} version={input.version} />;
    case "board":
      return <BoardForm tab={tab} save={save} />;
    default:
      return (
        <Panel title={input.action === "add" ? "新建工作表" : "重命名工作表"}>
          <DialogForm
            disabled={!name.trim()}
            save={() => save(input.action === "add" ? { type: "add", sheet: name } : { type: "rename", name })}
          >
            <label htmlFor="sc-tab">
              工作表名称
              <Input id="sc-tab" autoFocus value={name} onChange={(e) => set(e.target.value)} maxLength={31} required />
            </label>
          </DialogForm>
        </Panel>
      );
  }
}
