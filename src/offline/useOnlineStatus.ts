/**
 * 在线状态 Hook
 *
 * 监听网络状态变化 + 页面可见性，自动触发同步队列。
 * 提供 isOnline / pendingCount / isSyncing / lastSyncResult / forceSync。
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import type { SyncResult } from './types';
import { syncQueue } from './sync';
import { getPendingCount, resetSyncingToPending, clearSyncedMutations } from './db';

export interface OnlineStatusValue {
  isOnline: boolean;
  pendingCount: number;
  isSyncing: boolean;
  lastSyncResult: SyncResult | null;
  forceSync: () => Promise<void>;
}

export function useOnlineStatus(): OnlineStatusValue {
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncResult, setLastSyncResult] = useState<SyncResult | null>(null);

  const syncingRef = useRef<boolean>(false);
  const lastSyncTimeRef = useRef<number>(0);

  /** 执行同步 */
  const triggerSync = useCallback(async () => {
    if (syncingRef.current || !navigator.onLine) return;

    syncingRef.current = true;
    setIsSyncing(true);

    try {
      const result = await syncQueue();
      setLastSyncResult(result);
      lastSyncTimeRef.current = Date.now();

      // 同步后更新待同步数量
      const count = await getPendingCount();
      setPendingCount(count);
    } catch (e) {
      console.error('[useOnlineStatus] 同步失败:', e);
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, []);

  /** 强制同步（手动触发） */
  const forceSync = useCallback(async () => {
    await triggerSync();
  }, [triggerSync]);

  // ---- 初始化 ----
  useEffect(() => {
    // 将中断的 syncing 回退为 pending
    resetSyncingToPending().catch((e) => console.error('resetSyncingToPending 失败:', e));

    // 清理旧 synced 突变
    clearSyncedMutations().catch((e) => console.error('clearSyncedMutations 失败:', e));

    // 初始加载待同步数量
    getPendingCount().then(setPendingCount).catch(() => {});

    // 如果初始在线，尝试同步
    if (navigator.onLine) {
      triggerSync();
    }
  }, [triggerSync]);

  // ---- 定期刷新待同步数量 ----
  useEffect(() => {
    const interval = setInterval(() => {
      getPendingCount()
        .then(setPendingCount)
        .catch(() => {});
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  // ---- 监听 online/offline 事件 ----
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      triggerSync();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [triggerSync]);

  // ---- 监听页面可见性变化（30s 防抖） ----
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        const now = Date.now();
        if (now - lastSyncTimeRef.current > 30000) {
          triggerSync();
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [triggerSync]);

  return {
    isOnline,
    pendingCount,
    isSyncing,
    lastSyncResult,
    forceSync,
  };
}
