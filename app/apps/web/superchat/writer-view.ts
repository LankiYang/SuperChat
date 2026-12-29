import type { Node as PMNode } from "prosemirror-model";
import { type EditorState, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { session as s } from "./session";
import type { Doc, Line, Thread } from "./types";
import { fromLines } from "./writer-model";
import { selectRange } from "./writing-range";

export function openNotes(doc: Doc, showResolved: boolean, active?: string) {
  return doc.comments.filter((n) => !n.parentId && n.position && (!n.resolved || showResolved || active === n.id));
}

function cursor(pos: number, name: string, assistant = false) {
  return Decoration.widget(
    pos,
    () => {
      const el = document.createElement("span");
      el.className = assistant ? "remote-cursor agent-position" : "remote-cursor";
      el.setAttribute("aria-hidden", "true");
      el.dataset.name = name;
      return el;
    },
    { key: `${assistant}:${name}`, side: -1, ignoreSelection: true },
  );
}

// These annotations never become editable text, clipboard content or part of the revision.
export function decorations(
  { doc }: EditorState,
  source: Pick<typeof s.v, "file" | "peers" | "thread" | "showResolved" | "agentCursor" | "block"> = s.v,
) {
  const { file, peers, thread, showResolved, agentCursor, block } = source;
  if (!file) return DecorationSet.empty;
  const notes = new Map<string, Thread[]>();
  for (const note of openNotes(file, showResolved, thread)) {
    if (!note.position) continue;
    for (const position of note.positions ?? [note.position]) {
      const id = position.block;
      const list = notes.get(id) ?? [];
      list.push({ ...note, position });
      notes.set(id, list);
    }
  }
  const marks: Decoration[] = [];
  const counters: number[] = [];
  const agent = agentCursor?.version === file.version ? agentCursor : undefined;
  doc.forEach((node, pos) => {
    const { id, heading, level, list } = node.attrs;
    const attrs: Record<string, string> = {
      id: `block-${id}`,
      "data-block": id,
      style: `--level:${level}`,
      class: [
        "block",
        heading && `chapter heading-text h${heading}`,
        list,
        block === id && "searched",
        !node.content.size && doc.childCount === 1 && "writing-empty",
      ]
        .filter(Boolean)
        .join(" "),
    };
    if (heading) {
      attrs.role = "heading";
      attrs["aria-level"] = String(heading);
    }
    if (list === "ordered") {
      counters[level] = (counters[level] ?? 0) + 1;
      attrs["data-sequence"] = `${counters[level]}.`;
    }
    marks.push(Decoration.node(pos, pos + node.nodeSize, attrs));
    const start = pos + 1;
    for (const note of notes.get(id) ?? []) {
      const p = note.position;
      if (!p || p.offset < 0 || !p.text || p.offset + p.text.length > node.content.size) continue;
      if (node.textBetween(p.offset, p.offset + p.text.length, "", "\n") !== p.text) continue;
      marks.push(
        Decoration.inline(start + p.offset, start + p.offset + p.text.length, {
          nodeName: "mark",
          class: thread === note.id ? "focused" : "commented",
          "data-thread": note.id,
        }),
      );
    }
    for (const p of peers) {
      if (p.block === id && p.offset !== undefined && p.offset >= 0 && p.offset <= node.content.size)
        marks.push(cursor(start + p.offset, s.name(p.id)));
    }
    if (agent && agent.block === id && agent.offset >= 0 && agent.offset + agent.length <= node.content.size) {
      const end = start + agent.offset + agent.length;
      if (agent.length) marks.push(Decoration.inline(start + agent.offset, end, { class: "agent-change" }));
      marks.push(
        cursor(end, agent.kind === "codex" ? "Codex" : agent.kind === "claude" ? "Claude Code" : "超信助手", true),
      );
    }
  });
  return DecorationSet.create(doc, marks);
}

function offsets(doc: PMNode) {
  const map = new Map<string, number>();
  doc.forEach((node, pos) => {
    map.set(node.attrs.id, pos);
  });
  return map;
}

// Map only the spans that changed so undoing my typing cannot undo another person's edit.
export function receiveState(state: EditorState, lines: Line[]) {
  const next = fromLines(lines);
  if (next.eq(state.doc)) return state;
  const tr = state.tr;
  let first = 0,
    tail = 0;
  const a = state.doc.childCount,
    b = next.childCount;
  while (first < Math.min(a, b) && state.doc.child(first).attrs.id === next.child(first).attrs.id) first++;
  while (tail < Math.min(a, b) - first && state.doc.child(a - 1 - tail).attrs.id === next.child(b - 1 - tail).attrs.id)
    tail++;
  if (first !== a || first !== b) {
    const base = offsets(state.doc);
    const from = first < a ? (base.get(state.doc.child(first).attrs.id) ?? 0) : state.doc.content.size;
    const to = tail ? (base.get(state.doc.child(a - tail).attrs.id) ?? state.doc.content.size) : state.doc.content.size;
    const middle: PMNode[] = [];
    for (let i = first; i < b - tail; i++) middle.push(next.child(i));
    tr.replaceWith(from, to, middle);
  }
  next.forEach((node, pos, index) => {
    const old = tr.doc.child(index);
    if (node.eq(old)) return;
    if (!old.sameMarkup(node)) tr.setNodeMarkup(pos, undefined, node.attrs);
    const start = old.content.findDiffStart(node.content),
      end = old.content.findDiffEnd(node.content);
    if (start === null || !end) return;
    const overlap = Math.max(0, start - Math.min(end.a, end.b));
    tr.replaceWith(pos + 1 + start, pos + 1 + end.a + overlap, node.content.cut(start, end.b + overlap));
  });
  const positions = offsets(next);
  const mapped = (position: number) => {
    const origin = state.doc.resolve(position);
    const fallback = tr.mapping.map(position);
    if (!origin.depth) return fallback;
    const id = origin.parent.attrs.id;
    const pos = positions.get(id);
    if (pos === undefined || tr.doc.resolve(fallback).parent.attrs.id === id) return fallback;
    return pos + 1 + Math.min(origin.parentOffset, tr.doc.resolve(pos + 1).parent.content.size);
  };
  if (state.selection instanceof TextSelection) {
    const anchor = tr.doc.resolve(mapped(state.selection.anchor)),
      head = tr.doc.resolve(mapped(state.selection.head));
    tr.setSelection(TextSelection.between(anchor, head));
  }
  return state.apply(tr.setMeta("addToHistory", false));
}
export function selectedText(state: EditorState) {
  const { from, to } = state.selection;
  if (from === to) return;
  return state.doc.textBetween(from, to, "\n", "\n") || undefined;
}
export function commentRange(state: EditorState) {
  const { $from, $to } = state.selection;
  if (!$from.depth || !$to.depth) return;
  if (!$from.sameParent($to)) {
    const lines: Line[] = [];
    for (let i = $from.index(0); i <= $to.index(0); i++) {
      const n = state.doc.child(i);
      lines.push({ id: n.attrs.id, text: n.textBetween(0, n.content.size, "", "\n") });
    }
    return selectRange(lines, $from.parentOffset, $to.parentOffset);
  }
  const expected = $from.parent.textBetween(0, $from.parent.content.size, "", "\n");
  const selection = selectedText(state);
  const text = selection ?? expected;
  if (!text.trim()) return;
  return { block: $from.parent.attrs.id, text, offset: selection ? $from.parentOffset : 0, expected };
}
