import { Backend } from './models';

/** 后端（99）持久化的路由器展示项：只存名称与地址，绝不存密钥 */
export interface RemoteBackend {
  name: string;
  api: string;
}

export function normalizeBackendApi(api: string): string {
  return String(api ?? '').trim().replace(/\/+$/, '');
}

function validHttpApi(api: string): boolean {
  return /^https?:\/\/.+/.test(api);
}

/**
 * 合并后端持久化的列表与本浏览器的本地后端清单：
 *   · 后端持久化项的名称与顺序为准；
 *   · 按规范化 API 保留本浏览器 localStorage 里对应路由的 clash secret（key）；
 *   · 本浏览器尚未保存的草稿后端（draft=true）继续保留在尾部。
 */
export function mergeRemoteBackends(
  local: readonly Backend[],
  remote: readonly RemoteBackend[],
): Backend[] {
  const localKeyByApi = new Map<string, string>();
  for (const b of local) {
    if (b?.draft) continue;
    const api = normalizeBackendApi(b?.api ?? '');
    if (api && b?.key) localKeyByApi.set(api, b.key);
  }
  const seen = new Set<string>();
  const out: Backend[] = [];
  for (const r of remote) {
    const api = normalizeBackendApi(r?.api ?? '');
    if (!validHttpApi(api) || seen.has(api)) continue;
    seen.add(api);
    const name = String(r?.name ?? '').trim() || `后端${out.length + 1}`;
    out.push({ name, api, key: localKeyByApi.get(api) ?? '' });
  }
  for (const b of local) {
    if (b?.draft) out.push({ ...b });
  }
  return out;
}

/** 提取可同步到 99 后端的列表（过滤草稿与非法地址，剥离密钥字段） */
export function toRemoteBackends(list: readonly Backend[]): RemoteBackend[] {
  const seen = new Set<string>();
  const out: RemoteBackend[] = [];
  for (const b of list) {
    if (b?.draft) continue;
    const api = normalizeBackendApi(b?.api ?? '');
    if (!validHttpApi(api) || seen.has(api)) continue;
    seen.add(api);
    out.push({
      name: String(b?.name ?? '').trim() || `后端${out.length + 1}`,
      api,
    });
  }
  return out;
}
