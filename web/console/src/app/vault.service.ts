/**
 * vault.service.ts — 规则桶读写客户端（同源 99 Go 服务）。
 * 拉 /rule-set/<桶>.json、HEAD .srs 看大小/时间、POST /publish 发布（带 X-Vault-Key）。
 * validate 为前端即时预校验（服务端仍会再校验），ALLOWED 为桶规则合法键白名单。
 */
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { BackendsService } from './backends.service';
import { PublishResp, GeoipRefreshResp } from './models';
import { RuleDupResp, RuleSearchOptions, RuleSearchResp } from './rule-editor-model';

/** 预校验结果：ok + 概要 msg + 明细 detail */
export interface RuleCheck {
  ok: boolean;
  msg: string;
  detail: string;
}

/** 桶规则允许的匹配键（与服务端 ruleKeys 口径一致；非法键服务端拒收） */
const ALLOWED = new Set(['domain', 'domain_suffix', 'domain_keyword', 'ip_cidr']);

/** 一个规则桶的元信息（GET /rule-set/index；缺 .json 或 .srs 时对应字段省略） */
export interface BucketInfo {
  name: string;
  jsonSize?: number;
  jsonTime?: string;
  srsSize?: number;
  srsTime?: string;
}

/** 规则桶读写：拉 /rule-set/<桶>.json、发布 /publish（同源，99 上的 Go 服务） */
@Injectable({ providedIn: 'root' })
export class VaultService {
  private readonly http = inject(HttpClient);
  private readonly backends = inject(BackendsService);

  private keyHeaders(key: string, extra?: Record<string, string>): HttpHeaders {
    const trimmed = key.trim();
    return trimmed
      ? new HttpHeaders({ 'X-Vault-Key': trimmed, ...extra })
      : this.backends.vaultHeaders(undefined, extra);
  }

  /** 拉 NAS 上的桶清单（服务端直接列目录，桶增删后自动跟上）；失败抛错由调用方回退内置清单 */
  async listBuckets(): Promise<BucketInfo[]> {
    const r = await firstValueFrom(
      this.http.get<{ ok: boolean; buckets?: BucketInfo[] }>('/rule-set/index', {
        headers: new HttpHeaders({ 'Cache-Control': 'no-cache' }),
      }),
    );
    return r?.buckets ?? [];
  }

  /** 多文件关键字检索（服务端直接检索所有 *.json 桶，不扫 .srs） */
  async searchBuckets(query: string, opts?: RuleSearchOptions): Promise<RuleSearchResp> {
    const params: Record<string, string> = {
      q: query,
      case: opts?.caseSensitive ? '1' : '0',
      regex: opts?.useRegex ? '1' : '0',
    };
    return firstValueFrom(
      this.http.get<RuleSearchResp>('/rule-set/search', {
        params,
        headers: new HttpHeaders({ 'Cache-Control': 'no-cache' }),
      }),
    );
  }

