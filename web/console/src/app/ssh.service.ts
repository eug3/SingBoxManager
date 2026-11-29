import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { BackendsService } from './backends.service';

/** 一个可打开终端的 SSH 目标（只含展示信息，密码在服务端） */
export interface SshTarget {
  id: string; // router:<host> / vps:<host>
  kind: 'router' | 'vps' | string;
  name: string;
  host: string;
  user: string;
  port: number;
}

export interface SshOpenResp {
  ok: boolean;
  id: string;
  target: SshTarget;
}

/**
 * SSH 控制台的 HTTP 客户端。
 * 输出走 EventSource（SSE，浏览器会自动带登录 Cookie），输入/调窗口走普通 POST。
 */
@Injectable({ providedIn: 'root' })
export class SshService {
  private readonly http = inject(HttpClient);
  private readonly backends = inject(BackendsService);

  private headers(): HttpHeaders {
    const list = this.backends.backends();
    const key = this.backends.globalKey() || (list.length ? this.backends.keyFor(list[0]) : '');
    return key
      ? new HttpHeaders({ 'X-Vault-Key': key, 'Content-Type': 'application/json' })
      : new HttpHeaders({ 'Content-Type': 'application/json' });
  }

  targets(): Promise<{ ok: boolean; targets: SshTarget[] }> {
    return firstValueFrom(this.http.get<{ ok: boolean; targets: SshTarget[] }>('/ssh/targets', { headers: this.headers() }));
  }

  open(target: string, cols: number, rows: number): Promise<SshOpenResp> {
    return firstValueFrom(
      this.http.post<SshOpenResp>('/ssh/open', { target, cols, rows }, { headers: this.headers() }),
    );
  }

  /** 发按键（base64，避免各种编码问题） */
  input(id: string, data: string): Promise<{ ok: boolean }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean }>('/ssh/input', { id, data }, { headers: this.headers() }),
    );
  }

  resize(id: string, cols: number, rows: number): Promise<{ ok: boolean }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean }>('/ssh/resize', { id, cols, rows }, { headers: this.headers() }),
    );
  }

  close(id: string): Promise<{ ok: boolean }> {
    return firstValueFrom(this.http.post<{ ok: boolean }>('/ssh/close', { id }, { headers: this.headers() }));
  }
}
