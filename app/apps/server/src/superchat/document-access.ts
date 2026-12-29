import { createHash, randomBytes } from "node:crypto";
import { and, type Database, desc, type Executor, eq, gt, isNull, schema as t } from "@agenteschat/db";
import { z } from "zod";
import { type Actor, actorFor, audit, Problem, requireValue, uuid } from "./core";
import { audience, type FileRow, fullFile } from "./documents";
import { linesOf, unpack } from "./text";

const keys = t.scPersonalKeys;
const links = t.scPublicDocuments;
export const keyInput = z.strictObject({
  label: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u, "名称不能含控制字符"),
  access: z.enum(["read", "edit"]),
  days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)]).default(30),
});
const fields = {
  id: keys.id,
  label: keys.label,
  access: keys.access,
  createdAt: keys.createdAt,
  expiresAt: keys.expiresAt,
  lastUsedAt: keys.lastUsedAt,
};
const owned = (a: Actor) => and(eq(keys.orgId, a.orgId), eq(keys.userId, a.userId), isNull(keys.revokedAt));
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const keyError = () => new Problem(401, "请使用有效的个人 API 密钥，检查密钥是否已过期或被撤销", "credential");

export function listKeys(db: Executor, a: Actor) {
  return db.select(fields).from(keys).where(owned(a)).orderBy(desc(keys.createdAt));
}
export async function issueKey(db: Database, a: Actor, input: z.infer<typeof keyInput>) {
  return db.transaction(async (tx) => {
    const owner = await actorFor(tx, a.userId, a.orgId, true);
    if (owner.mustChange) throw new Problem(403, "请先修改初始密码");
    const secret = `sc_doc_${randomBytes(32).toString("base64url")}`;
    const { label, access, days } = input;
    const expiresAt = new Date(Date.now() + days * 86400000);
    const [key] = await tx
      .insert(keys)
      .values({ id: uuid(), orgId: a.orgId, userId: a.userId, label, access, tokenHash: hash(secret), expiresAt })
      .returning(fields);
    const row = requireValue(key);
    await audit(tx, a, "key.issue", "document_key", row.id, { label, access, days });
    return { key: row, secret };
  });
}
export async function revokeKey(db: Database, a: Actor, id: string) {
  await db.transaction(async (tx) => {
    const [key] = await tx
      .update(keys)
      .set({ revokedAt: new Date() })
      .where(and(owned(a), eq(keys.id, id)))
      .returning({ id: keys.id });
    requireValue(key, "找不到这把密钥");
    await audit(tx, a, "key.revoke", "document_key", id);
  });
}
export const bearerPattern = /^Bearer (sc_doc_[a-zA-Z0-9_-]{43})$/i;
export type Credential = Pick<typeof keys.$inferSelect, "label" | "access" | "id">;
export async function withKey<T>(
  db: Database,
  header: string | undefined,
  run: (tx: Executor, a: Actor, key: Credential) => Promise<T>,
) {
  const secret = bearerPattern.exec(header ?? "")?.[1];
  if (!secret) throw keyError();
  const digest = hash(secret);
  return db.transaction(async (tx) => {
    // Lock the employee before the key, in the same order as account suspension.
    const [who] = await tx
      .select({ userId: keys.userId, orgId: keys.orgId })
      .from(keys)
      .where(and(eq(keys.tokenHash, digest), isNull(keys.revokedAt), gt(keys.expiresAt, new Date())));
    if (!who) throw keyError();
    const a = await actorFor(tx, who.userId, who.orgId, true).catch((e) => {
      if (e instanceof Problem && e.status === 401) throw keyError();
      throw e;
    });
    if (a.mustChange) throw keyError();
    const [key] = await tx
      .select(fields)
      .from(keys)
      .where(and(owned(a), eq(keys.tokenHash, digest)))
      .for("update");
    if (!key || key.expiresAt.getTime() <= Date.now()) throw keyError();
    const value = await run(tx, a, key);
    await tx.update(keys).set({ lastUsedAt: new Date() }).where(eq(keys.id, key.id));
    return value;
  });
}

export function nativeDocument(file: FileRow) {
  if (file.kind !== "document") throw new Problem(400, "仅支持超信原生文档");
}
export async function fileLink(db: Database, a: Actor, id: string, enabled?: boolean) {
  return db.transaction(async (tx) => {
    if (enabled !== undefined) await actorFor(tx, a.userId, a.orgId, true);
    const f = await fullFile(tx, a, id, enabled !== undefined);
    nativeDocument(f);
    if (enabled !== undefined && f.owner !== a.userId) throw new Problem(403, "只有文档所有者可以开关公开链接");
    const where = and(eq(links.orgId, a.orgId), eq(links.fileId, id), eq(links.userId, f.owner));
    const [record] = await tx.select({ code: links.code }).from(links).where(where);
    let code = record?.code ?? null;
    if (enabled && !code) {
      code = randomBytes(24).toString("base64url");
      await tx.insert(links).values({ orgId: a.orgId, userId: a.userId, fileId: id, code });
      await audit(tx, a, "link.open", "document", id);
    } else if (enabled === false && code) {
      await tx.delete(links).where(where);
      await audit(tx, a, "link.close", "document", id);
      code = null;
    }
    return { code, users: audience(f) };
  });
}

export const unavailable = () => new Problem(404, "分享链接无效或已关闭", "unavailable");
export async function publicDocument(db: Database, code: string) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(code)) throw unavailable();
  return db.transaction(async (tx) => {
    const [issued] = await tx.select().from(links).where(eq(links.code, code));
    if (!issued) throw unavailable();
    try {
      const a = await actorFor(tx, issued.userId, issued.orgId, true);
      if (a.mustChange) throw unavailable();
      const [current] = await tx.select({ id: links.fileId }).from(links).where(eq(links.code, code)).for("share");
      if (!current) throw unavailable();
      const file = await fullFile(tx, a, current.id);
      if (file.kind !== "document" || file.owner !== a.userId) throw unavailable();
      const doc = unpack(file.state);
      try {
        return { id: file.id, title: file.title, updatedAt: file.updatedAt, lines: linesOf(doc, file.order) };
      } finally {
        doc.destroy();
      }
    } catch (e) {
      if (e instanceof Problem && [401, 403].includes(e.status)) throw unavailable();
      throw e;
    }
  });
}
