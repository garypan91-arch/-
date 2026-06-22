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
