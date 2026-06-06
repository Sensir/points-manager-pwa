import Database from 'better-sqlite3';
import { join } from 'path';

/** 用户列表 */
const USERS = ['wang_sicheng', 'wang_siyuan'];

/** 初始化积分 */
const INITIAL_POINTS = {
  wang_sicheng: 7100,
  wang_siyuan: 0,
};

let db = null;

/**
 * 获取数据库实例（单例）
 * 首次调用时自动建表 + 迁移初始数据
 */
export function getDb(root) {
  if (db) return db;
  const dbPath = join(root, 'points.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  // 积分流水表
  db.exec(`CREATE TABLE IF NOT EXISTS points_transactions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       TEXT NOT NULL,
    amount        INTEGER NOT NULL,
    source        TEXT NOT NULL,
    source_label  TEXT,
    reason        TEXT,
    related_id    TEXT,
    created_at    TEXT NOT NULL,
    created_by    TEXT NOT NULL DEFAULT 'system',
    reversed_from INTEGER
  )`);

  // 初始数据迁移
  const count = db.prepare('SELECT COUNT(*) as c FROM points_transactions').get();
  if (count.c === 0) {
    const insert = db.prepare(
      'INSERT INTO points_transactions (user_id, amount, source, source_label, reason, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const now = new Date().toISOString();
    const migrateMany = db.transaction(() => {
      insert.run('wang_sicheng', INITIAL_POINTS.wang_sicheng, 'migration', '初始积分', '历史数据迁移', now, 'system');
      insert.run('wang_siyuan', INITIAL_POINTS.wang_siyuan, 'migration', '初始积分', '历史数据迁移', now, 'system');
    });
    migrateMany();
    console.log('[db] 已迁移初始积分: 王思丞 7100 分, 王思媛 0 分');
  }

  return db;
}

// ====== 积分操作 ======

/**
 * 加分：插入正数记录
 * @param {string} root - 项目根目录
 * @param {object} params
 * @param {string} params.user_id
 * @param {number} params.amount - 正数
 * @param {string} params.source - quiz/exam/praise/redeem/manual
 * @param {string} [params.source_label]
 * @param {string} [params.reason]
 * @param {string} [params.related_id]
 * @returns {{ ok: true, transaction: object }} | { ok: false, error: string }
 */
export function earnPoints(root, { user_id, amount, source, source_label, reason, related_id }) {
  if (!USERS.includes(user_id)) {
    return { ok: false, error: `无效用户: ${user_id}` };
  }
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    return { ok: false, error: '金额必须为正整数' };
  }

  const d = getDb(root);
  const result = d.prepare(
    `INSERT INTO points_transactions (user_id, amount, source, source_label, reason, related_id, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(user_id, Math.round(amt), source, source_label || null, reason || null, related_id || null, new Date().toISOString(), 'system');

  const transaction = d.prepare('SELECT * FROM points_transactions WHERE id = ?').get(result.lastInsertRowid);
  return { ok: true, transaction };
}

/**
 * 扣减：插入负数记录
 * @param {string} root
 * @param {object} params
 * @param {string} params.user_id
 * @param {number} params.amount - 正数（内部转负）
 * @param {string} params.source
 * @param {string} [params.source_label]
 * @param {string} [params.reason]
 * @returns {{ ok: true, transaction: object }} | { ok: false, error: string }
 */
export function deductPoints(root, { user_id, amount, source, source_label, reason }) {
  if (!USERS.includes(user_id)) {
    return { ok: false, error: `无效用户: ${user_id}` };
  }
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    return { ok: false, error: '金额必须为正整数' };
  }

  const d = getDb(root);
  // 检查余额是否足够
  const balance = d.prepare('SELECT COALESCE(SUM(amount), 0) as balance FROM points_transactions WHERE user_id = ?').get(user_id);
  if (balance.balance < amt) {
    return { ok: false, error: `积分不足！当前余额 ${balance.balance} 分，需要 ${amt} 分` };
  }

  const result = d.prepare(
    `INSERT INTO points_transactions (user_id, amount, source, source_label, reason, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(user_id, -Math.round(amt), source, source_label || null, reason || null, new Date().toISOString(), 'system');

  const transaction = d.prepare('SELECT * FROM points_transactions WHERE id = ?').get(result.lastInsertRowid);
  return { ok: true, transaction };
}

/**
 * 冲正：查原记录 → 插入反向流水
 * @param {string} root
 * @param {number} id - 要冲正的交易 ID
 * @param {string} [reason] - 冲正原因
 * @returns {{ ok: true, reversed: object }} | { ok: false, error: string }
 */
export function reverseTransaction(root, id, reason) {
  const d = getDb(root);

  // 查找原记录
  const original = d.prepare('SELECT * FROM points_transactions WHERE id = ?').get(id);
  if (!original) {
    return { ok: false, error: `交易记录不存在: ${id}` };
  }
  if (original.reversed_from) {
    return { ok: false, error: '该记录本身是冲正记录，不可再次冲正' };
  }

  // 检查是否已被其他冲正记录引用
  const alreadyReversed = d.prepare('SELECT id FROM points_transactions WHERE reversed_from = ?').get(id);
  if (alreadyReversed) {
    return { ok: false, error: '该记录已被冲正' };
  }

  // 插入反向流水
  const reverseAmount = -original.amount;
  const reverseReason = reason || `冲正 #${id}「${original.reason || original.source_label || ''}」`;

  const txn = d.transaction(() => {
    const result = d.prepare(
      `INSERT INTO points_transactions (user_id, amount, source, source_label, reason, related_id, created_at, created_by, reversed_from)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      original.user_id,
      reverseAmount,
      'manual',
      '冲正',
      reverseReason,
      original.related_id || null,
      new Date().toISOString(),
      'system',
      id
    );
    return d.prepare('SELECT * FROM points_transactions WHERE id = ?').get(result.lastInsertRowid);
  });

  const reversed = txn();
  return { ok: true, reversed };
}

/**
 * 查询余额
 * @param {string} root
 * @param {string} user_id
 * @returns {number}
 */
export function getBalance(root, user_id) {
  const d = getDb(root);
  const row = d.prepare(
    'SELECT COALESCE(SUM(amount), 0) as balance FROM points_transactions WHERE user_id = ?'
  ).get(user_id);
  return row.balance;
}

/**
 * 查询两人总余额
 * @param {string} root
 * @returns {{ wang_sicheng: number, wang_siyuan: number }}
 */
export function getBalanceTotal(root) {
  const d = getDb(root);
  const rows = d.prepare(
    'SELECT user_id, COALESCE(SUM(amount), 0) as balance FROM points_transactions GROUP BY user_id'
  ).all();
  const result = { wang_sicheng: 0, wang_siyuan: 0 };
  for (const row of rows) {
    if (row.user_id in result) {
      result[row.user_id] = row.balance;
    }
  }
  return result;
}

/**
 * 查询交易流水（分页）
 * @param {string} root
 * @param {object} filters
 * @param {string} [filters.user_id]
 * @param {string} [filters.source]
 * @param {number} [filters.limit=50]
 * @param {number} [filters.offset=0]
 * @returns {object[]}
 */
export function getTransactions(root, { user_id, source, date_from, date_to, limit, offset }) {
  const d = getDb(root);
  const conditions = [];
  const params = [];

  if (user_id) {
    conditions.push('user_id = ?');
    params.push(user_id);
  }
  if (source) {
    conditions.push('source = ?');
    params.push(source);
  }
  if (date_from) {
    conditions.push('created_at >= ?');
    params.push(date_from);
  }
  if (date_to) {
    conditions.push('created_at <= ?');
    // 结束日期加一天到 23:59:59
    params.push(date_to + 'T23:59:59.999Z');
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const lim = Math.min(Number(limit) || 50, 200);
  const off = Number(offset) || 0;

  const rows = d.prepare(
    `SELECT * FROM points_transactions ${where} ORDER BY id DESC LIMIT ? OFFSET ?`
  ).all(...params, lim, off);

  // 总数
  const totalRow = d.prepare(
    `SELECT COUNT(*) as total FROM points_transactions ${where}`
  ).get(...params);

  return { rows, total: totalRow.total };
}
