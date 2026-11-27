// 标的识别回归：验证 resolveTargets 的五级决策（点名 / 主题 / 手选 / 追问 / 反问）
// 用法：先启动 server.mjs 与 test/mock-llm.mjs，然后 node test/targets.mjs
const API = "http://localhost:8787/api/chat";
const MOCK = { baseUrl: "http://localhost:8099/v1", apiKey: "", model: "mock-researcher", mode: "chat", reasoning: "default", temperature: 0.2, useTools: false, systemPrompt: "" };

async function ask(text, { focus = null, followUp = false } = {}) {
  const r = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ settings: MOCK, messages: [{ role: "user", content: text }], focus, followUp }),
  });
  const body = await r.text();
  const ev = [];
  let got = [];
  for (const block of body.split("\n\n")) {
    const name = (block.match(/^event: (.+)$/m) || [])[1];
    const data = block.split(/^data: /m)[1];
    if (!name || !data) continue;
    ev.push(name);
    if (name === "tool") {
      const d = JSON.parse(data);
      if (d.preview?.[0]?.[0]) got.push(`${d.name}:${d.preview[0][0]}`);
    }
    if (name === "need") return { need: true, label: JSON.parse(data).options?.map((o) => o.label).join("/") };
    if (name === "done") return { need: !!JSON.parse(data).need, got };
  }
  return { need: false, got };
}

const FOCUS = { secid: "1.600666", code: "600666", name: "奥瑞德", userPicked: false };
const FOCUS_PICKED = { ...FOCUS, userPicked: true };

const cases = [
  ["茅台现在怎么样，能买吗", {}, ["点名 600519"]],
  ["白酒板块现在什么情况", {}, ["主题 3 只 ETF"]],
  ["通信板块怎么样", {}, ["主题 3 只 ETF"]],
  ["大盘现在怎么样", {}, ["market 不取 ETF"]],
  ["这只股票现在能追吗", {}, ["need 反问"]],
  ["这只股票现在能追吗", { focus: FOCUS }, ["need 反问（未手选、非追问）"]],
  ["这只股票现在能追吗", { focus: FOCUS_PICKED }, ["focus 手选生效"]],
  ["那它的估值贵不贵", { focus: FOCUS_PICKED, followUp: true }, ["followup 追问生效"]],
];

let pass = 0;
for (const [text, opt, expect] of cases) {
  try {
    const r = await ask(text, opt);
    const tag = r.need ? `need：${r.label}` : r.got.join(" · ") || "(无取数)";
    const hit = r.need === /need/.test(expect[0]);
    console.log(`${hit ? "✓" : "✗"} ${text}  [${expect[0]}]  → ${tag}`);
    if (hit) pass++;
  } catch (e) {
    console.log(`✗ ${text}  → 出错：${e.message}`);
  }
}
console.log(`\n${pass}/${cases.length} 通过`);
