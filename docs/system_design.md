# 积分管理系统（points-manager）系统设计文档

## Part A: 系统设计

---

### 1. 实现方案与框架选型

#### 核心挑战
1. **零独立后端**：与 chinese-quiz/history-quiz 保持一致，使用 Vite 插件 `api-plugin.js` 内嵌 API，无需独立后端进程
2. **多用户积分账本**：设计为基于流水（transactions）的积分系统，余额 = SUM(amount)，天然支持审计追溯
3. **外部系统集成**：两个闯关应用通过 HTTP API 写入积分，需要 CORS 支持和幂等性考虑
4. **冲正机制**：不删除记录，通过 `reversed_from` 生成反向流水实现冲正

#### 框架选型

| 层级 | 选型 | 理由 |
|------|------|------|
| 构建工具 | **Vite 6** | 与现有项目一致，`api-plugin.js` 即基于 Vite middleware |
| 前端框架 | **React 19 + TypeScript** | 与 chinese-quiz 版本对齐 |
| UI 库 | **MUI v6** (Material UI) | 成熟的企业级组件库，Table/Dialog/Snackbar 等开箱即用 |
| 样式 | **Tailwind CSS 3** | 与现有项目一致的 utility-first 方案 |
| 数据库 | **better-sqlite3** | 嵌入式 SQLite，零配置，通过 `db.js` 封装 |
| 内嵌 API | **api-plugin.js**（直接复用） | 从 chinese-quiz 复制，无需修改 |
| 前端状态 | **React useState + useCallback** | 简单页面级状态机，无需引入 Redux/Zustand |
| 路由 | **无第三方路由** | 使用 Page 枚举 + useState 状态机（与 chinese-quiz 一致） |

#### 架构模式
- **前端**：页面状态机模式（Page enum + useState），无第三方路由库
- **后端**：Vite 中间件模式，api-plugin.js 拦截 `/api/*` 请求直接转发到 db.js 函数
- **数据**：单表流水账模式（points_transactions），余额通过聚合计算，不单独存储

---

### 2. 文件列表

```
points-manager/
├── api-plugin.js              # 从 chinese-quiz 直接复制（无需修改）
├── db.js                      # 改编：points_transactions 表 + CRUD 函数
├── vite.config.ts             # Vite 配置 + API 路由定义
├── tsconfig.json              # TypeScript 配置（src）
├── tsconfig.node.json         # TypeScript 配置（vite.config.ts）
├── package.json               # 依赖声明
├── postcss.config.js          # PostCSS 配置
├── tailwind.config.js         # Tailwind 主题配置
├── index.html                 # 入口 HTML
├── src/
│   ├── vite-env.d.ts          # Vite 类型声明
│   ├── main.tsx               # React 入口
│   ├── App.tsx                # 根组件：MUI 主题 + 页面状态机
│   ├── index.css              # 全局样式 + Tailwind 指令
│   ├── types/
│   │   └── index.ts           # 所有类型定义
│   └── components/
│       ├── Layout.tsx          # 顶栏（用户切换 + 标题）
│       ├── Dashboard.tsx       # 首页：余额卡片 + 快捷操作入口
│       ├── TransactionList.tsx # 交易记录列表（分页 + 筛选）
│       └── TransactionDialog.tsx # 手动加减分/兑换弹窗
```

---

### 3. 数据结构与接口

#### 3.1 类型定义 (TypeScript)

```mermaid
classDiagram
    %% ====== 数据模型 ======
    class PointsTransaction {
        +number id
        +string user_id
        +number amount
        +SourceType source
        +string? source_label
        +string? reason
        +string? related_id
        +string created_at
        +string created_by
        +number? reversed_from
    }

    class BalanceInfo {
        +string user_id
        +number balance
        +number total_earned
        +number total_spent
    }

    class TransactionQuery {
        +string? user_id
        +SourceType? source
        +number page
        +number pageSize
    }

    class PaginatedResult~T~ {
        +T[] data
        +number total
        +number page
        +number pageSize
    }

    class EarnRequest {
        +string user_id
        +number amount
        +SourceType source
        +string? source_label
        +string? reason
        +string? related_id
    }

    class ManualAdjustRequest {
        +string user_id
        +number amount
        +SourceType source
        +string reason
    }

    %% ====== 枚举 ======
    class SourceType {
        <<enumeration>>
        quiz
        exam
        praise
        redeem
        manual
        migration
    }

    class PageEnum {
        <<enumeration>>
        DASHBOARD
        TRANSACTIONS
        ADD_POINTS
        DEDUCT_POINTS
    }

    %% ====== 关系 ======
    TransactionQuery --> SourceType : uses
    EarnRequest --> SourceType : uses
    ManualAdjustRequest --> SourceType : uses
    PointsTransaction --> SourceType : uses
    PaginatedResult --> PointsTransaction : contains
```

