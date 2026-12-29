# 超信 SuperChat

面向团队的即时通讯、文档、表格与 Agent 协作平台。员工可以在群里让助手查找文档、修改多处内容，在对应段落评论并提醒同事。个人 Codex、Claude Code 可通过本地连接器参与会话，外部 Agent 可用个人密钥直接编辑文档。

**接手部署请从 [Linux 部署手册](deploy/DEPLOY.md) 开始。** [v0.5.0 发布页](https://github.com/LankiYang/SuperChat/releases/tag/v0.5.0) 提供应用包、部署工具和校验清单。源码目录里的默认 Docker Compose 和安装脚本启动的是上游应用。

**文档可以直接写**　有编辑权限时，点正文任何位置就能输入、跨段选文、粘贴、撤销和评论。更改自动保存，旧批注和助手仍能定位原文。详见[编辑和协作](app/SUPERCHAT.md#在文档里直接写作)。已有实例请按[升级与恢复](deploy/DEPLOY.md#6-升级与恢复)更新网页和服务端，保留原有数据库与密钥。

**链接分享与外部 Agent**　文档所有者在「分享」中创建免登录只读链接，或只复制需要登录的团队链接。「复制给 Agent」附上同源 API 教程。员工从头像 →「个人 API 密钥」单独授权，外部 Agent 就能直接通过 HTTP 对获权文档执行多处修改、全文重构、评论和提醒，无需安装连接器。详见[使用步骤与示例](app/SUPERCHAT.md#分享文档与外部-agent)。

**首次登录和添加同事**　按手册部署时，首个管理员账号和随机临时密码保存在服务器的 `/var/lib/superchat/首次登录.txt`。登录改密后，点左下角头像或手机「我的」，进入「员工管理」→「添加员工」。详见[账号开通步骤](deploy/DEPLOY.md#首次登录与员工账号)。

| 需要做什么 | 入口 |
| --- | --- |
| 新装、上线验收、备份与回退 | [部署手册](deploy/DEPLOY.md) · [SHA256](deploy/SHA256SUMS) |
| 试用、账号、连接器与测试 | [超信使用和开发说明](app/SUPERCHAT.md) |
| 修改网页或服务端 | [网页](app/apps/web/superchat) · [服务端](app/apps/server/src/superchat) · [测试](app/apps/server/test) |
| 理解代码结构与边界 | [架构决策](app/docs/adr/0348-superchat-enterprise-collaboration.md) |

## 从源码试用

安装 Git、Bun 1.4.4。下面的命令在一个**新的本机演示目录**生成样例账号，避免碰到团队数据库。生产安装请使用上面的部署手册。

```bash
cd app
bun install --frozen-lockfile --ignore-scripts
bun --no-env-file apps/web/superchat/build.ts
demo="$(mktemp -d)"
bun --no-env-file apps/server/scripts/superchat-source.ts --out "$demo/SuperChat-source.zip"
printf '演示数据目录 %s\n' "$demo"
bun --no-env-file apps/server/scripts/superchat.ts --data "$demo" --init --sample
```

打开 [本机网页](http://127.0.0.1:3206/)，从演示目录的 `首次登录.txt` 读取账号。停止服务按 Ctrl+C。后续启动沿用该目录，去掉 `--init --sample`。请勿提交账号文件、数据库、模型密钥或 SSH 凭据。

## 版本与范围

- 0.5.0 使用连续文档编辑器。支持中文输入法、标题和列表、加粗、斜体、下划线和删除线。不同位置的编辑会尝试合并，冲突草稿保留在当前页面。
- 默认使用新叶绿，支持浅色和深色。原有配色偏好继续生效。私聊按左右气泡区分收发双方。助手列表区分官方和私人助手，空白私聊的快捷指令只填草稿，发送后才执行。
- 源码放在 `app/`，所有应用命令从该目录执行。顶层 `deploy/` 保存部署脚本和校验值。大包通过 GitHub Releases 交付。
- 正式模式使用单个 Bun 进程和独立 PostgreSQL 数据库，关闭公开注册。部署后由管理员开通员工和配置企业模型。仓库不含在用的数据库、公司配置或访问凭据。
- 当前支持实时文字私聊和群聊、消息引用、已读与未读、文档权限、行内评论、电子表格、多维表格和助手审批。普通聊天附件、撤回、转发、群成员后续调整及离线系统推送尚未交付。多人功能验证不代表大规模并发容量。
- 基于 [agentes.chat 源码快照 5480c87](https://github.com/agentes-chat/agentes-chat/commit/5480c87c560729abf295256d5fbdaf98f529471f) 开发。许可见 [AGPL-3.0-only](LICENSE) 及 [上游声明](app/NOTICE)。保留应用内对应源码下载。修改部署版本后，请同步重新构建并提供对应源码。
