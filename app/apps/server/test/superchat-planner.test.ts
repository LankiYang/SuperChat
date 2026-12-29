import { expect, test } from "bun:test";
import { jsonProposal, localIntent, namedFile, sanitize, targets } from "../src/superchat/planner";

const sample = "@Codex 把《会员系统需求》里充值返利从 10% 改成 15%，在这句话上评论，@李四 请他确认对开发的影响。";
test("picks a single clause among equal values, and carries a single intended mention", () => {
  const same = [{ id: "body", text: "充值返利为 10%，邀请返利为 10%。" }];
  const intent = localIntent(sample, []);
  expect(namedFile(sample)).toBe("会员系统需求");
  expect(intent).toMatchObject({
    needle: "10%",
    replacement: "15%",
    label: "充值返利",
    recipient: "李四",
    note: "请确认对开发的影响",
  });
  const hits = targets(same, intent);
  expect(hits).toHaveLength(1);
  expect(hits[0]?.offset).toBe(6);
  expect(targets([{ id: "a", text: "充值返利为 110%。" }], intent)).toHaveLength(0);
});
test("quoted phrases, plain values, explicit notes and inferred old rate under a unique label", () => {
  const edit = localIntent("把《研发计划》中的“暂定日期”改为“周一、周二”，评论“请校对时间”并 @xia", []);
  expect(edit).toMatchObject({ needle: "暂定日期", replacement: "周一、周二", note: "请校对时间", recipient: "xia" });
  expect(localIntent("把《版本计划》从 1.2 改成 1.3", [])).toMatchObject({ needle: "1.2", replacement: "1.3" });
  expect(localIntent("请把充值返利改为 20％", ["充值返利为 10%。"])).toMatchObject({
    label: "充值返利",
    needle: "10%",
    replacement: "20%",
  });
});
test("malformed instructions, ambiguous recipients and assistant-supplied authority are rejected", () => {
  for (const command of [
    "不要把充值返利改为 20%",
    "把充值返利从 10% 改为 111%",
    "你好",
    "把 1 改成 3，通知 @张三 @李四",
  ]) {
    expect(() => localIntent(command, ["充值返利为 10%。"])).toThrow();
  }
  expect(() => sanitize({ needle: "1", replacement: "2", recipient: "张三" }, "把1改成2")).toThrow();
  expect(() => sanitize({ needle: "1", replacement: "2", file: "secret" }, "把1改成2")).toThrow();
  expect(() => jsonProposal("not any JSON")).toThrow();
});

test("a repeat cannot land on the only remaining occurrence under a different label or inside a different number", () => {
  const intent = localIntent(sample, []);
  for (const text of [
    "充值返利为 15%，邀请返利为 10%。",
    "充值返利为 15%。邀请返利为 10%。",
    "充值返利为 15%；邀请返利为 10%。",
    "充值返利为 -10%。",
  ]) {
    expect(targets([{ id: "p", text }], intent)).toHaveLength(0);
  }
  expect(targets([{ id: "p", text: "单价为 1.25。" }], { needle: "1.2", replacement: "3" })).toHaveLength(0);
  expect(targets([{ id: "p", text: "比例为 10%。" }], { needle: "10", replacement: "15%" })).toHaveLength(0);
  expect(targets([{ id: "p", text: "余额 1,000 元。" }], { needle: "1", replacement: "2" })).toHaveLength(0);
  expect(targets([{ id: "p", text: "型号为 V12A。" }], { needle: "12", replacement: "13" })).toHaveLength(0);
});
test("an explicit pause, two targets or a question cannot become an unattended write or mention", () => {
  for (const command of [
    "先不要真的把《甲》里的 10% 改成 15%",
    "把《甲》里的 10% 改成 15%，但不要通知 @李四",
    "把《甲》和《乙》里的 10% 改成 15%",
    "把《甲》里的 10% 改成 15% 可以吗？",
    "只做预览，把 10% 改成 15%",
    "把 10% 改成 15% 或 20%",
    "把全部 10% 改成 15%",
  ]) {
    expect(() => localIntent(command, [])).toThrow();
  }
  expect(() => sanitize({ needle: "10%", replacement: "15%" }, "不要把 10% 改成 15%")).toThrow();
});
test("a quoted address is text, while an explicit single recipient gets the requested note", () => {
  expect(localIntent("把《联系人》里“旧邮箱”改为“help@example.org”", [])).toMatchObject({
    replacement: "help@example.org",
    recipient: undefined,
  });
  expect(localIntent("把《会员》中的充值返利由10%调整到15%并评论“确认周期”并 @li", [])).toMatchObject({
    replacement: "15%",
    label: "充值返利",
    recipient: "li",
    note: "确认周期",
  });
  expect(localIntent("把《排期》里的周一改成周二并 @李四 请确认", [])).toMatchObject({
    replacement: "周二",
    recipient: "李四",
  });
});
