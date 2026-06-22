import http from "node:http";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { promisify } from "node:util";

const ROOT = process.cwd();
loadLocalEnv(ROOT);
const PORT = Number(process.env.PORT || 3000);
const RAW_ROOT = path.join(ROOT, "raw");
const RAW_UPLOAD_ROOT = path.join(RAW_ROOT, "uploads");
const WIKI_ROOT = path.join(ROOT, "wiki");
const PUBLIC_ROOT = path.join(ROOT, "public");
const OUTPUT_ROOT = path.join(ROOT, "outputs");
const MONITOR_DATA_PATH = path.join(PUBLIC_ROOT, "data", "bytedance-monitor.json");
const AGENTS_PATH = path.join(ROOT, "AGENTS.md");
const execFileAsync = promisify(execFile);
const STATIC_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "application/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".pdf", "application/pdf"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
]);
const SUPPORTED_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".pdf"]);
const UPLOADABLE_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".pdf", ".png", ".jpg", ".jpeg"]);
const TODAY = new Date().toISOString().slice(0, 10);
const segmenter = createSegmenter();
const documentSourceCache = new Map();
const monitorState = {
  snapshot: null,
  refreshPromise: null,
  lastRefreshAttemptAt: "",
};
const MONITOR_REFRESH_INTERVAL_MS = Number(process.env.BYTEDANCE_MONITOR_REFRESH_MINUTES || 30) * 60 * 1000;
const MONITOR_FEEDS = [
  {
    name: "Google News",
    url: "https://news.google.com/rss/search?q=%22ByteDance%22%20IPO%20OR%20valuation%20OR%20buyback%20OR%20%22employee%20shares%22&hl=en-US&gl=US&ceid=US:en",
  },
  {
    name: "Google News 中文",
    url: "https://news.google.com/rss/search?q=%E5%AD%97%E8%8A%82%E8%B7%B3%E5%8A%A8%20IPO%20OR%20%E4%B8%8A%E5%B8%82%20OR%20%E5%9B%9E%E8%B4%AD%20OR%20%E6%9C%9F%E6%9D%83&hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
  },
  {
    name: "Bing News",
    url: "https://www.bing.com/news/search?q=ByteDance%20IPO%20valuation%20buyback%20employee%20shares&format=rss",
  },
];
const QUESTION_STOPWORDS = new Set([
  "什么",
  "哪些",
  "哪个",
  "怎么",
  "如何",
  "为什么",
  "是否",
  "多少",
  "几种",
  "分别",
  "介绍",
  "说明",
  "情况",
  "相关",
  "内容",
  "问题",
  "可以",
  "现在",
  "当前",
  "目前",
  "一下",
  "一下子",
  "一下吗",
  "就是",
  "这个",
  "那个",
  "这些",
  "那些",
  "一下子",
  "里",
  "中",
  "的",
  "了",
  "吗",
  "呢",
  "啊",
  "呀",
  "和",
  "与",
  "及",
  "以及",
  "并且",
  "或",
  "还是",
  "在",
  "到",
  "从",
  "对",
  "把",
  "被",
  "给",
  "用",
  "是",
  "有",
  "跟",
  "里边",
  "其中",
  "分别在",
]);

if (process.argv.includes("--print-state")) {
  const knowledgeBase = await buildKnowledgeBase();
  console.log(JSON.stringify({ stats: knowledgeBase.stats, docs: knowledgeBase.docs.map(minDoc) }, null, 2));
  process.exit(0);
}

if (process.argv.includes("--lint")) {
  const knowledgeBase = await buildKnowledgeBase();
  const reportPath = await writeLintReport(knowledgeBase.lint);
  console.log(`Lint report written to ${reportPath}`);
  process.exit(0);
}

if (process.argv.includes("--smoke-test")) {
  const knowledgeBase = await buildKnowledgeBase();
  const sampleQuestion = "这批资料的核心主题是什么？";
  const rawSource = knowledgeBase.docs.find((doc) => doc.collection === "raw");
  const answer = await answerQuestion(sampleQuestion, knowledgeBase);
  const draft = rawSource ? await composeWikiDraft(rawSource.id, knowledgeBase, false) : { markdown: "当前没有 raw 文档可编译。" };
  console.log(JSON.stringify({
    question: sampleQuestion,
    answerPreview: truncate(stripMarkdown(answer.answer), 220),
    citations: answer.citations.map((item) => item.relativePath),
    draftPreview: truncate(stripMarkdown(draft.markdown), 220),
  }, null, 2));
  process.exit(0);
}

if (process.argv.includes("--sync")) {
  const knowledgeBase = await buildKnowledgeBase();
  console.log(JSON.stringify(await syncKnowledgeBase(knowledgeBase), null, 2));
  process.exit(0);
}

const askFlagIndex = process.argv.indexOf("--ask");
if (askFlagIndex !== -1) {
  const question = process.argv.slice(askFlagIndex + 1).join(" ").trim();
  const knowledgeBase = await buildKnowledgeBase();
  const answer = await answerQuestion(question, knowledgeBase);
  console.log(JSON.stringify(answer, null, 2));
  process.exit(0);
}

const server = http.createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    const pathname = decodeURIComponent(requestUrl.pathname);
    if (pathname.startsWith("/api/")) {
      await handleApiRequest(request, response, requestUrl);
      return;
    }
    await serveStatic(response, pathname);
  } catch (error) {
    sendJson(response, 500, { error: error instanceof Error ? error.message : "Unexpected server error" });
  }
});

server.listen(PORT, () => {
  console.log(`AI Wiki running at http://localhost:${PORT}`);
});

void loadByteDanceMonitorSnapshot();
const monitorRefreshTimer = setInterval(() => {
  void refreshByteDanceMonitor({ force: true, persist: true });
}, MONITOR_REFRESH_INTERVAL_MS);
monitorRefreshTimer.unref?.();

async function handleApiRequest(request, response, requestUrl) {
  if (request.method === "GET" && requestUrl.pathname === "/api/bytedance-monitor") {
    sendJson(response, 200, await getByteDanceMonitorSnapshot());
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/bytedance-monitor/refresh") {
    sendJson(response, 200, await refreshByteDanceMonitor({ force: true, persist: true }));
    return;
  }

  const knowledgeBase = await buildKnowledgeBase();

  if (request.method === "GET" && requestUrl.pathname === "/api/state") {
    sendJson(response, 200, {
      docs: knowledgeBase.docs.map(sanitizeDocForState),
      graph: knowledgeBase.graph,
      lint: knowledgeBase.lint,
      stats: knowledgeBase.stats,
      ai: {
        enabled: hasAiProviderConfig(),
        model: getAiModel(),
        provider: getAiProviderName(),
      },
    });
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/doc") {
    const id = requestUrl.searchParams.get("id");
    if (!id || !knowledgeBase.docMap.has(id)) {
      sendJson(response, 404, { error: "Document not found" });
      return;
    }
    sendJson(response, 200, sanitizeFullDoc(knowledgeBase.docMap.get(id)));
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/asset") {
    const relativePath = String(requestUrl.searchParams.get("path") || "").trim();
    if (!relativePath) {
      sendJson(response, 400, { error: "Asset path is required" });
      return;
    }

    await serveWorkspaceAsset(response, relativePath);
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/chat") {
    const body = await readJsonBody(request);
    const question = String(body.question || "").trim();
    if (!question) {
      sendJson(response, 400, { error: "Question is required" });
      return;
    }
    sendJson(response, 200, await answerQuestion(question, knowledgeBase));
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/sync") {
    sendJson(response, 200, await syncKnowledgeBase(knowledgeBase));
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/import") {
    const body = await readJsonBody(request);
    const files = Array.isArray(body.files) ? body.files : [];
    const syncAfterImport = Boolean(body.syncAfterImport);
    sendJson(response, 200, await importRawFiles(files, syncAfterImport));
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/compose") {
    const body = await readJsonBody(request);
    const sourceId = String(body.sourceId || "").trim();
    const save = Boolean(body.save);
    sendJson(response, 200, await composeWikiDraft(sourceId, knowledgeBase, save));
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/api/lint") {
    const reportPath = await writeLintReport(knowledgeBase.lint);
    sendJson(response, 200, { lint: knowledgeBase.lint, reportPath: path.relative(ROOT, reportPath) });
    return;
  }

  sendJson(response, 404, { error: "Unknown API route" });
}

async function serveWorkspaceAsset(response, relativePath) {
  const safeRelativePath = relativePath.replace(/^\/+/, "");
  const filePath = path.normalize(path.join(ROOT, safeRelativePath));
  const extension = path.extname(filePath).toLowerCase();

  if (!filePath.startsWith(ROOT) || !STATIC_TYPES.has(extension)) {
    sendText(response, 403, "Forbidden");
    return;
  }

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      sendText(response, 404, "Not found");
      return;
    }
    const buffer = await fs.readFile(filePath);
    response.writeHead(200, { "Content-Type": STATIC_TYPES.get(extension) || "application/octet-stream" });
    response.end(buffer);
  } catch {
    sendText(response, 404, "Not found");
  }
}

async function getByteDanceMonitorSnapshot() {
  if (!monitorState.snapshot) {
    monitorState.snapshot = await loadByteDanceMonitorSnapshot();
  }
  return monitorState.snapshot;
}

async function loadByteDanceMonitorSnapshot() {
  try {
    const rawSnapshot = await fs.readFile(MONITOR_DATA_PATH, "utf8");
    monitorState.snapshot = normalizeMonitorSnapshot(JSON.parse(rawSnapshot), {
      source: "cache",
      refreshedAt: new Date().toISOString(),
    });
  } catch {
    monitorState.snapshot = normalizeMonitorSnapshot(buildDefaultMonitorSnapshot(), {
      source: "seed",
      refreshedAt: new Date().toISOString(),
    });
  }
  return monitorState.snapshot;
}

async function refreshByteDanceMonitor({ force = false, persist = true } = {}) {
  if (monitorState.refreshPromise) {
    return monitorState.refreshPromise;
  }

  const snapshot = await getByteDanceMonitorSnapshot();
  const lastAttempt = Date.parse(monitorState.lastRefreshAttemptAt || snapshot.refresh?.lastAttemptAt || "");
  if (!force && Number.isFinite(lastAttempt) && Date.now() - lastAttempt < 5 * 60 * 1000) {
    return snapshot;
  }

  monitorState.lastRefreshAttemptAt = new Date().toISOString();
  monitorState.refreshPromise = doRefreshByteDanceMonitor(snapshot, persist)
    .finally(() => {
      monitorState.refreshPromise = null;
    });
  return monitorState.refreshPromise;
}

async function doRefreshByteDanceMonitor(currentSnapshot, persist) {
  const startedAt = new Date().toISOString();
  const fetchedItems = await fetchMonitorNewsItems();
  const seedItems = [
    currentSnapshot.latest,
    ...(currentSnapshot.history || []),
  ].filter(Boolean);
  const mergedItems = mergeMonitorItems([...fetchedItems.items, ...seedItems]);
  const nextSnapshot = buildMonitorSnapshotFromItems(mergedItems, {
    previous: currentSnapshot,
    refresh: {
      source: fetchedItems.items.length ? "live" : "cache",
      lastAttemptAt: startedAt,
      lastSuccessAt: fetchedItems.items.length ? new Date().toISOString() : currentSnapshot.refresh?.lastSuccessAt || "",
      errors: fetchedItems.errors,
      feedsChecked: MONITOR_FEEDS.length,
      fetchedItems: fetchedItems.items.length,
    },
  });

  monitorState.snapshot = nextSnapshot;
  if (persist) {
    await fs.mkdir(path.dirname(MONITOR_DATA_PATH), { recursive: true });
    await fs.writeFile(MONITOR_DATA_PATH, `${JSON.stringify(nextSnapshot, null, 2)}\n`, "utf8");
  }
  return nextSnapshot;
}

async function fetchMonitorNewsItems() {
  const requests = MONITOR_FEEDS.map(async (feed) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(feed.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 ByteDanceMonitor/1.0",
          "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`${feed.name}: HTTP ${response.status}`);
      }
      const xml = await response.text();
      return { feed: feed.name, items: parseMonitorRssItems(xml, feed.name), error: "" };
    } finally {
      clearTimeout(timeout);
    }
  });

  const settled = await Promise.allSettled(requests);
  const items = [];
  const errors = [];
  for (const result of settled) {
    if (result.status === "fulfilled") {
      items.push(...result.value.items);
      if (result.value.error) {
        errors.push(result.value.error);
      }
    } else {
      errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
    }
  }
  return { items: mergeMonitorItems(items).slice(0, 24), errors };
}

function parseMonitorRssItems(xml, feedName) {
  const blocks = String(xml || "").match(/<item\b[\s\S]*?<\/item>/gi) || [];
  return blocks
    .map((block) => {
      const title = decodeXml(extractXmlTag(block, "title"));
      const rawUrl = decodeXml(extractXmlTag(block, "link"));
      const source = decodeXml(extractXmlSource(block)) || feedName;
      const description = stripHtml(decodeXml(extractXmlTag(block, "description")));
      const dateText = decodeXml(extractXmlTag(block, "pubDate")) || decodeXml(extractXmlTag(block, "updated"));
      const date = normalizeMonitorDate(dateText);
      const text = `${title} ${description} ${source}`;
      if (!isRelevantMonitorText(text)) {
        return null;
      }
      const category = classifyMonitorNews(text);
      return {
        id: createMonitorItemId(title, rawUrl, date),
        date,
        title: normalizeWhitespace(title),
        source: normalizeWhitespace(source),
        url: rawUrl,
        summary: truncate(normalizeWhitespace(description || title), 260),
        impact: buildMonitorImpact(category, text),
        category,
        confidence: inferMonitorItemConfidence(source, rawUrl),
      };
    })
    .filter(Boolean);
}

