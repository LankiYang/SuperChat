import {
  colName,
  formatA1,
  type GridBook,
  type GridSheet,
  gridKey,
  gridTarget,
  parseA1,
} from "@agenteschat/live/spreadsheet";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { choicesFor } from "./gridDialogs";
import { GridTable, type SortKey } from "./gridTable";
import { Board, Chart } from "./gridViews";
import { api, errText, session as s, useView } from "./session";
import { Discussion, Preview } from "./thread";
import { type Doc, type Modal, roles, type Task } from "./types";
import { Avatar, B, Empty, I, IB, Input, Select, Spinner } from "./ui";

type Props = { doc: Doc; book: GridBook; block?: string; preview?: Task };
type Dialog = Extract<Modal, { type: "grid" }>["action"];
type Editing = { address: string; value: string; original: string; version: number; block: string };
export function WorkbookPanel(props: Props) {
  const request = props.preview?.id;
  const [draft, set] = useState<{ id: string; book?: GridBook; error?: string }>();
  const [retry, again] = useState(0);
  useEffect(() => {
    if (!request) {
      set(undefined);
      return;
    }
    let valid = true;
    set(undefined);
    void api<GridBook>(`/requests/${request}/workbook?attempt=${retry}`).then(
      (book) => {
        if (valid) set({ id: request, book });
      },
      (e) => {
        if (valid) set({ id: request, error: errText(e) });
      },
    );
    return () => {
      valid = false;
    };
  }, [request, retry]);
  if (request) {
    if (draft?.id === request && draft.error)
      return (
        <Empty title={draft.error}>
          <B onClick={() => again((n) => n + 1)}>重试</B>
          <B onClick={() => s.set({ preview: undefined })}>返回原表</B>
        </Empty>
      );
    if (draft?.id !== request || !draft.book) return <Spinner label="正在读取表格草稿" />;
    return <Workbook key={request} {...props} book={draft.book} block={props.preview?.plan?.block} />;
  }
  return <Workbook key="original" {...props} />;
}

