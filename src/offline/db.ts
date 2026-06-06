/**
 * IndexedDB 封装层
 *
 * 数据库: points-offline, 版本 1
 * Object Stores:
 *   - balance (keyPath: user_id) — 用户余额缓存
 *   - transactions (keyPath: id) — 交易记录缓存
 *   - mutations (keyPath: local_id, autoIncrement) — 离线突变队列
 */

import type { PointsTransaction } from '../types';
import type {
  CachedBalance,
  CachedTransaction,
  OfflineMutation,
} from './types';

// ---- 内部状态 ----

let dbPromise: Promise<IDBDatabase> | null = null;
let _indexedDBAvailable: boolean | null = null;

/** 检测 IndexedDB 是否可用 */
export function isIndexedDBAvailable(): boolean {
  if (_indexedDBAvailable === null) {
    try {
      _indexedDBAvailable = typeof indexedDB !== 'undefined';
    } catch {
      _indexedDBAvailable = false;
    }
  }
  return _indexedDBAvailable;
}

// ---- 通用工具 ----

/** 将 IDBRequest 包装为 Promise */
function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ---- 数据库初始化 ----

/** 打开/创建数据库，首次调用时自动建库 */
export function openDB(): Promise<IDBDatabase> {
  if (!isIndexedDBAvailable()) {
    return Promise.reject(new Error('IndexedDB 不可用'));
  }

  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('points-offline', 1);

    request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
      const db = (event.target as IDBOpenDBRequest).result;

      // 1. balance store
      if (!db.objectStoreNames.contains('balance')) {
        db.createObjectStore('balance', { keyPath: 'user_id' });
      }

      // 2. transactions store
      if (!db.objectStoreNames.contains('transactions')) {
        const store = db.createObjectStore('transactions', { keyPath: 'id' });
        store.createIndex('by_user_id', 'user_id', { unique: false });
        store.createIndex('by_created_at', 'created_at', { unique: false });
      }

      // 3. mutations store
      if (!db.objectStoreNames.contains('mutations')) {
        const store = db.createObjectStore('mutations', {
          keyPath: 'local_id',
          autoIncrement: true,
        });
        store.createIndex('by_status', 'status', { unique: false });
        store.createIndex('by_created_at', 'created_at', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

// ---- Balance Store ----

/** 获取缓存的用户余额 */
export async function getCachedBalance(userId: string): Promise<CachedBalance | undefined> {
  if (!isIndexedDBAvailable()) return undefined;
  try {
    const db = await openDB();
    const tx = db.transaction('balance', 'readonly');
    const store = tx.objectStore('balance');
    const result = await promisify(store.get(userId));
    return result ?? undefined;
  } catch (e) {
    console.error('[db] getCachedBalance 失败:', e);
    return undefined;
  }
}

/** 写入缓存的用户余额 */
export async function putCachedBalance(data: CachedBalance): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openDB();
    const tx = db.transaction('balance', 'readwrite');
    const store = tx.objectStore('balance');
    await promisify(store.put(data));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.error('[db] putCachedBalance 失败:', e);
  }
}

// ---- Transactions Store ----

/** 获取缓存的交易记录，支持 userId 筛选 + limit */
export async function getCachedTransactions(
  filters?: { userId?: string; limit?: number }
): Promise<CachedTransaction[]> {
  if (!isIndexedDBAvailable()) return [];
  try {
    const db = await openDB();
    const tx = db.transaction('transactions', 'readonly');
    const store = tx.objectStore('transactions');
    const limit = Math.min(filters?.limit ?? 200, 200);

    if (filters?.userId) {
      const index = store.index('by_user_id');
      const range = IDBKeyRange.only(filters.userId);
      const results: CachedTransaction[] = [];

      return new Promise<CachedTransaction[]>((resolve, reject) => {
        const request = index.openCursor(range, 'prev');
        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor && results.length < limit) {
            results.push(cursor.value as CachedTransaction);
            cursor.continue();
          } else {
            resolve(results);
          }
        };
        request.onerror = () => reject(request.error);
      });
    }

    // 无 userId 筛选：获取全部，排序后截取
    const all = await promisify(store.getAll());
    const sorted = (all as CachedTransaction[]).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
    return sorted.slice(0, limit);
  } catch (e) {
    console.error('[db] getCachedTransactions 失败:', e);
    return [];
  }
}

