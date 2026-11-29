/**
 * backends.service.ts — 后端（路由）列表与密钥管理。
 *
 * 持久化口径：后端列表与全局密钥存 localStorage；「草稿后端」只在内存，
 * 保存前刷新即消失。每台路由的 clash 密钥优先用自己的，空则回落全局密钥
 * （keyFor），供 ClashService / RouterService 统一取用。
 */
import { Injectable, inject, signal } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { Backend } from './models';
import { RemoteBackend, mergeRemoteBackends, toRemoteBackends } from './backends-model';
import { errMsg, storageGet, storageGetJson, storageSet, storageSetJson } from './util';

/** localStorage 键：全局密钥 / 后端列表 */
const STORE_KEY = 'vaultKey';
const STORE_BACKENDS = 'clashBackends';

/** 默认两台路由（甲=OpenWrt 主干、乙=GL 侧翼）；密钥留空待用户填 */
const DEFAULT_BACKENDS: Backend[] = [
  { name: '甲 · 主干', api: 'http://192.168.31.32:9090', key: '' },
  { name: '乙 · 侧翼', api: 'http://172.16.8.1:9090', key: '' },
];

interface BackendsResp {
  ok: boolean;
  saved: boolean;
  items: RemoteBackend[];
}

/** 后端列表 + 全局密钥（名称/地址与 99 后端双向同步；密钥只存 localStorage；草稿只在内存） */
@Injectable({ providedIn: 'root' })
export class BackendsService {
  private readonly http = inject(HttpClient);
  private pushEpoch = 0;
  readonly backends = signal<Backend[]>(this.load());
  readonly globalKey = signal<string>(storageGet(STORE_KEY) ?? '');

  /** 从 localStorage 恢复后端列表；坏数据清洗，空则回退两台默认路由 */
  private load(): Backend[] {
    const raw = storageGetJson<unknown>(STORE_BACKENDS, null);
    if (!Array.isArray(raw) || !raw.length) return DEFAULT_BACKENDS.map((b) => ({ ...b }));
    const clean = (raw as Backend[])
      .map((x) => ({ name: x?.name || '后端', api: (x?.api || '').trim(), key: x?.key || '' }))
      .filter((x) => x.api);
    if (clean.length !== raw.length) storageSetJson(STORE_BACKENDS, clean);
    return clean.length ? clean : DEFAULT_BACKENDS.map((b) => ({ ...b }));
  }

  /** 持久化（草稿不落盘） */
  private persist(): void {
    const list = this.backends()
      .filter((b) => !b.draft)
      .map((b) => ({ name: b.name, api: b.api, key: b.key }));
    storageSetJson(STORE_BACKENDS, list);
  }

  /** 全局密钥（顶部输入框 / 连接页提交都会写这里） */
  setGlobalKey(v: string): void {
    const trimmed = v.trim();
    this.globalKey.set(trimmed);
    if (trimmed) storageSet(STORE_KEY, trimmed);
  }

  /** 写入某个后端的 clash 密钥（按 api 匹配，持久化） */
  updateKey(b: Backend, key: string): void {
    const api = (b.api || '').replace(/\/+$/, '');
    const next = this.backends().map((x) =>
      x.api.replace(/\/+$/, '') === api ? { ...x, key: key.trim() } : x,
    );
    this.backends.set(next);
    this.persist();
  }

  /** 某后端实际使用的密钥：自己的优先，空则用全局 */
  keyFor(b: Backend): string {
    return (b.key || '').trim() || this.globalKey();
  }

  /** 取管理接口鉴权密钥（传后端则优先用该后端自己的密钥，否则全局密钥 → 首台后端密钥） */
  vaultKey(b?: Backend): string {
    if (b) return this.keyFor(b);
    const list = this.backends();
    return this.globalKey() || (list.length ? this.keyFor(list[0]) : '');
  }

  /** 构造带 X-Vault-Key 的 HttpHeaders（供 /router /vps /ssh /share /version /publish 共用） */
  vaultHeaders(b?: Backend, extra?: Record<string, string>): HttpHeaders {
    return new HttpHeaders({ 'X-Vault-Key': this.vaultKey(b), ...extra });
  }

  /** api 是否为合法 http(s) 地址（保存/连接前的基本校验） */
  valid(b: Backend): boolean {
    return /^https?:\/\/.+/.test(b.api || '');
  }

  /** 追加一个内存草稿后端，返回其下标（保存前刷新即消失） */
  addDraft(): number {
    const next = [...this.backends(), { name: '新后端', api: '', key: '', draft: true }];
    this.backends.set(next);
    return next.length - 1;
  }

  save(i: number, name: string, api: string, key: string): boolean {
    const a = api.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/.test(a)) return false;
    this.pushEpoch += 1;
    const next = this.backends().map((b, idx) =>
      idx === i ? { name: name.trim() || '后端' + (i + 1), api: a, key } : { ...b },
    );
    this.backends.set(next);
    this.persist();
    return true;
  }

  remove(i: number): void {
    const b = this.backends()[i];
    if (!b?.draft) this.pushEpoch += 1;
    this.backends.set(this.backends().filter((_, idx) => idx !== i));
    if (!b?.draft) this.persist();
  }

  /** 启动时从 99 后端读取持久化的路由器名称与清单（合并本地密钥与草稿） */
  async syncFromServer(): Promise<boolean> {
    const startEpoch = this.pushEpoch;
    try {
      const resp = await firstValueFrom(
        this.http.get<BackendsResp>('/backends', { headers: this.vaultHeaders() }),
      );
      if (!resp?.ok || !resp.saved || !Array.isArray(resp.items)) return false;
      if (startEpoch !== this.pushEpoch) return false;
      this.backends.set(mergeRemoteBackends(this.backends(), resp.items));
      this.persist();
      return true;
    } catch {
      return false;
    }
  }

  /** 把当前后端名称与地址推送到 99 后端持久化（不含密钥） */
  async pushToServer(): Promise<{ ok: boolean; error?: string }> {
    try {
      const items = toRemoteBackends(this.backends());
      await firstValueFrom(
        this.http.post<BackendsResp>(
          '/backends',
          { items },
          { headers: this.vaultHeaders(undefined, { 'Content-Type': 'application/json' }) },
        ),
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }
  }

  /** 保存路由名称/地址/密钥：先落本机再同步名称/地址到 99 后端 */
  async saveAsync(
    i: number,
    name: string,
    api: string,
    key: string,
  ): Promise<{ ok: boolean; synced: boolean; error?: string }> {
    if (!this.save(i, name, api, key)) return { ok: false, synced: false };
    const r = await this.pushToServer();
    return { ok: true, synced: r.ok, error: r.error };
  }

  /** 删除路由并同步更新 99 后端持久化的列表 */
  async removeAsync(i: number): Promise<void> {
    const wasDraft = !!this.backends()[i]?.draft;
    this.remove(i);
    if (!wasDraft) await this.pushToServer();
  }
}