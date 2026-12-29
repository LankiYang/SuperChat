import { isNull, sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { channels } from "./chat";
import { artifacts } from "./storage";
import { organizations } from "./tenancy";

// SuperChat (ADR 0348) extends the existing people, channels, agents, files and inbox.
const tenant = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });
const person = () =>
  text()
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });
const file = () =>
  uuid()
    .notNull()
    .references(() => artifacts.id, { onDelete: "cascade" });
const room = () =>
  uuid()
    .notNull()
    .references(() => channels.id, { onDelete: "cascade" });
const id = () =>
  uuid()
    .primaryKey()
    .$defaultFn(() => Bun.randomUUIDv7());
const time = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const ids = () => text().array().notNull().default(sql.raw("'{}'::text[]"));

export type ScSettings = {
  mode?: "ask" | "auto";
  readOnly?: boolean;
  /** null inherits the owner's visibility, an empty list grants access to no documents. */
  documentIds?: string[] | null;
  identity?: "agent" | "owner" | "both";
};
export const scPeople = pgTable(
  "sc_people",
  {
    orgId: tenant(),
    userId: person(),
    title: text().notNull().default(""),
    avatar: text().notNull().default(""),
    enabled: boolean().notNull().default(true),
    mustChange: boolean().notNull().default(false),
    official: jsonb().$type<ScSettings>().notNull().default({}),
    createdAt: time(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] }), uniqueIndex("sc_one_home").on(t.userId)],
);

export const scAssistants = pgTable(
  "sc_assistants",
  {
    orgId: tenant(),
    agentId: uuid()
      .primaryKey()
      .references(() => agents.id, { onDelete: "cascade" }),
    kind: text().$type<"codex" | "claude" | "official">().notNull(),
    owner: text().references(() => users.id, { onDelete: "cascade" }),
    prefs: jsonb().$type<ScSettings>().notNull().default({}),
    pairHash: text(),
    pairUntil: timestamp({ withTimezone: true }),
    deviceHash: text(),
    deviceName: text(),
    pairedAt: timestamp({ withTimezone: true }),
    createdAt: time(),
  },
  (t) => [
    uniqueIndex("sc_personal_agent").on(t.orgId, t.owner, t.kind),
    uniqueIndex("sc_official_agent").on(t.orgId).where(isNull(t.owner)),
    uniqueIndex("sc_pair_hash").on(t.pairHash),
    uniqueIndex("sc_device_hash").on(t.deviceHash),
  ],
);

export const scRooms = pgTable(
  "sc_rooms",
  {
    orgId: tenant(),
    channelId: room().primaryKey(),
    icon: text().notNull().default("group"),
    assistantId: uuid().references(() => agents.id, { onDelete: "cascade" }),
    proactive: boolean().notNull().default(false),
    createdAt: time(),
  },
  (t) => [index("sc_org_rooms").on(t.orgId, t.createdAt)],
);

export const scFiles = pgTable(
  "sc_files",
  {
    orgId: tenant(),
    fileId: file().primaryKey(),
    space: text().notNull(),
    commenterIds: ids(),
    // Moving a block changes the display order, never the Yjs identities under its comments.
    blockOrder: ids(),
    version: integer().notNull().default(1),
    createdAt: time(),
  },
  (t) => [index("sc_file_space").on(t.orgId, t.space)],
);

// The link is intentionally shareable. A personal API credential is never part
// of it. Personal keys are stored as digests and always checked against today's file ACL.
export const scPublicDocuments = pgTable(
  "sc_public_documents",
  {
    fileId: file().primaryKey(),
    orgId: tenant(),
    userId: person(),
    code: text().notNull(),
    createdAt: time(),
  },
  (t) => [uniqueIndex("sc_public_document_code").on(t.code), index("sc_public_document_owner").on(t.orgId, t.userId)],
);