/** 批量写入缓存的交易记录（upsert） */
export async function putCachedTransactions(rows: PointsTransaction[]): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  if (rows.length === 0) return;
  try {
    const db = await openDB();
    const tx = db.transaction('transactions', 'readwrite');
    const store = tx.objectStore('transactions');
    const now = new Date().toISOString();

    for (const row of rows) {
      const cached: CachedTransaction = { ...row, cached_at: now };
      store.put(cached);
    }

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.error('[db] putCachedTransactions 失败:', e);
  }
}

// ---- Mutations Store ----

/** 添加离线突变，返回 local_id */
export async function addMutation(
  mutation: Omit<OfflineMutation, 'local_id' | 'status' | 'server_id' | 'error' | 'synced_at' | 'retry_count'>
): Promise<number> {
  if (!isIndexedDBAvailable()) {
    throw new Error('IndexedDB 不可用，无法存储离线操作');
  }
  try {
    const db = await openDB();
    const tx = db.transaction('mutations', 'readwrite');
    const store = tx.objectStore('mutations');

    const fullMutation = {
      ...mutation,
      status: 'pending' as const,
      server_id: null as number | null,
      error: null as string | null,
      synced_at: null as string | null,
      retry_count: 0,
    };

    const localId = await promisify(store.add(fullMutation));
    return localId as number;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'QuotaExceededError') {
      throw new Error('存储空间不足，请清理后重试');
    }
    throw e;
  }
}

/** 获取所有 pending 突变（按 created_at 升序） */
export async function getPendingMutations(): Promise<OfflineMutation[]> {
  if (!isIndexedDBAvailable()) return [];
  try {
    const db = await openDB();
    const tx = db.transaction('mutations', 'readonly');
    const store = tx.objectStore('mutations');
    const index = store.index('by_created_at');
    const all = await promisify(index.getAll());
    return (all as OfflineMutation[]).filter((m) => m.status === 'pending');
  } catch (e) {
    console.error('[db] getPendingMutations 失败:', e);
    return [];
  }
}

/** 获取待同步数量 */
export async function getPendingCount(): Promise<number> {
  if (!isIndexedDBAvailable()) return 0;
  try {
    const db = await openDB();
    const tx = db.transaction('mutations', 'readonly');
    const store = tx.objectStore('mutations');
    const index = store.index('by_status');
    const count = await promisify(index.count(IDBKeyRange.only('pending')));
    return count;
  } catch (e) {
    console.error('[db] getPendingCount 失败:', e);
    return 0;
  }
}

/** 更新突变状态 */
export async function updateMutation(
  local_id: number,
  updates: Partial<OfflineMutation>
): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openDB();
    const tx = db.transaction('mutations', 'readwrite');
    const store = tx.objectStore('mutations');
    const existing = await promisify(store.get(local_id));
    if (!existing) {
      console.warn(`[db] updateMutation: local_id=${local_id} 不存在`);
      return;
    }
    await promisify(store.put({ ...existing, ...updates }));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.error('[db] updateMutation 失败:', e);
  }
}

/** 获取所有失败的突变 */
export async function getFailedMutations(): Promise<OfflineMutation[]> {
  if (!isIndexedDBAvailable()) return [];
  try {
    const db = await openDB();
    const tx = db.transaction('mutations', 'readonly');
    const store = tx.objectStore('mutations');
    const index = store.index('by_status');
    const all = await promisify(index.getAll(IDBKeyRange.only('failed')));
    return all as OfflineMutation[];
  } catch (e) {
    console.error('[db] getFailedMutations 失败:', e);
    return [];
  }
}

/** 清理 7 天前的 synced 突变 */
export async function clearSyncedMutations(): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openDB();
    const tx = db.transaction('mutations', 'readwrite');
    const store = tx.objectStore('mutations');
    const index = store.index('by_status');
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const request = index.openCursor(IDBKeyRange.only('synced'));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        const record = cursor.value as OfflineMutation;
        if (record.synced_at && record.synced_at < sevenDaysAgo) {
          cursor.delete();
        }
        cursor.continue();
      }
    };

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.error('[db] clearSyncedMutations 失败:', e);
  }
}

/** 将 syncing 状态的突变回退为 pending（应用初始化时调用） */
export async function resetSyncingToPending(): Promise<void> {
  if (!isIndexedDBAvailable()) return;
  try {
    const db = await openDB();
    const tx = db.transaction('mutations', 'readwrite');
    const store = tx.objectStore('mutations');
    const index = store.index('by_status');
    const syncingMutations = await promisify(index.getAll(IDBKeyRange.only('syncing')));

    for (const m of syncingMutations as OfflineMutation[]) {
      store.put({ ...m, status: 'pending' as const });
    }

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.error('[db] resetSyncingToPending 失败:', e);
  }
}
