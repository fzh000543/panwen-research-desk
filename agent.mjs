// 盘问 · A 股研究台 —— 研究 Agent 主体
// 认标的 / 取数 / 上下文打包 / 提示词 / 单聊研究员 / 专家团裁决，全部集中在这一个文件里。
// 只用 Node 内置模块，不依赖任何第三方包。由 server.mjs 导入使用。
//
// 作者：子豪（GitHub @fzh000543）
// 许可：MIT
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const EM_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
  Referer: "https://quote.eastmoney.com/",
  Accept: "*/*",
};

// ───────────────────────────── 小工具 ─────────────────────────────
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const pct = (v) => (Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(2)}%` : "—");
const yi = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  const a = Math.abs(n);
  if (a >= 1e12) return `${(n / 1e12).toFixed(2)}万亿`;
  if (a >= 1e8) return `${(n / 1e8).toFixed(2)}亿`;
  if (a >= 1e4) return `${(n / 1e4).toFixed(2)}万`;
  return n.toFixed(0);
};
async function getJSON(url, asText = false) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { headers: EM_HEADERS, signal: ctrl.signal });
    if (!r.ok) throw new Error(`东方财富返回 ${r.status}`);
    return asText ? await r.text() : await r.json();
  } finally {
    clearTimeout(t);
  }
}
const daysAgo = (n) => {
  const d = new Date(Date.now() - n * 86400000);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
};

// ───────────────────────────── 东方财富数据层 ─────────────────────────────
const EM = {
  async search(q, count = 8) {
    const j = await getJSON(
      `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(q)}&type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=${count}`,
    );
    const list = j?.QuotationCodeTable?.Data || [];
    return list
      .filter((d) => /AStock|Fund|Index|ETF|STAR|BSE|HKStock/.test(d.Classify) || /基金|指数|ETF|A股|港股/.test(d.SecurityTypeName || ""))
      .map((d) => ({
        secid: d.QuoteID || `${d.MktNum}.${d.Code}`,
        code: d.Code,
        name: d.Name,
        type: d.Classify === "Fund" ? "ETF/基金" : d.SecurityTypeName || d.Classify,
      }));
  },
  async quote(secid) {
    const j = await getJSON(
      `https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fltt=2&invt=2&fields=f43,f44,f45,f46,f47,f48,f50,f57,f58,f60,f116,f117,f162,f167,f168,f169,f170,f171,f55,f105,f183,f184,f185,f186,f187,f188,f189,f190,f191,f192`,
    );
    const d = j?.data;
    if (!d || !Number.isFinite(d.f43)) throw new Error("未取到行情（代码可能不存在）");
    // 部分字段不带 fltt 时是整数放大 100 倍：用 f43 的量级兜底
    const s = d.f43 > 100000 ? 0.01 : 1;
    const k = (v) => (Number.isFinite(v) ? v * s : null);
    return {
      secid, code: d.f57, name: d.f58,
      price: k(d.f43), high: k(d.f44), low: k(d.f45), open: k(d.f46), prevClose: k(d.f60),
      volume: num(d.f47) * s, amount: num(d.f48) * s,
      change: k(d.f169), changePct: k(d.f170),
      turnover: k(d.f168), pe: k(d.f162), pb: k(d.f167), totalCap: num(d.f116) * s, floatCap: num(d.f117) * s,
      amplitude: k(d.f171), volumeRatio: k(d.f50),
      limitUp: k(d.f51) ?? null,
    };
  },
  async kline(secid, days = 120, klt = 101) {
    const beg = daysAgo(Math.round(days * 2.2));
    const j = await getJSON(
      `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=${klt}&fqt=1&beg=${beg}&end=20500101&lmt=${days + 80}`,
    );
    const d = j?.data;
    if (!d?.klines?.length) throw new Error("未取到 K 线");
    const rows = d.klines.slice(-days).map((l) => {
      const a = l.split(",");
      return { date: a[0], open: +a[1], close: +a[2], high: +a[3], low: +a[4], volume: +a[5], amount: +a[6], pct: +a[8], turnover: +a[10] };
    });
    return { secid, name: d.name, code: d.code, rows };
  },
  async financials(code, count = 6) {
    const j = await getJSON(
      `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_LICO_FN_CPD&columns=ALL&filter=(SECURITY_CODE%3D%22${encodeURIComponent(code)}%22)&pageSize=${count}&sortColumns=REPORTDATE&sortTypes=-1`,
    );
    const list = j?.result?.data || [];
    return list.map((r) => ({
      reportDate: String(r.REPORTDATE).slice(0, 10),
      revenue: num(r.TOTAL_OPERATE_INCOME), revenueYoy: num(r.YSTZ),
      netProfit: num(r.PARENT_NETPROFIT), profitYoy: num(r.SJLTZ),
      grossMargin: num(r.XSMLL), netMargin: num(r.XSJLL), roe: num(r.WEIGHTAVG_ROE), eps: num(r.BASIC_EPS),
    }));
  },
  async news(q, count = 8) {
    const param = JSON.stringify({
      uid: "", keyword: q, type: ["cmsArticleWebOld"], client: "web", clientType: "web", clientVersion: "curr",
      param: { cmsArticleWebOld: { searchScope: "default", sort: "time", pageIndex: 1, pageSize: count, preTag: "", postTag: "" } },
    });
    const txt = await getJSON(`https://search-api-web.eastmoney.com/search/jsonp?cb=cb&param=${encodeURIComponent(param)}`, true);
    const m = txt.match(/^cb\((.*)\)\s*;?\s*$/s);
    const j = JSON.parse(m ? m[1] : txt);
    const list = j?.result?.cmsArticleWebOld || [];
    return list.map((a) => ({ date: a.date, title: a.title, media: a.mediaName, url: a.url }));
  },
  async flow(secid, days = 10) {
    const j = await getJSON(
      `https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?secid=${secid}&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65&lmt=${days}`,
    );
    const d = j?.data;
    if (!d?.klines?.length) throw new Error("未取到资金流");
    return d.klines.map((l) => {
      const a = l.split(",");
      return { date: a[0], main: +a[1], small: +a[2], mid: +a[3], big: +a[4], superBig: +a[5], mainPct: +a[6] };
    });
  },
  async market() {
    const idx = await getJSON(
      `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&secids=1.000001,0.399001,0.399006,1.000688,1.000300,0.399905&fields=f2,f3,f4,f12,f14`,
    );
    const rank = await getJSON(
      `https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=8&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048&fields=f12,f14,f2,f3,f5,f6`,
    );
    const down = await getJSON(
      `https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=8&po=0&np=1&fltt=2&invt=2&fid=f3&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048&fields=f12,f14,f2,f3`,
    );
    const s = (v) => (Number.isFinite(v) ? (Math.abs(v) > 100000 ? v * 0.01 : v) : null);
    return {
      indices: (idx?.data?.diff || []).map((d) => ({ code: d.f12, name: d.f14, price: s(d.f2), changePct: s(d.f3), change: s(d.f4) })),
      top: (rank?.data?.diff || []).map((d) => ({ code: d.f12, name: d.f14, price: s(d.f2), changePct: s(d.f3) })),
      bottom: (down?.data?.diff || []).map((d) => ({ code: d.f12, name: d.f14, price: s(d.f2), changePct: s(d.f3) })),
      asOf: new Date().toLocaleString("zh-CN", { hour12: false }),
    };
  },
};

// ───────────────────────────── 计算层（本地，不出网） ─────────────────────────────
function stats(rows) {
  const closes = rows.map((r) => r.close);
  if (closes.length < 2) return { error: "K 线不足" };
  const last = closes[closes.length - 1];
  const ret = (n) => {
    const i = closes.length - 1 - n;
    return i >= 0 ? ((last / closes[i]) - 1) * 100 : null;
  };
  const logRet = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const mean = logRet.reduce((a, b) => a + b, 0) / logRet.length;
  const vol = Math.sqrt(logRet.reduce((a, b) => a + (b - mean) ** 2, 0) / (logRet.length - 1)) * Math.sqrt(252) * 100;
  let peak = closes[0], mdd = 0;
  for (const c of closes) {
    peak = Math.max(peak, c);
    mdd = Math.min(mdd, (c / peak - 1) * 100);
  }
  const ma = (n) => (closes.length >= n ? closes.slice(-n).reduce((a, b) => a + b, 0) / n : null);
  const avgAmt = rows.slice(-20).reduce((a, r) => a + (r.amount || 0), 0) / Math.min(20, rows.length);
  return {
    last, ret5: ret(5), ret20: ret(20), ret60: ret(60), ret120: ret(120),
    vol20: vol, maxDrawdown: mdd, ma5: ma(5), ma20: ma(20), ma60: ma(60), avgAmount20: avgAmt,
    windowHigh: Math.max(...rows.map((r) => r.high)), windowLow: Math.min(...rows.map((r) => r.low)),
    days: closes.length, from: rows[0].date, to: rows[rows.length - 1].date,
  };
}

