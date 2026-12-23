import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { Backend } from './models';
import { BackendsService } from './backends.service';

/** GET /router/apistatus 响应：sing-box API 服务（gRPC 9092）里的运行时信息 */
export interface RouterApiStatus {
  ok: boolean;
  host?: string;
  /** started / stopped */
  state?: string;
  /** 原样串，如 1h53m3s */
  uptime?: string;
  /** 解析后的秒数 */
  uptimeSec?: number;
  memoryMB?: number;
  /** Go 协程数（clash_api 没有） */
  goroutines?: number;
  /** 入站 / 出站连接数（clash_api 只有合并值） */
  connIn?: number;
  connOut?: number;
  upRate?: string;
  downRate?: string;
  upTotal?: string;
  downTotal?: string;
  groups?: number;
  nodes?: number;
  /** 分组 tag → 当前选中成员 */
  selected?: Record<string, string>;
  version?: string;
  mode?: string;
  /** 能力不可用时的原因（如路由未启用 service/api） */
  err?: string;
}

/** GET /router/config 响应：整份 config.json 文本 + 大小 + sha256（乐观锁基准） */
export interface RouterConfigResp {
  ok: boolean;
  host: string;
  name?: string;
  config: string;
  size: number;
  sha256: string;
  ms: number;
}

/** apply/restart 响应：changed=是否真的改写/重启，log=远端编排日志 */

/** 只写盘不重启的配置写入结果（POST /router/config/write） */
export interface RouterWriteResp {
  ok: boolean;
  changed?: boolean;
  host: string;
  backup?: string;
  sha?: string;
  log?: string;
  ms?: number;
  note?: string;
}

export interface RouterOpResp {
  ok: boolean;
  changed?: boolean;
  host: string;
  log: string;
  ms: number;
}

/** 单台路由的 SSH 凭据回显（口令不回传，configured=是否已设口令） */

/** DNS 接管现状（后端 router_dns.go 的 dnsStatus） */
export interface RouterDnsStatus {
  host: string;
  name: string;
  noResolv: string;
  servers: string[];
  effectiveFile: string;
  effective: string[];
  /** sing-box 是否在本机 5335 提供 DNS（false 时不能接管） */
  singboxDns: boolean;
  /** 防火墙里 "53 → 本机" 的重定向条数 */
  redirectRules: number;
  /** 经 dnsmasq 解析 www.google.com 的结果 */
  probeLocal: string[];
  /** ok / poisoned / nodata */
  verdict: string;
  /** 接管前的配置备份（空=没接管过） */
  backup: string;
  takenOver: boolean;
}

export interface RouterDnsResp {
  ok: boolean;
  host?: string;
  status?: RouterDnsStatus;
  error?: string;
  log?: string;
  rollback?: string;
  warning?: string;
  secs?: number;
}

export interface RouterCredInfo {
  host: string;
  name?: string;
  user: string;
  port?: number;
  configured?: boolean;
}

/** GET /router/credentials 响应：凭据名册 + 允许 host 白名单 */
export interface RouterCredsResp {
  ok: boolean;
  hosts: RouterCredInfo[];
  allow: string[];
  file?: string;
}

/** POST /router/rules/simulate：确定命中（或不确定情况下的候选命中） */
export interface RuleSimHit {
  index: number;
  action?: string;
  outbound?: string;
  ruleSets?: string[];
  evidence?: string[];
}

/** 无法仅凭域名/IP 判定的前置规则（还需要端口 / 入站 / 协议等连接信息，或规则集读取失败） */
export interface RuleSimBlocker {
  index: number;
  action?: string;
  outbound?: string;
  reason: string;
  evidence?: string[];
}

/** 域名的真实 DNS 解析结果（路由器当前 dnsmasq 链路） */
export interface RuleSimDNS {
  queried: boolean;
  server?: string;
  addresses: string[];
  error?: string;
}

/** 本次模拟参考的 TUN 入站与排除配置摘要 */
export interface RuleSimTUNInfo {
  present: boolean;
  tags?: string[];
  tag?: string;
  autoRoute?: boolean;
  excludeAddressCount: number;
  excludeSetCount: number;
  includeAddressCount?: number;
  includeSetCount?: number;
}

