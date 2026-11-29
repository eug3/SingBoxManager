---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface of SingBoxManager — the /health and /share/health payloads, scripts/check.sh's four link-by-link assertion sections, router-side backup naming (config.json.bak-<ts>-before-apply) with automatic unhealthy-rollback, console edit.bak-<ts> artifact backups, and the top recurring failure modes with their fixes.
tags: [health-checks, observability, share-health, check-sh, rollback, backup-naming, troubleshooting, vault-edit, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# 健康检查与回滚（Health Checks & Rollback）

> 本文主机名 / 域名均为**示例占位**：`console.lan`（管理机）、`console-vpn.lan`（虚拟内网入口）、`nas.lan`（NAS）、`router-a.lan` / `router-b.lan`（路由）、`dash.lan:888`（看板入口）、`rules.example.com`（公网只读入口）。真实地址与凭据只在内部运维资料，不进仓库与 wiki。

这是系统的可观测与可恢复面：两个自检端点（`GET /health`、`GET /share/health`）、一条全链路体检脚本（`scripts/check.sh`）、一套**每次改动自动留档**的备份命名规则，以及高频故障的排查表。发版动作本身见 [Deployment & Release Units](deployment.md)；存储通道的内部机制见 [Rule Storage (ShareFS)](../concepts/storage-sharefs.md)；本页只讲「怎么确认它是好的、坏了怎么退回去」。

```mermaid
flowchart LR
    CS["scripts/check.sh 四段体检"]
    DSV["deploy_service.sh 部署后断言"]
    DSC["deploy_console.sh 部署后断言"]
    DOT["管理台顶栏状态点 每30s轮询"]
    HC["容器 HEALTHCHECK 每30s"]
    subgraph SVC["vault-edit console.lan 9099"]
        H1["GET /health 降级自报"]
        H2["GET /share/health 双探针"]
    end
    FP["只读文件端口 9098 极简 health"]
    CS --> H1
    CS --> H2
    DSV --> H1
    DSC --> H1
    DOT --> H2
    HC --> H1
```

*健康数据的消费方：体检脚本、两个部署脚本的部署后断言、容器 liveness、以及管理台顶栏那个状态点，全部收敛到同两个端点上。*

## 1. 服务端自检端点

### 1.1 `GET /health` —— 降级自报（而非存活探针）

`/health` 恒回 HTTP 200，把**当前生效配置与各子系统的实时状态**一次性摊开（`service/main.go`）：

| 字段 | 含义 |
|---|---|
| `ok` / `lang` | 恒 `true` / `"go"`（端点本身活着） |
| `share` / `shareMode` | 当前存储后端的人类描述（`smb://…` / `sftp://…` / `local:…`）与模式 |
| `page` / `static` | Angular 产物目录（`PAGE_DIR`）与静态资源目录（`STATIC_DIR`） |
| `files` | 只读文件端口（默认 `:9098`）的当前监听地址，未启用为空 |
| `db` / `dbOK` / `dbError` | SQLite 路径与 `SELECT 1` 实测结果（`dbHealthy`） |
| `routers` / `routersReady` | 旧凭据文件路径回显与 `os.Stat` 结果（权威凭据在 SQLite，此字段只作迁移源/路径提示） |
| `shareReady` / `shareFiles` / `shareError` | **当场** `currentShareFS().List()` 的结果：存储通道通不通、桶文件数、错误原文 |

每个字段都是响应时现算的（List、`SELECT 1`、stat），不是启动时的快照。设计哲学是**带病可用**：启动时除 `VAULT_KEY` 缺失（唯一致命条件）外，SQLite、桶共享、文件端口初始化失败都只打警告不退出，问题留给 `/health` 暴露；systemd unit 的 `Restart=always` 另行兜底进程崩溃。

登录门对 `/health` **放行**（`loginPublic` 白名单含 `/health`，另有 `/login`、`/logout`、favicon），所以体检与脚本无需任何凭据即可拿到这份自报——它是白名单里唯一的体检端点。

### 1.2 `GET /share/health` —— 存储双探针（顶栏状态点的数据源）

`probeShare`（`service/share_health.go`）一次跑两个探针，总判定 `ok = 文件通道 && 公网 URL` **双双通过**：

1. **文件通道（`file` 项）**：`ShareFS.List()` 给出桶文件数与后端描述（`mode`），再 `Stat(样本)` 确认真能读到文件、拿到大小与 mtime。样本默认 `rs-tg.srs`（存储配置 `sample` / `HEALTH_SAMPLE` 可改）。
2. **公网 URL（`http` 项）**：`GET ${PUBLIC_BASE}/rule-set/<样本>?probe=<纳秒时间戳>`（时间戳 query 防缓存），专用 8s 超时客户端，响应体最多读 1MB；`ok` = 状态码 200 **且** body 非空，并记录 `Last-Modified`（用于比对「发布的新字节是否已经出现在公网」）。`publicBase` 未配置时记「公网地址未配置」。

这个端点**只查「桶能不能读」**，与路由 sing-box 配置无关。它也是同一函数 `probeShare` 的复用点：管理台齿轮里的「测试」按钮走 `POST /share/probe`，用**候选配置**（不落盘）跑完全相同的两个探针，返回同构结果。

消费方：

- **管理台顶栏状态点**：`ShareHealthService` 启动即探、每 30s 轮询一次，点状态点立即重测；齿轮弹窗保存存储配置后立即触发一次重测。
- **`scripts/check.sh` 第 4 段**（见下）。

**鉴权注意**：handler 本身只读、不含口令，但它仍站在 `:9099` 全站 `loginGate` 门后——浏览器带登录会话 Cookie 自然通过；**脚本调用必须带 `-H "X-Vault-Key: …"`**，否则拿到 401（`scripts/check.sh` 第 4 段的无凭据 curl 早于登录门上线，跑在现代服务上会落进它的「不可用」兜底提示）。登录门的完整口径见 [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md)。

### 1.3 `:9098` 只读文件端口的极简 `/health`

独立文件端口有另一个更小的 `/health`：`ok`（= `List` 是否成功）+ `role: "files"` + 文件数；其余路径一律 404。它**完全不在登录门后**（独立 HTTP server），是给对外反代链路做存活确认用的——`/edit`、`/router/*`、`/publish` 在这个端口上不可能泄漏。

## 2. `scripts/check.sh` —— 四段全链路体检

```bash
VAULT_KEY='<clash_api secret>' scripts/check.sh
```

脚本按「由内向外」分四段，每段是一组逐项 `curl` 断言：

| 段 | 范围 | 断言 |
|---|---|---|
| 1. 管理台 `console.lan:9099` | 控制台本体 | `/health` 打印自报；LAN 与虚拟内网（`console-vpn.lan`）两个入口 `/edit/` 均 200；`/rule-set/rs-tg.json` 200；Monaco loader `/static/monaco/vs/loader.js` 200；从 `/edit/` 页面里抓出 `main-*.js` 入口名再验一次 200；`/publish` **无 key 必须 401** |
| 2. 公网边界 `rules.example.com` | 只读面收口 | 公网 `/edit/` 必须 **404**；公网 `/` 必须 200；三个样本桶 `rs-tg` / `rs-media` / `bard-domains` 的 `.srs` 均 200（带字节数） |
| 3. 路由 clash-api 与 CORS | 每台路由 | 带 `Bearer $VAULT_KEY` 的 `/proxies` 200；对三个页面来源（`dash.lan:888` / `console.lan:9099` / `console-vpn.lan:9099`）各发一次 OPTIONS 预检并数 `access-control-allow-origin` 头，**三处都要有**。未设 `VAULT_KEY` 时整段跳过 |
| 4. 规则桶通道 | 存储双探针 | 拉 `/share/health` 并解析出「文件通道 mode → ✓/✗（文件数/样本/字节/耗时）」与「公网 URL → 状态码 ✓/✗（字节/耗时）」两行；解析失败（如被登录门 401）打印兜底提示。末尾另附开发机 NAS 挂载检查（纯信息性，已不参与发布链路） |

第 1、2 段合起来就是**公网边界不变量**：管理台目录已从公网共享摘除，公网 `/edit/` 永远 404、首页与桶永远 200；对外只允许反代 `:9098`。这条边界每次体检都被重新钉一遍。

浏览器侧的人工抽查（发版后建议顺手做）：管理台 → 任一路由，「概览」曲线有数据、「分组与节点」有组、「连接」有行、`🧩 规则编辑` 能打开 Monaco 且底部显示「✓ 合法 …」。

### 2.1 登录门对脚本体检的影响（2026-11-28 后）

登录门放行 `/login`、`/logout`、`/health`、favicon 与**带正确 `X-Vault-Key` 的请求**；其余 `:9099` 路径在门后：

- 无凭据的页面/静态类 GET（`/edit/`、`/static/*.js`）→ **302 到 `/login`**；
- 无凭据的 JSON 接口（`/rule-set/*`、`/share/health`）→ **401「未登录」**；
- `check.sh` 与两个部署脚本里的无凭据 curl 写于登录门之前：`/health` 照常工作，其余断言需要**给请求补 `-H "X-Vault-Key: $KEY"`**（或先登录拿会话 Cookie）才能恢复 200 断言语义；
- 「`/publish` 无 key 401」断言在门后依然成立——只是 401 先由登录门给出（body 是「未登录」）而非发布鉴权（body 是 `bad key`），**看响应体文案可区分两者**。

## 3. 备份与回滚

原则：**每次改动先自动留档，回滚永远有现成落点**。所有 `bak-<ts>` 里的时间戳都是**产生它的那台机器自己的时钟**——路由备份的时间戳在路由上，管理台产物备份的时间戳在管理机自己的时区（EDT，比开发机慢 12 小时），挑选备份时别按本地时钟误判新旧。

### 3.1 路由配置：apply 通道自动备份 + 不健康自动回滚

管理台「配置」tab 的「应用并重启」走 `POST /router/apply`，整条编排由管理机通过 SSH 完成（路由上无预装脚本），失败路径是全自动的：

```mermaid
sequenceDiagram
    autonumber
    participant UI as 管理台浏览器
    participant VE as vault-edit console.lan 9099
    participant RT as router-a.lan SSH
    UI->>VE: POST /router/apply config expectSha
    VE->>VE: 鉴权 VAULT_KEY 或该路由 clash secret
    VE->>RT: sha256sum 读取当前配置摘要
    alt expectSha 不匹配
        VE-->>UI: 409 STALE 配置已被他人修改
    else 内容与现网相同
        VE-->>UI: changed=false NO_CHANGE 不重启
    else 校验通过且内容有变
        VE->>RT: 上传 /tmp/vault-apply-*.json 并执行 sh -s 内联脚本
        RT->>RT: sing-box check 失败即 CHECK_FAILED 退出码13
        RT->>RT: 自动备份 config.json.bak-ts-before-apply
        RT->>RT: 原子替换 config.json 并 restart
        RT->>RT: 健康判定 新pid 且 9090 在听 最多等60s
        alt 健康
            RT-->>VE: APPLIED 加 downtime_s
            VE-->>UI: 200 changed=true
        else 不健康
            RT->>RT: 还原 before-apply 备份并再次 restart
            RT-->>VE: UNHEALTHY_ROLLBACK 加 ROLLBACK_OK 或 ROLLBACK_FAILED
            VE-->>UI: 502 已自动回滚
        end
    end
```

*apply 的完整失败语义：三种前置拒绝（409/NO_CHANGE/check 422）发生在动配置之前；动了之后唯一允许的结局是「健康」或「已还原旧配置」。*

关键细节：

- **备份是 apply 的一步，不是操作者的责任**：脚本内嵌 `BAK="$CFG.bak-$TS-before-apply"; cp -p "$CFG" "$BAK"`，备份失败（退出码 14）直接中止、不碰现网。
- **健康判定是双条件**：必须「sing-box 进程 pid 换新」**且**「`:9090` 在监听」，最多等 60s。只看端口会被旧进程退出前残留的 socket 骗过（实测踩过）；`TestRemoteScripts` 单测把这条双条件钉死。
- **标记词 → HTTP 状态码**：`STALE`→409、`CHECK_FAILED`→422（sing-box check 未通过）、`UNHEALTHY_ROLLBACK`/SSH 失败→502；结果判定按输出标记词优先，退出码只作兜底。
- **仅重启**（`POST /router/restart`）复用同一套健康判定：成功回 `RESTARTED` + `downtime_s`，不健康 `RESTART_UNHEALTHY` 退出码 17（不改配置，需人工回滚）。
- **实测耗时**：apply 约 1.3s、restart 约 1.1–2.4s，`downtime_s=1~2`；手工改配置重启约 2~5s。
- **留痕**：apply 的 `BACKUP=<路径>` 会被抽出写进 SQLite `apply_log`（连同 changed/前后 sha/耗时）；`GET /db/info` 可看四张表行数与最近 5 次发布——排查「改了没生效」时先看这里确认发布真的落盘了。

### 3.2 手工改路由配置的命名口径

绕过管理台手工改配置时，沿用同一套**带原因后缀**的命名规则（备份放在各自路由的 `/etc/sing-box/`）：

```
config.json.bak-<日期>-before-bulk-remotes     # 规则全量远程化前
config.json.bak-<日期>-before-cors             # 加看板来源前
config.json.bak-<日期>-before-99origin         # 加管理机 LAN 来源前
config.json.bak-<日期时间>-before-easytier-origin  # 加虚拟内网来源前
config.json.bak-<ts>-before-api                # 启用 sing-box API service 前
config.json.bak-<ts>-before-apply              # （apply 通道自动写）
```

标准手工动作：`cp -p` 带原因后缀备份 → 保住原文件的缩进/行尾格式 → `/opt/sing-box/sing-box check -c` → 替换 → `/etc/init.d/sing-box restart`。Socat 转发修正另有 `/etc/config/socat.bak-<日期>-before-udpfix`。逐台记录的历史备份清单见 runbook §4/§8。

### 3.3 逐层回滚速查

| 层 | 自动留档 | 回滚动作 | 是否重启 |
|---|---|---|---|
| 管理台页面 `/edit/` | `edit.bak-<ts>`（整目录，每次 `deploy_console.sh` 自动留） | `cp -a /usr/local/share/vault-edit/edit.bak-<ts>/. /usr/local/share/vault-edit/edit/`（建议保留最近三个） | **否**（纯静态，磁盘换完即生效） |
| Monaco | `vs.bak-<ts>` + `VERSION` 文件 | `mv vs.bak-<ts>` 回去，**并同步 `VERSION`**，否则下次部署会误判跳过 | 否 |
| Go 服务 | `/usr/local/bin/vault-edit.bak-<ts>`（`deploy_service.sh` 自动留） | `cp` 回去 + `systemctl restart vault-edit` | 是 |
| 登录门二进制 | `vault-edit.bak-login-<ts>` | `install -m 0755` 回去 + `systemctl restart vault-edit` | 是 |
| 路由 config | `config.json.bak-<ts>-before-apply`（apply 自动）或手工 `before-<原因>` | `cp` 备份回 `config.json` + `/etc/init.d/sing-box restart`（断流 2~5s） | 是 |
| 规则桶 | 无自动快照（NAS 侧运行数据，**不在仓库里**） | **重新发布旧内容**（管理台编辑后「保存并发布」或 `VAULT_KEY=… scripts/publish.sh <桶> <旧json>`）；或从 NAS 备份/Git 历史恢复 `.json` 后再发布 | 否（路由 ≤60s 自拉） |
| 公网目录（管理台已摘除） | NAS `_bak-WebEdit-edit-…` 目录 | 从备份目录移回，**并恢复看板来源的 CORS**（两者成对） | 否 |
| 存储后端/公网入口 | SQLite kv 里的上一份配置 | 管理台齿轮改回并保存（热生效），无需重启 | 否 |

规则桶没有服务端自动快照，这是刻意的边界：桶的 `.json/.srs` 是 **NAS 上的运行数据**，仓库只管页面与服务代码；发布链路本身是 fail-closed 的（先在本机临时目录编译 `.srs`、成功才成对写回 NAS），所以「回滚」的语义就是「把旧内容再发布一遍」。

## 4. 高频故障模式与处置

README「故障排查」与 runbook「坑」的交集，按出现频率排序：

| # | 现象 | 根因 | 处置与验证 |
|---|---|---|---|
| 1 | 管理台后端页 401 | 该后端的密钥既不是后端自己的、也不是可用的全局密钥（后端密钥缺省回落全局密钥） | 在该后端「⚙ 后端配置」或「配置」页连接门禁里填 `clash_api` secret（顶栏不再收密钥）。注意与登录门 401（「未登录」）和 `/publish` 401（`bad key`）是三回事，看文案区分 |
| 2 | `Failed to fetch` / 无 ACAO | 路由 `access_control_allow_origin` 没含**精确**页面来源；写网段（如 `10.x.x.0/24`）无效 | 每台路由补精确 `协议://主机:端口` → `sing-box check` → restart；页面换入口（换 IP/端口）要同步所有路由。**服务端探活仍 200，别被误导**——拦截发生在浏览器侧；用 `check.sh` 第 3 段的预检计数验证 |
| 3 | `/edit/` 白屏、控制台 404 `main-*.js` | 只覆盖了 `index.html`；Angular 产物是带 hash 的多文件 | 必须整目录替换（`deploy_console.sh` 已处理：先备份 `edit.bak-<ts>` 再清空重铺）；Go 侧 `/edit/` 有「命中文件即发、否则回落 index.html」的 SPA 兜底，缺的是磁盘上的 hash 文件 |
| 4 | Monaco 编辑器不出来 | 管理机 `<STATIC_DIR>/monaco/vs` 没铺，或只放了 `editor.main.js`（缺 `language/json/json.worker.js`） | `deploy_console.sh` 会按 VERSION 铺整份 `min/vs`（不依赖 CDN）；验 `/static/monaco/vs/loader.js` 200。回滚 Monaco 记得同步 `VERSION` 文件 |
| 5 | 规则改了不生效 | 三选一：桶内容没变（路由按 **hash** 判定，touch 不算、重编译必换字节）/ 60s 拉取窗口未过 / NAS 写回失败；另有 NAS nginx **0–60s 文件句柄缓存**可能回旧文件 | 看 `/db/info` 确认发布落盘（字节+sha）；等满 60s；`/share/health` 验通道与公网字节；路由日志出现 `updated rule-set <桶>` 才算生效；zashboard 连接表看 `rule=rule_set=<桶>` |
| 6 | 虚拟内网 peer 表正常但 ping 不通（EasyTier 类） | 中间路由 Socat 端口转发把 `proto udp` 误写成 `dest_proto tcp4`：UDP 握手被扭成 TCP，且每个入向 UDP 包 fork 一个 socat 子进程（实测堆到上千个）→ 管理机侧**控制面活、数据面全死** | 路由上 `uci set socat.<id>.dest_proto='udp4' && uci commit socat` → `killall -9 socat` 后重启 socat → 管理机 `systemctl restart easytier`；修完 socat 进程数回落、peer 全 p2p 0% 丢包。回滚 `/etc/config/socat.bak-*-before-udpfix`。**以后再加 udp 转发务必 `udp4`**；「管理机到不了某路由」若发生在虚拟内网故障期，别当成拓扑结论 |
| 7 | apply/restart 后路由没恢复 | 健康判定不过 → 已自动还原 `before-apply` 备份并重启（`UNHEALTHY_ROLLBACK`）；或新配置本身有问题被 check 拒绝（422） | 看 apply 响应里的 `log` 标记词与 `/db/info` 的 `apply_log`；确认 clash `/version` 带 key 回 200；必要时手工 `cp config.json.bak-*-before-apply` 回去 + restart |
| 8 | sing-box 进程消失、路由悄悄裸奔 | 内核 OOM 杀掉后 procd **不会**再拉起：`respawn` 只在异常退出后的等待期生效，显式 `stop` 或崩溃循环耗尽耐心后实例停在 `running:false`（`exit_code:137`） | `ubus call service list '{"name":"sing-box"}'` 诊断；管理台「重启 sing-box」拉起；`logread | grep -i "Out of memory\|crash loop"` 找证据——主路由 `logd` 只留 64K（约 20 秒），要复盘就当场 `logread -f` 抓走或调大 `logd -S` |
| 9 | 脚本/体检拿到 302 或 401（登录门上线后） | 无凭据请求被 `loginGate` 拦截：页面/静态 GET → 302 `/login`，JSON 接口 → 401「未登录」 | `/health` 与 `:9098` 不受影响；其余探测补 `-H "X-Vault-Key: $KEY"` 或先登录拿 Cookie；`/publish` 的「无 key 401」断言不受影响 |

两条与部署链相关的「伪故障」顺带记录：macOS 上 `deploy_console.sh` 必加 `LC_ALL=C LANG=C` 前缀（bash 3.2 + UTF-8 locale 下脚本第 2 步即中止，中止发生在上传之前、线上不受影响）；`deploy_web.sh` 后马上断言公网首页可能拿到旧字节（NAS nginx ~1min 句柄缓存），等 1–2 分钟或多探几次。

## Related pages

- [Deployment & Release Units](deployment.md) — 三个发版单元、各脚本的部署后断言与回滚落点
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — `/share/health` 双探针背后的存储抽象与热配置
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — 登录门、三把密钥与 CORS 白名单的完整口径
- [System Overview](../architecture/overview.md) — 端口/暴露矩阵与两条写通道
- [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md) — 「规则桶回滚 = 重新发布」的完整链路
- [Workflow: Router Config Apply](../workflows/router-config-apply.md) — apply 通道（备份→check→替换→重启→回滚）的细节
- [Verification](../testing/verification.md) — `go test` / `npm run test:ops` 等发布前回归
