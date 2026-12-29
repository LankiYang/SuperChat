import { redo, redoDepth, undo, undoDepth } from "prosemirror-history";
import { type Command, type EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { type MouseEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { session as s, useView } from "./session";
import { Discussion } from "./thread";
import type { Doc } from "./types";
import { B, cx, I, IB, Select } from "./ui";
import {
  asLines,
  clipboardSerializer,
  markText,
  moveGroup,
  pasteBlocks,
  plainPaste,
  setParagraph,
  writerState,
} from "./writer-model";
import { WriterSync, type WriteStatus } from "./writer-sync";
import { commentRange, decorations, openNotes, receiveState, selectedText } from "./writer-view";

const dragType = "application/x-superchat-block";
const keepCaret = (e: MouseEvent) => e.preventDefault();
const options = [
  { value: "0", label: "正文" },
  { value: "1", label: "标题 1" },
  { value: "2", label: "标题 2" },
  { value: "3", label: "标题 3" },
];
const labels = { saved: "已保存", pending: "待保存", saving: "保存中", conflict: "内容冲突", error: "未保存" };
const formats = [
  ["bold", "加粗", "Ctrl+B"],
  ["italic", "斜体", "Ctrl+I"],
  ["underline", "下划线", "Ctrl+U"],
  ["strike", "删除线", ""],
] as const;
type Editor = { view: EditorView; sync: WriterSync };
function WritingTools({ editor, status, state }: { editor: Editor; status: WriteStatus; state: EditorState }) {
  const { view, sync } = editor;
  const { $from, empty, from, to } = state.selection;
  const attrs = $from.depth ? $from.parent.attrs : state.doc.firstChild?.attrs;
  const range = commentRange(state);
  const text = selectedText(state);
  const run = (command: Command) => {
    if (view.isDestroyed) return;
    command(view.state, view.dispatch, view);
    view.focus();
  };
  const addComment = () => range && s.modal({ type: "comment", range });
  const ask = () => s.modal({ type: "askFile", context: text });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(view.state.doc.textBetween(0, view.state.doc.content.size, "\n", "\n"));
      s.note("已复制草稿文字");
    } catch {
      s.note("复制失败，请在正文中全选并复制");
    }
  };
  return (
    <div className="writing-bar">
      <div className="writing-row">
        <div className="writing-tools" role="toolbar" aria-label="正文格式">
          <IB
            label="撤销"
            title="撤销 (Ctrl+Z)"
            icon="undo"
            disabled={!undoDepth(state)}
            onMouseDown={keepCaret}
            onClick={() => run(undo)}
          />
          <IB
            label="重做"
            title="重做 (Ctrl+Shift+Z)"
            icon="redo"
            disabled={!redoDepth(state)}
            onMouseDown={keepCaret}
            onClick={() => run(redo)}
          />
          <i />
          <Select
            size="sm"
            aria-label="正文样式"
            options={options}
            value={String(attrs?.heading ?? 0)}
            onValueChange={(v) => run(setParagraph(v === "0" ? "body" : (Number(v) as 1 | 2 | 3)))}
          />
          <i />
          {formats.map(([key, label, shortcut]) => {
            const mark = state.schema.marks[key];
            const active = empty
              ? !!mark?.isInSet(state.storedMarks ?? $from.marks())
              : !!mark && state.doc.rangeHasMark(from, to, mark);
            return (
              <IB
                key={key}
                icon={key}
                label={label}
                title={shortcut ? `${label} (${shortcut})` : label}
                aria-pressed={active}
                onMouseDown={keepCaret}
                onClick={() => run(markText(key))}
              />
            );
          })}
          <i />
          <IB
            label="项目符号"
            icon="bulletList"
            aria-pressed={attrs?.list === "bullet"}
            onMouseDown={keepCaret}
            onClick={() => run(setParagraph("bullet"))}
          />
          <IB
            label="编号列表"
            icon="numberedList"
            aria-pressed={attrs?.list === "ordered"}
            onMouseDown={keepCaret}
            onClick={() => run(setParagraph("ordered"))}
          />
          <IB label="减少缩进" icon="outdent" onMouseDown={keepCaret} onClick={() => run(setParagraph("outdent"))} />
          <IB label="增加缩进" icon="indent" onMouseDown={keepCaret} onClick={() => run(setParagraph("indent"))} />
          {!text && (
            <>
              <i />
              <IB
                label="上移"
                title="上移 (Alt+↑)"
                icon="arrowUp"
                disabled={!moveGroup("up")(state)}
                onMouseDown={keepCaret}
                onClick={() => run(moveGroup("up"))}
              />
              <IB
                label="下移"
                title="下移 (Alt+↓)"
                icon="arrowDown"
                disabled={!moveGroup("down")(state)}
                onMouseDown={keepCaret}
                onClick={() => run(moveGroup("down"))}
              />
              <IB
                label="评论本段"
                icon="comment"
                disabled={!range || !!text}
                onMouseDown={keepCaret}
                onClick={addComment}
              />
            </>
          )}
        </div>
        {text?.trim() && (
          <div className="writing-selected">
            {range && (
              <B
                flat
                icon="comment"
                aria-label="评论选文"
                title="评论选文"
                onMouseDown={keepCaret}
                onClick={addComment}
              >
                <span>评论选文</span>
              </B>
            )}
            <B flat icon="sparkle" aria-label="就选文问助手" onMouseDown={keepCaret} onClick={ask} title="就选文问助手">
              <span>问助手</span>
            </B>
            <span className="selection-count">{Array.from(text).length} 字</span>
          </div>
        )}
        <small className={cx("writing-save", status.state)} role="status">
          {status.state === "saved" && <I name="check" size={14} />}
          {labels[status.state]}
        </small>
      </div>
      {(status.state === "error" || status.state === "conflict") && (
        <div className="writing-error" role="alert">
          <b>{status.message}。草稿保留在此页。</b>
          {status.latest !== undefined && <p>最新内容为“{status.latest || "空白"}”</p>}
          <div className="toolbar wrap">
            {status.state === "error" && (
              <B sm onClick={() => void sync.flush()}>
                重试保存
              </B>
            )}
            <B sm onClick={() => void copy()}>
              复制草稿
            </B>
            <B
              sm
              onClick={() =>
                s.modal({
                  type: "confirm",
                  message: "会丢弃本页尚未保存的修改。需要保留文字时，请先复制草稿。",
                  verb: "放弃草稿",
                  action: async () => {
                    sync.discard();
                  },
                })
              }
            >
              放弃草稿
            </B>
          </div>
        </div>
      )}
    </div>
  );
}

