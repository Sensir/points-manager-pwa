import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';

/**
 * Vite 插件：内嵌 API，直接读写 JSON 文件，无需独立后端进程
 * 
 * 用法（vite.config.ts）:
 *   import apiPlugin from './api-plugin.js';
 *   plugins: [react(), apiPlugin({ routes })],
 */
export default function apiPlugin(routes) {
  return {
    name: 'api-plugin',

    configureServer(server) {
      // 在 Vite 内置中间件之前拦截 /api/* 请求
      server.middlewares.use((req, res, next) => {
        // 只处理 /api/* 请求
        if (!req.url || !req.url.startsWith('/api/')) return next();

        const [pathname] = req.url.split('?');
        const method = req.method.toUpperCase();

        console.log(`[api] ${method} ${pathname}`);

        // CORS 头
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }

        // 处理请求
        handleRequest(method, pathname, req, res, routes, server.config.root).catch((e) => {
          console.error(`[api] error:`, e.message);
          if (!res.writableEnded) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: '服务器内部错误' }));
          }
        });

        // 不再调用 next()，由 handler 直接响应
      });
    },
  };
}

async function handleRequest(method, pathname, req, res, routes, root) {
  // 读取请求体
  let body = {};
  if (method === 'POST' || method === 'PUT') {
    body = await readRequestBody(req);
  }

  // 查找匹配的路由
  for (const route of routes) {
    const match = matchRoute(method, pathname, route);
    if (match) {
      try {
        const result = await route.handler({ body, params: match, root });
        if (result === undefined) return;
        res.writeHead(result.status || 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result.body));
      } catch (e) {
        console.error(`[api] handler error:`, e.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '服务器内部错误' }));
      }
      return;
    }
  }

  // 无匹配路由
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: `No route for ${method} ${pathname}` }));
}

// ====== 工具函数 ======

function matchRoute(method, pathname, route) {
  if (route.method !== method) return null;
  // 精确匹配
  if (route.path === pathname) return {};
  // 参数匹配 (如 /api/redeem/:id)
  const routeParts = route.path.split('/');
  const pathParts = pathname.split('/');
  if (routeParts.length !== pathParts.length) return null;
  const params = {};
  for (let i = 0; i < routeParts.length; i++) {
    if (routeParts[i].startsWith(':')) {
      params[routeParts[i].slice(1)] = pathParts[i];
    } else if (routeParts[i] !== pathParts[i]) {
      return null;
    }
  }
  return params;
}

async function readRequestBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => {
      try { resolve(JSON.parse(data)); }
      catch { resolve({}); }
    });
  });
}

// ====== JSON 文件读写 ======

export function readJSON(filepath, fallback = null) {
  try {
    if (!existsSync(filepath)) return fallback;
    return JSON.parse(readFileSync(filepath, 'utf-8'));
  } catch (e) {
    console.error(`[api] read ${filepath} failed:`, e.message);
    return fallback;
  }
}

export function writeJSON(filepath, data) {
  try {
    const dir = dirname(filepath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(filepath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (e) {
    console.error(`[api] write ${filepath} failed:`, e.message);
    return false;
  }
}
