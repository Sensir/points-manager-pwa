import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore
import apiPlugin from './api-plugin.js';
import {
  earnPoints, deductPoints, reverseTransaction,
  getBalance, getTransactions, getBalanceTotal,
} from './db.js';

/**
 * 内嵌 API 处理插件：直接处理 /api/points/* 请求，
 * 支持 GET 的 query string 解析和 POST 的 body 解析。
 * 独立于 api-plugin，因为 api-plugin 不支持 query string。
 */
function pointsApiPlugin() {
  return {
    name: 'points-api-plugin',
    configureServer(server: any) {
      const root = server.config.root;

      server.middlewares.use(async (req: any, res: any, next: any) => {
        if (!req.url || !req.url.startsWith('/api/points/')) return next();

        const [pathname, queryString] = req.url.split('?');
        const method = (req.method || 'GET').toUpperCase();

        // CORS
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        const sendJson = (status: number, data: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(data));
        };

        try {
          const params = new URLSearchParams(queryString || '');

          // GET /api/points/balance?user_id=X
          if (method === 'GET' && pathname === '/api/points/balance') {
            const user_id = params.get('user_id') || '';
            const balance = getBalance(root, user_id);
            sendJson(200, { balance });
            return;
          }

          // GET /api/points/balance-total
          if (method === 'GET' && pathname === '/api/points/balance-total') {
            const totals = getBalanceTotal(root);
            sendJson(200, { ok: true, ...totals });
            return;
          }

          // GET /api/points/transactions?user_id=X&source=Y&date_from=D&date_to=D&limit=N&offset=M
          if (method === 'GET' && pathname === '/api/points/transactions') {
            const user_id = params.get('user_id') || undefined;
            const source = params.get('source') || undefined;
            const date_from = params.get('date_from') || undefined;
            const date_to = params.get('date_to') || undefined;
            const limit = params.get('limit') ? parseInt(params.get('limit')!, 10) : 50;
            const offset = params.get('offset') ? parseInt(params.get('offset')!, 10) : 0;
            const result = getTransactions(root, { user_id, source, date_from, date_to, limit, offset });
            sendJson(200, result);
            return;
          }

          // POST 请求需要解析 body
          let body: Record<string, unknown> = {};
          if (method === 'POST') {
            body = await readRequestBody(req);
          }

          // POST /api/points/earn
          if (method === 'POST' && pathname === '/api/points/earn') {
            const result = earnPoints(root, body as any);
            sendJson(result.ok ? 200 : 400, result);
            return;
          }

          // POST /api/points/deduct
          if (method === 'POST' && pathname === '/api/points/deduct') {
            const result = deductPoints(root, body as any);
            sendJson(result.ok ? 200 : 400, result);
            return;
          }

          // POST /api/points/reverse/:id
          const reverseMatch = pathname.match(/^\/api\/points\/reverse\/(\d+)$/);
          if (method === 'POST' && reverseMatch) {
            const id = parseInt(reverseMatch[1], 10);
            const result = reverseTransaction(root, id, (body.reason as string) || undefined);
            sendJson(result.ok ? 200 : 400, result);
            return;
          }

          // 无匹配路由
          sendJson(404, { error: `No route for ${method} ${pathname}` });
        } catch (e: any) {
          console.error('[points-api] error:', e.message);
          sendJson(500, { ok: false, error: '服务器内部错误' });
        }
      });
    },
  };
}

/** 读取 POST body */
function readRequestBody(req: any): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk: string) => { data += chunk; });
    req.on('end', () => {
      try { resolve(JSON.parse(data)); }
      catch { resolve({}); }
    });
  });
}

// api-plugin 空路由（保留 api-plugin 用于其他潜在 API，当前无额外路由）
const routes: Array<{ method: string; path: string; handler: Function }> = [];

export default defineConfig({
  plugins: [pointsApiPlugin(), react(), apiPlugin(routes)],
  base: './',
});