#### 3.2 数据库操作层 (db.js)

```mermaid
classDiagram
    class Database {
        <<better-sqlite3>>
        +getDb(root) Database
    }

    class PointsDb {
        +getDb(root) Database
        +initTable() void
        +insertTransaction(params) PointsTransaction
        +getBalance(user_id) BalanceInfo
        +queryTransactions(query) PaginatedResult~PointsTransaction~
        +getTransactionById(id) PointsTransaction?
        +reverseTransaction(id, created_by) PointsTransaction
        +getQuickReasons() QuickReason[]
    }

    class QuickReason {
        +string source
        +string label
        +string reason
        +number amount
    }

    Database <|-- PointsDb : extends

    note for PointsDb "所有函数签名与 chinese-quiz db.js 模式一致：
    - getDb(root) 懒加载单例
    - 自动建表
    - WAL 模式 + busy_timeout"
```

#### 3.3 API 路由层 (vite.config.ts)

```mermaid
classDiagram
    class ApiPlugin {
        +configureServer(server) void
        +handleRequest(method, pathname, req, res, routes, root) void
        +readJSON(filepath, fallback) any
        +writeJSON(filepath, data) bool
    }

    class Routes {
        +POST /api/points/earn
        +GET /api/points/balance
        +GET /api/points/transactions
        +POST /api/points/manual
        +POST /api/points/reverse/:id
        +GET /api/points/reasons
    }

    ApiPlugin --> Routes : routes

    note for Routes "所有路由返回格式：
    { ok: boolean, data?: any, error?: string }
    或直接返回业务对象（api-plugin 自动序列化）"
```

---

### 4. 程序调用流程

#### 4.1 闯关应用写入积分 (POST /api/points/earn)

```mermaid
sequenceDiagram
    participant Quiz as chinese-quiz<br/>React App
    participant Vite as Vite Dev Server<br/>(points-manager:8082)
    participant Plugin as api-plugin.js
    participant DB as db.js
    participant SQLite as points.db<br/>(SQLite)

    Quiz->>Vite: POST /api/points/earn<br/>{user_id, amount, source, source_label}
    Vite->>Plugin: middleware拦截 /api/*
    Plugin->>Plugin: 解析body + 匹配路由<br/>Route: POST /api/points/earn
    Plugin->>DB: insertTransaction({user_id, amount, source, ...})
    DB->>SQLite: INSERT INTO points_transactions<br/>(user_id, amount, source, ...)
    SQLite-->>DB: 返回新行 id
    DB-->>Plugin: {ok: true, transaction: {...}}
    Plugin-->>Vite: 200 JSON response
    Vite-->>Quiz: {ok: true, transaction: {id, user_id, amount, ...}}
```

#### 4.2 页面查询余额 (GET /api/points/balance)

```mermaid
sequenceDiagram
    participant User as 用户浏览器
    participant React as Dashboard.tsx
    participant Plugin as api-plugin.js
    participant DB as db.js
    participant SQLite as points.db

    User->>React: 打开 Dashboard 页面（默认用户 wang_sicheng）
    React->>Plugin: GET /api/points/balance?user_id=wang_sicheng
    Plugin->>DB: getBalance('wang_sicheng')
    DB->>SQLite: SELECT SUM(amount) FROM points_transactions<br/>WHERE user_id = 'wang_sicheng'
    SQLite-->>DB: 余额结果
    DB->>SQLite: SELECT SUM(amount) WHERE amount > 0<br/>(累计收入)
    SQLite-->>DB: 收入合计
    DB->>SQLite: SELECT SUM(amount) WHERE amount < 0<br/>(累计支出)
    SQLite-->>DB: 支出合计
    DB-->>Plugin: {balance, total_earned, total_spent}
    Plugin-->>React: 200 JSON
    React-->>User: 渲染余额卡片（总余额 + 收支概览）
```

