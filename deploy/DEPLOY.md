# 超信 Linux 部署 · v0.4.1-r2

适合有 systemd 的 Ubuntu 24.04 x86_64 服务器。已经在 Linux、Bun 1.4.4、PostgreSQL 16 和 Nginx 上实测。一个部署对应一家企业，只运行一个超信应用进程。先在空环境试装，给团队准备独立域名和可信 HTTPS。

**已有超信实例请跳到文末的升级与恢复。** 以下首次安装命令会建立全新空组织，不要在已有数据目录或数据库上执行。不需要把任何生产凭据交给 GitHub。

## 1. 领取文件

从 [v0.4.1-r2](https://github.com/LankiYang/SuperChat/releases/tag/v0.4.1-r2) 下载以下两个附件，放在同一个私有目录。可由有仓库读取权限的人通过安全渠道交付。服务器不需要登录 GitHub。

- `SuperChat-0.4.1-r2.tar.gz` 是应用包，包含网页、服务端、513 项数据库迁移、连接器、许可证和对应源码。源码下载由应用鉴权保护。
- `SuperChat-deploy-0.4.1-r2.zip` 是本手册、校验清单及 `linux/` 下的工具。已有本版 Git 仓库也可直接进入 `deploy/`，仅下载应用包。GitHub 自动生成的 Source code 压缩包不含编译后的应用。

在有权限的工作电脑上可选用以下命令下载。不要在共享服务器存放个人 GitHub 令牌。

```bash
gh release download v0.4.1-r2 --repo LankiYang/SuperChat --pattern 'SuperChat-*' --dir superchat-delivery
```

以下是**全新服务器**上的命令，使用 Bash 和管理员权限。在交付目录解压工具包、验证应用包，并从可信的 [仓库清单](SHA256SUMS) 独立核对摘要。Git 检出已有工具时跳过解压。

```bash
unzip -n SuperChat-deploy-0.4.1-r2.zip
sha256sum -c SHA256SUMS
python3 linux/release.py SuperChat-0.4.1-r2.tar.gz
```

校验应报告 534 个文件。应用包固定 SHA256 为 `0e91f07ca2efea0741f8c6b2a67f3e09291e3e7c17b8326dd763357e0c03f70b`。校验失败请停止。不要用旧版 0.4.1 替代 r2。

## 2. 准备运行环境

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
python3 linux/release.py SuperChat-0.4.1-r2.tar.gz --extract /opt/superchat/0.4.1-r2
ln -sT /opt/superchat/0.4.1-r2 /opt/superchat/current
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

## 5. 上线验收

从另一台可以访问站点的电脑执行，不用账号或密钥。脚本校验系统信任链、主机名、首页、网页构建摘要、数据库就绪状态、未登录访问和跨来源限制。仅适用于本版网页。

```bash
python3 linux/verify_https.py https://chat.example.com
```

接着在两台设备上使用独立账号核对真实登录和 WebSocket。管理员在「员工管理」创建员工，测试私聊未读、群聊同步、断线补发、文档定位评论、撤权和停用。企业模型默认未配置。确认数据外发范围和用量权限后，在「助手」接入企业模型，先用虚构材料验证。个人助手需由员工自行配对。

## 6. 升级与恢复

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
- 回退时不要让旧程序直接连接已升级的库。用旧版本及对应密钥验证恢复副本，核对员工、历史消息和文档，再确定切回时点及新增数据的处理方式。

## 从 Git 重建

需要完整的 Git 检出，使用干净的提交和 Bun 1.4.4，在仓库根目录执行。源文件归档会排除工作区外部的本机状态。修改版请自行校验并更新发布清单，不能直接套用 r2 固定的校验值。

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
