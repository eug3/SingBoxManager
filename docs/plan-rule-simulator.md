# 规则命中模拟（2026-12-15）

管理台后端 tab →「规则」子页顶部的「规则命中模拟」用于验证某个域名或 IP 会命中哪一条分流规则。
当前口径已经包含 **真实 DNS 解析**、**TUN 排除**，以及域名和解析 IP 的 **联合匹配**。

## 用法

1. 选择一台后端的「规则」子页；配置已由页面缓存读取（`ConfigDraftService`，有草稿时草稿优先）。
2. 输入域名或 IP（例如 `chatgpt.com`、`203.0.113.5`，也可粘贴 URL，后端只取 hostname）。
3. 点「模拟命中」或回车。域名会先用路由当前 DNS（dnsmasq `127.0.0.1` → sing-box）实际解析。
4. 结果先列 DNS / TUN 摘要，再给统一结论或逐 IP 结果：
   - 绿色高亮：确定命中，规则表对应行变绿；
   - 琥珀色高亮：前置规则仍无法仅凭目标地址判定时的候选命中；
   - `被 TUN 排除，未进入 sing-box`：所有解析 IP 都被 TUN 排除，不存在规则命中，也不走 `final`；
   - `不同解析 IP 的结果不同`：逐 IP 列出进入 TUN / 被排除 / 命中 / `final` / 不确定；
   - `域名解析失败`：NXDOMAIN 等情况下不退回仅按域名猜测。

## 判定口径

1. **DNS 解析（仅域名）**：通过 SSH 在目标路由上执行 `nslookup <domain> 127.0.0.1`，
   即路由当前实际使用的 dnsmasq → sing-box DNS 链路；解析 A/AAAA 地址并去重（最多 64 个）。
   没有解析出地址时返回 `status=unresolved` 和 `dns.error`。
2. **TUN 排除（逐解析 IP）**：读取当前 config 的 `inbounds[type=tun]`（优先取 `auto_route` 的入站）：
   - `route_exclude_address`（含旧字段 `inet4/inet6_route_exclude_address`）命中 → 不进 TUN；
   - `route_exclude_address_set` 里的规则集用纯 IP 维度求值，命中 → 不进 TUN；
   - 若配置了 `route_address` / `route_address_set` 白名单，不在其中同样不进 TUN。
   - 被排除、状态未知、进入 TUN 分别返回 `tun=excluded|unknown|included`，以及命中依据 `tunReason`。
3. **route.rules 求值（进入 TUN 的 IP）**：每个 IP 独立按 `route.rules` 自上而下找第一条终态规则。
   传入匹配器的 metadata 同时包含域名和该目的 IP；因此同一默认规则中的 `domain*` 和
   `ip_cidr` / `ip_is_private` 进入同一 destination-address 组（OR），与 sniff 后的 sing-box 一致。
   `rule_set` 内也同样同时按域名字段和 IP 字段求值（例如域名解析到 Cloudflare IP 会命中 `rs-cf-ip`）。
4. **多 IP 聚合**：全部 IP 的 TUN/命中结果一致 → 顶层是 `hit` / `final` / `uncertain` /
   `tun-excluded`；不一致 → `status=split`，顶层不标统一命中，`addresses[]` 给逐 IP 结果。
5. `sniff` / `resolve` / `route-options` / 无 outbound 的 `bypass` 是非终态动作，继续向下匹配。
   支持 `domain`、`domain_suffix`（`.example.com` 只匹配严格子域的 sing-box 语义）、
   `domain_keyword`、`domain_regex`、`ip_cidr`（含单个 IP）、`ip_is_private`、`rule_set`、
   `logical`（and / or）、`invert`。
6. **仍未建模的连接条件**：端口、协议、来源 IP/端口、入站标签、进程、Clash 模式等未代入。
   - 完全没有目标条件、只依赖这些连接信息的规则计入 `ignored`，不阻断结果；
   - 目标条件已满足、但仍要求这些连接信息的规则记为 `blockers`，并让 status 变成 `uncertain`；
   - 规则桶读取失败同样作为 `unknown` 并返回 `ruleSetErrors` / blocker 原因。
   - 输入是纯 IP 时不猜测 SNI 域名；输入是域名时认为该连接可按域名目标模拟。

## 实现位置

- 后端：`service/rules_sim_match.go`（目标联合求值 + TUN 三态 + 聚合 + 三值逻辑）、
  `service/rules_simulate.go`（HTTP、DNS nslookup 解析、规则集读取/`.srs` 解码）、
  路由 `POST /router/rules/simulate`。
- 前端：`web/console/src/app/rule-simulator.ts/.html` 展示 DNS/TUN 摘要和逐 IP 结果；
  `router.service.ts` 的 `simulateRules()`；`backend-pane` 把模拟结果标记传给 `rule-order` 做行高亮。

## 验证

- `service/rules_sim_match_test.go`：DNS 解析后的 IP 命中、域名与 IP 同组 OR、TUN 地址排除、
  TUN `route_exclude_address_set` 排除、`route_address` 白名单、多 IP split、DNS 失败 unresolved、
  nslookup 输出解析，以及原有顺序/final/逻辑/invert/规则集/blockers 用例。
- 2026-12-15 线上实测（甲 192.168.31.32）：
  - `chatgpt.com`：DNS 4 个 IP 全进 TUN，统一命中 **#15 → OPENAI**（`rs-openai`）；
  - `example.com`：DNS 解析到 Cloudflare IP，命中 **#24 → IP_DIRECT**（`rs-cf-ip`）——说明必须解析出 IP 才能真的模拟；
  - `www.aliyun.com`：4 个 IP 全被 `route_exclude_address 221.224.0.0/12` 排除 → `tun-excluded`；
  - `www.bilibili.com`：28 个 IP 中 IPv4 进 TUN 命中 **#16 → 🎯 全球直连**，IPv6 多被 `240e::/18` 排除 → `split`；
  - `223.5.5.5`：IP 直接进入 TUN，命中本地规则集 `cn_ip` → **#25 → DIRECT**；
  - NXDOMAIN → `unresolved`（`域名不存在（NXDOMAIN）`）。
- Angular 生产构建通过（只看原有 initial bundle 预算警告）；无头 Chrome 用真实登录门验证了
  DNS/TUN 查询摘要、逐 IP 结果、命中行高亮、split、unresolved 和非法输入，浏览器控制台无异常。