#### 4.3 手动加/扣分流程

```mermaid
sequenceDiagram
    participant User as 用户
    participant Dialog as TransactionDialog.tsx
    participant List as TransactionList.tsx
    participant API as /api/points/manual
    participant DB as db.js

    User->>Dialog: 点击"加分"或"扣减"按钮
    Dialog-->>User: 弹出表单：选来源、填金额、写原因
    User->>Dialog: 填写并提交
    Dialog->>API: POST /api/points/manual<br/>{user_id, amount, source, reason}
    API->>DB: insertTransaction(params)
    DB-->>API: {ok: true, transaction}
    API-->>Dialog: 200 OK
    Dialog-->>User: 关闭弹窗 + Snackbar 提示
    Dialog->>List: 触发列表刷新
    List->>API: GET /api/points/transactions?page=1
    API-->>List: 最新记录列表
    List-->>User: 列表自动刷新到第一页
```

#### 4.4 冲正流程 (P1)

```mermaid
sequenceDiagram
    participant User as 用户
    participant List as TransactionList.tsx
    participant API as /api/points/reverse/:id
    participant DB as db.js
    participant SQLite as points.db

    User->>List: 点击某条记录的"冲正"按钮
    List-->>User: 确认对话框（警告：将生成反向流水）
    User->>List: 确认冲正
    List->>API: POST /api/points/reverse/42<br/>{created_by: 'wang_sicheng'}
    API->>DB: reverseTransaction(42, 'wang_sicheng')
    DB->>SQLite: SELECT * FROM points_transactions WHERE id = 42
    SQLite-->>DB: 原记录 {amount: 100, ...}
    DB->>SQLite: INSERT INTO points_transactions<br/>(user_id, amount: -100, source: 原source,<br/>reason: '冲正#42', reversed_from: 42)
    SQLite-->>DB: 新冲正记录 id
    DB-->>API: {ok: true, reversed: {...}, reversal: {...}}
    API-->>List: 200 OK
    List-->>User: 列表刷新，显示两条关联记录
```

#### 4.5 用户切换 + 交易记录筛选

```mermaid
sequenceDiagram
    participant User as 用户
    participant Layout as Layout.tsx
    participant List as TransactionList.tsx
    participant API as /api/points/transactions
    participant DB as db.js

    User->>Layout: 点击顶栏用户切换按钮<br/>(wang_sicheng ↔ wang_siyuan)
    Layout->>Layout: setCurrentUser('wang_siyuan')
    Layout->>List: 传递新 user_id 给 TransactionList
    List->>API: GET /api/points/transactions<br/>?user_id=wang_siyuan&page=1&pageSize=20
    API->>DB: queryTransactions({user_id, page:1, pageSize:20})
    DB->>DB: SELECT ... FROM points_transactions<br/>WHERE user_id='wang_siyuan'<br/>ORDER BY id DESC LIMIT 20 OFFSET 0
    DB-->>API: {data: [...], total: 35, page: 1}
    API-->>List: 200 JSON
    List-->>User: 渲染 wang_siyuan 的交易记录

    User->>List: 选择来源筛选 dropdown: "闯关"
    List->>API: GET ...?user_id=wang_siyuan&source=quiz&page=1
    API->>DB: queryTransactions({user_id, source:'quiz', ...})
    DB-->>List: 筛选后结果
    List-->>User: 只显示 quiz 来源记录
```

---

### 5. 待明确事项

