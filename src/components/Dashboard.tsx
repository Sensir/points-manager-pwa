import React, { useState, useEffect, useCallback, useContext } from 'react';
import {
  Box,
  Card,
  CardContent,
  Typography,
  ToggleButtonGroup,
  ToggleButton,
  TextField,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  Button,
  Chip,
  Stack,
  IconButton,
  Alert,
  Snackbar,
} from '@mui/material';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';
import type { UserId, EntryType, PointSource } from '../types';
import { USER_LABELS, SOURCE_LABELS, QUICK_TEMPLATES } from '../types';
import { OnlineStatusContext } from '../App';
import type { OnlineStatusContextValue } from '../App';
import { getProjectedBalance } from '../offline/sync';
import { addMutation, getPendingCount, putCachedBalance } from '../offline/db';
import type { EarnPayload, DeductPayload } from '../offline/types';

interface DashboardProps {
  currentUser: UserId;
  onUserChange: (user: UserId) => void;
  onRefresh: () => void;
  refreshKey: number;
  onGoTransactions: () => void;
}

/** API 基地址 */
const API_BASE = '/api/points';

/** 来源选项（不含 migration） */
const SOURCE_OPTIONS: { value: PointSource; label: string }[] = [
  { value: 'quiz', label: '答题' },
  { value: 'exam', label: '考试' },
  { value: 'praise', label: '表扬' },
  { value: 'redeem', label: '兑换' },
  { value: 'manual', label: '手动' },
];

