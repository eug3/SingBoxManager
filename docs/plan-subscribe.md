# 订阅制作（共享节点 → 远程配置）

2026-12-01 上线。入口：控制台「共享编辑」第三个子页签 **③ 订阅制作**。

## 它做什么

用**共享节点池**里选中的节点，生成一份完整的 sing-box **客户端**配置（模板可由用户提供），
按其自定义的文件名（可随机）存进 NAS 规则桶共享目录，并给出一个公网只读 URL，供手机/电脑作为远程订阅拉取。

## 编辑已有订阅

「已有订阅」每行有「编辑」：把该订阅的配置读回来（`GET /subscribe/<名字>.json`）反推成画布草稿
（`draftFromConfig`：selector/urltest → 分组，其 outbounds → 成员，route 里的 rule_set → 分组 in），
模板直接复用这份配置（route/dns/inbounds/非 rule_set 规则原样保留）。之后正常拖拽修改，
主按钮变成「保存修改（覆盖）」，保存即覆盖同名；点「改为新建」退出编辑态。

## 生成结果自检

`validateSubscribeConfig(config)` 把「能生成」和「能启动」分开：生成后立刻检查
rule_set 被引用但无定义、dns server / final / detour 断链、route 出口与分组成员不存在，
有致命项就在页面预览下方红色列出（保存前应修掉）。

rule_set 定义保留口径：**分组引用的 ∪ dns 等非 route 区域引用的**，其余才剪掉——
以前只按分组剪，模板 `dns.rules` 引用的 `geosite-cn` 会被误剪，
客户端报 `initialize dns router: dns rule[2]: rule-set not found: geosite-cn`。

## 存储与公开 URL

- 落盘位置：**规则桶目录的同级独立目录** `WebEdit/subscribe/`（不与 rule-set 混放），文件名 `<名字>.json`；
  目录由共享配置派生（`sharecfg.go` `subscribeShareConfig`）：SMB `WebEdit/rule-set`→`WebEdit/subscribe`、
  SFTP/local 同理取同级；首次写入自动建目录（`ShareFS.EnsureDir`）。
  可用 `SUBSCRIBE_SUBDIR`（默认 `subscribe`）换名、`SUBSCRIBE_STORE_PATH` 整体指定。
- 旧文件迁移：切到独立目录前保存的订阅还留在 `WebEdit/rule-set/`，后端在列清单前会懒迁移
  （`migrateLegacySubscriptions`）：名字合法、内容含 `outbounds` 的 `.json` 搬到订阅目录后删旧文件；
  规则桶 / `manifest.json` / 非配置 JSON 一律不动；新目录已有同名则以新为准、删旧副本；幂等。
- 名字规则：`^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$`（3–64 位，字母/数字开头）。
  另排除两类：规则桶名（`rs-*` / `bard-domains`）与存储里的系统文件（`manifest`）——既不能列进清单，也不许覆盖。
- 公开 URL：`SUBSCRIBE_BASE`（默认 `https://router.guaishoudejia.com/subscribe/`）+ `<名字>.json`。
  `/subscribe/list` 同时返回 `ruleBase`（规则桶公开前缀）：合成配置里的 `rule_set` 定义 URL 必须拼 `ruleBase`，
  不能用订阅目录前缀（否则客户端拉 .srs 会 404）。
  该目录由 NAS 站点静态直出（实测公网 200、带 ETag/Last-Modified），不需要额外隧道规则。
- 规则编辑页的桶清单按 `^(rs-.*|bard-domains)\.(json|srs)$` 过滤，订阅文件不会混进规则桶列表。

## 接口（99 上 Go 服务）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/subscribe/list` | 同源页面或密钥 | 列出订阅：`{ok, base, items:[{name,size,time,url}]}` |
| POST | `/subscribe/save` | 同上 | `{name, config, overwrite}`；`config` 可为对象或 JSON 字符串；缺 `outbounds` → 400；重名不加 `overwrite` → 409 |
| DELETE | `/subscribe/<name>` | 同上 | 删除订阅 |
| GET/HEAD | `/subscribe/<name>.json` | **公开** | 只读单份配置（登录门仅对这一路径放行） |

文件端口 `:9098` 也挂了同样的 `/subscribe/` 只读路由（与 `/rule-set/` 同款 CORS / no-store / Last-Modified）。

## 生成规则（纯函数，`shared-subscribe-model.ts`）

1. 校验模板是对象且 `outbounds` 非空；**深拷贝**模板，不改原件。
2. 删除模板里所有"真节点"出站（保留 `selector` / `urltest` / `direct` / `block` / `dns`）。
3. 选中的共享节点深拷贝追加进 `outbounds`；tag 冲突自动加 `-2/-3…`，并返回 `nodeTags`。
4. 重写所有 `selector`/`urltest` 的成员：旧 tag → 新 tag 映射 → 去重保序 → 只保留最终存在的 tag；
   组内全失效回退 `['DIRECT']` 并给 warning；`route.rules` 里指向不存在出口的给 warning（最多列 5 个）。
5. 空选择时仍然生成（warning 提示没有可用节点）。

模板来源：默认内置最小配置（`EMPTY_TEMPLATE`：mixed 127.0.0.1:7890 + DIRECT/REJECT + final DIRECT）；
可粘贴/导入一份完整客户端配置（例如本机 `singbox.json`）作为模板，模板文本自动存 localStorage，下次仍在。

## 回归

- `cd service && go build ./... && go test ./...`（新增 `subscribe_test.go`：名字校验/保留名/配置规范化/清单）
- `cd web/console && npm run test:ops`（新增 `test/ops/subscribe.mjs` 21 条；总断言 479）
- `npx tsc --noEmit -p tsconfig.app.json`、`ng build --base-href=/edit/` 均通过。

## 已知边界

- 只处理 `outbounds`；共享池里的 **endpoint**（如 `masque-client`）不能直接变 outbound，页面会提示"不参与订阅生成"。
- 订阅是"静态快照"：改了共享节点/模板要重新生成并覆盖同名保存，客户端按自身周期拉取新内容。
- 公开 URL 由随机名字保护（无鉴权）；名字被猜到即可读配置（配置含节点凭据），建议用 16 位随机名、不要用可猜的短词。