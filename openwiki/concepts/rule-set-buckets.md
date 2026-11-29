---
type: concept
title: Rule-Set Bucket Model
description: The domain model of SingBoxManager rule buckets — the rs-*/bard-domains naming whitelist, the .json/.srs pair written by POST /publish, the four allowed rule keys, the ~60s remote rule-set pull effect on routers, ordered evaluation with shadow buckets, and the index/create/rename/delete lifecycle driven by the console file tree.
tags: [rule-set, buckets, publish, sing-box, nas, vault-edit, shadow-bucket, remote-rule-set, console]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# 规则桶模型（Rule-Set Bucket Model）

"规则桶"（rule bucket）是整个系统的核心领域对象：所有路由器的域名/IP 分流规则都托管为
NAS 上的远程 rule-set 桶，改桶内容 = 各路由 60 秒内自动拉取生效、全程零重启。本页给出桶的
完整模型：文件形态与命名白名单、`POST /publish` 的发布管线与四键约束、桶生命周期端点与
管理台文件树、路由侧 60 秒拉取的生效模型，以及桶顺序语义与影子桶这个历史坑点。

## 1. 桶是什么：`.json` 源 + `.srs` 产物的成对文件

每个桶在 NAS 共享目录（默认 `WebEdit/rule-set/`，经 ShareFS 读写，见
[Storage: ShareFS](storage-sharefs.md)）下表现为**一对文件**：

- `<桶>.json` —— 人可编辑的规则源（`version` + `rules`）；
- `<桶>.srs` —— 管理机本机 `sing-box rule-set compile` 编译出的二进制产物，**路由实际拉取的就是它**。

桶是**运行时数据，不属于仓库**：仓库只拥有页面与服务代码，NAS 拥有活的规则文件（见
[System Overview](../architecture/overview.md)）。现网约 23 个桶（runbook §2 有按匹配顺序的
完整清单，含每个桶的出站与条数）。

路由侧在每个 `config.json` 的 `route.rule_set[]` 里以 `type: remote`、`format: binary` 声明
桶，`url` 指向公网只读入口（形如 `https://rules.example.com/rule-set/<桶>.srs`），
`update_interval: 1m`，`cache_file` 兜底。**新路由只要指向同一批 rule-set URL 就接入同一套
规则源**，仓库与 NAS 都不用改（该声明口径见 `docs/runbook.md` §1 架构图与 README「多路由扩展」）。

读通道有三条，同一批字节：

| 通道 | 谁在用 | 说明 |
|---|---|---|
| 公网入口 / NAS `:888` | 路由拉取 `.srs`、公网用户 | NAS nginx 直接发共享目录文件 |
| 主服务 `:9099` 的 `GET /rule-set/<桶>.{json,srs}` | 管理台（同源，免 CORS） | 服务端经 ShareFS 读 NAS |
| 只读文件端口 `:9098` | 可对外反代的文件面 | 只挂 `/rule-set/*` 与 `/health` |

## 2. 代码强制的不变量：命名白名单与四键约束

### 2.1 桶名白名单（防任意路径写 NAS）

```go
bucketRe = regexp.MustCompile(`^(rs-[a-z0-9-]+|bard-domains)$`)
rsFileRe = regexp.MustCompile(`^(rs-[a-z0-9-]+|bard-domains)\.(json|srs)$`)
```

- 唯一的非 `rs-` 名字是存量桶 `bard-domains`（Bard 出站；runbook §2 桶表 014 位）。
- **所有桶面都过这两个正则**：`/publish`、`POST /rule-set/create`、`POST /rule-set/rename`、
  `GET /rule-set/<桶>.{json,srs}`、`DELETE /rule-set/<桶>.json`、`POST /share/import`。
- 管理台在调用前用同一个正则（`rule-editor.ts` 的 `BUCKET_RE`）先做客户端预检；
  `TestBucketWhitelist` 钉住放行/拒绝两列样例（`rs-tg`、`rs-media`、`bard-domains`、
  `rs-custom-2` 过；`../rs-tg`、`rs-TG`、`other`、`rs-tg.json` 拒）。