function buildMonitorSnapshotFromItems(items, { previous = null, refresh = {} } = {}) {
  const normalizedItems = mergeMonitorItems(items);
  const latest = normalizedItems[0] || buildDefaultMonitorSnapshot().latest;
  const history = normalizedItems.filter((item) => item.id !== latest.id).slice(0, 20);
  const prediction = buildListingPrediction(normalizedItems);
  const recommendation = buildOptionRecommendation(normalizedItems, prediction);
  const price = buildOptionPriceSnapshot(normalizedItems);
  const now = new Date().toISOString();

  return {
    version: 1,
    title: "字节 IPO / 期权监控",
    updatedAt: now,
    asOf: now.slice(0, 10),
    refreshCadenceMinutes: Math.max(1, Math.round(MONITOR_REFRESH_INTERVAL_MS / 60000)),
    price,
    latest,
    history,
    prediction,
    recommendation,
    sources: collectMonitorSources([latest, ...history]),
    disclaimer: "公开渠道无法验证员工个人期权行权价、归属、税务和锁定期。本页面是信息监控和决策辅助，不构成个性化投资、税务或法律建议。",
    refresh: {
      source: refresh.source || previous?.refresh?.source || "cache",
      lastAttemptAt: refresh.lastAttemptAt || previous?.refresh?.lastAttemptAt || "",
      lastSuccessAt: refresh.lastSuccessAt || previous?.refresh?.lastSuccessAt || "",
      errors: refresh.errors || [],
      feedsChecked: refresh.feedsChecked || previous?.refresh?.feedsChecked || 0,
      fetchedItems: refresh.fetchedItems || 0,
    },
  };
}

function normalizeMonitorSnapshot(snapshot, meta = {}) {
  const fallback = buildDefaultMonitorSnapshot();
  const normalized = {
    ...fallback,
    ...snapshot,
    price: { ...fallback.price, ...(snapshot?.price || {}) },
    latest: normalizeMonitorItem(snapshot?.latest || fallback.latest),
    history: (snapshot?.history || fallback.history || []).map(normalizeMonitorItem).filter(Boolean),
    prediction: { ...fallback.prediction, ...(snapshot?.prediction || {}) },
    recommendation: { ...fallback.recommendation, ...(snapshot?.recommendation || {}) },
    refresh: { ...fallback.refresh, ...(snapshot?.refresh || {}) },
  };
  normalized.updatedAt = snapshot?.updatedAt || meta.refreshedAt || new Date().toISOString();
  normalized.asOf = snapshot?.asOf || normalized.updatedAt.slice(0, 10);
  normalized.sources = collectMonitorSources([normalized.latest, ...normalized.history]);
  normalized.history = mergeMonitorItems(normalized.history).filter((item) => item.id !== normalized.latest.id).slice(0, 20);
  return normalized;
}

function normalizeMonitorItem(item) {
  if (!item) {
    return null;
  }
  const title = normalizeWhitespace(item.title || "未命名消息");
  const url = String(item.url || "").trim();
  const date = normalizeMonitorDate(item.date || item.pubDate || "");
  return {
    id: item.id || createMonitorItemId(title, url, date),
    date,
    title,
    source: normalizeWhitespace(item.source || "公开来源"),
    url,
    summary: normalizeWhitespace(item.summary || item.description || ""),
    impact: normalizeWhitespace(item.impact || "影响待观察。"),
    category: item.category || classifyMonitorNews(`${title} ${item.summary || ""}`),
    confidence: item.confidence || "medium",
  };
}

function buildDefaultMonitorSnapshot() {
  const seedItems = [
    {
      date: "2026-04-16T04:00:22.000Z",
      title: "FT 称英国投资人通过二级市场建立超过 5 亿美元的 ByteDance 持仓",
      source: "Financial Times",
      url: "https://www.ft.com/content/b4b172fa-47a7-464e-92f0-73f3c7d055b7",
      summary: "报道称 Future Positive Global 的 Fred Blackford 自上一年起在二级市场买入 ByteDance 股份，并称公司估值从低于 3000 亿美元升至接近 6000 亿美元。报道同时指出，ByteDance 何时、在哪里上市仍不明确。",
      impact: "二级市场估值上行有利于期权纸面价值，但仍不是员工可兑现价格；IPO 时间未被确认。",
      category: "valuation",
      confidence: "medium",
    },
    {
      date: "2026-01-22T18:00:00.000Z",
      title: "TikTok 美国业务新合资结构落地，ByteDance 保留少数股权",
      source: "The Guardian",
      url: "https://www.theguardian.com/us-news/2026/jan/22/tiktok-us-venture-oracle",
      summary: "公开报道显示 TikTok 美国业务完成新的多数美国投资人控制结构，ByteDance 保留 19.9% 股权。该事项降低了美国禁令尾部风险，但也改变了 ByteDance 对美国业务的经济敞口。",
      impact: "监管风险边际下降，对估值和上市窗口偏正面；但交易结构复杂，仍需观察对集团估值的最终影响。",
      category: "regulation",
      confidence: "medium",
    },
    {
      date: "2025-11-20T19:25:00.000Z",
      title: "私募股权交易推高 ByteDance 估值至约 4800 亿美元",
      source: "The Times",
      url: "https://www.thetimes.com/business/companies-markets/article/tiktok-owner-bytedance-valued-480bn-bidding-war-rhq5fc225",
      summary: "报道称一笔来自中国银行投资相关股份的竞价交易使 ByteDance 隐含估值升至约 4800 亿美元，高于此前员工回购口径。",
      impact: "估值锚点上移，但二级市场小额成交不能直接等同员工期权可兑现价。",
      category: "valuation",
      confidence: "medium",
    },
    {
      date: "2025-09-16T12:00:00.000Z",
      title: "报道称 ByteDance 员工回购估值约 3300 亿美元",
      source: "The Wall Street Journal",
      url: "https://www.wsj.com/tech/details-emerge-on-u-s-china-tiktok-deal-594e009f",
      summary: "报道称 ByteDance 定期回购员工和投资人持股，2025 年 8 月内部估值约 3300 亿美元；同一报道提及 TikTok 美国交易框架和收入增长。",
      impact: "员工回购价是更接近流动性的参考，但仍非个人期权行权价，且窗口、税费和归属条件决定实际收益。",
      category: "buyback",
      confidence: "medium",
    },
    {
      date: "2025-09-09T09:41:02.000Z",
      title: "Fidelity 对 ByteDance 估值高于公司回购口径",
      source: "Business Insider",
      url: "https://www.businessinsider.com/fidelity-valuation-tiktok-parent-bytedance-2025-9",
      summary: "报道称 ByteDance 自估约 3300 亿美元，而 Fidelity 的基金披露显示其估值口径超过 3850 亿美元。",
      impact: "外部投资人估值高于公司回购口径，说明潜在上行空间存在，但兑现路径仍依赖回购或上市。",
      category: "valuation",
      confidence: "medium",
    },
  ].map(normalizeMonitorItem);

  return buildMonitorSnapshotFromItems(seedItems, {
    refresh: {
      source: "seed",
      lastAttemptAt: "",
      lastSuccessAt: "",
      errors: [],
      feedsChecked: 0,
      fetchedItems: 0,
    },
  });
}

function mergeMonitorItems(items) {
  const deduped = new Map();
  for (const rawItem of items) {
    const item = normalizeMonitorItem(rawItem);
    if (!item || !item.title) {
      continue;
    }
    const key = normalizeMonitorDedupeKey(item);
    const existing = deduped.get(key);
    if (!existing || Date.parse(item.date) > Date.parse(existing.date)) {
      deduped.set(key, item);
    }
  }
  return [...deduped.values()]
    .sort((left, right) => Date.parse(right.date) - Date.parse(left.date))
    .slice(0, 32);
}

function buildOptionPriceSnapshot(items) {
  const quotedPrice = extractOptionPriceQuote(items);
  if (quotedPrice) {
    return {
      label: "期权回购价",
      value: quotedPrice.value,
      reference: `公开报道口径：${quotedPrice.sourceTitle}`,
      note: "该价格仍需以公司正式回购窗口、个人归属和税务口径确认。",
      confidence: quotedPrice.confidence,
      sourceTitle: quotedPrice.sourceTitle,
      sourceUrl: quotedPrice.sourceUrl,
    };
  }

  const valuationItems = items.filter((item) => ["valuation", "buyback"].includes(item.category));
  const latestValuation = valuationItems[0];
  const hasBuyback = items.some((item) => item.category === "buyback");
  const highValuation = valuationItems.find((item) => /6000|600|4800|480|3850|385|3300|330/u.test(`${item.title} ${item.summary}`));

  return {
    label: "期权价",
    value: "未公开",
    reference: highValuation
      ? "可验证锚点：员工回购约 $330B，二级市场报道最高接近 $600B"
      : "可验证锚点不足，等待公司回购或正式披露",
    note: hasBuyback
      ? "个人可兑现价格取决于授予协议、行权价、归属、税费和公司回购窗口。"
      : "公开新闻通常只披露估值，不披露员工个人期权行权价。",
    confidence: latestValuation ? "low" : "very-low",
    sourceTitle: latestValuation?.title || "",
    sourceUrl: latestValuation?.url || "",
  };
}

function buildListingPrediction(items) {
  const text = items.map((item) => `${item.title} ${item.summary}`).join(" ");
  const hasFiling = /招股书|递表|聆讯|prospectus|filed for ipo|listing application|上市申请/i.test(text);
  const hasDelay = /暂不考虑上市|不考虑上市|暂无上市|没有上市|暂无.*上市计划|unclear when|no plan|no immediate plan|sidelines listing|delay|推迟|搁置/i.test(text);
  const valuationSignals = items.filter((item) => item.category === "valuation").length;
  const buybackSignals = items.filter((item) => item.category === "buyback").length;
  const regulationSignals = items.filter((item) => item.category === "regulation").length;

  if (hasFiling) {
    return {
      label: "上市信号：高",
      window: "已出现递表/招股信号，需按交易所进度跟进",
      confidence: "medium",
      rationale: "公开消息中出现正式上市文件或类似关键词，优先级高于估值和回购传闻。",
    };
  }

  if (hasDelay) {
    return {
      label: "上市信号：低",
      window: "12 个月内不确定，继续等正式文件",
      confidence: "medium",
      rationale: "公开报道仍强调上市时间和地点不明确，二级市场交易不能替代 IPO 信号。",
    };
  }

  const signalScore = valuationSignals + buybackSignals + Math.min(1, regulationSignals);
  return {
    label: signalScore >= 3 ? "上市信号：中性偏正" : "上市信号：中性",
    window: signalScore >= 3 ? "更可能落在 2026-2027 的观察窗口" : "未见正式时间表",
    confidence: "low",
    rationale: "估值和流动性事件增多会改善上市预期，但没有公开递表或招股文件前，不能视作 IPO 已临近。",
  };
}

function buildOptionRecommendation(items, prediction) {
  const latest = items[0] || {};
  const hasFiling = /高/.test(prediction.label);
  const hasBuyback = items.some((item) => item.category === "buyback");
  const hasRegulatoryRelief = items.some((item) => item.category === "regulation");
  const hasValuationLift = items.some((item) => item.category === "valuation");

  if (hasFiling) {
    return {
      action: "准备分批行权，不做一次性满仓",
      stance: "active",
      reason: "若正式递表/招股确认，期权时间价值下降、执行窗口变清晰，但锁定期和税务成本仍可能很重。",
      checklist: [
        "核对行权价、归属数量、离职后行权期限和税费。",
        "只用可承受锁定期的资金行权。",
        "上市后按锁定期和集中度分批兑现。",
      ],
      sourceTitle: latest.title || "",
      sourceUrl: latest.url || "",
    };
  }

  if (hasBuyback || hasValuationLift || hasRegulatoryRelief) {
    return {
      action: "默认观望；有回购窗口时分批处理已归属部分",
      stance: "neutral",
      reason: "目前更强的是估值/回购/监管边际改善信号，而不是正式 IPO 信号。保留选择权通常优于仅因传闻提前全额行权。",
      checklist: [
        "若公司回购价扣除行权价、税费和汇率成本后仍有足够安全垫，可考虑卖出或回购一部分已归属份额。",
        "若现金压力或税务不确定，优先延后行权。",
        "避免把个人流动性押在单一 IPO 时间点上。",
      ],
      sourceTitle: latest.title || "",
      sourceUrl: latest.url || "",
    };
  }

  return {
    action: "等待确认，不提前行权",
    stance: "defensive",
    reason: "缺少可验证价格和上市文件时，提前行权会把流动性、税务和估值风险提前锁定到个人身上。",
    checklist: [
      "等待公司正式回购通知或上市文件。",
      "先整理授予协议和个人税务口径。",
      "把可承受亏损金额设成行权资金上限。",
    ],
    sourceTitle: latest.title || "",
    sourceUrl: latest.url || "",
  };
}