| # | 问题 | 当前假设 |
|---|------|----------|
| 1 | `api-plugin.js` 是否需要修改以支持 query string 参数解析？ | chinese-quiz 版已支持（`req.url.split('?')`），无需修改。但需要确认 handler 是否能拿到 query params |
| 2 | chinese-quiz/history-quiz 调用积分 API 时是否需要认证？ | 当前假设：内网环境无认证，仅通过 `created_by` 字段记录来源 |
| 3 | P1 的"快捷原因模板"是存在数据库还是前端硬编码？ | 当前设计：前端硬编码配置（`src/data/reasonTemplates.ts`），P1 阶段用 JSON 文件配置，后续可迁移到数据库 |
| 4 | 冲正后原记录是否需要在 UI 上有视觉标记？ | 当前假设：原记录旁边显示"已冲正"标签，用灰色+删除线样式 |
| 5 | `source_label` 字段：闯关应用传入的具体关卡名称 | 由调用方自由填写，如 "语文-第3天"、"历史-明清单元"，积分管理系统不做枚举校验 |

---

## Part B: 任务分解

---

### 6. 依赖包列表（Required Packages）

```
# 生产依赖
- react@^19.0.0: UI 框架（与 chinese-quiz 版本对齐）
- react-dom@^19.0.0: React DOM 渲染
- @mui/material@^6.4.6: MUI 组件库（Table, Dialog, Snackbar, Chip, TextField 等）
- @mui/icons-material@^6.4.6: MUI 图标库
- @emotion/react@^11.13.5: MUI 依赖的 CSS-in-JS 引擎
- @emotion/styled@^11.13.5: MUI 依赖的 styled 组件
- better-sqlite3@^12.10.0: 嵌入式 SQLite 数据库

# 开发依赖
- typescript@~5.7.3: TypeScript 编译器
- vite@^6.1.0: 构建工具
- @vitejs/plugin-react@^4.3.4: Vite React 插件
- @types/react@^19.0.0: React 类型声明
- @types/react-dom@^19.0.0: React DOM 类型声明
- autoprefixer@^10.4.20: CSS 自动前缀
- postcss@^8.4.49: CSS 处理器
- tailwindcss@^3.4.17: Utility-first CSS 框架
```

> **说明**：`api-plugin.js` 和 `db.js` 不依赖额外 npm 包。所有依赖与 chinese-quiz 保持一致。

---

### 7. 任务列表（按依赖顺序，共 4 个任务）

---

#### T01: 项目基础设施搭建

| 字段 | 内容 |
|------|------|
| **Task ID** | T01 |
| **Task Name** | 项目基础设施搭建 |
| **Source Files** | `package.json`, `vite.config.ts`, `tsconfig.json`, `tsconfig.node.json`, `postcss.config.js`, `tailwind.config.js`, `index.html`, `src/main.tsx`, `src/vite-env.d.ts`, `api-plugin.js`, `db.js`, `src/index.css` |
| **Dependencies** | 无 |
| **Priority** | P0 |

**工作内容**：
1. 从 chinese-quiz 复制 `api-plugin.js`（无需修改）
2. 从 chinese-quiz 复制 `postcss.config.js`（无需修改）
3. 创建 `package.json`（对齐 chinese-quiz 依赖版本，项目名 points-manager）
4. 创建 `vite.config.ts`：配置 React 插件 + apiPlugin + 基础路由（所有 API 端点）
5. 创建 `tsconfig.json` + `tsconfig.node.json`（对齐 chinese-quiz 配置）
6. 创建 `tailwind.config.js`：积分管理主题色（primary: blue/teal 系，区别于 chinese-quiz 的橙色）
7. 创建 `index.html`：中文标题"积分管理中心"，复用 Noto Sans SC 字体
8. 创建 `src/main.tsx`：React 入口（与 chinese-quiz 一致）
9. 创建 `src/vite-env.d.ts`：Vite 类型声明
10. 创建 `src/index.css`：Tailwind 指令 + 全局样式
11. **改编 `db.js`**：
    - 数据库文件改为 `points.db`
    - 建表 SQL：`points_transactions`（按 PRD 定义的字段）
    - 实现函数：`insertTransaction`, `getBalance`, `queryTransactions`, `getTransactionById`, `reverseTransaction`
    - 初始化默认的快捷原因模板（内嵌在 db.js）

---

#### T02: 类型定义 + App 框架 + Layout 顶栏

