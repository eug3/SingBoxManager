---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction behind vault-edit — a minimal file interface whose WriteFile must be atomic (temp-name+rename) and whose ReadFile returns FileInfo for Last-Modified, three interchangeable backends (pure-Go SMB2 by default, SFTP, local directory), in-process session reuse that self-heals by dropping and retrying once, a runtime-hot storage config persisted in the SQLite kv table (GET/POST /share/config, POST /share/probe, POST /share/import applied live by applyShareConfig), and a separate read-only file port on :9098 so bucket files can be reverse-proxied outward while the console stays internal.
tags: [storage, sharefs, smb2, sftp, nas, rule-set, hot-config, atomic-write, files-port, vault-edit, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# 规则桶存储（ShareFS）

`vault-edit` 对规则桶文件的所有读写都经过一个刻意最小的文件接口 `ShareFS`
（`service/share.go`）：三种可互换后端（纯 Go SMB2 直连 NAS、SFTP、本机目录）实现同一契约，
配置不写死在代码里，而是存进 SQLite 并可在管理台热改（保存即生效，无需重启）。本页讲清楚
四件事：**接口契约**（原子写、Last-Modified）、**三种后端与会话自愈**、**运行时热配置**
（`sharecfg.go` 的四个端点与 `applyShareConfig` 热替换）、以及**端口分离**
（`:9099` 控制台对内、`:9098` 文件对外）。桶本身的领域语义见
[Rule-Set Buckets](rule-set-buckets.md)，系统级拓扑见
[System Overview](../architecture/overview.md)。

## 1. ShareFS 接口契约

```go
type ShareFS interface {
    ReadFile(name string) (data []byte, info os.FileInfo, err error)
    WriteFile(name string, data []byte) error
    Stat(name string) (os.FileInfo, error)
    List() ([]os.FileInfo, error)
    Remove(name string) error
    Describe() string
}
```

两条约定决定了这个接口的形状（`service/share.go:34-45`）：

- **`ReadFile` 同时回内容与 `FileInfo`** —— HTTP 层要用 `ModTime()` 生成 `Last-Modified`
  响应头（`writeRuleSetData`，`service/files.go:19-39`），`GET /share/health` 的公网体检
  也要比对它。路由侧 `sing-box` 的远程 rule-set 按 `update_interval: 1m` 拉取，文件元信息
  是观测"这次发布有没有被拉走"的依据。
- **`WriteFile` 必须原子**：先写临时名再 `rename`。路由器按固定周期拉 `.srs`，如果写入
  中途被拉走，就会拉到半截桶导致路由侧编译失败 —— 这是跨后端的硬性契约。

其余约定：`List` 回共享子目录内的全部条目（发布前可用性探测、桶清单、两个 `/health`、
`/share/import` 枚举都用它）；`Describe` 回人类可读的后端描述（`local:<目录>` /
`smb://addr/share/subdir (user=…)` / `sftp://addr+dir (user=…)`），出现在启动日志、
`GET /health` 的 `share` 字段和体检结果的 `file.mode` 里。所有 `name` 都是**相对共享内
子目录**的桶文件名，且必须命中白名单 `rsFileRe`（`^(rs-[a-z0-9-]+|bard-domains)\.(json|srs)$`），
见 [Rule-Set Buckets](rule-set-buckets.md) 的命名约束一节。

`List()` 还是整个存储通道的**唯一探活原语**：文件端口 `/health` 的 `ok`、主服务 `/health`
的 `shareReady`、`/share/health` 的 file 项、`/rule-set/index` 的 503、`/publish` 的
可用性闸门，全部由它一次调用判定。

## 2. 三种后端

`shareFSFromConfig`（`service/sharecfg.go:140-155`）按 `mode` 字段构造具体实现：

| mode | 实现 | 依赖 | 路径形态 | 凭据 |
|---|---|---|---|---|
| `smb`（默认） | `smbShare` | `github.com/cloudsoda/go-smb2`（纯 Go，无内核 cifs 挂载） | 共享名 + 共享内子目录 | `sec=none` 共享零凭据即可；`SMB_USER/PASS/DOMAIN` 可选 |
| `sftp` | `sftpShare` | `github.com/pkg/sftp` + `golang.org/x/crypto/ssh` | NAS 绝对目录 | `SFTP_KEY` 私钥优先，`SFTP_PASS` 可叠加，两者皆无报错 |
| `local` | `localShare` | 本机 `os.*` | 本机目录 | 无 |

空/未知 mode 一律落到 SMB（`switch` 的 `default` 分支），`normalizeShareConfig`
（`service/sharecfg.go:108-137`）负责把页面漏填的字段补成默认值。

三种实现的取舍在源码头注释里写得很直白：引入 ShareFS 的目的就是**不再依赖管理机上用内核
cifs 把 NAS 挂到 `/mnt/hdd`** —— NAS 侧共享是 `sec=none`/guest，零凭据即可读写；若以后
改成要账号，用环境变量注入（值只来自 env/配置，绝不落源码）。

```mermaid
flowchart TD
    subgraph BIN["同一个 vault-edit 二进制"]
        MAIN[":9099 主服务 LISTEN"]
        FPORT[":9098 只读文件端口 FILES_LISTEN"]
    end
    SHARE["全局单例 ShareFS 由 currentShareFS 读取"]
    MAIN -->|"serveRuleSet 与 publish 等全部桶面"| SHARE
    FPORT -->|"handleFilesRuleSet 只读 GET 与 HEAD"| SHARE
    SHARE --> SMB["smbShare 纯 Go SMB2 默认"]
    SHARE --> SFTP["sftpShare SFTP 备用"]
    SHARE --> LOC["localShare 本机目录"]
    PROXY["对外反向代理 只暴露 9098"] --> FPORT
```

*一个进程、一个全局 ShareFS、两个监听端口：9099 上的所有控制面与 9098 上的只读文件面
走同一个后端实例，外部反代只允许指向 9098。*

### 2.1 `smbShare`：进程内一个 SMB 会话，失败丢弃重建

`service/share.go:94-253`。要点：

- **惰性建链**：进程启动不连 NAS；第一次操作时 `ensure` 拨号（`NTLMInitiator`，guest 时
  留空）+ `Mount` 共享。挂载失败会先把已建立的 session `Logoff`，避免泄漏
  （`service/share.go:129-148`）。
- **全程持锁串行化**：SMB 会话非并发安全，`smbShare.mu` 把所有操作排成串行，"最省心"
  的做法（源码注释原话）。
- **`with` 重试一次**：每次操作最多两次尝试，每次尝试独立 15s 超时；`ensure` 或操作本身
  失败都先 `drop`（`Umount` + `Logoff`）再进入第二次尝试（`service/share.go:160-183`）。
  **NAS 重启、网络抖动、会话超时因此能自愈** —— 下一次调用自动重连，进程不需要重启。
- **路径防穿越**：`rel` 把桶名里的 `\` 归一成 `/`，再以根锚定 `path.Clean`，
  `../` 攻击最多落在子目录根部，写不出共享子目录之外
  （`service/share.go:116-127`）。
- **写原子**：先写 `<目标>.tmp-sbm` 再 `Rename`；rename 失败时删除临时文件
  （`service/share.go:205-221`）。

### 2.2 `sftpShare`：NAS 只开 SSH 时的备用通道

`service/share.go:255-426`。与 SMB 同构的 `ensure/drop/with` 骨架（同样两次尝试、
全程持锁），差异在凭据与写语义：

- **凭据**：`SFTP_KEY` 私钥优先（读文件 + `ParsePrivateKey`），`SFTP_PASS` 口令可叠加；
  两者皆无直接报错。拨号 10s 超时，`HostKeyCallback` 用 `InsecureIgnoreHostKey()`（内网
  NAS 场景的取舍，源码明示）；SFTP 握手失败会关掉已建立的 SSH 连接
  （`service/share.go:274-311`）。
- **写原子但多一步**：SFTP 的 rename **不覆盖**已存在文件，所以先写 `.tmp-sbm`、
  删旧目标、再 `Rename`（`service/share.go:374-395`）。窗口内若 rename 失败，旧文件已被
  删 —— 这是该后端相对 SMB 略弱的点，但半截文件仍不会出现。

### 2.3 `localShare`：等价旧 cifs 挂载用法

`service/share.go:48-93`。直接 `os.ReadFile/WriteFile/Stat/ReadDir/Remove`，无会话概念。
**`WriteFile` 是直接覆盖写，不走临时名+rename** —— 源码注释给出的理由：本机目录场景没有
"并发拉取半截文件"的风险面，保持简单。这是三种实现里唯一不满足原子写契约的，属于刻意
例外而非疏漏。

## 3. 会话生命周期与失败语义

```mermaid
stateDiagram-v2
    [*] --> NoSession : 进程启动 惰性不预连
    NoSession --> Ready : with 首次尝试 ensure 拨号加挂载
    Ready --> Ready : 操作成功 会话进程内复用
    Ready --> Broken : ensure 或操作失败 drop 旧会话
    Broken --> Ready : with 第二次尝试重建
    Broken --> Error : 两次尝试都失败 返回 lastErr
    Error --> Ready : 下一次调用重新走 ensure
```

*SMB 与 SFTP 共用这套"惰性连接、复用、失败丢弃、重试一次"的状态机；local 模式无此生命周期。*

失败语义的下游约定：

- **发布侧 fail-closed**：`POST /publish` 在校验之后、编译写回之前先 `currentShareFS().List()`
  探一次（SMB 会真连一次；local 只查目录），失败直接 `503 "share 不可用"`
  （`service/publish.go:152-157`）—— 存储不可用时绝不产出半截桶或错误桶。
- **启动即探、带病可用**：`main()` 安装配置后立即 `List()` 预探一次（SMB 首连稍慢但不阻塞
  对外），失败只打警告并明确提示"发布接口会返回 503"；`GET /health` 把 `share`、`shareMode`、
  `shareReady`、`shareFiles`、`shareError` 全部暴露给 `scripts/check.sh`
  （`service/main.go:69-95`）。
- **清单侧 503**：`GET /rule-set/index` 在 `List` 失败时回 `503 "存储通道不可用"`
  （`service/buckets.go:26-30`），管理台文件树据此提示而不是渲染空列表。
- **重试预算**：单次操作最坏耗时 ≈ 2 × 15s（SMB）或 2 × 10s 拨号（SFTP），`with` 返回
  最后一次错误；调用方（publish/index/health）各自把它翻译成 502/503。

## 4. 运行时可改配置（sharecfg.go）

存储配置**不是**环境变量的静态快照，而是一份可热改的运行时文档
（`service/sharecfg.go`）：

```go
type ShareConfig struct {
    Mode       string      // smb | sftp | local
    SMB        SMBConfig   // addr(含:445)/share/path/user/pass/domain
    SFTP       SFTPConfig  // addr/user/pass/key/path
    Local      LocalConfig // dir
    PublicBase string      // 公网只读入口，体检与公网规则改写用
    FilesListen string     // 只读文件端口，空=不启用
    Sample     string      // 体检样本文档，默认 rs-tg.srs
}
```

### 4.1 持久化与优先级

- **持久化与优先级**：权威存储是 SQLite `kv` 表的 `shareConfig` 键：`saveShareConfig` 经 `kvSet` upsert，
  `loadShareConfig` 启动时读取（`service/sharecfg.go:155-175`）。SQLite 细节见
  [Persistence: SQLite](persistence-sqlite.md)。
- **env 兜底**：库里没有该键（或 JSON 解析失败）时，用 `defaultShareConfig()` 从环境变量
  构造 —— `SHARE_MODE`（默认 smb）、`SMB_ADDR`（默认 `192.168.31.8:445`）、
  `SMB_SHARE=HddShare`、`SMB_PATH=WebEdit/rule-set`、`SMB_USER/PASS/DOMAIN`、
  `SFTP_ADDR/USER/PASS/KEY/PATH`（默认路径 `/volume1/WebEdit/rule-set`）、
  `SHARE_LOCAL_DIR`、`PUBLIC_BASE`、`FILES_LISTEN`、`HEALTH_SAMPLE`
  （`service/sharecfg.go:77-105`）。**旧部署（只有 env）因此照常工作。**
- **一次性迁移**：旧的 `/etc/vault-edit/share.json`（`SHARE_CONFIG` 可覆盖路径）只在
  首次启动且 `kv` 表无 `shareConfig` 行时导入一次，旧文件保留不删，之后只读写库
  （`service/db.go:310-332`）。

### 4.2 热替换：applyShareConfig

`applyShareConfig`（`service/sharecfg.go:189-203`）是启动与保存共用的安装点：先
`normalizeShareConfig` 并把配置写进全局（`shareCfgMu` 保护），再按配置构造新后端、在
`shareFSMu` 下**原子替换全局 `shareFS` 引用**。因为三种后端都是惰性连接，丢掉旧引用即可，
**无需显式关闭、无需重启进程**；进行中的旧操作持着旧对象跑完自然结束。

### 4.3 四个 HTTP 端点

| 端点 | 鉴权 | 行为 |
|---|---|---|
| `GET /share/config` | 登录门（无 handler 级密钥） | 回 `publicMasked` 后的配置：口令字段只给 `passSet` 布尔，绝不回显。handler 本身不再调 `routerAuth`（只读、无口令，"与 /share/health 同级开放"），但 `:9099` 全站 `loginGate` 仍适用：带会话 Cookie 或正确 `X-Vault-Key` 才能过门（`service/sharecfg.go:239-247`、`service/login.go:190-202`） |
| `POST /share/config` | `routerAuth` | `keepStoredPasswords`（口令留空 = 沿用旧值）→ `saveShareConfig` → `applyShareConfig` 热替换 → `filesSrv.apply(filesListen)` 热重启文件端口 → 立即 `List()` 探测并回 `fileOK/files/fileError`（`service/sharecfg.go:248-287`） |
| `POST /share/probe` | `routerAuth` | 用候选配置 `shareFSFromConfig` 造临时后端跑 `probeShare`，**不落盘**（页面"测试"按钮）；候选里留空口令同样沿用已存值（`service/sharecfg.go:288-313`） |
| `POST /share/import` | `routerAuth` | 把当前共享里命中 `rsFileRe` 的桶文件复制到 `cfg.Local.Dir`（`MkdirAll 0755`）；目录/其他文件计入 `skipped`；读源失败 502、写本机失败 500，**不做半程回滚**，已复制的保留。为"切 local 模式"做准备（`service/sharecfg.go:314-356`） |

口令处理的口径由 `keepStoredPasswords` 统一（保存与试连共用）：页面从不回显口令，所以
表单里空口令字段必须解释成"保持原值"，否则一次普通保存就会把 NAS 凭据抹掉。
`TestKeepStoredPasswords`（`service/equivalence_test.go:128-146`）钉住这两个方向。

```mermaid
sequenceDiagram
    participant UI as 管理台存储弹窗
    participant API as sharecfg.go 端点
    participant DB as SQLite kv 表
    participant FS as 全局 ShareFS
    participant PORT as filesSrv 9098
    UI->>API: GET /share/config
    API-->>UI: publicMasked 配置 口令只有 passSet
    UI->>API: POST /share/probe 候选配置
    API->>FS: shareFSFromConfig 临时后端
    API-->>UI: probeShare 体检结果 不落盘
    UI->>API: POST /share/config 保存
    API->>API: keepStoredPasswords 空口令沿用旧值
    API->>DB: kvSet shareConfig upsert
    API->>FS: applyShareConfig 原子换引用
    API->>PORT: apply filesListen 热重启监听
    API->>FS: List 立即探测新后端
    API-->>UI: fileOK files 或 fileError
```

*存储配置的热改路径：读（掩码）→ 试（不落盘）→ 存（库先行）→ 换（引用原子替换）→
探（结果随响应返回）。全程不需要重启服务。*

管理台侧的对接：`ShareHealthService` 每 30s 轮询 `/share/health` 作为顶栏状态点数据源，
点击状态点立即重测；齿轮打开 `share-config` 弹窗（读掩码配置、probe、import、保存，
全部带 `X-Vault-Key` 头），弹窗以 `changed` 关闭时立即触发一次重测
（`web/console/src/app/share-health.service.ts:79-118`、`web/console/src/app/app.ts:116-135`）。

## 5. 体检：GET /share/health 与 probeShare

`probeShare(fs, publicBase, sample)`（`service/share_health.go:30-106`）是当前配置
（`/share/health`）与候选配置（`/share/probe`）共用的体检函数，返回 `{ok, file, http,
public, page}`：

1. **文件通道**：`fs.Describe()` 作为 `mode`；`List()` 成功给出文件数；`Stat(样本)` 成功给出
   大小与 mtime。样本默认 `rs-tg.srs`（配置 `sample` 可改）。
2. **公网只读链路**：`GET ${PUBLIC_BASE}/rule-set/<样本>?probe=<纳秒时间戳>`（时间戳防缓存），
   专用 8s 超时客户端，响应体最多读 1MB；`ok` = 状态码 200 **且** body 非空，并记录
   `Last-Modified` 响应头。`publicBase` 为空时记"公网地址未配置"。`PublicBase` 经过
   `normalizePublicBase` 规整（裸域名自动补 `/rule-set/` 路径），该函数同时服务于
   [公网规则改写](../workflows/storage-rewire-public-rules.md)。
3. **总判定**：`ok = file.OK && h.OK`——文件通道和公网 URL 必须双绿。这个接口**与路由
   sing-box 配置无关**，是纯粹的"桶能不能读"体检；`scripts/check.sh` 的"规则桶通道"一段
   消费的就是它（见 [Health Checks and Rollback](../operations/health-checks-and-rollback.md)）。

`handleShareHealth` 同样只做只读体检、不含口令，handler 级无鉴权（额外附 `mode`/`localDir`
供顶栏与齿轮展示），但同样在 `:9099` 的 `loginGate` 门后（`service/share_health.go:107-118`）。
`:9098` 文件端口则完全在登录门之外，这是两个端口的另一个关键差别。

## 6. 端口分离：9099 对内、9098 对外

`service/files_server.go` 跑着第二个**刻意极简**的 HTTP 监听（默认 `:9098`，来自
`FILES_LISTEN` 或配置里的 `filesListen`）。它只挂三样东西：

- `GET/HEAD /rule-set/<桶>.{json,srs}` —— 只读桶文件，`rsFileRe` 白名单校验，CORS 放开
  任意来源（`Access-Control-Allow-Origin: *`，只读规则），错误用纯文本 `http.Error`；
- `GET /health` —— 极简健康：`ok`（= `List` 是否成功）+ `role: "files"` + 文件数；
- **其余一律 404** —— `/edit`、`/router/*`、`/publish` 在这个端口上不可能泄漏
  （`service/files_server.go:1-16, 41-83`）。

这就是"**files 对外、控制台对内**"的实现基础：对外只反代 9098，9099 继续只绑内网
（compose/Dockerfile 的 `LISTEN=:9099` + `FILES_LISTEN=:9098`），两个面可以独立地做
反向代理与暴露策略。9098 无写接口、无目录浏览（桶名走正则白名单）、无鉴权面。

两个端口共用 `writeRuleSetData`（`service/files.go:16-39`）：同样的字节、同样的
`Content-Type`（`.json` → JSON，其余 → `application/octet-stream`）、`Cache-Control:
no-store`、`Last-Modified`（来自 `ReadFile` 返回的 `FileInfo`，这就是接口要回 FileInfo
的原因）、显式 `Content-Length`、HEAD 支持 —— **两边字节级一致**，无论路由从公网入口拉
还是从 9098 拉，拿到的都是同一份桶。

### 6.1 文件端口的热重启

`filesSrv.apply(addr)`（`service/files_server.go:84-126`）在启动与每次保存存储配置时调用：

- 地址未变且已在跑 → 直接返回（no-op）；
- 否则先 3s 优雅关停旧监听再绑新地址；
- `addr` 为空 → 停用该端口（日志"文件服务未启用"）；
- 绑定失败 → 返回 error，**调用方只记日志**，主服务不受影响（启动时对应 `/health` 里的
  `files` 字段为空）。

## 7. 配置与运维

环境变量（完整口径见 `docs/deploy.md` §2/§6.6，读取点见各文件）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `SHARE_MODE` | `smb`（裸机）/ `local`（容器） | 后端三选一；启动后可在管理台热改 |
| `SMB_ADDR` / `SMB_SHARE` / `SMB_PATH` | `192.168.31.8:445` / `HddShare` / `WebEdit/rule-set` | SMB2 直连参数 |
| `SMB_USER` / `SMB_PASS` / `SMB_DOMAIN` | 空（guest） | 共享改要求账号时注入 |
| `SFTP_ADDR` / `SFTP_USER` / `SFTP_PASS` / `SFTP_KEY` / `SFTP_PATH` | 空 / `/volume1/WebEdit/rule-set` | SFTP 备用通道 |
| `SHARE_LOCAL_DIR` | `/usr/local/share/vault-edit/rule-set` | local 模式目录 |
| `PUBLIC_BASE` | 编译期默认指向现网公网入口（`normalizePublicBase` 规整为尾斜杠 `/rule-set/` 路径） | 体检与公网规则改写的入口；用 `PUBLIC_BASE` env 覆盖 |
| `FILES_LISTEN` | `:9098` | 只读文件端口；空 = 不启用 |
| `HEALTH_SAMPLE` | `rs-tg.srs` | 体检样本桶 |
| `SHARE_CONFIG` | `/etc/vault-edit/share.json` | 旧配置文件路径（仅一次性迁移源） |

容器镜像的出厂口径（`Dockerfile:70-86`、`docker-compose.yml:22-31`）：`SHARE_MODE=local` +
`SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set`（挂 `./data/rule-set` 卷），数据库在
`/var/lib/vault-edit` 卷；`extra_hosts: nas.lan:192.168.31.8` 是切 SMB/SFTP 时的示例占位。
`.env.example` 给出同样的切换说明：注释掉 local 两行、填 `SMB_*`（或 `SFTP_*`）即可。
**local 模式的公网口径**：文件在本机时公网访问要靠反代/内网路径把 `/rule-set` 指到本服务
（通常就是反代 9098），`PUBLIC_BASE` 相应改成对外地址 —— `POST /share/import` 的返回 hint
"复制完成；把存储模式切到 local 即可只依赖 99 本机文件"描述的就是这条迁移路线。

日常运维口径：

- **换存储后端不停机**：齿轮弹窗里 probe 通过 → 保存；服务端存库、换 ShareFS、热重启
  9098。路由只在下一个 60s 拉取周期感知到文件内容变化（或根本无变化）。
- **换公网入口**：配置里改 `publicBase` 只是体检口径；要让路由真的跟着改，走
  `POST /public/rules/apply`（复用备份→check→替换→重启→回滚通道），见
  [Storage Rewire & Public Rules](../workflows/storage-rewire-public-rules.md)。
- **NAS 重启/网络抖动**：无需任何操作，下一次桶操作自动重连；期间的发布得 503，重试即可。

## 8. 测试

`go test ./...` 不碰网络，覆盖的是配置与校验语义（三种网络后端本身没有单测，靠
`/share/health` 体检与 `scripts/check.sh` 验证）：

- `TestKeepStoredPasswords`（`service/equivalence_test.go:128-146`）—— 空口令沿用旧值、
  非空保留新值，两个方向都钉死；
- `TestNormalizePublicBase` / `TestRuleSetFilename`（`service/equivalence_test.go:52-90`）——
  公网路径规整（裸域名补 `/rule-set/`、尾斜杠归一），`/share/health` 的 URL 与公网规则
  改写共用这套口径；
- `TestBucketWhitelist`（`service/service_test.go`）—— `bucketRe`/`rsFileRe` 白名单，
  是 ShareFS 所有文件名入参的第一道防线。

## Related pages

- [System Overview](../architecture/overview.md) — 读写通道与暴露矩阵
- [Go Service Module Map](../architecture/service-modules.md) — `share.go`/`sharecfg.go`/`files_server.go` 在模块图中的位置
- [Rule-Set Buckets](rule-set-buckets.md) — 桶的领域语义与命名白名单
- [Persistence: SQLite](persistence-sqlite.md) — `shareConfig` 所在的 `kv` 表
- [Auth, Secrets & CORS Model](auth-and-cors.md) — `/share/*` 各端点的鉴权层级
- [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md) — 消费 ShareFS 原子写的发布管线
- [Storage Rewire & Public Rules](../workflows/storage-rewire-public-rules.md) — 换后端/换公网入口的操作路径
- [Health Checks and Rollback](../operations/health-checks-and-rollback.md) — `/share/health` 在体检矩阵中的位置
