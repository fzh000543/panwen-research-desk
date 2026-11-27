// 自选清单批量研究回归：问「我的自选」时应取到清单里的标的（而不是反问或只取一只）
const API = "http://localhost:8787/api/chat";
const MOCK = { baseUrl: "http://localhost:8099/v1", apiKey: "", model: "mock-researcher", mode: "chat", reasoning: "default", temperature: 0.2, useTools: false, systemPrompt: "" };
const watch = [
  { code: "515880", name: "通信ETF国泰", secid: "1.515880", type: "ETF" },
  { code: "159582", name: "半导体ETF博时", secid: "0.159582", type: "ETF" },
  { code: "002490", name: "山东墨龙", secid: "0.002490", type: "深A" },
];

async function ask(text, extra = {}) {
  const r = await fetch(API, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ settings: MOCK, messages: [{ role: "user", content: text }], focus: null, followUp: false, watchlist: watch, ...extra }),
  });
  const body = await r.text();
  let need = false, tools = [], done = null;
  for (const block of body.split("\n\n")) {
    const ev = (block.match(/^event: (\w+)/m) || [])[1];
    const data = (block.match(/^data: (.*)$/m) || [])[1];
    if (!ev || !data) continue;
    const d = JSON.parse(data);
    if (ev === "need") need = true;
    if (ev === "tool") tools.push(d);
    if (ev === "done") done = d;
    if (ev === "status" && d.label === "批量取数") tools.push({ summary: d.detail });
  }
  return { need, tools: tools.map((t) => t.summary), done };
}

const cases = [
  ["帮我分析一下我的自选股：哪几只值得先买，怎么分配仓位", true],
  ["我自选里哪些该卖", true],
  ["帮我看看茅台", false],
  ["大盘现在怎么样", false],
];

let pass = 0;
for (const [q, wantBatch] of cases) {
  const r = await ask(q);
  const batch = r.tools.some((s) => s.includes("批量") || s.includes("自选"));
  const ok = wantBatch ? batch && !r.need : !batch;
  console.log(`${ok ? "✓" : "✗"} ${q}  → ${r.need ? "反问" : batch ? "批量取数" : r.tools.slice(0, 2).join(" · ") || "无取数"}`);
  if (ok) pass++;
}
console.log(`\n${pass}/${cases.length} 通过`);
