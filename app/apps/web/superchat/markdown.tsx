import {
  INLINE,
  type MdBlock,
  type MdRangedBlock,
  parseMarkdown,
  parseWikiToken,
  SAFE_URL,
  TASK_ITEM,
} from "@agenteschat/ui/markdown";
import { createElement, Fragment, memo, type ReactNode } from "react";
import { session as s } from "./session";
import { IB } from "./ui";

export function CopyMarkdown({ text, code = false }: { text: string; code?: boolean }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      s.note(code ? "代码已复制" : "已复制 Markdown 原文");
    } catch {
      s.note("无法访问剪贴板，请选中文字复制");
    }
  }
  return <IB icon="copy" label={code ? "复制代码" : "复制回复"} onClick={copy} />;
}

// Model output is untrusted. Only construct text and known elements, never load an image or activate an @mention.
function link(label: string, href: string, key: number) {
  if (!SAFE_URL.test(href) || !URL.canParse(href)) return label;
  return (
    <a key={key} href={href} rel="noopener noreferrer" target="_blank" title={href}>
      {label}
    </a>
  );
}

function inline(text: string, depth = 0): ReactNode {
  if (depth >= 5) return text;
  const children: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(new RegExp(INLINE.source, "g"))) {
    const [token, code, bold, em, named, bare, wiki, strike] = match;
    const key = match.index;
    const image = named && text[key - 1] === "!";
    children.push(text.slice(at, image ? key - 1 : key));
    at = key + token.length;
    if (code) children.push(<code key={key}>{token.slice(1, -1)}</code>);
    else if (bold || em || strike) {
      const trim = em ? 1 : 2;
      children.push(
        createElement(bold ? "strong" : em ? "em" : "del", { key }, inline(token.slice(trim, -trim), depth + 1)),
      );
    } else if (named) {
      const split = named.indexOf("](");
      children.push(link(named.slice(1, split), named.slice(split + 2, -1), key));
    } else if (bare) {
      const url = bare.replace(/[，。！？；：、）】》」』”’]+$/u, "");
      children.push(link(url, url, key), bare.slice(url.length));
    } else if (wiki) children.push(parseWikiToken(wiki).label);
  }
  children.push(text.slice(at));
  return children;
}

function list(block: Extract<MdBlock, { type: "list" }>) {
  const { items, nest } = block;
  let pos = 0;
  const level = () => Math.min(nest?.[pos]?.level ?? 0, 8);
  const ordered = () => nest?.[pos]?.ordered ?? block.ordered;
  function group(depth: number): ReactNode {
    const first = pos;
    const numbers = ordered();
    const start = depth ? nest?.[first]?.start : block.start;
    const rows: ReactNode[] = [];
    while (pos < items.length && level() === depth && ordered() === numbers) {
      const i = pos++;
      const text = items[i] ?? "";
      const task = text.match(TASK_ITEM);
      const sub: ReactNode[] = [];
      while (pos < items.length && level() > depth) sub.push(group(level()));
      rows.push(
        <li key={i} className={task ? "md-task" : undefined}>
          {task && (
            <input
              type="checkbox"
              checked={task[1] !== " "}
              aria-label={task[1] === " " ? "待办" : "已完成"}
              disabled
            />
          )}
          {inline(task?.[2] ?? text)}
          {sub}
        </li>,
      );
    }
    return numbers ? (
      <ol start={start} key={first}>
        {rows}
      </ol>
    ) : (
      <ul key={first}>{rows}</ul>
    );
  }
  return group(0);
}

function blockNode(block: MdRangedBlock, depth: number): ReactNode {
  switch (block.type) {
    case "heading":
      return createElement(`h${block.level}`, null, inline(block.text));
    case "paragraph":
      return <p>{inline(block.text)}</p>;
    case "list":
      return list(block);
    case "rule":
      return <hr />;
    case "quote":
      return <blockquote>{blocks(block.text, depth + 1)}</blockquote>;
    case "details":
      return (
        <details>
          <summary>{inline(block.summary || "展开详情")}</summary>
          {blocks(block.body, depth + 1)}
        </details>
      );
    case "embed":
      return <p>{block.target}</p>;
    case "code":
      return (
        <div className="md-code">
          <div>
            <span>{block.lang || "代码"}</span>
            <CopyMarkdown text={block.text} code />
          </div>
          <pre>
            <code>{block.text}</code>
          </pre>
        </div>
      );
    case "table": {
      const row = (cells: string[], header = false) =>
        cells.map((value, column) =>
          createElement(
            header ? "th" : "td",
            {
              key: column,
              scope: header ? "col" : undefined,
              style: { textAlign: block.align[column] },
            },
            inline(value),
          ),
        );
      return (
        <div className="md-table">
          <table>
            <thead>
              <tr>{row(block.header, true)}</tr>
            </thead>
            <tbody>
              {block.rows.map((cells, index) => {
                const sourceLine = block.range[0] + 2 + index;
                return <tr key={sourceLine}>{row(cells)}</tr>;
              })}
            </tbody>
          </table>
        </div>
      );
    }
  }
}

function blocks(text: string, depth = 0): ReactNode {
  if (depth >= 5) return <p>{text}</p>;
  return parseMarkdown(text, { breaks: true, details: true, ranges: true }).map((block) => (
    <Fragment key={block.range[0]}>{blockNode(block, depth)}</Fragment>
  ));
}

export const MarkdownReply = memo(function MarkdownReply({ text }: { text: string }) {
  return (
    <div className="assistant-text" aria-live="polite">
      {blocks(text)}
    </div>
  );
});