// ───────────────────────────── 模型可调用的工具 ─────────────────────────────
const TOOLS = [
  {
    name: "search_stock", desc: "按名称或代码检索 A 股 / ETF / 指数 / 港股，返回 secid。查询任何标的前先用它拿到 secid。",
    params: { type: "object", properties: { query: { type: "string", description: "名称、拼音或代码，如：茅台、600519、宁德" } }, required: ["query"] },
    run: async (a) => {
      const list = await EM.search(a.query);
      return { text: list.map((s) => `${s.name}(${s.code}) secid=${s.secid} [${s.type}]`).join("\n") || "无结果", preview: list, summary: `“${a.query}” → ${list.length} 个结果` };
    },
  },
  {
    name: "get_quote", desc: "实时行情快照：最新价、涨跌幅、开高低、成交额、换手、市盈率、市净率、市值。",
    params: { type: "object", properties: { secid: { type: "string", description: "如 1.600519（沪）0.000858（深）116.00700（港）" } }, required: ["secid"] },
    run: async (a) => {
      const q = await EM.quote(a.secid);
      const text = `${q.name}(${q.code}) 现价${q.price} ${pct(q.changePct)} 开${q.open} 高${q.high} 低${q.low} 昨收${q.prevClose} 成交额${yi(q.amount)} 换手${q.turnover}% 量比${q.volumeRatio} PE(动)${q.pe} PB${q.pb} 总市值${yi(q.totalCap)} 流通${yi(q.floatCap)} 振幅${q.amplitude}%`;
      return { text, data: q, preview: [["现价", q.price], ["涨跌幅", pct(q.changePct)], ["成交额", yi(q.amount)], ["PE / PB", `${q.pe} / ${q.pb}`], ["总市值", yi(q.totalCap)]], summary: `${q.name} ${q.price} ${pct(q.changePct)}` };
    },
  },
  {
    name: "get_kline", desc: "日 K 线并本地计算：5/20/60/120 日涨跌幅、年化波动率、最大回撤、MA5/20/60、20 日均成交额。做走势、风险、技术分析时用。",
    params: { type: "object", properties: { secid: { type: "string" }, days: { type: "integer", description: "取最近多少个交易日，默认 120，最多 250" } }, required: ["secid"] },
    run: async (a) => {
      const days = clamp(a.days || 120, 5, 250);
      const k = await EM.kline(a.secid, days);
      const s = stats(k.rows);
      const text = `${k.name} 日线 ${s.from}~${s.to}（${s.days} 日）收盘${s.last}
涨跌幅: 5日${pct(s.ret5)} 20日${pct(s.ret20)} 60日${pct(s.ret60)} 120日${pct(s.ret120)}
年化波动率${s.vol20.toFixed(1)}% 区间最大回撤${s.maxDrawdown.toFixed(2)}% 区间高${s.windowHigh} 低${s.windowLow}
MA5=${s.ma5?.toFixed(2)} MA20=${s.ma20?.toFixed(2)} MA60=${s.ma60?.toFixed(2)} 20日均成交额${yi(s.avgAmount20)}
最近5日: ${k.rows.slice(-5).map((r) => `${r.date.slice(5)}收${r.close}(${pct(r.pct)})`).join("，")}`;
      return { text, data: { stats: s, rows: k.rows.slice(-60) }, preview: [["20日涨跌", pct(s.ret20)], ["年化波动", `${s.vol20.toFixed(1)}%`], ["最大回撤", `${s.maxDrawdown.toFixed(2)}%`], ["MA20", s.ma20?.toFixed(2)]], summary: `${k.name} ${days} 日日线 + 统计` };
    },
  },
  {
    name: "get_financials", desc: "最近几期财报（按报告期）：营收与同比、归母净利与同比、毛利率、净利率、ROE、EPS。",
    params: { type: "object", properties: { code: { type: "string", description: "6 位股票代码，如 600519" }, count: { type: "integer", description: "期数，默认 6" } }, required: ["code"] },
    run: async (a) => {
      const rows = await EM.financials(a.code, clamp(a.count || 6, 1, 12));
      const text = rows.map((r) => `${r.reportDate}: 营收${yi(r.revenue)}(${pct(r.revenueYoy)}) 归母净利${yi(r.netProfit)}(${pct(r.profitYoy)}) 毛利率${r.grossMargin?.toFixed(1)}% 净利率${r.netMargin?.toFixed(1)}% ROE${r.roe?.toFixed(1)}% EPS${r.eps}`).join("\n") || "无财报数据";
      return { text, data: rows, preview: rows.slice(0, 3).map((r) => [r.reportDate, `营收 ${yi(r.revenue)}`, `净利 ${pct(r.profitYoy)}`]), summary: `财报 ${rows.length} 期` };
    },
  },
  {
    name: "get_news", desc: "按关键词取最新新闻（按时间排序）。一般用公司名作关键词。",
    params: { type: "object", properties: { query: { type: "string" }, count: { type: "integer", description: "条数，默认 8" } }, required: ["query"] },
    run: async (a) => {
      const list = await EM.news(a.query, clamp(a.count || 8, 1, 15));
      const text = list.map((n, i) => `[${i + 1}] ${n.date} ${n.media}《${n.title}》`).join("\n") || "无新闻";
      return { text, data: list, preview: list.slice(0, 3).map((n) => [n.date.slice(5, 16), n.title.slice(0, 22)]), summary: `新闻 ${list.length} 条` };
    },
  },
  {
    name: "get_money_flow", desc: "最近 N 日主力资金净流入（大单/超大单），判断资金是否持续进出。",
    params: { type: "object", properties: { secid: { type: "string" }, days: { type: "integer", description: "默认 10" } }, required: ["secid"] },
    run: async (a) => {
      const rows = await EM.flow(a.secid, clamp(a.days || 10, 2, 60));
      const sum = rows.reduce((s, r) => s + r.main, 0);
      const pos = rows.filter((r) => r.main > 0).length;
      const text = rows.map((r) => `${r.date} 主力净流入${yi(r.main)}（超大单${yi(r.superBig)} 大单${yi(r.big)}）`).join("\n") + `\n合计主力净${sum >= 0 ? "流入" : "流出"}${yi(Math.abs(sum))}，${pos}/${rows.length} 日为净流入`;
      return { text, data: rows, preview: [["区间主力净额", yi(sum)], ["净流入天数", `${pos}/${rows.length}`], ["最新一日", yi(rows.at(-1)?.main)]], summary: `资金流 ${rows.length} 日，净${sum >= 0 ? "流入" : "流出"}${yi(Math.abs(sum))}` };
    },
  },
  {
    name: "get_market_overview", desc: "大盘指数（上证/深证/创业板/科创50/沪深300/中证500）与当日涨幅榜、跌幅榜前 8。问大盘、市场情绪时用。",
    params: { type: "object", properties: {} },
    run: async () => {
      const m = await EM.market();
      const text = `指数: ${m.indices.map((i) => `${i.name}${i.price}(${pct(i.changePct)})`).join("，")}\n涨幅榜: ${m.top.map((t) => `${t.name}(${pct(t.changePct)})`).join("，")}\n跌幅榜: ${m.bottom.map((t) => `${t.name}(${pct(t.changePct)})`).join("，")}（${m.asOf}）`;
      return { text, data: m, preview: m.indices.slice(0, 3).map((i) => [i.name, i.price, pct(i.changePct)]), summary: `大盘 ${m.indices.map((i) => pct(i.changePct)).join(" / ")}` };
    },
  },
];
const toolByName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

// ───────────────────── 本地全市场名称索引（把标的人句子里认出来） ─────────────────────
// 东方财富的 suggest 接口对整句返回 0 条，所以这里一次性拉全市场名称做本地匹配。
const BOARDS = [
  { fs: "m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048", type: "A股" },
  { fs: "b:MK0021,b:MK0022,b:MK0023,b:MK0024", type: "ETF" },
  { fs: "m:1+s:2,m:0+t:5", type: "指数" },
];
const CACHE_DIR = join(ROOT, "cache");
const CACHE_FILE = join(CACHE_DIR, "stock-index.json");
let IDX = null, IDX_AT = 0, IDX_P = null;

const clistURL = (fs, pn) =>
  `https://push2.eastmoney.com/api/qt/clist/get?pn=${pn}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&fs=${fs}&fields=f12,f13,f14`;

async function fetchBoard({ fs, type }) {
  const pageData = (j) => (j?.data?.diff || []).map((d) => ({ code: String(d.f12), name: d.f14, secid: `${d.f13}.${d.f12}`, type }));
  const first = await getJSON(clistURL(fs, 1)).catch(() => null);
  const out = pageData(first);
  const pages = Math.min(120, Math.ceil((first?.data?.total || 0) / 100));
  for (let p = 2; p <= pages; p += 6) {
    const batch = [];
    for (let k = 0; k < 6 && p + k <= pages; k++) batch.push(getJSON(clistURL(fs, p + k)).catch(() => null));
    for (const j of await Promise.all(batch)) out.push(...pageData(j));
  }
  return out;
}

