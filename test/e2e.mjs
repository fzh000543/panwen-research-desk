// 链路自检：先用假模型（test/mock-llm.mjs）验证工具循环，再用真实东方财富接口验证 7 类数据。
// 用法：node test/e2e.mjs            （需要 server.mjs 与 mock-llm.mjs 已启动）
const BASE = process.env.BASE || "http://localhost:8787";
const MOCK = process.env.MOCK || "http://localhost:8099/v1";

async function chat(mode) {
  const body = { settings: { baseUrl: MOCK, apiKey: "x", model: "mock-researcher", mode, reasoning: "default", temperature: 0.3, useTools: true, systemPrompt: "" }, messages: [{ role: "user", content: "茅台怎么样" }], focus: null };
  const r = await fetch(`${BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const text = await r.text();
  const evs = [];
  for (const block of text.split("\n\n")) {
    const ev = (block.match(/^event: (\w+)/m) || [])[1];
    const data = (block.match(/^data: (.*)$/m) || [])[1];
    if (!ev) continue;
    const d = JSON.parse(data);
    if (ev === "delta") { if (evs.at(-1)?.ev === "delta") evs.at(-1).n++; else evs.push({ ev, n: 1 }); }
    else evs.push({ ev, d });
  }
  console.log(`\n=== ${mode.toUpperCase()} 模式 ===`);
  for (const e of evs) console.log(e.ev === "delta" ? `delta ×${e.n}` : `${e.ev}: ${JSON.stringify(e.d).slice(0, 220)}`);
  const done = evs.find((e) => e.ev === "done"), err = evs.find((e) => e.ev === "error");
  console.log(done ? `✔ 完成：${done.d.steps} 次取数，${done.d.sources.length} 个来源，正文 ${done.d.text.length} 字` : `✘ ${JSON.stringify(err)}`);
  return !!done;
}

async function data() {
  console.log("\n=== 东方财富数据接口 ===");
  const checks = [["search", "/api/em/search?q=宁德"], ["quote", "/api/em/quote?secid=1.600519"], ["kline", "/api/em/kline?secid=0.300750&days=30"], ["financials", "/api/em/financials?code=600519"], ["news", "/api/em/news?q=宁德时代"], ["flow", "/api/em/flow?secid=1.600519"], ["market", "/api/em/market"]];
  let ok = 0;
  for (const [name, path] of checks) {
    try {
      const j = await (await fetch(BASE + path)).json();
      const d = j.data;
      const brief = Array.isArray(d) ? `${d.length} 条` : Object.keys(d).slice(0, 4).join(",");
      console.log(`✔ ${name.padEnd(10)} ${brief}`); ok++;
    } catch (e) { console.log(`✘ ${name.padEnd(10)} ${e.message}`); }
  }
  return ok === checks.length;
}

(async () => {
  const a = await data();
  const b = await chat("chat");
  const c = await chat("responses");
  console.log(`\n结果：数据 ${a ? "通过" : "有失败"} · Chat ${b ? "通过" : "失败"} · Responses ${c ? "通过" : "失败"}`);
  process.exit(a && b && c ? 0 : 1);
})();