/** 单个解析 IP 的 TUN 判断与路由结果 */
export interface RuleSimAddressResult {
  address: string;
  tun: 'included' | 'excluded' | 'unknown' | 'not-applicable';
  tunReason?: string;
  status: 'hit' | 'final' | 'uncertain' | 'tun-excluded' | 'tun-unknown';
  hit?: RuleSimHit;
  blockers?: RuleSimBlocker[];
}

/** POST /router/rules/simulate 响应（字段与 service/rules_sim_match.go 的 simResult 对齐） */
export interface RuleSimResult {
  ok: boolean;
  host: string;
  name?: string;
  target: string;
  targetKind: 'domain' | 'ip';
  /** split=不同解析 IP 的 TUN/命中结果不同；unresolved=域名解析失败；tun-excluded=全部 IP 被 TUN 排除 */
  status: 'hit' | 'final' | 'uncertain' | 'tun-excluded' | 'split' | 'unresolved' | 'tun-unknown';
  hit?: RuleSimHit;
  final: string;
  blockers: RuleSimBlocker[];
  /** 仅依赖端口 / 入站 / 协议等连接条件，未参与域名/IP 模拟的规则下标 */
  ignored: number[];
  totalRules: number;
  ruleSetErrors?: { tag: string; error: string }[];
  dns?: RuleSimDNS;
  tun?: RuleSimTUNInfo;
  addresses?: RuleSimAddressResult[];
  ms?: number;
}

/** LAN 客户端名册条目（来自路由 DHCP 租约 + ARP 表） */
export interface RouterClientInfo {
  ip: string;
  mac?: string;
  name?: string;
}

/** POST /router/check 响应：sing-box check 的输出（ok=校验通过） */
export interface RouterCheckResp {
  ok: boolean;
  host: string;
  output: string;
}

/**
 * 99 的 vault-edit 路由配置通道客户端。
 * 服务端在 99 侧编排（SSH 上传候选配置 + 内联脚本），路由无需预装任何东西。
 * 鉴权头 X-Vault-Key 直接用该后端的 clash 密钥（服务端认 VAULT_KEY 或 clash secret）。
 */
@Injectable({ providedIn: 'root' })
export class RouterService {
  private readonly http = inject(HttpClient);
  private readonly backends = inject(BackendsService);

  /** 99 接口鉴权用的密钥：优先该后端的 clash 密钥，其次全局密钥 */
  private headers(b?: Backend): HttpHeaders {
    return this.backends.vaultHeaders(b);
  }

  /** 从后端 api URL 取 hostname（作为 /router/* 的 host 参数）；解析失败退回原串 */
  host(b: Backend): string {
    try {
      return new URL(b.api).hostname;
    } catch {
      return b.api;
    }
  }

  /** 读路由当前 config.json（99 经 SSH cat） */
  config(b: Backend): Promise<RouterConfigResp> {
    return firstValueFrom(
      this.http.get<RouterConfigResp>('/router/config', {
        headers: this.headers(b),
        params: { host: this.host(b) },
      }),
    );
  }

  /** sing-box API 服务的运行状态（运行时长 / 协程 / 入出连接数；clash_api 无法提供） */
  apiStatus(b: Backend): Promise<RouterApiStatus> {
    return firstValueFrom(
      this.http.get<RouterApiStatus>('/router/apistatus', {
        headers: this.headers(b),
        params: { host: this.host(b) },
      }),
    );
  }

  /** 重启路由 sing-box（约 1–2s 断流） */
  restart(b: Backend): Promise<RouterOpResp> {
    return firstValueFrom(
      this.http.post<RouterOpResp>('/router/restart', { host: this.host(b) }, { headers: this.headers(b) }),
    );
  }

  /** DNS 接管：读现状（只读） */
  dnsStatus(b: Backend): Promise<RouterDnsResp> {
    return firstValueFrom(
      this.http.post<RouterDnsResp>('/router/dns/status', { host: this.host(b) }, { headers: this.headers(b) }),
    );
  }

  /** DNS 接管：开启（把 dnsmasq 上游切到 sing-box 的 127.0.0.1#5335） */
  dnsTakeover(b: Backend): Promise<RouterDnsResp> {
    return firstValueFrom(
      this.http.post<RouterDnsResp>('/router/dns/takeover', { host: this.host(b) }, { headers: this.headers(b) }),
    );
  }