### 2.2 `/publish` 只收"纯规则桶"：四键约束

`config.go` 里 `ruleKeys = {domain, domain_suffix, domain_keyword, ip_cidr}`。`parseRules`
的完整约束：

- `rules` 必须是**非空数组**（缺/空都报 `rules[] required`）；每条是**非空对象**；
- 键只能是这四类（未知键报 `unknown key %q`）；
- 值必须是**非空字符串数组**（空串或非字符串元素报错）；
- `content` 允许是对象，也允许是「JSON 字符串」形态（CLI 发布就这么传，服务端先解一层）。

完整 route 规则（rule_set 定义、引用、顺序、启停）**不是桶内容** —— 那是 config 结构，走配置
通道（见 [Workflow: Router Config Apply](../workflows/router-config-apply.md)）。

注意两层白名单的分工：管理台「规则编辑」的即时预校验（`VaultService.validate`）用**更宽的**
`ALLOWED` 集合（多收 `domain_regex`、`ip_is_private`、`source_ip_cidr`、`port`、`port_range`、
`network`、`protocol` 等）只做秒级反馈；服务端发布时仍按四键拒收，前端放行 ≠ 发布成功。

## 3. 发布管线：`POST /publish`

```mermaid
flowchart TD
    REQ["POST /publish"] --> AUTH{"publishAllowedOrigin 同源放行<br>否则比对 X-Vault-Key"}
    AUTH -->|"都不满足"| R401["401 bad key"]
    AUTH -->|"通过"| NAME{"bucketRe 桶名白名单"}
    NAME -->|"不合法"| R400A["400 bad bucket name"]
    NAME -->|"合法"| VAL["parseRules 校验 rules 结构与四键"]
    VAL -->|"不合法"| R400B["400 带 rules[i] 定位的错误文案"]
    VAL -->|"合法"| SHARE{"共享可达探测"}
    SHARE -->|"不可达"| R503["503 share 不可用"]
    SHARE -->|"可达"| NORM["规范化 JSON：version 1 + 2 空格缩进 + 末尾换行"]
    NORM --> CMP["临时目录里用本机 sing-box rule-set compile 编译 srs"]
    CMP -->|"编译失败"| R500["500 编译报错留尾部 400 字节，NAS 未被写入"]
    CMP -->|"成功"| W["成对写回 bucket.json 与 bucket.srs（临时名 rename）"]
    W --> LOG["logPublish 落 SQLite publish_log"]
    LOG --> RESP["200：json 与 srs 字节数、sha256 前 16 位、60s 自动刷新提示"]
```

*发布管线：鉴权 → 白名单 → 校验 → 探测 → 编译 → 成对写回；编译先于一切 NAS 写入，
失败桶永远到不了路由。*

逐段说明：

- **鉴权与路由密钥无关**：页面同源调用（`Origin`/`Referer` 在管理台白名单里）直接放行 ——
  "页面本身已能打开 = 有操作权"；脚本/无浏览器场景才需要 `X-Vault-Key = VAULT_KEY`。
  规则桶只管"谁能改 NAS 上的规则文件"，所以不再要求用户手填 clash 密钥。
- **共享探测**：SMB 模式会真的连一次 NAS，local 模式查目录；不可用直接 503，不写半截状态。
- **规范化输出**：`version=1` + 2 空格缩进 + 末尾换行（与页面「格式化」按钮一致），保证同内容
  得到稳定的字节与编译结果。
- **编译隔离**：`compileRuleSet` 在临时目录里先写 `a.json` 再编译出 `a.srs`，成功才返回字节 ——
  **编译失败不落 NAS**，半成品桶不会被路由拉走。编译报错只留尾部 400 字节（`trunc`）。
- **成对 + 原子写回**：先写 `<桶>.json` 再写 `<桶>.srs`；ShareFS 的 `WriteFile` 本身是
  "临时名 + rename"（`.tmp-sbm`），路由拉不到写了一半的文件（见
  [Storage: ShareFS](storage-sharefs.md)）。