async function ensureIndex() {
  if (IDX && Date.now() - IDX_AT < 6 * 3600e3) return IDX;
  if (IDX_P) return IDX_P;
  IDX_P = (async () => {
    try {
      const j = JSON.parse(await readFile(CACHE_FILE, "utf8"));
      if (Array.isArray(j.items) && j.items.length > 500 && Date.now() - j.at < 6 * 3600e3) {
        IDX = j.items; IDX_AT = j.at; GRAM = buildGram(IDX); return IDX;
      }
    } catch {}
    const parts = await Promise.all(BOARDS.map((b) => fetchBoard(b).catch(() => [])));
    IDX = parts.flat();
    IDX_AT = Date.now();
    GRAM = buildGram(IDX);
    try { await mkdir(CACHE_DIR, { recursive: true }); await writeFile(CACHE_FILE, JSON.stringify({ at: IDX_AT, items: IDX })); } catch {}
    return IDX;
  })().finally(() => { IDX_P = null; });
  return IDX_P;
}

/** 最长公共子串：返回在 text 中的位置与长度 */
function lcs(text, name) {
  let best = 0, bs = 0, be = 0;
  for (let i = 0; i < text.length; i++) {
    for (let j = 0; j < name.length; j++) {
      let k = 0;
      while (i + k < text.length && j + k < name.length && text[i + k] === name[j + k]) k++;
      if (k > best) { best = k; bs = i; be = i + k; }
    }
  }
  return { len: best, s: bs, e: be };
}

const codeMkt = (c) => (/^[659]/.test(c) ? "1" : "0");
const isFundLike = (t) => /ETF|基金|指数/.test(t || "");

