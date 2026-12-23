package main

// vault-edit — 规则桶发布 + 内网管理台 + 路由配置通道（SingBoxManager 的 99 号机服务）
//
// 只监听内网（192.168.31.99:9099 / 10.1.1.99:9099），公网入口看不到本服务。
//
// 路由表（实现分散在同包各文件）：
//   GET  /health                     健康与配置自检            main.go
//   GET  /login                      单口令登录页（一周免登录）  login.go
//   POST /login                      校验口令 → 下发会话 Cookie login.go
//   GET|POST /logout                 退出登录（清 Cookie）      login.go
//   GET  /                           302 → /edit/              main.go
//   GET  /edit/                      Angular 管理台（SPA）     files.go
//   GET  /static/                    Monaco 等本地静态资源     files.go
//   GET  /rule-set/index             规则桶清单（名字+大小/时间）  buckets.go
//   GET  /rule-set/search            规则桶多文件关键字检索      buckets.go
//   GET/POST /rule-set/duplicates    规则桶查重与覆盖包含检测      buckets_dedup.go
//   POST /rule-set/create            新建空桶（只写 .json，需密钥） buckets.go
//   POST /rule-set/rename            重命名桶（.json+.srs 一起搬） buckets.go
//   GET  /rule-set/<桶>.{json,srs}   NAS 规则桶只读源（SMB/SFTP）files.go
//   DELETE /rule-set/<桶>.json       删桶（.json+.srs，需密钥）files.go
//   GET  /subscribe/list             订阅清单（名字/大小/时间/公开 URL）subscribe.go
//   POST /subscribe/save             写订阅 <名字>.json（需密钥）  subscribe.go
//   DELETE /subscribe/<名字>         删订阅 <名字>.json（需密钥）  subscribe.go
//   GET  /subscribe/<名字>.json      公开只读订阅（免登录，CORS *）subscribe.go
//   GET  /share/health               文件通道+公网 URL 体检     share_health.go
//   GET|POST /share/config           存储配置读/写（热生效）    sharecfg.go
//   POST /share/probe                候选配置试连（不落盘）     sharecfg.go
//   POST /share/import               桶文件复制到本机 local     sharecfg.go
//   GET  /public/rules/preview       公网入口改写预览           public_rules.go
//   POST /public/rules/apply         公网入口改写写入路由       public_rules.go
//   GET  /db/info                    SQLite 表行数与最近动作    main.go
//   POST /publish                    规则桶校验+编译+写回 NAS  publish.go
//   POST /rule-set/geoip-refresh     GeoIP .db→规则桶一键刷新（CN/HK）  geoip.go
//   GET  /router/config              读路由 config.json        router_http.go
//   GET  /router/rules               路由规则结构摘要          rules_summary.go
//   POST /router/rules/simulate      域名/IP 规则命中模拟       rules_simulate.go
//   GET  /router/clients             LAN 客户端名册(IP→MAC)    router_clients.go
//   GET  /router/apistatus           gRPC API 服务运行状态     router_apistatus.go
//   GET  /router/versions            缓存与路由版本探测        version.go
//   GET  /router/versions/available  上游 release tag 清单     version.go
//   POST /router/versions/download   下载包到 99 缓存          version.go
//   POST /router/versions/deploy     推送部署到路由            version.go
//   POST /router/versions/remove     删除 99 缓存包            version.go
//   POST /router/check               路由上跑 sing-box check   router_http.go
//   POST /router/apply               备份→替换→重启→健康→回滚  router_http.go
//   POST /router/config/write        校验+备份+写盘，不重启       router_config_write.go
//   POST /router/restart             仅重启 sing-box           router_http.go
//   POST /router/dns/status|takeover|release  DNS 接管（dnsmasq→sing-box）  router_dns.go
//   GET|POST|DELETE /router/credentials  路由 SSH 凭据管理     router_store.go
//   GET  /vps/list                   远程 VPS 台账 + 99 可用包   vps_http.go
//   POST /vps/save|preview|probe|deploy  VPS 台账 / dry-run / 探测 / 部署 masque  vps_http.go
//   DELETE /vps?host=                删台账（不卸载远端）        vps_http.go
//   GET  /vps/versions/available     上游版本清单与通道最新版本  vps_version.go
//   POST /vps/version/probe|upgrade|rollback  VPS sing-box 探测/升级/回滚 vps_version.go
//   GET  /vps/version/logs           VPS 升级与回滚历史          vps_version.go
//   GET|POST /vps/autoupdate/config  全局自动更新开关与检查周期  vps_version.go
//   POST /vps/autoupdate/policy|run  单台更新策略 / 立即巡检更新 vps_version.go
//   GET  /ssh/targets                可连的终端目标（路由+VPS）    ssh_console.go
//   POST /ssh/open|input|resize|close  SSH 会话开/写/调窗口/关    ssh_console.go
//   GET  /ssh/stream                 SSE 输出流（base64 分块）    ssh_console.go
//   GET|POST /backends               后端列表与显示名持久化      backends.go
//   GET|POST /pool                   共享节点与共享规则池持久化  pool.go
//
// 另有独立只读文件端口（默认 :9098，见 files_server.go）：只挂 /rule-set/、/subscribe/ 与 /health。
//
// 鉴权：
//   /publish   认 VAULT_KEY 或管理台白名单同源 Origin/Referer；
//   /router/*  认 VAULT_KEY 或目标路由 clash_api 认可的 secret（见 router_http.go）；
//   /vps/* /ssh/*  认登录会话 Cookie 或 VAULT_KEY。
//
// 部署：99 号机 /usr/local/bin/vault-edit（systemd: vault-edit.service，
//       EnvironmentFile=/etc/vault-edit.env），见 scripts/deploy_service.sh。

