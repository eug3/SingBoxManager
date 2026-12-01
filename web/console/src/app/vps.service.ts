import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { BackendsService } from './backends.service';
import { CachedVersion, ReleaseItem } from './version.service';
import { AnyObj } from './config-ops';
import type {
  VpsOpProgress,
  VpsProgressResp,
  VpsProgressStep,
  VpsSweepProgress,
  VpsTransferStat,
} from './vps-model';

export type {
  VpsOpProgress,
  VpsProgressResp,
  VpsProgressStep,
  VpsSweepProgress,
  VpsTransferStat,
};

/** 一台受管 VPS 的台账（密码只写不读，GET 回来是掩码） */
export interface VpsItem {
  host: string;
  name: string;
  user: string;
  password?: string;
  port: number;
  sni: string;
  listenPort: number;
  addrPool: string;
  certMode: 'self' | 'existing' | string;
  certPath: string;
  keyPath: string;
  version: string;
  state: 'new' | 'deployed' | 'failed' | string;
  lastDeployAt: string;
  lastError: string;
  lastLog: string;
  nodeJson: string;
  updatedAt: string;
  binPath?: string;
  configPath?: string;
  serviceName?: string;
  arch?: string;
  libc?: string;
  installedVersion?: string;
  hasBackup?: boolean;
  autoUpdate?: boolean;
  updateChannel?: 'prerelease' | 'stable' | string;
  lastCheckAt?: string;
  lastUpdateAt?: string;
  lastUpdateStatus?: string;
  lastUpdateMsg?: string;
  sshVerified?: boolean;
  hasPassword?: boolean;
}

/** 表单请求体（Password 空 = 沿用已存的） */
export interface VpsReq {
  host: string;
  name: string;
  user: string;
  password: string;
  port: number;
  sni: string;
  listenPort: number;
  addrPool: string;
  certMode: string;
  certPath: string;
  keyPath: string;
  version: string;
  binPath?: string;
  configPath?: string;
  serviceName?: string;
  autoUpdate?: boolean;
  updateChannel?: string;
  allowNoPassword?: boolean;
  nodeJson?: string;
}

export interface VpsClientResp {
  ok: boolean;
  host: string;
  kind: 'endpoint' | 'outbound';
  node: AnyObj;
  source: 'ledger' | 'remote';
  item: VpsItem;
}

export interface VpsClientServiceInfo {
  service: string;
  configPath: string;
  active: boolean;
  state: string;
  count: number;
}

export interface VpsClientEntry {
  id: string;
  tag: string;
  protocol: string;
  kind: 'endpoint' | 'outbound';
  section?: 'endpoints' | 'inbounds';
  index?: number;
  service: string;
  configPath: string;
  sourceTag?: string;
  active: boolean;
  server: string;
  clientPort: number;
  listenPort: number;
  network?: string;
  tls: boolean;
  sni?: string;
  transport?: string;
  path?: string;
  viaProxy?: string;
  egress?: string;
  warning?: string;
  primary?: boolean;
  node: AnyObj;
  serverConfig?: AnyObj;
}

export interface VpsClientsResp {
  ok: boolean;
  host: string;
  source: 'remote' | 'ledger';
  probedAt: string;
  services: VpsClientServiceInfo[];
  items: VpsClientEntry[];
  warning?: string;
}

export interface VpsInboundUpsertReq {
  host: string;
  mode: 'create' | 'update';
  service: string;
  configPath: string;
  section: 'inbounds' | 'endpoints';
  origTag?: string;
  origType?: string;
  origPort?: number;
  origIndex?: number;
  inbound: AnyObj;
}

export interface VpsInboundDeleteReq {
  host: string;
  service: string;
  configPath: string;
  section: 'inbounds' | 'endpoints';
  origTag?: string;
  origType?: string;
  origPort?: number;
  origIndex: number;
}

export interface VpsInboundMutateResp {
  ok: boolean;
  host: string;
  changed?: boolean;
  note: string;
  log?: string;
  error?: string;
  clients?: VpsClientsResp;
  item?: VpsItem;
}

export interface VpsSyncResp {
  ok: boolean;
  remoteSynced: boolean;
  changed?: boolean;
  note?: string;
  kind?: 'endpoint' | 'outbound';
  node?: AnyObj;
  log?: string;
  item?: VpsItem;
  error?: string;
}

/** 探测到的远端现网 masque 配置（不含密码，密码只给 hasPassword 标记） */
export interface VpsProbeRemote {
  listenPort: number;
  addrPool: string;
  certPath: string;
  keyPath: string;
  sni: string;
  hasPassword: boolean;
}

