import { randomBytes } from "node:crypto";
import { type Database, schema as t } from "@agenteschat/db";
import { addEmployee, makeAgent } from "./accounts";
import { actorFor, audit, loginName, requireValue, uuid } from "./core";
import { createFile, share } from "./documents";
import { send } from "./messages";
import { newRoom } from "./rooms";
import { workflow } from "./workflow";

const people = [
  ["chen", "陈明", "产品经理"],
  ["li", "李四", "研发工程师"],
  ["zhou", "周宁", "运营专员"],
  ["yu", "林悦", "产品设计师"],
  ["guo", "郭子昂", "产品运营"],
  ["xia", "夏薇", "设计师"],
  ["he", "何远", "测试工程师"],
] as const;
export const example =
  "@超信助手 把《会员系统需求》里充值返利从 10% 改成 15%，在这句话上评论，@李四 请他确认对开发的影响。";
export type Init = { company: string; sample: boolean; login: string; name: string };
type Entry = { name: string; title: string; login: string; password: string };
export async function provision(db: Database, opts: Init, saveCredentials: (profiles: Entry[]) => Promise<void>) {
  const [exists] = await db.select({ org: t.organizations.id }).from(t.organizations).limit(1);
  if (exists) throw new Error("数据库已初始化，拒绝覆盖现有组织。请直接启动。");
  const orgId = uuid();
  const contacts = opts.sample ? people : ([[loginName.parse(opts.login), opts.name, "管理员"]] as const);
  const profiles = contacts.map(([login, name, title]) => ({
    login,
    name,
    title,
    password: randomBytes(16).toString("base64url"),
  }));
  const result = await db.transaction(async (tx) => {
    await tx.insert(t.organizations).values({
      id: orgId,
      name: opts.company,
      accent: "#2467f8",
      context: "超信企业内部协作。只按发起人的要求操作，涉及其他人的操作先核对身份。",
    });
    const ids: Record<string, string> = {};
    for (const [i, p] of profiles.entries())
      ids[p.login] = await addEmployee(tx, orgId, p, {
        owner: i === 0,
        temporary: !opts.sample,
        avatar: opts.sample ? p.login : "",
      });
    const official = await makeAgent(tx, orgId, "official", null);
    const id = (key: string) => requireValue(ids[key]);
    const owner = await actorFor(tx, id(requireValue(profiles[0]).login), orgId);
    await audit(tx, owner, "workspace.init", "organization", orgId);
    if (!opts.sample) {
      await saveCredentials(profiles);
      return null;
    }
    const product = await newRoom(tx, owner, { name: "产品研发群", icon: "layers", members: Object.values(ids) });
    const design = await newRoom(tx, owner, { name: "设计协作组", icon: "pen", members: ["yu", "xia", "li"].map(id) });
    const growth = await newRoom(tx, owner, {
      name: "运营增长组",
      icon: "growth",
      members: ["zhou", "guo", "li"].map(id),
    });
    const all = await newRoom(tx, owner, { name: "全员群", icon: "building", members: Object.values(ids) });
    await newRoom(tx, owner, { assistantId: official });
    const dm = async (login: string) => newRoom(tx, owner, { members: [id(login)] });
    const file = await createFile(tx, owner, {
      space: "产品中心",
      title: "会员系统需求",
      lines: [
        "## 1. 需求背景",
        "为提升会员复购率，本次迭代将优化会员充值返利机制，邀请奖励保持不变。",
        "## 2. 返利规则",
        "- 充值返利为 10%，充值成功后即时到账。",
        "- 邀请返利为 10%，好友首充后发放。",
        "- 每位用户每日最多领取 3 次充值返利。",
        "## 3. 生效范围",
        "适用于所有已开通会员的用户。新规则自下一版上线后生效，历史订单不受影响。",
      ],
    });
    for (const [login, role] of [
      ["li", "comment"],
      ["yu", "edit"],
      ["he", "read"],
    ] as const)
      await share(tx, owner, file, { userId: id(login), role });
    const plan = await createFile(tx, owner, {
      space: "产品中心",
      title: "版本发布清单",
      lines: ["## 发布准备", "- 核对充值返利计算逻辑", "- 验证邀请返利规则保持不变", "- 更新用户帮助中心"],
    });
    await share(tx, owner, plan, { userId: id("li"), role: "edit" });
    const at = (minutes: number) => new Date(Date.now() - minutes * 60000);
    async function post(channelId: string, login: string, body: string, minutes: number, fileId?: string) {
      await tx.insert(t.messages).values({
        orgId,
        channelId,
        id: uuid(),
        authorType: "person",
        authorUserId: id(login),
        origin: "app",
        body,
        meta: { fileId },
        createdAt: at(minutes),
      });
    }
    await post(await dm("zhou"), "zhou", "收到，我这边跟进一下。", 2800);
    await post(all, "he", "周五下午三点，月度分享会。", 1490);
    await post(await dm("yu"), "yu", "好的，明天评审会上对一下。", 1440);
    await post(design, "yu", "新版交互稿已整理，大家可以开始评审了。", 54);
    await post(await dm("li"), "li", "接口文档我看过了，没问题。", 41);
    await post(growth, "guo", "今天的转化率有变化吗？", 31);
    await post(growth, "zhou", "活动数据已经更新了。", 28);
    await post(product, "yu", "会员系统需求更新好了，返利规则在第二节，大家看一下。", 8, file);
    await post(product, "li", "这次只调充值返利吧？改好后在原文 @我，我来确认开发影响。", 5);
    for (const channelId of [product, all, ...(await Promise.all(["zhou", "li", "yu"].map(dm)))])
      await tx.insert(t.channelReads).values({ orgId, userId: owner.userId, channelId, lastReadAt: at(1) });
    await saveCredentials(profiles);
    return { owner, product, file, official };
  });
  if (result) {
    const { owner, product, file, official } = result;
    const online = () => true;
    const msg = await send(
      db,
      owner,
      { text: example, clientId: uuid(), channelId: product, assistantId: official, fileId: file },
      online,
    );
    const request = await workflow(db, { online }).start(owner, requireValue(msg.requestId));
    if (request.status !== "pending") throw new Error("样例没有进入待审批状态");
  }
  return { orgId, sample: !!result };
}
