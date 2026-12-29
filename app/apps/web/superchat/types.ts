import type { GridBook, GridPreview, SuperFileKind } from "@agenteschat/live/spreadsheet";
export const fileKinds = { document: "文档", sheet: "电子表格", base: "多维表格" };
export type Role = "edit" | "comment" | "read" | "none";
export type Mode = "ask" | "auto";
export type Kind = "official" | "codex" | "claude";
export type Identity = "agent" | "owner" | "both";
export type Theme = "light" | "dark";
export const palettes = ["leaf", "sky", "jade", "iris"] as const;
export type Palette = (typeof palettes)[number];
export type Me = { name: string; orgId: string; userId: string; admin: boolean; login: string; mustChange: boolean };
export type Person = {
  id: string;
  name: string;
  login: string;
  avatar: string;
  title: string;
  enabled: boolean;
  admin: string;
};
export type Tool = {
  id: string;
  name: string;
  kind: Kind;
  mode: Mode;
  readOnly: boolean;
  documentIds: string[] | null;
  identity: Identity;
  online: boolean;
  access?: string[] | null;
  allowed: boolean;
  paired: boolean;
  device?: string;
  pairedAt?: string;
};
export type FileInfo = {
  kind: SuperFileKind;
  id: string;
  title: string;
  role: Role;
  owner: string;
  space: string;
  version: number;
  updatedAt: string;
};
export type Room = {
  id: string;
  name: string;
  kind: "channel" | "dm";
  icon: string;
  agentId?: string;
  members: string[];
  unread: number;
  proactive: boolean;
  owner: string;
  last?: { id: string; by: string; text: string; created: string };
};
export type Position = { block: string; offset: number; text: string };
export type SelectionRange = Position & { expected: string; through?: string };
export type AgentCursor = { kind: Kind; version: number; block: string; offset: number; length: number };
export type Peer = { id: string; block?: string; offset?: number };
export type Thread = {
  externalName?: string | null;
  id: string;
  kind?: Kind;
  body: string;
  userId: string;
  agentId?: string;
  identity: Identity;
  recipientId?: string;
  parentId?: string;
  position?: Position;
  positions?: Position[];
  partial?: boolean;
  quote?: string;
  requestId?: string;
  resolved: boolean;
  createdAt: string;
};
export type Change = {
  externalName?: string | null;
  id: string;
  kind?: Kind;
  userId: string;
  agentId?: string;
  requestId?: string;
  block: string;
  before: string | null;
  after: string | null;
  version: number;
  createdAt: string;
};
export const inlineKinds = ["bold", "italic", "underline", "strike"] as const;
export type InlineStyle = { kind: (typeof inlineKinds)[number]; from: number; to: number };
export type Line = {
  id: string;
  text: string;
  list?: "bullet" | "ordered";
  level?: number;
  heading?: number;
  styles?: InlineStyle[];
};
export type Doc = FileInfo & {
  publicRead?: boolean;
  book?: GridBook;
  lines: Line[];
  comments: Thread[];
  changes: Change[];
  access?: { userId: string; role: Role }[];
};
export type Notice = {
  id: string;
  read: boolean;
  kind: "mention" | "reply" | "denied" | "chat";
  person?: string;
  agentId?: string;
  agentKind?: Kind;
  identity?: Identity;
  title?: string;
  body?: string;
  file?: string;
  room?: string;
  messageId?: string;
  thread?: string;
  createdAt: string;
};
export type State = {
  me: Me;
  company: string;
  rooms: Room[];
  people: Person[];
  tools: Tool[];
  files: FileInfo[];
  inbox: Notice[];
  model: string | null;
  modelSource: "bailian" | "local" | "platform";
  modelRevision?: string;
};
export type ChangeRow = { before?: Line; after?: Line; from?: number; to?: number };
export type Patch = { base: number; rows: ChangeRow[] };
export type Plan = {
  grid?: GridPreview;
  steps?: string[];
  run?: { tools?: string[]; turns: number; calls: number; compactions: number; tokens: number; budget: number };
  answer?: string;
  patch?: Patch;
  canRevert?: boolean;
  revertedVersion?: number;
  usage?: { model: string; input: number; output: number; cached: number };
  title: string;
  space: string;
  line?: string;
  needle?: string;
  replacement?: string;
  block?: string;
  note?: string;
  name?: string;
  personId?: string;
  who?: string;
  identity: Identity;
  offset?: string;
  edited?: boolean;
  commented?: boolean;
  notified?: boolean;
};
export type Status =
  | "planning"
  | "which"
  | "person"
  | "block"
  | "pending"
  | "running"
  | "writing"
  | "notifying"
  | "done"
  | "conflict"
  | "declined"
  | "offline"
  | "blocked"
  | "failedComment"
  | "failedNotify"
  | "stopped"
  | "nothing";
