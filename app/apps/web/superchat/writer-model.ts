import { baseKeymap, toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { InputRule, inputRules, undoInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { DOMSerializer, Fragment, type Node as PMNode, Schema, Slice } from "prosemirror-model";
import { type Command, EditorState, Plugin, TextSelection } from "prosemirror-state";
import { type InlineStyle, inlineKinds, type Line } from "./types";

const uuid = () => crypto.randomUUID();
type Kind = (typeof inlineKinds)[number];
export const paperSchema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: { id: { default: null }, heading: { default: 0 }, list: { default: null }, level: { default: 0 } },
      parseDOM: [
        {
          tag: "p",
          getAttrs: (el) => {
            const item = el.closest("li");
            const list = item ? (item.parentElement?.tagName === "OL" ? "ordered" : "bullet") : null;
            const level = Number(el.dataset.indent);
            return { list, level: Number.isInteger(level) && level >= 0 && level <= 4 ? level : 0 };
          },
        },
        { tag: "div" },
        {
          tag: "li",
          getAttrs: (el) => ({
            list: el.parentElement?.tagName === "OL" ? "ordered" : "bullet",
            level: /^[1-4]$/.test(el.dataset.indent ?? "") ? Number(el.dataset.indent) : 0,
          }),
        },
        ...[1, 2, 3, 4, 5, 6].map((n) => ({ tag: `h${n}`, attrs: { heading: Math.min(3, n) } })),
      ],
      toDOM: () => ["p", { class: "prose" }, 0],
    },
    text: { group: "inline" },
    hard_break: {
      inline: true,
      group: "inline",
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
      leafText: () => "\n",
    },
  },
  marks: {
    bold: {
      parseDOM: [
        { tag: "strong" },
        { tag: "b" },
        { style: "font-weight", getAttrs: (v) => (/^(bold|[6-9]00)$/.test(v) ? null : false) },
      ],
      toDOM: () => ["strong", 0],
    },
    italic: { parseDOM: [{ tag: "em" }, { tag: "i" }, { style: "font-style=italic" }], toDOM: () => ["em", 0] },
    underline: { parseDOM: [{ tag: "u" }, { style: "text-decoration=underline" }], toDOM: () => ["u", 0] },
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "del" }, { style: "text-decoration=line-through" }],
      toDOM: () => ["s", 0],
    },
  },
});

const baseClipboard = DOMSerializer.fromSchema(paperSchema);
export const clipboardSerializer = new DOMSerializer(
  {
    ...baseClipboard.nodes,
    paragraph(node) {
      const { list, heading, level } = node.attrs;
      if (heading) return [`h${heading}`, 0];
      const attrs = level ? { "data-indent": String(level) } : {};
      if (list) return [list === "ordered" ? "ol" : "ul", ["li", attrs, 0]];
      return ["p", attrs, 0];
    },
  },
  baseClipboard.marks,
);

// A fully selected line (including an empty document) can adopt the first
// pasted heading or list. Inside a sentence, use ProseMirror's open-slice join.
export function pasteBlocks(slice: Slice): Command {
  return (state, dispatch) => {
    const { $from, $to } = state.selection;
    const first = slice.content.firstChild;
    if (
      !$from.depth ||
      !$to.depth ||
      $from.parentOffset !== 0 ||
      $to.parentOffset !== $to.parent.content.size ||
      !first?.isTextblock ||
      (!first.attrs.heading && !first.attrs.list && !first.attrs.level && slice.content.childCount === 1)
    )
      return false;
    const blocks: PMNode[] = [];
    slice.content.forEach((node, _offset, index) => {
      if (node.isTextblock)
        blocks.push(
          node.type.create({ ...node.attrs, id: index === 0 ? $from.parent.attrs.id : uuid() }, node.content),
        );
    });
    if (blocks.length !== slice.content.childCount) return false;
    const start = $from.before(),
      tr = state.tr.replaceWith(start, $to.after(), blocks);
    const end = start + blocks.reduce((count, block) => count + block.nodeSize, 0) - 1;
    tr.setSelection(TextSelection.create(tr.doc, end));
    dispatch?.(tr.setMeta("paste", true).setMeta("uiEvent", "paste").scrollIntoView());
    return true;
  };
}
function nodeFor(line: Line) {
  const { text, styles = [] } = line;
  const points = new Set([0, text.length]);
  for (const { from, to } of styles) {
    points.add(from);
    points.add(to);
  }
  for (const br of text.matchAll(/\n/g)) {
    points.add(br.index);
    points.add(br.index + 1);
  }
  const stops = [...points].sort((a, b) => a - b);
  const children: PMNode[] = [];
  for (const [i, start] of stops.entries()) {
    if (start >= text.length) break;
    const value = text.slice(start, stops[i + 1]);
    if (value === "\n") children.push(paperSchema.node("hard_break"));
    else if (value)
      children.push(
        paperSchema.text(
          value,
          styles.filter((s) => s.from <= start && start < s.to).map((s) => paperSchema.mark(s.kind)),
        ),
      );
  }
  return paperSchema.node(
    "paragraph",
    { id: line.id, heading: line.heading ?? 0, list: line.list ?? null, level: line.level ?? 0 },
    children,
  );
}
export function fromLines(lines: Line[]) {
  return paperSchema.node("doc", null, lines.map(nodeFor));
}
export function asLines(doc: PMNode): Line[] {
  const rows: Line[] = [];
  doc.forEach((node) => {
    const { id, heading, list, level } = node.attrs;
    const row: Line = { id, text: node.textBetween(0, node.content.size, "", "\n") };
    if (heading) row.heading = heading;
    if (list) row.list = list;
    if (level) row.level = level;
    const styles: InlineStyle[] = [];
    for (const kind of inlineKinds) {
      node.forEach((child, offset) => {
        if (!child.isText || !paperSchema.marks[kind].isInSet(child.marks)) return;
        const last = styles.at(-1);
        if (last?.kind === kind && last.to === offset) last.to += child.nodeSize;
        else styles.push({ kind, from: offset, to: offset + child.nodeSize });
      });
    }
    if (styles.length) row.styles = styles;
    rows.push(row);
  });
  return rows;
}