// Chromium can deliver a shortcut before the selectionchange from Shift+End or a mouse click.
function readSelection(view: EditorView, e: KeyboardEvent) {
  if (
    e.isComposing ||
    view.composing ||
    !(e.ctrlKey || e.metaKey || ["Enter", "Tab", "Backspace", "Delete"].includes(e.key))
  )
    return false;
  const range = window.getSelection(),
    { doc, selection, tr } = view.state;
  if (
    !range?.anchorNode ||
    !range.focusNode ||
    !view.dom.contains(range.anchorNode) ||
    !view.dom.contains(range.focusNode)
  )
    return false;
  const anchor = view.posAtDOM(range.anchorNode, range.anchorOffset);
  const head = view.posAtDOM(range.focusNode, range.focusOffset);
  if (anchor === selection.anchor && head === selection.head) return false;
  if (anchor >= 0 && head >= 0 && Math.max(anchor, head) <= doc.content.size) {
    view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head))));
  }
  return false;
}
function bind(host: HTMLDivElement, doc: Doc, update: (state: EditorState) => void, status: (v: WriteStatus) => void) {
  let over: HTMLElement | undefined;
  const clear = () => {
    host.classList.remove("show-drop");
    over = undefined;
  };
  const sync: WriterSync = new WriterSync(
    doc,
    () => asLines(view.state.doc),
    (rows) => {
      const next = receiveState(view.state, rows);
      view.updateState(next);
      update(next);
    },
    status,
    () => selectedText(view.state),
  );
  const view: EditorView = new EditorView(host, {
    state: writerState(doc.lines, () => void sync.flush()),
    attributes: {
      class: "writing-body",
      role: "textbox",
      "aria-label": "文档内容",
      "aria-multiline": "true",
      spellcheck: "false",
    },
    scrollThreshold: { top: 100, bottom: 32, left: 0, right: 0 },
    scrollMargin: { top: 112, bottom: 48, left: 0, right: 0 },
    clipboardTextParser: (text) => plainPaste(text),
    clipboardTextSerializer: (slice) => slice.content.textBetween(0, slice.content.size, "\n", "\n"),
    clipboardSerializer,
    handlePaste: (current, _event, slice) => pasteBlocks(slice)(current.state, current.dispatch),
    handleKeyDown: readSelection,
    decorations,
    handleDOMEvents: {
      dragenter(_view, e) {
        if (!e.dataTransfer?.types.includes(dragType)) return false;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        return true;
      },
      dragover(_view, e) {
        if (!e.dataTransfer?.types.includes(dragType)) return false;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const to = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-block]") : undefined;
        if (to !== over) {
          clear();
          over = to ?? undefined;
          if (over) {
            const start = host.parentElement?.querySelector<HTMLElement>(".writing-grip")?.offsetTop ?? 0;
            const edge = over.offsetTop + (start < over.offsetTop ? over.offsetHeight : 0);
            host.style.setProperty("--drop-y", `${edge}px`);
            host.classList.add("show-drop");
          }
        }
        return true;
      },
      dragleave() {
        clear();
        return false;
      },
      drop(current, e) {
        clear();
        const id = e.dataTransfer?.getData(dragType);
        if (!id) return false;
        e.preventDefault();
        const to =
          e.target instanceof Element ? e.target.closest<HTMLElement>("[data-block]")?.dataset.block : undefined;
        if (to && moveGroup({ id, to })(current.state, current.dispatch)) current.focus();
        return true;
      },
      compositionstart() {
        sync.composition(true);
        return false;
      },
      compositionend() {
        queueMicrotask(() => {
          if (!view.isDestroyed) sync.composition(false);
        });
        return false;
      },
      blur() {
        s.cursor();
        void sync.flush();
        return false;
      },
      click(_view, e) {
        const id =
          e.target instanceof Element ? e.target.closest<HTMLElement>("mark[data-thread]")?.dataset.thread : undefined;
        if (id && window.getSelection()?.isCollapsed) s.set({ thread: id });
        return false;
      },
    },
    dispatchTransaction(tr) {
      const prior = view.state;
      const next = prior.apply(tr);
      view.updateState(next);
      update(next);
      if (!prior.doc.eq(next.doc)) sync.change();
      const head = next.selection.$head;
      if (head.depth && view.hasFocus()) s.cursor(head.parent.attrs.id, head.parentOffset);
    },
  });
  return { view, sync, clear };
}
function NoteRail({ doc, threads }: { doc: Doc; threads: ReturnType<typeof openNotes> }) {
  const rail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = rail.current;
    if (!area || !threads.length) return;
    const body = area.parentElement?.querySelector<HTMLElement>(".writing-body");
    if (!body) return;
    const cards = Array.from(area.querySelectorAll<HTMLElement>(".writing-note"));
    function align() {
      if (!area || !body) return;
      const start = body.getBoundingClientRect().top;
      const gap = Number.parseFloat(getComputedStyle(area).rowGap) || 0;
      let offset = 0;
      const margins = cards.map((card) => {
        const block = document.getElementById(`block-${card.dataset.source}`);
        const margin = Math.max(0, Math.round((block?.getBoundingClientRect().top ?? start) - start - offset));
        offset += margin + card.offsetHeight + gap;
        return margin;
      });
      cards.forEach((card, i) => {
        card.style.setProperty("--note-y", `${margins[i]}px`);
      });
    }
    align();
    const observer = new ResizeObserver(align);
    observer.observe(body);
    for (const card of cards) observer.observe(card);
    return () => observer.disconnect();
  }, [threads]);
  return (
    <div className="writing-notes" ref={rail}>
      {threads.map((n) => (
        <div key={n.id} className="writing-note" data-source={n.position?.block}>
          <B
            flat
            aria-label={`定位评论 ${n.quote ?? ""}`}
            onClick={() => {
              s.set({ thread: n.id });
              document.getElementById(`block-${n.position?.block}`)?.scrollIntoView({ block: "center" });
            }}
          >
            {n.quote ?? n.position?.text}
          </B>
          <Discussion note={n} doc={doc} />
        </div>
      ))}
    </div>
  );
}
export function Writer({ doc }: { doc: Doc }) {
  const v = useView();
  const container = useRef<HTMLDivElement>(null);
  const live = useRef<Editor | undefined>(undefined);
  const [state, update] = useState<EditorState>();
  const [status, setStatus] = useState<WriteStatus>({ state: "saved" });
  // The parent keys this component by file id. Renders for presence and server echoes must not recreate the view.
  const initial = useRef(doc);
  useLayoutEffect(() => {
    const host = container.current;
    if (!host) return;
    const { view, sync, clear } = bind(host, initial.current, update, setStatus);
    live.current = { view, sync };
    const handle = {
      get dirty() {
        return sync.dirty;
      },
      flush: sync.flush,
      selectedText: sync.selectedText,
      clearSelection() {
        const { doc, selection, tr } = view.state;
        if (selection.empty) return;
        view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(selection.to), -1)));
      },
    };
    s.writer = handle;
    update(view.state);
    const warn = (e: BeforeUnloadEvent) => {
      if (!sync.dirty) return;
      void sync.flush();
      e.preventDefault();
      e.returnValue = true;
    };
    const hide = () => {
      if (document.hidden) void sync.flush();
    };
    const online = () => sync.reconnect();
    window.addEventListener("beforeunload", warn);
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("dragend", clear);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("dragend", clear);
      if (s.writer === handle) s.writer = undefined;
      live.current = undefined;
      sync.dispose();
      view.destroy();
    };
  }, []);
  useLayoutEffect(() => {
    const editor = live.current;
    if (!editor) return;
    editor.sync.remote(doc);
    const source = {
      file: doc,
      thread: v.thread,
      showResolved: v.showResolved,
      peers: v.peers,
      agentCursor: v.agentCursor,
      block: v.block,
    };
    editor.view.setProps({ decorations: (state) => decorations(state, source) });
  }, [doc, v.thread, v.showResolved, v.peers, v.agentCursor, v.block]);
  useLayoutEffect(() => {
    if (v.online) live.current?.sync.reconnect();
  }, [v.online]);
  const editor = live.current;
  const active = state?.selection.$from;
  const drag = editor && active?.depth && state?.selection.empty ? editor.view.nodeDOM(active.before()) : null;
  const threads = useMemo(() => {
    const index = new Map(doc.lines.map((line, i) => [line.id, i]));
    return openNotes(doc, v.showResolved, v.thread).sort(
      (a, b) => (index.get(a.position?.block ?? "") ?? 0) - (index.get(b.position?.block ?? "") ?? 0),
    );
  }, [doc, v.thread, v.showResolved]);
  return (
    <div className="writer">
      {state && editor && <WritingTools editor={editor} state={state} status={status} />}
      <div className={cx("writing-layout", threads.length && "discussing")}>
        <div className="writing-page">
          {drag instanceof HTMLElement && (
            <B
              flat
              className="writing-grip"
              draggable
              aria-label="拖动段落"
              title="拖动调整顺序"
              style={{ top: drag.offsetTop }}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData(dragType, drag.dataset.block ?? "");
              }}
            >
              <I name="grip" size={16} />
            </B>
          )}
          <div className="writing-host" ref={container} />
        </div>
        {!!threads.length && <NoteRail doc={doc} threads={threads} />}
      </div>
    </div>
  );
}
