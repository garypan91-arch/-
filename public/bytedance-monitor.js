const state = {
  snapshot: null,
  selectedNewsId: "",
  historyOpen: false,
};

const elements = {
  updatedAt: document.querySelector("#updatedAt"),
  refreshBtn: document.querySelector("#refreshBtn"),
  priceLabel: document.querySelector("#priceLabel"),
  priceValue: document.querySelector("#priceValue"),
  priceReference: document.querySelector("#priceReference"),
  priceNote: document.querySelector("#priceNote"),
  heroPrediction: document.querySelector("#heroPrediction"),
  heroUpdatedAt: document.querySelector("#heroUpdatedAt"),
  chartSourcePill: document.querySelector("#chartSourcePill"),
  chartHeadline: document.querySelector("#chartHeadline"),
  chartLegend: document.querySelector("#chartLegend"),
  optionPriceChart: document.querySelector("#optionPriceChart"),
  chartSummary: document.querySelector("#chartSummary"),
  newsDetail: document.querySelector("#newsDetail"),
  historyToggle: document.querySelector("#historyToggle"),
  historyCount: document.querySelector("#historyCount"),
  historyPanel: document.querySelector("#historyPanel"),
  historyClose: document.querySelector("#historyClose"),
  historyList: document.querySelector("#historyList"),
  predictionConfidence: document.querySelector("#predictionConfidence"),
  predictionLabel: document.querySelector("#predictionLabel"),
  predictionWindow: document.querySelector("#predictionWindow"),
  predictionRationale: document.querySelector("#predictionRationale"),
  recommendationAction: document.querySelector("#recommendationAction"),
  recommendationReason: document.querySelector("#recommendationReason"),
  recommendationChecklist: document.querySelector("#recommendationChecklist"),
  refreshStatus: document.querySelector("#refreshStatus"),
  disclaimer: document.querySelector("#disclaimer"),
};

init();

async function init() {
  bindEvents();
  await loadSnapshot();
  window.setInterval(loadSnapshot, 5 * 60 * 1000);
}

function bindEvents() {
  elements.refreshBtn.addEventListener("click", refreshSnapshot);
  elements.historyToggle.addEventListener("click", () => {
    state.historyOpen = !state.historyOpen;
    renderHistoryPanel();
  });
  elements.historyClose.addEventListener("click", () => {
    state.historyOpen = false;
    renderHistoryPanel();
  });
}

async function loadSnapshot() {
  try {
    const response = await fetch("/api/bytedance-monitor");
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    state.snapshot = await response.json();
    if (!state.selectedNewsId) {
      state.selectedNewsId = state.snapshot.latest?.id || "";
    }
    render();
  } catch (error) {
    elements.newsDetail.innerHTML = `<p class="empty">读取失败：${escapeHtml(error.message)}</p>`;
    elements.refreshStatus.textContent = "读取失败";
  }
}