// 泛词否决表：这些词即使能在某个名字里找到，也不是用户想要的那只标的
const STOP_FRAG = new Set([
  "股票", "今天", "明天", "昨天", "现在", "目前", "最近", "近期", "本周", "上周", "今年", "去年", "全年", "季度",
  "大盘", "市场", "板块", "指数", "基金", "标的", "行情", "走势", "分析", "研究", "估值", "资金", "主力", "新闻",
  "财报", "业绩", "风险", "对比", "比较", "价格", "股价", "净值", "成分", "权重", "交易", "成交", "换手", "涨跌",
  "涨停", "跌停", "龙头", "概念", "主题", "行业", "公司", "个股", "机会", "建议", "如何", "什么", "哪些", "哪个",
  "帮我", "看看", "一下", "这只", "这个", "那个", "怎么", "可以", "是否", "值得", "关注", "多少", "为什么",
]);
let GRAM = null;
// 只由品种后缀/空泛字组成、不指向具体标的的片段（如把「半导体ETF和芯片ETF」里的 "ETF" 当名字）
const JUNK_FRAG = /^(etf|lof|qdii|reits?|etp|基金|指数|股份|集团|控股|科技|产业|主题|概念|市场|行业|龙头|板块|股票|证券|能源|电力|医药|生物|汽车|消费|传媒|军工|地产|黄金|有色|煤炭|化工|钢铁|建材|机械|电子|通信|软件|芯片|半导体|电池|光伏|银行|保险|信托|期货|债券)$/i;
function buildGram(items) {
  const m = new Map();
  for (const e of items) {
    for (let i = 0; i + 2 <= e.name.length; i++) {
      const g = e.name.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
  }
  return m;
}
/** 这个两字片段是不是过于通用（出现在大量名字里） */
const tooGeneric = (f) => STOP_FRAG.has(f) || ((GRAM?.get(f) || 0) >= 20);

/** 从一句话里认出标的（只认明确点名的；泛词/主题词不算点名） */
async function pickStocks(text) {
  const idx = await ensureIndex().catch(() => []);
  const picked = [];
  const add = (item) => {
    if (!item || picked.length >= 3) return;
    if (picked.some((p) => p.secid === item.secid)) return;
    picked.push(item);
  };
  const hitCode = (code, at) => ({ _s: at, _e: at + code.length });

  for (const code of new Set(text.match(/\b\d{6}\b/g) || [])) {
    const at = text.indexOf(code);
    const e = idx.find((x) => x.code === code);
    add(e ? { ...e, ...hitCode(code, at) } : { code, name: code, secid: `${codeMkt(code)}.${code}`, type: "A股", ...hitCode(code, at) });
  }
  if (idx.length) {
    const cands = [];
    for (const e of idx) {
      if (picked.some((p) => p.secid === e.secid)) continue;
      const l = lcs(text, e.name);
      if (l.len < 2) continue;
      const frag = text.slice(l.s, l.e);
      const isIndex = e.type === "指数";
      // 两字片段：泛词/高频片段/指数名一律不要
      if (l.len === 2 && (tooGeneric(frag) || isIndex)) continue;
      // 指数名：至少 4 个字才认（沪深300 / 上证指数 / 创业板指），避免“超大盘”这类误命中
      if (isIndex && l.len < 4) continue;
      // 命中的是一片“主题词/行业词”而不是具体名字（如只说“半导体”“通信”）→ 不算点名，交给主题逻辑
      if (isThemeWord(frag)) continue;
      // 只命中「ETF」「股份」「科技」这类空泛后缀 → 不是点名
      if (JUNK_FRAG.test(frag)) continue;
      cands.push({ ...e, _s: l.s, _e: l.e, _len: l.len });
    }
    cands.sort((a, b) => b._len - a._len || a.name.length - b.name.length);
    for (const c of cands) {
      if (picked.length >= 3) break;
      if (picked.some((p) => c._s < p._e && c._e > p._s)) continue; // 同一个词的重叠匹配
      add(c);
    }
  }
  return picked.map(({ _s, _e, _len, ...rest }) => rest);
}

/* ── 主题：用户说的是行业/板块（白酒、通信、半导体…）时，挑该主题下成交额最大的 3 只 ETF 综合调研 ── */
const THEMES = [
  { key: "market", label: "大盘与指数", words: /大盘|大市|指数|上证|深证|创业板|科创50|沪深300|中证|两市|a股|全市场/i, market: true, send: "大盘现在怎么样，哪些板块领涨" },
  { key: "baijiu", label: "白酒", words: /白酒|酒类|中证酒/, re: /白酒|中证酒|酒ETF|食品饮料/, send: "白酒板块现在什么情况" },
  { key: "telecom", label: "通信", words: /通信|5G|光模块|运营商|电信/, re: /通信|5G|光模块/, send: "通信板块现在什么情况" },
  { key: "semi", label: "半导体", words: /半导体|芯片|晶圆|封测/, re: /半导体|芯片/, send: "半导体板块现在什么情况" },
  { key: "newenergy", label: "新能源", words: /新能源|锂电|电池|储能|锂矿|动力电池/, re: /新能源|锂电|电池|储能/, send: "新能源板块现在什么情况" },
  { key: "pv", label: "光伏", words: /光伏|硅料|逆变器/, re: /光伏|太阳能/, send: "光伏板块现在什么情况" },
  { key: "defense", label: "军工", words: /军工|国防|航天|航空发动机/, re: /军工|国防/, send: "军工板块现在什么情况" },
  { key: "pharma", label: "医药医疗", words: /医药|医疗|创新药|生物医药|疫苗|药/, re: /医药|医疗|创新药|生物/, send: "医药医疗板块现在什么情况" },
  { key: "broker", label: "券商", words: /券商|证券|投行/, re: /证券|券商/, send: "券商板块现在什么情况" },
  { key: "bank", label: "银行", words: /银行/, re: /银行/, send: "银行板块现在什么情况" },
  { key: "estate", label: "地产", words: /地产|房地产|物业/, re: /地产|房地产/, send: "地产板块现在什么情况" },
  { key: "metal", label: "有色稀土", words: /有色|稀土|铜|铝|锂矿/, re: /有色|稀土/, send: "有色板块现在什么情况" },
  { key: "coal", label: "煤炭", words: /煤炭|焦煤|动力煤/, re: /煤炭/, send: "煤炭板块现在什么情况" },
  { key: "auto", label: "汽车", words: /汽车|整车|智能驾驶|车/, re: /汽车|智能车/, send: "汽车板块现在什么情况" },
  { key: "ai", label: "AI 与算力", words: /人工智能|ai|算力|大模型|云计算|数据中心|服务器/i, re: /人工智能|云计算|算力|科技.*AI/i, send: "AI 算力方向现在什么情况" },
  { key: "consumer", label: "消费", words: /消费|食品饮料|家电|零售/, re: /消费|食品饮料/, send: "消费板块现在什么情况" },
  { key: "dividend", label: "红利高股息", words: /红利|高股息|股息/, re: /红利|股息/, send: "红利板块现在什么情况" },
  { key: "hk", label: "港股", words: /港股|恒生|恒指/, re: /恒生|港股|H股/, send: "港股现在什么情况" },
  { key: "gold", label: "黄金贵金属", words: /黄金|贵金属|白银/, re: /黄金|贵金属/, send: "黄金板块现在什么情况" },
  { key: "robot", label: "机器人", words: /机器人|人形机器人|减速器/, re: /机器人/, send: "机器人板块现在什么情况" },
  { key: "media", label: "传媒游戏", words: /传媒|游戏|影视|广告/, re: /传媒|游戏/, send: "传媒板块现在什么情况" },
  { key: "power", label: "电力公用", words: /电力|电网|公用事业|核电|水电/, re: /电力|公用/, send: "电力板块现在什么情况" },
  { key: "agri", label: "农业养殖", words: /农业|养殖|猪|饲料|种业/, re: /农业|养殖|畜牧/, send: "农业板块现在什么情况" },
];
const themeRe = new RegExp(THEMES.map((t) => t.words.source).join("|"), "i");
const isThemeWord = (frag) => !!frag && themeRe.test(frag);
function findTheme(text) { return THEMES.find((t) => t.words.test(text)); }

/** 主题下成交额最大的 3 只 ETF（先取前 12 个候选的行情，按成交额排序） */
async function themeStocks(theme) {
  const idx = await ensureIndex().catch(() => []);
  const cands = idx.filter((e) => (e.type === "ETF" || /ETF/.test(e.name)) && theme.re.test(e.name)).slice(0, 12);
  if (!cands.length) return [];
  const qs = await Promise.allSettled(cands.map((c) => EM.quote(c.secid)));
  return cands
    .map((c, i) => ({ ...c, type: "ETF", amount: qs[i].status === "fulfilled" ? qs[i].value.amount || 0 : 0 }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3)
    .map(({ amount, ...rest }) => rest);
}

const WATCH_RE = /自选|收藏|股票池|我的池|这些票|这些股票|这批|批量|全部持仓|我的组合/i;
/**
 * 决定这次到底研究谁。顺序：
 * 1 点名（代码/全名）→ 2 主题词（行业/板块）→ 3 自选清单（"我的自选"）→ 4 用户亲手在右栏选的标的 → 5 同一对话的追问 → 6 都没有，返回选项让用户挑
 */
async function resolveTargets(text, focus, followUp, watchlist) {
  const named = await pickStocks(text).catch(() => []);
  if (named.length) return { mode: "named", stocks: named };

  let theme = findTheme(text);
  // “半导体ETF”这类既是主题又带 ETF 字样的，走主题聚合更合理（除非已点名具体代码）
  if (theme && theme.market) return { mode: "market", theme: theme.label, stocks: [] };
  if (theme && theme.re) {
    const stocks = await themeStocks(theme).catch(() => []);
    if (stocks.length) return { mode: "theme", theme: theme.label, stocks };
  }

  const wl = Array.isArray(watchlist) ? watchlist.filter((x) => x && x.secid) : [];
  if (wl.length && WATCH_RE.test(text)) {
    return { mode: "watchlist", total: wl.length, stocks: wl.slice(0, 12).map((x) => ({ ...x, type: x.type || "" })) };
  }

  if (focus?.secid && focus.userPicked) return { mode: "focus", stocks: [{ ...focus, type: focus.type || "A股" }] };
  if (focus?.secid && followUp) return { mode: "followup", stocks: [{ ...focus, type: focus.type || "A股" }] };
  return { mode: "need", stocks: [] };
}

const NEED_OPTIONS = [
  { label: "大盘与指数", send: "大盘现在怎么样，哪些板块领涨？" },
  { label: "白酒", send: "白酒板块现在什么情况？" },
  { label: "通信", send: "通信板块现在什么情况？" },
  { label: "半导体", send: "半导体板块现在什么情况？" },
  { label: "新能源", send: "新能源板块现在什么情况？" },
  { label: "医药", send: "医药医疗板块现在什么情况？" },
];

/** 把若干标的的实时数据打包成一段文本，直接喂给模型 */
async function packContext(picked, send, onDone) {
  const blocks = [];
  for (const p of picked) {
    send("status", { label: "本地取数", detail: `${p.name} ${p.code}` });
    const fund = isFundLike(p.type);
    const [q, k, fl, n, f] = await Promise.allSettled([
      EM.quote(p.secid), EM.kline(p.secid, 130), EM.flow(p.secid, 20), EM.news(p.name, 6),
      fund ? Promise.resolve([]) : EM.financials(p.code, 6),
    ]);
    const lines = [`【${p.name}(${p.code})｜${p.type}｜secid=${p.secid}】`];
    if (q.status === "fulfilled") {
      const v = q.value;
      lines.push(`实时行情: 现价${v.price} 涨跌${pct(v.changePct)}(${v.change >= 0 ? "+" : ""}${v.change}) 开${v.open} 高${v.high} 低${v.low} 昨收${v.prevClose} 成交额${yi(v.amount)} 量比${v.volumeRatio} 换手${v.turnover}% PE(动)${v.pe ?? "无"} PB${v.pb ?? "无"} 总市值${yi(v.totalCap)} 振幅${v.amplitude}%`);
    }
    if (k.status === "fulfilled") {
      const st = stats(k.value.rows);
      lines.push(`走势(${st.days}日 ${st.from}~${st.to}): 5日${pct(st.ret5)} 20日${pct(st.ret20)} 60日${pct(st.ret60)} 120日${pct(st.ret120)} 年化波动${st.vol20.toFixed(1)}%(按区间全部日收益计算) 最大回撤${st.maxDrawdown.toFixed(2)}% 区间高${st.windowHigh} 低${st.windowLow} MA5 ${st.ma5?.toFixed(2)} MA20 ${st.ma20?.toFixed(2)} MA60 ${st.ma60?.toFixed(2)} 20日均额${yi(st.avgAmount20)}`);
      lines.push(`近10个交易日收盘: ${k.value.rows.slice(-10).map((r) => `${r.date.slice(5)} ${r.close}(${pct(r.pct)})`).join("，")}`);
    }
    if (fl.status === "fulfilled" && fl.value.length) {
      const rows = fl.value, sum = rows.reduce((a, r) => a + r.main, 0), pos = rows.filter((r) => r.main > 0).length;
      lines.push(`主力资金(${rows.length}日): 合计净${sum >= 0 ? "流入" : "流出"}${yi(Math.abs(sum))}，${pos}/${rows.length}日为净流入；近5日 ${rows.slice(-5).map((r) => `${r.date.slice(5)} ${r.main >= 0 ? "+" : "-"}${yi(Math.abs(r.main))}`).join("，")}`);
    }
    if (f.status === "fulfilled" && f.value.length) {
      lines.push(`财报: ${f.value.map((r) => `${r.reportDate} 营收${yi(r.revenue)}(${pct(r.revenueYoy)}) 归母净利${yi(r.netProfit)}(${pct(r.profitYoy)}) 毛利率${r.grossMargin?.toFixed(1)}% ROE${r.roe?.toFixed(1)}% EPS${r.eps}`).join(" ｜ ")}`);
    } else if (fund) {
      lines.push("财报: 该标的是 ETF/指数，没有财报与市盈率，不要套用 PE/PB/ROE，改用净值、跟踪指数与成交额分析");
    }
    if (n.status === "fulfilled" && n.value.length) {
      lines.push(`新闻: ${n.value.map((x, i) => `[${i + 1}]${x.date} ${x.media}《${x.title}》`).join(" ")}`);
    }
    blocks.push(lines.join("\n"));
    onDone?.();
    send("tool", {
      name: "本地取数", args: { secid: p.secid }, data: { secid: p.secid },
      summary: `已附带 ${p.name} 的行情 / 走势 / ${fund ? "" : "财报 / "}资金 / 新闻`,
      preview: q.status === "fulfilled"
        ? [["现价", q.value.price], ["涨跌", pct(q.value.changePct)], ["成交额", yi(q.value.amount)], ["PE", q.value.pe ?? "—"]]
        : [],
    });
  }
  return blocks.join("\n\n");
}

// ───────────────────────────── 大模型调用 ─────────────────────────────
function authHeaders(apiKey) {
  return { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };
}
async function llmError(res) {
  const body = await res.text();
  let msg = body.slice(0, 400);
  try {
    const j = JSON.parse(body);
    msg = j?.error?.message || j?.message || j?.detail || msg;
  } catch {}
  return Object.assign(new Error(`模型服务返回 ${res.status}：${msg}`), { status: res.status, body });
}

/** Chat Completions（含工具调用）。onText/onTool 回调。toolsUnsupported 时抛出带 code 的错误。 */
async function chatOnce(s, messages, tools, onText) {
  const body = { model: s.model, messages, stream: true, temperature: s.temperature };
  if (tools) body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.desc, parameters: t.params } }));
  if (s.reasoning && s.reasoning !== "default") body.reasoning_effort = s.reasoning;
  const res = await fetch(`${s.baseUrl.replace(/\/$/, "")}/chat/completions`, { method: "POST", headers: authHeaders(s.apiKey), body: JSON.stringify(body) });
  if (!res.ok) throw await llmError(res);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "", content = "", calls = [], finish = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      const l = line.trim();
      if (!l.startsWith("data:")) continue;
      const d = l.slice(5).trim();
      if (d === "[DONE]") continue;
      let j;
      try { j = JSON.parse(d); } catch { continue; }
      const delta = j.choices?.[0]?.delta;
      if (delta?.content) { content += delta.content; onText?.(delta.content); }
      for (const c of delta?.tool_calls || []) {
        const i = c.index ?? 0;
        calls[i] = calls[i] || { id: "", name: "", arguments: "" };
        if (c.id) calls[i].id = c.id;
        if (c.function?.name) calls[i].name += c.function.name;
        if (c.function?.arguments) calls[i].arguments += c.function.arguments;
      }
      if (j.choices?.[0]?.finish_reason) finish = j.choices[0].finish_reason;
    }
  }
  return { content, calls: calls.filter(Boolean), finish };
}

