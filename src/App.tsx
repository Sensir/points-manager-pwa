import React, { useState, useCallback } from 'react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dashboard from './components/Dashboard';
import TransactionList from './components/TransactionList';
import type { UserId } from './types';
import type { SyncResult } from './offline/types';
import { useOnlineStatus } from './offline/useOnlineStatus';

const theme = createTheme({
  palette: {
    primary: { main: '#f97316', light: '#fdba74', dark: '#ea580c' },
    secondary: { main: '#8b5cf6', light: '#c4b5fd', dark: '#7c3aed' },
    success: { main: '#22c55e' },
    error: { main: '#ef4444' },
    background: { default: '#f3f4f6', paper: '#ffffff' },
  },
  typography: {
    fontFamily: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    h4: { fontWeight: 700 },
    h5: { fontWeight: 700 },
    h6: { fontWeight: 600 },
  },
  shape: { borderRadius: 16 },
});

type PageView = 'dashboard' | 'transactions';

/** 在线状态 Context 值 */
export interface OnlineStatusContextValue {
  isOnline: boolean;
  pendingCount: number;
  isSyncing: boolean;
  lastSyncResult: SyncResult | null;
  forceSync: () => Promise<void>;
}

/** 在线状态 Context — 供子组件读取在线/离线状态 */
export const OnlineStatusContext = React.createContext<OnlineStatusContextValue>({
  isOnline: true,
  pendingCount: 0,
  isSyncing: false,
  lastSyncResult: null,
  forceSync: async () => {},
});

const App: React.FC = () => {
  const [currentUser, setCurrentUser] = useState<UserId>('wang_sicheng');
  const [view, setView] = useState<PageView>('dashboard');
  const [refreshKey, setRefreshKey] = useState(0);

  /** 数据变更后触发刷新 */
  const triggerRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const { isOnline, pendingCount, isSyncing, lastSyncResult, forceSync } = useOnlineStatus();

  const onlineContextValue: OnlineStatusContextValue = {
    isOnline,
    pendingCount,
    isSyncing,
    lastSyncResult,
    forceSync,
  };

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <OnlineStatusContext.Provider value={onlineContextValue}>
        {/* 离线状态栏 */}
        {!isOnline && (
          <Box
            sx={{
              height: 32,
              bgcolor: '#f59e0b',
              color: 'white',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '0.875rem',
              gap: 1,
              fontWeight: 500,
            }}
          >
            ⚠️ 离线模式{pendingCount > 0 ? ` · 待同步 ${pendingCount} 条` : ''}
          </Box>
        )}

        {/* 同步中状态栏 */}
        {isOnline && isSyncing && (
          <Box
            sx={{
              height: 32,
              bgcolor: '#3b82f6',
              color: 'white',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '0.875rem',
              gap: 1,
              fontWeight: 500,
            }}
          >
            🔄 正在同步...
          </Box>
        )}

        {/* 同步失败状态栏 */}
        {isOnline && !isSyncing && lastSyncResult && lastSyncResult.failed > 0 && (
          <Box
            sx={{
              height: 32,
              bgcolor: '#ef4444',
              color: 'white',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '0.875rem',
              gap: 1,
              fontWeight: 500,
            }}
          >
            ❌ 同步失败 ({lastSyncResult.failed} 条)
            <Button
              size="small"
              variant="text"
              sx={{
                color: 'white',
                minWidth: 'auto',
                textDecoration: 'underline',
                fontSize: '0.8rem',
                '&:hover': { textDecoration: 'underline' },
              }}
              onClick={forceSync}
            >
              重试
            </Button>
          </Box>
        )}

        <div className="min-h-screen">
          {view === 'dashboard' && (
            <Dashboard
              currentUser={currentUser}
              onUserChange={setCurrentUser}
              onRefresh={triggerRefresh}
              refreshKey={refreshKey}
              onGoTransactions={() => setView('transactions')}
            />
          )}
          {view === 'transactions' && (
            <TransactionList
              onBack={() => setView('dashboard')}
            />
          )}
        </div>
      </OnlineStatusContext.Provider>
    </ThemeProvider>
  );
};

export default App;