async function refreshSnapshot() {
  setRefreshing(true);
  try {
    const response = await fetch("/api/bytedance-monitor/refresh", { method: "POST" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    state.snapshot = await response.json();
    state.selectedNewsId = state.snapshot.latest?.id || "";
    render();
  } catch (error) {
    elements.refreshStatus.textContent = `刷新失败：${error.message}`;
  } finally {
    setRefreshing(false);
  }
}

function render() {
  const snapshot = state.snapshot;
  if (!snapshot) {
    return;
  }

  renderHeader(snapshot);
  renderPrice(snapshot.price || {});
  renderOptionPriceHistory(snapshot);
  renderNews(snapshot);
  renderOperation(snapshot);
  renderHistoryPanel();
  elements.disclaimer.textContent = snapshot.disclaimer || "仅供信息监控，不构成投资建议。";
}

function renderHeader(snapshot) {
  elements.updatedAt.textContent = `更新 ${formatDateTime(snapshot.updatedAt)}`;
  elements.heroUpdatedAt.textContent = `更新 ${formatDateTime(snapshot.updatedAt)}`;
  const refresh = snapshot.refresh || {};
  const status = [];
  status.push(`每 ${snapshot.refreshCadenceMinutes || 30} 分钟尝试刷新`);
  if (refresh.lastSuccessAt) {
    status.push(`上次成功 ${formatDateTime(refresh.lastSuccessAt)}`);
  }
  if ((refresh.errors || []).length) {
    status.push("部分来源不可用，已使用缓存");
  }
  elements.refreshStatus.textContent = status.join(" · ");
}

function renderPrice(price) {
  elements.priceLabel.textContent = price.label || "期权价";
  elements.priceValue.innerHTML = renderPriceValue(price.value || "未公开");
  elements.priceReference.textContent = price.reference || "暂无公开可验证价格。";
  elements.priceNote.textContent = price.note || "个人价格以授予协议和公司窗口为准。";
}

function renderNews(snapshot) {
  const items = [snapshot.latest, ...(snapshot.history || [])].filter(Boolean);
  const selected = items.find((item) => item.id === state.selectedNewsId) || snapshot.latest;
  elements.historyCount.textContent = String(snapshot.history?.length || 0);
  elements.newsDetail.innerHTML = renderNewsDetail(selected);
}

function renderNewsDetail(item) {
  if (!item) {
    return `<p class="empty">暂无消息。</p>`;
  }
  const sourceLink = item.url
    ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">来源</a>`
    : "";
  return `
    <div class="news-meta">
      <span>${escapeHtml(formatDate(item.date))}</span>
      <span>${escapeHtml(item.source || "公开来源")}</span>
      <span>${escapeHtml(categoryLabel(item.category))}</span>
      ${sourceLink}
    </div>
    <h2>${escapeHtml(item.title)}</h2>
    <p>${escapeHtml(item.summary || "暂无摘要。")}</p>
    <div class="impact-line">
      <span>影响</span>
      <strong>${escapeHtml(item.impact || "待观察。")}</strong>
    </div>
  `;
}

function renderHistoryPanel() {
  elements.historyPanel.classList.toggle("is-hidden", !state.historyOpen);
  elements.historyToggle.setAttribute("aria-expanded", String(state.historyOpen));

  const history = state.snapshot?.history || [];
  if (!history.length) {
    elements.historyList.innerHTML = `<p class="empty">暂无历史消息。</p>`;
    return;
  }

  elements.historyList.innerHTML = history.map((item) => `
    <button class="history-item${item.id === state.selectedNewsId ? " is-active" : ""}" type="button" data-news-id="${escapeHtml(item.id)}">
      <span>${escapeHtml(formatDate(item.date))}</span>
      <strong>${escapeHtml(item.title)}</strong>
    </button>
  `).join("");

  elements.historyList.querySelectorAll("[data-news-id]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedNewsId = button.dataset.newsId;
      renderNews(state.snapshot);
      renderHistoryPanel();
    });
  });
}

function renderOperation(snapshot) {
  const prediction = snapshot.prediction || {};
  const recommendation = snapshot.recommendation || {};

  elements.predictionConfidence.textContent = `置信 ${prediction.confidence || "--"}`;
  elements.heroPrediction.textContent = prediction.label || "上市信号";
  elements.predictionLabel.textContent = prediction.label || "--";
  elements.predictionWindow.textContent = prediction.window || "--";
  elements.predictionRationale.textContent = prediction.rationale || "--";

  elements.recommendationAction.textContent = recommendation.action || "--";
  elements.recommendationReason.textContent = recommendation.reason || "--";
  elements.recommendationChecklist.innerHTML = (recommendation.checklist || [])
    .map((item) => `<li>${escapeHtml(item)}</li>`)
    .join("");
}

function renderPriceValue(value) {
  const text = String(value || "未公开").trim();
  const dualMatch = text.match(/在职\s*\$?([0-9,.]+)\s*\/\s*离职\s*\$?([0-9,.]+)/);
  if (!dualMatch) {
    return `<strong>${escapeHtml(text)}</strong>`;
  }
  return `
    <div class="price-unit">
      <span>在职</span>
      <strong>$${escapeHtml(dualMatch[1])}</strong>
    </div>
    <div class="price-divider" aria-hidden="true"></div>
    <div class="price-unit">
      <span>离职</span>
      <strong>$${escapeHtml(dualMatch[2])}</strong>
    </div>
  `;
}

