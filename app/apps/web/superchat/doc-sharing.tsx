import { useEffect, useState } from "react";
import { apiURL, teamURL } from "./doc-links";
import { api, session as s } from "./session";
import type { Doc } from "./types";
import { B, I, Input, Panel, Select, Textarea } from "./ui";

type Link = { code: string | null };
const address = (code: string) => `${location.origin}/s/${code}`;

function useLookup<T>(path: string) {
  const [data, setData] = useState<T>();
  const [fail, failed] = useState(false);
  useEffect(() => {
    let mounted = true;
    if (fail) return;
    void api<T>(path)
      .then((value) => {
        if (mounted) setData(value);
      })
      .catch(() => {
        if (mounted) failed(true);
      });
    return () => {
      mounted = false;
    };
  }, [path, fail]);
  const pending = fail ? (
    <div className="toolbar wrap">
      <span>暂时无法读取</span>
      <B sm onClick={() => failed(false)}>
        重试
      </B>
    </div>
  ) : (
    <p className="muted" role="status">
      正在读取…
    </p>
  );
  return { data, setData, pending };
}

export function DocumentLinks({ doc }: { doc: Doc }) {
  const path = `/files/${doc.id}/link`;
  const { data, setData, pending } = useLookup<Link>(path);
  const [close, confirmClose] = useState(false);
  const [status, feedback] = useState("");
  const [fallback, manual] = useState("");
  const owner = doc.owner === s.data.me.userId;
  const team = teamURL(doc.id);
  const url = data?.code ? address(data.code) : "";
  const guide = `${url || team}/agent`;
  async function copy(value: string, info: string) {
    manual("");
    try {
      await navigator.clipboard.writeText(value);
      feedback(info);
    } catch {
      manual(value);
      feedback("浏览器未允许自动复制，请选中下方内容手动复制");
    }
  }
  function toggle(enabled: boolean) {
    void s.action(async () => {
      const result = await api<Link>(path, { enabled });
      setData(result);
      void s.document();
      confirmClose(false);
      manual("");
      if (result.code) await copy(address(result.code), "分享链接已创建并复制");
      else feedback("已关闭分享，旧链接已失效");
    });
  }
  const prompt = `请处理这篇超信文档 ${url || team}
先读取同源 API 指南 ${guide}.md
接口为 ${apiURL(doc.id)} 。仅从环境变量 SUPERCHAT_API_KEY 读取个人密钥，勿输出、转发或写入文档。先 GET 最新版本，只执行我明确提出的修改，遇到版本冲突请重新核对。`;
  return (
    <Panel title="分享文档" hint={doc.title}>
      <div className="stack share-body">
        <section className="share-public">
          <h3>
            <I name="globe" size={16} />
            公开链接{data && <span className={url ? "link-live" : "muted"}>{url ? "已开启" : "未开启"}</span>}
          </h3>
          <p>拿到链接的人无需登录就能查看最新正文。评论、版本记录和成员信息仅在团队内可见。</p>
          {!data ? (
            pending
          ) : url ? (
            <>
              <div className="link-field">
                <Input aria-label="公开只读链接" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
                <B primary icon="copy" onClick={() => void copy(url, "已复制分享链接")}>
                  复制链接
                </B>
              </div>
              <div className="toolbar wrap">
                <a target="_blank" href={url} rel="noreferrer">
                  预览分享页
                </a>
                <span className="spacer" />
                {owner &&
                  (close ? (
                    <>
                      <span>旧链接将失效</span>
                      <B sm onClick={() => confirmClose(false)}>
                        取消
                      </B>
                      <B sm className="danger" onClick={() => toggle(false)}>
                        确认关闭
                      </B>
                    </>
                  ) : (
                    <B sm flat className="danger" onClick={() => confirmClose(true)}>
                      关闭分享
                    </B>
                  ))}
              </div>
            </>
          ) : owner ? (
            <B primary icon="link" onClick={() => toggle(true)}>
              创建并复制分享链接
            </B>
          ) : (
            <small>文档所有者尚未开启公开分享。</small>
          )}
        </section>
        <section>
          <h3>
            <I name="members" size={16} />
            团队协作
          </h3>
          <p>同事登录超信后，按已有权限查看、评论或编辑。</p>
          <div className="toolbar wrap">
            <B sm icon="copy" onClick={() => void copy(team, "已复制团队链接")}>
              复制团队链接
            </B>
            {owner && (
              <B flat sm onClick={() => s.modal({ type: "share" })}>
                管理成员权限
              </B>
            )}
          </div>
        </section>
        <section>
          <h3>
            <I name="sparkle" size={16} />
            交给外部 Agent
          </h3>
          <p>把文档链接和使用说明复制给 Agent。编辑时需要另行配置个人密钥，复制内容不含密钥。</p>
          <div className="toolbar wrap">
            <B sm icon="copy" onClick={() => void copy(prompt, "已复制文档地址和 Agent 使用说明")}>
              复制给 Agent
            </B>
            <a href={guide} target="_blank" rel="noreferrer">
              使用指南
            </a>
            <B flat sm icon="key" onClick={() => s.modal({ type: "personalKeys" })}>
              个人 API 密钥
            </B>
          </div>
        </section>
        {status && (
          <div className="link-status" role="status">
            {status}
          </div>
        )}
        {fallback && (
          <Textarea
            rows={4}
            aria-label="手动复制"
            readOnly
            value={fallback}
            onFocus={(e) => e.currentTarget.select()}
          />
        )}
      </div>
    </Panel>
  );
}

