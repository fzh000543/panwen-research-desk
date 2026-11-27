// 盘问 · A 股研究台 —— 本地服务（HTTP 层）
// 职责只有三件事：托管 public/ 静态页、代理东方财富数据接口、把研究 Agent 的 SSE 流吐给前端。
// 研究逻辑全在同目录的 agent.mjs，这里不做任何取数或提示词。
// 仅用 Node 内置模块，无需 npm install。启动：node server.mjs → http://localhost:8787
//
// 作者：子豪（GitHub @fzh000543）
// 许可：MIT
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EM, clamp, searchStocks, ensureIndex, runAgent, runTeam,
  llmAuthHeaders, llmError,
} from "./agent.mjs";

const PORT = Number(process.env.PORT || 8787);
const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PUB = join(ROOT, "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".md": "text/markdown; charset=utf-8",
};

const json = (res, code, data) => {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
};
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      try { resolve(JSON.parse(b || "{}")); } catch (e) { reject(new Error("请求体不是合法 JSON")); }
    });
    req.on("error", reject);
  });

/** 开一条 SSE 流：心跳每 15 秒，结束自动收尾 */
function openSSE(res, run) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const keep = setInterval(() => res.write(": ping\n\n"), 15000);
  Promise.resolve()
    .then(() => run(send))
    .catch((e) => send("error", { message: e.message }))
    .finally(() => { clearInterval(keep); res.end(); });
}

/* ───────────────────────── 东方财富代理（只做转发，不改口径） ───────────────────────── */
async function handleEM(pathname, q) {
  if (pathname === "/api/em/search") return searchStocks(q.get("q") || "");
  if (pathname === "/api/em/quote") return EM.quote(q.get("secid"));
  if (pathname === "/api/em/kline") return EM.kline(q.get("secid"), clamp(+q.get("days") || 120, 5, 500));
  if (pathname === "/api/em/financials") return EM.financials(q.get("code"), 8);
  if (pathname === "/api/em/news") return EM.news(q.get("q"), 10);
  if (pathname === "/api/em/flow") return EM.flow(q.get("secid"), 20);
  if (pathname === "/api/em/market") return EM.market();
  return null;
}

/* ───────────────────────── 静态文件 ───────────────────────── */
async function serveStatic(pathname, res) {
  const rel = normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[/\\])+/, "");
  const full = join(PUB, rel);
  if (!full.startsWith(PUB)) return json(res, 403, { error: "forbidden" });
  const buf = await readFile(full);
  res.writeHead(200, { "Content-Type": MIME[extname(full)] || "application/octet-stream", "Cache-Control": "no-cache" });
  res.end(buf);
}

/* ───────────────────────── 路由 ───────────────────────── */
const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  try {
    if (p.startsWith("/api/em/")) {
      const data = await handleEM(p, url.searchParams);
      if (data === null) return json(res, 404, { error: "unknown" });
      return json(res, 200, { ok: true, data });
    }

    if (p === "/api/llm/models" && req.method === "POST") {
      const { baseUrl, apiKey } = await readBody(req);
      const r = await fetch(`${(baseUrl || "").replace(/\/$/, "")}/models`, { headers: llmAuthHeaders(apiKey || "") });
      if (!r.ok) throw await llmError(r);
      const j = await r.json();
      return json(res, 200, { ok: true, data: (j.data || []).map((m) => m.id).sort() });
    }

    if (p === "/api/chat" && req.method === "POST") {
      const body = await readBody(req);
      return openSSE(res, (send) => runAgent(body, send));
    }

    if (p === "/api/team" && req.method === "POST") {
      const body = await readBody(req);
      return openSSE(res, (send) => runTeam(body, send));
    }

    if (p === "/favicon.ico") { res.writeHead(204); return res.end(); }
    return await serveStatic(p, res);
  } catch (e) {
    const code = e.code === "ENOENT" ? 404 : 500;
    if (!res.headersSent) json(res, code, { ok: false, error: code === 404 ? "没有这个文件" : e.message });
    else res.end();
  }
});

server.listen(PORT, () => {
  console.log(`盘问研究台已启动 → http://localhost:${PORT}`);
  ensureIndex()
    .then((ix) => console.log(`标的索引就绪：${ix.length} 条（A股/ETF/指数）`))
    .catch((e) => console.log(`索引构建失败：${e.message}`));
});