function collectMonitorSources(items) {
  const seen = new Set();
  return items
    .filter((item) => item?.url)
    .filter((item) => {
      const key = item.url;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .slice(0, 8)
    .map((item) => ({
      title: item.title,
      source: item.source,
      url: item.url,
      date: item.date,
    }));
}

function isRelevantMonitorText(text) {
  const value = String(text || "");
  const mentionsCompany = /ByteDance|字节跳动|字節跳動|TikTok|抖音|Douyin/i.test(value);
  const mentionsTopic = /IPO|上市|期权|期權|option|employee share|buyback|回购|回購|valuation|估值|secondary market|二级市场|二級市場|joint venture|divest|divestment|USDS/i.test(value);
  return mentionsCompany && mentionsTopic;
}

function classifyMonitorNews(text) {
  const value = String(text || "");
  if (/IPO|上市|招股|递表|聆讯|prospectus|listing/i.test(value)) {
    return "ipo";
  }
  if (/期权|期權|option|employee share|回购|回購|buyback|tender/i.test(value)) {
    return "buyback";
  }
  if (/估值|valuation|secondary market|二级市场|二級市場|stake|持仓|持股/i.test(value)) {
    return "valuation";
  }
  if (/TikTok|USDS|joint venture|divest|divestment|ban|禁令|监管|監管/i.test(value)) {
    return "regulation";
  }
  return "general";
}

function buildMonitorImpact(category, text) {
  if (category === "ipo") {
    if (/暂不考虑上市|不考虑上市|暂无上市|没有上市|暂无.*上市计划|sidelines listing|no plan|no immediate plan|unclear when|推迟|搁置/i.test(text)) {
      return "该消息压低短期 IPO 预期；期权操作更应以回购窗口和现金流为主，而不是押注近期上市。";
    }
    return /递表|招股|filed|prospectus|listing application/i.test(text)
      ? "若属实，这是比估值和回购更强的 IPO 信号；需要立刻复核行权和税务计划。"
      : "与 IPO 预期相关，但需要确认是否出现正式文件。";
  }
  if (category === "buyback") {
    return "回购是员工期权/股份更直接的流动性参考；关键是回购价是否覆盖行权价、税费和汇率成本。";
  }
  if (category === "valuation") {
    return "估值上行会提高纸面价值，但二级市场成交不等于个人可兑现期权价格。";
  }
  if (category === "regulation") {
    return "监管风险变化会影响估值折价和上市窗口，但不会直接改变个人期权条款。";
  }
  return "相关性一般，先纳入历史观察。";
}

function inferMonitorItemConfidence(source, url) {
  const value = `${source || ""} ${url || ""}`;
  if (/reuters|bloomberg|wsj|ft\.com|financial times|theinformation|the information|nikkei|scmp|south china morning post/i.test(value)) {
    return "medium";
  }
  if (/news\.google|bing\.com|wikipedia/i.test(value)) {
    return "low";
  }
  return "medium";
}

function normalizeMonitorDedupeKey(item) {
  const title = String(item.title || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(/\s+/)
    .filter((token) => token && !["bytedance", "tiktok", "ipo"].includes(token))
    .slice(0, 10)
    .join(" ");
  return title || item.url || item.id;
}

function createMonitorItemId(title, url, date) {
  return `monitor-${crypto
    .createHash("sha1")
    .update(`${title || ""}|${url || ""}|${date || ""}`)
    .digest("hex")
    .slice(0, 12)}`;
}

function normalizeMonitorDate(value) {
  const parsed = Date.parse(value || "");
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

function extractXmlTag(block, tagName) {
  const match = String(block || "").match(new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i"));
  return match ? match[1].trim() : "";
}

function extractXmlSource(block) {
  const match = String(block || "").match(/<source\b[^>]*>([\s\S]*?)<\/source>/i);
  return match ? match[1].trim() : "";
}

function decodeXml(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;nbsp;/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/");
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/p>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeWhitespace(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function extractOptionPriceQuote(items) {
  for (const item of items) {
    const text = normalizeWhitespace(`${item.title || ""} ${item.summary || ""}`);
    const dualMatch = text.match(/在职(?:员工)?(?:每股)?\s*(?:\$|USD)?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:美元|美金|USD)?[，,、\s；;]{0,8}(?:离职|離職)(?:员工)?(?:每股)?\s*(?:\$|USD)?\s*([0-9]+(?:\.[0-9]+)?)/iu);
    if (dualMatch) {
      return {
        value: `在职 $${formatUsdNumber(dualMatch[1])} / 离职 $${formatUsdNumber(dualMatch[2])}`,
        confidence: item.confidence || "low",
        sourceTitle: item.title,
        sourceUrl: item.url,
      };
    }

    const singleMatch = text.match(/(?:期权回购价格|回购价格|每股)\s*(?:为|:|：)?\s*(?:\$|USD)?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:美元|美金|USD)/iu);
    if (singleMatch) {
      return {
        value: `$${formatUsdNumber(singleMatch[1])}`,
        confidence: item.confidence || "low",
        sourceTitle: item.title,
        sourceUrl: item.url,
      };
    }
  }
  return null;
}

function formatUsdNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return String(value || "").trim();
  }
  return number.toLocaleString("en-US", {
    minimumFractionDigits: number % 1 ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

async function importRawFiles(files, syncAfterImport) {
  if (!Array.isArray(files) || !files.length) {
    throw new Error("至少选择一个文件后再提交。");
  }

  const imported = [];
  for (const file of files.slice(0, 12)) {
    const rawName = String(file.name || "").trim();
    const safeName = sanitizeUploadFileName(rawName);
    const extension = path.extname(safeName).toLowerCase();
    if (!UPLOADABLE_EXTENSIONS.has(extension)) {
      throw new Error(`暂不支持 ${extension || "该类型"} 文件，请上传 pdf、txt、md、png、jpg、jpeg。`);
    }

    const base64 = String(file.contentBase64 || "").trim();
    if (!base64) {
      throw new Error(`文件 ${safeName || rawName || "未命名文件"} 内容为空，无法导入。`);
    }

    const buffer = Buffer.from(base64, "base64");
    if (!buffer.length) {
      throw new Error(`文件 ${safeName || rawName || "未命名文件"} 解析失败，无法导入。`);
    }

    const relativePath = await writeImportedRawFile(safeName, extension, buffer);
    imported.push({
      name: safeName,
      relativePath,
      format: extension.replace(/^\./, ""),
      indexed: SUPPORTED_EXTENSIONS.has(extension),
      assetOnly: !SUPPORTED_EXTENSIONS.has(extension),
    });
  }

  let knowledgeBase = await buildKnowledgeBase();
  let maintenance = null;
  if (syncAfterImport) {
    maintenance = await syncKnowledgeBase(knowledgeBase);
    knowledgeBase = await buildKnowledgeBase();
  }

  const importedDocs = imported
    .map((item) => knowledgeBase.docs.find((doc) => doc.relativePath === item.relativePath))
    .filter(Boolean)
    .map(sanitizeDocForState);

  return {
    imported,
    docs: importedDocs,
    maintenance,
    stats: knowledgeBase.stats,
  };
}

async function writeImportedRawFile(safeName, extension, buffer) {
  const bucket = resolveUploadBucket(extension);
  const targetDir = path.join(RAW_UPLOAD_ROOT, bucket);
  await fs.mkdir(targetDir, { recursive: true });

  const targetPath = await getAvailableUploadPath(targetDir, safeName);
  await fs.writeFile(targetPath, buffer);
  return path.relative(ROOT, targetPath).replaceAll(path.sep, "/");
}

function resolveUploadBucket(extension) {
  if (SUPPORTED_EXTENSIONS.has(extension)) {
    return extension === ".pdf" ? "pdf" : "docs";
  }
  return "images";
}

async function getAvailableUploadPath(targetDir, safeName) {
  const extension = path.extname(safeName);
  const stem = path.basename(safeName, extension);
  let candidate = path.join(targetDir, safeName);
  let counter = 2;

  while (existsSync(candidate)) {
    candidate = path.join(targetDir, `${stem}-${counter}${extension}`);
    counter += 1;
  }

  return candidate;
}

function sanitizeUploadFileName(fileName) {
  const baseName = path.basename(String(fileName || "").trim())
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

  if (!baseName) {
    return `upload-${Date.now()}.txt`;
  }

  if (!path.extname(baseName)) {
    return `${baseName}.txt`;
  }

  return baseName;
}

async function serveStatic(response, pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(PUBLIC_ROOT, safePath));
  if (!filePath.startsWith(PUBLIC_ROOT)) {
    sendText(response, 403, "Forbidden");
    return;
  }
  try {
    const stat = await fs.stat(filePath);
    const target = stat.isDirectory() ? path.join(filePath, "index.html") : filePath;
    const buffer = await fs.readFile(target);
    response.writeHead(200, { "Content-Type": STATIC_TYPES.get(path.extname(target).toLowerCase()) || "application/octet-stream" });
    response.end(buffer);
  } catch {
    sendText(response, 404, "Not found");
  }
}

async function buildKnowledgeBase() {
  const [rawDocs, wikiDocs] = await Promise.all([
    loadDirectoryDocuments(RAW_ROOT, "raw"),
    loadDirectoryDocuments(WIKI_ROOT, "wiki"),
  ]);
  const docs = [...wikiDocs, ...rawDocs];
  const docMap = new Map(docs.map((doc) => [doc.id, doc]));
  const aliasMap = buildAliasMap(docs);
  const graph = buildGraph(docs, aliasMap);
  const lint = runLint(wikiDocs, docMap, aliasMap, graph);
  const stats = {
    totalDocs: docs.length,
    wikiDocs: wikiDocs.length,
    rawDocs: rawDocs.length,
    totalLinks: graph.edges.length,
  };
  return { docs, docMap, aliasMap, graph, lint, stats };
}

async function loadDirectoryDocuments(rootDir, collection) {
  const filePaths = await walk(rootDir);
  const documents = [];
  for (const filePath of filePaths) {
    const extension = path.extname(filePath).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      continue;
    }

    const relativePath = path.relative(ROOT, filePath).replaceAll(path.sep, "/");
    const relativeWithoutExtension = relativePath.replace(/\.[^.]+$/, "");
    const source = await readDocumentSource(filePath, extension, relativePath);
    const { content, frontmatter, body } = source;
    const title = frontmatter.title || source.title || extractFirstHeading(body) || humanizeFileName(path.basename(filePath, extension));
    const plainText = stripMarkdown(body);

    documents.push({
      id: `${collection}:${relativeWithoutExtension}`,
      title,
      collection,
      section: inferSection(collection, relativePath),
      absolutePath: filePath,
      relativePath,
      relativeWithoutExtension,
      content,
      body,
      plainText,
      excerpt: excerptFromText(plainText),
      frontmatter,
      wikiLinks: extractWikiLinks(body),
      related: normalizeList(frontmatter.related).map(cleanWikiLinkLabel),
      sources: normalizeList(frontmatter.sources),
      aliases: [
        slugify(title),
        slugify(path.basename(filePath, extension)),
        slugify(relativeWithoutExtension),
        slugify(relativePath),
      ],
      format: source.format,
      extractionStatus: source.extractionStatus || "native",
      extractionMethod: source.extractionMethod || "",
      extractionWarning: source.extractionWarning || "",
      confidence: frontmatter.confidence || (collection === "wiki" ? "medium" : "source"),
      updated: frontmatter.updated || TODAY,
      created: frontmatter.created || TODAY,
    });
  }
  return documents.sort((left, right) => left.relativePath.localeCompare(right.relativePath, "zh-Hans-CN"));
}

function buildAliasMap(docs) {
  const aliasMap = new Map();
  for (const doc of docs) {
    for (const alias of doc.aliases) {
      if (!aliasMap.has(alias)) {
        aliasMap.set(alias, doc.id);
      }
    }
  }
  return aliasMap;
}

function buildGraph(docs, aliasMap) {
  const edges = [];
  const edgeKeys = new Set();
  for (const doc of docs) {
    for (const wikiLink of [...doc.wikiLinks, ...doc.related]) {
      const targetId = resolveAlias(aliasMap, wikiLink);
      if (!targetId || targetId === doc.id) {
        continue;
      }
      const edgeKey = `${doc.id}::${targetId}::wikilink`;
      if (!edgeKeys.has(edgeKey)) {
        edges.push({ from: doc.id, to: targetId, type: "wikilink" });
        edgeKeys.add(edgeKey);
      }
    }
    for (const source of doc.sources) {
      const targetId = resolveAlias(aliasMap, source);
      if (!targetId || targetId === doc.id) {
        continue;
      }
      const edgeKey = `${doc.id}::${targetId}::source`;
      if (!edgeKeys.has(edgeKey)) {
        edges.push({ from: doc.id, to: targetId, type: "source" });
        edgeKeys.add(edgeKey);
      }
    }
  }
  return {
    nodes: docs.map((doc) => ({ id: doc.id, title: doc.title, collection: doc.collection, section: doc.section })),
    edges,
  };
}

function runLint(wikiDocs, docMap, aliasMap, graph) {
  const incomingCount = new Map();
  for (const edge of graph.edges) {
    incomingCount.set(edge.to, (incomingCount.get(edge.to) || 0) + 1);
  }
  const ignoredOrphanIds = new Set(["wiki:wiki/index", "wiki:wiki/log", "wiki:wiki/overview"]);
  const orphans = [];
  const missingLinks = [];
  const pagesWithoutSources = [];

  for (const doc of wikiDocs) {
    if (!ignoredOrphanIds.has(doc.id) && !incomingCount.has(doc.id)) {
      orphans.push({ id: doc.id, label: `${doc.title} (${doc.relativePath})` });
    }
    if (!doc.sources.length) {
      pagesWithoutSources.push({ id: doc.id, label: `${doc.title} (${doc.relativePath})` });
    }
    for (const link of [...doc.wikiLinks, ...doc.related]) {
      if (!resolveAlias(aliasMap, link)) {
        missingLinks.push({ id: doc.id, label: `${doc.title}: [[${cleanWikiLinkLabel(link)}]]` });
      }
    }
  }

  return {
    orphans,
    missingLinks,
    pagesWithoutSources,
    totals: {
      wikiDocs: wikiDocs.length,
      allDocs: docMap.size,
    },
  };
}

function searchDocuments(knowledgeBase, query, options = {}) {
  const limit = options.limit || 6;
  const text = String(query || "").trim();
  if (!text) {
    return knowledgeBase.docs.slice(0, limit);
  }
  const intent = classifyQuestion(text);
  const tokens = buildSearchTerms(text);
  const scored = [];
  for (const doc of knowledgeBase.docs) {
    let score = doc.collection === "wiki" ? 6 : 0;
    const title = doc.title.toLowerCase();
    const plain = doc.plainText.toLowerCase();
    const pathText = doc.relativePath.toLowerCase();

    score += getDocumentIntentBoost(doc, intent);

    if (title.includes(text.toLowerCase())) {
      score += 24;
    }

    for (const token of tokens) {
      if (!token) {
        continue;
      }
      if (title.includes(token)) {
        score += 12;
      }
      if (pathText.includes(token)) {
        score += 6;
      }
      if (plain.includes(token)) {
        score += 4;
      }
    }
    if (doc.relativePath === "wiki/index.md" || doc.relativePath === "wiki/log.md") {
      score -= 4;
    }
    if (score > 0) {
      scored.push({ doc, score });
    }
  }
  return scored
    .sort((left, right) => right.score - left.score || left.doc.title.localeCompare(right.doc.title, "zh-Hans-CN"))
    .slice(0, limit)
    .map((entry) => entry.doc);
}

async function answerQuestion(question, knowledgeBase) {
  let activeKnowledgeBase = knowledgeBase;
  let maintenance = buildMaintenanceReport({ trigger: "question", stats: knowledgeBase.stats });
  if (hasAiProviderConfig()) {
    const maintenanceResult = await maybeMaintainKnowledgeBeforeAnswer(question, knowledgeBase);
    activeKnowledgeBase = maintenanceResult.knowledgeBase;
    maintenance = maintenanceResult.maintenance;
  }

  if (!activeKnowledgeBase.docs.length) {
    return {
      answer: "当前知识库还是空的。把你的资料放进 `raw/` 后，我就可以帮你检索、总结和生成 Wiki。",
      citations: [],
      maintenance,
    };
  }
  const wikiOnlyKnowledgeBase = { ...activeKnowledgeBase, docs: activeKnowledgeBase.docs.filter((doc) => doc.collection === "wiki") };
  const primaryResults = searchDocuments(wikiOnlyKnowledgeBase.docs.length ? wikiOnlyKnowledgeBase : activeKnowledgeBase, question, { limit: 5 });
  const expanded = expandWithNeighbors(primaryResults, activeKnowledgeBase);
  const citations = injectRelevantDiagramSources(question, expanded.slice(0, 6), activeKnowledgeBase);

  let answer;
  if (hasAiProviderConfig()) {
    try {
      answer = await answerQuestionWithModel(question, citations);
      answer = applyCanonicalDiagramIfAvailable(question, citations, answer);
    } catch (error) {
      answer = applyCanonicalDiagramIfAvailable(
        question,
        citations,
        buildFallbackAnswer(question, citations, error instanceof Error ? error.message : ""),
      );
    }
  } else {
    answer = applyCanonicalDiagramIfAvailable(question, citations, buildFallbackAnswer(question, citations));
  }
  return { answer, citations: citations.map(toCitation), maintenance };
}

async function maybeMaintainKnowledgeBeforeAnswer(question, knowledgeBase) {
  const pendingDocs = findRelevantUnsyncedRawDocs(question, knowledgeBase).slice(0, 2);
  if (!pendingDocs.length) {
    return {
      knowledgeBase,
      maintenance: buildMaintenanceReport({ trigger: "question", stats: knowledgeBase.stats }),
    };
  }

  let current = knowledgeBase;
  const updated = [];
  for (const rawDoc of pendingDocs) {
    const result = await composeWikiDraft(rawDoc.id, current, true);
    updated.push({
      id: rawDoc.id,
      title: rawDoc.title,
      relativePath: rawDoc.relativePath,
      savedDocId: result.savedDocId || "",
    });
    current = await buildKnowledgeBase();
  }

  const rebuilt = await rebuildKnowledgeLayerPages(current, {
    trigger: "question",
    updated,
    skipped: [],
  });

  return {
    knowledgeBase: rebuilt.knowledgeBase,
    maintenance: buildMaintenanceReport({
      trigger: "question",
      updated,
      skipped: [],
      regenerated: rebuilt.regenerated,
      stats: rebuilt.knowledgeBase.stats,
    }),
  };
}

async function syncKnowledgeBase(knowledgeBase) {
  let current = knowledgeBase;
  const rawDocs = current.docs.filter((doc) => doc.collection === "raw");
  const updated = [];
  const skipped = [];

  for (const rawDoc of rawDocs) {
    if (findSourceSummaryForRawDoc(rawDoc, current)) {
      skipped.push({
        id: rawDoc.id,
        title: rawDoc.title,
        relativePath: rawDoc.relativePath,
        reason: "已有来源摘要页",
      });
      continue;
    }

    const result = await composeWikiDraft(rawDoc.id, current, true);
    updated.push({
      id: rawDoc.id,
      title: rawDoc.title,
      relativePath: rawDoc.relativePath,
      savedDocId: result.savedDocId || "",
    });
    current = await buildKnowledgeBase();
  }

  const rebuilt = await rebuildKnowledgeLayerPages(current, {
    trigger: "sync",
    updated,
    skipped,
  });

  return {
    updated,
    skipped,
    regenerated: rebuilt.regenerated,
    stats: rebuilt.knowledgeBase.stats,
  };
}

function findRelevantUnsyncedRawDocs(question, knowledgeBase) {
  return searchDocuments(knowledgeBase, question, { limit: 6 })
    .filter((doc) => doc.collection === "raw")
    .filter((doc) => !findSourceSummaryForRawDoc(doc, knowledgeBase));
}

function findSourceSummaryForRawDoc(rawDoc, knowledgeBase) {
  return knowledgeBase.docs.find((doc) => {
    return doc.collection === "wiki"
      && doc.section === "sources"
      && Array.isArray(doc.sources)
      && doc.sources.includes(rawDoc.relativePath);
  }) || null;
}

function applyCanonicalDiagramIfAvailable(question, docs, answer) {
  const diagram = buildCanonicalDiagramForQuestion(question, docs);
  const referenceMedia = buildReferenceMediaSection(question, docs);
  if (!diagram) {
    return referenceMedia ? `${String(answer || "").trim()}\n\n${referenceMedia}`.trim() : answer;
  }

  const mermaidBlock = ["```mermaid", diagram, "```"].join("\n");
  let nextAnswer = String(answer || "").trim();
  if (/```mermaid[\s\S]*?```/u.test(nextAnswer)) {
    nextAnswer = nextAnswer.replace(/```mermaid[\s\S]*?```/u, mermaidBlock);
  } else {
    nextAnswer = `${nextAnswer}\n\n### 图示\n${mermaidBlock}`.trim();
  }

  return referenceMedia ? `${nextAnswer}\n\n${referenceMedia}`.trim() : nextAnswer;
}

function buildCanonicalDiagramForQuestion(question, docs) {
  const intent = classifyQuestion(question);
  if (!intent.asksDiagram) {
    return "";
  }

  if (intent.asksPath) {
    return buildPathMermaidDiagramFromDocs(docs);
  }

  if (intent.asksTopology) {
    return buildTobTopologyMermaidDiagram(question, docs);
  }

  if (intent.asksBoundary) {
    return buildBoundaryStructuredAnswer(question, docs)?.diagram || "";
  }

  if (intent.asksUsage) {
    return buildUsageMermaidDiagram(question, docs);
  }

  return "";
}

async function composeWikiDraft(sourceId, knowledgeBase, save) {
  const sourceDoc = knowledgeBase.docMap.get(sourceId);
  if (!sourceDoc || sourceDoc.collection !== "raw") {
    throw new Error("Only raw documents can be compiled into wiki drafts");
  }
  const relatedDocs = searchDocuments(knowledgeBase, `${sourceDoc.title} ${sourceDoc.plainText.slice(0, 280)}`, { limit: 4 })
    .filter((doc) => doc.collection === "wiki" && doc.id !== sourceDoc.id);

  let markdown;
  if (hasAiProviderConfig()) {
    try {
      markdown = await composeWikiDraftWithModel(sourceDoc, relatedDocs);
    } catch {
      markdown = buildFallbackDraft(sourceDoc, relatedDocs);
    }
  } else {
    markdown = buildFallbackDraft(sourceDoc, relatedDocs);
  }

  if (!save) {
    return { markdown: normalizeComposedWikiMarkdown(markdown), saved: false };
  }

  const targetName = slugify(`${path.basename(sourceDoc.relativeWithoutExtension)}-summary`);
  const targetPath = path.join(WIKI_ROOT, "sources", `${targetName}.md`);
  const normalizedMarkdown = normalizeComposedWikiMarkdown(markdown);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, ensureTrailingNewline(normalizedMarkdown), "utf8");
  await updateIndexAndLog(targetName, sourceDoc);
  return {
    markdown: normalizedMarkdown,
    saved: true,
    savedDocId: `wiki:${path.relative(ROOT, targetPath).replaceAll(path.sep, "/").replace(/\.[^.]+$/, "")}`,
  };
}

async function updateIndexAndLog(targetSlug, sourceDoc) {
  const indexPath = path.join(WIKI_ROOT, "index.md");
  const logPath = path.join(WIKI_ROOT, "log.md");
  await fs.mkdir(WIKI_ROOT, { recursive: true });

  const baseIndex = `---\ntitle: 知识索引\ntype: overview\nsources:\n  - ${sourceDoc.relativePath}\nrelated:\n  - "[[${targetSlug}]]"\ncreated: ${TODAY}\nupdated: ${TODAY}\nconfidence: medium\n---\n\n# 知识索引\n`;
  const baseLog = `---\ntitle: 知识库日志\ntype: overview\nsources:\n  - ${sourceDoc.relativePath}\nrelated:\n  - "[[${targetSlug}]]"\ncreated: ${TODAY}\nupdated: ${TODAY}\nconfidence: medium\n---\n\n# 知识库日志\n\n## ${TODAY}\n`;

  let indexText = await safeReadFile(indexPath, baseIndex);
  let logText = await safeReadFile(logPath, baseLog);

  const indexEntry = `- [[${targetSlug}]]: 来自 ${sourceDoc.relativePath} 的自动摘要`;
  if (!indexText.includes(`[[${targetSlug}]]`)) {
    indexText = `${indexText.trimEnd()}\n${indexEntry}\n`;
  }
  const logEntry = `- 生成来源摘要 [[${targetSlug}]]，来源：${sourceDoc.relativePath}`;
  logText = `${logText.trimEnd()}\n${logEntry}\n`;

  await fs.writeFile(indexPath, ensureTrailingNewline(indexText), "utf8");
  await fs.writeFile(logPath, ensureTrailingNewline(logText), "utf8");
}

function buildMaintenanceReport({
  trigger = "sync",
  updated = [],
  skipped = [],
  regenerated = [],
  stats = null,
} = {}) {
  return {
    trigger,
    updated,
    skipped,
    regenerated,
    stats,
  };
}

async function rebuildKnowledgeLayerPages(knowledgeBase, report = {}) {
  const pages = [
    {
      relativePath: "wiki/index.md",
      title: "审计知识索引",
    },
    {
      relativePath: "wiki/overview.md",
      title: "审计知识概览",
    },
    {
      relativePath: "wiki/log.md",
      title: "审计知识库日志",
    },
  ];
  const extendedReport = {
    ...report,
    regenerated: pages.map((page) => ({
      title: page.title,
      relativePath: page.relativePath,
    })),
  };

  const renderedPages = [
    {
      relativePath: "wiki/index.md",
      title: "审计知识索引",
      markdown: buildKnowledgeIndexPage(knowledgeBase, extendedReport),
    },
    {
      relativePath: "wiki/overview.md",
      title: "审计知识概览",
      markdown: buildKnowledgeOverviewPage(knowledgeBase, extendedReport),
    },
    {
      relativePath: "wiki/log.md",
      title: "审计知识库日志",
      markdown: buildKnowledgeLogPage(knowledgeBase, extendedReport),
    },
  ];

  for (const page of renderedPages) {
    const filePath = path.join(ROOT, page.relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, ensureTrailingNewline(page.markdown), "utf8");
  }

  return {
    knowledgeBase: await buildKnowledgeBase(),
    regenerated: renderedPages.map((page) => ({
      title: page.title,
      relativePath: page.relativePath,
    })),
  };
}

function buildKnowledgeIndexPage(knowledgeBase, report = {}) {
  const wikiDocs = knowledgeBase.docs.filter((doc) => doc.collection === "wiki");
  const conceptDocs = wikiDocs.filter((doc) => doc.section === "concepts");
  const workflowDocs = wikiDocs.filter((doc) => doc.section === "workflows");
  const sourceDocs = wikiDocs.filter((doc) => doc.section === "sources");
  const overviewDocs = wikiDocs.filter((doc) => doc.section === "overview" && !/index|log|overview$/u.test(path.basename(doc.relativeWithoutExtension)));
  const sourcePaths = collectKnowledgeLayerSourcePaths(knowledgeBase);
  const relatedTitles = uniqueStrings([
    "审计知识概览",
    ...conceptDocs.slice(0, 3).map((doc) => doc.title),
    ...workflowDocs.slice(0, 3).map((doc) => doc.title),
  ]);

  return [
    buildKnowledgeFrontmatter({
      title: "审计知识索引",
      sources: sourcePaths,
      related: relatedTitles,
      confidence: "high",
    }),
    "# 审计知识索引",
    "",
    "这份索引是原始资料与提问之间的持久化知识层入口。`raw/` 保留证据，`wiki/` 保留经过整理、交叉引用和持续维护后的知识页。",
    "",
    "## 如何使用这份知识层",
    "",
    "- 先浏览概览页和核心主题页，优先读取已经沉淀下来的综合结论。",
    "- 再沿着工作流页和关系图查看访问链路、边界和职责拆分。",
    "- 只有在需要追证时，再回到来源摘要页或 raw 原文。",
    "",
    "## 概览页",
    "",
    ...formatWikiLinkList(["审计知识概览", ...overviewDocs.map((doc) => doc.title)]),
    "",
    "## 核心主题页",
    "",
    ...formatWikiLinkList(conceptDocs.map((doc) => doc.title)),
    "",
    "## 工作流页",
    "",
    ...formatWikiLinkList(workflowDocs.map((doc) => doc.title)),
    "",
    "## 来源摘要页",
    "",
    ...formatWikiLinkList(sourceDocs.map((doc) => doc.title)),
    "",
    "## 本轮维护",
    "",
    ...formatMaintenanceHighlights(report),
  ].join("\n");
}

function buildKnowledgeOverviewPage(knowledgeBase, report = {}) {
  const stats = knowledgeBase.stats || { totalDocs: 0, wikiDocs: 0, rawDocs: 0, totalLinks: 0 };
  const conceptDocs = knowledgeBase.docs.filter((doc) => doc.collection === "wiki" && doc.section === "concepts");
  const workflowDocs = knowledgeBase.docs.filter((doc) => doc.collection === "wiki" && doc.section === "workflows");
  const synthesisSignals = collectSynthesisSignals(knowledgeBase.docs);
  const sourcePaths = collectKnowledgeLayerSourcePaths(knowledgeBase);

  return [
    buildKnowledgeFrontmatter({
      title: "审计知识概览",
      sources: sourcePaths,
      related: uniqueStrings([
        "审计知识索引",
        ...conceptDocs.slice(0, 3).map((doc) => doc.title),
        ...workflowDocs.slice(0, 2).map((doc) => doc.title),
      ]),
      confidence: "high",
    }),
    "# 审计知识概览",
    "",
    "这份 Wiki 不是一次性的检索缓存，而是原始资料与问题之间持续维护的中间层知识库。新资料会先被读入、整理、交叉引用，再回写到已有知识页中。",
    "",
    "## 当前知识层状态",
    "",
    `- 已纳入原始资料 ${stats.rawDocs} 份，已沉淀 Wiki 页面 ${stats.wikiDocs} 篇。`,
    `- 当前知识网络里已经建立 ${stats.totalLinks} 条显式关系链接。`,
    "- 回答问题时会优先使用 Wiki 页面；只有需要追证或补充细节时，才会回到 raw 原文。",
    "",
    "## 已经沉淀的主要主题",
    "",
    ...formatWikiLinkList(uniqueStrings([
      ...conceptDocs.map((doc) => doc.title),
      ...workflowDocs.map((doc) => doc.title),
    ]).slice(0, 10)),
    "",
    "## 本轮综合更新",
    "",
    ...formatMaintenanceHighlights(report),
    "",
    "## 当前值得继续追问的点",
    "",
    ...formatBulletLines(synthesisSignals.length ? synthesisSignals : [
      "继续补充能直接说明入向公网边界、专线策略和拓扑分工的材料。",
      "把设备角色、职责分工和访问路径继续收敛成更稳定的实体页与流程页。",
    ]),
  ].join("\n");
}

function buildKnowledgeLogPage(knowledgeBase, report = {}) {
  const stats = knowledgeBase.stats || { totalDocs: 0, wikiDocs: 0, rawDocs: 0, totalLinks: 0 };
  const sourcePaths = collectKnowledgeLayerSourcePaths(knowledgeBase);
  const updatedTitles = (report.updated || []).map((item) => item.title);
  const skippedTitles = (report.skipped || []).map((item) => item.title);
  const regeneratedTitles = (report.regenerated || []).map((item) => item.title);

  return [
    buildKnowledgeFrontmatter({
      title: "审计知识库日志",
      sources: sourcePaths,
      related: uniqueStrings(["审计知识索引", "审计知识概览"]),
      confidence: "high",
    }),
    "# 审计知识库日志",
    "",
    `## ${TODAY}`,
    "",
    `- 触发方式：${report.trigger === "question" ? "提问前自动维护" : "显式同步知识层"}。`,
    `- 当前状态：${stats.rawDocs} 份 raw，${stats.wikiDocs} 篇 wiki，${stats.totalLinks} 条关系链接。`,
    ...formatPrefixedLines("新增来源摘要", updatedTitles),
    ...formatPrefixedLines("已存在，跳过", skippedTitles),
    ...formatPrefixedLines("重建导航页", regeneratedTitles),
  ].join("\n");
}

function buildKnowledgeFrontmatter({ title, sources = [], related = [], confidence = "medium" }) {
  const normalizedSources = uniqueStrings(sources).slice(0, 8);
  const normalizedRelated = uniqueStrings(related).slice(0, 8);

  return [
    "---",
    `title: ${title}`,
    "type: overview",
    "sources:",
    ...formatFrontmatterList(normalizedSources),
    "related:",
    ...formatFrontmatterWikiList(normalizedRelated),
    `created: ${TODAY}`,
    `updated: ${TODAY}`,
    `confidence: ${confidence}`,
    "---",
    "",
  ].join("\n");
}

function collectKnowledgeLayerSourcePaths(knowledgeBase) {
  return uniqueStrings(
    knowledgeBase.docs
      .filter((doc) => doc.collection === "wiki")
      .flatMap((doc) => doc.sources || []),
  ).slice(0, 8);
}

function collectSynthesisSignals(docs) {
  const signals = [];
  const seen = new Set();

  for (const doc of docs) {
    if (doc.collection !== "wiki" || !["concepts", "workflows"].includes(doc.section)) {
      continue;
    }

    for (const line of extractBulletLines(doc.body)) {
      if (!/待验证|仍待|差异|需要|补充|确认|冲突|收口/u.test(line)) {
        continue;
      }
      const cleaned = line.replace(/^[-*]\s*/u, "").trim();
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        signals.push(cleaned);
      }
      if (signals.length >= 5) {
        return signals;
      }
    }
  }

  return signals;
}

function formatMaintenanceHighlights(report = {}) {
  const updatedTitles = (report.updated || []).map((item) => item.title);
  const regeneratedTitles = (report.regenerated || []).map((item) => item.title);
  const lines = [];

  if (updatedTitles.length) {
    lines.push(`- 本轮新增来源摘要 ${updatedTitles.length} 篇：${updatedTitles.join("、")}。`);
  } else {
    lines.push("- 本轮没有新增来源摘要，但仍会重建索引、概览和日志。");
  }

  if (regeneratedTitles.length) {
    lines.push(`- 已重建知识导航页：${regeneratedTitles.join("、")}。`);
  }

  if (report.trigger === "question") {
    lines.push("- 这次维护是由提问触发的，后续相近问题会优先复用这轮沉淀后的知识页。");
  } else {
    lines.push("- 这次维护是显式同步触发的，适合在批量导入资料后统一整理知识层。");
  }

  return lines;
}

function formatFrontmatterList(items) {
  if (!items.length) {
    return ["  - raw/审计资料/notes/资料导入说明.md"];
  }
  return items.map((item) => `  - ${item}`);
}

function formatFrontmatterWikiList(items) {
  if (!items.length) {
    return ['  - "[[审计知识索引]]"'];
  }
  return items.map((item) => `  - "[[${item}]]"`);
}

function formatWikiLinkList(items) {
  if (!items.length) {
    return ["- 暂无页面"];
  }
  return uniqueStrings(items).map((item) => `- [[${item}]]`);
}

function formatBulletLines(items) {
  if (!items.length) {
    return ["- 暂无内容"];
  }
  return items.map((item) => `- ${item}`);
}

function formatPrefixedLines(prefix, items) {
  if (!items.length) {
    return [`- ${prefix}：无。`];
  }
  return [`- ${prefix}：${items.join("、")}。`];
}

function uniqueStrings(items) {
  return [...new Set((items || []).filter(Boolean))];
}

function normalizeComposedWikiMarkdown(markdown) {
  let text = String(markdown || "").trim();
  text = text.replace(/^```(?:yaml|yml)\s*\n([\s\S]*?)\n```\s*/u, "$1\n\n");
  text = text.replace(/^```markdown\s*\n([\s\S]*?)\n```\s*$/u, "$1");
  return text.trim();
}

function buildFallbackAnswer(question, docs, modelError = "") {
  if (!docs.length) {
    return "当前知识库里还没有匹配内容。你可以先导入 raw 文档，或者先生成几篇 wiki 页面。";
  }
  const structured = buildStructuredFallbackAnswer(question, docs, modelError);
  if (structured) {
    return structured;
  }
  const passages = extractRelevantPassages(question, docs, 8);
  if (!passages.length) {
    return "当前找到了相关文档，但还没有抽取出足够准确的证据片段。建议换一种问法，或者补充更明确的关键词。";
  }

  const entities = extractQuestionEntities(question);
  const notes = modelError ? [`模型调用失败，已自动降级为本地回答。原因：${modelError}`] : [];
  const answerSections = [
    "# 回答",
    "",
  ];

  if (entities.length > 1) {
    answerSections.push("## 直接回答", "");
    let matchedEntityCount = 0;

    for (const entity of entities.slice(0, 6)) {
      const entityPassages = extractEntityPassages(entity, question, docs, 2);

      if (!entityPassages.length) {
        continue;
      }

      matchedEntityCount += 1;
      answerSections.push(`- \`${entity}\`：${buildPassageSummary(entityPassages)}`);
    }

    if (!matchedEntityCount) {
      answerSections.push(...buildGenericPassageSection(passages));
    }
  } else {
    answerSections.push(...buildGenericPassageSection(passages));
  }

  answerSections.push("", "## 依据", "");
  for (const item of passages.slice(0, 5)) {
    answerSections.push(`- [[${path.basename(item.doc.relativeWithoutExtension)}]]：${truncate(cleanPassageForAnswer(item.text), 120)}`);
  }

  answerSections.push("", "## 备注", "", "- 当前未配置外部模型，以上为本地证据式回答，会尽量直接贴近原始资料。");

  if (notes.length) {
    for (const note of notes) {
      answerSections.push(`- ${note}`);
    }
  }

  return answerSections.join("\n");
}

function buildStructuredFallbackAnswer(question, docs, modelError = "") {
  const intent = classifyQuestion(question);
  const notes = ["当前未配置外部模型，以上为本地证据式回答，会尽量直接贴近原始资料。"];
  if (modelError) {
    notes.push(`模型调用失败，已自动降级为本地回答。原因：${modelError}`);
  }

  if (intent.asksPath) {
    const result = buildPathStructuredAnswer(docs);
    if (result) {
      if (!result.diagram && intent.asksDiagram) {
        result.diagram = buildPathMermaidDiagramFromDocs(docs);
      }
      return formatStructuredAnswer(result, notes);
    }
  }

  if (intent.asksBoundary) {
    const result = buildBoundaryStructuredAnswer(question, docs);
    if (result) {
      if (!result.diagram && intent.asksDiagram) {
        result.diagram = buildBoundaryMermaidDiagram(result.direct);
      }
      return formatStructuredAnswer(result, notes);
    }
  }

  if (intent.asksUsage) {
    const result = buildEntityUsageStructuredAnswer(question, docs);
    if (result) {
      return formatStructuredAnswer(result, notes);
    }
  }

  return "";
}

function formatStructuredAnswer(result, notes = []) {
  const lines = ["# 回答", "", "## 直接回答", ""];
  for (const entry of result.direct) {
    lines.push(`- ${entry}`);
  }

  if (result.diagram) {
    lines.push("", "## 图示", "", "```mermaid", result.diagram, "```");
  }

  if (result.evidence.length) {
    lines.push("", "## 依据", "");
    for (const item of result.evidence.slice(0, 5)) {
      lines.push(`- [[${path.basename(item.doc.relativeWithoutExtension)}]]：${truncate(cleanPassageForAnswer(item.text), 140)}`);
    }
  }

  if (notes.length) {
    lines.push("", "## 备注", "");
    for (const note of notes) {
      lines.push(`- ${note}`);
    }
  }

  return lines.join("\n");
}

function buildPathStructuredAnswer(docs) {
  const workflowDoc = pickBestDoc(docs, (doc) => doc.section === "workflows")
    || pickBestDoc(docs, (doc) => /链路|路径|访问/u.test(doc.title));

  if (!workflowDoc) {
    return null;
  }

  const pathLine = extractPathNotationLine(workflowDoc.body) || extractPathNotationLine(workflowDoc.plainText);
  const routeNote = findDocLine(workflowDoc, /绕行|直连|独立/u);
  const direct = [];
  const evidence = [];

  if (pathLine) {
    direct.push(`当前资料里的明确口径是：\`${normalizePathLine(pathLine)}\``);
    evidence.push({ doc: workflowDoc, text: pathLine });
  }

  if (routeNote) {
    direct.push(routeNote);
    evidence.push({ doc: workflowDoc, text: routeNote });
  }

  return direct.length ? { direct, evidence, diagram: buildPathMermaidDiagram(pathLine) } : null;
}

function buildBoundaryStructuredAnswer(question, docs) {
  const boundaryDoc = pickBestDoc(docs, (doc) => doc.section === "concepts" && /边界|隔离/u.test(doc.title))
    || pickBestDoc(docs, (doc) => /边界|隔离/u.test(doc.title));

  if (!boundaryDoc) {
    return null;
  }

  const entities = extractQuestionEntities(question);
  const boundaryLines = extractBulletLines(boundaryDoc.body).filter((line) => /边界|隔离/u.test(line));
  const matchedLines = entities.length
    ? boundaryLines.filter((line) => entities.some((entity) => containsNormalized(line, entity)))
    : boundaryLines;
  const prioritizedLines = [
    ...matchedLines,
    ...boundaryLines.filter((line) => !matchedLines.includes(line)),
  ];
  const selectedLines = prioritizedLines.slice(0, 4);

  if (!selectedLines.length) {
    return null;
  }

  const logicNote = findDocLine(boundaryDoc, /逻辑安全域|不要把/u);
  const direct = [...selectedLines];
  const evidence = selectedLines.map((text) => ({ doc: boundaryDoc, text }));

  if (logicNote) {
    direct.push(logicNote);
    evidence.push({ doc: boundaryDoc, text: logicNote });
  }

  return { direct, evidence, diagram: buildBoundaryMermaidDiagram(selectedLines) };
}

function buildEntityUsageStructuredAnswer(question, docs) {
  const entities = extractQuestionEntities(question).slice(0, 6);
  if (!entities.length) {
    return null;
  }

  const conceptDoc = pickBestDoc(docs, (doc) => doc.section === "concepts" && /设备|策略|模型|控制/u.test(doc.title))
    || pickBestDoc(docs, (doc) => doc.section === "concepts");

  if (!conceptDoc) {
    return null;
  }

  const bulletLines = extractBulletLines(conceptDoc.body);
  const direct = [];
  const evidence = [];

  for (const entity of entities) {
    const preferredLine = bulletLines.find((line) => containsNormalized(line, entity) && /：|:/u.test(line));
    const fallbackLine = preferredLine || findDocLine(conceptDoc, new RegExp(escapeRegex(entity), "iu"));
    const rawSummary = preferredLine || fallbackLine;

    if (!rawSummary) {
      continue;
    }

    const summary = stripLeadingEntityLabel(rawSummary, entity);
    if (!summary) {
      continue;
    }

    direct.push(`\`${entity}\`：${summary}`);
    evidence.push({ doc: conceptDoc, text: rawSummary });
  }

  return direct.length ? { direct, evidence } : null;
}

function buildUsageMermaidDiagram(question, docs) {
  const entities = extractQuestionEntities(question).slice(0, 6);
  if (!entities.length) {
    return "";
  }

  const conceptDoc = pickBestDoc(docs, (doc) => doc.section === "concepts" && /设备|策略|模型|控制/u.test(doc.title))
    || pickBestDoc(docs, (doc) => doc.section === "concepts");

  if (!conceptDoc) {
    return "";
  }

  const bulletLines = extractBulletLines(conceptDoc.body);
  const lines = ["flowchart TD", '  CENTER["控制设备与策略模型"]'];
  let nodeIndex = 0;

  for (const entity of entities) {
    const preferredLine = bulletLines.find((line) => containsNormalized(line, entity) && /：|:/u.test(line));
    const fallbackLine = preferredLine || findDocLine(conceptDoc, new RegExp(escapeRegex(entity), "iu"));
    const rawSummary = preferredLine || fallbackLine;
    if (!rawSummary) {
      continue;
    }

    const summary = stripLeadingEntityLabel(rawSummary, entity);
    const nodeId = `U${nodeIndex}`;
    const noteId = `UN${nodeIndex}`;
    nodeIndex += 1;
    lines.push(`  ${nodeId}["${sanitizeMermaidLabel(entity)}"]`);
    lines.push(`  ${noteId}["${sanitizeMermaidLabel(truncate(summary, 36))}"]`);
    lines.push(`  CENTER --> ${nodeId}`);
    lines.push(`  ${nodeId} --> ${noteId}`);
  }

  return nodeIndex ? lines.join("\n") : "";
}

function buildTobTopologyMermaidDiagram(question, docs) {
  const text = String(question || "");
  if (!/tob|toc|办公网|内场|provider|互联网|拓扑|网络图|架构图/u.test(text)) {
    return "";
  }

  return [
    "flowchart LR",
    '  INTERNET["互联网 / 外部服务"]',
    '  USERS["guest / 员工 / 外包"]',
    "",
    '  subgraph OFFICE["办公网入口"]',
    '    CORE["IT SW-CORE"]',
    '    XACL["XACL"]',
    "    USERS --> CORE --> XACL",
    "  end",
    "",
    '  subgraph TOC["ToC 中转域"]',
    '    TOC_EDGE["ToC 机房 / 中转"]',
    "  end",
    "",
    '  subgraph CNBOE["TOB region-CN-BOE"]',
    '    BOE_ACC["公网接入区"]',
    '    BOE_SALE["售卖区"]',
    '    BOE_PUB["公共服务区"]',
    "    BOE_ACC --> BOE_SALE",
    "    BOE_ACC --> BOE_PUB",
    "  end",
    "",
    '  subgraph CNPROD["TOB region-CN-生产"]',
    '    DDOS["DDoS 高防"]',
    '    WAF["WAF"]',
    '    TLB["TLB"]',
    '    NAT["NAT"]',
    '    SALE_VPC["售卖区VPC"]',
    '    SMALL_PUB["小基架VPC-公共"]',
    '    SMALL_IND["小基架VPC-独立"]',
    '    POOL["并池VPC"]',
    '    FWD["正向代理"]',
    '    CLOUD["云产品VPC"]',
    '    PUB_SVC["公共服务区"]',
    '    PUB_BASE["云服务管理 / 公共基础服务"]',
    '    INNER["InnerTOP / OpenTOP"]',
    "    DDOS --> WAF --> TLB --> NAT",
    "    NAT --> SALE_VPC",
    "    NAT --> PUB_SVC",
    "    SALE_VPC --> SMALL_PUB",
    "    SALE_VPC --> SMALL_IND",
    "    SALE_VPC --> POOL",
    "    SALE_VPC --> FWD",
    "    SALE_VPC --> CLOUD",
    "    PUB_SVC --> PUB_BASE",
    "    PUB_SVC --> INNER",
    "  end",
    "",
    '  subgraph OVERSEA["TOB region-海外-生产"]',
    '    O_DDOS["DDoS 高防"]',
    '    O_WAF["WAF"]',
    '    O_TLB["TLB"]',
    '    O_NAT["NAT"]',
    '    O_SALE["售卖区VPC"]',
    '    O_PUB["公共服务区"]',
    '    O_INNER["InnerTOP / OpenTOP"]',
    "    O_DDOS --> O_WAF --> O_TLB --> O_NAT",
    "    O_NAT --> O_SALE",
    "    O_NAT --> O_PUB",
    "    O_PUB --> O_INNER",
    "  end",
    "",
    '  subgraph IDC["内场 IDC"]',
    '    IDC_BOE["IDC-BOE-CN"]',
    '    IDC_CN["IDC-CN"]',
    '    IDC_8N["IDC-18N"]',
    '    TOP_CN["TOP 网关"]',
    '    TOP_8N["TOP 网关"]',
    '    NSG_CN["NSG"]',
    '    NSG_8N["NSG"]',
    '    PROVIDER_CN["tob云产品 provider"]',
    '    PROVIDER_8N["tob云产品 provider"]',
    "    IDC_CN --> TOP_CN --> PROVIDER_CN",
    "    IDC_8N --> TOP_8N --> PROVIDER_8N",
    "    NSG_CN --> PROVIDER_CN",
    "    NSG_8N --> PROVIDER_8N",
    "  end",
    "",
    '  PLAN["2025年办公网直连专线"]',
    '  CEN_CN["CEN 并池专线"]',
    '  CROSS_CN["跨域专线"]',
    '  CEN_OS["CEN 专线"]',
    '  CROSS_OS["跨域专线"]',
    "",
    "  INTERNET --> DDOS",
    "  INTERNET --> O_DDOS",
    "  XACL --> TOC_EDGE",
    "  TOC_EDGE --> BOE_ACC",
    "  TOC_EDGE --> NAT",
    "  XACL -.-> PLAN -.-> NAT",
    "  BOE_PUB -.-> NAT",
    "  BOE_PUB --> IDC_BOE",
    "  POOL --> CEN_CN --> IDC_CN",
    "  PUB_SVC --> CROSS_CN --> NSG_CN",
    "  INNER --> TOP_CN",
    "  O_SALE --> CEN_OS --> IDC_8N",
    "  O_PUB --> CROSS_OS --> NSG_8N",
    "  O_INNER --> TOP_8N",
  ].join("\n");
}

function injectRelevantDiagramSources(question, citations, knowledgeBase) {
  const intent = classifyQuestion(question);
  if (!intent.asksDiagram) {
    return citations;
  }

  const selected = new Map(citations.map((doc) => [doc.id, doc]));
  const preferredPaths = [];

  if (intent.asksTopology || /tob|toc|办公网|内场|provider/u.test(question)) {
    preferredPaths.push("raw/审计资料/notes/Tob视角下的网络图-图解说明.md");
    preferredPaths.push("wiki/workflows/tob-to-idc-access-path.md");
    preferredPaths.push("wiki/workflows/office-to-tob-access-path.md");
  }

  for (const relativePath of preferredPaths) {
    const doc = knowledgeBase.docs.find((item) => item.relativePath === relativePath);
    if (doc) {
      selected.set(doc.id, doc);
    }
  }

  return [...selected.values()].slice(0, 6);
}

function buildReferenceMediaSection(question, docs) {
  const assets = resolveRelevantImageAssets(question, docs);
  if (!assets.length) {
    return "";
  }

  return [
    "### 参考原图",
    ...assets.map((asset) => `![${asset.alt}](${buildAssetUrl(asset.relativePath)})`),
  ].join("\n\n");
}

function resolveRelevantImageAssets(question, docs) {
  const assets = [];
  const text = String(question || "");
  const docPaths = docs.map((doc) => doc.relativePath);

  if (/tob|toc|办公网|内场|provider|拓扑|网络图|架构图/u.test(text) || docPaths.includes("raw/审计资料/notes/Tob视角下的网络图-图解说明.md")) {
    assets.push({
      alt: "Tob 视角下的网络图原图",
      relativePath: "raw/审计资料/images/Tob视角下的网络图.png",
    });
  }

  if (/资源层级|物理层|region|az|idc|rack/u.test(text)) {
    assets.push({
      alt: "网络资源层级原图",
      relativePath: "raw/审计资料/images/网络资源层级.png",
    });
  }

  return assets;
}

function buildAssetUrl(relativePath) {
  return `/api/asset?path=${encodeURIComponent(relativePath)}`;
}

function classifyQuestion(question) {
  const text = String(question || "").trim();
  const entityCount = extractQuestionEntities(text).length;
  const normalized = normalizeSearchTerm(text);
  return {
    asksDiagram: /mermaid|画图|画出|流程图|图示|示意图|架构图|网络图|拓扑图|时序图|用图|可视化/u.test(text),
    asksTopology: /拓扑|网络图|架构图|区域图|分区图|办公网.*tob|tob.*toc|toc.*tob|provider|内场/u.test(text),
    asksPath: /链路|路径|怎么走|经过|访问/u.test(text),
    asksBoundary: /边界|隔离/u.test(text),
    asksUsage: /场景|使用|作用|职责|区别|分别/u.test(text) || (entityCount > 1 && /(nsg|xacl|acl|nat|proxy|waf|tlb|plb|防火墙|交换机)/u.test(normalized)),
  };
}

function getDocumentIntentBoost(doc, intent) {
  let score = 0;

  if (doc.collection === "wiki") {
    if (doc.section === "concepts") {
      score += 5;
    } else if (doc.section === "workflows") {
      score += 4;
    } else if (doc.section === "sources") {
      score -= 2;
    }
  }

  if (intent.asksPath) {
    if (doc.section === "workflows") {
      score += 12;
    }
    if (/链路|路径|访问/u.test(doc.title)) {
      score += 8;
    }
  }

  if (intent.asksTopology) {
    if (doc.section === "concepts" || doc.section === "workflows") {
      score += 10;
    }
    if (/网络|拓扑|架构|映射|路径|访问/u.test(doc.title)) {
      score += 8;
    }
  }

  if (intent.asksBoundary) {
    if (doc.section === "concepts") {
      score += 10;
    }
    if (/边界|隔离/u.test(doc.title)) {
      score += 10;
    }
  }

  if (intent.asksUsage) {
    if (doc.section === "concepts") {
      score += 10;
    }
    if (/设备|策略|模型|控制/u.test(doc.title)) {
      score += 8;
    }
  }

  if (intent.asksDiagram) {
    if (doc.section === "workflows" || doc.section === "concepts") {
      score += 4;
    }
    if (/链路|路径|边界|隔离|架构|网络/u.test(doc.title)) {
      score += 4;
    }
  }

  return score;
}

function pickBestDoc(docs, predicate) {
  return docs.find((doc) => predicate(doc)) || null;
}

function extractBulletLines(text) {
  return String(text || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/u.test(line))
    .map((line) => line.replace(/^[-*]\s+/u, "").replace(/`/g, "").trim())
    .filter(Boolean);
}

function extractDocLines(text) {
  return String(text || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 8)
    .map((line) => line.replace(/^#+\s+/u, "").replace(/`/g, "").trim())
    .filter(Boolean);
}

function findDocLine(doc, pattern) {
  return extractDocLines(doc.body).find((line) => pattern.test(line))
    || extractDocLines(doc.plainText).find((line) => pattern.test(line))
    || "";
}

function extractPathNotationLine(text) {
  return extractDocLines(text).find((line) => /->|→|>/u.test(line) && line.length <= 120) || "";
}

function normalizePathLine(line) {
  const parts = String(line || "")
    .split(/\s*(?:->|→|>)\s*/u)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length >= 2 ? parts.join(" -> ") : String(line || "").replace(/\s+/g, " ").trim();
}

function buildPathMermaidDiagramFromDocs(docs) {
  const workflowDoc = pickBestDoc(docs, (doc) => doc.section === "workflows")
    || pickBestDoc(docs, (doc) => /链路|路径|访问/u.test(doc.title));
  if (!workflowDoc) {
    return "";
  }
  return buildPathMermaidDiagram(extractPathNotationLine(workflowDoc.body) || extractPathNotationLine(workflowDoc.plainText));
}

function buildPathMermaidDiagram(pathLine) {
  const nodes = normalizePathLine(pathLine)
    .split(/\s*->\s*/u)
    .map((part) => part.trim())
    .filter(Boolean);

  if (nodes.length < 2) {
    return "";
  }

  const lines = ["flowchart LR"];
  nodes.forEach((label, index) => {
    lines.push(`  P${index}["${sanitizeMermaidLabel(label)}"]`);
  });
  for (let index = 0; index < nodes.length - 1; index += 1) {
    lines.push(`  P${index} --> P${index + 1}`);
  }
  return lines.join("\n");
}

function buildBoundaryMermaidDiagram(boundaryLines) {
  const pairs = boundaryLines
    .map(parseBoundaryLine)
    .filter(Boolean);

  if (!pairs.length) {
    return "";
  }

  const nodeIds = new Map();
  const lines = ["flowchart TD"];
  let nodeIndex = 0;

  for (const pair of pairs) {
    for (const label of [pair.from, pair.to]) {
      if (!nodeIds.has(label)) {
        const id = `B${nodeIndex}`;
        nodeIndex += 1;
        nodeIds.set(label, id);
        lines.push(`  ${id}["${sanitizeMermaidLabel(label)}"]`);
      }
    }
  }

  for (const pair of pairs) {
    const fromId = nodeIds.get(pair.from);
    const toId = nodeIds.get(pair.to);
    if (!fromId || !toId) {
      continue;
    }
    const edgeLabel = pair.label ? `|${sanitizeMermaidLabel(pair.label)}|` : "";
    lines.push(`  ${fromId} -->${edgeLabel} ${toId}`);
  }

  return lines.join("\n");
}

function parseBoundaryLine(line) {
  const cleaned = String(line || "").replace(/[。；;]+$/u, "").trim();
  if (!cleaned) {
    return null;
  }

  const colonMatch = cleaned.match(/^(.+?)与(.+?)：(.+)$/u);
  if (colonMatch) {
    return {
      from: colonMatch[1].trim(),
      to: colonMatch[2].trim(),
      label: colonMatch[3].trim(),
    };
  }

  const betweenMatch = cleaned.match(/^(.+?)与(.+?)之间的(.+)$/u);
  if (betweenMatch) {
    return {
      from: betweenMatch[1].trim(),
      to: betweenMatch[2].trim(),
      label: betweenMatch[3].trim(),
    };
  }

  return null;
}

function sanitizeMermaidLabel(value) {
  return String(value || "")
    .replace(/"/g, "'")
    .replace(/\n+/g, " ")
    .trim();
}

function stripLeadingEntityLabel(text, entity) {
  const pattern = new RegExp(`^${escapeRegex(entity)}\\s*[：:]\\s*`, "iu");
  return String(text || "")
    .replace(/`/g, "")
    .replace(pattern, "")
    .trim();
}

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function loadLocalEnv(rootDir) {
  const externalEnvKeys = new Set(Object.keys(process.env));
  for (const fileName of [".env", ".env.local"]) {
    const filePath = path.join(rootDir, fileName);
    if (!existsSync(filePath)) {
      continue;
    }

    const content = readFileSync(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/u)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) {
        continue;
      }

      const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u);
      if (!match) {
        continue;
      }

      const [, key, rawValue] = match;
      if (externalEnvKeys.has(key)) {
        continue;
      }

      process.env[key] = parseEnvValue(rawValue);
    }
  }
}

function parseEnvValue(rawValue) {
  const value = String(rawValue || "").trim();
  if (!value) {
    return "";
  }

  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }

  const hashIndex = value.indexOf("#");
  return hashIndex === -1 ? value : value.slice(0, hashIndex).trim();
}

function getAiApiKey() {
  return String(process.env.ARK_API_KEY || process.env.OPENAI_API_KEY || "").trim();
}

function getAiBaseUrl() {
  return String(process.env.ARK_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").trim();
}

function getAiModel() {
  return String(process.env.ARK_MODEL || process.env.OPENAI_MODEL || "gpt-4.1-mini").trim();
}

function getAiRequestTimeoutMs() {
  const fallback = getAiProviderName() === "volcengine-ark" ? 90_000 : 45_000;
  return parsePositiveInteger(process.env.AI_TIMEOUT_MS, fallback);
}

function getAiContextSnippetLength() {
  const fallback = getAiProviderName() === "volcengine-ark" ? 900 : 1200;
  return parsePositiveInteger(process.env.AI_CONTEXT_SNIPPET_LENGTH, fallback);
}

function hasAiProviderConfig() {
  return Boolean(getAiApiKey() && getAiBaseUrl() && getAiModel());
}

function getAiProviderName() {
  if (process.env.ARK_API_KEY || process.env.ARK_BASE_URL || process.env.ARK_MODEL) {
    return "volcengine-ark";
  }
  return "openai-compatible";
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || "").trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function buildGenericPassageSection(passages) {
  const sections = ["## 直接回答", ""];
  for (const item of passages.slice(0, 4)) {
    sections.push(`- [[${path.basename(item.doc.relativeWithoutExtension)}]]：${truncate(cleanPassageForAnswer(item.text), 140)}`);
  }
  return sections;
}

function buildPassageSummary(passages) {
  const seen = new Set();
  const parts = [];

  for (const item of passages) {
    const snippet = `${path.basename(item.doc.relativeWithoutExtension)} 提到：${truncate(cleanPassageForAnswer(item.text), 90)}`;
    if (!seen.has(snippet)) {
      parts.push(snippet);
      seen.add(snippet);
    }
  }

  return parts.join("；");
}

function extractEntityPassages(entity, question, docs, limit = 2) {
  const normalizedEntity = normalizeSearchTerm(entity);
  const siblingEntities = extractQuestionEntities(question)
    .map((item) => normalizeSearchTerm(item))
    .filter((item) => item && item !== normalizedEntity);
  const matches = [];

  for (const doc of docs) {
    const candidates = splitIntoPassages(doc.plainText);
    for (const candidate of candidates) {
      const cleaned = cleanPassageForAnswer(candidate);
      const normalizedCandidate = normalizeSearchTerm(cleaned);
      if (!cleaned || normalizedCandidate === normalizeSearchTerm(doc.title)) {
        continue;
      }
      if (!normalizedCandidate.includes(normalizedEntity) && !containsNormalized(doc.title, entity)) {
        continue;
      }

      let score = 0;
      if (normalizedCandidate.includes(normalizedEntity)) {
        score += 18;
      }
      if (containsNormalized(doc.title, entity)) {
        score += 8;
      }
      if (doc.collection === "wiki") {
        score += 4;
      }
      if (cleaned.length >= 24 && cleaned.length <= 180) {
        score += 3;
      }

      const siblingHitCount = siblingEntities.filter((item) => normalizedCandidate.includes(item)).length;
      score -= siblingHitCount * 6;

      if (score > 0) {
        matches.push({ doc, text: cleaned, score });
      }
    }
  }

  return matches
    .sort((left, right) => right.score - left.score || left.doc.title.localeCompare(right.doc.title, "zh-Hans-CN"))
    .slice(0, limit);
}

function extractRelevantPassages(question, docs, limit = 8) {
  const terms = buildSearchTerms(question);
  const passages = [];

  for (const doc of docs) {
    const candidates = splitIntoPassages(doc.plainText);
    for (const candidate of candidates) {
      const cleaned = cleanPassageForAnswer(candidate);
      if (!cleaned) {
        continue;
      }
      if (normalizeSearchTerm(cleaned) === normalizeSearchTerm(doc.title)) {
        continue;
      }

      let score = 0;
      const normalizedCandidate = cleaned.toLowerCase();

      for (const term of terms) {
        if (!term) {
          continue;
        }
        if (normalizedCandidate.includes(term)) {
          score += term.length > 3 ? 8 : 5;
        }
        if (doc.title.toLowerCase().includes(term)) {
          score += 4;
        }
      }

      if (!score) {
        continue;
      }

      passages.push({
        doc,
        text: cleaned,
        score: score + (doc.collection === "wiki" ? 3 : 0),
      });
    }
  }

  return passages
    .sort((left, right) => right.score - left.score || left.doc.title.localeCompare(right.doc.title, "zh-Hans-CN"))
    .slice(0, limit);
}

function splitIntoPassages(text) {
  return String(text || "")
    .split(/\n{2,}|(?<=[。！？!?；;])/u)
    .map((part) => part.trim())
    .filter((part) => part.length >= 12);
}

function cleanPassageForAnswer(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .replace(/^[-*]\s+/, "")
    .trim();
}

function buildSearchTerms(query) {
  const tokenTerms = tokenize(query)
    .map((token) => normalizeSearchTerm(token))
    .filter((token) => isUsefulSearchTerm(token));
  const entityTerms = extractQuestionEntities(query)
    .map((token) => normalizeSearchTerm(token))
    .filter((token) => isUsefulSearchTerm(token));
  const merged = [...new Set([...entityTerms, ...tokenTerms])];
  return merged.length ? merged : tokenize(query).map((token) => normalizeSearchTerm(token)).filter(Boolean);
}

function extractQuestionEntities(question) {
  const head = String(question || "")
    .replace(/[？?]/g, "")
    .split(/什么|哪些|哪个|如何|怎么|为什么|是否|区别|作用|职责|流程|路径|场景|使用|介绍|说明/u)[0]
    .replace(/分别在|分别|一下|一下子|请问|请教|帮我|帮忙/gu, " ")
    .trim();

  if (!head) {
    return [];
  }

  return head
    .split(/[、,，/]|以及|和|与/u)
    .map((part) => part.trim())
    .map((part) => part
      .replace(/之间.*$/u, "")
      .replace(/(?:目前|当前|现在).*$/u, "")
      .replace(/(?:有哪些|有什么|是什么|是啥).*$/u, "")
      .replace(/[是有]$/u, "")
      .trim())
    .filter((part) => part && part.length >= 2);
}

function normalizeSearchTerm(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[“”"'`]/g, "");
}

function isUsefulSearchTerm(term) {
  if (!term) {
    return false;
  }

  if (QUESTION_STOPWORDS.has(term)) {
    return false;
  }

  if (/^[\p{Script=Han}]$/u.test(term)) {
    return false;
  }

  return term.length >= 2;
}

function containsNormalized(haystack, needle) {
  return normalizeSearchTerm(haystack).includes(normalizeSearchTerm(needle));
}

function buildFallbackDraft(sourceDoc, relatedDocs) {
  const paragraphs = sourceDoc.plainText.split(/\n+/).map((entry) => entry.trim()).filter(Boolean).slice(0, 6);
  const bullets = paragraphs.slice(1, 5).map((paragraph) => `- ${truncate(paragraph, 120)}`);
  const related = relatedDocs.slice(0, 3).map((doc) => `  - "[[${path.basename(doc.relativeWithoutExtension)}]]"`).join("\n");
  const title = `${sourceDoc.title} 摘要`;
  const sourceOverview = sourceDoc.format === "pdf"
    ? `这是一份 PDF 原始资料，系统已自动提取其中的文本用于知识编译。\n\n${paragraphs[0] || "这是一份待进一步结构化的 PDF 资料。"}`
    : (paragraphs[0] || "这是一份待进一步结构化的原始资料。");
  return `
---
title: ${title}
type: source-summary
sources:
  - ${sourceDoc.relativePath}
related:
${related || '  - "[[overview]]"'}
created: ${TODAY}
updated: ${TODAY}
confidence: medium
---

# ${title}

## 资料概述

${sourceOverview}

## 关键事实

${bullets.join("\n") || "- 待补充关键事实"}

## 待验证问题

- 这份资料里哪些结论应该写回现有概念页？
- 是否需要新建比较页或工作流页？
- 哪些表述需要补充更多原始来源交叉验证？
`.trim();
}

function expandWithNeighbors(results, knowledgeBase) {
  const selected = new Map();
  for (const doc of results) {
    selected.set(doc.id, doc);
  }
  for (const edge of knowledgeBase.graph.edges) {
    if (selected.has(edge.from) && knowledgeBase.docMap.has(edge.to)) {
      selected.set(edge.to, knowledgeBase.docMap.get(edge.to));
    }
  }
  return [...selected.values()].slice(0, 6);
}

async function callOpenAI({ systemPrompt, userPrompt }) {
  const baseUrl = getAiBaseUrl().replace(/\/$/, "");
  const apiKey = getAiApiKey();
  const response = await fetch(`${baseUrl}/responses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(getAiRequestTimeoutMs()),
    body: JSON.stringify({
      model: getAiModel(),
      input: [
        { role: "system", content: [{ type: "input_text", text: systemPrompt }] },
        { role: "user", content: [{ type: "input_text", text: userPrompt }] },
      ],
    }),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error?.message || "Model request failed");
  }
  return extractResponseText(payload);
}

async function answerQuestionWithModel(question, citations) {
  try {
    return await callOpenAI({
      systemPrompt: buildQuestionSystemPrompt(),
      userPrompt: buildQuestionUserPrompt(question, citations, false),
    });
  } catch (error) {
    if (!isRetryableModelTimeout(error)) {
      throw error;
    }

    return callOpenAI({
      systemPrompt: buildQuestionSystemPrompt(),
      userPrompt: buildQuestionUserPrompt(question, citations, true),
    });
  }
}

async function composeWikiDraftWithModel(sourceDoc, relatedDocs) {
  const systemPrompt = buildComposeSystemPrompt(await readAgentsSchema());

  try {
    return await callOpenAI({
      systemPrompt,
      userPrompt: buildComposeUserPrompt(sourceDoc, relatedDocs, false),
    });
  } catch (error) {
    if (!isRetryableModelTimeout(error)) {
      throw error;
    }

    return callOpenAI({
      systemPrompt,
      userPrompt: buildComposeUserPrompt(sourceDoc, relatedDocs, true),
    });
  }
}

function buildQuestionUserPrompt(question, citations, compactMode) {
  const intent = classifyQuestion(question);
  const context = buildCitationContext(citations, {
    maxDocs: compactMode ? 3 : 5,
    snippetLength: compactMode ? 500 : getAiContextSnippetLength(),
  });

  const instructions = [];

  if (compactMode) {
    instructions.push("请只基于最相关的证据回答，优先给出直接结论，不要展开与问题无关的背景。");
  } else {
    instructions.push("请把现有 Wiki 页面当作优先使用的知识层，把 raw 资料当作追证和补充依据。");
    instructions.push("回答时优先整合已有结论、关系和主题页，不要每次都像第一次阅读资料那样从零拼装。");
  }

  if (intent.asksDiagram) {
    instructions.push("这是一个画图类问题。请在回答中包含一个合法的 ```mermaid 代码块，图中节点与关系必须来自上下文证据。");
    instructions.push("如果适合表达链路或拓扑，优先使用 flowchart；如果是交互步骤，再使用 sequenceDiagram。");
    instructions.push("Mermaid 代码里不要使用 HTML 标签，例如 <b>、<br>、<span>；节点文字保持纯文本。");
    instructions.push("如果上下文里已经有原始图解、拓扑页或路径页，请先整合已有图和已有知识页，再补充必要的结构化梳理。");
  }

  return [
    `问题：${question}`,
    "",
    ...instructions,
    "",
    "知识库上下文：",
    context,
  ].join("\n");
}

function buildComposeUserPrompt(sourceDoc, relatedDocs, compactMode) {
  const bodyLength = compactMode ? 2400 : 4000;
  const references = relatedDocs
    .slice(0, compactMode ? 2 : 4)
    .map((doc) => `- ${doc.title} (${doc.relativePath})`)
    .join("\n");

  return [
    "请把下面这份原始资料编译成一个 Markdown Wiki 来源摘要页。",
    "",
    `资料路径：${sourceDoc.relativePath}`,
    `标题：${sourceDoc.title}`,
    "",
    "内容：",
    truncate(sourceDoc.body, bodyLength),
    "",
    "可参考的现有页面：",
    references || "- 无",
  ].join("\n");
}

function buildCitationContext(citations, options = {}) {
  const maxDocs = options.maxDocs || 5;
  const snippetLength = options.snippetLength || getAiContextSnippetLength();

  return citations
    .slice(0, maxDocs)
    .map((doc, index) => `[#${index + 1}] ${doc.title}\nPath: ${doc.relativePath}\n${truncate(doc.plainText, snippetLength)}`)
    .join("\n\n");
}

function isRetryableModelTimeout(error) {
  const message = String(error instanceof Error ? error.message : error || "");
  const name = error instanceof Error ? error.name : "";
  return name === "AbortError"
    || name === "TimeoutError"
    || /aborted due to timeout|timeout/i.test(message);
}

async function readDocumentSource(filePath, extension, relativePath) {
  const stat = await fs.stat(filePath);
  const cached = documentSourceCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.source;
  }

  const source = extension === ".pdf"
    ? await readPdfDocument(filePath, relativePath)
    : await readTextDocument(filePath, extension);

  documentSourceCache.set(filePath, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    source,
  });

  return source;
}