// Paste never imports server identifiers. Splitting and duplicating content also creates fresh ids.
const ids = new Plugin({
  appendTransaction(transactions, _old, state) {
    if (!transactions.some((tr) => tr.docChanged)) return null;
    const { tr } = state;
    const seen = new Set<string>();
    state.doc.forEach((node, offset) => {
      let id = node.attrs.id;
      if (!id || seen.has(id)) {
        id = uuid();
        tr.setNodeAttribute(offset, "id", id);
      }
      seen.add(id);
    });
    return tr.docChanged ? tr : null;
  },
});
export function plainPaste(text: string) {
  const rows = text
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((value) => {
      const heading = /^(#{1,3})\s+(.+)$/u.exec(value);
      const list = /^(\s*)([-*]|\d+\.)\s+(.+)$/u.exec(value);
      if (heading?.[1] && heading[2]) return nodeFor({ id: uuid(), text: heading[2], heading: heading[1].length });
      if (list?.[2] && list[3])
        return nodeFor({
          id: uuid(),
          text: list[3],
          list: list[2].endsWith(".") ? "ordered" : "bullet",
          level: Math.min(4, Math.floor((list[1]?.length ?? 0) / 2)),
        });
      return nodeFor({ id: uuid(), text: value });
    });
  return Slice.maxOpen(Fragment.from(rows));
}

export type ParagraphStyle = "body" | "bullet" | "ordered" | "indent" | "outdent" | 1 | 2 | 3;
export const setParagraph =
  (style: ParagraphStyle): Command =>
  (state, dispatch) => {
    const { from, to, $from } = state.selection;
    const { tr } = state;
    const clear = $from.parent.attrs.list === style;
    state.doc.nodesBetween(from, to, (node, pos, _parent, index) => {
      if (!node.isTextblock) return true;
      const attrs = { ...node.attrs };
      if (style === "indent" || style === "outdent") {
        if (attrs.heading) return false;
        const previous = index > 0 ? tr.doc.child(index - 1) : null;
        const max = previous ? Math.min(4, previous.attrs.level + 1) : 0;
        attrs.level = style === "indent" ? Math.min(max, attrs.level + 1) : Math.max(0, attrs.level - 1);
      } else if (style === "bullet" || style === "ordered") {
        attrs.heading = 0;
        attrs.list = clear ? null : style;
      } else {
        attrs.heading = style === "body" ? 0 : style;
        attrs.list = null;
        attrs.level = 0;
      }
      if (node.attrs.heading !== attrs.heading || node.attrs.level !== attrs.level || node.attrs.list !== attrs.list)
        tr.setNodeMarkup(pos, undefined, attrs);
      return false;
    });
    if (!tr.docChanged) return false;
    dispatch?.(tr.scrollIntoView());
    return true;
  };
const enter: Command = (state, dispatch) => {
  const tr = state.tr.deleteSelection();
  const { $from } = tr.selection;
  if (!$from.depth) return false;
  const { heading, list, level } = $from.parent.attrs;
  if (!$from.parent.content.size && (heading || list || level)) {
    tr.setNodeMarkup($from.before(), undefined, { id: $from.parent.attrs.id });
  } else if ($from.parentOffset === 0 && $from.parent.content.size) {
    tr.insert($from.before(), paperSchema.node("paragraph", { id: uuid(), list, level }));
    tr.setSelection(TextSelection.create(tr.doc, $from.pos + 2));
  } else {
    tr.split($from.pos, 1, [
      {
        type: paperSchema.nodes.paragraph,
        attrs: { id: uuid(), list, level, heading: $from.parentOffset === $from.parent.content.size ? 0 : heading },
      },
    ]);
  }
  dispatch?.(tr.scrollIntoView());
  return true;
};
const backspace: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0) return false;
  if ($from.parent.attrs.level) return setParagraph("outdent")(state, dispatch);
  if ($from.parent.attrs.list || $from.parent.attrs.heading) return setParagraph("body")(state, dispatch);
  return false;
};
const shortcuts = inputRules({
  rules: [
    new InputRule(/^(#{1,3}|[-*]|1\.)\s$/u, (state, match, start, end) => {
      const { $from } = state.selection;
      const mark = match[1] ?? "";
      if ($from.parentOffset !== mark.length) return null;
      const heading = mark[0] === "#" ? mark.length : 0;
      return state.tr.delete(start, end).setNodeMarkup($from.before(), undefined, {
        id: $from.parent.attrs.id,
        heading,
        list: heading ? null : mark === "1." ? "ordered" : "bullet",
      });
    }),
  ],
});
// Treat an indented group as one unit, including when the destination has children.
export function moveGroup(target: "up" | "down" | { id: string; to: string }): Command {
  return (state, dispatch) => {
    const nodes: PMNode[] = [];
    const positions: number[] = [];
    state.doc.forEach((node, offset) => {
      nodes.push(node);
      positions.push(offset);
    });
    positions.push(state.doc.content.size);
    const { $from } = state.selection;
    const i = typeof target === "string" ? $from.index(0) : nodes.findIndex((n) => n.attrs.id === target.id);
    if (i < 0 || !nodes[i]) return false;
    const level = nodes[i].attrs.level;
    let end = i + 1;
    while (end < nodes.length && nodes[end]?.attrs.level > level) end++;
    let j =
      typeof target === "string" ? (target === "up" ? i - 1 : end) : nodes.findIndex((n) => n.attrs.id === target.to);
    if (j < 0 || j >= nodes.length || (i <= j && j < end)) return false;
    if (j < i) while (j > 0 && nodes[j]?.attrs.level > level) j--;
    else {
      j++;
      while (j < nodes.length && nodes[j]?.attrs.level > level) j++;
    }
    if (!dispatch) return true;
    const start = positions[i] ?? 0,
      stop = positions[end] ?? 0,
      dest = positions[j] ?? 0;
    const at = j < i ? dest : dest - (stop - start);
    const tr = state.tr.delete(start, stop).insert(at, nodes.slice(i, end));
    tr.setSelection(TextSelection.create(tr.doc, at + 1 + (i === $from.index(0) ? $from.parentOffset : 0)));
    dispatch(tr.scrollIntoView());
    return true;
  };
}
export const markText = (kind: Kind) => toggleMark(paperSchema.marks[kind]);
export function writerState(lines: Line[], save: () => void) {
  return EditorState.create({
    schema: paperSchema,
    doc: fromLines(lines),
    plugins: [
      ids,
      history({ depth: 100 }),
      shortcuts,
      keymap({
        "Mod-a": (state, dispatch, view) => {
          dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, 1, state.doc.content.size - 1)));
          // A just-closed dialog may have restored the old model selection before the browser's click is observed.
          if (dispatch) view?.focus();
          return true;
        },
        "Mod-z": undo,
        "Shift-Mod-z": redo,
        "Mod-y": redo,
        "Mod-s": () => {
          save();
          return true;
        },
        "Alt-ArrowUp": moveGroup("up"),
        "Alt-ArrowDown": moveGroup("down"),
        "Mod-b": markText("bold"),
        "Mod-i": markText("italic"),
        "Mod-u": markText("underline"),
        "Mod-Shift-7": setParagraph("ordered"),
        "Mod-Shift-8": setParagraph("bullet"),
        "Mod-Alt-0": setParagraph("body"),
        "Mod-Alt-1": setParagraph(1),
        "Mod-Alt-2": setParagraph(2),
        "Mod-Alt-3": setParagraph(3),
        Enter: enter,
        "Shift-Enter": (state, dispatch) => {
          dispatch?.(state.tr.replaceSelectionWith(paperSchema.node("hard_break")).scrollIntoView());
          return true;
        },
        Backspace: (state, dispatch, view) => undoInputRule(state, dispatch, view) || backspace(state, dispatch),
        Tab: setParagraph("indent"),
        "Shift-Tab": setParagraph("outdent"),
      }),
      keymap(baseKeymap),
    ],
  });
}