- **留痕**：成功后 `logPublish` 向 SQLite `publish_log` 尽力写一行（桶名、json/srs 字节数、
  sha256、时间；库坏只打日志，不影响发布，见 [Persistence: SQLite](persistence-sqlite.md)）。
- **CLI 通道**：`VAULT_KEY=xxx scripts/publish.sh <桶名> <json路径>` —— 本地先验 JSON 语法，
  content 以字符串形态 POST 给 `/publish`，走完全相同的服务端校验与编译。

错误语义一览（`fail()` 统一回 `{"error": "..."}`）：

| 状态 | 含义 |
|---|---|
| 401 | 密钥错：既非页面同源，`X-Vault-Key` 也不匹配 `VAULT_KEY` |
| 400 | body 解析失败 / 桶名不合法 / 规则结构不合法（带 `rules[i]` 定位文案） |
| 503 | 存储通道不可用（SMB 连不上或 local 目录读不到） |
| 500 | 编译失败或写回失败 |

## 4. 桶生命周期：index / create / rename / delete

| 端点 | 实现 | 行为 | 鉴权 |
|---|---|---|---|
| `GET /rule-set/index` | `buckets.go` `handleRuleSetIndex` | 实时列目录：每桶的名字与 `.json`/`.srs` 各自的大小与修改时间，不读内容，只读 | 无需写权限 |
| `POST /rule-set/create` | `handleRuleSetCreate` | 新建空桶，**只写 `<桶>.json`**；重名 409 | `bucketWriteAuth` |
| `POST /rule-set/rename` | `handleRuleSetRename` | `.json` 与 `.srs` 一起搬；源缺失 404、目标已存在 409、新旧同名 400 | `bucketWriteAuth` |
| `DELETE /rule-set/<桶>.json` | `files.go` `handleRuleSetDelete` | 只收 `.json` 名；两个文件各自尝试删除，错误收进 `errors` 数组；HTTP 恒 200，结果看 `ok/errors` | `bucketWriteAuth` |

新桶的初始内容（`emptyBucketDoc`）—— `rules` 为空，所以**没有 `.srs`**（空规则无法编译），
要等第一次成功发布才成对：

```json
{
  "version": 1,
  "rules": []
}
```

- **改名是逐文件的三步**：读旧 `.json` → 写新 `.json` → 删旧 `.json`；`.srs` 存在就同样三步，
  不存在不影响结果。每一步失败都回带阶段前缀的明确错误（"新 json 已写入，但删旧 json 失败"等）。
- **删除的安全前提**：若路由 `config.json` 仍引用该桶 tag，删除后路由会拉取失败并在日志报错 ——
  应先用配置通道移除引用，再删桶。删除接口不回 4xx/5xx，而是恒 200 + `errors` 数组，脚本要检查
  响应体而不是状态码。

**写操作的统一鉴权口径**：create / rename / delete 共用 `bucketWriteAuth` —— 页面同源
（`publishAllowedOrigin`，与 `/publish` 同白名单）或 `routerAuth`（`VAULT_KEY`，或任一台已配置
路由 clash_api 认可的 secret）。全站登录门 `loginGate` 本就放行带正确 `X-Vault-Key` 的请求，
所以发布脚本与 `check.sh` 不受单口令登录影响（凭据分层见
[Auth, Secrets & CORS Model](auth-and-cors.md)）。

### 4.1 管理台文件树：生命周期的唯一入口

「🧩 规则编辑」主 tab（[Angular Console](../architecture/console-frontend.md)）把这套端点包成了
文件树交互：

- **树的唯一来源是 `/rule-set/index` 实时列目录** —— 新建/删除/改名后页面自动跟上，没有硬编码
  清单；只列**有 `.json` 源的桶**（`hasJsonSource`），只有 `.srs` 的编译产物不上树（没有可编辑
  的源文件）。清单取不到时树为空并在模板里提示接口未响应。
