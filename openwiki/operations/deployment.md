---
type: operations
title: Deployment & Release Units
description: How code reaches the three runtime locations — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular build + Monaco, no service restart), deploy_web.sh (public homepage to NAS) — plus the docker-compose alternative, OpenWrt router onboarding via install_openwrt_singbox.sh, each script's post-deploy assertions, and the operational gotchas that affect deploys.
tags: [deployment, release, deploy-scripts, systemd, docker-compose, sing-box, openwrt, monaco, vault-edit, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# 部署与发版单元（Deployment & Release Units）

本仓库只是**源码与运维工具**，不是运行体。运行体分布在三个位置：管理机（`vault-edit` Go 服务 + Angular 管理台）、NAS（规则桶 + 公网首页）、各路由（sing-box）。代码到达这些位置的方式被刻意收敛为**三个可独立发版的单元**，各有专属脚本、目标位置与部署后断言；路由侧永远是配置，不是构建产物。

## 1. 三个可独立发版的单元

| 单元 | 脚本 | 产物与目标 | 是否重启 | 部署后断言 |
|---|---|---|---|---|
| 后端 Go 服务 | `scripts/deploy_service.sh` | `/usr/local/bin/vault-edit` + `/etc/systemd/system/vault-edit.service` + `/etc/vault-edit.env`（0600） | 是（systemd 自动重启） | `/health`、`/edit/` 200，`/publish` 无 key 401 |
| Angular 管理台 + Monaco | `scripts/deploy_console.sh` | `/usr/local/share/vault-edit/edit/`（`PAGE_DIR`）+ `/usr/local/share/vault-edit/static/monaco/vs` | **否**（纯静态文件替换） | `/edit/` 200、Monaco loader 200、入口 `main-*.js` 200、`/publish` 无 key 401 |
| 公网首页 | `scripts/deploy_web.sh` | NAS 规则共享目录 `index.html`（`web/index.html` 单文件复制） | 否 | 首页 200（注意 NAS nginx 缓存） |

```mermaid
flowchart TD
    DEV["开发机仓库 SingBoxManager"]
    DS["scripts/deploy_service.sh"]
    DC["scripts/deploy_console.sh"]
    DW["scripts/deploy_web.sh"]
    IO["scripts/install_openwrt_singbox.sh"]
    CMP["docker compose up -d --build"]
    subgraph ADMIN["管理机 console.lan"]
        BIN["/usr/local/bin/vault-edit 与 systemd vault-edit.service"]
        PAGE["/usr/local/share/vault-edit/edit 与 static/monaco"]
    end
    NASB["NAS 规则共享目录 index.html"]
    subgraph ROUTERNEW["新路由 OpenWrt"]
        SBB["/opt/sing-box 与 /etc/init.d/sing-box 与 /etc/sing-box/config.json"]
    end
    CT["sbm/vault-edit 容器 9099 与 9098 加 vault-data 卷"]
    DEV --> DS
    DEV --> DC
    DEV --> DW
    DEV --> IO
    DEV --> CMP
    DS -->|"交叉编译 linux/amd64 单次 scp sudo 安装 重启"| BIN
    DC -->|"ng build 后整目录替换 不重启"| PAGE
    DW -->|"复制 web/index.html"| NASB
    IO -->|"musl 二进制 init 脚本 初始配置"| SBB
    CMP -->|"镜像内含 Go sing-box Monaco"| CT
```

*三个发版脚本与两条备选通道把仓库产物送到三个运行位置；只有 `deploy_service.sh` 会重启服务，路由由 `install_openwrt_singbox.sh` 一次性铺好即可被管理台接管。*

只有改 Go 服务才会重启任何东西；前端与首页都是文件替换。发布后的健康检查与回滚细节见 [Health Checks & Rollback](health-checks-and-rollback.md)，系统级拓扑见 [System Overview](../architecture/overview.md)。

## 2. 单元一：`deploy_service.sh` — Go 服务 + systemd + env

```bash
export ROUTER_PW='<管理机 sudo 口令>'
export VAULT_KEY='<clash_api secret>'
scripts/deploy_service.sh
```

脚本五个阶段（`scripts/deploy_service.sh`）：

1. **交叉编译**：在 `service/` 里 `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w"`。
2. **暂存上传物**：二进制 + 仓库里的 `service/vault-edit.service` + 生成的 `/etc/vault-edit.env` + 安装脚本 + 0600 口令临时文件。
3. **一次 scp 上传全部**：`sshpass` 连续多次握手会被 sshd 掐断，所以二进制、unit、env、安装脚本、口令文件**一次传完**。
4. **远端 sudo 安装**：先把旧二进制备份为 `/usr/local/bin/vault-edit.bak-<ts>`，再 `install` 二进制（0755）、unit（0644）、env（**0600 root:root**），建 `edit/` 与 `static/` 目录，`systemctl daemon-reload && systemctl restart vault-edit`。sudo 口令走 0600 临时文件喂 `sudo -S`，**不出现在 argv 里**。
5. **健康检查**：逐项 curl 断言，任何一项不符即以非零退出。

env 文件里除了必填的 `VAULT_KEY`，脚本还会把调用方导出的 `SHARE_MODE`、`SMB_ADDR/SMB_SHARE/SMB_PATH/SMB_USER/SMB_PASS`、`SFTP_ADDR/SFTP_PATH`、`PUBLIC_BASE` 逐行写进 `/etc/vault-edit.env`。裸机默认口径：`SHARE_MODE=smb`（纯 Go SMB2 直连 NAS，无需 cifs 挂载）、`DB_FILE=/etc/vault-edit/sbm.db`（存储配置与路由凭据都在这个 SQLite 库，详见 [Persistence (SQLite)](../concepts/persistence-sqlite.md) 与 [Rule Storage (ShareFS)](../concepts/storage-sharefs.md)）。

systemd unit（`service/vault-edit.service`）用 `EnvironmentFile=/etc/vault-edit.env` 注入环境，`Restart=always` + `RestartSec=3` 保证进程崩溃后自动拉起。**部署后断言**：

```
✓ /health → 200
✓ /edit/ 页面 → 200
✓ /static/monaco → 200        # 首次部署前端之前这里是 404，正常
✓ /rule-set/rs-tg.json → 200
✓ 无 key 发布应被拒 → 401
```

`/publish` 无 key 必须回 401 是发布通道鉴权依然生效的直接证据；`VAULT_KEY` 缺失时服务根本起不来（唯一致命启动条件），其余初始化失败（SQLite、共享、文件端口）只告警不退出。

> **只改前端时不要跑这个脚本**——它会白白重启服务。`deploy_service.sh` 已不再上传页面，页面归 `deploy_console.sh`。

## 3. 单元二：`deploy_console.sh` — Angular 管理台 + Monaco（不重启）

```bash
export ROUTER_PW='<管理机 sudo 口令>'
scripts/deploy_console.sh
```

脚本六个阶段（`scripts/deploy_console.sh`）：

1. **构建**：`cd web/console && npx ng build --base-href=/edit/`（无 `node_modules` 时先 `npm ci`）。产物是带内容 hash 的多文件。
2. **Monaco 准备**：`npm pack monaco-editor@0.57.0` 取整份 `min/vs`（含 `language/json/json.worker.js`，编辑器需要 worker，只放 `editor.main.js` 会白屏）；tgz 缓存在 `/tmp/monaco-pack`，解包缓存在 `/tmp/monaco-vendor-<版本>`。
3. **按 VERSION 跳过**：读远端 `/usr/local/share/vault-edit/static/monaco/VERSION`，与脚本里的 `MONACO_VERSION` 相同就**跳过上传**——Monaco 每个 VERSION 只铺一次；改版本 = 改脚本里的 `MONACO_VERSION` 再重跑。
4. **上传**：页面 tar（及按需的 Monaco tar）+ 0600 口令文件一次 scp。
5. **远端 sudo 安装**：先 `cp -a` 备份整目录为 `edit.bak-<ts>`，**清空后整体替换**，`chmod -R a+rX`；需要时同样备份并替换 Monaco（`vs.bak-<ts>` + 写 `VERSION`）。Angular 产物是带 hash 的多文件，**只覆盖 index.html 会让 `main-*.js` 404**，必须整目录替换。
6. **校验**：`/edit/` 200、`/static/monaco/vs/loader.js` 200、`/rule-set/rs-tg.json` 200、`/publish` 无 key 401，并且从线上 `index.html` 里抓出 `main-*.js` 入口再验一次 200。

**全程不重启 Go 服务**——页面与编辑器都是静态文件，Go 侧 `/edit/` 命中文件即发、否则回落 `index.html`（`service/files.go` 的 `servePage`），磁盘文件一换即刻生效。发布完浏览器强刷即可（`index.html` 是 `no-store`，带 hash 的资源按名加载）。

> **macOS 必加 `LC_ALL=C LANG=C`**：macOS 自带 bash 3.2 在 UTF-8 locale 下，脚本第 2 步就会报 `MONACO_VERSION: unbound variable` 中止（`set -u` 下变量名紧贴全角括号所致）。中止发生在上传之前，线上不受影响；正确姿势：
> ```bash
> LC_ALL=C LANG=C ROUTER_PW='…' scripts/deploy_console.sh
> ```

## 4. 单元三：`deploy_web.sh` — 公网首页到 NAS

```bash
scripts/deploy_web.sh      # web/index.html → NAS <规则共享目录>/index.html
```

只做三件事：确认 NAS 挂载点存在（`NAS_DST` 默认 `/Volumes/HddShare/WebEdit`，即开发机上挂载的 `smb://192.168.31.8/HddShare`，不存在即中止）→ `cp web/index.html` 过去 → 带时间戳参数 curl 一次首页看状态码。注意 **NAS 的 nginx 有约 1 分钟的文件句柄缓存**，发布后可能短暂拿到旧页面，断言前等 1–2 分钟或多探几次。管理台不在公网：`https://rules.example.com/edit/` 应返回 404（见 [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) 的暴露边界）。

## 5. 发布后体检：`scripts/check.sh`

```bash
VAULT_KEY='<clash_api secret>' scripts/check.sh
```

发布任一单元后都应跑一遍全链路体检（`scripts/check.sh`）：

- **管理台**：`/health` 200；LAN 与虚拟内网两个入口 `/edit/` 200；`/rule-set/*.json` 200；Monaco loader 200；首页引用的 `main-*.js` 200；`/publish` 无 key 401。
- **公网**：`/edit/` 必须 **404**、`/` 200、样本桶 `*.srs` 200。
- **路由**：带 key 的 `/proxies` 200；三个页面来源的 CORS 预检都回 `Access-Control-Allow-Origin`，未知来源没有。
- **文件通道**：`GET /share/health` 全绿（存储模式连通 + 公网样本桶可拉取）——这也是管理台顶栏状态点的数据源。

## 6. 备选路径：Docker 镜像与 compose

`Dockerfile` + `docker-compose.yml` 提供**裸机脚本的容器等价物**：一个镜像把 Go 服务、sing-box 编译器、Angular 管理台、Monaco 静态资源全部装进去，`docker compose up -d --build` 一步替代 `deploy_service.sh + deploy_console.sh`。（`Dockerfile` 与 compose 头部注释引用的 `docs/deploy.md §11` 在当前 `docs/deploy.md` 中尚未成节，以此两文件为准。）

镜像分五个构建阶段（`Dockerfile`）：

1. **console**：node:24-alpine 里 `npm ci` + `npx ng build --base-href=/edit/`（等价 console 脚本第 1 步）；
2. **monaco**：`npm pack monaco-editor@$MONACO_VERSION` 后挪出 `min/vs`（等价第 2 步）；
3. **service**：golang:1.27-alpine 里 `CGO_ENABLED=0 go build -trimpath -ldflags "-s -w"`（与交叉编译参数一致）；
4. **singbox**：从 GitHub Releases 拉固定版本（`SINGBOX_VERSION`，默认 1.14.4）的 **musl** 变体——运行时是 Alpine/musl，glibc 构建会直接报 `no such file or directory`；
5. **运行时**：alpine:3.22，非 root `vault` 用户运行，ENV 默认口径（`LISTEN=:9099`、`FILES_LISTEN=:9098`、`PAGE_DIR`/`STATIC_DIR` 指向镜像内路径、`SINGBOX=/usr/local/bin/sing-box`、`DB_FILE=/var/lib/vault-edit/sbm.db`、`SHARE_MODE=local`），声明两个 VOLUME，`EXPOSE 9099 9098`，`HEALTHCHECK` 每 30s `wget /health`，`ENTRYPOINT` 直接跑二进制。

sing-box 版本钉死规则：**必须 ≤ 路由侧版本**（`.srs` 二进制格式只向下兼容，编译器过新路由可能加载失败；要对齐 1.15 内测线填完整 tag）。容器默认 `SHARE_MODE=local`（规则桶放 bind mount），改 SMB/SFTP 就在 `.env` 里配。

compose 编排（`docker-compose.yml`）：构建 `sbm/vault-edit:latest`；`env_file: .env`——**`VAULT_KEY` 必填**，`.env` 已进 `.gitignore` 绝不入库（模板见 `.env.example`）；发布 `9099:9099`（管理台，仅内网）与 `9098:9098`（只读规则源，可对外反代）；状态（SQLite、路由凭据）落在 `vault-data` 卷 `/var/lib/vault-edit`；`./data/rule-set` bind mount 供 local 模式桶；SMB/SFTP 直连 NAS 时按需加 `extra_hosts`。

## 7. 路由接入：`install_openwrt_singbox.sh`

```bash
ROUTER=192.168.31.32 ROUTER_PW='口令' scripts/install_openwrt_singbox.sh
```

从开发机一键给 OpenWrt 路由装 sing-box，**路由上无需预装任何东西**。七个阶段：

1. **探测**：CPU 架构（x86_64/aarch64/armv7l → amd64/arm64/armv7）、OpenWrt 系确认、`/opt` 分区剩余 ≥ 60MB（不足直接中止）；已有安装会告知将备份为 `sing-box.bak-<ts>`（配置不动）。
2. **本机下载**：按架构拉 sing-box 的 **musl** tarball（OpenWrt 是 musl libc），默认 1.14.4（`SINGBOX_VERSION` 可钉版本，≤ 路由侧即可），国内网络可加 `GH_PROXY` 镜像前缀；tarball 缓存在仓库 `.temp/`。
3. **本地生成** init 脚本与初始配置：init 按 procd 写（`/etc/init.d/sing-box`，respawn），配置可用 `CONFIG_JSON=` 指定本地文件，否则用内置最小模板。
4. **上传**二进制 + init + 配置到 `/tmp`。
5. **安装**：尝试装 `kmod-tun`（TUN 模式需要，失败只告警）→ 解压二进制到 `/opt/sing-box`（幂等，旧二进制备份）→ 装 init → **配置已有则不动**（升级场景，新配置留在 `/etc/sing-box/config.json.new`），没有才 `install -m 0600` 装入。
6. **启动并自检**：`/etc/init.d/sing-box restart` 后逐项断言——进程存活、版本可执行、`sing-box check` 通过、`:9090`（clash_api）监听、开机自启（`/etc/rc.d/S99sing-box` 存在）。
7. **提示后续动作**：抄生产配置（或 `CONFIG_JSON=` 重跑）、改 clash secret、加 CORS 白名单、管理台「添加后端 + 填 SSH 凭据」接管。

**装好的布局与管理机 `/router/*` 默认路径完全一致**——`/opt/sing-box/sing-box`、`/etc/init.d/sing-box`、`/etc/sing-box/config.json`，正是 `service/router_ssh.go` 里 `ROUTER_SINGBOX`/`ROUTER_INIT`/`ROUTER_CONFIG` 的默认值。所以新路由装完即可被管理台「配置」tab 直接接管（备份/校验/替换/重启/回滚全部由管理机 SSH 内联编排，路由侧不需要任何脚本）。

内置最小模板已经预置了接入要素：`route.rule_set[]` 两个 `type: remote`、`format: binary` 的桶指向 `RULES_BASE`（默认公网规则入口）、`update_interval: 1m`；`clash_api` 的 `access_control_allow_origin` 预放行三个页面来源 + `access_control_allow_private_network: true`。**新路由接入体系 = 远程 rule-set 指向同一批桶 URL + 把页面精确 origin 加进 CORS 白名单**，仓库零改动。origin 必须写精确的 `协议://主机:端口`，写 `10.x.x.0/24` 这类网段无效；改完配置的标准动作是备份 → `sing-box check` → `/etc/init.d/sing-box restart`（断流约 1–2s）。CORS 契约细节见 [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md)。

## 8. 升级矩阵与回滚落点

| 改了什么 | 跑什么 | 是否重启 |
|---|---|---|
| 前端页面/组件/样式 | `scripts/deploy_console.sh` | 否 |
| Go 服务/接口 | `scripts/deploy_service.sh` | 是（systemd 自动） |
| 规则桶内容 | 管理台「保存并发布」或 `scripts/publish.sh` | 否（路由 ≤60s 自拉） |
| 路由 config（CORS/rule_set/节点） | 备份 → `sing-box check` → `/etc/init.d/sing-box restart` | 是（断网 2~5s） |
| Monaco 版本 | 改 `deploy_console.sh` 里的 `MONACO_VERSION` 后重跑 | 否 |

每次部署都自动留下回滚落点：二进制 `vault-edit.bak-<ts>`、整页目录 `edit.bak-<ts>`（保留最近三个即可）、Monaco `vs.bak-<ts>`（回滚后要同步 `VERSION` 文件）、路由 `config.json.bak-<ts>-before-*`。注意备份目录时间戳用的是**管理机自己的时区（EDT）**，挑备份时别当成「很久以前的」。逐层回滚命令与演练见 [Health Checks & Rollback](health-checks-and-rollback.md)。

## 9. 部署的密钥规则

**唯一要部署的密钥是 `VAULT_KEY`，且只走环境变量**：

- 裸机：由 `deploy_service.sh` 写进 `/etc/vault-edit.env`（`install -m 0600 -o root -g root`），systemd `EnvironmentFile=` 注入；脚本注释明说「不进仓库、不进二进制」。
- 容器：只经 compose 的 `env_file: .env`；`.env` 在 `.gitignore` 里，`.env.example` 只留变量名模板。
- 登录门配置 `/etc/vault-edit/login.json`（0600）不由部署脚本管理——服务首次启动自动按默认口令创建，改口令 = 改文件后 `systemctl restart vault-edit`。
- clash 密钥活在路由 `config.json` 与浏览器 localStorage；路由 SSH 凭据只在管理机 SQLite `routers` 表。**仓库与 wiki 一律不落任何密钥**（历史教训：旧 key 曾进过公开仓库提交历史，轮换待办在 runbook §7）。

## 10. 影响部署的坑

1. **macOS 上 `deploy_console.sh` 必加 `LC_ALL=C LANG=C`**：否则 UTF-8 locale + bash 3.2 下第 2 步即中止（见 §3）；agent/cron 常注入 `LANG=C.UTF-8`，必现。
2. **Monaco 按 VERSION 只铺一次**：远端 `VERSION` 相同就跳过上传；Monaco 白屏多半是 `/static/monaco/vs` 没铺或只放了 `editor.main.js`（缺 json worker）。
3. **console 部署永不重启 Go 服务**；反过来只改前端也绝不要跑 `deploy_service.sh`。
4. **NAS nginx ~1 分钟句柄缓存**：`deploy_web.sh` 之后马上断言可能拿到旧首页。
5. **Angular 产物必须整目录替换**：只覆盖 `index.html` 会让带 hash 的 `main-*.js` 404，页面白屏——两个脚本都先备份再整体替换，就是这个原因。
6. **`sshpass` 连续握手会被掐**：发布脚本统一「一次 scp 上传全部 + 单次 ssh 安装」，sudo 口令走 0600 临时文件喂 `sudo -S`，不放 argv。
7. **`/publish` 无 key 401 与公网 `/edit/` 404** 是每次发布后都要确认的两条边界断言：前者证明发布鉴权未坏，后者证明管理台仍被挡在公网之外。

## Related pages

- [System Overview and Topology](../architecture/overview.md) — 三个发版单元在拓扑里的位置
- [Angular Console Architecture](../architecture/console-frontend.md) — 被 `deploy_console.sh` 发布的前端
- [Go Service Module Map](../architecture/service-modules.md) — 被 `deploy_service.sh` 发布的服务
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — `SHARE_MODE`/`SMB_*` 存储面
- [Persistence (SQLite)](../concepts/persistence-sqlite.md) — `DB_FILE`、迁移与 kv 配置
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — 密钥分层与暴露边界
- [Rule-Set Buckets](../concepts/rule-set-buckets.md) — 发布的对象本身
- [Health Checks & Rollback](health-checks-and-rollback.md) — 发布后体检与逐层回滚
- [Verification](../testing/verification.md) — 发布链回归（`npm run test:ops` 等）