| 字段 | 内容 |
|------|------|
| **Task ID** | T02 |
| **Task Name** | 类型定义 + App 框架 + Layout 顶栏 |
| **Source Files** | `src/types/index.ts`, `src/App.tsx`, `src/components/Layout.tsx` |
| **Dependencies** | T01 |
| **Priority** | P0 |

**工作内容**：
1. `src/types/index.ts`：
   - `Page` 枚举：`DASHBOARD`, `TRANSACTIONS`, `ADD_POINTS`, `DEDUCT_POINTS`
   - `SourceType` 类型：`'quiz' | 'exam' | 'praise' | 'redeem' | 'manual' | 'migration'`
   - `PointsTransaction` 接口（映射 DB 字段）
   - `BalanceInfo` 接口：`{ user_id, balance, total_earned, total_spent }`
   - `TransactionQuery` 接口：`{ user_id?, source?, page, pageSize }`
   - `PaginatedResult<T>` 泛型接口
   - `PageState` 联合类型（带参数的状态机页面）
2. `src/App.tsx`：
   - MUI ThemeProvider + CssBaseline（主题色：teal/blue 系）
   - 页面状态机：管理 currentUser, currentPage, dialog 开关
   - 页面路由逻辑（各 Page 的条件渲染）
3. `src/components/Layout.tsx`：
   - 顶部 AppBar：标题"积分管理中心" + 用户切换 ToggleButton（王思丞 / 王思媛）
   - 底部导航或侧边 Tab：仪表盘 / 交易记录
   - `onUserChange` 回调接口

---

#### T03: 积分仪表盘 + 手动加减分弹窗

| 字段 | 内容 |
|------|------|
| **Task ID** | T03 |
| **Task Name** | 积分仪表盘 + 手动加减分弹窗 |
| **Source Files** | `src/components/Dashboard.tsx`, `src/components/TransactionDialog.tsx`, `src/hooks/useApi.ts` |
| **Dependencies** | T02 |
| **Priority** | P0 |

**工作内容**：
1. `src/hooks/useApi.ts`：
   - 封装 `fetch` 调用（base URL 为当前 origin）
   - `fetchBalance(userId): Promise<BalanceInfo>`
   - `submitTransaction(params): Promise<{ok, transaction}>`
   - `fetchTransactions(query): Promise<PaginatedResult<PointsTransaction>>`
   - `reverseTransaction(id, createdBy): Promise<{ok, ...}>`
   - 统一错误处理 + 返回类型
2. `src/components/Dashboard.tsx`：
   - 当前用户大号余额显示（圆形卡片，渐变色）
   - 收入/支出概览（两个小卡片）
   - 快捷操作按钮：**加分** / **扣减** / **查看记录**
   - 点击加分/扣减 → 打开 TransactionDialog
   - 余额变化时自动刷新（useEffect + currentUser 依赖）
3. `src/components/TransactionDialog.tsx`：
   - MUI Dialog + TextField + Select 表单
   - 来源下拉（quiz/exam/praise/redeem/manual/migration）+ 来源标签输入
   - 金额输入（正整数，加分模式）或下拉选择兑换项（扣减模式）
   - 原因输入框（必填）
   - 提交按钮 → 调用 `submitTransaction` API
   - 成功 → onClose + onSuccess 回调 → Snackbar 提示

---

#### T04: 交易记录列表 + 筛选 + 集成联调

| 字段 | 内容 |
|------|------|
| **Task ID** | T04 |
| **Task Name** | 交易记录列表 + 筛选分页 + 最终集成 |
| **Source Files** | `src/components/TransactionList.tsx`, `src/App.tsx`（完善集成）, `src/index.css`（微调） |
| **Dependencies** | T03 |
| **Priority** | P0 |

**工作内容**：
1. `src/components/TransactionList.tsx`：
   - MUI Table：列（时间、用户、来源标签、金额、原因、操作）
   - 金额列：正数绿色 `+100`，负数红色 `-50`
   - 来源筛选：MUI Select（全部 / quiz / exam / praise / redeem / manual / migration）
   - MUI Pagination 分页（每页 20 条）
   - 冲正按钮（仅对未冲正记录显示）→ 确认后调用 `reverseTransaction`
   - 已冲正记录显示"已冲正"Chip + 行样式变灰
   - 空状态提示
