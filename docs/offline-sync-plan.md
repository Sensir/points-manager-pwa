# points-pwa 离线写入 + 后台同步 实现方案

> 版本: 1.0 | 日期: 2026-06-06 | 作者: offline-planner

---

## 目录

1. [总体架构设计](#1-总体架构设计)
2. [IndexedDB Schema](#2-indexeddb-schema)
3. [数据流图 (Mermaid)](#3-数据流图)
4. [同步算法](#4-同步算法)
5. [文件变更清单](#5-文件变更清单)
6. [UI 变更规格](#6-ui-变更规格)
7. [边界情况与容错](#7-边界情况与容错)
8. [测试方案](#8-测试方案)
9. [关键决策说明](#9-关键决策说明)

---

## 1. 总体架构设计

### 1.1 核心原则

- **服务器是唯一事实来源**: 所有离线修改最终必须同步到服务器
- **投影余额**: 离线期间显示的余额 = 服务器最后已知余额 + 本地待同步修改
- **乐观排队**: 离线操作立即写入本地突变队列，不等待服务器响应
- **顺序回放**: 恢复在线后按时间顺序逐个推送本地突变
- **零后端修改**: 所有逻辑在客户端完成，不修改 vite.config.ts / db.js / api-plugin.js

### 1.2 架构分层

```
┌─────────────────────────────────────────────────────────┐
│                    React UI 层                            │
│  Dashboard.tsx, TransactionList.tsx, App.tsx              │
│  通过 useOnlineStatus() 感知在线/离线状态                   │
└──────────────┬──────────────────────┬────────────────────┘
               │                      │
     ┌─────────▼──────┐      ┌───────▼──────────┐
     │  Online Path   │      │  Offline Path    │
     │  fetch("/api") │      │  IndexedDB CRUD  │
     └─────────┬──────┘      └───────┬──────────┘
               │                      │
     ┌─────────▼──────────────────────▼──────────┐
     │              Bridge 层                      │
     │  src/offline/db.ts    (IndexedDB 封装)      │
     │  src/offline/sync.ts  (同步引擎)             │
     │  src/offline/useOnlineStatus.ts (Hook)      │
     └──────────────────────┬─────────────────────┘
                            │
                    ┌───────▼───────┐
                    │   IndexedDB    │
                    │  points-offline│
                    │   Database     │
                    └───────────────┘
```

### 1.3 运行时状态机

```
        ┌──────────┐
        │  ONLINE   │──── 每次 render ────► 尝试 syncQueue()
        └─────┬─────┘
              │ navigator.onLine === false
              ▼
        ┌──────────┐
        │  OFFLINE  │──── 读写 IndexedDB ────► 本地队列增长
        └─────┬─────┘
              │ navigator.onLine === true
              ▼
        ┌──────────┐
        │  SYNCING  │──── 逐个推送 ────► 刷新缓存
        └─────┬─────┘
              │  同步完成              ▼
              └─────────────► ┌──────────┐
                              │  ONLINE   │
                              └──────────┘
```

---

## 2. IndexedDB Schema

### 2.1 数据库信息

| 属性 | 值 |
|------|------|
| 数据库名称 | `points-offline` |
| 版本 | `1` |
| 升级策略 | `onupgradeneeded` 中建 store，版本号递增迁移 |

### 2.2 Object Stores

#### Store 1: `balance`

存储每个用户最近一次成功拉取的服务器余额快照。

| 字段 | 类型 | 说明 |
|------|------|------|
| `user_id` (keyPath) | `string` | `wang_sicheng` 或 `wang_siyuan` |
| `balance` | `number` | 服务器端余额（整数） |
| `updated_at` | `string` | ISO 时间戳，用于判断缓存新鲜度 |

```typescript
// TypeScript 类型
interface CachedBalance {
  user_id: string;
  balance: number;
  updated_at: string;
}
```

#### Store 2: `transactions`

缓存服务器端交易记录的本地副本。

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` (keyPath) | `number` | 与服务器 id 一致 |
| `user_id` | `string` | |
| `amount` | `number` | |
| `source` | `string` | |
| `source_label` | `string \| null` | |
| `reason` | `string \| null` | |
| `related_id` | `string \| null` | |
| `created_at` | `string` | |
| `created_by` | `string` | |
| `reversed_from` | `number \| null` | |
| `cached_at` | `string` | 写入 IndexedDB 的时间 |

**索引**:
- `by_user_id`: 索引 `user_id`，用于按用户筛选
- `by_created_at`: 索引 `created_at`，用于按时间排序

```typescript
interface CachedTransaction extends PointsTransaction {
  cached_at: string;
}
```

#### Store 3: `mutations`

离线期间产生的待同步操作。

| 字段 | 类型 | 说明 |
|------|------|------|
| `local_id` (keyPath, autoIncrement) | `number` | 本地自增 ID，确保顺序 |
| `type` | `'earn' \| 'deduct' \| 'reverse'` | 操作类型 |
| `payload` | `EarnPayload \| DeductPayload \| ReversePayload` | 请求体（JSON 可序列化） |
| `status` | `'pending' \| 'syncing' \| 'synced' \| 'failed'` | 同步状态 |
| `server_id` | `number \| null` | 同步成功后服务器返回的 transaction id |
| `error` | `string \| null` | 失败原因 |
| `created_at` | `string` | 本地创建时间 |
| `synced_at` | `string \| null` | 同步成功时间 |
| `retry_count` | `number` | 已重试次数 |

**索引**:
- `by_status`: 索引 `status`，快速查询 pending/failed
- `by_created_at`: 索引 `created_at`，保证 FIFO 顺序

```typescript
type MutationType = 'earn' | 'deduct' | 'reverse';

interface EarnPayload {
  user_id: string;
  amount: number;
  source: string;
  source_label?: string;
  reason?: string;
  related_id?: string;
}

interface DeductPayload {
  user_id: string;
  amount: number;
  source: string;
  source_label?: string;
  reason?: string;
}

interface ReversePayload {
  transaction_id: number;  // 服务器端 transaction id
  reason?: string;
}

interface OfflineMutation {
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
```

### 2.3 数据库初始化代码结构

```typescript
// src/offline/db.ts
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('points-offline', 1);

    request.onupgradeneeded = (event) => {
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
}
```

---

## 3. 数据流图

### 3.1 在线模式：读操作

```mermaid
sequenceDiagram
    participant UI as Dashboard.tsx
    participant Bridge as Bridge (内联逻辑)
    participant API as /api/points
    participant IDB as IndexedDB

    Note over UI: online === true

    UI->>API: GET /api/points/balance?user_id=wang_sicheng
    API-->>UI: { balance: 7100 }
    UI->>Bridge: 渲染余额 7100
    Bridge->>IDB: put('balance', { user_id, balance, updated_at })
    Note over IDB: 后台静默缓存
```

### 3.2 在线模式：写操作

```mermaid
sequenceDiagram
    participant UI as Dashboard.tsx
    participant Sync as sync.ts
    participant API as /api/points
    participant IDB as IndexedDB

    Note over UI: online === true

    UI->>Sync: syncQueue() — 先检查待同步
    Sync->>IDB: getAll('mutations', by_status='pending')
    IDB-->>Sync: [] — 无待同步

    UI->>API: POST /api/points/earn { user_id, amount, ... }
    API-->>UI: { ok: true, transaction: {...} }
    UI->>IDB: put('transactions', mergedRows)
    Note over UI: 刷新余额显示
```

### 3.3 离线模式：读操作

```mermaid
sequenceDiagram
    participant UI as Dashboard.tsx
    participant DBCache as IndexedDB (balance+transactions)
    participant DBMut as IndexedDB (mutations)

    Note over UI: online === false

    UI->>DBCache: get('balance', 'wang_sicheng')
    DBCache-->>UI: { balance: 7000, updated_at: '...' }

    UI->>DBMut: getAll('mutations', by_status='pending', user_id='wang_sicheng')
    DBMut-->>UI: [{ type: 'earn', amount: 50 }, { type: 'deduct', amount: 30 }]

    Note over UI: projectedBalance = 7000 + 50 - 30 = 7020
    UI-->>UI: 显示"余额 7020 + 离线角标"
```

### 3.4 离线模式：写操作

```mermaid
sequenceDiagram
    participant UI as Dashboard.tsx
    participant DBMut as IndexedDB (mutations)
    participant Hook as useOnlineStatus

    Note over UI: online === false

    UI->>UI: 用户点击"加分 +50"
    UI->>DBMut: add('mutations', { type: 'earn', status: 'pending', payload: {...} })
    DBMut-->>UI: local_id = 3

    UI->>UI: Snackbar "已加入离线队列 (3 条待同步)"
    Hook-->>UI: pendingCount = 3
```

### 3.5 离线到在线切换：同步

```mermaid
sequenceDiagram
    participant Event as window 'online' 事件
    participant Sync as sync.ts
    participant IDB as IndexedDB
    participant API as /api/points

    Event->>Sync: onOnline() 触发

    Sync->>IDB: getAll('mutations', by_status='pending', order=created_at ASC)
    IDB-->>Sync: [{ local_id: 1, type: 'earn', payload: {...} }, { local_id: 2, type: 'deduct', payload: {...} }]

    loop 逐个推送
        Sync->>IDB: put('mutations', { local_id, status: 'syncing' })

        alt type === 'earn'
            Sync->>API: POST /api/points/earn payload
            API-->>Sync: { ok: true, transaction: { id: 42, ... } }
            Sync->>IDB: put('mutations', { local_id, status: 'synced', server_id: 42, synced_at })
        else type === 'deduct'
            Sync->>API: POST /api/points/deduct payload
            API-->>Sync: { ok: false, error: '积分不足' }
            Sync->>IDB: put('mutations', { local_id, status: 'failed', error: '积分不足', retry_count++ })
        end
    end

    Note over Sync: 同步完成后刷新缓存
    Sync->>Sync: refreshCache() — 重新拉取 balance + transactions
```

---

## 4. 同步算法

### 4.1 核心伪代码

```
// sync.ts — 同步引擎

function syncQueue():
  if (!navigator.onLine) return

  const mutations = await idb.getAll('mutations', 'pending', ordered by created_at ASC)

  if (mutations.length === 0) return

  for each mutation in mutations:
    // 1. 标记为 syncing
    await idb.update(mutation, { status: 'syncing' })

    // 2. 按类型推送到服务器
    try:
      response = await pushMutation(mutation)
      if response.ok:
        await idb.update(mutation, {
          status: 'synced',
          server_id: response.transaction.id,
          synced_at: now(),
        })
      else:
        await idb.update(mutation, {
          status: 'failed',
          error: response.error,
          retry_count: mutation.retry_count + 1,
        })
    catch (networkError):
      // 网络又断了 — 回退 status 为 pending，退出循环
      await idb.update(mutation, { status: 'pending' })
      break

  // 3. 同步完成后刷新数据缓存
  await refreshCache()

function pushMutation(mutation):
  switch mutation.type:
    case 'earn':
      return fetch('/api/points/earn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mutation.payload),
      }).then(r => r.json())

    case 'deduct':
      return fetch('/api/points/deduct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mutation.payload),
      }).then(r => r.json())

    case 'reverse':
      return fetch(`/api/points/reverse/${mutation.payload.transaction_id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: mutation.payload.reason }),
      }).then(r => r.json())

function refreshCache():
  // 并行拉取最新余额和交易记录
  const [balanceSicheng, balanceSiyuan, transactions] = await Promise.all([
    fetch('/api/points/balance?user_id=wang_sicheng').then(r => r.json()),
    fetch('/api/points/balance?user_id=wang_siyuan').then(r => r.json()),
    fetch('/api/points/transactions?limit=50').then(r => r.json()),
  ])

  // 写入 IndexedDB
  await idb.put('balance', { user_id: 'wang_sicheng', balance: balanceSicheng.balance, updated_at: now() })
  await idb.put('balance', { user_id: 'wang_siyuan', balance: balanceSiyuan.balance, updated_at: now() })

  // 合并新交易记录（保留旧缓存 + 用服务器数据覆盖）
  const tx = idb.transaction('transactions', 'readwrite')
  for each txn in transactions.rows:
    tx.store.put({ ...txn, cached_at: now() })
  await tx.done
```

### 4.2 同步触发条件

| 触发器 | 说明 | 防抖策略 |
|--------|------|----------|
| `window.online` 事件 | 从离线恢复在线时立即触发 | 无防抖，最快响应 |
| `visibilitychange` (visible) | App 从后台切回前台时 | 上次同步 30 秒内跳过 |
| 用户主动操作时 | 提交表单前 / 切换用户时 | 每次最多一个进行中的同步 |

### 4.3 防重复同步（幂等锁）

```typescript
let syncInProgress = false;

async function syncQueue(): Promise<void> {
  if (syncInProgress) return;
  if (!navigator.onLine) return;

  syncInProgress = true;
  try {
    // ... 实际同步逻辑
  } finally {
    syncInProgress = false;
  }
}
```

### 4.4 推送顺序保证

- mutations store 使用 `autoIncrement` 的 `local_id` 作为 keyPath
- 按 `created_at` 索引升序读取 pending mutations
- 严格按此顺序推送 — 因为后续 deduct 可能依赖前面 earn 的余额
- **始终使用 `readonly` 事务读取 + `readwrite` 事务逐个更新**

---

## 5. 文件变更清单

### 5.1 新建文件

#### `src/offline/db.ts` — IndexedDB 封装层

**导出函数**:

| 函数 | 签名 | 说明 |
|------|------|------|
| `openDB` | `() => Promise<IDBDatabase>` | 打开/创建数据库，自动升级 schema |
| `getCachedBalance` | `(userId: string) => Promise<CachedBalance \| undefined>` | 读取缓存余额 |
| `putCachedBalance` | `(data: CachedBalance) => Promise<void>` | 写入缓存余额 |
| `getCachedTransactions` | `(filters?: { userId?: string; limit?: number }) => Promise<CachedTransaction[]>` | 读取缓存交易记录 |
| `putCachedTransactions` | `(rows: PointsTransaction[]) => Promise<void>` | 批量写入缓存交易记录（upsert） |
| `addMutation` | `(mutation: Omit<OfflineMutation, 'local_id' \| 'status' \| 'server_id' \| 'error' \| 'synced_at' \| 'retry_count'>) => Promise<number>` | 添加离线突变，返回 local_id |
| `getPendingMutations` | `() => Promise<OfflineMutation[]>` | 按 created_at 升序获取所有 pending 突变 |
| `getPendingCount` | `() => Promise<number>` | 获取待同步数量 |
| `updateMutation` | `(local_id: number, updates: Partial<OfflineMutation>) => Promise<void>` | 更新突变状态 |
| `getFailedMutations` | `() => Promise<OfflineMutation[]>` | 获取失败的突变（用于 UI 展示） |
| `clearSyncedMutations` | `() => Promise<void>` | 清理所有已同步的突变（可选，保持存储整洁） |

**关键实现细节**:
- 所有操作使用 `async/await` + Promise 封装 IDBRequest
- 事务遵循"读操作用 readonly，写操作用 readwrite"原则
- 错误统一捕获并转换为有意义的 TypeScript 错误

#### `src/offline/sync.ts` — 同步引擎

**导出函数**:

| 函数 | 签名 | 说明 |
|------|------|------|
| `syncQueue` | `() => Promise<SyncResult>` | 同步所有 pending mutations，返回结果汇总 |
| `refreshCache` | `() => Promise<void>` | 从服务器重新拉取 balance + transactions 到 IndexedDB |
| `getProjectedBalance` | `(userId: string) => Promise<number>` | 计算投影余额：缓存余额 + pending earn - pending deduct |

**类型定义**:

```typescript
interface SyncResult {
  total: number;       // 待同步总数
  synced: number;      // 成功同步数
  failed: number;      // 失败数
  errors: string[];    // 错误详情列表
}
```

#### `src/offline/useOnlineStatus.ts` — 在线状态 Hook

**导出**:

```typescript
function useOnlineStatus(): {
  isOnline: boolean;
  pendingCount: number;
  isSyncing: boolean;
  lastSyncResult: SyncResult | null;
  forceSync: () => Promise<void>;
}
```

**实现要点**:
- 监听 `window.online` / `window.offline` 事件
- 监听 `document.visibilitychange` 事件
- 在线状态变化时自动触发 `syncQueue()`
- 定期更新 `pendingCount`（从 IndexedDB 读取）
- 使用 `useSyncExternalStore` 或 `useState` + `useEffect` 管理状态

#### `src/offline/types.ts` — 离线模块类型定义

```typescript
// 包含本文档第 2 节定义的所有类型:
// CachedBalance, CachedTransaction, OfflineMutation,
// MutationType, EarnPayload, DeductPayload, ReversePayload, SyncResult
```

### 5.2 修改文件

#### `src/App.tsx` — 根组件

**变更**:

1. 引入 `useOnlineStatus` hook
2. 创建 React Context 提供在线状态给所有子组件:
   ```typescript
   const OnlineContext = React.createContext<OnlineContextValue>({
     isOnline: true,
     pendingCount: 0,
     isSyncing: false,
   });
   ```
3. 在组件顶层渲染离线状态栏（见 UI 规格）

```typescript
// 修改后结构
const App: React.FC = () => {
  const { isOnline, pendingCount, isSyncing, forceSync } = useOnlineStatus();
  // ... 现有状态 ...

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <OnlineStatusContext.Provider value={{ isOnline, pendingCount, isSyncing, forceSync }}>
        {/* 离线状态栏 */}
        {!isOnline && <OfflineBanner pendingCount={pendingCount} />}
        {isSyncing && <SyncingBanner />}
        {/* 现有内容 */}
        <div className="min-h-screen">
          {view === 'dashboard' && <Dashboard ... />}
          {view === 'transactions' && <TransactionList ... />}
        </div>
      </OnlineStatusContext.Provider>
    </ThemeProvider>
  );
};
```

#### `src/components/Dashboard.tsx` — Dashboard

**变更**:

1. `loadBalance()` 函数改为离线感知:
   ```typescript
   const loadBalance = useCallback(async () => {
     if (isOnline) {
       // 在线：正常 fetch + 缓存到 IndexedDB
       try {
         const resp = await fetch(`${API_BASE}/balance?user_id=${currentUser}`);
         const data = await resp.json();
         setBalance(data.balance ?? 0);
         // 后台缓存
         putCachedBalance({ user_id: currentUser, balance: data.balance, updated_at: new Date().toISOString() });
       } catch (e) {
         console.error('加载余额失败:', e);
       }
     } else {
       // 离线：使用投影余额
       const projected = await getProjectedBalance(currentUser);
       setBalance(projected);
     }
   }, [currentUser, isOnline]);
   ```

2. `handleSubmit()` 函数离线感知:
   ```typescript
   const handleSubmit = useCallback(async () => {
     // ... 参数验证相同 ...

     setSubmitting(true);

     if (!isOnline) {
       // 离线：写入 IndexedDB mutations
       await addMutation({
         type: entryType,
         payload: { user_id: currentUser, amount: amt, source, source_label: SOURCE_LABELS[source], reason: reason || undefined },
         created_at: new Date().toISOString(),
       });
       const count = await getPendingCount();
       setSnackbar({ open: true, message: `已加入离线队列（${count} 条待同步）`, severity: 'success' });
       setAmount('');
       setReason('');
       setSubmitting(false);
       onRefresh();
       return;
     }

     // 在线：原有逻辑（但成功后也更新缓存）
     // ... 原有 handleSubmit 逻辑 ...
   }, [amount, entryType, currentUser, source, reason, onRefresh, loadBalanceTotal, isOnline]);
   ```

3. 添加离线徽章：
   - 在余额卡片右上角显示 `pendingCount > 0` 时的待同步数量
   - 余额卡片文案改为"离线估算余额"（离线时）

#### `src/components/TransactionList.tsx` — TransactionList

**变更**:

1. `loadTransactions()` 函数离线感知:
   ```typescript
   const loadTransactions = useCallback(async () => {
     setLoading(true);
     if (isOnline) {
       // 在线：fetch + 缓存
       const data = await fetchFromAPI();
       setTransactions(data.rows);
       setTotal(data.total);
       putCachedTransactions(data.rows); // 后台缓存
     } else {
       // 离线：从 IndexedDB 读取缓存
       const cached = await getCachedTransactions({
         userId: filterUser || undefined,
         limit: PAGE_SIZE,
       });
       setTransactions(cached);
       setTotal(cached.length);
     }
     setLoading(false);
   }, [isOnline, filterUser, filterSource, filterDateFrom, filterDateTo, page]);
   ```

2. `handleReverse()` 函数离线感知:
   ```typescript
   const handleReverse = useCallback(async () => {
     if (!reverseTarget) return;

     if (!isOnline) {
       await addMutation({
         type: 'reverse',
         payload: { transaction_id: reverseTarget.id, reason: reverseReason || undefined },
         created_at: new Date().toISOString(),
       });
       setSnackbar({ open: true, message: '冲正已加入离线队列', severity: 'success' });
       setReverseTarget(null);
       setReverseReason('');
       return;
     }
     // ... 原有在线逻辑 ...
   }, [isOnline, reverseTarget, reverseReason]);
   ```

3. 离线状态下禁用冲正按钮（仅对在线记录，因为需要 server id），或保留但提示"将在恢复连线后执行"

#### `public/sw.js` — Service Worker

**变更（可选但推荐）**:

添加 IndexedDB 状态查询消息通道，允许主线程从 SW 获取同步状态。可选的 Periodic Background Sync 注册：

```javascript
// 在 activate 事件中添加
self.addEventListener('activate', (e) => {
  // ... 现有缓存清理 ...
  
  // 可选：注册 periodic-sync（需要 Chrome + installed PWA）
  if ('periodicSync' in self.registration) {
    // periodicSync 需在 main thread register，此处仅日志
    console.log('[SW] Periodic Sync supported');
  }
});

// 消息通道：主线程可以 ping SW 获取 IndexedDB 状态
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'CHECK_SYNC_STATUS') {
    // 返回当前已知状态（可在 SW 中维护简单的计数器）
    event.ports[0].postMessage({ synchronized: true });
  }
});
```

> **注意**: Periodic Background Sync 仅在 installed PWA (添加到主屏幕) + Chrome 上可用，且触发间隔由浏览器控制（通常不小于 12 小时）。对本文档场景实用性有限，列为可选特性。

### 5.3 无需修改的文件

| 文件 | 原因 |
|------|------|
| `vite.config.ts` | 无后端修改，API 路由不变 |
| `db.js` | 无后端修改 |
| `api-plugin.js` | 无后端修改 |
| `src/types.ts` | 不变，离线类型定义在 `src/offline/types.ts` |
| `src/main.tsx` | 不变 |
| `src/index.css` | 不变（离线 UI 样式可内联） |
| `package.json` | 无新依赖（纯 IndexedDB API） |

---

## 6. UI 变更规格

### 6.1 离线状态栏

始终位于页面顶部，根据状态显示不同内容:

#### 在线 / 无待同步
不可见（不渲染任何内容）

#### 离线 / 有待同步
```
┌──────────────────────────────────────────────────────┐
│ ⚠️ 离线模式 · 待同步 3 条 │  操作仍可继续            │
└──────────────────────────────────────────────────────┘
```
- 背景色: `#f59e0b` (warning orange)
- 文字色: `white`
- 右侧显示待同步数量 Chip
- 高度: 32px

#### 在线 / 正在同步
```
┌──────────────────────────────────────────────────────┐
│ 🔄 正在同步...  (1/3)                                 │
└──────────────────────────────────────────────────────┘
```
- 背景色: `#3b82f6` (info blue)
- 包含进度指示（已同步数 / 总数）
- 同步完成后淡出（300ms transition）

#### 同步失败
```
┌──────────────────────────────────────────────────────┐
│ ❌ 同步失败 (1 条) │ 查看详情 │ 重试                   │
└──────────────────────────────────────────────────────┘
```
- 背景色: `#ef4444` (error red)
- "查看详情" 按钮展开失败突变列表
- "重试" 按钮手动触发同步

### 6.2 Dashboard 余额卡片

| 状态 | 卡片标题 | 数值展示 | 额外元素 |
|------|---------|---------|---------|
| 在线 | "当前积分" | `7,100` | 无 |
| 离线（无 pending） | "缓存积分" | `7,100`（最后缓存值） | 小字 "最后更新: 2 分钟前" |
| 离线（有 pending） | "离线估算积分" | `7,120`（投影值） | 右上角 Badge: "+3"，点击展开 pending 列表 |

### 6.3 Dashboard 提交按钮

| 状态 | 按钮行为 |
|------|---------|
| 在线 | 正常提交（现有行为） |
| 离线 | 提交后 Snackbar 显示"已加入离线队列（N 条待同步）"，不清空表单可继续操作 |

### 6.4 TransactionList

| 状态 | 数据来源 | 分页行为 |
|------|---------|---------|
| 在线 | API fetch（现有行为） | 正常服务端分页 |
| 离线 | IndexedDB 缓存 | 客户端分页（截取缓存数据），total 显示缓存总数 |

- 离线时冲正按钮可点击，但显示 Tooltip "将在恢复连线后执行"
- 离线时列表顶部显示提示条 "显示缓存数据，可能不包含最新变更"

### 6.5 离线 Snackbar 消息规范

| 操作 | 在线消息 | 离线消息 |
|------|---------|---------|
| 加分 | "加分成功！" | "已加入离线队列（N 条待同步）" grey |
| 扣减 | "扣减成功！" | "已加入离线队列（N 条待同步）" grey |
| 冲正 | "冲正成功！" | "冲正已加入离线队列" grey |
| 加分成功（同步后） | — | "离线加分已同步" green |

---

## 7. 边界情况与容错

### 7.1 网络波动（Flapping）

**场景**: 用户在 Wi-Fi 边缘，online/offline 快速切换

**处理**:
1. 使用 `syncInProgress` 锁防止并行同步
2. 同步过程中发生 `offline` 事件，立即中断将当前 mutation 状态回退为 `pending`
3. 防抖 `visibilitychange` 触发器：上一次同步 30 秒内的不重复触发
4. `navigator.onLine` 可能不可靠（某些浏览器报告在线但实际无法连接），依赖实际 fetch 失败来判断

### 7.2 离线期间余额不足

**场景**: 用户在离线状态下 deduct，但在恢复连线前，其他设备已通过在线操作消耗了余额

**处理**:
1. 离线时不校验余额（`deductPoints` 的余额检查只在服务端进行）
2. 同步时，服务端返回 `{ ok: false, error: '积分不足' }`
3. 该 mutation 标记为 `failed`，错误信息告知用户
4. 后续 mutations 不受影响（继续推送）

### 7.3 冲正离线交易

**场景**: 用户离线创建一条 earn，然后想冲正它

**问题**: 离线创建的 transaction 没有 server id，无法构造 `/api/points/reverse/:id` 调用

**处理**:
1. 离线创建的 transaction 在本地只有 `local_id`，没有 `server_id`
2. **不允许冲正离线创建的未同步交易**：冲正按钮对无 server id 的记录显示为禁用状态
3. 冲正已有 server id 的记录时正常，mutation type='reverse'，`payload.transaction_id` 使用服务器 ID
4. 冲正同步时机：如果冲正和原始记录都在 pending 中，冲正的 mutation 会排在后面，但因为它没有有效的 server id，需要特殊处理：
   - **方案**: 冲正只允许对已有 `server_id` 的交易（即已同步或在线创建的交易）
   - 对本地 pending 交易，UI 上不显示冲正按钮

### 7.4 服务器端数据已变更

**场景**: 用户在离线期间 earn 操作，但此期间服务器端该用户数据已被删除或修改

**处理**:
1. **没有版本号或 optimistic locking**: 服务器无此能力
2. **简化策略**: 离线操作是增量操作（earn/deduct/reverse），服务器的数据变更不会导致冲突
   - earn: 总是追加新行，无冲突
   - deduct: 只在余额不足时失败，这是预期的
   - reverse: 引用的 transaction 被其他操作冲正时，服务端会返回错误
3. 同步失败时标记为 `failed`，显示给用户

### 7.5 同步过程中刷新页面

**场景**: 用户在同步过程中关闭/刷新页面

**处理**:
1. 在更新 mutation 为 `synced` 状态之前，mutation 始终是 `pending` 或 `syncing`
2. 如果同步过程中页面关闭，重新打开后所有 `syncing` 状态的 mutations 将被视为 `pending`：
   ```typescript
   // db.ts 初始化时
   export async function resetSyncingToPending(): Promise<void> {
     const db = await openDB();
     const tx = db.transaction('mutations', 'readwrite');
     const store = tx.objectStore('mutations');
     const index = store.index('by_status');
     const syncingMutations = await promisifyRequest(index.getAll('syncing'));
     for (const m of syncingMutations) {
       store.put({ ...m, status: 'pending' });
     }
     await tx.done;
   }
   ```
3. 应用初始化时调用 `resetSyncingToPending()`

### 7.6 双重同步

**场景**: `syncQueue()` 被并行调用两次

**处理**:
1. `syncInProgress` 锁防止并行执行
2. 每次同步从 IndexedDB 重新读取 mutations，而非内存缓存
3. 已标记 `synced` 的 mutation 不会被重复推送

### 7.7 IndexedDB 空间不足

**场景**: 设备存储空间不足

**处理**:
1. 每次向 `addMutation` 写入时，捕获 `QuotaExceededError`
2. 提示用户 "存储空间不足，请清理后重试"
3. `clearSyncedMutations()` 定期清理已同步的突变条目（保留最近 7 天的 synced mutations）
4. 缓存交易记录限制最多 200 条

### 7.8 浏览器不支持 IndexedDB

**场景**: 极老的浏览器或隐私模式

**处理**:
1. 在 `openDB()` 中捕获错误
2. 设置 `indexedDBAvailable = false` 标志
3. 所有离线功能优雅降级为"仅在线模式"
4. 不显示离线状态栏

---

## 8. 测试方案

### 8.1 手动测试清单

| # | 测试场景 | 步骤 | 预期结果 |
|---|---------|------|---------|
| T1 | 离线读余额 | 1. 在线状态下访问 Dashboard 2. 切换到飞行模式 3. 刷新页面 | 显示缓存余额，带"离线模式"横幅 |
| T2 | 离线加分 | 1. 在离线模式下点击加分 2. 填写表单并提交 | Snackbar "已加入离线队列"，余额显示投影值 |
| T3 | 离线扣减 | 1. 在离线模式下点击扣减 2. 提交 | Snackbar "已加入离线队列"，余额扣除投影值 |
| T4 | 恢复在线同步 | 1. 离线做 2-3 个操作 2. 关闭飞行模式 | 自动同步，横幅显示进度，完成后刷新数据 |
| T5 | 同步冲突 | 1. 离线 deduct 大额 2. 服务器端余额被其他操作消耗 3. 恢复在线 | 该 mutation 标记为 failed，显示错误信息，其余正常同步 |
| T6 | 网络波动 | 1. 同步过程中快速开关飞行模式 | 同步中断但不丢失数据，再次在线后继续 |
| T7 | 双重同步 | 1. 快速连续恢复在线 2 次 | 只执行一次同步（通过 syncInProgress 锁） |
| T8 | 冲正离线 | 1. 离线查看已有交易 2. 点击冲正按钮 | 冲正加入队列，恢复在线后正确执行 |
| T9 | 冷启动离线 | 1. 清除所有缓存 2. 首次访问即在离线状态 | 显示"无缓存数据"空状态，操作仍可排队 |
| T10 | 持久化 | 1. 离线操作后完全关闭浏览器 2. 重新打开（离线） | pending mutations 仍存在，余额显示正确 |

### 8.2 浏览器 DevTools 测试方法

```
1. Chrome DevTools > Application > Service Workers
   - 勾选 "Offline" 模拟离线
   - 观察 Service Worker fetch 事件

2. Chrome DevTools > Application > IndexedDB
   - 查看 points-offline 数据库
   - 检查 balance, transactions, mutations 三个 store
   - 验证数据正确性

3. Chrome DevTools > Network
   - 节流模式: "Offline"
   - 观察 API 请求失败后是否正确回退到 IndexedDB

4. Lighthouse PWA Audit
   - 验证 "Responds with 200 when offline" 等 PWA 指标
```

### 8.3 自动化测试建议（后续迭代）

```typescript
// 使用 fake-indexeddb 库进行单元测试
// npm install --save-dev fake-indexeddb

describe('db.ts', () => {
  beforeEach(() => {
    // 使用 fake-indexeddb 模拟 IndexedDB
    indexedDB = new IDBFactory();
  });

  it('should add and retrieve pending mutations', async () => {
    await openDB();
    const id = await addMutation({
      type: 'earn',
      payload: { user_id: 'wang_sicheng', amount: 50, source: 'manual' },
      created_at: new Date().toISOString(),
    });
    const pending = await getPendingMutations();
    expect(pending.length).toBe(1);
    expect(pending[0].type).toBe('earn');
  });
});
```

> **注意**: `fake-indexeddb` 是一个测试用 npm 包，可以模拟 IndexedDB。但根据约束"无新依赖"，此自动化测试属于可选后续工作。

---

## 9. 关键决策说明

### 9.1 问题解答汇总

| # | 问题 | 决策 | 理由 |
|---|------|------|------|
| 1 | **IndexedDB Schema 设计** | 3 个 Object Store: balance, transactions, mutations | 分离关注点，每个 store 有独立的 keyPath 和索引 |
| 2 | **同步触发时机** | `online` 事件 + `visibilitychange` 事件 + 防抖 | 最快的恢复速度 + 覆盖后台切回场景，防抖避免抖动 |
| 3 | **冲突解决** | 服务端最终裁决，失败标记 + 用户通知 | 无乐观锁/OCC，简单可靠 |
| 4 | **投影余额** | 缓存余额 + 本地 pending 的 net effect | 最直观反映离线操作影响 |
| 5 | **deduct 离线校验** | 不校验余额，服务端在同步时校验 | 离线校验可能被其他设备操作打破，信任服务端 |
| 6 | **Reverse 离线处理** | 只允许 Reverse 已有 server_id 的交易，离线新建交易不可冲正 | 避免无 server_id 的困境 |
| 7 | **错误恢复** | 逐条重试 + syncing 状态回退为 pending | 不解耦操作顺序，逐条推送保证一致性 |
| 8 | **无新依赖** | 使用原生 IndexedDB API + async/await 封装 | 符合约束要求 |

### 9.2 与现有代码的兼容性

- **不修改任何后端文件**: `db.js`, `api-plugin.js`, `vite.config.ts` 完全不变
- **API 响应格式不变**: 所有 API 返回格式与现有完全一致
- **类型定义兼容**: `src/offline/types.ts` 引用但不修改 `src/types.ts`
- **Service Worker 兼容**: API 请求仍为 Network Only，离线逻辑在应用层处理

### 9.3 性能考量

- **IndexedDB 事务大小**: 批量写入 `putCachedTransactions` 使用单个 `readwrite` 事务
- **缓存数据量限制**: transactions 最多缓存 200 条（最近），超出时删除最旧的
- **synced mutations 清理**: 每周自动清理一次（或在应用启动时），保留最近 7 天数据
- **同步期间不阻塞 UI**: 同步是异步的后台操作

---

## 附录: 完整文件依赖关系

```mermaid
graph TD
    A[src/offline/types.ts] --> B[src/offline/db.ts]
    A --> C[src/offline/sync.ts]
    B --> C
    B --> D[src/offline/useOnlineStatus.ts]
    C --> D
    D --> E[src/App.tsx]
    A --> E
    E --> F[src/components/Dashboard.tsx]
    E --> G[src/components/TransactionList.tsx]
    D --> F
    D --> G
    C --> F
    C --> G

    style A fill:#e3f2fd
    style B fill:#e8f5e9
    style C fill:#fff3e0
    style D fill:#f3e5f5
    style E fill:#fce4ec
    style F fill:#e0f2f1
    style G fill:#e0f2f1
```
