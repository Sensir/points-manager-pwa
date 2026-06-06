/** 用户 ID */
export type UserId = 'wang_sicheng' | 'wang_siyuan';

/** 用户显示名映射 */
export const USER_LABELS: Record<UserId, string> = {
  wang_sicheng: '王思丞',
  wang_siyuan: '王思媛',
};

/** 积分来源 */
export type PointSource = 'quiz' | 'exam' | 'praise' | 'redeem' | 'manual' | 'migration';

/** 来源标签映射 */
export const SOURCE_LABELS: Record<PointSource, string> = {
  quiz: '答题',
  exam: '考试',
  praise: '表扬',
  redeem: '兑换',
  manual: '手动',
  migration: '迁移',
};

/** 积分交易记录 */
export interface PointsTransaction {
  id: number;
  user_id: UserId;
  amount: number;
  source: PointSource;
  source_label: string | null;
  reason: string | null;
  related_id: string | null;
  created_at: string;
  created_by: string;
  reversed_from: number | null;
}

/** 交易查询结果 */
export interface TransactionQueryResult {
  rows: PointsTransaction[];
  total: number;
}

/** 登记类型 */
export type EntryType = 'earn' | 'deduct';

/** 快捷模板 */
export interface QuickTemplate {
  label: string;
  type: EntryType;
  amount: number;
  source: PointSource;
  reason: string;
}

/** 快捷模板列表 */
export const QUICK_TEMPLATES: QuickTemplate[] = [
  { label: '考试优秀 +50', type: 'earn', amount: 50, source: 'exam', reason: '考试优秀' },
  { label: '老师表扬 +20', type: 'earn', amount: 20, source: 'praise', reason: '老师表扬' },
  { label: '兑换奖励', type: 'deduct', amount: 0, source: 'redeem', reason: '' },
  { label: '其他', type: 'earn', amount: 0, source: 'manual', reason: '' },
];