const Dashboard: React.FC<DashboardProps> = ({
  currentUser, onUserChange, onRefresh, refreshKey, onGoTransactions,
}) => {
  // 在线状态
  const { isOnline, pendingCount } = useContext<OnlineStatusContextValue>(OnlineStatusContext);

  // 余额状态
  const [balance, setBalance] = useState<number>(0);
  const [balanceWangSicheng, setBalanceWangSicheng] = useState<number>(0);
  const [balanceWangSiyuan, setBalanceWangSiyuan] = useState<number>(0);

  // 登记表单
  const [entryType, setEntryType] = useState<EntryType>('earn');
  const [amount, setAmount] = useState<string>('');
  const [source, setSource] = useState<PointSource>('manual');
  const [reason, setReason] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  // 提示
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' | 'warning' }>({
    open: false, message: '', severity: 'success',
  });

  /** 加载余额 — 在线/离线感知 */
  const loadBalance = useCallback(async () => {
    if (isOnline) {
      // 在线：正常 fetch + 后台缓存
      try {
        const resp = await fetch(`${API_BASE}/balance?user_id=${currentUser}`);
        const data = await resp.json();
        setBalance(data.balance ?? 0);
        // 后台更新 IndexedDB 缓存
        putCachedBalance({
          user_id: currentUser,
          balance: data.balance ?? 0,
          updated_at: new Date().toISOString(),
        }).catch(() => {});
      } catch (e) {
        console.error('加载余额失败:', e);
        // fetch 失败时回退到缓存
        const projected = await getProjectedBalance(currentUser);
        setBalance(projected);
      }
    } else {
      // 离线：使用投影余额
      const projected = await getProjectedBalance(currentUser);
      setBalance(projected);
    }
  }, [currentUser, isOnline]);

  /** 加载双人余额 */
  const loadBalanceTotal = useCallback(async () => {
    if (!isOnline) return; // 离线时不尝试加载
    try {
      const resp = await fetch(`${API_BASE}/balance-total`);
      const data = await resp.json();
      setBalanceWangSicheng(data.wang_sicheng ?? 0);
      setBalanceWangSiyuan(data.wang_siyuan ?? 0);
    } catch (e) {
      console.error('加载总余额失败:', e);
    }
  }, [isOnline]);

  useEffect(() => {
    loadBalance();
    loadBalanceTotal();
  }, [loadBalance, loadBalanceTotal, refreshKey]);

  /** 提交登记 — 在线/离线感知 */
  const handleSubmit = useCallback(async () => {
    const amt = parseInt(amount, 10);
    if (!Number.isFinite(amt) || amt <= 0) {
      setSnackbar({ open: true, message: '请输入有效的积分数额', severity: 'error' });
      return;
    }

    setSubmitting(true);

    if (!isOnline) {
      // ---- 离线路径：写入 mutations 队列 ----
      try {
        const mutablePayload: EarnPayload | DeductPayload = {
          user_id: currentUser,
          amount: amt,
          source,
          source_label: SOURCE_LABELS[source],
          reason: reason || undefined,
        };

        await addMutation({
          type: entryType,
          payload: mutablePayload,
          created_at: new Date().toISOString(),
        });

        const count = await getPendingCount();
        setSnackbar({
          open: true,
          message: `已加入离线队列（${count} 条待同步）`,
          severity: 'warning',
        });
        setAmount('');
        setReason('');
        onRefresh();
      } catch (e) {
        console.error('离线写入失败:', e);
        setSnackbar({
          open: true,
          message: e instanceof Error ? e.message : '离线写入失败',
          severity: 'error',
        });
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // ---- 在线路径：原有逻辑 + 成功后更新缓存 ----
    try {
      const endpoint = entryType === 'earn' ? `${API_BASE}/earn` : `${API_BASE}/deduct`;
      const body: Record<string, unknown> = {
        user_id: currentUser,
        amount: amt,
        source,
        source_label: SOURCE_LABELS[source],
        reason: reason || undefined,
      };
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await resp.json();

      if (data.ok) {
        setSnackbar({ open: true, message: `${entryType === 'earn' ? '加分' : '扣减'}成功！`, severity: 'success' });
        setAmount('');
        setReason('');
        onRefresh();
        loadBalanceTotal();

        // 成功后更新 IndexedDB 余额缓存
        if (data.transaction) {
          putCachedBalance({
            user_id: currentUser,
            balance: data.transaction.balance ?? (balance + (entryType === 'earn' ? amt : -amt)),
            updated_at: new Date().toISOString(),
          }).catch(() => {});
        }
      } else {
        setSnackbar({ open: true, message: data.error || '操作失败', severity: 'error' });
      }
    } catch (e) {
      setSnackbar({ open: true, message: '网络错误，请重试', severity: 'error' });
    } finally {
      setSubmitting(false);
    }
  }, [amount, entryType, currentUser, source, reason, onRefresh, loadBalanceTotal, isOnline, balance]);

  /** 模板点击 */
  const handleTemplate = useCallback((template: typeof QUICK_TEMPLATES[number]) => {
    setEntryType(template.type);
    setSource(template.source);
    if (template.amount > 0) setAmount(String(template.amount));
    if (template.reason) setReason(template.reason);
  }, []);

  /** 格式化金额显示 */
  const formatBalance = (val: number): string => {
    if (val >= 0) return `+${val.toLocaleString()}`;
    return val.toLocaleString();
  };

  /** 余额卡片标题 */
  const getBalanceTitle = (): string => {
    if (!isOnline) {
      return pendingCount > 0 ? '离线估算积分' : '缓存积分';
    }
    return '当前积分';
  };

  return (
    <Box sx={{ maxWidth: 600, mx: 'auto', px: 2, py: 3 }}>
      {/* 标题栏 */}
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
        <Typography variant="h5" sx={{ color: 'white', fontWeight: 700 }}>
          ⭐ 积分管理中心
        </Typography>
        <IconButton
          onClick={onGoTransactions}
          sx={{ color: 'white', bgcolor: 'rgba(255,255,255,0.15)', '&:hover': { bgcolor: 'rgba(255,255,255,0.25)' } }}
        >
          <ReceiptLongIcon />
        </IconButton>
      </Box>

      {/* 用户切换 */}
      <Card sx={{ mb: 2 }}>
        <CardContent sx={{ pb: '16px !important' }}>
          <Typography variant="subtitle2" sx={{ mb: 1, color: 'text.secondary' }}>当前用户</Typography>
          <ToggleButtonGroup
            value={currentUser}
            exclusive
            onChange={(_e, val) => val && onUserChange(val as UserId)}
            fullWidth
            size="small"
          >
            <ToggleButton value="wang_sicheng" sx={{ py: 1 }}>
              👦 {USER_LABELS.wang_sicheng}（{formatBalance(balanceWangSicheng)}）
            </ToggleButton>
            <ToggleButton value="wang_siyuan" sx={{ py: 1 }}>
              👧 {USER_LABELS.wang_siyuan}（{formatBalance(balanceWangSiyuan)}）
            </ToggleButton>
          </ToggleButtonGroup>
        </CardContent>
      </Card>

      {/* 余额卡片 */}
      <Card
        sx={{
          mb: 2,
          background: isOnline
            ? 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)'
            : 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
          color: 'white',
          position: 'relative',
        }}
      >
        <CardContent sx={{ textAlign: 'center', py: 3 }}>
          <Typography variant="body2" sx={{ opacity: 0.8, mb: 0.5 }}>
            {USER_LABELS[currentUser]} {getBalanceTitle()}
          </Typography>
          <Typography variant="h3" sx={{ fontWeight: 800, letterSpacing: 1 }}>
            {balance.toLocaleString()}
          </Typography>
          {!isOnline && pendingCount > 0 && (
            <Chip
              label={`待同步 ${pendingCount} 条`}
              size="small"
              sx={{
                position: 'absolute',
                top: 8,
                right: 8,
                bgcolor: 'rgba(255,255,255,0.25)',
                color: 'white',
                fontWeight: 600,
                fontSize: '0.7rem',
              }}
            />
          )}
        </CardContent>
      </Card>

      {/* 快捷模板 */}
      <Card sx={{ mb: 2 }}>
        <CardContent sx={{ pb: '12px !important' }}>
          <Typography variant="subtitle2" sx={{ mb: 1, color: 'text.secondary' }}>快捷操作</Typography>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            {QUICK_TEMPLATES.map((tmpl, idx) => (
              <Chip
                key={idx}
                label={tmpl.label}
                onClick={() => handleTemplate(tmpl)}
                color={tmpl.type === 'earn' ? 'success' : 'error'}
                variant="outlined"
                size="small"
                clickable
              />
            ))}
          </Stack>
        </CardContent>
      </Card>

      {/* 手动登记 */}
      <Card>
        <CardContent>
          <Typography variant="subtitle2" sx={{ mb: 2, color: 'text.secondary' }}>手动登记</Typography>

          {/* 类型切换 */}
          <ToggleButtonGroup
            value={entryType}
            exclusive
            onChange={(_e, val) => val && setEntryType(val as EntryType)}
            fullWidth
            size="small"
            sx={{ mb: 2 }}
          >
            <ToggleButton value="earn" sx={{ py: 1 }}>
              <AddIcon fontSize="small" sx={{ mr: 0.5 }} /> 加分
            </ToggleButton>
            <ToggleButton value="deduct" sx={{ py: 1 }}>
              <RemoveIcon fontSize="small" sx={{ mr: 0.5 }} /> 扣减
            </ToggleButton>
          </ToggleButtonGroup>

          {/* 来源 */}
          <FormControl fullWidth size="small" sx={{ mb: 2 }}>
            <InputLabel>来源</InputLabel>
            <Select<PointSource>
              value={source}
              label="来源"
              onChange={(e) => setSource(e.target.value as PointSource)}
            >
              {SOURCE_OPTIONS.map((opt) => (
                <MenuItem key={opt.value} value={opt.value}>{opt.label}</MenuItem>
              ))}
            </Select>
          </FormControl>

          {/* 金额 */}
          <TextField
            fullWidth
            size="small"
            label="积分数额"
            type="number"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            sx={{ mb: 2 }}
            inputProps={{ min: 1, inputMode: 'numeric' }}
          />

          {/* 原因 */}
          <TextField
            fullWidth
            size="small"
            label="原因（选填）"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            multiline
            rows={2}
            sx={{ mb: 2 }}
          />

          {/* 提交 */}
          <Button
            fullWidth
            variant="contained"
            color={entryType === 'earn' ? 'success' : 'error'}
            onClick={handleSubmit}
            disabled={submitting || !amount}
            startIcon={entryType === 'earn' ? <AddIcon /> : <RemoveIcon />}
            sx={{ py: 1.5, fontWeight: 600 }}
          >
            {submitting
              ? '处理中...'
              : entryType === 'earn'
                ? `给 ${USER_LABELS[currentUser]} 加 ${amount || '?'} 分`
                : `从 ${USER_LABELS[currentUser]} 扣 ${amount || '?'} 分`
            }
          </Button>
        </CardContent>
      </Card>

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

export default Dashboard;