export type Task = {
  id: string;
  mine: boolean;
  owner: string;
  status: Status;
  kind: Kind;
  agent: string;
  createdAt: string;
  updatedAt: string;
  restricted: boolean;
  mode?: Mode;
  revision?: number;
  plan?: Plan;
  choices?: { id: string; label: string; detail: string }[];
  problem?: string;
  thread?: string;
  version?: number;
  fileId?: string;
};
export type Message = {
  id: string;
  createdAt: string;
  body: string;
  userId: string;
  quote?: Pick<Message, "id" | "userId" | "body">;
  file?: FileInfo;
  request?: Task;
};
export type Page = { messages: Message[]; more: boolean };
export type Decision = "approve" | "decline" | "stop" | "choose" | "retry" | "recheck";
export type Modal =
  | {
      type:
        | "settings"
        | "search"
        | "admin"
        | "newRoom"
        | "links"
        | "personalKeys"
        | "share"
        | "about"
        | "appearance"
        | "history"
        | "password"
        | "room"
        | "attach"
        | "chats"
        | "threads"
        | "model"
        | "audience";
    }
  | { type: "newFile"; kind?: SuperFileKind }
  | {
      type: "grid";
      action: "add" | "tab" | "record" | "field" | "chart" | "board";
      sheet: string;
      version: number;
      cell: string;
    }
  | { type: "askFile"; context?: string; example?: string }
  | { type: "device" | "assistant"; tool: Tool }
  | { type: "details"; job: Task }
  | { type: "confirm"; message: string; verb: string; action: () => Promise<unknown> }
  | { type: "comment"; range: SelectionRange }
  | { type: "write" };
export type Section = "chat" | "docs" | "inbox" | "tools";
export type Draft = { text: string; assistantId?: string; quote?: Message; fileId?: string; clientId?: string };
export const roles: Record<Role, string> = { edit: "可编辑", comment: "可评论", read: "可查看", none: "无权限" };
export const identities: Record<Identity, string> = { both: "本人和助手", owner: "仅本人", agent: "仅助手" };
export const labels: Record<Status, string> = {
  planning: "正在分析",
  which: "选择文档",
  person: "选择同事",
  block: "选择原文",
  pending: "待审批",
  running: "正在修改文档",
  writing: "正在添加评论",
  notifying: "正在发送提醒",
  done: "已完成",
  conflict: "原文有变更",
  declined: "已拒绝",
  offline: "助手离线",
  blocked: "无操作权限",
  failedComment: "评论待补发",
  failedNotify: "通知待核实",
  stopped: "已停止",
  nothing: "需要补充信息",
};
export const sample = "把《会员系统需求》里充值返利从 10% 改成 15%，在这句话上评论，@李四 请他确认对开发的影响。";
export const basedOn = "Based on agentes.chat by AGENTESCHAT, LLC (https://agentes.chat)";
export const modeName = (mode: Mode) => (mode === "ask" ? "审批模式" : "无审批模式");