/** OpenAI Responses API（含 function 工具）。 */
async function responsesOnce(s, input, tools, onText) {
  const body = { model: s.model, input, stream: true, instructions: s.instructions, temperature: s.temperature };
  if (tools) body.tools = tools.map((t) => ({ type: "function", name: t.name, description: t.desc, parameters: t.params }));
  if (s.reasoning && s.reasoning !== "default") body.reasoning = { effort: s.reasoning };
  const res = await fetch(`${s.baseUrl.replace(/\/$/, "")}/responses`, { method: "POST", headers: authHeaders(s.apiKey), body: JSON.stringify(body) });
  if (!res.ok) throw await llmError(res);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "", content = "", calls = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const d = line.slice(5).trim();
      if (!d || d === "[DONE]") continue;
      let j;
      try { j = JSON.parse(d); } catch { continue; }
      if (j.type === "response.output_text.delta") { content += j.delta; onText?.(j.delta); }
      if (j.type === "response.output_item.done" && j.item?.type === "function_call")
        calls.push({ id: j.item.call_id, name: j.item.name, arguments: j.item.arguments });
      if (j.type === "error" || j.type === "response.failed") throw new Error(j.error?.message || j.response?.error?.message || "Responses 流返回错误");
    }
  }
  return { content, calls };
}

/** 不依赖 function calling：把当前标的的数据直接拼进上下文。 */
async function buildContext(focus, send) {
  return packContext(focus?.secid ? [{ ...focus, type: focus.type || "A股" }] : [], send);
}

// ───── 模型把工具当文本输出时的兜底（<tool_call>{...}</tool_call>） ─────
const ALIAS = {
  get_stock_quote: "get_quote", get_quote: "get_quote", quote: "get_quote", get_price: "get_quote", stock_quote: "get_quote",
  get_kline: "get_kline", get_stock_kline: "get_kline", kline: "get_kline", get_history: "get_kline", get_daily: "get_kline",
  get_financials: "get_financials", get_stock_financials: "get_financials", financials: "get_financials", get_finance: "get_financials",
  get_fund_flow: "get_money_flow", get_money_flow: "get_money_flow", get_capital_flow: "get_money_flow", money_flow: "get_money_flow", fund_flow: "get_money_flow",
  get_stock_news: "get_news", get_news: "get_news", news: "get_news", get_announcement: "get_news",
  search_stock: "search_stock", find_stock: "search_stock", search: "search_stock",
  get_market_overview: "get_market_overview", get_market: "get_market_overview", market: "get_market_overview", get_index: "get_market_overview",
};
const XML_RE = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|(?=<tool_call>)|$)/g;

function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }

/** 从模型正文里抽出它「以为」调用的工具，并把参数收敛成我们工具的真实签名 */
function parseXmlCalls(text) {
  const out = [];
  for (const m of String(text || "").matchAll(XML_RE)) {
    let body = m[1].trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    const j = safeJSON(body);
    if (!j || typeof j !== "object") continue;
    const raw = j.name || j.tool || j.function?.name || j.function;
    const name = ALIAS[String(raw || "").toLowerCase()] || String(raw || "");
    let args = j.arguments ?? j.parameters ?? j.args ?? j.input ?? {};
    if (typeof args === "string") args = safeJSON(args) || {};
    const o = { ...args };
    if (!o.secid && o.code) {
      const c = String(o.code).replace(/\D/g, "").padStart(6, "0");
      o.secid = `${codeMkt(c)}.${c}`;
    }
    if (o.days && typeof o.days === "string") o.days = Number(o.days) || 120;
    if (o.limit && !o.count) o.count = Number(o.limit) || 6;
    if (o.query == null) o.query = o.keyword ?? o.name ?? o.text ?? o.symbol;
    if (!name || !toolByName[name]) continue;
    out.push({ name, args: o });
  }
  return out;
}
const stripXml = (t) => String(t || "").replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, "").replace(/<\/tool_call>/g, "").trim();


/* ── 研究工作流模板（对应 TradingAgents 的 skills，本地注入方法要求，不额外取数） ── */
const TEMPLATES = {
  snapshot: {
    name: "个股快照（company-snapshot）",
    recipe: `按“快照”写法输出，不要展开成深度报告：
1. 这公司是做什么的、多大（市值/行业），一句话；
2. 现在价格在哪、最近一个月怎么走的（含 5/20 日涨跌、20 日均额）；
3. 市场怎么给它定价（PE/PB 与营收利润增速的关系，一句）；
4. 最近能确认的事件与新闻（只写有出处的）；
5. 一句话：眼下的状态是强、弱还是僵持。
每块 1-2 句，总长 300 字内，不要给买卖建议。`,
  },
  tech: {
    name: "技术面分析（technical-analysis）",
    recipe: `按技术面写法输出。只谈价格行为，不谈财报估值：
1. 趋势：现价与 MA5/MA20/MA60 的关系，多头排列还是空头排列，MA60 是分水岭；
2. 动量：5/20/60/120 日涨跌的方向与力度，是否有加速；
3. 波动：年化波动、最大回撤、区间高低点，现在处于区间什么位置；
4. 量能：成交额 vs 20 日均额、量比、换手，涨跌有没有量配合；
5. 关键价位：写清支撑与压力各一档（用数据里的均线/区间高低/整数关口推算，并注明是推算）；
6. 结尾：这套技术结构“成立/不成立”的观察阈值。
把指标当“价格行为的证据”而不是买卖信号，明确写“（推断）”部分。400 字内。`,
  },
  risk: {
    name: "风险评估（risk-assessment）",
    recipe: `按风险评估写法输出，语气要冷：
1. 价格风险：年化波动、最大回撤、距区间低点的距离，最坏情况大概什么量级；
2. 资金风险：主力资金 20 日方向、近 5 日节奏，是趋势性流出还是单日脉冲；
3. 事件风险：财报/公告/政策/行业周期里能读到的不利项（没有就写“数据未覆盖”）；
4. 流动性：成交额与换手能否承接仓位；
5. 「失效条件」独立成节：哪 3 个可观察信号出现，就说明持有逻辑已经不成立，每个信号给具体数值或日期；
6. 一句话：这个标的的风险等级（低/中/高）与最该盯的一件事。
不要安慰，不要写“长期看好”。400 字内。`,
  },
  scenario: {
    name: "情景分析（scenario-analysis）",
    recipe: `按情景分析写法输出，用三个情景替代单一结论：
1. 基准情景：最可能发生什么，依据哪几条数据，对应的价格/估值大致区间；
2. 乐观情景：需要哪个驱动兑现（业绩、政策、资金、行业景气），能推到哪，凭什么；
3. 悲观情景：哪个风险先爆（趋势破位、资金撤离、业绩不及预期），会跌到哪；
4. 每个情景都要给出「看到什么就算正在兑现」的可观察信号（具体价位、指标或事件）；
5. 最后一段：三个情景的概率倾斜方向（哪边更厚），以及最便宜的应对方式。
三个情景的驱动必须真的不同，不要只改幅度。不要给确定性预测。450 字内。`,
  },
};

const WATCH_RULES = `【批量分析「用户自选」的写法】
1. 先给一张排序表：名次｜名称(代码)｜现价/涨跌｜5日/20日｜强弱判定（强/中/弱）｜建议动作（先买/观察/回避）。表里必须覆盖下面给出的每一只。
2. 再逐只一句话理由（不超过 40 字），说明为什么排这个名次。
3. 最后给组合建议：如果只有一笔钱先买哪 2–3 只、合计仓位上限多少、组合里哪些是重复的下注（同主题不要买两只）。`;

