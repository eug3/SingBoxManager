/**
 * subscribe.service.ts — 「订阅制作」HTTP 客户端。
 *
 * 与 version.service / vps.service 一样走同源请求（页面同源即通过服务端 bucketWriteAuth，
 * 所以这里不再加 vault 鉴权头）。服务端把配置写进存储桶，返回公开订阅地址。
 */

import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

/** 一份已保存的订阅 */
export interface SubscribeItem {
  /** 订阅名（同时是存储对象名与 URL 末段） */
  name: string;
  /** 配置字节数 */
  size: number;
  /** 保存时间（服务端给的可读时间串） */
  time: string;
  /** 客户端可直接拉取的订阅地址 */
  url: string;
}

/** 保存请求：config 是生成好的完整客户端配置对象 */
export interface SubscribeSaveReq {
  name: string;
  config: unknown;
  overwrite: boolean;
}

/** 保存结果 */
export interface SubscribeSaveResp {
  ok: boolean;
  name: string;
  size: number;
  url: string;
}

/** 列表结果：base 是订阅地址前缀（拼 url 展示用） */
export interface SubscribeListResp {
  ok: boolean;
  /** 订阅公开前缀（…/subscribe/） */
  base: string;
  /** 规则桶公开前缀（…/rule-set/）：合成 rule_set 定义时拼 .srs 用这个，不是 base */
  ruleBase: string;
  items: SubscribeItem[];
}

@Injectable({ providedIn: 'root' })
export class SubscribeService {
  private readonly http = inject(HttpClient);

  /** GET /subscribe/list — 已有订阅清单 */
  list(): Promise<SubscribeListResp> {
    return firstValueFrom(this.http.get<SubscribeListResp>('/subscribe/list'));
  }

  /** 取一份已保存订阅的配置内容（读公开只读文件，同源同路径） */
  async content(name: string): Promise<unknown> {
    const text = await firstValueFrom(
      this.http.get(`/subscribe/${encodeURIComponent(name)}.json`, { responseType: 'text' }),
    );
    return JSON.parse(text);
  }

  /** POST /subscribe/save — 创建或覆盖一份订阅 */
  save(req: SubscribeSaveReq): Promise<SubscribeSaveResp> {
    return firstValueFrom(this.http.post<SubscribeSaveResp>('/subscribe/save', req));
  }

  /** DELETE /subscribe/<name> — 删除订阅 */
  remove(name: string): Promise<{ ok: boolean }> {
    return firstValueFrom(this.http.delete<{ ok: boolean }>(`/subscribe/${encodeURIComponent(name)}`));
  }
}