function renderOptionPriceHistory(snapshot) {
  const points = buildOptionPriceHistory(snapshot);
  if (!points.length) {
    elements.chartHeadline.textContent = "暂无可画曲线的数据";
    elements.chartLegend.innerHTML = "";
    elements.optionPriceChart.innerHTML = `<p class="empty">公开消息里还没有足够的期权回购价。</p>`;
    elements.chartSummary.innerHTML = "";
    return;
  }

  const activePoints = points.filter((point) => Number.isFinite(point.active));
  const departedPoints = points.filter((point) => Number.isFinite(point.departed));
  const latest = points[points.length - 1];
  const firstActive = activePoints[0]?.active || latest.active;
  const change = Number.isFinite(firstActive) && Number.isFinite(latest.active)
    ? latest.active - firstActive
    : 0;

  elements.chartSourcePill.textContent = `${points.length} 个公开点`;
  elements.chartHeadline.textContent = latest.active
    ? `最新在职 $${formatCompactMoney(latest.active)}`
    : "公开报道口径";
  elements.chartLegend.innerHTML = `
    <span><i class="legend-line is-active"></i>在职 / 主回购价</span>
    <span><i class="legend-line is-departed"></i>离职价</span>
  `;
  elements.optionPriceChart.innerHTML = buildPriceChartSvg(points, activePoints, departedPoints);
  elements.chartSummary.innerHTML = `
    <span>${escapeHtml(formatShortDate(points[0].date))} 到 ${escapeHtml(formatShortDate(latest.date))}</span>
    <strong>${change >= 0 ? "+" : ""}$${escapeHtml(formatCompactMoney(change))}</strong>
    <span>${escapeHtml(latest.source || "公开来源")}</span>
  `;
}

function buildOptionPriceHistory(snapshot) {
  const items = [
    snapshot.latest,
    ...(snapshot.history || []),
  ].filter(Boolean);
  const extracted = [];

  for (const item of items) {
    const quote = extractPriceQuote(`${item.title || ""} ${item.summary || ""}`);
    if (!quote) {
      continue;
    }
    extracted.push({
      date: normalizeDate(item.date),
      active: quote.active,
      departed: quote.departed,
      label: quote.label,
      source: item.source || "公开来源",
      title: item.title || "",
    });
  }

  const seed = [
    {
      date: "2023-12-15T00:00:00.000Z",
      active: 160,
      departed: null,
      label: "$160",
      source: "Financial Times",
      title: "FT 报道称 2023 年 12 月全球员工回购价约 $160",
    },
    {
      date: "2024-04-11T00:00:00.000Z",
      active: 170.81,
      departed: null,
      label: "$170.81",
      source: "Financial Times",
      title: "FT 报道称 2024 年 4 月非美国员工回购价约 $170.81",
    },
  ];

  const currentQuote = extractPriceQuote(snapshot.price?.value || "");
  if (currentQuote) {
    extracted.push({
      date: normalizeDate(snapshot.updatedAt || new Date().toISOString()),
      active: currentQuote.active,
      departed: currentQuote.departed,
      label: currentQuote.label,
      source: snapshot.price?.sourceTitle || "最新监控",
      title: snapshot.price?.reference || "最新期权回购价",
    });
  }

  const deduped = new Map();
  for (const point of [...seed, ...extracted]) {
    const key = `${point.date.slice(0, 10)}-${point.active || ""}-${point.departed || ""}`;
    if (!deduped.has(key)) {
      deduped.set(key, point);
    }
  }

  return [...deduped.values()]
    .sort((left, right) => new Date(left.date) - new Date(right.date))
    .slice(-8);
}

function extractPriceQuote(text) {
  const value = String(text || "");
  const dual = value.match(/在职(?:员工)?(?:每股)?\s*(?:\$|USD)?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:美元|美金|USD)?\s*\/?\s*(?:，|,|、|;|；|\s)*离职(?:员工)?(?:每股)?\s*(?:\$|USD)?\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (dual) {
    return {
      active: Number(dual[1]),
      departed: Number(dual[2]),
      label: `在职 $${dual[1]} / 离职 $${dual[2]}`,
    };
  }

  const single = value.match(/(?:回购价|回购价格|buyback|offered to buy|每股|shares at|价约|约)\s*(?:为|:|：|at|about|approximately)?\s*(?:\$|USD)?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:美元|美金|USD|each)?/i);
  if (single) {
    return {
      active: Number(single[1]),
      departed: null,
      label: `$${single[1]}`,
    };
  }

  return null;
}