export const scPersonalKeys = pgTable(
  "sc_personal_keys",
  {
    id: id(),
    orgId: tenant(),
    userId: person(),
    access: text().$type<"read" | "edit">().notNull(),
    label: text().notNull(),
    tokenHash: text().notNull(),
    createdAt: time(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex("sc_personal_key_hash").on(t.tokenHash), index("sc_personal_key_owner").on(t.orgId, t.userId)],
);

export type ScAnchor = { block: string; text: string; start: Record<string, unknown>; end: Record<string, unknown> };
export type ScIntent = {
  title?: string;
  needle?: string;
  replacement?: string;
  label?: string;
  recipient?: string;
  note?: string;
  reason?: string;
};
export type ScParagraph = {
  id: string;
  text: string;
  list?: "bullet" | "ordered";
  level?: number;
  heading?: 1 | 2 | 3;
};
export type ScPatch = {
  base: number;
  rows: Array<{ before?: ScParagraph; after?: ScParagraph; from?: number; to?: number }>;
};
export type ScMemory = { through: string; summary: string; sources: string[] };
export type ScRun = {
  tools?: string[];
  turns: number;
  calls: number;
  compactions: number;
  tokens: number;
  budget: number;
};
export type ScGridPreview = {
  base: number;
  sheet: string;
  cell: string;
  summary: string;
  changes: { sheet: string; cell: string; before: string; after: string }[];
  chart?: boolean;
  board?: boolean;
};
export type ScPlan = ScIntent & {
  grid?: ScGridPreview;
  // Only the server may access the packed working state. No Yjs bytes are sent in message DTOs.
  gridState?: { next?: string; prior?: string };
  memory?: ScMemory;
  run?: ScRun;
  contextFileId?: string;
  sources?: string[];
  steps?: string[];
  answer?: string;
  patch?: ScPatch;
  revertedVersion?: number;
  usage?: { model: string; input: number; output: number; cached: number };
  line?: string;
  block?: string;
  name?: string;
  headline?: string;
  before?: ScAnchor;
  after?: ScAnchor;
  edited?: boolean;
  commented?: boolean;
  notified?: boolean;
  choices?: Array<{ id: string; label: string; detail: string }>;
  personId?: string;
  who?: string;
  where?: string;
};
export type ScStatus =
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
export const scRequests = pgTable(
  "sc_requests",
  {
    id: id(),
    orgId: tenant(),
    channelId: room(),
    userId: person(),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    messageId: uuid().notNull(),
    fileId: uuid().references(() => artifacts.id, { onDelete: "set null" }),
    status: text().$type<ScStatus>().notNull(),
    mode: text().$type<"ask" | "auto">().notNull(),
    identity: text().$type<"agent" | "owner" | "both">().notNull(),
    revision: integer().notNull().default(1),
    plan: jsonb().$type<ScPlan>().notNull().default({}),
    source: text().notNull(),
    problem: text().notNull().default(""),
    createdAt: time(),
    updatedAt: time(),
  },
  (t) => [
    uniqueIndex("sc_message_request").on(t.orgId, t.messageId),
    index("sc_request_channel").on(t.orgId, t.channelId, t.createdAt),
    index("sc_request_progress").on(t.orgId, t.status, t.updatedAt),
  ],
);

export const scChanges = pgTable(
  "sc_changes",
  {
    id: id(),
    orgId: tenant(),
    fileId: file(),
    userId: person(),
    externalName: text(),
    agentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    requestId: uuid(),
    block: text().notNull(),
    before: text(),
    after: text(),
    version: integer().notNull(),
    createdAt: time(),
  },
  (t) => [
    uniqueIndex("sc_change_request").on(t.orgId, t.requestId),
    index("sc_change_file").on(t.orgId, t.fileId, t.version),
  ],
);

export const scComments = pgTable(
  "sc_comments",
  {
    id: id(),
    orgId: tenant(),
    fileId: file(),
    userId: person(),
    externalName: text(),
    parentId: uuid(),
    agentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    requestId: uuid(),
    identity: text().$type<"agent" | "owner" | "both">().notNull().default("owner"),
    recipientId: text().references(() => users.id, { onDelete: "set null" }),
    body: text().notNull(),
    anchor: jsonb().$type<ScAnchor>(),
    resolved: boolean().notNull().default(false),
    createdAt: time(),
  },
  (t) => [
    uniqueIndex("sc_comment_request").on(t.orgId, t.requestId),
    index("sc_comments_file").on(t.orgId, t.fileId, t.createdAt),
    index("sc_comments_parent").on(t.orgId, t.parentId),
  ],
);