  /** 全量规则桶查重与覆盖检测；传入未保存草稿时通过 POST 实时叠加检测 */
  async findDuplicates(drafts?: Record<string, string>, key = ''): Promise<RuleDupResp> {
    if (drafts && Object.keys(drafts).length > 0) {
      return firstValueFrom(
        this.http.post<RuleDupResp>(
          '/rule-set/duplicates',
          { drafts },
          { headers: this.keyHeaders(key, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }) },
        ),
      );
    }
    return firstValueFrom(
      this.http.get<RuleDupResp>('/rule-set/duplicates', {
        headers: this.keyHeaders(key, { 'Cache-Control': 'no-cache' }),
      }),
    );
  }

  /** 新建空桶（只写 .json，rules 为空；编辑后点发布才会编译 .srs） */
  async createBucket(bucket: string, key: string): Promise<void> {
    await firstValueFrom(
      this.http.post(
        '/rule-set/create',
        { bucket },
        { headers: this.keyHeaders(key, { 'Content-Type': 'application/json' }) },
      ),
    );
  }

  /** 重命名桶（服务端把 .json 与 .srs 一起搬；需要密钥或页面同源） */
  async renameBucket(from: string, to: string, key: string): Promise<void> {
    await firstValueFrom(
      this.http.post(
        '/rule-set/rename',
        { from, to },
        { headers: this.keyHeaders(key, { 'Content-Type': 'application/json' }) },
      ),
    );
  }

  /** 删除桶（服务端同时删 .json 与 .srs；需要密钥） */
  async deleteBucket(bucket: string, key: string): Promise<void> {
    await firstValueFrom(
      this.http.delete(`/rule-set/${bucket}.json`, { headers: this.keyHeaders(key) }),
    );
  }

  /** 拉某桶的 .json 源文本（no-cache） */
  async fetch(bucket: string): Promise<string> {
    const text = await firstValueFrom(
      this.http.get(`/rule-set/${bucket}.json`, {
        responseType: 'text',
        headers: new HttpHeaders({ 'Cache-Control': 'no-cache' }),
      }),
    );
    return text;
  }

  /** HEAD 拿线上 .srs 的大小与 Last-Modified（失败返回 null） */
  async head(bucket: string): Promise<{ size: string; time: string } | null> {
    try {
      const resp = await firstValueFrom(
        this.http.head(`/rule-set/${bucket}.srs`, { observe: 'response', responseType: 'text' }),
      );
      return {
        size: resp.headers.get('Content-Length') ?? '?',
        time: resp.headers.get('Last-Modified') ?? '?',
      };
    } catch {
      return null;
    }
  }

  /** 发布桶内容：服务端校验→编译 .srs→成对写回存储 */
  async publish(bucket: string, content: string, key: string): Promise<PublishResp> {
    const headers = this.keyHeaders(key, { 'Content-Type': 'application/json' });
    return firstValueFrom(this.http.post<PublishResp>('/publish', { bucket, content }, { headers }));
  }

  /** 从官方 GeoIP .db 一键刷新共享桶（cn→rs-cn-ip / hk→rs-hk-ip）；服务端在 99 下载+导出+编译 */
  async refreshGeoIP(countries: string[], key: string): Promise<GeoipRefreshResp> {
    return firstValueFrom(
      this.http.post<GeoipRefreshResp>(
        '/rule-set/geoip-refresh',
        { countries },
        { headers: this.keyHeaders(key, { 'Content-Type': 'application/json' }) },
      ),
    );
  }

  /** 前端预校验（服务端仍会再校验一遍，这里是即时反馈） */
  validate(text: string): RuleCheck {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, msg: 'JSON 语法错误', detail: (e as Error).message };
    }
    const obj = data as { version?: unknown; rules?: unknown };
    if (obj?.version !== 1) return { ok: false, msg: 'version 必须是 1', detail: '当前值：' + JSON.stringify(obj?.version) };
    if (!Array.isArray(obj?.rules)) return { ok: false, msg: 'rules 必须是数组', detail: '' };

    const stats = new Map<string, number>();
    for (let i = 0; i < obj.rules.length; i++) {
      const r = obj.rules[i] as Record<string, unknown>;
      if (typeof r !== 'object' || r === null || Array.isArray(r)) {
        return { ok: false, msg: `第 ${i + 1} 条规则不是对象`, detail: '' };
      }
      const keys = Object.keys(r);
      const bad = keys.filter((k) => !ALLOWED.has(k));
      if (bad.length) {
        return { ok: false, msg: `第 ${i + 1} 条有非法键：${bad.join(', ')}`, detail: '非法桶规则的服务端会直接拒收' };
      }
      if (!keys.length) return { ok: false, msg: `第 ${i + 1} 条是空对象`, detail: '' };
      for (const k of keys) {
        const v = r[k];
        const arr = Array.isArray(v) ? v : [v];
        if (!arr.length || arr.some((x) => typeof x !== 'string' || !x.trim())) {
          return { ok: false, msg: `第 ${i + 1} 条的 ${k} 必须是非空字符串数组`, detail: '' };
        }
        stats.set(k, (stats.get(k) ?? 0) + arr.length);
      }
    }
    const detail = [...stats.entries()].map(([k, n]) => `${k}×${n}`).join(' · ');
    return { ok: true, msg: `合法 · ${obj.rules.length} 条规则 / ${[...stats.values()].reduce((a, b) => a + b, 0)} 条目`, detail };
  }

  /** 格式化（2 空格缩进），不合法时抛错 */
  format(text: string): string {
    return JSON.stringify(JSON.parse(text), null, 2);
  }
}