  /** DNS 接管：恢复原状（用接管前的备份整份还原） */
  dnsRelease(b: Backend): Promise<RouterDnsResp> {
    return firstValueFrom(
      this.http.post<RouterDnsResp>('/router/dns/release', { host: this.host(b) }, { headers: this.headers(b) }),
    );
  }

  /**
   * 只写盘、不重启（改 selector default 这类「下次启动生效」的字段用）。
   * 返回 changed=false 表示内容没变。
   */
  writeConfig(b: Backend, config: string, expectSha: string): Promise<RouterWriteResp> {
    return firstValueFrom(
      this.http.post<RouterWriteResp>(
        '/router/config/write',
        { host: this.host(b), config, expectSha },
        { headers: this.headers(b) },
      ),
    );
  }

  /** 远端 sing-box check 校验候选配置（不写盘） */
  check(b: Backend, config: string): Promise<RouterCheckResp> {
    return firstValueFrom(
      this.http.post<RouterCheckResp>(
        '/router/check',
        { host: this.host(b), config },
        { headers: this.headers(b) },
      ),
    );
  }

  /** 读 SSH 凭据名册（保存前预检是否缺凭据） */
  credentials(b: Backend): Promise<RouterCredsResp> {
    return firstValueFrom(this.http.get<RouterCredsResp>('/router/credentials', { headers: this.headers(b) }));
  }

  /** 读路由 LAN 客户端名册（IP → MAC / 主机名） */
  clients(b: Backend): Promise<{ ok: boolean; host: string; clients: RouterClientInfo[] }> {
    return firstValueFrom(
      this.http.get<{ ok: boolean; host: string; clients: RouterClientInfo[] }>('/router/clients', {
        headers: this.headers(b),
        params: { host: this.host(b) },
      }),
    );
  }

  /**
   * 域名 / IP 规则命中模拟。config 传管理台当前配置（草稿优先），不写路由、不重启。
   * 后端会用路由当前 DNS 解析域名，先逐个 IP 判 TUN 排除，再按「域名 + 解析 IP」求值规则。
   */
  simulateRules(b: Backend, target: string, config: string): Promise<RuleSimResult> {
    return firstValueFrom(
      this.http.post<RuleSimResult>(
        '/router/rules/simulate',
        { host: this.host(b), target, config },
        { headers: this.headers(b) },
      ),
    );
  }

  /** 读取流向图 ① 列终端设备图标手动覆盖映射 */
  clientIcons(): Promise<{ ok: boolean; saved: boolean; items: Record<string, string> }> {
    return firstValueFrom(
      this.http.get<{ ok: boolean; saved: boolean; items: Record<string, string> }>('/client-icons', {
        headers: this.backends.vaultHeaders(),
      }),
    );
  }

  /** 保存流向图 ① 列终端设备图标手动覆盖映射到 99 SQLite */
  saveClientIcons(items: Record<string, string>): Promise<{ ok: boolean; saved: boolean; items: Record<string, string> }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean; saved: boolean; items: Record<string, string> }>(
        '/client-icons',
        { items },
        { headers: this.backends.vaultHeaders(undefined, { 'Content-Type': 'application/json' }) },
      ),
    );
  }

  /** 写入某 host 的 SSH 凭据（0600 存 SQLite） */
  setCredentials(
    b: Backend,
    host: string,
    user: string,
    password: string,
    name?: string,
    port?: number,
  ): Promise<{ ok: boolean }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean }>(
        '/router/credentials',
        { host, user, password, name, ...(port && port > 0 ? { port } : {}) },
        { headers: this.headers(b) },
      ),
    );
  }

  /** 删除某 host 的 SSH 凭据 */
  deleteCredentials(b: Backend, host: string): Promise<{ ok: boolean }> {
    return firstValueFrom(
      this.http.delete<{ ok: boolean }>('/router/credentials', { headers: this.headers(b), params: { host } }),
    );
  }

  /** 应用候选配置：expectSha 乐观锁（不一致→409 STALE）；服务端备份→check→替换→重启→健康→回滚 */
  apply(b: Backend, config: string, expectSha: string): Promise<RouterOpResp> {
    return firstValueFrom(
      this.http.post<RouterOpResp>(
        '/router/apply',
        { host: this.host(b), config, expectSha },
        { headers: this.headers(b) },
      ),
    );
  }
}