2. `src/App.tsx`（集成联调）：
   - 完善页面切换逻辑：Dashboard ↔ TransactionList
   - 从 Dashboard 点击"查看记录"跳转到 TransactionList
   - TransactionDialog 提交成功后自动刷新 Dashboard 余额
   - 边界处理：API 错误时 Snackbar 提示
   - 用户切换后所有页面数据同步刷新
3. `src/index.css`（微调）：
   - 自定义滚动条样式
   - 表格行 hover 效果
   - 已冲正行的灰色样式

---

### 8. 共享知识（Shared Knowledge）

```
# API 约定
- 所有 API 返回 JSON，Content-Type: application/json
- 成功响应包含 { ok: true, ...data } 或直接返回业务对象
- 错误响应包含 { ok: false, error: '错误描述' }
- 请求体使用 JSON 格式

# 数据库
- 数据库文件：项目根目录下的 points.db
- 使用 WAL 模式 + busy_timeout=5000ms
- 余额 = SUM(amount)，不在数据库单独存储
- reversed_from 不为 NULL 表示该记录是冲正记录
- 时间使用 datetime('now','localtime')（SQLite 函数）

# 前端约定
- 默认用户：wang_sicheng（王思丞）
- 用户列表：['wang_sicheng', 'wang_siyuan']
- 用户显示名映射：{ wang_sicheng: '王思丞', wang_siyuan: '王思媛' }
- 分页默认 pageSize = 20
- 所有金额单位：分（整数），前端展示时除以 100

# 积分来源枚举
- quiz: 闯关练习
- exam: 考试
- praise: 家长表扬
- redeem: 积分兑换（扣减）
- manual: 手动调整
- migration: 数据迁移

# CORS
- Vite dev server 已设置 Access-Control-Allow-Origin: *
- 允许 GET, POST, PUT, OPTIONS 方法
- 允许 Content-Type 头（用于 JSON 请求体）

# 端口约定
- chinese-quiz: 8080
- history-quiz: 8081
- points-manager: 8082
```

---

### 9. 任务依赖图

```mermaid
graph TD
    T01["T01: 项目基础设施<br/>package.json, vite.config.ts,<br/>api-plugin.js, db.js, 配置文件"] --> T02["T02: 类型定义 + App 框架<br/>+ Layout 顶栏<br/>types/index.ts, App.tsx, Layout.tsx"]
    T02 --> T03["T03: 积分仪表盘 + 手动操作<br/>Dashboard.tsx, TransactionDialog.tsx,<br/>hooks/useApi.ts"]
    T03 --> T04["T04: 交易记录列表 + 筛选<br/>+ 最终集成联调<br/>TransactionList.tsx, App.tsx 集成"]

    style T01 fill:#e3f2fd,stroke:#1565c0
    style T02 fill:#e8f5e9,stroke:#2e7d32
    style T03 fill:#fff3e0,stroke:#e65100
    style T04 fill:#fce4ec,stroke:#c62828
```

---

## 附录：API 路由完整定义

| Method | Path | Handler 参数 | 返回 | 说明 |
|--------|------|-------------|------|------|
| `POST` | `/api/points/earn` | `{ user_id, amount, source, source_label?, reason?, related_id? }` | `{ ok, transaction }` | 闯关写入积分（外部调用） |
| `GET` | `/api/points/balance` | `?user_id=X` | `{ user_id, balance, total_earned, total_spent }` | 查询用户余额 |
| `GET` | `/api/points/transactions` | `?user_id=X&source=Y&page=1&pageSize=20` | `{ data, total, page, pageSize }` | 分页查询交易记录 |
| `POST` | `/api/points/manual` | `{ user_id, amount, source, reason, source_label? }` | `{ ok, transaction }` | 手动加/扣分 |
| `POST` | `/api/points/reverse/:id` | `{ created_by }` | `{ ok, reversed, reversal }` | 冲正某条记录 |
| `GET` | `/api/points/reasons` | 无 | `[{ source, label, reason, amount }]` | 获取快捷原因模板 |