export interface VpsProbe {
  arch: string;
  libc: string;
  root: boolean;
  hasSystemd: boolean;
  portInUse: boolean;
  os: string;
  existing: boolean;
  existingVer: string;
  raw?: string;
  /** 远端已有 masque-server 时才有 */
  remote?: VpsProbeRemote;
}

export interface VpsAutoUpdateCfg {
  enabled: boolean;
  intervalHours: number;
  lastRunAt: string;
  lastRunNote: string;
  nextRunAt: string;
  running: boolean;
}

export interface VpsVersionInfo {
  host: string;
  name: string;
  arch: string;
  libc: string;
  root: boolean;
  hasSystemd: boolean;
  os: string;
  binPath: string;
  configPath: string;
  serviceName: string;
  detected: boolean;
  binExists: boolean;
  configExists: boolean;
  version: string;
  binMB: number;
  freeMB: number;
  hasBackup: boolean;
  backupVer: string;
  serviceActive: boolean;
  serviceSubState: string;
  serviceSince: string;
  probedAt: string;
  error: string;
}

export interface VpsUpgradeResp {
  ok: boolean;
  host: string;
  version?: string;
  before?: string;
  after?: string;
  arch?: string;
  libc?: string;
  sizeMB?: number;
  uploadSecs?: number;
  downloadSecs?: number;
  cached?: boolean;
  secs?: number;
  hasBackup?: boolean;
  freeMB?: number;
  rolledBack?: boolean;
  error?: string;
  log?: string;
}

export interface VpsRollbackResp {
  ok: boolean;
  host: string;
  before?: string;
  after?: string;
  secs?: number;
  hasBackup?: boolean;
  error?: string;
  log?: string;
}

export interface VpsUpdateLogEntry {
  id: number;
  host: string;
  trigger: string;
  fromVersion: string;
  toVersion: string;
  status: string;
  message: string;
  log: string;
  secs: number;
  ts: string;
}

export interface VpsAutoUpdateRunResp {
  ok: boolean;
  checked?: number;
  updated?: number;
  skipped?: number;
  failed?: number;
  note?: string;
  warning?: string;
  error?: string;
  results?: AnyObj[];
}

export interface VpsAvailableResp {
  ok: boolean;
  releases: ReleaseItem[];
  latest: { prerelease: string; stable: string };
  warning?: string;
}

export interface VpsListResp {
  ok: boolean;
  items: VpsItem[];
  cache: CachedVersion[];
  nextAddrPool: string;
  autoUpdate?: VpsAutoUpdateCfg;
  latest?: { prerelease?: string; stable?: string; warning?: string };
}

export interface VpsPreviewResp {
  ok: boolean;
  host: string;
  tag: string;
  config: string;
  script: string;
  probe: string;
  note: string;
}

export interface VpsDeployResp {
  ok: boolean;
  host: string;
  tag: string;
  version?: string;
  secs?: number;
  error?: string;
  log?: string;
  probe?: VpsProbe;
  binary?: { version: string; arch: string; variant: string; sizeMB: number };
  node?: AnyObj;
}

/** /vps/* 接口客户端（与 version.service 同源：取全局 key，99 侧校验） */
@Injectable({ providedIn: 'root' })
export class VpsService {
  private readonly http = inject(HttpClient);
  private readonly backends = inject(BackendsService);

  private headers(): HttpHeaders {
    return this.backends.vaultHeaders(undefined, { 'Content-Type': 'application/json' });
  }

  list(): Promise<VpsListResp> {
    return firstValueFrom(this.http.get<VpsListResp>('/vps/list', { headers: this.headers() }));
  }

  save(req: VpsReq): Promise<{ ok: boolean; item: VpsItem }> {
    return firstValueFrom(this.http.post<{ ok: boolean; item: VpsItem }>('/vps/save', req, { headers: this.headers() }));
  }

  remove(host: string): Promise<{ ok: boolean }> {
    return firstValueFrom(
      this.http.delete<{ ok: boolean }>('/vps', { headers: this.headers(), params: { host } }),
    );
  }

  preview(req: VpsReq): Promise<VpsPreviewResp> {
    return firstValueFrom(this.http.post<VpsPreviewResp>('/vps/preview', req, { headers: this.headers() }));
  }

  probe(req: VpsReq): Promise<{ ok: boolean; probe: VpsProbe; item?: VpsItem }> {
    return firstValueFrom(this.http.post<{ ok: boolean; probe: VpsProbe; item?: VpsItem }>('/vps/probe', req, { headers: this.headers() }));
  }

  deploy(req: VpsReq): Promise<VpsDeployResp> {
    return firstValueFrom(this.http.post<VpsDeployResp>('/vps/deploy', req, { headers: this.headers() }));
  }