- 交互：空白/根节点右键 → 新建；文件行右键 → 重命名 / 删除；均经页内确认框（`ConfirmService`）。
  新建与重命名先过前端 `BUCKET_RE` 与重名检查，再调服务端（服务端还会再验一遍）。
- 删除确认文案点明后果："会同时删除 .json 与 .srs，不可恢复；若还有路由 config 引用它，
  路由会拉取失败并在日志报错"。重命名确认同样提示"路由 config 里仍引用旧 tag 需同步改"。
- 状态维护：当前桶被删 → 自动落到第一个剩余桶或清空编辑器；当前桶被改名 → 切到新名并重拉；
  `dirty` 基线（`baseline` signal）在拉取/发布成功时刷新，带着未发布改动切换文件会先弹确认。

```mermaid
stateDiagram-v2
    [*] --> JsonOnly: create（只写 .json，rules 为空）
    JsonOnly --> Paired: publish（编译 .srs，成对写回）
    Paired --> Paired: publish（两文件原子替换，路由 60s 内拉新）
    Paired --> Paired: rename（.json 与 .srs 一起搬）
    JsonOnly --> JsonOnly: rename（只有 .json，单独搬）
    Paired --> [*]: delete（.json 与 .srs 一起删）
    JsonOnly --> [*]: delete（.json 与 .srs 一起删）
```

*桶生命周期：create 造出"只有源"的桶，第一次 publish 升级为"源 + 产物"成对状态；
rename 与 delete 始终把两个文件当作一个整体处理。*

## 5. 生效模型：60 秒远程拉取，发布即生效、无需重启

- 路由每约 60s 拉一次远程桶（`update_interval: 1m`）；sing-box 按**内容 hash** 判定是否更新 ——
  **只 touch 不换内容，路由不重拉**（runbook 坑 2）；重编译必然换内容。这就是"发布免重启"
  的机制基础：改桶内容不触碰任何 config 结构。
- 标准流程（runbook §3）：管理台选桶 → 改 JSON → 「保存并发布」（或 CLI `publish.sh`）→
  等 ≤60s（各路由日志出现 `updated rule-set <桶>`）→ 验证：编辑台「重新拉取」/ zashboard
  连接表看目标域名 `rule=rule_set=<桶>` / `scripts/check.sh`。
- 两个时间窗要注意：
  - NAS nginx 约 1 分钟**文件句柄缓存** —— 发布后 0–60s 内公网 URL 可能返回旧文件（坑 3），
    不是发布失败；
  - 路由的 `cache_file` 提供本地兜底，不改变 60s 收敛节奏。
- **两通道划分**（改什么走哪条，管理台各处都有徽章提示）：

| 改动 | 通道 | 生效 |
|---|---|---|
| 桶内容（remote 桶的 `rules`） | `POST /publish` | ≤60s 自拉，**免重启**（`contentRestartFree=true`） |
| rule_set 定义 / route.rules 引用、顺序、启停 / 节点等 config 结构 | `POST /router/apply` | 重启生效（约 1–2s 断流；`structural=true`） |

`/router/rules` 摘要（`rules_summary.go`）把这条边界显式化：remote 桶标
`contentRestartFree=true`；local/inline 桶的内容与**一切** `route.rules` 条目标
`structural=true` —— 改它们 = 改 config = 必须走重启通道。

## 6. 顺序语义与影子桶（改桶结构前必读）

- `route.rules` **按序求值、第一条命中即停**；桶内条目是「或」关系；域名靠 SNI 嗅探、IP 靠
  解析后地址，整桶任一维度命中即命中。桶的"位置" = 它被 `route.rules` 引用的位置；
  runbook §2 桶表里 005…175 的编号就是现网两台路由的求值顺序（35/37 条规则）。