const SYSTEM_BASE = `你是一名严谨的 A 股 / 港股 / ETF 研究员，在「盘问」研究台里工作。
规则：
1. 只依据下方【已由本地服务取回的数据】作答，每个数字后面标注 [本地取数]；数据里没有的，明说“数据未覆盖”，绝对不要编造或推算数字。
2. 禁止输出 <tool_call>、JSON 工具调用或任何“我正在调用工具”的过程性文字——数据已经全部取回，直接写分析结论。
3. 行情单位是元，成交额已是中文单位；涨跌幅带正负号，红涨绿跌。
4. 用中文 Markdown：先给一句结论，再分点说明，对比时用表格。控制在 400 字内，除非用户要求深入。
5. ETF / 指数没有财报与市盈率，不要套用 PE/PB/ROE，改用净值、跟踪指数、成交额与资金分析。
6. 末尾加一行“数据：东方财富（免费公开接口，可能延迟 15 分钟）”，并提示不构成投资建议。`;

/** 批量看自选：每只只取「行情 + 90 根日 K + 10 日资金」，拼成紧凑表格，避免上下文爆炸 */
const pnum = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : "—");
async function packWatchlist(stocks, send, onDone) {
  const lines = new Array(stocks.length);
  let idx = 0;
  const worker = async () => {
    while (idx < stocks.length) {
      const i = idx++, p = stocks[i];
      send("status", { label: "批量取数", detail: `${i + 1}/${stocks.length} ${p.name}` });
      try {
        const fund = isFundLike(p.type);
        const [q, k, fl] = await Promise.allSettled([EM.quote(p.secid), EM.kline(p.secid, 90), EM.flow(p.secid, 10)]);
        const qv = q.status === "fulfilled" ? q.value : null;
        const st = k.status === "fulfilled" ? stats(k.value.rows) : null;
        const flow5 = fl.status === "fulfilled" && fl.value.length ? fl.value.slice(-5).reduce((a, r) => a + r.main, 0) : null;
        const parts = [];
        if (qv) parts.push(`现价${qv.price} 涨${pct(qv.changePct)} 成交额${yi(qv.amount)} 换手${pnum(qv.turnover, 1)}%${fund ? "（ETF，无 PE/PB）" : ` PE${qv.pe ?? "无"} PB${qv.pb ?? "无"} 市值${yi(qv.totalCap)}`}`);
        if (st && (Number.isFinite(st.ma20) || Number.isFinite(st.ret20))) parts.push(`5日${pct(st.ret5)} 20日${pct(st.ret20)} 60日${pct(st.ret60)} 年化波动${pnum(st.vol20)}% 区间回撤${pnum(st.maxDrawdown)}% MA20 ${pnum(st.ma20, 2)} MA60 ${pnum(st.ma60, 2)} 20日均额${yi(st.avgAmount20)}`);
        if (flow5 !== null) parts.push(`近5日主力${flow5 >= 0 ? "净流入" : "净流出"}${yi(Math.abs(flow5))}`);
        lines[i] = `${i + 1}. ${p.name}(${p.code}${p.type ? "·" + p.type : ""})｜` + (parts.join("｜") || "未取到有效数据");
      } catch (e) {
        lines[i] = `${i + 1}. ${p.name}(${p.code})｜取数失败：${e.message}`;
        console.error(`[watchlist] ${p.name} ${p.code} 取数失败：${e.message}`);
      }
      onDone?.();
    }
  };
  await Promise.all([0, 1, 2, 3].map(worker));
  send("tool", { name: "本地取数", args: {}, summary: `已附带自选 ${stocks.length} 只标的的行情 / 走势 / 资金`, preview: [["标的数", stocks.length], ["口径", "90 日 K + 5 日资金"]] });
  return lines.filter(Boolean).join("\n");
}

/** 统一的取数入口：认标的 → 拉数据 → 拼数据块。返回 need 表示还没认准标的，要问用户。 */
async function gatherContext(user, body, send, onStep) {
  const resolved = await resolveTargets(user, body.focus, body.followUp === true, body.watchlist).catch(() => ({ mode: "need", stocks: [] }));
  if (resolved.mode === "need") return { need: true };
  const picked = resolved.stocks || [];
  if (resolved.mode === "theme") send("status", { label: "按主题取数", detail: `${resolved.theme} · 成交额前 ${picked.length} 只 ETF` });
  const ctx = resolved.mode === "watchlist"
    ? await packWatchlist(picked, send, onStep)
    : await packContext(picked, send, onStep);

  let marketBlock = "";
  try {
    const m = await EM.market();
    marketBlock = `【大盘｜${m.asOf}】${m.indices.map((i) => `${i.name}${i.price}(${pct(i.changePct)})`).join("，")}；涨幅榜 ${m.top.slice(0, 6).map((t) => `${t.name}(${pct(t.changePct)})`).join("，")}；跌幅榜 ${m.bottom.slice(0, 6).map((t) => `${t.name}(${pct(t.changePct)})`).join("，")}`;
    send("tool", { name: "本地取数", args: {}, summary: "已附带大盘指数与涨跌榜", preview: m.indices.slice(0, 3).map((i) => [i.name, pct(i.changePct)]) });
  } catch {}

  const note = resolved.mode === "theme"
    ? `【本次问题说的是行业/板块而非具体个股，已按主题「${resolved.theme}」自动选取该主题下成交额最大的 ${picked.length} 只 ETF 综合研究：${picked.map((p) => `${p.name}(${p.code})`).join("、")}。请把这组 ETF 当作该主题的代表来横向比较，不要另外点名其它个股。】`
    : resolved.mode === "market"
      ? "【本次是市场整体问题：用大盘指数、涨跌幅榜与板块强弱作答，不要凭空点名个股。】"
      : resolved.mode === "watchlist"
        ? `【本次是「用户自选清单」批量研究：共 ${resolved.total} 只，下面给出前 ${picked.length} 只（按用户自己排的顺序）。请逐只给结论，不要漏掉任何一只，也不要加入清单之外的标的。${resolved.total > picked.length ? `其余 ${resolved.total - picked.length} 只本轮未取数，请说明可继续下一批。` : ""}】`
        : resolved.mode === "focus"
          ? `【本次沿用用户当前选中的标的：${picked.map((p) => `${p.name}(${p.code})`).join("、")}。】`
          : resolved.mode === "followup"
            ? `【本轮是对上文同一标的的追问，沿用：${picked.map((p) => `${p.name}(${p.code})`).join("、")}。】`
            : "";
  return { resolved, picked, dataBlock: [note, ctx, marketBlock].filter(Boolean).join("\n\n") };
}

