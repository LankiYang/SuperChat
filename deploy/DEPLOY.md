# 超信 Linux 部署 · v0.5.0

适合有 systemd 的 Ubuntu 24.04 x86_64 服务器。本版同时更新网页和服务端，新增 1 项数据库迁移，共 514 项。已在 Windows 隔离环境通过 Bun 1.4.4、PostgreSQL 16、Caddy 和 HTTPS 多账号验收，完成 v0.4.2 备份恢复至 v0.5.0 的演练。此次未在 Linux 主机上实测新版本。一个部署对应一家企业，只运行一个超信应用进程。先在空环境试装，给团队准备独立域名和可信 HTTPS。

**已有超信实例请先下载本版附件，再按[升级与恢复](#6-升级与恢复)操作。** 以下首次安装命令会建立全新空组织，不要在已有数据目录或数据库上执行。不需要把任何生产凭据交给 GitHub。

## 1. 领取文件

从 [v0.5.0](https://github.com/LankiYang/SuperChat/releases/tag/v0.5.0) 下载以下两个附件，放在同一个私有目录。仓库已公开，服务器不需要登录 GitHub。

- `SuperChat-0.5.0.tar.gz` 是应用包，包含网页、服务端、514 项数据库迁移、连接器、许可证和对应源码。应用内源码下载需要登录。
- `SuperChat-deploy-0.5.0.zip` 是本手册、校验清单及 `linux/` 下的工具。已有本版 Git 仓库也可直接进入 `deploy/`，仅下载应用包。GitHub 自动生成的 Source code 压缩包不含编译后的应用。

也可以在工作电脑上使用 GitHub CLI 下载。不要在共享服务器存放个人 GitHub 令牌。

```bash
gh release download v0.5.0 --repo LankiYang/SuperChat --pattern 'SuperChat-*' --dir superchat-delivery
```

在一个新的交付目录中解压工具包、验证应用包，并从可信的[仓库清单](SHA256SUMS)独立核对摘要。使用 Bash 和管理员权限。本版 Git 检出已有对应工具时跳过解压。已有实例确认校验通过后，跳到第 6 节。

```bash
unzip -n SuperChat-deploy-0.5.0.zip
sha256sum -c SHA256SUMS
python3 linux/release.py SuperChat-0.5.0.tar.gz
```

校验应报告 536 个文件。应用包固定 SHA256 为 `4460cc10971e0d621071102b98f9838e01decf3d9ff93b7e2fd87ada65f09864`。校验失败请停止，核对安装包和工具包的版本。

## 2. 准备运行环境

第 2 至第 4 节适用于全新安装。

需要 Python 3.10+、Bun **1.4.4**、PostgreSQL 16 和扩展 `vector`、`unaccent`、`pg_trgm`。仅在全新主机上安装缺少的组件。已有数据库或反向代理的机器，应先确定隔离目录、端口和备份策略，避免更改其他业务。

Ubuntu 24.04 示例，使用已启用相应软件源的系统。先从 [Bun 官方发行页](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.4) 获取与 CPU 匹配的 Linux 版并校验，将解压后的可执行文件放在当前目录的 `./bun`。若从其他路径安装，请替换该路径。

```bash
apt-get update
apt-get install -y postgresql-16 postgresql-client-16 postgresql-16-pgvector postgresql-contrib
useradd --system --user-group --home-dir /var/lib/superchat --shell /usr/sbin/nologin superchat
install -d -m 0755 /opt/superchat /opt/superchat/bin
install -d -m 0700 /etc/superchat
install -d -m 0700 -o superchat -g superchat /var/lib/superchat
install -m 0755 ./bun /opt/superchat/bin/bun
/opt/superchat/bin/bun --version
```

确认 Bun 输出 1.4.4。确认端口 3206 未占用，数据库只向本机监听。示例使用本机默认的 5432 端口和 SCRAM 密码认证。用 `sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d postgres` 进入数据库控制台，逐行执行以下内容。使用密码管理器生成独立强密码，交互输入两次。

```sql
CREATE ROLE superchat LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password superchat
CREATE DATABASE superchat OWNER superchat;
\connect superchat
CREATE EXTENSION vector;
CREATE EXTENSION unaccent;
CREATE EXTENSION pg_trgm;
\q
```

## 3. 安装并初始化一次

先把下面的 `chat.example.com` 替换为实际域名。配置工具会询问上一步的数据库密码并生成独立的应用主密钥。保管好 `/etc/superchat/runtime.env`，不要将它放在代码或网页目录。已有配置时工具会拒绝覆盖。

```bash
umask 022
python3 linux/release.py SuperChat-0.5.0.tar.gz --extract /opt/superchat/0.5.0
ln -sT /opt/superchat/0.5.0 /opt/superchat/current
(cd /opt/superchat/current && sha256sum --quiet -c SHA256SUMS)
python3 linux/new_env.py --domain chat.example.com --pg-port 5432
```

把企业名称、管理员账号和姓名换成实际值。在全新的空库上执行一次，等待正常退出。发生异常先查日志和数据库，避免反复初始化或删除已有组织。

```bash
systemd-run --wait --collect --unit=superchat-first-init \
  -p User=superchat -p Group=superchat -p UMask=0077 \
  -p EnvironmentFile=/etc/superchat/runtime.env \
  -p WorkingDirectory=/opt/superchat/current \
  /opt/superchat/bin/bun --no-env-file app/dist/main.js \
  --configured --data /var/lib/superchat --web web --source SuperChat-source.zip \
  --init-only --company '企业名称' --login admin --name '管理员'
stat -c '%a %U' /var/lib/superchat/首次登录.txt
```

初始文件应为 `600 superchat`。安全交给指定管理员，首次登录强制改密，随后移除所有初始密码副本。不要将密码粘贴进群、部署日志或 Issue。

## 4. 启动与代理

从交付目录执行，先确认没有同名服务。替换测试命令中的主机名。

```bash
systemd-analyze verify linux/superchat.service
install -m 0644 linux/superchat.service /etc/systemd/system/superchat.service
systemctl daemon-reload
systemctl enable --now superchat.service
systemctl is-active superchat.service
curl --fail --silent --show-error --retry 8 --retry-connrefused --retry-delay 1 \
  -H 'Host: chat.example.com' http://127.0.0.1:3206/ready
```

就绪检查应返回 `{"ok":true}`。如果出现 403，请核对 `PUBLIC_URL` 和 Host。503 表示仍在启动、数据库连接失败或尚未初始化。可在受限终端查看 `journalctl -u superchat.service -n 60 --no-pager`。不要将原始日志公开。

反向代理二选一。请只添加自己的虚拟站点，确保 DNS、域名放行和证书续期均已安排。数据库、应用、发布目录和初始密码文件不对公网开放。

- **Caddy** 用 [Caddyfile.example](linux/Caddyfile.example)，替换域名并并入现有配置。确认 HTTP 和 HTTPS 端口可供该服务使用。先 `caddy validate --config /etc/caddy/Caddyfile`，再平滑加载。
- **Nginx** 预先为新站签发可信证书并配置续期。参考 [nginx.conf.example](linux/nginx.conf.example)，替换域名与证书路径，作为独立配置放在 `http` 块中。保留 Host、Origin、Secure Cookie、`/live` 与 `/bridge/connect` 的 WebSocket 升级。验证 `nginx -t && systemctl reload nginx`。需要 HTTP 跳转时仅对新站配置，并保留证书验证路径。

分享页和团队入口使用 `/s/`、`/d/`，外部 Agent 使用 `/api/v1/documents/`。请将这三条路径完整转发至应用，保留 `Authorization`，不要擅自添加 `Origin` 或套用静态页面的回退规则。禁止缓存这些页面与接口，避免在访问日志、跟踪平台或报错采样中记录分享码、凭据和文档正文。上线前核对 `PUBLIC_URL` 与实际 HTTPS 地址一致。

## 5. 上线验收

从另一台可以访问站点的电脑执行，不用账号或密钥。脚本校验系统信任链、主机名、首页、网页构建摘要、数据库就绪状态、未登录访问和跨来源限制。仅适用于本版网页。

```bash
python3 linux/verify_https.py https://chat.example.com
```

接着在两台设备上使用独立账号核对真实登录和 WebSocket。管理员在「员工管理」创建员工，测试私聊未读、群聊同步、断线补发、文档定位评论、撤权和停用。企业模型默认未配置。确认数据外发范围和用量权限后，在「助手」接入企业模型，先用虚构材料验证。个人助手需由员工自行配对。

### 文档分享与外部 Agent 验收

用虚构正文创建一篇测试文档。初始状态仅团队获权成员能查看。所有者从「分享」创建公开链接，用无痕窗口打开，核实看不到讨论和成员。点「Agent 使用指南」，确认地址与站点同源。单独为测试员工创建短期个人密钥，按页面示例执行 GET、预览和一次真实修改。用团队账号检查版本署名和评论定位。撤销密钥，确认 API 返回 401，再关闭分享，确认原公开链接返回 404。不要把个人密钥发给部署人员。

### 首次登录与员工账号

1. 初始化时指定的 `--login` 是首个管理员账号，示例为 `admin`。临时密码随机生成，没有固定密码。在服务器的私密终端运行 `sudo cat /var/lib/superchat/首次登录.txt`。自定义了 `--data` 时请使用那个目录。不要分享密码文件或截图。
2. 打开已配置 HTTPS 的超信入口，输入账号和临时密码，按页面提示改密。确认新密码可以登录后，清理所有临时密码副本。
3. 电脑端点左下角头像，手机端点「我的」，打开「员工管理」→「添加员工」。填写姓名、账号、可选的岗位和临时密码，点「创建账号」。仅管理员有这个入口。
4. 账号长 2 到 40 个字符，以小写英文字母开头，可包含小写字母、数字、点、下划线和连字符。请为每个人单独生成 12 到 120 位的临时密码，私下交给本人。员工首次登录必须改密。

找不到初始密码文件时，请先向部署人核实数据目录和管理员是否已经改密。按手册安装的服务可通过 `systemctl cat superchat.service` 在本机查看 `ExecStart` 中的 `--data` 路径。不要把配置文件发到群里。已初始化的实例不要重跑 `--init-only` 或删除数据库。若页面没有「员工账号」和「登录超信」，核对是否启动了源码自带的上游应用。

## 6. 升级与恢复

v0.5.0 的连续编辑、分享和个人密钥需要新网页和新服务端同时生效。首次启动自动应用 `0558_superchat_document_access`，增加两张表和两个可空字段。已有文档保持私有，原有团队授权继续有效。从 v0.4.2 升级时，请沿用原数据库、运行配置、服务密钥和数据目录。**不要重建数据库、重跑初始化或生成新密钥。** 通知同事先保存当前内容，升级后再刷新浏览器。

- 先暂停写入，备份数据库、当前发布目录、运行配置和反代配置。将主密钥与数据库备份分开加密，异机保管。以下命令以应用角色交互认证，备份文件保存在私有目录。
- 恢复演练使用**另一套全新空数据库**，由数据库管理员建立 `superchat_recovery`、指定同一所有者并预装三个扩展。示例不覆盖正在用的库。

```bash
umask 077
dump=$(mktemp /var/backups/superchat-XXXXXXXX.dump)
pg_dump -h 127.0.0.1 -p 5432 -U superchat -d superchat -Fc --no-owner --no-acl --file="$dump"
pg_restore --list "$dump" >/dev/null
pg_restore -h 127.0.0.1 -p 5432 -U superchat -d superchat_recovery \
  --no-owner --no-acl --no-comments --single-transaction --exit-on-error "$dump"
```

- 先在隔离的恢复库测试新版本。常驻应用启动时会检查并执行迁移。正式升级时停服，核对新包，解压到新的版本目录，切换 `current`，保留原配置和主密钥，再启动并验收。已有数据库不要再次执行 `--init-only`。
下面的命令适用于按本手册安装、已完成备份和恢复演练、`current` 是符号链接的实例。请在第 1 节校验通过的交付目录里执行。新版本解压到独立目录，旧目录保留。

```bash
(
  set -eu
  test -L /opt/superchat/current
  readlink -f /opt/superchat/current
  umask 022
  python3 linux/release.py SuperChat-0.5.0.tar.gz --extract /opt/superchat/0.5.0
  (cd /opt/superchat/0.5.0 && runuser -u superchat -- sha256sum --quiet -c SHA256SUMS)
  ln -sT /opt/superchat/0.5.0 /opt/superchat/.next-0.5.0
  systemctl stop superchat.service
  mv -Tf /opt/superchat/.next-0.5.0 /opt/superchat/current
  systemctl start superchat.service
  systemctl is-active superchat.service
)
```

按第 5 节检查 HTTPS 和账号。打开已有文档，点正文中间输入，回车继续写。等待“已保存”，用另一位同事的账号核对内容、旧批注和权限。可在隔离文档里跨段拖选文字并评论，确认只有一条讨论，通知可定位原文。验收后再开放团队写入。

- 回退时不要让旧程序直接连接已升级的库。用旧版本及对应密钥验证恢复副本，核对员工、历史消息和文档，再确定切回时点及新增数据的处理方式。

## 从 Git 重建

需要完整的 Git 检出，使用干净的提交和 Bun 1.4.4，在仓库根目录执行。源文件归档会排除工作区外部的本机状态。修改版请自行校验并更新发布清单及 HTTPS 检查工具里的网页摘要。

```bash
cd app
bun install --frozen-lockfile --ignore-scripts
bun --no-env-file apps/web/superchat/build.ts
out="$(mktemp -d)"
bun --no-env-file apps/server/scripts/superchat-source.ts --out "$out/SuperChat-source.zip"
bun --no-env-file apps/server/scripts/superchat-release.ts --source "$out/SuperChat-source.zip" --out "$out/release"
(cd "$out/release" && sha256sum --quiet -c SHA256SUMS)
printf '构建目录 %s\n' "$out/release"
```

请保留上游许可、署名和登录后的源码下载入口。源码 ZIP 的归档时间可能不同，核对重建结果时应比较解包后的文件。
