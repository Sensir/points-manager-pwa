/**
 * 同步引擎
 *
 * 将本地离线突变 (mutations) 按 FIFO 顺序推送到服务器，
 * 同步完成后刷新 IndexedDB 中的数据缓存。
 */

import type { SyncResult, OfflineMutation, EarnPayload, DeductPayload, ReversePayload } from './types';
import {
  getPendingMutations,
  updateMutation,
  putCachedBalance,
  putCachedTransactions,
  getCachedBalance,
} from './db';

// ---- 锁 ----

let syncInProgress = false;

// ---- 内部工具 ----

/** 推送单条突变到服务器 */
async function pushMutation(
  mutation: OfflineMutation
): Promise<{ ok: boolean; transaction?: { id: number }; error?: string }> {
  switch (mutation.type) {
    case 'earn': {
      const payload = mutation.payload as EarnPayload;
      const resp = await fetch('/api/points/earn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return resp.json();
    }
    case 'deduct': {
      const payload = mutation.payload as DeductPayload;
      const resp = await fetch('/api/points/deduct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return resp.json();
    }
    case 'reverse': {
      const payload = mutation.payload as ReversePayload;
      const resp = await fetch(`/api/points/reverse/${payload.transaction_id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: payload.reason || undefined }),
      });
      return resp.json();
    }
    default:
      return { ok: false, error: `未知操作类型: ${(mutation as OfflineMutation).type}` };
  }
}

// ---- 导出函数 ----

/** 核心同步：读取 pending 突变 → 逐条推送 → 刷新缓存 */
export async function syncQueue(): Promise<SyncResult> {
  // 防并行
  if (syncInProgress) {
    return { total: 0, synced: 0, failed: 0, errors: [] };
  }
  if (!navigator.onLine) {
    return { total: 0, synced: 0, failed: 0, errors: [] };
  }

  syncInProgress = true;
  const result: SyncResult = { total: 0, synced: 0, failed: 0, errors: [] };

  try {
    const mutations = await getPendingMutations();
    result.total = mutations.length;

    if (mutations.length === 0) {
      // 即使没有待同步，也刷新一次缓存以保持数据新鲜
      await refreshCache();
      return result;
    }

    for (const mutation of mutations) {
      // 标记为 syncing
      await updateMutation(mutation.local_id, { status: 'syncing' });

      try {
        const response = await pushMutation(mutation);

        if (response.ok) {
          await updateMutation(mutation.local_id, {
            status: 'synced',
            server_id: response.transaction?.id ?? null,
            synced_at: new Date().toISOString(),
          });
          result.synced++;
        } else {
          const errorMsg = response.error || '未知错误';
          await updateMutation(mutation.local_id, {
            status: 'failed',
            error: errorMsg,
            retry_count: (mutation.retry_count ?? 0) + 1,
          });
          result.failed++;
          result.errors.push(errorMsg);
        }
      } catch (_networkError) {
        // 网络再次断开 — 回退为 pending，跳出循环
        await updateMutation(mutation.local_id, { status: 'pending' });
        break;
      }
    }

    // 同步完成后刷新数据缓存
    if (result.synced > 0) {
      await refreshCache();
    }
  } finally {
    syncInProgress = false;
  }

  return result;
}

/** 从服务器重新拉取 balance + transactions 到 IndexedDB */
export async function refreshCache(): Promise<void> {
  try {
    const [respSicheng, respSiyuan, respTxns] = await Promise.all([
      fetch('/api/points/balance?user_id=wang_sicheng'),
      fetch('/api/points/balance?user_id=wang_siyuan'),
      fetch('/api/points/transactions?limit=50'),
    ]);

    const [dataSicheng, dataSiyuan, dataTxns] = await Promise.all([
      respSicheng.json(),
      respSiyuan.json(),
      respTxns.json(),
    ]);

    const now = new Date().toISOString();

    await Promise.all([
      putCachedBalance({ user_id: 'wang_sicheng', balance: dataSicheng.balance ?? 0, updated_at: now }),
      putCachedBalance({ user_id: 'wang_siyuan', balance: dataSiyuan.balance ?? 0, updated_at: now }),
    ]);

    if (dataTxns.rows && Array.isArray(dataTxns.rows) && dataTxns.rows.length > 0) {
      await putCachedTransactions(dataTxns.rows);
    }
  } catch (e) {
    console.error('[sync] refreshCache 失败:', e);
  }
}

/** 计算投影余额：缓存余额 + pending earn - pending deduct */
export async function getProjectedBalance(userId: string): Promise<number> {
  try {
    const cached = await getCachedBalance(userId);
    const baseBalance = cached?.balance ?? 0;

    const pending = await getPendingMutations();
    let netChange = 0;

    for (const m of pending) {
      if (m.type === 'earn') {
        const p = m.payload as EarnPayload;
        if (p.user_id === userId) {
          netChange += p.amount;
        }
      } else if (m.type === 'deduct') {
        const p = m.payload as DeductPayload;
        if (p.user_id === userId) {
          netChange -= p.amount;
        }
      }
      // reverse 不参与投影计算（需要服务端处理）
    }

    return baseBalance + netChange;
  } catch (e) {
    console.error('[sync] getProjectedBalance 失败:', e);
    return 0;
  }
}