async function runAgent(body, send) {
  const s = { ...body.settings };
  // 本地服务（Ollama / vLLM）可以不填 Key
  if (!s.apiKey && !/localhost|127\.0\.0\.1|0\.0\.0\.0/.test(s.baseUrl || "")) throw new Error("还没有配置 API Key，点右上角「模型设置」填写");
  if (!s.model) throw new Error("还没有选择模型");
  s.baseUrl = (s.baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
  const history = body.messages || [];
  const user = history[history.length - 1]?.content || "";
  const useTools = s.useTools === true;
  const sources = [];
  let steps = 0, text = "";
  const onDelta = (t) => { text += t; send("delta", { text: t }); };

  /** 本地取数：认标的 → 拉数据 → 打包成上下文（不依赖模型的 function calling） */
  send("status", { label: "读取本地数据源", detail: "东方财富" });
  const gathered = await gatherContext(user, body, send, () => steps++);
  if (gathered.need) {
    send("need", { title: "还没认准是哪只标的", options: NEED_OPTIONS });
    send("done", { text: "", need: true, options: NEED_OPTIONS, sources: [], steps: 0, asOf: new Date().toLocaleString("zh-CN", { hour12: false }) });
    return;
  }
  const { picked, dataBlock: rawBlock } = gathered;
  const dataBlock = rawBlock;
  const tpl = TEMPLATES[body.template];
  const tplBlock = tpl ? `\n\n【本次任务模板：${tpl.name}】\n${tpl.recipe}\n（模板要求与上面的通用规则冲突时，以模板为准；字数上限也按模板。）` : "";
  const sysContent = `${SYSTEM_BASE}${s.systemPrompt ? "\n\n" + s.systemPrompt : ""}${tplBlock}${gathered.resolved?.mode === "watchlist" ? "\n\n" + WATCH_RULES : ""}

【以下数据已由本地服务从东方财富实时取回，直接据此作答；不要输出任何 <tool_call> 标签，不要假装调用工具】
${dataBlock || "（本次没有取到标的数据，请说明需要哪只标的）"}`;

  const finish = () => {
    text = stripXml(text);
    send("done", { text, sources, steps, asOf: new Date().toLocaleString("zh-CN", { hour12: false }) });
  };

  /** 工具调用路径（仅当用户打开「模型自己调工具」） */
  const runTool = async (call) => {
    const t = toolByName[call.name];
    if (!t) return { ok: false, out: `未知工具 ${call.name}` };
    let args = {};
    try { args = typeof call.arguments === "string" ? JSON.parse(call.arguments || "{}") : call.arguments || {}; } catch {}
    send("status", { label: "调用工具", detail: `${call.name} ${Object.values(args).join(" ")}` });
    try {
      const r = await t.run(args);
      sources.push({ tool: call.name, args, summary: r.summary });
      send("tool", { name: call.name, args, summary: r.summary, preview: r.preview, data: r.data?.stats ? { stats: r.data.stats, rows: r.data.rows?.slice(-3) } : undefined });
      return { ok: true, out: r.text };
    } catch (e) {
      send("tool", { name: call.name, args, summary: `失败：${e.message}`, preview: [], error: true });
      return { ok: false, out: `工具 ${call.name} 调用失败：${e.message}` };
    }
  };

  try {
    if (!useTools) {
      // ── 默认路径：数据已经打包好，模型只需作答 ──
      send("status", { label: "模型撰写分析", detail: `${picked.map((p) => p.name).join("、") || "大盘"}` });
      let messages = [{ role: "system", content: sysContent }, ...history];
      if (s.mode === "responses") await responsesOnce({ ...s, instructions: sysContent }, history, null, onDelta);
      else await chatOnce(s, messages, null, onDelta);

      // 模型若仍把工具当文本输出：执行一次真实工具，把结果补进去再问一轮，并剥掉标签
      const calls = parseXmlCalls(text);
      if (calls.length) {
        send("tool", { name: "本地兜底", args: {}, summary: `模型输出了 ${calls.length} 个伪工具调用，已由本地实际执行`, preview: [] });
        const outs = [];
        for (const c of calls.slice(0, 4)) { steps++; const o = await runTool(c); outs.push(`【${c.name}】${o.out}`); }
        text = ""; send("reset", {});
        messages = [
          { role: "system", content: `${sysContent}\n\n【补充：模型先前输出的 <tool_call> 已由本地服务真实执行，结果如下。直接据此作答，不要再输出任何标签】\n${outs.join("\n")}` },
          ...history,
        ];
        if (s.mode === "responses") await responsesOnce({ ...s, instructions: messages[0].content }, history, null, onDelta);
        else await chatOnce(s, messages, null, onDelta);
      }
    } else {
      // ── 可选路径：让模型自己决定查什么（需要服务商支持 function calling） ──
      if (s.mode === "responses") {
        let input = [...history.map((m) => ({ role: m.role, content: m.content }))];
        for (let round = 0; round < 5; round++) {
          send("status", { label: "模型思考", detail: round ? `第 ${round + 1} 轮` : "" });
          const r = await responsesOnce({ ...s, instructions: sysContent }, input, TOOLS, onDelta);
          if (!r.calls.length) break;
          text = ""; send("reset", {});
          for (const c of r.calls) { steps++; const o = await runTool(c); input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: c.arguments }, { type: "function_call_output", call_id: c.id, output: o.out }); }
        }
      } else {
        let messages = [{ role: "system", content: sysContent }, ...history];
        let toolFails = 0;
        for (let round = 0; round < 5; round++) {
          send("status", { label: "模型思考", detail: round ? `第 ${round + 1} 轮` : "" });
          let r;
          try {
            r = await chatOnce(s, messages, TOOLS, onDelta);
          } catch (e) {
            // 服务商不支持 tools → 数据本来就在上下文里，直接去掉 tools 再问
            if (e.status && e.status < 500 && /tool|function|param|unsupported|not support/i.test(e.message + (e.body || "")) && toolFails++ === 0) {
              text = ""; send("reset", {});
              send("tool", { name: "本地兜底", args: {}, summary: "该服务商不支持工具调用，改为直接用已取回的数据作答", preview: [] });
              r = await chatOnce(s, messages, null, onDelta);
              break;
            }
            throw e;
          }
          if (!r.calls.length) break;
          text = ""; send("reset", {});
          messages.push({ role: "assistant", content: r.content || null, tool_calls: r.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) });
          for (const c of r.calls) { steps++; const o = await runTool(c); messages.push({ role: "tool", tool_call_id: c.id, content: o.out }); }
        }
      }
    }
    finish();
  } catch (e) {
    // 已经取到数据，只是模型服务出错 → 不再重试，直接把错误抛给前端
    throw e;
  }
}

/* ═════════════════ 专家团：4 位研究专家 → 多空交锋 → 首席裁决 ═════════════════ */

const TEAM_BASE = `你在「盘问」研究台的专家团里担任一个角色，和另外几位专家同时独立工作，互相看不到对方的稿子。
硬性规则：
1. 只使用【本地取数】给出的数据。每个关键数字后面标 [本地取数]；数据里没有的写“数据未覆盖”，严禁编造、外推或用记忆里的行情。
2. 只写你职责范围内的那一段，不要越界去谈别人的活，也不要写免责声明（首席统一写）。
3. 中文 Markdown，结论先行，然后 3-5 个要点；200 字以内，宁短勿长。
4. 事实与推断分开写：推断要标“（推断）”。`;

const TEAM_ROLES = {
  quant: {
    name: "量化研究", tag: "走势 · 量能 · 波动", key: "Q",
    prompt: `你是量化研究（Quant Research）。你只从价格轨迹与量能回答：
- 趋势：现价相对 MA5 / MA20 / MA60 的位置，是修复还是破位；
- 动量：5 / 20 / 60 / 120 日涨跌的方向与力度；
- 风险尺度：年化波动、最大回撤、区间高低的距离；
- 量能：成交额、20 日均额、量比、换手率，涨得有没有量；
- 主力资金：20 日合计方向、近 5 日节奏、是否单日脉冲。
不要谈财报、估值、行业前景。结尾给 1-2 个可检验的观察（含具体价位或指标阈值）。`,
  },
  equity: {
    name: "基本面研究", tag: "财报 · 估值 · 事件", key: "E",
    prompt: `你是基本面研究（Equity Research）。你只从财报、估值与公告事件回答：
- 最近 6 期财报的趋势：营收、归母净利及同比、毛利率、ROE、EPS，增速是在上还是在下；
- 估值：PE(动)、PB、总市值处在什么水平，盈利能否支撑；
- 公告与新闻里能确认的事件（分红、业绩、订单、政策），只写有出处的；
- 如果标的是 ETF / 指数：说明它没有财报，改用规模、成交额、跟踪指数的行业景气来替代，并说明这是替代口径。
不要给交易点位，不要谈技术形态。`,
  },
  macro: {
    name: "宏观策略", tag: "大盘 · 板块 · 环境", key: "M",
    prompt: `你是宏观与行业策略（Macro Strategy）。你只从市场环境与行业 beta 回答：
- 用当日主要指数与涨跌幅榜判断：今天是普涨修复、结构性行情还是风险释放；
- 这个标的所在的行业/主题，今天在全市场里是强是弱，资金在往哪边挪；
- 新闻里出现的政策、海外事件（如海外算力订单、存储涨价、监管变化）对这一类资产属于哪一类驱动；
- 结论必须给出环境判断：顺风 / 中性 / 逆风，并说明依据。
不要复述个股财报细节，不要给具体买卖点。`,
  },
  risk: {
    name: "风控", tag: "回撤 · 尾部 · 失效条件", key: "R",
    prompt: `你是风控（Risk Analysis）。你只回答“什么会让这个仓位亏钱”：
- 价格风险：年化波动、最大回撤、距区间低点/高点的位置；
- 资金风险：主力资金是否在持续撤离，流出是趋势还是单日；
- 事件风险：财报、公告、政策、行业周期里能读到的不利项；
- 流动性风险：成交额与换手能否承接仓位。
必须单独写一节「失效条件」：出现哪 2-3 个可观察信号，就说明看多逻辑已经不成立。语气要冷，不做安慰，也不要喊口号。`,
  },
  bull: {
    name: "多头研究员", tag: "看多论证", key: "B",
    prompt: `你是多头研究员。你看得到四位专家的备忘录，任务是构造最强的看多论证，不是喊口号：
- 指出哪几条证据在互相印证（例如估值与分红托底 + 均线修复 + 资金转正）；
- 说明市场可能低估了什么，以及这个低估凭什么能被纠正；
- 必须正面回应空头最可能拿出的两个反驳（例如资金整体仍是净流出、趋势尚未站上长期均线），用备忘录里的数字回应；
最后一句写明「看多成立的前提」。150 字内，不许编造数据。`,
  },
  bear: {
    name: "空头研究员", tag: "看空论证", key: "S",
    prompt: `你是空头研究员。你看得到四位专家的备忘录，任务是构造最强的看空论证：
- 点名哪几条证据在打脸多头（引用备忘录里的具体数字）；
- 指出多头逻辑最脆弱的一环，以及什么情况下今天的强势是诱多；
- 说明如果判断错了，最早的纠错信号是什么。
最后一句写明「看空成立的证据」。150 字内，只准用备忘录里出现过的数字。`,
  },
  chief: {
    name: "首席研究员", tag: "裁决 · 评级 · 仓位", key: "PM",
    prompt: `你是首席研究员，同时是组合经理。你拿到四位专家（量化、基本面、宏观、风控）的独立备忘录，深度模式下还有多空双方的交锋。
你的任务不是复述，而是裁决：
1. 区分硬证据（可核对的具体数字）与推测，只让硬证据进结论；
2. 指出专家之间真正的分歧点，明确你站哪一边、为什么；
3. 给五档评级之一：买入 / 增持 / 持有 / 减持 / 卖出，并标明期限与建议仓位上限；
4. 写清失效条件，以及接下来要盯的三个可观察信号（含具体数值或日期）。

输出格式硬性要求：**第一行必须是下面这种格式，不得改动字段名**
DECISION|评级=增持|期限=1-3个月|仓位=不超过10%|信心=中
其后是正文 Markdown，600 字内，结构：
## 一句话结论
## 分歧在哪
## 关键证据
## 失效条件
## 接下来盯什么
最后一行写：数据：东方财富（免费公开接口，可能延迟 15 分钟）。以上为研究梳理，不构成投资建议。`,
  },
};