async function readTextDocument(filePath, extension) {
  const rawContent = await fs.readFile(filePath, "utf8");
  const { frontmatter, body } = parseFrontmatter(rawContent);
  return {
    content: rawContent,
    frontmatter,
    body,
    title: extractFirstHeading(body),
    format: extension.slice(1),
    extractionStatus: "native",
    extractionMethod: "",
    extractionWarning: "",
  };
}

async function readPdfDocument(filePath, relativePath) {
  const extraction = await extractPdfText(filePath);
  const title = humanizeFileName(path.basename(filePath, ".pdf"));
  const body = buildPdfDisplayContent(title, relativePath, extraction);
  return {
    content: body,
    frontmatter: {},
    body,
    title,
    format: "pdf",
    extractionStatus: extraction.status,
    extractionMethod: extraction.method,
    extractionWarning: extraction.warning,
  };
}

async function extractPdfText(filePath) {
  try {
    const { stdout } = await execFileAsync("pdftotext", ["-layout", "-enc", "UTF-8", filePath, "-"], {
      timeout: 20_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const text = sanitizePdfText(stdout);
    if (text) {
      return {
        text,
        status: "extracted",
        method: "pdftotext",
        warning: "",
      };
    }
  } catch (error) {
    const fallback = await extractPdfTextFromMetadata(filePath);
    if (fallback.text) {
      return fallback;
    }
    return {
      text: "",
      status: "failed",
      method: "",
      warning: buildPdfExtractionWarning(error),
    };
  }

  const fallback = await extractPdfTextFromMetadata(filePath);
  if (fallback.text) {
    return fallback;
  }

  return {
    text: "",
    status: "failed",
    method: "",
    warning: "这个 PDF 没有提取出可用文本，可能是扫描件或纯图片型 PDF。",
  };
}

async function extractPdfTextFromMetadata(filePath) {
  try {
    const { stdout } = await execFileAsync("mdls", ["-name", "kMDItemTextContent", "-raw", filePath], {
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const text = sanitizePdfText(stdout);
    if (text && text !== "(null)") {
      return {
        text,
        status: "extracted",
        method: "mdls",
        warning: "已使用系统元数据作为 PDF 文本提取后备方案。",
      };
    }
  } catch {
    return {
      text: "",
      status: "failed",
      method: "",
      warning: "",
    };
  }

  return {
    text: "",
    status: "failed",
    method: "",
    warning: "",
  };
}

function buildPdfDisplayContent(title, relativePath, extraction) {
  const lines = [
    `# ${title}`,
    "",
    `> 原始文件：\`${relativePath}\``,
    "> 这是一个 PDF 文档，系统已自动提取文本供检索、问答和 Wiki 编译使用。",
  ];

  if (extraction.method) {
    lines.push(`> 提取方式：\`${extraction.method}\``);
  }

  if (extraction.warning) {
    lines.push(`> 提示：${extraction.warning}`);
  }

  lines.push("", "## 提取文本", "", extraction.text || "未提取到可用文本。");
  return lines.join("\n");
}

function sanitizePdfText(text) {
  return String(text || "")
    .replace(/\f/g, "\n\n")
    .replace(/\u0000/g, "")
    .replace(/\r/g, "")
    .trim();
}

function buildPdfExtractionWarning(error) {
  if (error instanceof Error && /may not be a PDF file/i.test(error.message)) {
    return "这个文件看起来不是有效的 PDF。";
  }

  return "这个 PDF 没有提取出可用文本，可能是扫描件、图片型 PDF，或文本层不可用。";
}

function extractResponseText(payload) {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  const texts = [];
  for (const item of payload.output || []) {
    for (const content of item.content || []) {
      if (typeof content.text === "string") {
        texts.push(content.text);
      }
    }
  }
  return texts.join("\n").trim();
}

function buildQuestionSystemPrompt() {
  return [
    "你是一个 AI Wiki 助手。",
    "请优先根据给定知识库上下文回答，不要编造额外来源。",
    "这套系统的目标不是临时检索，而是持续维护一层持久化的 Wiki 知识库。",
    "回答时把 Wiki 页面视为已经整理过的知识层，把 raw 资料视为来源和追证材料。",
    "回答使用中文，结构清晰，优先输出结论、依据、建议。",
    "如果上下文不足，要明确说明不确定性。",
    "适当使用 [[页面名]] 形式引用页面。",
    "如果用户明确要求画图、流程图、架构图、网络图、拓扑图或 Mermaid，请输出一个合法的 ```mermaid 代码块，并只使用上下文中有依据的实体与关系。",
    "画图类回答优先用 flowchart，链路问题可用 flowchart LR，步骤问题可用 sequenceDiagram。",
    "不要在 Mermaid 代码中使用 HTML 标签或 Markdown 样式，例如 <b>、<br>、**加粗**。",
    "如果上下文中已经存在原始图、图解说明、路径页或主题页，优先整合这些已有材料，而不是画过度简化的新图。",
  ].join("\n");
}

function buildComposeSystemPrompt(schemaText) {
  return [
    "你是一个负责维护 Markdown Wiki 的知识编译助手。",
    "请把用户提供的原始资料转成一个结构化来源摘要页，并让它能够被现有知识层持续引用和复用。",
    "输出必须是合法 Markdown，包含 frontmatter。",
    "不要虚构未提供的来源路径。",
    "",
    "Schema 参考：",
    schemaText,
  ].join("\n");
}

async function readAgentsSchema() {
  try {
    return await fs.readFile(AGENTS_PATH, "utf8");
  } catch {
    return "No schema file found.";
  }
}

async function writeLintReport(lint) {
  await fs.mkdir(OUTPUT_ROOT, { recursive: true });
  const reportPath = path.join(OUTPUT_ROOT, `lint-${TODAY}.md`);
  const content = `
# Lint Report ${TODAY}

## Summary

- Wiki pages: ${lint.totals.wikiDocs}
- All documents: ${lint.totals.allDocs}
- Orphans: ${lint.orphans.length}
- Missing links: ${lint.missingLinks.length}
- Pages without sources: ${lint.pagesWithoutSources.length}

## Orphans

${lint.orphans.map((item) => `- ${item.label}`).join("\n") || "- none"}

## Missing Links

${lint.missingLinks.map((item) => `- ${item.label}`).join("\n") || "- none"}

## Pages Without Sources

${lint.pagesWithoutSources.map((item) => `- ${item.label}`).join("\n") || "- none"}
`.trim();
  await fs.writeFile(reportPath, ensureTrailingNewline(content), "utf8");
  return reportPath;
}

async function walk(rootDir) {
  const results = [];
  try {
    const entries = await fs.readdir(rootDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const fullPath = path.join(rootDir, entry.name);
      if (entry.isDirectory()) {
        results.push(...(await walk(fullPath)));
      } else {
        results.push(fullPath);
      }
    }
  } catch {
    return [];
  }
  return results;
}

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { frontmatter: {}, body: content };
  }
  return { frontmatter: parseSimpleYaml(match[1]), body: content.slice(match[0].length) };
}

function parseSimpleYaml(text) {
  const result = {};
  let currentKey = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    const keyMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (keyMatch) {
      currentKey = keyMatch[1];
      const value = keyMatch[2].trim();
      result[currentKey] = value ? stripQuotes(value) : [];
      continue;
    }
    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentKey) {
      if (!Array.isArray(result[currentKey])) {
        result[currentKey] = [];
      }
      result[currentKey].push(stripQuotes(listMatch[1].trim()));
    }
  }
  return result;
}

