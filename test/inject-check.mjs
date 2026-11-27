// 注入链路自检：验证「本地认标的 → 拉数据 → 打包进上下文」是否命中正确的标的（含 ETF）。
// 用法：先启动 server.mjs 与 test/mock-llm.mjs，再 node test/inject-check.mjs
const BASE = "http://localhost:8787";
const MOCK = "http://localhost:8099/v1";

const CASES = [
  { q: "帮我看看茅台最近的走势和风险，主力资金在进还是在出", focus: null, expect: ["贵州茅台"] },
  // 未点名、未手选、也不是追问 → 按新规则应反问（need），不再偷偷用页面上下文
  { q: "给我分析一下这只股票", focus: { secid: "1.600666", code: "600666", name: "奥瑞德" }, expect: [], need: true },
  { q: "半导体ETF和芯片ETF对比一下", focus: null, expect: ["ETF", "芯片"] },
  { q: "宁德时代和比亚迪谁的估值更低", focus: null, expect: ["宁德时代", "比亚迪"] },
  { q: "512480 最近资金怎么样", focus: null, expect: ["半导体ETF"] },
  { q: "今天大盘怎么样，哪些板块领涨", focus: null, expect: [] },
  // 右栏亲手选的标的要生效
  { q: "这只股票现在能追吗", focus: { secid: "1.600666", code: "600666", name: "奥瑞德", userPicked: true }, expect: ["奥瑞德"] },
];

async function run(c) {
  const body = {
    settings: { baseUrl: MOCK, apiKey: "x", model: "mock-researcher", mode: "chat", reasoning: "default", temperature: 0.3, useTools: false, systemPrompt: "" },
    messages: [{ role: "user", content: c.q }],
    focus: c.focus,
  };
  const r = await fetch(`${BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const txt = await r.text();
  const tools = [];
  let done = null, err = null, need = null;
  for (const block of txt.split("\n\n")) {
    const ev = (block.match(/^event: (\w+)/m) || [])[1];
    const data = (block.match(/^data: (.*)$/m) || [])[1];
    if (!ev || !data) continue;
    const d = JSON.parse(data);
    if (ev === "tool") tools.push(d);
    if (ev === "need") need = d;
    if (ev === "done") done = d;
    if (ev === "error") err = d;
  }
  const names = tools.filter((t) => t.data?.secid).map((t) => t.summary.replace(/^已附带 /, "").split(" 的")[0]);
  const okNames = c.expect.every((e) => names.some((n) => n.includes(e)) || (e === "" && true));
  const ok = !err && done && (c.need ? !!need && !names.length : c.expect.length ? okNames : true);
  console.log(`${ok ? "✔" : "✘"} ${c.q}`);
  console.log(`   ${need ? `反问确认：${need.options.map((o) => o.label).join(" / ")}` : `取到: ${names.join(" / ") || "（仅大盘）"}｜${done?.steps ?? 0} 次取数｜正文 ${(done?.text || "").length} 字`}`);
  if (err) console.log(`   错误: ${err.message}`);
  return ok;
}

(async () => {
  let pass = 0;
  for (const c of CASES) if (await run(c)) pass++;
  console.log(`\n结果：${pass}/${CASES.length} 通过`);
  process.exit(pass === CASES.length ? 0 : 1);
})();