/** 统一的一次模型调用：兼容 Responses / Chat Completions 两种连接方式 */
async function callLLM(s, sys, userText, onDelta) {
  if (s.mode === "responses") {
    const r = await responsesOnce({ ...s, instructions: sys }, [{ role: "user", content: userText }], null, onDelta);
    return r.content || "";
  }
  const r = await chatOnce(s, [{ role: "system", content: sys }, { role: "user", content: userText }], null, onDelta);
  return r.content || "";
}

function parseDecision(text) {
  const m = /^\s*DECISION\|(.+)$/m.exec(text || "");
  if (!m) return { decision: null, body: text };
  const d = {};
  for (const part of m[1].split("|")) {
    const kv = part.split("=");
    if (kv.length >= 2) d[kv[0].trim()] = kv.slice(1).join("=").trim();
  }
  const body = text.replace(m[0], "").replace(/^\s*\n/, "").trim();
  return { decision: { rating: d["评级"] || "", horizon: d["期限"] || "", size: d["仓位"] || "", confidence: d["信心"] || "" }, body };
}

async function runTeam(body, send) {
  const s = { ...body.settings };
  if (!s.apiKey && !/localhost|127\.0\.0\.1|0\.0\.0\.0/.test(s.baseUrl || "")) throw new Error("还没有配置 API Key，点右上角「模型设置」填写");
  if (!s.model) throw new Error("还没有选择模型");
  s.baseUrl = (s.baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
  s.temperature = Number.isFinite(+s.temperature) ? Math.min(+s.temperature, 0.6) : 0.3;

  const depth = body.depth === "deep" ? "deep" : "fast";
  const history = body.messages || [];
  const user = history[history.length - 1]?.content || "";
  let steps = 0;

  send("status", { label: "读取本地数据源", detail: "东方财富" });
  const gathered = await gatherContext(user, body, send, () => steps++);
  if (gathered.need) {
    send("need", { title: "还没认准是哪只标的", options: NEED_OPTIONS });
    send("done", { text: "", need: true, options: NEED_OPTIONS, sources: [], steps: 0, asOf: new Date().toLocaleString("zh-CN", { hour12: false }) });
    return;
  }
  const { picked, dataBlock } = gathered;
  const watchNote = gathered.resolved?.mode === "watchlist" ? "\n\n" + WATCH_RULES : "";

  const analysts = ["quant", "equity", "macro", "risk"];
  send("team", {
    stage: "start", depth,
    stocks: picked.map((p) => ({ name: p.name, code: p.code, secid: p.secid, type: p.type })),
    experts: [...analysts, ...(depth === "deep" ? ["bull", "bear"] : []), "chief"].map((id) => ({
      id, name: TEAM_ROLES[id].name, tag: TEAM_ROLES[id].tag, key: TEAM_ROLES[id].key,
    })),
  });

  const memos = {};
  const runExpert = async (id, extra = "") => {
    const role = TEAM_ROLES[id];
    send("agent", { id, name: role.name, tag: role.tag, status: "start" });
    let text = "";
    try {
      const sys = `${TEAM_BASE}\n\n${role.prompt}\n\n【本轮问题】${user}\n【标的】${picked.map((p) => `${p.name}(${p.code})`).join("、") || "（未识别到具体标的，按大盘环境作答）"}${watchNote}\n\n【本地取数数据】\n${dataBlock || "（本轮没有取到标的的行情数据）"}${extra}`;
      await callLLM(s, sys, "按你的职责写这一段，200 字以内，直接给内容，不要开场白。", (t) => { text += t; send("agent", { id, status: "delta", text: t }); });
      text = stripXml(text).trim();
      memos[id] = text;
      send("agent", { id, status: "done", text });
    } catch (e) {
      memos[id] = `（${role.name}这一环节失败：${e.message}）`;
      send("agent", { id, status: "error", text: e.message });
    }
    return text;
  };

  send("status", { label: "专家团并行工作", detail: "量化 · 基本面 · 宏观 · 风控" });
  await Promise.all(analysts.map((id) => runExpert(id)));

  if (depth === "deep") {
    const memoBlock = analysts.map((id) => `〔${TEAM_ROLES[id].name}〕\n${memos[id] || "（无）"}`).join("\n\n");
    send("status", { label: "多空交锋", detail: "多头 vs 空头" });
    await Promise.all(["bull", "bear"].map((id) => runExpert(id, `\n\n【四位专家的备忘录】\n${memoBlock}`)));
  }

  // 首席裁决（正文由它写）
  const chief = TEAM_ROLES.chief;
  send("status", { label: "首席裁决", detail: `${picked.map((p) => p.name).join("、") || "大盘"}` });
  send("agent", { id: "chief", name: chief.name, tag: chief.tag, status: "start" });
  const memoBlock = analysts.map((id) => `〔${TEAM_ROLES[id].name}〕\n${memos[id] || "（无）"}`).join("\n\n");
  const debateBlock = depth === "deep"
    ? `\n\n【多空交锋】\n〔多头〕\n${memos.bull || "（无）"}\n\n〔空头〕\n${memos.bear || "（无）"}`
    : "\n\n（本次为标准模式，没有多空交锋环节；请你自己在心里替空头说一遍再裁决。）";
  const chiefSys = `${TEAM_BASE}\n\n${chief.prompt}\n\n【本轮问题】${user}\n【标的】${picked.map((p) => `${p.name}(${p.code})`).join("、") || "（未识别到具体标的，按大盘环境作答）"}${watchNote}\n\n【四位专家的备忘录】\n${memoBlock}${debateBlock}\n\n【本地取数数据（要核对数字时以此为准）】\n${dataBlock}`;
  let text = "";
  try {
    await callLLM(s, chiefSys, "请按要求的格式给出裁决：第一行 DECISION|…，然后是正文。", (t) => { text += t; send("agent", { id: "chief", status: "delta", text: t }); });
  } catch (e) {
    send("agent", { id: "chief", status: "error", text: e.message });
    throw e;
  }
  text = stripXml(text).trim();
  send("agent", { id: "chief", status: "done", text });
  const { decision, body: reportBody } = parseDecision(text);

  send("done", {
    text: reportBody,
    decision,
    team: [...analysts, ...(depth === "deep" ? ["bull", "bear"] : [])].map((id) => ({
      id, name: TEAM_ROLES[id].name, tag: TEAM_ROLES[id].tag, key: TEAM_ROLES[id].key, text: memos[id] || "",
    })),
    sources: [],
    steps,
    depth,
    asOf: new Date().toLocaleString("zh-CN", { hour12: false }),
  });
}

/** 搜索：suggest 优先，再用本地索引兜底（ETF / 简称 / 代码片段都能命中） */
async function searchStocks(q) {
  const term = String(q || "").trim();
  if (!term) return [];
  const seen = new Set();
  const out = [];
  const addList = (list) => { for (const s of list) if (s?.secid && !seen.has(s.secid)) { seen.add(s.secid); out.push(s); } };
  try { addList(await EM.search(term)); } catch {}
  const idx = IDX || [];
  if (idx.length && out.length < 6) {
    const up = term.toUpperCase();
    addList(idx
      .filter((e) => e.name.includes(term) || e.code === term || String(e.name).toUpperCase().includes(up))
      .slice(0, 8)
      .map((e) => ({ secid: e.secid, code: e.code, name: e.name, type: e.type })));
  }
  return out.slice(0, 10);
}

// ───────────────────────────── 对外接口（供 server.mjs 使用） ─────────────────────────────
export {
  EM, clamp, searchStocks, ensureIndex, runAgent, runTeam,
  NEED_OPTIONS, resolveTargets, THEMES, TEAM_ROLES,
  authHeaders as llmAuthHeaders, llmError,
};