import (
	"log"
	"net/http"
	"time"
)

// main 启动顺序：校验 VAULT_KEY → 打开 SQLite（含旧文件迁移）→ 热装存储配置
// → 启动独立文件端口 → 预探一次共享 → 挂路由并监听主端口。
// 除 VAULT_KEY 缺失外，其余初始化失败都只告警不退出（服务带病可用，体检接口暴露问题）。
func main() {
	if vaultKey == "" {
		log.Fatal("VAULT_KEY 未设置（应为两台路由 clash_api secret；systemd 从 /etc/vault-edit.env 注入）")
	}
	// 数据库：打开 + 建表 + 一次性迁移旧 JSON
	if ok, derr := dbHealthy(); !ok {
		log.Printf("警告：SQLite 不可用（%s）：%v", dbFile(), derr)
	} else {
		log.Printf("SQLite 就绪：%s", dbFile())
	}

	// 登录门：读 /etc/vault-edit/login.json（不存在则按默认口令 rvnc1984 创建）
	loadLogin()

	// SSH 控制台会话回收（空闲/超时）
	go sshJanitor()
	// 远程 VPS sing-box 后台自动更新调度器
	go vpsAutoUpdateLoop()

	// 存储配置：读库（无记录则用 env 默认值），并热装到全局
	applyShareConfig(loadShareConfig())

	// 只读文件服务跑在独立端口（默认 :9098）：文件可对外，管理台不外露
	if err := filesSrv.apply(currentShareCfg().FilesListen); err != nil {
		log.Printf("警告：文件服务未启动：%v", err)
	}

	// 启动即探一次共享（SMB 首次连接稍慢，但不阻塞服务对外）
	if files, err := currentShareFS().List(); err != nil {
		log.Printf("警告：规则桶共享当前不可用（%s）：发布接口会返回 503；错误：%v", currentShareFS().Describe(), err)
	} else {
		log.Printf("规则桶存储就绪：%s（%d 个文件）", currentShareFS().Describe(), len(files))
	}

	mux := http.NewServeMux()

	// 健康自检：目录与凭据库是否就绪（check.sh / 部署脚本断言用）
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		routers, rerr := routersFromDB()
		shareInfo, shareErr := currentShareFS().List()
		dbOK, dbMsg := dbHealthy()
		writeJSON(w, 200, map[string]any{
			"ok": true, "lang": "go", "share": currentShareFS().Describe(), "shareMode": currentShareCfg().Mode, "page": pageDir, "static": staticDir,
			"files": filesSrv.current(), "db": dbFile(), "dbOK": dbOK, "dbError": dbMsg,
			"routers": routersFile(), "routersReady": rerr == nil && len(routers) > 0,
			"shareReady": shareErr == nil, "shareFiles": len(shareInfo), "shareError": errText(shareErr),
		})
	})

	// 登录（单口令；登录后一周免登录）
	mux.HandleFunc("GET /login", handleLoginPage)
	mux.HandleFunc("POST /login", handleLoginSubmit)
	mux.HandleFunc("GET /logout", handleLogout)
	mux.HandleFunc("POST /logout", handleLogout)

	// 根路径 → 管理台
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/edit/", http.StatusFound)
	})

	// 静态三类
	mux.HandleFunc("GET /edit/", servePage)
	mux.HandleFunc("GET /static/", serveStatic)
	mux.HandleFunc("GET /rule-set/index", handleRuleSetIndex)
	mux.HandleFunc("GET /rule-set/search", handleRuleSetSearch)
	mux.HandleFunc("GET /rule-set/duplicates", handleRuleSetDuplicates)
	mux.HandleFunc("POST /rule-set/duplicates", handleRuleSetDuplicates)
	mux.HandleFunc("POST /rule-set/create", handleRuleSetCreate)
	mux.HandleFunc("POST /rule-set/rename", handleRuleSetRename)
	mux.HandleFunc("GET /rule-set/", serveRuleSet)
	mux.HandleFunc("DELETE /rule-set/", handleRuleSetDelete)

	// 订阅：客户端 sing-box 配置寄存在同一目录，<名字>.json 由 NAS 静态站点公开（见 subscribe.go）
	mux.HandleFunc("GET /subscribe/list", handleSubscribeList)
	mux.HandleFunc("POST /subscribe/save", handleSubscribeSave)
	mux.HandleFunc("DELETE /subscribe/", handleSubscribeDelete)
	mux.HandleFunc("GET /subscribe/", serveSubscribe) // 公开只读；登录门例外见 subscribePublicGate

	// 存储（SMB/SFTP/本机目录）与公网读取通道体检：顶栏状态点用
	mux.HandleFunc("GET /share/health", handleShareHealth)
	mux.HandleFunc("GET /share/config", handleShareConfigGet)
	mux.HandleFunc("POST /share/config", handleShareConfigSet)
	mux.HandleFunc("POST /share/probe", handleShareProbe)
	mux.HandleFunc("POST /share/import", handleShareImport)

	// 公网只读入口 → 写进路由器规则（route.rule_set[].url）
	mux.HandleFunc("GET /public/rules/preview", handlePublicRulesPreview)
	mux.HandleFunc("POST /public/rules/apply", handlePublicRulesApply)

	// 数据库信息（表与行数，页面/体检用）
	mux.HandleFunc("GET /db/info", func(w http.ResponseWriter, r *http.Request) {
		if preflight(w, r) {
			return
		}
		// 只读统计，不含口令，开放
		st, err := dbStats()
		if err != nil {
			fail(w, 500, err.Error())
			return
		}
		st["publishes"] = recentPublishes(5)
		writeJSON(w, 200, st)
	})

	// 规则桶发布
	mux.HandleFunc("/publish", handlePublish)
	mux.HandleFunc("POST /rule-set/geoip-refresh", handleGeoIPRefresh)

	// 路由配置通道（99 侧编排：SSH 上传候选配置 + 内联脚本，路由无需预装任何东西）
	mux.HandleFunc("GET /router/config", handleRouterConfig)
	mux.HandleFunc("GET /router/rules", handleRouterRules)
	mux.HandleFunc("POST /router/rules/simulate", handleRouterRulesSimulate)
	mux.HandleFunc("GET /router/clients", handleRouterClients)
	mux.HandleFunc("GET /router/apistatus", handleRouterAPIStatus)
	mux.HandleFunc("POST /router/restart", handleRouterRestart)
	mux.HandleFunc("POST /router/check", handleRouterCheck)
	mux.HandleFunc("POST /router/apply", handleRouterApply)
	// 只写盘不重启（改 selector default 这类「下次启动生效」的字段）
	mux.HandleFunc("POST /router/config/write", handleRouterConfigWrite)
	// sing-box 版本管理：99 下载缓存 → 推送部署到路由（下载/删除不需要 host，部署按 host 鉴权）
	mux.HandleFunc("GET /router/versions", handleVersionList)
	mux.HandleFunc("GET /router/versions/available", handleVersionAvailable)
	mux.HandleFunc("POST /router/versions/download", handleVersionDownload)
	mux.HandleFunc("POST /router/versions/deploy", handleVersionDeploy)
	mux.HandleFunc("POST /router/versions/remove", handleVersionRemove)
	mux.HandleFunc("GET /router/credentials", handleRouterCredentialsList)
	mux.HandleFunc("POST /router/credentials", handleRouterCredentialsSet)
	mux.HandleFunc("DELETE /router/credentials", handleRouterCredentialsDelete)

	// 远程 VPS：台账 + masque server 一键部署（见 vps.go / vps_http.go）
	mux.HandleFunc("GET /vps/list", handleVpsList)
	mux.HandleFunc("POST /vps/save", handleVpsSave)
	mux.HandleFunc("DELETE /vps", handleVpsDelete)
	mux.HandleFunc("POST /vps/preview", handleVpsPreview)
	mux.HandleFunc("POST /vps/probe", handleVpsProbe)
	mux.HandleFunc("POST /vps/deploy", handleVpsDeploy)
	mux.HandleFunc("POST /vps/client", handleVpsClient)
	mux.HandleFunc("POST /vps/clients", handleVpsClients)
	mux.HandleFunc("POST /vps/inbound/upsert", handleVpsInboundUpsert)
	mux.HandleFunc("POST /vps/inbound/delete", handleVpsInboundDelete)
	mux.HandleFunc("POST /vps/reality/keypair", handleVpsRealityKeypair)
	mux.HandleFunc("POST /vps/sync", handleVpsSync)

	// 远程 VPS sing-box 版本管理与自动更新（见 vps_version.go）
	mux.HandleFunc("GET /vps/versions/available", handleVpsVersionsAvailable)
	mux.HandleFunc("POST /vps/version/probe", handleVpsVersionProbe)
	mux.HandleFunc("POST /vps/version/upgrade", handleVpsVersionUpgrade)
	mux.HandleFunc("POST /vps/version/rollback", handleVpsVersionRollback)
	mux.HandleFunc("GET /vps/version/logs", handleVpsVersionLogs)
	mux.HandleFunc("GET /vps/version/progress", handleVpsVersionProgress)
	mux.HandleFunc("GET /vps/autoupdate/config", handleVpsAutoUpdateConfigGet)
	mux.HandleFunc("POST /vps/autoupdate/config", handleVpsAutoUpdateConfigSet)
	mux.HandleFunc("POST /vps/autoupdate/policy", handleVpsAutoUpdatePolicy)
	mux.HandleFunc("POST /vps/autoupdate/run", handleVpsAutoUpdateRun)

	// DNS 接管：把路由器 dnsmasq 上游切到 sing-box 的本地 DNS（见 router_dns.go）
	mux.HandleFunc("POST /router/dns/status", handleRouterDnsStatus)
	mux.HandleFunc("POST /router/dns/takeover", handleRouterDnsTakeover)
	mux.HandleFunc("POST /router/dns/release", handleRouterDnsRelease)

	// 浏览器里的 SSH 控制台：SSE 收输出 + POST 发输入（见 ssh_console.go）
	mux.HandleFunc("GET /ssh/targets", handleSshTargets)
	mux.HandleFunc("POST /ssh/open", handleSshOpen)
	mux.HandleFunc("GET /ssh/stream", handleSshStream)
	mux.HandleFunc("POST /ssh/input", handleSshInput)
	mux.HandleFunc("POST /ssh/resize", handleSshResize)
	mux.HandleFunc("POST /ssh/close", handleSshClose)

	// 前端路由页签名称与地址持久化（见 backends.go）
	mux.HandleFunc("GET /backends", handleBackendsGet)
	mux.HandleFunc("POST /backends", handleBackendsSave)

	// 共享节点与共享规则池持久化（见 pool.go）
	mux.HandleFunc("GET /pool", handlePoolGet)
	mux.HandleFunc("POST /pool", handlePoolSave)
	mux.HandleFunc("POST /pool/ping", handlePoolPing) // 节点测速（TCP 连接延时）

	// 流向图客户端设备图标手动覆盖持久化（见 client_icons.go）
	mux.HandleFunc("GET /client-icons", handleClientIconsGet)
	mux.HandleFunc("POST /client-icons", handleClientIconsSave)

	// 兜底 404（也处理跨域预检）
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if preflight(w, r) {
			return
		}
		fail(w, 404, "not found")
	})

	// 只读类超时（防 slowloris / 慢客户端占着连接）。
	// 注意**不设 WriteTimeout**：/router/apply、/router/versions/deploy 是同步的长请求
	// （备份→替换→重启→健康检查，实测几十秒到几分钟），一刀切的写超时会正当部署中途掐断。
	// IdleTimeout 让空闲 keep-alive 连接及时回收。
	// 登录门：全站登录，唯一例外是 GET|HEAD /subscribe/<名字>.json——订阅是给客户端匿名
	// 拉取的公开只读资源（subscribePublicGate 只放行这一条路径，见 subscribe.go）。
	srv := &http.Server{
		Addr:              listen,
		Handler:           subscribePublicGate(mux),
		ReadHeaderTimeout: 15 * time.Second,
		ReadTimeout:       2 * time.Minute, // 含请求体读取（apply 要收整份配置）
		IdleTimeout:       120 * time.Second,
	}
	log.Printf("vault-edit (go) listening on %s · share=%s · page=%s · static=%s", listen, currentShareFS().Describe(), pageDir, staticDir)
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
