import React, { useState, useEffect, useCallback, useContext } from 'react';
import {
  Box,
  Card,
  CardContent,
  Typography,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  IconButton,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  TextField,
  Button,
  Chip,
  Alert,
  Snackbar,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  Tooltip,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import UndoIcon from '@mui/icons-material/Undo';
import type { PointsTransaction, UserId, PointSource } from '../types';
import { USER_LABELS, SOURCE_LABELS } from '../types';
import { OnlineStatusContext } from '../App';
import type { OnlineStatusContextValue } from '../App';
import { getCachedTransactions, putCachedTransactions, addMutation } from '../offline/db';
import type { CachedTransaction } from '../offline/types';

interface TransactionListProps {
  onBack: () => void;
}

const API_BASE = '/api/points';
const PAGE_SIZE = 20;

/** 格式化时间 */
function formatTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 判断是否在可撤销时间窗口内（24 小时） */
function isReversible(createdAt: string): boolean {
  const now = Date.now();
  const created = new Date(createdAt).getTime();
  return (now - created) < 24 * 60 * 60 * 1000;
}

const TransactionList: React.FC<TransactionListProps> = ({ onBack }) => {
  // 在线状态
  const { isOnline } = useContext<OnlineStatusContextValue>(OnlineStatusContext);

  // 数据
  const [transactions, setTransactions] = useState<PointsTransaction[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  // 筛选
  const [filterUser, setFilterUser] = useState<string>('');
  const [filterSource, setFilterSource] = useState<string>('');
  const [filterDateFrom, setFilterDateFrom] = useState<string>('');
  const [filterDateTo, setFilterDateTo] = useState<string>('');

  // 分页
  const [page, setPage] = useState(0);

  // 冲正弹窗
  const [reverseTarget, setReverseTarget] = useState<PointsTransaction | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // 提示
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' | 'warning' }>({
    open: false, message: '', severity: 'success',
  });

  /** 加载数据 — 在线/离线感知 */
  const loadTransactions = useCallback(async () => {
    setLoading(true);
    try {
      if (isOnline) {
        // ---- 在线：原有 fetch + 后台缓存 ----
        const params = new URLSearchParams();
        if (filterUser) params.set('user_id', filterUser);
        if (filterSource) params.set('source', filterSource);
        if (filterDateFrom) params.set('date_from', filterDateFrom);
        if (filterDateTo) params.set('date_to', filterDateTo);
        params.set('limit', String(PAGE_SIZE));
        params.set('offset', String(page * PAGE_SIZE));

        const resp = await fetch(`${API_BASE}/transactions?${params.toString()}`);
        const data = await resp.json();
        const rows: PointsTransaction[] = data.rows || [];
        setTransactions(rows);
        setTotal(data.total || 0);

        // 后台缓存到 IndexedDB
        if (rows.length > 0) {
          putCachedTransactions(rows).catch(() => {});
        }
      } else {
        // ---- 离线：从 IndexedDB 读取缓存，客户端分页 ----
        const cached = await getCachedTransactions({
          userId: filterUser || undefined,
          limit: 200,
        });

        // 客户端筛选
        let filtered: CachedTransaction[] = cached;
        if (filterSource) {
          filtered = filtered.filter((t) => t.source === filterSource);
        }
        if (filterDateFrom) {
          filtered = filtered.filter((t) => t.created_at >= filterDateFrom);
        }
        if (filterDateTo) {
          const dateToEnd = filterDateTo + 'T23:59:59';
          filtered = filtered.filter((t) => t.created_at <= dateToEnd);
        }

        // 客户端分页
        const start = page * PAGE_SIZE;
        const paged = filtered.slice(start, start + PAGE_SIZE);
        setTransactions(paged);
        setTotal(filtered.length);
      }
    } catch (e) {
      console.error('加载交易记录失败:', e);
    } finally {
      setLoading(false);
    }
  }, [isOnline, filterUser, filterSource, filterDateFrom, filterDateTo, page]);

  useEffect(() => {
    loadTransactions();
  }, [loadTransactions]);

  /** 筛选变更时重置分页 */
  const handleFilterChange = useCallback(() => {
    setPage(0);
  }, []);

  /** 执行冲正 — 在线/离线感知 */
  const handleReverse = useCallback(async () => {
    if (!reverseTarget) return;

    if (!isOnline) {
      // ---- 离线：写入突变队列 ----
      try {
        await addMutation({
          type: 'reverse',
          payload: {
            transaction_id: reverseTarget.id,
            reason: reverseReason || undefined,
          },
          created_at: new Date().toISOString(),
        });
        setSnackbar({ open: true, message: '冲正已加入离线队列', severity: 'warning' });
        setReverseTarget(null);
        setReverseReason('');
      } catch (e) {
        console.error('离线冲正写入失败:', e);
        setSnackbar({
          open: true,
          message: e instanceof Error ? e.message : '离线写入失败',
          severity: 'error',
        });
      }
      return;
    }

    // ---- 在线：原有逻辑 ----
    try {
      const resp = await fetch(`${API_BASE}/reverse/${reverseTarget.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reverseReason || undefined }),
      });
      const data = await resp.json();
      if (data.ok) {
        setSnackbar({ open: true, message: '冲正成功！', severity: 'success' });
        setReverseTarget(null);
        setReverseReason('');
        loadTransactions();
      } else {
        setSnackbar({ open: true, message: data.error || '冲正失败', severity: 'error' });
      }
    } catch (e) {
      setSnackbar({ open: true, message: '网络错误', severity: 'error' });
    }
  }, [isOnline, reverseTarget, reverseReason, loadTransactions]);

  const totalPages = Math.ceil(total / PAGE_SIZE);

  // 已被冲正的记录 ID 集合（被其他记录的 reversed_from 引用的）
  const reversedIds = new Set(
    transactions
      .filter((t) => t.reversed_from !== null)
      .map((t) => t.reversed_from as number)
  );

  return (
    <Box sx={{ maxWidth: 800, mx: 'auto', px: 2, py: 3 }}>
      {/* 标题栏 */}
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 2, gap: 1 }}>
        <IconButton
          onClick={onBack}
          sx={{ color: 'white', bgcolor: 'rgba(255,255,255,0.15)', '&:hover': { bgcolor: 'rgba(255,255,255,0.25)' } }}
        >
          <ArrowBackIcon />
        </IconButton>
        <Typography variant="h5" sx={{ color: 'white', fontWeight: 700 }}>
          📋 变动记录
        </Typography>
      </Box>

      {/* 离线提示条 */}
      {!isOnline && (
        <Alert severity="info" sx={{ mb: 2 }}>
          显示缓存数据，可能不包含最新变更
        </Alert>
      )}

      {/* 筛选区 */}
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'flex-end' }}>
            <FormControl size="small" sx={{ minWidth: 120 }}>
              <InputLabel>用户</InputLabel>
              <Select<string>
                value={filterUser}
                label="用户"
                onChange={(e) => { setFilterUser(e.target.value); handleFilterChange(); }}
              >
                <MenuItem value="">全部</MenuItem>
                <MenuItem value="wang_sicheng">{USER_LABELS.wang_sicheng}</MenuItem>
                <MenuItem value="wang_siyuan">{USER_LABELS.wang_siyuan}</MenuItem>
              </Select>
            </FormControl>

            <FormControl size="small" sx={{ minWidth: 100 }}>
              <InputLabel>来源</InputLabel>
              <Select<string>
                value={filterSource}
                label="来源"
                onChange={(e) => { setFilterSource(e.target.value); handleFilterChange(); }}
              >
                <MenuItem value="">全部</MenuItem>
                {(Object.entries(SOURCE_LABELS) as [PointSource, string][]).map(([k, v]) => (
                  <MenuItem key={k} value={k}>{v}</MenuItem>
                ))}
              </Select>
            </FormControl>

            <TextField
              size="small"
              label="开始日期"
              type="date"
              value={filterDateFrom}
              onChange={(e) => { setFilterDateFrom(e.target.value); handleFilterChange(); }}
              InputLabelProps={{ shrink: true }}
              sx={{ minWidth: 140 }}
            />
            <TextField
              size="small"
              label="结束日期"
              type="date"
              value={filterDateTo}
              onChange={(e) => { setFilterDateTo(e.target.value); handleFilterChange(); }}
              InputLabelProps={{ shrink: true }}
              sx={{ minWidth: 140 }}
            />
          </Box>
        </CardContent>
      </Card>

      {/* 交易列表 */}
      <Card>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell sx={{ fontWeight: 600 }}>时间</TableCell>
                <TableCell sx={{ fontWeight: 600 }}>用户</TableCell>
                <TableCell sx={{ fontWeight: 600 }}>来源</TableCell>
                <TableCell sx={{ fontWeight: 600, textAlign: 'right' }}>金额</TableCell>
                <TableCell sx={{ fontWeight: 600 }}>原因</TableCell>
                <TableCell sx={{ fontWeight: 600, width: 50 }} />
              </TableRow>
            </TableHead>
            <TableBody>
              {transactions.length === 0 && !loading && (
                <TableRow>
                  <TableCell colSpan={6} align="center" sx={{ py: 4, color: 'text.secondary' }}>
                    暂无记录
                  </TableCell>
                </TableRow>
              )}
              {transactions.map((txn) => {
                // 该记录本身是冲正记录
                const isReversedTxn = !!txn.reversed_from;
                // 该记录已被其他冲正记录引用
                const hasBeenReversed = reversedIds.has(txn.id);
                const reversible = !isReversedTxn && !hasBeenReversed && isReversible(txn.created_at) && txn.source !== 'migration';

                return (
                  <TableRow
                    key={txn.id}
                    sx={{
                      opacity: (isReversedTxn || hasBeenReversed) ? 0.5 : 1,
                      textDecoration: (isReversedTxn || hasBeenReversed) ? 'line-through' : 'none',
                    }}
                  >
                    <TableCell sx={{ fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                      {formatTime(txn.created_at)}
                    </TableCell>
                    <TableCell>
                      <Chip
                        label={USER_LABELS[txn.user_id] || txn.user_id}
                        size="small"
                        sx={{ fontSize: '0.75rem' }}
                      />
                    </TableCell>
                    <TableCell>
                      <Chip
                        label={txn.source_label || SOURCE_LABELS[txn.source] || txn.source}
                        size="small"
                        variant="outlined"
                        sx={{ fontSize: '0.75rem' }}
                      />
                    </TableCell>
                    <TableCell
                      sx={{
                        textAlign: 'right',
                        fontWeight: 600,
                        color: txn.amount >= 0 ? 'success.main' : 'error.main',
                        fontSize: '0.9rem',
                      }}
                    >
                      {txn.amount >= 0 ? `+${txn.amount}` : txn.amount}
                    </TableCell>
                    <TableCell sx={{ fontSize: '0.8rem', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {txn.reason || txn.source_label || '-'}
                    </TableCell>
                    <TableCell>
                      {reversible && (
                        <Tooltip
                          title={!isOnline ? '将在恢复连线后执行' : '冲正（撤销）'}
                          arrow
                        >
                          <span>
                            <IconButton
                              size="small"
                              onClick={() => { setReverseTarget(txn); setReverseReason(''); }}
                            >
                              <UndoIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>

        {/* 分页 */}
        {totalPages > 1 && (
          <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 2, py: 2 }}>
            <Button
              size="small"
              disabled={page === 0}
              onClick={() => setPage((p) => p - 1)}
            >
              上一页
            </Button>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {page + 1} / {totalPages}（共 {total} 条）
            </Typography>
            <Button
              size="small"
              disabled={page >= totalPages - 1}
              onClick={() => setPage((p) => p + 1)}
            >
              下一页
            </Button>
          </Box>
        )}
      </Card>

      {/* 冲正确认弹窗 */}
      <Dialog open={!!reverseTarget} onClose={() => setReverseTarget(null)}>
        <DialogTitle>确认冲正</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            将撤销以下记录的影响：
            <br />
            <strong>{reverseTarget?.user_id && USER_LABELS[reverseTarget.user_id]}</strong>
            {' '}—{' '}
            <span style={{ color: (reverseTarget?.amount ?? 0) >= 0 ? '#22c55e' : '#ef4444' }}>
              {(reverseTarget?.amount ?? 0) >= 0 ? `+${reverseTarget?.amount}` : reverseTarget?.amount} 分
            </span>
            <br />
            原因：{reverseTarget?.reason || reverseTarget?.source_label || '-'}
            {!isOnline && (
              <>
                <br />
                <br />
                <em>将在恢复连线后执行</em>
              </>
            )}
          </DialogContentText>
          <TextField
            fullWidth
            size="small"
            label="冲正原因（选填）"
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setReverseTarget(null)}>取消</Button>
          <Button onClick={handleReverse} color="warning" variant="contained">
            确认冲正
          </Button>
        </DialogActions>
      </Dialog>

      {/* 提示 */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={3000}
        onClose={() => setSnackbar((s) => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          severity={snackbar.severity}
          onClose={() => setSnackbar((s) => ({ ...s, open: false }))}
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default TransactionList;