function Workbook({ doc, book, block, preview }: Props) {
  const v = useView();
  const host = useRef<HTMLDivElement>(null);
  const target = gridTarget(book, block);
  const base = doc.kind === "base",
    editable = !preview && doc.role === "edit";
  const [sheetId, switchTo] = useState(target?.sheet.id ?? book.sheets[0]?.id);
  const [selected, select] = useState(
    base && target?.row === 0 ? formatA1(1, target.col) : (target?.cell ?? (base ? "A2" : "A1")),
  );
  const taskBoard = v.messages
    .slice()
    .reverse()
    .find((m) => m.request?.fileId === doc.id && m.request.version === doc.version)?.request?.plan?.grid?.board;
  const [board, showBoard] = useState(
    !!preview?.plan?.grid?.board || (!preview && v.section === "chat" && !!taskBoard && !v.thread),
  );
  const [hideChart, collapse] = useState("");
  const [editing, change] = useState<Editing>();
  const [filter, setFilter] = useState("");
  const [column, setColumn] = useState("");
  const [showFilters, toggleFilters] = useState(false);
  const [sort, order] = useState<SortKey>();
  const [jump, setJump] = useState("");
  const [locating, locate] = useState(false);
  const [dismiss, hide] = useState("");
  const tab = book.sheets.find((t) => t.id === sheetId) ?? book.sheets[0];
  const key = tab?.id;
  const last = useRef(v.attention);
  const previous = useRef(doc.version);
  useLayoutEffect(() => {
    if (editing) return;
    if (key !== sheetId) {
      switchTo(key);
      select(base ? "A2" : "A1");
    }
    const changed = last.current !== v.attention;
    const newer = previous.current !== doc.version;
    previous.current = doc.version;
    last.current = v.attention;
    if (!preview && taskBoard && newer && !v.thread) showBoard(true);
    if (!changed || !target) return;
    switchTo(target.sheet.id);
    select(base && target.row === 0 ? formatA1(1, target.col) : target.cell);
    if (v.thread || !taskBoard) showBoard(false);
    setFilter("");
    order(undefined);
    hide("");
    collapse("");
  }, [v.attention, target, editing, sheetId, key, base, doc.version, taskBoard, preview, v.thread]);
  if (!tab)
    return (
      <Empty title="无法打开表格">
        <B onClick={() => s.document()}>重新加载</B>
      </Empty>
    );
  const sheet: GridSheet = tab;
  const at = parseA1(selected);
  const row = at?.row ?? 0,
    col = at?.col ?? 0;
  const cell = sheet.cells[selected],
    cellKey = gridKey(sheet, row, col);
  const isBoard = !!(board && base && sheet.board);
  const peer = v.peers.find((p) => p.block === cellKey && p.id !== s.data.me.userId);
  const field = sheet.fields[colName(col)];
  const list = choicesFor(sheet, colName(col), row);
  const values = cell?.input ?? "",
    text = editing?.value ?? values;
  const dirty = editing && editing.value !== editing.original;
  const changed = new Set(preview?.plan?.grid?.changes.filter((c) => c.sheet === sheet.name).map((c) => c.cell));
  const noteList = doc.comments.filter(
    (n) =>
      !n.parentId &&
      (!n.resolved || n.id === v.thread) &&
      (n.position?.block === cellKey || (!n.position && v.thread === n.id)),
  );
  const chart = sheet.chart && hideChart !== sheet.id;
  const canComment = !preview && doc.role !== "read" && cell?.text && cellKey;
  const notice = !preview && noteList.length > 0 && dismiss !== cellKey && !isBoard;
  function dialog(action: Dialog, address = selected) {
    if (dirty) {
      s.note("请先保存当前单元格，或按 Esc 取消");
      return;
    }
    if (!editable) return;
    s.modal({ type: "grid", action, sheet: sheet.id, cell: address, version: doc.version });
  }
  function editingCell(address: string, initial?: string): Editing {
    const p = parseA1(address),
      original = sheet.cells[address]?.input ?? "";
    return {
      address,
      value: initial ?? original,
      original,
      version: doc.version,
      block: gridKey(sheet, p?.row ?? 0, p?.col ?? 0),
    };
  }
  function focusGrid() {
    requestAnimationFrame(() =>
      host.current?.querySelector<HTMLElement>(".matrix .grid-value.selected")?.focus({ preventScroll: true }),
    );
  }
  async function commit(item?: Editing) {
    if (!item || item.value === item.original) {
      change(undefined);
      return true;
    }
    if (!editable || v.busy) return false;
    const ok = await s.action(async () => {
      await s.edit(
        {
          op: "grid",
          version: item.version,
          change: { type: "write", sheet: sheet.name, edits: [{ cell: item.address, values: [[item.value]] }] },
          expected: item.original,
          block: item.block || undefined,
        },
        true,
      );
      return true;
    });
    if (ok) change(undefined);
    return !!ok;
  }
  function pick(address: string, focus = false) {
    const p = parseA1(address);
    if (!p || p.row >= 5000 || p.col >= 100 || (base && (!p.row || p.col >= sheet.width || p.row > sheet.height))) {
      s.note("请输入表内有效地址，例如 B2");
      return;
    }
    const activate = () => {
      select(address);
      hide("");
      change(undefined);
      if (v.thread) s.set({ thread: undefined });
      if (!preview) s.cursor(gridKey(sheet, p.row, p.col), 0);
      if (focus) focusGrid();
    };
    if (dirty && address !== selected) {
      void commit(editing).then((ok) => {
        if (ok) activate();
      });
      return;
    }
    if (!dirty) activate();
  }
  function inputCell(address: string, initial?: string) {
    if (!editable || v.busy || (dirty && address !== selected)) return;
    const p = parseA1(address);
    if (!p) return;
    if (base && (p.row >= sheet.height || !p.row)) {
      dialog("record", address);
      return;
    }
    if (address !== selected) pick(address);
    if (choicesFor(sheet, colName(p.col), p.row)) {
      if (base) {
        dialog("record", address);
        return;
      }
      host.current?.querySelector<HTMLElement>("#grid-value")?.click();
      return;
    }
    change(editingCell(address, initial));
    requestAnimationFrame(() => {
      const el = host.current?.querySelector<HTMLInputElement>("#grid-value");
      if (!el) return;
      el.focus({ preventScroll: true });
      if (initial === undefined) el.select();
    });
  }
  function paste(raw: string) {
    if (!editable || v.busy || !raw) return;
    const values = raw
      .replace(/\r\n?/gu, "\n")
      .replace(/\n$/u, "")
      .split("\n")
      .map((r) => r.split("\t"));
    if (values.length === 1 && values[0]?.length === 1) {
      inputCell(selected, raw);
      return;
    }
    if (dirty) {
      s.note("请先保存当前单元格");
      return;
    }
    if (sort || filter) {
      s.note("请先清除排序和筛选，再粘贴多格数据");
      return;
    }
    if (values.reduce((n, r) => n + r.length, 0) > 12000) {
      s.note("请将单次粘贴控制在 12000 格以内");
      return;
    }
    void s.action(
      async () => {
        await s.edit(
          {
            op: "grid",
            version: doc.version,
            change: { type: "write", sheet: sheet.name, edits: [{ cell: selected, values }] },
          },
          true,
        );
        change(undefined);
        focusGrid();
      },
      { success: `已粘贴 ${values.length} 行` },
    );
  }
  function setTab(next: GridSheet) {
    if (dirty) {
      s.note("请先保存当前单元格");
      return;
    }
    switchTo(next.id);
    setFilter("");
    order(undefined);
    setColumn("");
    collapse("");
    change(undefined);
    hide("");
    select(base ? "A2" : "A1");
    s.set({ thread: undefined });
  }
  const title = `${sheet.name} · ${selected}`;
  const menu = (
    <div className="sheet-actions">
      {base && (
        <div className="grid-switch">
          <B sm flat aria-pressed={!isBoard} icon="table" onClick={() => showBoard(false)}>
            表格
          </B>
          <B
            sm
            flat
            aria-pressed={isBoard}
            icon="grid"
            onClick={() => {
              if (!dirty) showBoard(true);
            }}
          >
            看板
          </B>
        </div>
      )}
      {!isBoard && (
        <IB label="筛选表格" icon="filter" aria-pressed={showFilters} onClick={() => toggleFilters(!showFilters)} />
      )}
      {!isBoard && (
        <IB
          label={sort?.col !== col ? "按当前列升序" : sort.direction === 1 ? "按当前列降序" : "清除排序"}
          aria-pressed={!!sort}
          icon={sort?.direction === -1 ? "sortDesc" : "sortAsc"}
          onClick={() =>
            order(sort?.col !== col ? { col, direction: 1 } : sort.direction === 1 ? { col, direction: -1 } : undefined)
          }
        />
      )}
      {editable && base && (
        <B sm flat icon="plus" onClick={() => dialog("record", `A${sheet.height + 1}`)}>
          添加记录
        </B>
      )}
      {editable && base && !isBoard && row > 0 && sheet.cells[`A${row + 1}`]?.input && (
        <B sm flat icon="edit" onClick={() => dialog("record")}>
          编辑记录
        </B>
      )}
      {editable && !isBoard && (
        <B sm flat icon={base ? "settings" : "check"} onClick={() => dialog("field")}>
          {base ? "字段设置" : "列规则"}
        </B>
      )}
      {editable && base && !isBoard && (
        <B sm flat icon="plus" onClick={() => dialog("field", formatA1(0, sheet.width))}>
          新增字段
        </B>
      )}
      {editable && base && isBoard && (
        <B sm flat icon="filter" onClick={() => dialog("board")}>
          看板设置
        </B>
      )}
      {!base && (sheet.chart || editable) && (
        <B
          sm
          flat
          icon="chart"
          aria-pressed={!!chart}
          onClick={() => (sheet.chart ? collapse(chart ? sheet.id : "") : dialog("chart"))}
        >
          {sheet.chart ? "图表" : "插入图表"}
        </B>
      )}
      {canComment && !isBoard && (
        <B
          sm
          flat
          icon="comment"
          onClick={() =>
            s.modal({ type: "comment", range: { block: cellKey, text: cell.text, expected: cell.text, offset: 0 } })
          }
        >
          评论
        </B>
      )}
      {!preview && (
        <a className="grid-download" download={`${doc.title}.xlsx`} href={`/api/files/${doc.id}/workbook`}>
          <I name="download" size={16} />
          导出 Excel
        </a>
      )}
    </div>
  );
  return (
    <div className="book" ref={host}>
      <div className="grid-title">
        <span className="grid-name">
          <b>{doc.title}</b>
          {editable && <IB label="重命名文档" icon="edit" onClick={() => s.modal({ type: "write", rename: true })} />}
        </span>
        <span className="spacer" />
        {v.peers
          .filter((p) => p.id !== s.data.me.userId)
          .slice(0, 3)
          .map((p) => (
            <Avatar key={p.id} size={22} person={p.id} />
          ))}
        <small>
          {preview ? "待审批" : roles[doc.role]} · v{doc.version}
        </small>
        {!preview && (
          <B
            sm
            flat
            className="ask-file"
            icon="sparkle"
            onClick={() => s.modal({ type: "askFile", context: isBoard ? `${sheet.name} 的看板` : title })}
          >
            问助手
          </B>
        )}
      </div>
      {menu}
      {showFilters && !isBoard && (
        <div className="sheet-filter">
          <Select
            aria-label="筛选范围"
            value={column}
            onValueChange={setColumn}
            options={[
              { value: "", label: "全部列" },
              ...Array.from({ length: sheet.width }, (_, i) => {
                const c = colName(i);
                return { value: c, label: sheet.cells[`${c}1`]?.text || c };
              }),
            ]}
          />
          <Input
            aria-label="筛选内容"
            value={filter}
            placeholder="筛选内容"
            onChange={(e) => setFilter(e.target.value)}
          />
          <IB
            label="清除筛选"
            icon="close"
            onClick={() => {
              toggleFilters(false);
              setColumn("");
              setFilter("");
            }}
          />
        </div>
      )}
      {!isBoard && (
        <div className="formula-bar">
          <Input
            aria-label="当前地址"
            title="输入地址后按回车定位"
            value={locating ? jump : selected}
            maxLength={9}
            onFocus={(e) => {
              setJump(selected);
              locate(true);
              e.currentTarget.select();
            }}
            onBlur={() => locate(false)}
            onChange={(e) => setJump(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const loc = parseA1(jump);
                if (loc) {
                  setFilter("");
                  order(undefined);
                  pick(formatA1(loc.row, loc.col), true);
                } else s.note("请输入有效地址");
                locate(false);
              }
              if (e.key === "Escape") focusGrid();
            }}
          />
          <i>ƒx</i>
          {list && editable ? (
            <Select
              className="entry-choice"
              size="sm"
              id="grid-value"
              aria-label="单元格选项"
              options={list}
              value={values}
              onValueChange={(value) => void commit(editingCell(selected, value))}
            />
          ) : (
            <Input
              id="grid-value"
              aria-label="单元格内容或公式"
              autoComplete="off"
              readOnly={!editable}
              placeholder={editable ? (field?.type === "date" ? "YYYY-MM-DD" : "输入内容或公式，按回车保存") : "空白"}
              maxLength={10000}
              value={text}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commit(editing).then((ok) => {
                    if (ok) focusGrid();
                  });
                }
                if (e.key === "Escape") {
                  e.stopPropagation();
                  change(undefined);
                  focusGrid();
                }
              }}
              onPaste={(e) => {
                const t = e.clipboardData.getData("text/plain");
                if (/[\t\n\r]/u.test(t)) {
                  e.preventDefault();
                  paste(t);
                }
              }}
              onChange={(e) => change({ ...(editing ?? editingCell(selected)), value: e.target.value })}
            />
          )}
          {dirty && (
            <>
              <IB label="取消单元格编辑" icon="close" disabled={v.busy} onClick={() => change(undefined)} />
              <IB label="保存单元格" icon="check" disabled={v.busy} onClick={() => void commit(editing)} />
            </>
          )}
          {peer && <small>{s.name(peer.id)} 正在查看</small>}
        </div>
      )}
      {dirty && editing.version !== doc.version && (
        <div className="grid-warning" role="status">
          表格已更新，保存时将检查此单元格是否冲突。
        </div>
      )}

      <div className="book-main">
        {isBoard ? (
          <Board
            tab={sheet}
            today={book.today}
            edit={editable}
            open={(r) => {
              if (editable) dialog("record", `A${r + 1}`);
              else {
                showBoard(false);
                pick(`A${r + 1}`);
              }
            }}
            move={(r, value) => {
              const addr = (sheet.board?.groupBy ?? "B") + (r + 1);
              void commit(editingCell(addr, value));
            }}
          />
        ) : (
          <GridTable
            key={sheet.id}
            doc={doc}
            tab={sheet}
            cell={selected}
            preview={!!preview}
            changed={changed}
            filter={filter}
            column={column}
            sort={sort}
            pick={pick}
            edit={inputCell}
            paste={paste}
          />
        )}
        {notice ? (
          <aside className="grid-notes">
            <div className="grid-tools">
              <I name="comment" size={16} />
              <b>{title}</b>
              <span className="spacer" />
              <IB icon="close" label="收起单元格评论" onClick={() => hide(cellKey)} />
            </div>
            {noteList.map((n) => (
              <Discussion key={n.id} doc={doc} note={n} />
            ))}
          </aside>
        ) : chart && !isBoard ? (
          <Chart tab={sheet} edit={editable ? () => dialog("chart") : undefined} close={() => collapse(sheet.id)} />
        ) : null}
        {preview?.plan?.note && preview.plan.block === cellKey && (
          <div className="cell-preview">
            <Preview task={preview} />
          </div>
        )}
      </div>
      <div className="book-tabs">
        {editable && !base && <IB label="新建工作表" icon="plus" onClick={() => dialog("add")} />}
        <div className="sheet-list">
          {book.sheets.map((t) => (
            <B
              flat
              sm
              key={t.id}
              aria-pressed={sheet.id === t.id}
              onDoubleClick={() => dialog("tab")}
              onClick={() => setTab(t)}
            >
              {t.name}
            </B>
          ))}
          {editable && !base && <IB label="重命名工作表" icon="edit" onClick={() => dialog("tab")} />}
        </div>
        <small>
          {isBoard
            ? sheet.board?.name
            : filter
              ? "已筛选"
              : sort
                ? "已排序"
                : base
                  ? `${sheet.height - 1} 条记录`
                  : `${sheet.height} 行 × ${sheet.width} 列`}
        </small>
      </div>
    </div>
  );
}