function buildPriceChartSvg(points, activePoints, departedPoints) {
  const width = 960;
  const height = 320;
  const padding = { top: 26, right: 34, bottom: 54, left: 60 };
  const values = points.flatMap((point) => [point.active, point.departed]).filter(Number.isFinite);
  const min = Math.floor((Math.min(...values) - 12) / 10) * 10;
  const max = Math.ceil((Math.max(...values) + 12) / 10) * 10;
  const dates = points.map((point) => new Date(point.date).getTime());
  const minDate = Math.min(...dates);
  const maxDate = Math.max(...dates);
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const scaleX = (date) => {
    if (minDate === maxDate) {
      return padding.left + chartWidth / 2;
    }
    return padding.left + ((new Date(date).getTime() - minDate) / (maxDate - minDate)) * chartWidth;
  };
  const scaleY = (value) => padding.top + ((max - value) / (max - min)) * chartHeight;
  const buildPath = (series) => series
    .map((point, index) => `${index ? "L" : "M"} ${scaleX(point.date).toFixed(1)} ${scaleY(point.value).toFixed(1)}`)
    .join(" ");
  const activeSeries = activePoints.map((point) => ({ date: point.date, value: point.active }));
  const departedSeries = departedPoints.map((point) => ({ date: point.date, value: point.departed }));
  const yTicks = [min, Math.round((min + max) / 2), max];
  const activePath = buildPath(activeSeries);
  const departedPath = buildPath(departedSeries);
  const areaPath = activeSeries.length > 1
    ? `${activePath} L ${scaleX(activeSeries[activeSeries.length - 1].date).toFixed(1)} ${height - padding.bottom} L ${scaleX(activeSeries[0].date).toFixed(1)} ${height - padding.bottom} Z`
    : "";

  return `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="历史期权回购价曲线">
      <defs>
        <linearGradient id="chartArea" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stop-color="rgba(0,113,227,0.24)" />
          <stop offset="100%" stop-color="rgba(0,113,227,0)" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="${width}" height="${height}" rx="8" fill="rgba(255,255,255,0.42)" />
      ${yTicks.map((tick) => `
        <line x1="${padding.left}" y1="${scaleY(tick).toFixed(1)}" x2="${width - padding.right}" y2="${scaleY(tick).toFixed(1)}" class="chart-grid" />
        <text x="${padding.left - 14}" y="${scaleY(tick).toFixed(1)}" class="chart-axis" text-anchor="end">$${tick}</text>
      `).join("")}
      ${areaPath ? `<path d="${areaPath}" fill="url(#chartArea)" />` : ""}
      ${activePath ? `<path d="${activePath}" class="chart-line-active" />` : ""}
      ${departedPath && departedSeries.length > 1 ? `<path d="${departedPath}" class="chart-line-departed" />` : ""}
      ${activePoints.map((point) => renderChartPoint(point, point.active, "active", scaleX, scaleY)).join("")}
      ${departedPoints.map((point) => renderChartPoint(point, point.departed, "departed", scaleX, scaleY)).join("")}
      ${points.map((point) => `
        <text x="${scaleX(point.date).toFixed(1)}" y="${height - 20}" class="chart-date" text-anchor="middle">${escapeHtml(formatShortDate(point.date))}</text>
      `).join("")}
    </svg>
  `;
}

function renderChartPoint(point, value, kind, scaleX, scaleY) {
  const x = scaleX(point.date).toFixed(1);
  const y = scaleY(value).toFixed(1);
  const labelY = Math.max(18, scaleY(value) - (kind === "departed" ? 16 : 18)).toFixed(1);
  return `
    <g class="chart-point ${kind}">
      <circle cx="${x}" cy="${y}" r="${kind === "departed" ? 5 : 6}" />
      <text x="${x}" y="${labelY}" text-anchor="middle">$${escapeHtml(formatCompactMoney(value))}</text>
    </g>
  `;
}

function normalizeDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function formatCompactMoney(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return "--";
  }
  return number.toLocaleString("en-US", {
    minimumFractionDigits: number % 1 ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

function formatShortDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "--";
  }
  return new Intl.DateTimeFormat("zh-CN", {
    year: "2-digit",
    month: "2-digit",
  }).format(date);
}

function setRefreshing(isRefreshing) {
  elements.refreshBtn.disabled = isRefreshing;
  elements.refreshBtn.textContent = isRefreshing ? "刷新中" : "刷新";
}

function categoryLabel(category) {
  const labels = {
    ipo: "IPO",
    buyback: "回购/期权",
    valuation: "估值",
    regulation: "监管",
    general: "相关",
  };
  return labels[category] || "相关";
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "--";
  }
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "--";
  }
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