  fetchClient(host: string, refresh = false): Promise<VpsClientResp> {
    return firstValueFrom(
      this.http.post<VpsClientResp>('/vps/client', { host, refresh }, { headers: this.headers() }),
    );
  }

  listClients(host: string): Promise<VpsClientsResp> {
    return firstValueFrom(
      this.http.post<VpsClientsResp>('/vps/clients', { host }, { headers: this.headers() }),
    );
  }

  upsertInbound(req: VpsInboundUpsertReq): Promise<VpsInboundMutateResp> {
    return firstValueFrom(
      this.http.post<VpsInboundMutateResp>('/vps/inbound/upsert', req, { headers: this.headers() }),
    );
  }

  deleteInbound(req: VpsInboundDeleteReq): Promise<VpsInboundMutateResp> {
    return firstValueFrom(
      this.http.post<VpsInboundMutateResp>('/vps/inbound/delete', req, { headers: this.headers() }),
    );
  }

  /** 生成 REALITY 密钥对；传 privateKey 时改为由私钥推导公钥（面板「推算公钥」用） */
  realityKeypair(privateKey = ''): Promise<{ ok: boolean; privateKey: string; publicKey: string; shortId: string }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean; privateKey: string; publicKey: string; shortId: string }>(
        '/vps/reality/keypair',
        { privateKey },
        { headers: this.headers() },
      ),
    );
  }

  syncClient(req: {
    host: string;
    node?: AnyObj;
    listenPort?: number;
    sni?: string;
    applyRemote?: boolean;
  }): Promise<VpsSyncResp> {
    return firstValueFrom(
      this.http.post<VpsSyncResp>('/vps/sync', req, { headers: this.headers() }),
    );
  }

  availableVersions(refresh = false): Promise<VpsAvailableResp> {
    const url = refresh ? '/vps/versions/available?refresh=1' : '/vps/versions/available';
    return firstValueFrom(this.http.get<VpsAvailableResp>(url, { headers: this.headers() }));
  }

  probeVersions(host?: string): Promise<{ ok: boolean; item?: VpsVersionInfo; items: VpsVersionInfo[] }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean; item?: VpsVersionInfo; items: VpsVersionInfo[] }>(
        '/vps/version/probe',
        host ? { host } : {},
        { headers: this.headers() },
      ),
    );
  }

  upgradeVersion(host: string, version: string): Promise<VpsUpgradeResp> {
    return firstValueFrom(
      this.http.post<VpsUpgradeResp>('/vps/version/upgrade', { host, version }, { headers: this.headers() }),
    );
  }

  rollbackVersion(host: string): Promise<VpsRollbackResp> {
    return firstValueFrom(
      this.http.post<VpsRollbackResp>('/vps/version/rollback', { host }, { headers: this.headers() }),
    );
  }

  versionLogs(host?: string, limit = 20): Promise<{ ok: boolean; items: VpsUpdateLogEntry[] }> {
    const params: Record<string, string> = { limit: String(limit) };
    if (host) params['host'] = host;
    return firstValueFrom(
      this.http.get<{ ok: boolean; items: VpsUpdateLogEntry[] }>('/vps/version/logs', {
        headers: this.headers(),
        params,
      }),
    );
  }

  versionProgress(host?: string): Promise<VpsProgressResp> {
    const params: Record<string, string> = {};
    if (host) params['host'] = host;
    return firstValueFrom(
      this.http.get<VpsProgressResp>('/vps/version/progress', {
        headers: this.headers(),
        params,
      }),
    );
  }

  saveAutoUpdateConfig(enabled: boolean, intervalHours: number): Promise<{ ok: boolean; config: VpsAutoUpdateCfg }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean; config: VpsAutoUpdateCfg }>(
        '/vps/autoupdate/config',
        { enabled, intervalHours },
        { headers: this.headers() },
      ),
    );
  }

  saveAutoUpdatePolicy(req: {
    host: string;
    autoUpdate?: boolean;
    updateChannel?: string;
    binPath?: string;
    configPath?: string;
    serviceName?: string;
  }): Promise<{ ok: boolean; item: VpsItem }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean; item: VpsItem }>('/vps/autoupdate/policy', req, { headers: this.headers() }),
    );
  }

  runAutoUpdate(host?: string): Promise<VpsAutoUpdateRunResp> {
    return firstValueFrom(
      this.http.post<VpsAutoUpdateRunResp>(
        '/vps/autoupdate/run',
        host ? { host } : {},
        { headers: this.headers() },
      ),
    );
  }
}
