import { testConfig } from "@agenteschat/config";
import { eq, schema as t } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import { addEmployee, makeAgent } from "../src/superchat/accounts";
import { actorFor, uuid } from "../src/superchat/core";
import { createFile, share } from "../src/superchat/documents";

export const origin = "http://localhost:3091";
export async function fixture() {
  const { db, close } = await createTestDatabase();
  const config = testConfig({ PUBLIC_URL: origin });
  const orgId = uuid(),
    password = uuid();
  try {
    const { editor, mention, observer, official, file } = await db.transaction(async (tx) => {
      await tx.insert(t.organizations).values({ id: orgId, name: "协作测试" });
      async function person(login: string, name: string, owner = false) {
        const id = await addEmployee(tx, orgId, { login, name, title: login, password }, { owner });
        return actorFor(tx, id, orgId);
      }
      const editor = await person("chen", "陈明", true),
        mention = await person("li", "李四"),
        observer = await person("zhou", "周宁");
      const official = await makeAgent(tx, orgId, "official", null);
      const file = await createFile(tx, editor, { title: "会员系统需求", space: "产品", lines: [] }, [
        { id: "charge", text: "充值返利为 10%。" },
        { id: "invite", text: "邀请返利为 10%。" },
      ]);
      await share(tx, editor, file, { userId: mention.userId, role: "comment" });
      return { editor, mention, observer, official, file };
    });
    const mine = await db.select().from(t.scAssistants).where(eq(t.scAssistants.owner, editor.userId));
    return { db, close, editor, mention, observer, official, orgId, password, config, file, mine };
  } catch (err) {
    await close();
    throw err;
  }
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;