function normalizeList(value) {
  if (!value) {
    return [];
  }
  const values = Array.isArray(value) ? value : [value];
  return values
    .map((item) => String(item || "").trim())
    .filter((item) => item && item !== "[]");
}

function stripQuotes(text) {
  return text.replace(/^['"]|['"]$/g, "");
}

function extractFirstHeading(markdown) {
  const match = markdown.match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : "";
}

function stripMarkdown(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/^>\s?/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~-]/g, "")
    .replace(/\r/g, "")
    .trim();
}

function excerptFromText(text) {
  return truncate(text.replace(/\s+/g, " "), 120);
}

function extractWikiLinks(text) {
  const sanitized = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]+`/g, " ");
  const links = [];
  const regex = /\[\[([^\]]+)\]\]/g;
  for (const match of sanitized.matchAll(regex)) {
    const label = cleanWikiLinkLabel(match[1]);
    const lowered = label.toLowerCase();
    if (lowered === "wikilink" || lowered === "wikilinks") {
      continue;
    }
    links.push(label);
  }
  return links;
}

function cleanWikiLinkLabel(label) {
  return String(label).trim().replace(/^"|"$/g, "");
}

function inferSection(collection, relativePath) {
  const parts = relativePath.replaceAll(path.sep, "/").split("/");
  if (collection === "raw") {
    return parts.length > 2 ? parts[1] : "root";
  }
  return parts.length > 2 ? parts[1] : "root";
}

function humanizeFileName(name) {
  return name.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function resolveAlias(aliasMap, value) {
  return aliasMap.get(slugify(value)) || null;
}

function slugify(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, "")
    .replace(/[\\/\s]+/g, "-")
    .replace(/[^\p{Letter}\p{Number}-]+/gu, "")
    .replace(/-+/g, "-");
}

function tokenize(text) {
  const normalized = String(text).toLowerCase();
  if (segmenter) {
    const tokens = [];
    for (const item of segmenter.segment(normalized)) {
      if (item.isWordLike) {
        tokens.push(item.segment.trim());
      }
    }
    return tokens.filter(Boolean);
  }
  return normalized.match(/[\p{Letter}\p{Number}]+/gu) || [];
}

function createSegmenter() {
  try {
    return new Intl.Segmenter("zh-Hans", { granularity: "word" });
  } catch {
    return null;
  }
}

function truncate(text, maxLength) {
  const value = String(text || "").trim();
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

function ensureTrailingNewline(text) {
  return text.endsWith("\n") ? text : `${text}\n`;
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  if (!chunks.length) {
    return {};
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function safeReadFile(filePath, fallback) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return fallback;
  }
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

function sendText(response, statusCode, text) {
  response.writeHead(statusCode, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(text);
}

function toCitation(doc) {
  return {
    id: doc.id,
    title: doc.title,
    collection: doc.collection,
    relativePath: doc.relativePath,
    excerpt: doc.excerpt,
    format: doc.format,
  };
}

function sanitizeDocForState(doc) {
  return {
    id: doc.id,
    title: doc.title,
    collection: doc.collection,
    section: doc.section,
    relativePath: doc.relativePath,
    excerpt: doc.excerpt,
    related: doc.related,
    aliases: doc.aliases,
    format: doc.format,
    extractionStatus: doc.extractionStatus,
    confidence: doc.confidence,
    updated: doc.updated,
  };
}

function sanitizeFullDoc(doc) {
  return {
    id: doc.id,
    title: doc.title,
    collection: doc.collection,
    section: doc.section,
    relativePath: doc.relativePath,
    content: doc.content,
    format: doc.format,
    extractionStatus: doc.extractionStatus,
    extractionMethod: doc.extractionMethod,
    extractionWarning: doc.extractionWarning,
    confidence: doc.confidence,
    updated: doc.updated,
    related: doc.related,
    sources: doc.sources,
  };
}

function minDoc(doc) {
  return {
    id: doc.id,
    title: doc.title,
    collection: doc.collection,
    section: doc.section,
    relativePath: doc.relativePath,
    format: doc.format,
  };
}
