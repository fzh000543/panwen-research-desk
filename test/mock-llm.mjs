// 本地假模型：用来在不花 token 的情况下验证「工具调用 → 取数 → 作答」整条链路。
// 启动：node test/mock-llm.mjs  →  在页面设置里 Base URL 填 http://localhost:8099/v1，模型填 mock-researcher，Key 随便填。
import { createServer } from "node:http";

const read = (req) => new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(JSON.parse(b || "{}"))); });
const ANSWER = `**结论：茅台今天小幅上涨，成交平稳。**[get_quote]

| 指标 | 数值 |
|---|---|
| 现价 | 见行情面板 [get_quote] |
| 20 日涨跌 | 来自日线统计 [get_kline] |
| 年化波动率 | 约 20% 量级 [get_kline] |

- 资金面：近 10 日主力净额以流出为主 [get_money_flow]
- 消息面：关注最新公告 [get_news]

数据：东方财富（免费公开接口，可能延迟 15 分钟），不构成投资建议。`;

createServer(async (req, res) => {
  const url = req.url.split("?")[0];
  const sse = () => { res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }); };
  if (url.endsWith("/models")) { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ object: "list", data: [{ id: "mock-researcher" }, { id: "mock-fast" }] })); }
  if (url.endsWith("/chat/completions")) {
    const b = await read(req); sse();
    const send = (o) => res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: b.model, ...o })}\n\n`);
    const last = b.messages.at(-1);
    const hasTools = Array.isArray(b.tools) && b.tools.length > 0;
    const sys = b.messages.map((m) => m.content || "").join("\n");
    const gotData = /【以下数据已由本地服务/.test(sys);
    const wasRepaired = /模型先前输出的/.test(sys);
    const names = [...sys.matchAll(/【(.+?)\(\d{6}\)｜/g)].map((m) => m[1]);
    const receipt = gotData ? `（假模型确认收到 ${names.join("、") || "0"} 的数据，共 ${(sys.match(/【.+?\(\d{6}\)｜/g) || []).length} 个标的）\n\n` : "";
    // mock-xml：模拟 deepseek-flash 这类不支持 function calling 的模型，把工具当文本吐出来
    if (b.model === "mock-xml" && !wasRepaired) {
      send({ choices: [{ index: 0, delta: { content: '我先并行拉取茅台的数据。\n<tool_call>\n{"name": "get_stock_quote", "arguments": {"code": "600519", "market": "SH"}}\n</tool_call>\n<tool_call>\n{"name": "get_fund_flow", "arguments": {"code": "600519", "days": 20}}\n</tool_call>\n<tool_call>\n{"name": "get_stock_news", "arguments": {"code": "600519", "limit": 10}}\n</tool_call>' } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }); res.write("data: [DONE]\n\n"); return res.end();
    }
    // 专家团：按角色返回各自的稿子；首席返回 DECISION 行 + 正文
    if (/DECISION\|/.test(sys)) {
      const R = `DECISION|评级=增持|期限=1-3个月|仓位=不超过10%|信心=中
## 一句话结论
假模型裁决：数据已到齐，结构与资金背离，给增持。[本地取数]
## 分歧在哪
量化看修复，风控看资金流出，我站风控一半。[本地取数]
## 关键证据
- 现价与均线的关系 [本地取数]
- 20 日主力资金方向 [本地取数]
## 失效条件
跌破区间低点、主力连续 3 日净流出超 2 亿。
## 接下来盯什么
1. 能否站稳长期均线；2. 成交额是否放大；3. 下一期财报。

