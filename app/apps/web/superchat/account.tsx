import { useState } from "react";
import Cover from "./Cover";
import { documentRoute, guideURL } from "./doc-links";
import { api, session as s, useView } from "./session";
import { basedOn } from "./types";
import { B, Brand, I, Input, Locked, Spinner } from "./ui";

export function PasswordForm({ first = false }: { first?: boolean }) {
  const [old, setOld] = useState(""),
    [next, setNext] = useState(""),
    [confirm, setConfirm] = useState("");
  const [warning, setWarning] = useState("");
  const v = useView();
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (next !== confirm) {
          setWarning("两次输入的新密码不一致");
          return;
        }
        if (old === next) {
          setWarning("新密码应与原密码不同");
          return;
        }
        setWarning("");
        void s.action(async () => {
          await api("/account/password", { old, password: next });
          await s.refresh();
          s.modal();
          s.note("密码已更新，其他设备需重新登录");
        });
      }}
    >
      <label htmlFor="sc-current-password">
        {first ? "初始密码" : "原密码"}
        <Input
          id="sc-current-password"
          required
          autoComplete="current-password"
          type="password"
          value={old}
          onChange={(e) => setOld(e.target.value)}
        />
      </label>
      <label htmlFor="sc-new-password">
        新密码
        <Input
          id="sc-new-password"
          required
          autoComplete="new-password"
          minLength={12}
          maxLength={120}
          placeholder="至少 12 位"
          type="password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </label>
      <label htmlFor="sc-confirm-password">
        确认新密码
        <Input
          id="sc-confirm-password"
          required
          autoComplete="new-password"
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </label>
      {warning && (
        <div className="form-error" role="alert">
          {warning}
        </div>
      )}
      <B primary type="submit" disabled={v.busy} loading={v.busy}>
        保存新密码
      </B>
      {first && (
        <B flat className="linkbtn" onClick={s.logout}>
          更换账号
        </B>
      )}
    </form>
  );
}
export function Account() {
  const linked = documentRoute();
  const v = useView();
  const [login, setLogin] = useState(""),
    [password, setPassword] = useState("");
  if (v.stage === "loading")
    return (
      <div className="loading-screen">
        <Brand size={52} />
        <Spinner label="正在打开超信" />
      </div>
    );
  return (
    <main className="auth-page">
      <div className="signbox">
        <Cover theme={v.theme} color={v.color} />
        <div className="auth-copy">
          <div className="auth-brand">
            <Brand size={40} />
            <h1>
              超信 <span>SuperChat</span>
            </h1>
          </div>
          {linked && (
            <div className="login-file">
              <I name="document" size={16} />
              <span>登录后打开分享文档</span>
              <a href={guideURL(linked)} target="_blank" rel="noreferrer">
                Agent 使用指南
              </a>
            </div>
          )}
          <Locked when={v.busy}>
            {v.stage === "password" ? (
              <div className="stack">
                <b>{v.me?.name}，请先设置新密码</b>
                <PasswordForm first />
              </div>
            ) : v.stage === "error" ? (
              <B primary onClick={() => s.refresh()}>
                重新连接
              </B>
            ) : (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void s.login(login.trim().toLowerCase(), password);
                }}
              >
                <label htmlFor="sc-employee-login">
                  员工账号
                  <Input
                    id="sc-employee-login"
                    required
                    autoFocus
                    autoComplete="username"
                    name="username"
                    spellCheck={false}
                    autoCapitalize="none"
                    value={login}
                    maxLength={40}
                    placeholder="请输入企业分配的账号"
                    onChange={(e) => setLogin(e.target.value)}
                  />
                </label>
                <label htmlFor="sc-employee-password">
                  密码
                  <Input
                    id="sc-employee-password"
                    required
                    type="password"
                    name="password"
                    autoComplete="current-password"
                    value={password}
                    maxLength={120}
                    placeholder="请输入密码"
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
                <B primary className="signin" type="submit" loading={v.busy} disabled={v.busy}>
                  登录超信
                  <I name="arrowRight" />
                </B>
              </form>
            )}
          </Locked>
          {v.error && (
            <p role="alert" className="form-error">
              {v.error}
            </p>
          )}
          <p className="login-help">
            <I name="shield" size={16} />
            账号由企业管理员开通
          </p>
        </div>
      </div>
      <small className="credit">{basedOn}</small>
    </main>
  );
}
