/** 离线模块类型定义 */

import type { PointsTransaction } from '../types';

// ---- Cache Types ----

/** 缓存的用户余额快照 */
export interface CachedBalance {
  user_id: string;
  balance: number;
  updated_at: string;
}

/** 缓存的交易记录（扩展 PointsTransaction） */
export interface CachedTransaction extends PointsTransaction {
  cached_at: string;
}

// ---- Mutation Types ----

/** 离线操作类型 */
export type MutationType = 'earn' | 'deduct' | 'reverse';

/** 加分操作负载 */
export interface EarnPayload {
  user_id: string;
  amount: number;
  source: string;
  source_label?: string;
  reason?: string;
  related_id?: string;
}

/** 扣减操作负载 */
export interface DeductPayload {
  user_id: string;
  amount: number;
  source: string;
  source_label?: string;
  reason?: string;
}

/** 冲正操作负载 */
export interface ReversePayload {
  transaction_id: number;
  reason?: string;
}

/** 离线突变实体 */
export interface OfflineMutation {
  local_id: number;
  type: MutationType;
  payload: EarnPayload | DeductPayload | ReversePayload;
  status: 'pending' | 'syncing' | 'synced' | 'failed';
  server_id: number | null;
  error: string | null;
  created_at: string;
  synced_at: string | null;
  retry_count: number;
}

// ---- Sync Result ----

/** 同步操作结果汇总 */
export interface SyncResult {
  total: number;
  synced: number;
  failed: number;
  errors: string[];
}