数据：东方财富（免费公开接口，可能延迟 15 分钟）。以上为研究梳理，不构成投资建议。`;
      const piece = [R.slice(0, 80), R.slice(80, 240), R.slice(240)];
      let i = 0;
      const t = setInterval(() => { if (i >= piece.length) { clearInterval(t); send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }); res.write("data: [DONE]\n\n"); return res.end(); } send({ choices: [{ index: 0, delta: { content: piece[i++] } }] }); }, 140);
      return;
    }
    if (/你是(量化研究|基本面研究|宏观与行业策略|风控|多头研究员|空头研究员)/.test(sys)) {
      const role = sys.match(/你是(量化研究|基本面研究|宏观与行业策略|风控|多头研究员|空头研究员)/)[1];
      const T = {
        量化研究: `**结论：价格在修复，但量能没跟上。**[本地取数]\n- 现价站上短期均线，仍在长期均线下方 [本地取数]\n- 20 日动能转正，60 日仍为负 [本地取数]\n- 观察：能否放量站上长期均线`,
        基本面研究: `**结论：业绩低速，估值靠分红托底。**[本地取数]\n- 营收微增、净利基本持平 [本地取数]\n- 毛利率与 ROE 维持高位 [本地取数]\n- 估值处于历史中位 [本地取数]`,
        宏观与行业策略: `**结论：环境偏顺风，但属于普涨修复。**[本地取数]\n- 主要指数同步上行，属情绪修复 [本地取数]\n- 所在行业今日强于大盘 [本地取数]\n- 环境判断：顺风（推断）`,
        风控: `**结论：资金面是最大隐患。**[本地取数]\n- 最大回撤与波动均偏高 [本地取数]\n- 20 日主力仍净流出 [本地取数]\n- 「失效条件」跌破区间低点、连续 3 日大额净流出`,
        多头研究员: `**结论：估值托底 + 均线修复，值得一搏。**[本地取数]\n- 回应空头：资金流出是脉冲而非趋势 [本地取数]\n- 看多成立的前提：放量站稳长期均线`,
        空头研究员: `**结论：反弹是跌出来的，不是走出来的。**[本地取数]\n- 20 日主力净流出、上涨无量 [本地取数]\n- 看空成立的证据：成交额持续低于 20 日均额`,
      }[role];
      const piece = [T.slice(0, 40), T.slice(40, 120), T.slice(120)];
      let i = 0;
      const t = setInterval(() => { if (i >= piece.length) { clearInterval(t); send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }); res.write("data: [DONE]\n\n"); return res.end(); } send({ choices: [{ index: 0, delta: { content: piece[i++] } }] }); }, 140);
      return;
    }
    const askTools = hasTools && !b.messages.some((m) => m.role === "tool");
    if (!askTools) {
      let i = 0; const full = receipt + ANSWER; const piece = [full.slice(0, 60), full.slice(60, 200), full.slice(200)];
      const t = setInterval(() => { if (i >= piece.length) { clearInterval(t); send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }); res.write("data: [DONE]\n\n"); return res.end(); } send({ choices: [{ index: 0, delta: { content: piece[i++] } }] }); }, 120);
    } else {
      send({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "search_stock", arguments: "" } }] } }] });
      send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"query":"茅台"}' } }] } }] });
      send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_2", type: "function", function: { name: "get_market_overview", arguments: "{}" } }] } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }); res.write("data: [DONE]\n\n"); res.end();
    }
    return;
  }
  if (url.endsWith("/responses")) {
    const b = await read(req); sse();
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const hasTools = Array.isArray(b.tools) && b.tools.length > 0;
    if (!hasTools) {
      const parts = [ANSWER.slice(0, 60), ANSWER.slice(60, 160), ANSWER.slice(160)];
      let i = 0; const t = setInterval(() => { if (i >= parts.length) { clearInterval(t); ev("response.completed", { response: { status: "completed" } }); return res.end(); } ev("response.output_text.delta", { delta: parts[i++] }); }, 120);
    } else {
      ev("response.output_item.done", { item: { type: "function_call", call_id: "call_r1", name: "get_quote", arguments: '{"secid":"1.600519"}' } });
      ev("response.output_item.done", { item: { type: "function_call", call_id: "call_r2", name: "get_kline", arguments: '{"secid":"1.600519","days":60}' } });
      ev("response.completed", { response: { status: "completed" } }); res.end();
    }
    return;
  }
  res.writeHead(404); res.end();
}).listen(8099, () => console.log("mock llm → http://localhost:8099/v1"));
