import { type CSSProperties, type DragEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import Cover from "./Cover";
import { previewLines } from "./changes";
import { session as s, useView } from "./session";
import { TaskActions } from "./task";
import { Discussion, InlineText, Preview, selection } from "./thread";
import { type Doc, fileKinds, type Line, type Position, roles, type Task } from "./types";
import { Avatar, B, cx, Empty, I, IB, Spinner, Stamp, Textarea } from "./ui";
import { WorkbookPanel } from "./workbook";

function InlineEditor({ line, done }: { line: Line; done: () => void }) {
  const [value, setValue] = useState(line.text);
  const [original] = useState(line.text);
  const { busy } = useView();
  const conflict = line.text !== original;
  const save = () =>
    s.action(async () => {
      if (original !== value) await s.edit({ op: "edit", id: line.id, expected: original, text: value });
      done();
    });
  return (
    <div className="editing">
      <Textarea
        aria-label="编辑段落"
        autoFocus
        autoGrow
        value={value}
        rows={2}
        maxLength={10000}
        onChange={(e) => setValue(e.currentTarget.value)}
        onSelect={(e) => s.cursor(line.id, e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") done();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (!conflict) void save();
          }
        }}
      />
      {conflict && <p className="form-error">同事已修改本段，已保留你的草稿。最新内容为“{line.text}”</p>}
      <div className="inlineactions">
        <B sm disabled={busy} onClick={done}>
          取消
        </B>
        <B sm primary disabled={busy || conflict} onClick={save}>
          保存
        </B>
      </div>
    </div>
  );
}
type Selected = Position & { expected: string };
function Block({
  doc,
  line,
  preview,
  pick,
  setPick,
}: {
  doc: Doc;
  line: Line;
  preview?: Task;
  pick?: Selected;
  setPick: (p?: Selected) => void;
}) {
  const v = useView();
  const ref = useRef<HTMLParagraphElement>(null);
  const [writing, edit] = useState(false),
    [over, setOver] = useState(false);
  const canEdit = doc.role === "edit" && !v.preview;
  const canComment = (doc.role === "edit" || doc.role === "comment") && !v.preview;
  const threads = doc.comments.filter(
    (n) => !n.parentId && n.position?.block === line.id && (!n.resolved || v.showResolved || v.thread === n.id),
  );
  const selected = !v.preview && pick?.block === line.id && pick.expected === line.text ? pick : undefined;
  function mark() {
    if (!ref.current) return;
    setPick(!v.preview ? selection(ref.current, line) : undefined);
    const cursor = window.getSelection();
    if (!cursor?.rangeCount || !cursor.anchorNode || !ref.current.contains(cursor.anchorNode)) return;
    const range = cursor.getRangeAt(0).cloneRange();
    range.selectNodeContents(ref.current);
    range.setEnd(cursor.anchorNode, cursor.anchorOffset);
    s.cursor(line.id, range.toString().length);
  }
  function drop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    const dragged = e.dataTransfer.getData("application/x-superchat-block");
    if (!canEdit || !dragged || dragged === line.id) return;
    void s.action(() => s.edit({ op: "drag", id: dragged, to: line.id, version: doc.version }));
  }
  function openTools() {
    s.modal({ type: "write", line });
  }
  const order = doc.lines
    .slice(0, doc.lines.indexOf(line) + 1)
    .filter((l) => l.list === "ordered" && l.level === line.level).length;
  const style = { "--level": line.level ?? 0 } as CSSProperties;
  return (
    <article
      id={`block-${line.id}`}
      className={cx(
        "block",
        line.heading && "chapter",
        line.list,
        over && "drag-over",
        v.block === line.id && "searched",
      )}
      style={style}
      onDragOver={(e) => {
        if (canEdit && e.dataTransfer.types.includes("application/x-superchat-block")) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      {writing && canEdit ? (
        <InlineEditor
          line={line}
          done={() => {
            edit(false);
            s.cursor();
          }}
        />
      ) : (
        <div className="paragraph" data-sequence={line.list === "ordered" ? `${order}.` : undefined}>
          {canEdit && (
            <B
              flat
              className="grab-block"
              draggable
              title="拖动段落，点击管理"
              aria-label="段落操作"
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-superchat-block", line.id);
              }}
              onClick={openTools}
            >
              <I name="grip" size={16} />
            </B>
          )}
          <p
            className={cx("prose", line.heading && "heading-text", `h${line.heading ?? 0}`)}
            ref={ref}
            onMouseUp={mark}
            onKeyUp={mark}
            onTouchEnd={() => setTimeout(mark, 120)}
            onDoubleClick={() => {
              if (canEdit && !window.getSelection()?.toString()) {
                setPick();
                edit(true);
              }
            }}
          >
            <InlineText line={line} threads={threads} preview={preview} peers={v.peers} />
            {!line.text && <span className="blank">空段落</span>}
          </p>
          {canEdit ? (
            <IB
              label="编辑段落"
              className="blockmenu smallicon"
              icon="edit"
              onClick={() => {
                setPick();
                edit(true);
                s.cursor(line.id, 0);
              }}
            />
          ) : canComment && line.text ? (
            <IB
              label="评论本段"
              icon="comment"
              className="blockmenu smallicon"
              onClick={() =>
                s.modal({ type: "comment", range: { block: line.id, expected: line.text, text: line.text, offset: 0 } })
              }
            />
          ) : null}
          {selected && (
            <div className="selectionbtn">
              {canComment && (
                <B
                  flat
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => {
                    window.getSelection()?.removeAllRanges();
                    setPick();
                    s.modal({ type: "comment", range: selected });
                  }}
                >
                  <I name="comment" size={14} />
                  评论选文
                </B>
              )}
              <B
                flat
                icon="sparkle"
                aria-label="就选文问助手"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => {
                  window.getSelection()?.removeAllRanges();
                  setPick();
                  s.modal({ type: "askFile", context: selected.text });
                }}
              >
                问助手
              </B>
            </div>
          )}
        </div>
      )}
      {preview?.plan?.block === line.id && <Preview task={preview} />}
      {threads.map((n) => (
        <Discussion key={n.id} note={n} doc={doc} />
      ))}
    </article>
  );
}
function Head({ doc, task }: { doc: Doc; task?: Task }) {
  const v = useView();
  const active = !!task && v.preview === task.id;
  const notes = doc.comments.filter((n) => !n.parentId && !n.resolved).length;
  return (
    <header className="panehead dochead">
      <IB label="返回" icon="chevronLeft" className="doc-back" onClick={s.closeFile} />
      <div className="filelabel">
        <I name={doc.kind === "sheet" ? "spreadsheet" : doc.kind === "base" ? "grid" : "document"} size={16} />
        <b>{task ? (doc.book ? "表格预览" : "文档预览") : (fileKinds[doc.kind] ?? "文档")}</b>
      </div>
      <span className="spacer" />
      {task ? (
        <div className="basepicker">
          <B flat aria-pressed={!active} onClick={() => s.set({ preview: undefined })}>
            原文
          </B>
          <B flat aria-pressed={!!active} onClick={() => s.set({ preview: task.id })}>
            修改预览
          </B>
        </div>
      ) : (
        <>
          {doc.owner === s.data.me.userId && (
            <IB label="文档权限" icon="members" onClick={() => s.modal({ type: "share" })} />
          )}
          <IB label="文档评论" className="commentbtn" onClick={() => s.modal({ type: "threads" })}>
            <I name="comment" size={16} />
            {notes || ""}
          </IB>
          <IB label="版本记录" icon="clock" onClick={() => s.modal({ type: "history" })} />
        </>
      )}
      {task && <IB label="版本记录" icon="clock" onClick={() => s.modal({ type: "history" })} />}
      {v.section === "chat" && (
        <IB
          label={v.full ? "退出全屏" : "全屏文档"}
          className="expandfile"
          icon={v.full ? "shrink" : "expand"}
          onClick={() => s.set({ full: !v.full })}
        />
      )}
      <IB label="关闭文档" className="closefile" icon="close" onClick={s.closeFile} />
    </header>
  );
}
export function DocumentPanel() {
  const v = useView();
  const [pick, setPick] = useState<Selected>();
  const paper = useRef<HTMLDivElement>(null);
  const lastScroll = useRef(-1);
  const doc = v.file;
  const last = v.preview
    ? s.job(v.preview)
    : v.messages
        .slice()
        .reverse()
        .find((m) => m.request?.fileId === v.fileId && m.request?.status === "pending" && m.request.mine)?.request;
  const task =
    v.section === "chat" &&
    last?.mine &&
    last.status === "pending" &&
    last.fileId === v.fileId &&
    (last.plan?.grid
      ? last.plan.grid.base === doc?.version
      : last.plan?.patch
        ? last.plan.patch.base === doc?.version
        : last.plan?.line !== undefined && last.plan.line === doc?.lines.find((l) => l.id === last.plan?.block)?.text)
      ? last
      : undefined;
  const preview = v.preview === task?.id ? task : undefined;
  // Request events and the committed workbook can arrive in either order. Never flash an
  // editable copy of the previous version in between the two.
  const syncing = !!(
    v.preview &&
    last?.mine &&
    last.fileId === v.fileId &&
    last.plan?.grid &&
    last.plan.grid.base === doc?.version &&
    (last.status === "running" || last.plan.edited)
  );
  const block = v.thread ? doc?.comments.find((x) => x.id === v.thread)?.position?.block : v.block;
  useEffect(() => {
    if (v.preview && !task && doc && !v.loading && !syncing) s.set({ preview: undefined });
  }, [v.preview, task, doc, v.loading, syncing]);
  const documentId = doc?.id;
  useLayoutEffect(() => {
    if (!documentId) return;
    const requested = lastScroll.current !== v.attention;
    lastScroll.current = v.attention;
    const focus = v.thread ? document.getElementById(`note-${v.thread}`) : null;
    const target = block ? document.getElementById(`block-${block}`) : null;
    const el = target ?? focus;
    if (el) {
      const pos = el.getBoundingClientRect();
      const scroll = paper.current;
      if (scroll) {
        const top = scroll.getBoundingClientRect().top;
        scroll.scrollTop += pos.top - top - Math.max(28, Math.min(110, scroll.clientHeight * 0.21));
        if (focus && focus.getBoundingClientRect().bottom > top + scroll.clientHeight)
          focus.scrollIntoView({ block: "nearest" });
      }
    } else if (requested && !v.thread && paper.current) paper.current.scrollTop = 0;
  }, [documentId, block, v.thread, v.attention]);
  if (v.fileError)
    return (
      <section className="docpane">
        <Empty title={v.fileError}>
          <B onClick={() => s.document()}>重试</B>
          <B onClick={s.closeFile}>返回</B>
        </Empty>
      </section>
    );
  if (!doc)
    return (
      <section className="docpane">
        <Spinner label="正在打开文档" />
      </section>
    );
  if (doc.book)
    return (
      <section className="docpane book-pane" aria-label={fileKinds[doc.kind]}>
        <Head doc={doc} task={task} />
        {syncing ? (
          <Spinner label="正在同步表格新版本" />
        ) : (
          <WorkbookPanel key={doc.id} doc={doc} book={doc.book} preview={preview} block={block} />
        )}
        {task && (
          <div className="mobileapprove">
            <TaskActions task={task} details />
          </div>
        )}
      </section>
    );
  const visible = preview?.plan?.patch ? { ...doc, lines: previewLines(doc.lines, preview.plan.patch) } : doc;
  const orphans = doc.comments.filter(
    (n) => !n.parentId && !n.position && (!n.resolved || v.showResolved || v.thread === n.id),
  );
  return (
    <section className="docpane" aria-label="文档正文">
      <Head doc={doc} task={task} />
      <div className="docscroll" ref={paper}>
        <Cover color={v.color} theme={v.theme} />
        <div className="paper">
          <div className="paper-heading">
            <h1>{doc.title}</h1>
            {doc.role === "edit" && !preview && (
              <IB
                icon="edit"
                label="重命名文档"
                className="smallicon"
                onClick={() => s.modal({ type: "write", rename: true })}
              />
            )}
          </div>
          <div className="bydoc">
            <Avatar person={doc.owner} size={21} />
            <span>{s.name(doc.owner)}</span>
            <i>·</i>
            <Stamp at={doc.updatedAt} />
            <span>更新</span>
            <span className="spacer" />
            {!preview && (
              <B
                flat
                className="ask-file"
                icon="sparkle"
                sm
                onClick={() =>
                  s.modal({
                    type: "askFile",
                    context: doc.lines.some((l) => l.id === pick?.block && l.text === pick.expected)
                      ? pick?.text
                      : undefined,
                  })
                }
              >
                问助手
              </B>
            )}
            <small>{roles[doc.role]}</small>
            <B flat className="linkbtn" onClick={() => s.modal({ type: "history" })}>
              v{doc.version}
            </B>
          </div>
          {!!v.peers.length && (
            <div className="people-here">
              {v.peers.slice(0, 5).map((p) => (
                <Avatar key={p.id} person={p.id} size={20} />
              ))}
              <small>{v.peers.length} 位同事正在查看</small>
            </div>
          )}
          {visible.lines.map((line) => (
            <Block
              key={line.id}
              doc={visible}
              line={line}
              preview={preview?.plan?.patch || preview?.plan?.block === line.id ? preview : undefined}
              pick={pick}
              setPick={setPick}
            />
          ))}
          {doc.role === "edit" && !preview && (
            <B flat className="append" icon="plus" onClick={() => s.modal({ type: "write" })}>
              添加段落
            </B>
          )}
          {orphans.map((n) => (
            <Discussion key={n.id} note={n} doc={doc} />
          ))}
        </div>
      </div>
      {task && (
        <div className="mobileapprove">
          <TaskActions task={task} details />
        </div>
      )}
    </section>
  );
}