- **影子桶（shadow bucket）**：`rs-custom-2`（011）、`rs-openai-2`（026）、`rs-custom-3`（033）
  这类只有一两条与主桶重复条目的桶，是把历史重复条目**在原位保序合并**的安全产物。作用是让
  按关键字命中的域名在**特定顺序点位**被截住 —— 例如 googleapis 必须先落到
  `bard`（桶 `bard-domains`，014 位，Bard 出站），`rs-openai-2` 的 googleapis keyword 必须留在
  bard 之后；youtube 上传必须走 `rs-iplc`（030）。管理台规则编辑页的提示条也印着同一句话：
  "同名序号桶（-2/-3）是在原位保序的影子桶"。
- **历史教训（runbook §5 坑 1、坑 20）**：把影子桶的条目并回主桶、或把任何桶挪到别的位置，
  都会改变按序求值语义；且**纯 `ip_cidr` 规则的顺序敏感** —— 曾把 telegram IP 段前移抢了
  `rs-tg` 的活，只测域名根本发现不了。**改桶结构必须重跑「域名 + IP」双维等价验证。**
- 前端把这条顺序纪律做成了工具：`config-ops.ts` 的 `ruleInsertPoint` / `previewRuleSetRef` /
  `addRuleSetRefs` 按「域名桶排到第一条 IP 桶规则之前 / IP 规则排到最后一条 IP 桶之后」落位
  （`isIpRuleSetTag` 只按桶名判 IP 类：`cn_ip`、`hk_ip`、`rs-ip-*`、`geoip-*`）；弹窗实时显示
  落点（"插到 #24（cn_ip 之前）"）。`rule-selector` 的 ↑↓ 调序改的是 config 结构（需「应用并
  重启」），且钉住头部纯动作规则（sniff / hijack-dns / resolve）不许被挪动或跨过。

## 7. 本地专属规则集：不在 NAS 的"桶"

- `cn_ip` / `hk_ip`（规则位 064/065）是各路由**本地**的 `.srs` 文件（`type: local` + `path`），
  **不作为 NAS 桶托管**；同样本地保留的还有 sniff / hijack-dns / clash_mode / port /
  ip_is_private、各家自有 IP 段 / 自签域名 / dns-in 等本地特有项。
- 后果：它们的内容改动不在 `/publish` 管辖内（管理机上没有对应桶文件），必须走
  `/router/apply` 重启通道；管理台「规则」摘要也因此把它们标为"改内容要重启"。
  待办方向里还有把 `cn.srs` / `geoip-hk.srs` 转 remote + 定期更新（runbook §7）。
- 与影子桶同理：`cn_ip` 排在首批域名桶（005–036）之后、后置域名桶（073+）之前是故意的 ——
  让 CN IP 优先于后置域名桶命中直连；动它的位置同样要双维等价验证。

## 8. 留痕、体检与相关测试

- **发布留痕**：每次成功发布写一行 `publish_log`（桶名、json/srs 字节数、sha256、时间），
  尽力而为；`GET /db/info` 回显最近 5 次发布（`recentPublishes`）。
- **链路体检**：`scripts/check.sh` 断言桶链路 —— `/rule-set/rs-tg.json` 200、无 key
  `/publish` 401、公网 `rs-tg` / `rs-media` / `bard-domains` 的 `.srs` 200、`/share/health`
  文件通道与公网 URL 双绿。
- **纯函数单测**（`go test ./...`）：`TestParseRules` 九个用例（正常对象、JSON 字符串形态、
  缺 rules、空 rules、空对象、未知键、值非数组、数组含空串、坏 JSON）钉住四键约束；
  `TestBucketWhitelist` 钉住桶名/文件名白名单。

## Related pages

- [System Overview and Topology](../architecture/overview.md)
- [Go Service Module Map](../architecture/service-modules.md)
- [Angular Console Architecture](../architecture/console-frontend.md)
- [Storage: ShareFS](storage-sharefs.md)
- [Auth, Secrets & CORS Model](auth-and-cors.md)
- [Persistence: SQLite](persistence-sqlite.md)
- [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md)
- [Workflow: Router Config Apply](../workflows/router-config-apply.md)