type PersonalKey = {
  id: string;
  label: string;
  access: "read" | "edit";
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
};
type Issued = { key: PersonalKey; secret: string };
const keyPath = "/account/document-keys";
function date(value: string) {
  return new Date(value).toLocaleDateString("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });
}
function OneTimeKey({ issued, finish }: { issued: Issued; finish: () => void }) {
  const [status, feedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(issued.secret);
      feedback("已复制，请保存在受信任的密钥管理器中");
    } catch {
      feedback("浏览器未允许复制，请选中密钥手动复制");
    }
  }
  return (
    <div className="stack">
      <h3>{issued.key.label} · 密钥只显示这一次</h3>
      <p>
        请把它保存到 Agent 的 <code>SUPERCHAT_API_KEY</code> 环境变量。不要粘贴到聊天、文档或网址中。
      </p>
      <Textarea
        aria-label="新建的个人密钥"
        className="issued-key"
        spellCheck={false}
        readOnly
        autoComplete="off"
        rows={3}
        value={issued.secret}
        onFocus={(e) => e.currentTarget.select()}
      />
      {status && (
        <div className="link-status" role="status">
          {status}
        </div>
      )}
      <div className="toolbar wrap">
        <B icon="copy" onClick={() => void copy()}>
          复制密钥
        </B>
        <span className="spacer" />
        <B primary onClick={finish}>
          我已保存
        </B>
      </div>
    </div>
  );
}
export function PersonalKeys() {
  const { data, setData, pending } = useLookup<{ keys: PersonalKey[] }>(keyPath);
  const [issued, show] = useState<Issued>();
  const [label, name] = useState("");
  const [access, scope] = useState<PersonalKey["access"]>("edit");
  const [days, expire] = useState("30");
  const [deleting, confirmRevoke] = useState("");
  const [notice, feedback] = useState("");
  function create() {
    void s.action(async () => {
      const result = await api<Issued>(keyPath, { label: label.trim(), access, days: Number(days) });
      setData({ keys: [result.key, ...(data?.keys ?? [])] });
      name("");
      confirmRevoke("");
      feedback("");
      show(result);
    });
  }
  function revoke(id: string) {
    void s.action(async () => {
      await api(`${keyPath}/${id}/revoke`, {});
      setData({ keys: data?.keys.filter((k) => k.id !== id) ?? [] });
      confirmRevoke("");
      feedback("密钥已撤销，使用它的 Agent 将无法继续访问");
    });
  }
  return (
    <Panel title="个人 API 密钥">
      {issued ? (
        <OneTimeKey issued={issued} finish={() => show(undefined)} />
      ) : (
        <div className="stack key-manager">
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (label.trim() && data) create();
            }}
          >
            <label htmlFor="key-name">
              密钥名称
              <Input
                id="key-name"
                maxLength={48}
                autoComplete="off"
                value={label}
                onChange={(e) => name(e.target.value)}
                placeholder="例如，策划组的 Codex"
              />
            </label>
            <div className="key-options">
              <label htmlFor="key-scope">
                文档权限
                <Select
                  id="key-scope"
                  aria-label="文档权限范围"
                  value={access}
                  onValueChange={scope}
                  options={[
                    { value: "edit", label: "读取和编辑" },
                    { value: "read", label: "仅读取" },
                  ]}
                />
              </label>
              <label htmlFor="key-days">
                有效期
                <Select
                  id="key-days"
                  aria-label="有效期"
                  value={days}
                  onValueChange={expire}
                  options={["7", "30", "90", "365"].map((value) => ({ value, label: `${value} 天` }))}
                />
              </label>
            </div>
            <div className="key-warning">
              <I name="shield" size={16} />
              <p>
                持有密钥的 Agent 可读取你有权访问的<strong>所有原生文档</strong>
                {access === "edit"
                  ? "，并直接修改你能编辑的文档、评论和提醒同事，无需逐次审批。"
                  : "，无法修改或评论。"}
                权限随你的账号变化。只交给受信任的 Agent。
              </p>
            </div>
            <B type="submit" primary icon="key" disabled={!label.trim() || !data}>
              创建个人密钥
            </B>
          </form>
          <h3>我的密钥{data ? `（${data.keys.length}）` : ""}</h3>
          {notice && (
            <div className="link-status" role="status">
              {notice}
            </div>
          )}
          {!data ? (
            pending
          ) : !data.keys.length ? (
            <p className="muted">还没有密钥。建议每个 Agent 使用独立密钥，方便单独撤销。</p>
          ) : (
            data.keys.map((k) => (
              <div className="key-row" key={k.id}>
                <div className="item-copy">
                  <b>{k.label}</b>
                  <small>
                    {k.access === "edit" ? "可编辑" : "只读"} · {date(k.expiresAt)}{" "}
                    {Date.parse(k.expiresAt) <= Date.now() ? "已过期" : "到期"}
                  </small>
                  <small>{k.lastUsedAt ? `上次使用 ${date(k.lastUsedAt)}` : "尚未使用"}</small>
                </div>
                {deleting === k.id ? (
                  <div className="toolbar wrap">
                    <B sm onClick={() => confirmRevoke("")}>
                      取消
                    </B>
                    <B sm className="danger" onClick={() => revoke(k.id)}>
                      确认撤销
                    </B>
                  </div>
                ) : (
                  <B flat sm className="danger" onClick={() => confirmRevoke(k.id)}>
                    撤销
                  </B>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </Panel>
  );
}
