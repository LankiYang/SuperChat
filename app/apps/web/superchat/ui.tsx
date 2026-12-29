import {
  Button,
  type ButtonProps,
  CloseButton,
  Dialog,
  DialogBody,
  Icon,
  type IconName,
  Input,
  Locked,
  Select,
  Textarea,
} from "@agenteschat/ui";
import { type CSSProperties, type ReactNode, useState } from "react";
import { session as s, useView } from "./session";
import type { Identity, Kind, Palette, Person, Room, Status } from "./types";
import { labels } from "./types";

export { Input, Locked, Select, Textarea };
export type Glyph = IconName;
export const cx = (...names: unknown[]) => names.filter(Boolean).join(" ");
export function I({ name, size = 18 }: { name: Glyph; size?: 14 | 16 | 18 | 20 }) {
  return <Icon name={name} size={size} />;
}
type ActionProps = Omit<ButtonProps, "variant" | "icon" | "size"> & {
  icon?: Glyph;
  primary?: boolean;
  sm?: boolean;
  flat?: boolean;
};
export function B({ className, icon, primary, sm, flat, children, ...rest }: ActionProps) {
  return (
    <Button variant="bare" className={cx(!flat && "btn", sm && "sm", primary && "primary", className)} {...rest}>
      {icon && <I name={icon} size={sm ? 14 : 16} />}
      {children}
    </Button>
  );
}
export function IB({ label, icon, className, children, ...rest }: ActionProps & { label: string }) {
  if (icon === "close" && !children)
    return <CloseButton label={label} title={label} className={cx("ib", className)} {...rest} />;
  return (
    <Button variant="bare" title={label} aria-label={label} className={cx("ib", className)} {...rest}>
      {icon ? <I name={icon} /> : children}
    </Button>
  );
}
export function Brand({ size = 38 }: { size?: number }) {
  const { color } = useView();
  return <img className="brand" src={brandIcon(color)} width={size} height={size} alt="超信 SuperChat" />;
}
export const brandIcon = (color: Palette) => (color === "leaf" ? "/leaf.svg" : "/superchat.svg");
const pictures = new Set(["chen", "li", "yu", "zhou", "guo", "xia", "he"]);
const robot: Record<Kind, Glyph> = { official: "sparkle", codex: "brainCodex", claude: "brainClaudeCode" };
export function Avatar({
  person,
  room,
  kind,
  size = 36,
  online,
}: {
  person?: string | Person;
  room?: Room;
  kind?: Kind;
  size?: number;
  online?: boolean;
}) {
  const tool = s.tool(room?.agentId);
  const type = kind ?? tool?.kind;
  const peer = room?.kind === "dm" ? room.members.find((m) => m !== s.v.me?.userId) : undefined;
  const p = typeof person === "object" ? person : s.person(person ?? peer);
  const group = room?.kind === "channel";
  const logo = room?.icon;
  const key =
    type ??
    (group
      ? logo === "layers"
        ? "product"
        : logo === "growth"
          ? "ops"
          : logo === "pen"
            ? "design"
            : "team"
      : (p?.avatar ?? "person"));
  const style = { "--size": `${size}px` } as CSSProperties;
  const badge = online ?? tool?.online;
  return (
    <span
      aria-hidden="true"
      className={cx("avatar", `a-${key}`, type ? "robot" : group ? "groupmark" : "person")}
      style={style}
    >
      {type ? (
        <I name={robot[type]} size={20} />
      ) : group ? (
        <I
          name={
            logo === "layers"
              ? "layers"
              : logo === "growth"
                ? "chart"
                : logo === "pen"
                  ? "pen"
                  : logo === "building"
                    ? "home"
                    : "members"
          }
          size={20}
        />
      ) : p?.avatar && pictures.has(p.avatar) ? (
        <img draggable={false} alt="" src={`/${p.avatar}.svg`} />
      ) : (
        <span className="monogram">{(p?.name ?? "同").slice(-2)}</span>
      )}
      {badge !== undefined && <i className={cx("presence", badge && "on")} />}
    </span>
  );
}
export function Stamp({ at, full = false }: { at: string; full?: boolean }) {
  const d = new Date(at),
    now = new Date();
  const time = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  const value = d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  return (
    <time dateTime={at} title={d.toLocaleString("zh-CN")}>
      {full ? `${value} ${time}` : d.toDateString() === now.toDateString() ? time : value}
    </time>
  );
}
export function StateTag({ status }: { status: Status }) {
  const busy = ["planning", "running", "writing", "notifying"].includes(status);
  const waiting = ["which", "pending", "person", "block"].includes(status);
  const ok = status === "done";
  return (
    <span className={cx("statetag", busy ? "loading" : waiting ? "waiting" : ok ? "success" : "warning")}>
      <I size={14} name={busy ? "spinner" : waiting ? "clock" : ok ? "check" : "info"} />
      {labels[status]}
    </span>
  );
}
export function By({
  externalName,
  id,
  agent,
  identity = "owner",
  kind,
}: {
  id: string;
  agent?: string;
  identity?: Identity;
  kind?: Kind;
  externalName?: string | null;
}) {
  if (externalName)
    return (
      <>
        {s.name(id)} · 外部 Agent（{externalName}）
      </>
    );
  if (!agent || identity === "owner") return <>{s.name(id)}</>;
  const title = s.tool(agent)?.name ?? (kind === "codex" ? "Codex" : kind === "claude" ? "Claude Code" : "智能助手");
  return (
    <>
      {identity === "both" ? `${s.name(id)} · ` : ""}
      {title}
    </>
  );
}
export function Empty({ icon = "inbox", title, children }: { icon?: Glyph; title: string; children?: ReactNode }) {
  return (
    <div className="empty-view">
      <I name={icon} size={20} />
      <b>{title}</b>
      {children}
    </div>
  );
}
export function Panel({
  title,
  size = "sm",
  children,
  hint,
}: {
  title: string;
  size?: "sm" | "md" | "lg";
  children: ReactNode;
  hint?: string;
}) {
  const { busy, error } = useView();
  return (
    <Dialog
      className="sc-dialog"
      open
      title={title}
      size={size}
      description={hint}
      closeLabel="关闭"
      closeDisabled={busy}
      onOpenChange={(open) => {
        if (!open && !busy) s.modal();
      }}
    >
      <DialogBody>
        <div className="sc-body">
          <Locked when={busy}>{children}</Locked>
          {error && (
            <div role="alert" className="form-error">
              {error}
            </div>
          )}
        </div>
      </DialogBody>
    </Dialog>
  );
}
export function Actions({
  name,
  disabled,
  danger,
  onClick,
}: {
  name: string;
  disabled?: boolean;
  danger?: boolean;
  onClick?: () => void;
}) {
  const { busy } = useView();
  return (
    <div className="dialogbuttons">
      <B onClick={() => s.modal()}>取消</B>
      <B
        disabled={disabled || busy}
        loading={busy}
        primary={!danger}
        className={danger ? "red-action" : ""}
        type={onClick ? "button" : "submit"}
        onClick={onClick}
      >
        {name}
      </B>
    </div>
  );
}
export function Search({
  value,
  onChange,
  placeholder = "搜索",
  focus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  focus?: boolean;
}) {
  return (
    <div className="find-input">
      <I name="search" size={16} />
      <Input
        aria-label={placeholder}
        placeholder={placeholder}
        autoFocus={focus}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
      {value && <IB icon="close" label="清空" onClick={() => onChange("")} />}
    </div>
  );
}
export function People({
  filter,
  onChoose,
  children,
  query = "",
}: {
  filter?: (p: Person) => boolean;
  onChoose: (p: Person) => void;
  children?: (p: Person) => ReactNode;
  query?: string;
}) {
  const [term, setTerm] = useState(query);
  const people = s.data.people.filter(
    (p) =>
      (filter ? filter(p) : p.enabled) &&
      [p.name, p.title, p.login].join(" ").toLowerCase().includes(term.trim().toLowerCase()),
  );
  return (
    <div className="stack">
      <Search value={term} onChange={setTerm} placeholder="搜索姓名、账号或岗位" />
      <div className="people-list">
        {people.length ? (
          people.map((p) => (
            <B key={p.id} flat className="list-item" onClick={() => onChoose(p)}>
              <Avatar person={p} size={32} />
              <span className="item-copy">
                <b>{p.name}</b>
                <small>{[p.title, `@${p.login}`].filter(Boolean).join(" · ")}</small>
              </span>
              {children?.(p)}
            </B>
          ))
        ) : (
          <Empty title="没有符合条件的同事" icon="members" />
        )}
      </div>
    </div>
  );
}
export function Spinner({ label = "正在加载" }: { label?: string }) {
  return (
    <div className="empty-view" role="status">
      <I name="spinner" />
      <span>{label}</span>
    </div>
  );
}
export function FileIcon({ kind }: { kind?: "document" | "sheet" | "base" }) {
  return (
    <span className={cx("file-glyph", kind && `file-${kind}`)}>
      <I name={kind === "sheet" ? "spreadsheet" : kind === "base" ? "grid" : "document"} size={16} />
    </span>
  );
}
export function Marked({ text }: { text: string }) {
  const output: ReactNode[] = [];
  let offset = 0;
  for (const token of text.matchAll(
    /https?:\/\/[a-zA-Z0-9.\-:[\]]+\/(?:s\/[a-zA-Z0-9_-]{32}|d\/[\da-fA-F-]{36})(?![\w?/#-])|(?<![A-Za-z0-9._+-])@[^\s，,。!！?？、：:；;@]+|《[^》]+》/gu,
  )) {
    const fragment = token[0];
    output.push(text.slice(offset, token.index));
    output.push(
      fragment.startsWith("http") ? (
        fragment.startsWith(`${location.origin}/`) ? (
          <a key={token.index} href={fragment} target="_blank" rel="noreferrer">
            {fragment}
          </a>
        ) : (
          fragment
        )
      ) : fragment.startsWith("@") ? (
        <span key={token.index} className="at">
          {fragment}
        </span>
      ) : (
        <strong key={token.index}>{fragment}</strong>
      ),
    );
    offset = token.index + fragment.length;
  }
  return (
    <>
      {output}
      {text.slice(offset)}
    </>
  );
}
