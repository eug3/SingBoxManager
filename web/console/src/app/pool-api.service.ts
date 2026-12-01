import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { BackendsService } from './backends.service';
import type { PoolRemoteResp, PoolRemoteState, PoolRemoteTransport } from './shared-pool.service';

/**
 * PoolApiService — 共享节点池与共享规则池的服务端读写传输层（/pool）。
 * 与 SharedPoolService 解耦，保留后者构造器无 DI，便于 Node 单测直接实例化。
 */
@Injectable({ providedIn: 'root' })
export class PoolApiService implements PoolRemoteTransport {
  private readonly http = inject(HttpClient);
  private readonly bsvc = inject(BackendsService);

  async fetch(): Promise<PoolRemoteResp> {
    return firstValueFrom(
      this.http.get<PoolRemoteResp>('/pool', {
        headers: this.bsvc.vaultHeaders(undefined, { 'Cache-Control': 'no-cache' }),
      }),
    );
  }

  async save(state: PoolRemoteState): Promise<PoolRemoteResp> {
    return firstValueFrom(
      this.http.post<PoolRemoteResp>(
        '/pool',
        { version: 2, nodes: state.nodes, rules: state.rules },
        { headers: this.bsvc.vaultHeaders(undefined, { 'Content-Type': 'application/json' }) },
      ),
    );
  }
}
