const state = {
  docs: [],
  docMap: new Map(),
  aliasMap: new Map(),
  selectedDocId: null,
  collectionFilter: "all",
  graph: { nodes: [], edges: [] },
  lint: null,
  lastSyncReport: null,
  modelMode: "fallback",
  activeDetail: null,
  pendingUploadFiles: [],
};

let mermaidModulePromise = null;
let mermaidRenderCounter = 0;

const elements = {
  heroMetrics: document.querySelector("#heroMetrics"),
  docCountPill: document.querySelector("#docCountPill"),
  docFilterInput: document.querySelector("#docFilterInput"),
  collectionFilter: document.querySelector("#collectionFilter"),
  docList: document.querySelector("#docList"),
  activeDocSection: document.querySelector("#activeDocSection"),
  activeDocTitle: document.querySelector("#activeDocTitle"),
  activeDocMeta: document.querySelector("#activeDocMeta"),
  docContent: document.querySelector("#docContent"),
  syncBtn: document.querySelector("#syncBtn"),
  pickUploadBtn: document.querySelector("#pickUploadBtn"),
  uploadInput: document.querySelector("#uploadInput"),
  uploadBtn: document.querySelector("#uploadBtn"),
  uploadFileList: document.querySelector("#uploadFileList"),
  uploadStatus: document.querySelector("#uploadStatus"),
  syncAfterUpload: document.querySelector("#syncAfterUpload"),
  graphCanvas: document.querySelector("#graphCanvas"),
  questionInput: document.querySelector("#questionInput"),
  askBtn: document.querySelector("#askBtn"),
  diagramBtn: document.querySelector("#diagramBtn"),
  answerStatus: document.querySelector("#answerStatus"),
  answerBox: document.querySelector("#answerBox"),
  detailPanel: document.querySelector("#detailPanel"),
  detailTitle: document.querySelector("#detailTitle"),
  detailToggles: document.querySelectorAll("[data-detail-toggle]"),
  closeDetailBtn: document.querySelector("#closeDetailBtn"),
  retrievalList: document.querySelector("#retrievalList"),
  retrievalSection: document.querySelector("#detail-retrieval"),
  syncSummary: document.querySelector("#syncSummary"),
  syncSection: document.querySelector("#detail-sync"),
  graphSection: document.querySelector("#detail-graph"),
  modelBadge: document.querySelector("#modelBadge"),
};

init();

async function init() {
  bindEvents();
  await loadState();
}

function bindEvents() {
  elements.docFilterInput.addEventListener("input", renderDocList);
  elements.collectionFilter.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-filter]");
    if (!button) {
      return;
    }
    state.collectionFilter = button.dataset.filter;
    for (const element of elements.collectionFilter.querySelectorAll("button")) {
      element.classList.toggle("is-active", element === button);
    }
    renderDocList();
  });
  elements.askBtn.addEventListener("click", () => askQuestion());
  elements.diagramBtn.addEventListener("click", () => askQuestion({ preferDiagram: true }));
  elements.syncBtn.addEventListener("click", syncKnowledgeLayer);
  elements.pickUploadBtn.addEventListener("click", () => elements.uploadInput.click());
  elements.uploadInput.addEventListener("change", handleUploadSelection);
  elements.uploadBtn.addEventListener("click", uploadSelectedFiles);
  elements.closeDetailBtn.addEventListener("click", closeDetailPanel);
  elements.detailToggles.forEach((button) => {
    button.addEventListener("click", () => {
      const detail = button.dataset.detailToggle;
      if (state.activeDetail === detail) {
        closeDetailPanel();
        return;
      }
      openDetailPanel(detail);
    });
  });
  [elements.docContent, elements.answerBox].forEach((element) => {
    element.addEventListener("click", handleWikiLinkNavigation);
    element.addEventListener("click", handleDiagramAction);
  });
}

async function loadState(preferredDocId) {
  const response = await fetch("/api/state");
  const data = await response.json();

  state.docs = data.docs;
  state.docMap = new Map(data.docs.map((doc) => [doc.id, doc]));
  state.aliasMap = new Map();
  for (const doc of data.docs) {
    for (const alias of doc.aliases || []) {
      if (!state.aliasMap.has(alias)) {
        state.aliasMap.set(alias, doc.id);
      }
    }
  }
  state.graph = data.graph;
  state.lint = data.lint;
  state.modelMode = data.ai.enabled ? `${data.ai.provider || "ai"} · ${data.ai.model}` : "本地 fallback";

  renderHeroMetrics(data.stats);
  renderDocList();
  renderGraph();
  elements.modelBadge.textContent = state.modelMode;

  const nextId = preferredDocId || data.docs[0]?.id;
  if (nextId) {
    await selectDoc(nextId);
  } else {
    state.selectedDocId = null;
    elements.activeDocSection.textContent = "空知识库";
    elements.activeDocTitle.textContent = "等待导入资料";
    elements.activeDocMeta.innerHTML = "";
    elements.docContent.classList.add("empty-state");
    elements.docContent.textContent = "把资料放进 `raw/` 后，这里会先显示原文，再逐步沉淀成 `wiki/` 里的概览页、主题页、流程页和来源摘要页。";
  }
}

function renderHeroMetrics(stats) {
  elements.heroMetrics.innerHTML = "";
  const cards = [
    { value: stats.totalDocs, label: "总文档数" },
    { value: stats.wikiDocs, label: "Wiki 页面" },
    { value: stats.rawDocs, label: "Raw 资料" },
    { value: stats.totalLinks, label: "关系链接" },
  ];
  for (const card of cards) {
    const node = document.createElement("div");
    node.className = "metric-card";
    node.innerHTML = `<strong>${card.value}</strong><span>${card.label}</span>`;
    elements.heroMetrics.appendChild(node);
  }
}

function renderDocList() {
  const keyword = elements.docFilterInput.value.trim().toLowerCase();
  const filtered = state.docs.filter((doc) => {
    if (state.collectionFilter !== "all" && doc.collection !== state.collectionFilter) {
      return false;
    }
    if (!keyword) {
      return true;
    }
    return [doc.title, doc.relativePath, doc.section, ...(doc.related || [])]
      .concat(doc.format || [])
      .join(" ")
      .toLowerCase()
      .includes(keyword);
  });

  elements.docCountPill.textContent = `${filtered.length} 文档`;
  elements.docList.innerHTML = "";

  if (!filtered.length) {
    elements.docList.innerHTML = `<div class="empty-state">当前没有可显示的文档。</div>`;
    return;
  }

  for (const doc of filtered) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `doc-item${doc.id === state.selectedDocId ? " is-active" : ""}`;
    item.innerHTML = `
      <div class="doc-item-header">
        <h3>${escapeHtml(doc.title)}</h3>
        <span class="tag ${doc.collection === "wiki" ? "is-wiki" : "is-raw"}">${doc.collection}</span>
      </div>
      <div class="doc-item-tags">
        <span class="tag">${escapeHtml(doc.section || "general")}</span>
        <span class="tag">${escapeHtml(doc.format || "text")}</span>
        <span class="tag">${escapeHtml(doc.confidence || "unknown")}</span>
      </div>
      <p>${escapeHtml(doc.excerpt)}</p>
    `;
    item.addEventListener("click", () => selectDoc(doc.id));
    elements.docList.appendChild(item);
  }
}

async function selectDoc(docId) {
  const response = await fetch(`/api/doc?id=${encodeURIComponent(docId)}`);
  const doc = await response.json();
  state.selectedDocId = doc.id;

  elements.activeDocSection.textContent = `${doc.collection.toUpperCase()} / ${doc.section || "general"}`;
  elements.activeDocTitle.textContent = doc.title;
  elements.activeDocMeta.innerHTML = `
    <span class="tag ${doc.collection === "wiki" ? "is-wiki" : "is-raw"}">${doc.collection}</span>
    <span class="tag">${escapeHtml(doc.format || "text")}</span>
    <span class="tag">${escapeHtml(doc.relativePath)}</span>
    <span class="tag">updated: ${escapeHtml(doc.updated || "unknown")}</span>
  `;
  if (doc.format === "pdf") {
    elements.activeDocMeta.innerHTML += `
      <span class="tag">${escapeHtml(doc.extractionStatus === "extracted" ? "pdf extracted" : "pdf pending")}</span>
    `;
  }
  elements.docContent.classList.remove("empty-state");
  await renderMarkdownInto(elements.docContent, doc.content, {
    baseFileName: buildDiagramBaseName(doc.title || doc.relativePath || "document"),
  });
  renderDocList();
  renderGraph();
}

function handleUploadSelection() {
  state.pendingUploadFiles = [...(elements.uploadInput.files || [])];
  renderUploadSelection();
}

function renderUploadSelection() {
  elements.uploadFileList.innerHTML = "";
  if (!state.pendingUploadFiles.length) {
    elements.uploadFileList.classList.add("empty-state");
    elements.uploadFileList.textContent = "还没有选择文件。";
    return;
  }

  elements.uploadFileList.classList.remove("empty-state");
  for (const file of state.pendingUploadFiles) {
    const row = document.createElement("div");
    row.className = "upload-file-item";
    row.innerHTML = `
      <strong>${escapeHtml(file.name)}</strong>
      <div class="doc-item-tags">
        <span class="tag">${escapeHtml(detectUploadTag(file.name))}</span>
        <span class="tag">${escapeHtml(formatFileSize(file.size || 0))}</span>
      </div>
    `;
    elements.uploadFileList.appendChild(row);
  }
}

async function uploadSelectedFiles() {
  if (!state.pendingUploadFiles.length) {
    renderUploadStatus({
      isError: true,
      message: "先选择至少一个文件，再提交到 raw。",
    });
    return;
  }

  setBusy(elements.uploadBtn, true, "提交中...");
  setBusy(elements.pickUploadBtn, true, "准备中...");

  try {
    const files = await Promise.all(state.pendingUploadFiles.map(serializeUploadFile));
    const response = await fetch("/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        files,
        syncAfterImport: elements.syncAfterUpload.checked,
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "导入失败。");
    }

    renderUploadStatus({
      isError: false,
      imported: result.imported || [],
      maintenance: result.maintenance || null,
    });

    state.pendingUploadFiles = [];
    elements.uploadInput.value = "";
    renderUploadSelection();

    if (result.maintenance) {
      state.lastSyncReport = result.maintenance;
      renderSyncSummary(result.maintenance);
    }

    const preferredDocId = result.docs?.[0]?.id || state.selectedDocId;
    await loadState(preferredDocId);

    if (result.maintenance && ((result.maintenance.updated || []).length || (result.maintenance.regenerated || []).length)) {
      openDetailPanel("sync");
    }
  } catch (error) {
    renderUploadStatus({
      isError: true,
      message: error.message,
    });
  } finally {
    setBusy(elements.uploadBtn, false, "提交到 Raw");
    setBusy(elements.pickUploadBtn, false, "选择文件");
  }
}

async function askQuestion(options = {}) {
  const rawQuestion = elements.questionInput.value.trim();
  if (!rawQuestion) {
    hideAnswerStatus();
    elements.answerBox.classList.add("empty-state");
    elements.answerBox.textContent = "先输入一个问题。";
    return;
  }
  const question = buildAskQuestion(rawQuestion, options);
  setBusy(elements.askBtn, true, "分析中...");
  setBusy(elements.diagramBtn, true, options.preferDiagram ? "生成图示中..." : "生成图示");
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    });
    const result = await response.json();
    const maintenance = result.maintenance || null;
    state.lastSyncReport = maintenance;
    elements.answerBox.classList.remove("empty-state");
    await renderMarkdownInto(elements.answerBox, result.answer, {
      splitDiagrams: true,
      baseFileName: buildDiagramBaseName(rawQuestion),
    });
    renderAnswerStatus(maintenance);
    renderRetrieval(result.citations || []);
    if ((maintenance?.updated || []).length || (maintenance?.regenerated || []).length) {
      renderSyncSummary(maintenance);
      await loadState(state.selectedDocId);
    }
    openDetailPanel("retrieval");
  } catch (error) {
    hideAnswerStatus();
    elements.answerBox.classList.add("empty-state");
    elements.answerBox.textContent = `提问失败：${error.message}`;
  } finally {
    setBusy(elements.askBtn, false, "提问知识库");
    setBusy(elements.diagramBtn, false, "生成图示");
  }
}

function renderRetrieval(citations) {
  elements.retrievalList.innerHTML = "";
  if (!citations.length) {
    elements.retrievalList.classList.add("empty-state");
    elements.retrievalList.textContent = "还没有检索结果。";
    return;
  }
  elements.retrievalList.classList.remove("empty-state");
  for (const item of citations) {
    const card = document.createElement("div");
    card.className = "retrieval-card";
    card.innerHTML = `
      <strong>${escapeHtml(item.title)}</strong>
      <div class="doc-item-tags">
        <span class="tag ${item.collection === "wiki" ? "is-wiki" : "is-raw"}">${item.collection}</span>
        <span class="tag">${escapeHtml(item.format || "text")}</span>
        <span class="tag">${escapeHtml(item.relativePath)}</span>
      </div>
      <p>${escapeHtml(item.excerpt)}</p>
    `;
    card.addEventListener("click", () => selectDoc(item.id));
    elements.retrievalList.appendChild(card);
  }
}

async function syncKnowledgeLayer() {
  setBusy(elements.syncBtn, true, "维护中...");
  try {
    const response = await fetch("/api/sync", { method: "POST" });
    const result = await response.json();
    state.lastSyncReport = result;
    renderSyncSummary(result);
    await loadState(state.selectedDocId);
    openDetailPanel("sync");
  } catch (error) {
    elements.syncSummary.innerHTML = `<div class="lint-card">维护失败：${escapeHtml(error.message)}</div>`;
  } finally {
    setBusy(elements.syncBtn, false, "维护知识层");
  }
}

function renderSyncSummary(report = null) {
  if (!report) {
    elements.syncSummary.innerHTML = `<div class="empty-state">点击“维护知识层”后，这里会显示新增沉淀的来源摘要，以及重建的索引、概览和日志。</div>`;
    return;
  }
  elements.syncSummary.innerHTML = "";
  const groups = [
    { label: "本次新增沉淀", items: report.updated || [], emptyText: "没有新增页面" },
    { label: "已存在，跳过", items: report.skipped || [], emptyText: "没有跳过项" },
    { label: "重建知识导航", items: report.regenerated || [], emptyText: "没有重建页面" },
  ];
  for (const group of groups) {
    const card = document.createElement("div");
    card.className = "lint-card";
    const content = group.items.length
      ? group.items.map((item) => `<div>${escapeHtml(item.title || item.relativePath || item.label || item)}</div>`).join("")
      : `<div>${group.emptyText}</div>`;
    card.innerHTML = `<strong>${group.label}</strong>${content}`;
    elements.syncSummary.appendChild(card);
  }
}

function renderUploadStatus({ isError = false, message = "", imported = [], maintenance = null } = {}) {
  if (isError) {
    elements.uploadStatus.classList.remove("empty-state");
    elements.uploadStatus.classList.add("is-error");
    elements.uploadStatus.innerHTML = `<div>提交失败：${escapeHtml(message || "未知错误")}</div>`;
    return;
  }

  const lines = [];
  if (imported.length) {
    lines.push(`<div><strong>已写入 ${imported.length} 份原始资料</strong></div>`);
    for (const item of imported) {
      lines.push(`
        <div class="upload-result-row">
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.relativePath)}</span>
          <span>${item.indexed ? "可检索" : "原始资产"}</span>
        </div>
      `);
    }
  }

  if (maintenance) {
    const updatedCount = (maintenance.updated || []).length;
    const regeneratedCount = (maintenance.regenerated || []).length;
    lines.push(`<div class="upload-status-note">知识层维护：新增 ${updatedCount} 篇来源摘要，重建 ${regeneratedCount} 个导航页。</div>`);
  }

  elements.uploadStatus.classList.remove("empty-state", "is-error");
  elements.uploadStatus.innerHTML = lines.join("") || "<div>资料已提交。</div>";
}

function renderAnswerStatus(report = null) {
  if (!report || !((report.updated || []).length || (report.regenerated || []).length)) {
    hideAnswerStatus();
    return;
  }

  const updatedCount = (report.updated || []).length;
  const regeneratedTitles = (report.regenerated || []).map((item) => item.title);
  const triggerLabel = report.trigger === "question" ? "本次提问前" : "本次维护中";
  const parts = [];

  if (updatedCount) {
    parts.push(`${triggerLabel}自动沉淀了 ${updatedCount} 篇来源摘要`);
  }
  if (regeneratedTitles.length) {
    parts.push(`并重建了 ${regeneratedTitles.join("、")}`);
  }

  elements.answerStatus.classList.remove("is-hidden");
  elements.answerStatus.textContent = parts.join("，") || "知识层已更新。";
}

function hideAnswerStatus() {
  elements.answerStatus.classList.add("is-hidden");
  elements.answerStatus.textContent = "";
}

function renderGraph() {
  const { nodes, edges } = state.graph;
  if (!nodes.length) {
    elements.graphCanvas.classList.add("empty-state");
    elements.graphCanvas.textContent = "当前还没有知识节点。";
    return;
  }
  const width = elements.graphCanvas.clientWidth || 800;
  const height = 360;
  const centerX = width / 2;
  const centerY = height / 2;
  const wikiNodes = nodes.filter((node) => node.collection === "wiki");
  const rawNodes = nodes.filter((node) => node.collection === "raw");
  const positions = new Map();

  wikiNodes.forEach((node, index) => {
    const angle = (Math.PI * 2 * index) / Math.max(1, wikiNodes.length);
    positions.set(node.id, {
      x: centerX + Math.cos(angle) * Math.min(width * 0.27, 180),
      y: centerY - 20 + Math.sin(angle) * 105,
    });
  });
  rawNodes.forEach((node, index) => {
    const angle = Math.PI + (Math.PI * index) / Math.max(1, rawNodes.length - 1 || 1);
    positions.set(node.id, {
      x: centerX + Math.cos(angle) * Math.min(width * 0.33, 220),
      y: centerY + 104 + Math.sin(angle) * 34,
    });
  });

  const lines = edges.map((edge) => {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    if (!from || !to) {
      return "";
    }
    return `<line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" stroke="${
      edge.type === "source" ? "rgba(201,125,68,0.55)" : "rgba(15,118,110,0.35)"
    }" stroke-width="${edge.type === "source" ? 1.6 : 1.1}" />`;
  }).join("");

  const circles = nodes.map((node) => {
    const position = positions.get(node.id);
    const activeClass = node.id === state.selectedDocId ? " active" : "";
    const radius = node.collection === "wiki" ? 12 : 9;
    return `
      <g class="graph-node ${node.collection}${activeClass}" data-doc-id="${escapeHtml(node.id)}">
        <circle cx="${position.x}" cy="${position.y}" r="${radius}" />
        <text class="graph-label" x="${position.x}" y="${position.y - (node.collection === "wiki" ? 18 : 15)}" text-anchor="middle">
          ${escapeHtml(truncate(node.title, 18))}
        </text>
      </g>
    `;
  }).join("");

  elements.graphCanvas.classList.remove("empty-state");
  elements.graphCanvas.innerHTML = `<svg viewBox="0 0 ${width} ${height}"><g>${lines}</g><g>${circles}</g></svg>`;
  elements.graphCanvas.querySelectorAll("[data-doc-id]").forEach((node) => {
    node.addEventListener("click", () => selectDoc(node.getAttribute("data-doc-id")));
  });
}

function openDetailPanel(detail) {
  state.activeDetail = detail;
  const titles = {
    retrieval: "检索证据",
    graph: "知识关系图",
    sync: "知识层维护结果",
  };

  elements.detailPanel.classList.remove("is-hidden");
  elements.detailTitle.textContent = titles[detail] || "细节面板";
  elements.retrievalSection.classList.toggle("is-hidden", detail !== "retrieval");
  elements.graphSection.classList.toggle("is-hidden", detail !== "graph");
  elements.syncSection.classList.toggle("is-hidden", detail !== "sync");

  elements.detailToggles.forEach((button) => {
    button.classList.toggle("is-active-detail", button.dataset.detailToggle === detail);
  });

  if (detail === "graph") {
    renderGraph();
  }
}

function closeDetailPanel() {
  state.activeDetail = null;
  elements.detailPanel.classList.add("is-hidden");
  elements.detailToggles.forEach((button) => button.classList.remove("is-active-detail"));
}

async function renderMarkdownInto(element, markdown, options = {}) {
  element.innerHTML = renderMarkdown(markdown);
  await renderMermaidDiagrams(element);
  prepareDiagramShells(element, options.baseFileName);
  if (options.splitDiagrams) {
    applyDiagramSplitLayout(element);
  } else {
    element.classList.remove("has-diagrams");
  }
}

function renderMarkdown(markdown) {
  if (!markdown) {
    return "";
  }
  let text = markdown.replace(/^---[\s\S]*?---\n?/, "").trim();
  const codeBlocks = [];
  text = text.replace(/```([\w-]+)?\n([\s\S]*?)```/g, (_, language = "", code = "") => {
    const placeholder = `__CODE_BLOCK_${codeBlocks.length}__`;
    const normalizedLanguage = String(language || "").trim().toLowerCase();
    if (normalizedLanguage === "mermaid") {
      const trimmedCode = normalizeMermaidSource(code.trim());
      codeBlocks.push(`
        <div class="diagram-shell">
          <div class="diagram-head">
            <span class="tag">diagram</span>
            <span class="diagram-label">Mermaid 图示</span>
            <div class="diagram-tools">
              <button type="button" class="diagram-action" data-diagram-action="svg">SVG</button>
              <button type="button" class="diagram-action" data-diagram-action="png">PNG</button>
              <button type="button" class="diagram-action" data-diagram-action="source">源码</button>
            </div>
          </div>
          <div class="mermaid-block" data-mermaid="${escapeHtml(encodeMermaidCode(trimmedCode))}">
            <div class="diagram-loading">正在绘制图示...</div>
            <pre class="diagram-source is-hidden"><code>${escapeHtml(trimmedCode)}</code></pre>
          </div>
        </div>
      `);
    } else {
      codeBlocks.push(`<pre><code class="lang-${escapeHtml(language)}">${escapeHtml(code.trim())}</code></pre>`);
    }
    return placeholder;
  });

  const lines = text.split(/\r?\n/);
  let html = "";
  let inList = false;
  const flushList = () => {
    if (inList) {
      html += "</ul>";
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flushList();
      continue;
    }
    const codePlaceholder = line.match(/^__CODE_BLOCK_(\d+)__$/);
    if (codePlaceholder) {
      flushList();
      html += codeBlocks[Number(codePlaceholder[1])] || "";
      continue;
    }
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      flushList();
      const level = headingMatch[1].length;
      html += `<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`;
      continue;
    }
    const imageMatch = line.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imageMatch) {
      flushList();
      const [, altText, imageUrl] = imageMatch;
      html += `
        <figure class="markdown-figure">
          <img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(altText || "参考图片")}" loading="lazy" />
          ${altText ? `<figcaption>${escapeHtml(altText)}</figcaption>` : ""}
        </figure>
      `;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) {
        html += "<ul>";
        inList = true;
      }
      html += `<li>${renderInlineMarkdown(line.replace(/^\s*[-*]\s+/, ""))}</li>`;
      continue;
    }
    flushList();
    html += `<p>${renderInlineMarkdown(line)}</p>`;
  }
  flushList();
  return html || "<p>暂无内容。</p>";
}

function renderInlineMarkdown(text) {
  let output = escapeHtml(text);
  output = output.replace(/\[\[([^\]]+)\]\]/g, (_, label) => {
    const docId = resolveAlias(label);
    if (!docId) {
      return `<span class="wikilink">[[${escapeHtml(label)}]]</span>`;
    }
    return `<a href="#" class="wikilink" data-doc-id="${escapeHtml(docId)}">[[${escapeHtml(label)}]]</a>`;
  });
  output = output.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  output = output.replace(/`([^`]+)`/g, "<code>$1</code>");
  return output;
}

function normalizeMermaidSource(source) {
  return String(source || "")
    .replace(/\r\n/g, "\n")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(?:b|strong|em|i|code|span|div|p)\b[^>]*>/gi, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function renderMermaidDiagrams(container) {
  const blocks = [...container.querySelectorAll(".mermaid-block[data-mermaid]")];
  if (!blocks.length) {
    return;
  }

  let mermaid;
  try {
    mermaid = await loadMermaidModule();
  } catch (error) {
    for (const block of blocks) {
      showMermaidFallback(block, `图渲染器加载失败：${error.message}`);
    }
    return;
  }

  for (const block of blocks) {
    const originalCode = decodeMermaidCode(block.dataset.mermaid);
    const code = normalizeMermaidSource(originalCode);
    if (!code) {
      showMermaidFallback(block, "图代码为空，无法渲染。");
      continue;
    }

    const attempts = buildMermaidRepairCandidates(code);
    let rendered = null;
    let lastError = null;

    for (const candidate of attempts) {
      try {
        mermaidRenderCounter += 1;
        const renderId = `mermaid-${mermaidRenderCounter}`;
        const { svg } = await mermaid.render(renderId, candidate);
        rendered = { svg, code: candidate, repaired: candidate !== code };
        break;
      } catch (error) {
        lastError = error;
      }
    }

    if (!rendered) {
      showMermaidFallback(block, `图渲染失败：${lastError?.message || "未知错误"}`);
      continue;
    }

    const repairNote = rendered.repaired
      ? `<div class="diagram-repair-note">已自动修复 Mermaid 语法后渲染。</div>`
      : "";
    const sourceHtml = `
      ${repairNote}
      <pre class="diagram-source is-hidden"><code>${escapeHtml(rendered.code)}</code></pre>
    `;

    block.innerHTML = `<div class="mermaid-figure">${rendered.svg}</div>${sourceHtml}`;
    block.dataset.rendered = "true";
    block.dataset.mermaid = encodeMermaidCode(rendered.code);
  }
}

function buildMermaidRepairCandidates(source) {
  const candidates = [];
  const diagramType = detectMermaidDiagramType(source);
  const push = (value) => {
    const normalized = String(value || "").trim();
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  push(source);

  if (diagramType === "sequence") {
    const repaired = repairSequenceDiagramSource(source);
    push(repaired);
    push(repaired.replace(/[ \t]+\n/g, "\n"));
  } else {
    const sanitizedLines = source
      .split("\n")
      .map((line) => repairMermaidLine(line));
    push(sanitizedLines.join("\n"));

    push(sanitizedLines
      .map((line) => line.replace(/\s*\/\s*/g, " "))
      .join("\n"));
  }

  return candidates;
}

function repairMermaidLine(line) {
  const raw = String(line || "");
  if (!raw.trim()) {
    return raw;
  }

  if (/^\s*subgraph\b/i.test(raw) || /^\s*end\b/i.test(raw) || /-->|-.->|==>|-.->/.test(raw)) {
    return raw.replace(/\\n/g, " / ").trimEnd();
  }

  let repaired = raw.replace(/\\n/g, " / ").trimEnd();
  repaired = repaired.replace(/^(\s*[A-Za-z][\w-]*)\[(.+)\]\s*$/u, (_, id, label) => `${id}["${sanitizeMermaidNodeLabel(label)}"]`);
  repaired = repaired.replace(/^(\s*[A-Za-z][\w-]*)\((.+)\)\s*$/u, (_, id, label) => `${id}("${sanitizeMermaidNodeLabel(label)}")`);
  repaired = repaired.replace(/^(\s*[A-Za-z][\w-]*)\{(.+)\}\s*$/u, (_, id, label) => `${id}{"${sanitizeMermaidNodeLabel(label)}"}`);
  return repaired;
}

function detectMermaidDiagramType(source) {
  const firstLine = String(source || "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean)
    || "";

  if (/^sequenceDiagram\b/i.test(firstLine)) {
    return "sequence";
  }
  if (/^(flowchart|graph)\b/i.test(firstLine)) {
    return "flowchart";
  }
  return "generic";
}

function repairSequenceDiagramSource(source) {
  let text = String(source || "").trim();
  text = text.replace(/\\n/g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");
  text = text.replace(
    /([A-Za-z0-9_])\s+(note over|note right of|note left of|participant|actor|activate|deactivate|alt|else|opt|loop|par|and|rect|end)\b/giu,
    "$1\n$2",
  );
  text = text.replace(/(->>|-->>|->|-->|<<->>|<<-->>)([^\s\n:])/g, "$1 $2");

  return text
    .split("\n")
    .map((line) => {
      let repaired = line.trimEnd();
      if (!repaired.trim()) {
        return repaired;
      }

      repaired = repaired.replace(/\s{2,}/g, " ");
      repaired = repaired.replace(
        /^(participant|actor)\s+([A-Za-z][\w-]*)\s+as\s+(.+)$/iu,
        (_, keyword, id, label) => `${keyword} ${id} as "${sanitizeSequenceLabel(label)}"`,
      );
      repaired = repaired.replace(
        /^(note (?:over|right of|left of)\s+[A-Za-z][\w-]*(?:\s*,\s*[A-Za-z][\w-]*)?\s*:\s*)(.+)$/iu,
        (_, prefix, label) => `${prefix}${sanitizeSequenceLabel(label)}`,
      );
      repaired = repaired.replace(/^title\s+(.+)$/iu, (_, label) => `title ${sanitizeSequenceLabel(label)}`);
      return repaired;
    })
    .join("\n")
    .trim();
}

function sanitizeMermaidNodeLabel(label) {
  return String(label || "")
    .replace(/"/g, "'")
    .replace(/[()]/g, " ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeSequenceLabel(label) {
  return String(label || "")
    .replace(/"/g, "'")
    .replace(/[<>]/g, " ")
    .replace(/[()]/g, " ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/\s+/g, " ")
    .trim();
}

async function loadMermaidModule() {
  if (!mermaidModulePromise) {
    mermaidModulePromise = (async () => {
      const sources = [
        "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs",
        "https://unpkg.com/mermaid@11/dist/mermaid.esm.min.mjs",
      ];

      let lastError = null;
      for (const source of sources) {
        try {
          const module = await import(source);
          const mermaid = module.default || module.mermaid || module;
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: "neutral",
            fontFamily: "Avenir Next, Segoe UI, sans-serif",
            flowchart: { useMaxWidth: true, htmlLabels: false },
          });
          return mermaid;
        } catch (error) {
          lastError = error;
        }
      }

      throw lastError || new Error("无法加载 Mermaid 模块。");
    })();
  }

  return mermaidModulePromise;
}

function showMermaidFallback(block, message) {
  const code = decodeMermaidCode(block.dataset.mermaid);
  const sourceHtml = `<pre class="diagram-source"><code>${escapeHtml(code)}</code></pre>`;
  block.classList.add("is-error");
  block.innerHTML = `<div class="diagram-error">${escapeHtml(message)}</div>${sourceHtml}`;
}

function prepareDiagramShells(container, baseFileName = "") {
  const shells = [...container.querySelectorAll(".diagram-shell")];
  const safeBaseName = baseFileName || "diagram";
  shells.forEach((shell, index) => {
    shell.dataset.exportName = shells.length > 1
      ? `${safeBaseName}-${index + 1}`
      : safeBaseName;
  });
}

function applyDiagramSplitLayout(container) {
  const directChildren = [...container.children];
  const hasDiagrams = directChildren.some((node) => node.classList?.contains("diagram-shell"));
  container.classList.toggle("has-diagrams", hasDiagrams);
  if (!hasDiagrams) {
    return;
  }

  const split = document.createElement("div");
  split.className = "answer-split";

  const textPane = document.createElement("div");
  textPane.className = "answer-text-pane";

  const diagramPane = document.createElement("div");
  diagramPane.className = "answer-diagram-pane";

  directChildren.forEach((node, index) => {
    const nextNode = directChildren[index + 1] || null;
    if (node.classList?.contains("diagram-shell") || node.classList?.contains("markdown-figure") || isDiagramHeadingNode(node, nextNode)) {
      diagramPane.appendChild(node);
      return;
    }
    textPane.appendChild(node);
  });

  split.appendChild(diagramPane);
  split.appendChild(textPane);
  container.replaceChildren(split);
}

function isDiagramHeadingNode(node, nextNode) {
  if (!node || !/^H[1-6]$/.test(node.tagName || "")) {
    return false;
  }
  if (!/图示|diagram|mermaid|参考原图|原图/i.test(node.textContent || "")) {
    return false;
  }
  return Boolean(nextNode?.classList?.contains("diagram-shell") || nextNode?.classList?.contains("markdown-figure"));
}

function encodeMermaidCode(code) {
  return encodeURIComponent(String(code || ""));
}

function decodeMermaidCode(code) {
  try {
    return decodeURIComponent(String(code || ""));
  } catch {
    return String(code || "");
  }
}

function buildAskQuestion(rawQuestion, options = {}) {
  if (!options.preferDiagram) {
    return rawQuestion;
  }
  return /mermaid|画图|画出|流程图|图示|示意图|架构图|网络图|拓扑图|时序图|用图|可视化/i.test(rawQuestion)
    ? rawQuestion
    : `${rawQuestion}，请用 Mermaid 画图并附简短说明。`;
}

function buildDiagramBaseName(text) {
  return slugify(text) || "diagram";
}

function detectUploadTag(fileName) {
  const extension = (fileName.split(".").pop() || "file").toLowerCase();
  return extension || "file";
}

function formatFileSize(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

async function serializeUploadFile(file) {
  return {
    name: file.name,
    type: file.type,
    contentBase64: await readFileAsBase64(file),
  };
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`读取文件 ${file.name} 失败。`));
    reader.onload = () => {
      const result = String(reader.result || "");
      const base64 = result.includes(",") ? result.split(",").pop() : "";
      if (!base64) {
        reject(new Error(`文件 ${file.name} 编码失败。`));
        return;
      }
      resolve(base64);
    };
    reader.readAsDataURL(file);
  });
}

function resolveAlias(label) {
  return state.aliasMap.get(slugify(label)) || null;
}

function handleWikiLinkNavigation(event) {
  const link = event.target.closest("[data-doc-id]");
  if (!link) {
    return;
  }
  event.preventDefault();
  const docId = link.getAttribute("data-doc-id");
  if (docId) {
    selectDoc(docId);
  }
}

async function handleDiagramAction(event) {
  const button = event.target.closest("[data-diagram-action]");
  if (!button) {
    return;
  }

  event.preventDefault();
  const shell = button.closest(".diagram-shell");
  if (!shell) {
    return;
  }

  const action = button.dataset.diagramAction;
  if (action === "source") {
    toggleDiagramSource(shell, button);
    return;
  }

  setBusy(button, true, "导出中...");
  try {
    if (action === "svg") {
      await exportDiagramSvg(shell);
    } else if (action === "png") {
      await exportDiagramPng(shell);
    }
  } catch (error) {
    window.alert(`导出失败：${error.message}`);
  } finally {
    setBusy(button, false, action.toUpperCase());
  }
}

function toggleDiagramSource(shell, button) {
  const source = shell.querySelector(".diagram-source");
  if (!source) {
    return;
  }
  source.classList.toggle("is-hidden");
  button.textContent = source.classList.contains("is-hidden") ? "源码" : "收起源码";
}

async function exportDiagramSvg(shell) {
  const svg = shell.querySelector("svg");
  if (!svg) {
    throw new Error("当前图还没渲染完成。");
  }

  const content = serializeSvg(svg);
  const blob = new Blob([content], { type: "image/svg+xml;charset=utf-8" });
  downloadBlob(blob, `${shell.dataset.exportName || "diagram"}.svg`);
}

async function exportDiagramPng(shell) {
  const svg = shell.querySelector("svg");
  if (!svg) {
    throw new Error("当前图还没渲染完成。");
  }

  const content = serializeSvg(svg);
  const blob = new Blob([content], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const image = new Image();
  const { width, height } = getSvgDimensions(svg);
  const scale = Math.max(2, Math.ceil(window.devicePixelRatio || 1));

  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("无法把 SVG 转成 PNG。"));
      image.src = url;
    });

    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);

    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!pngBlob) {
      throw new Error("PNG 导出失败。");
    }
    downloadBlob(pngBlob, `${shell.dataset.exportName || "diagram"}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function serializeSvg(svg) {
  const clone = svg.cloneNode(true);
  const { width, height } = getSvgDimensions(svg);
  if (!clone.getAttribute("xmlns")) {
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  if (!clone.getAttribute("xmlns:xlink")) {
    clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  }
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  return new XMLSerializer().serializeToString(clone);
}

function getSvgDimensions(svg) {
  const viewBox = svg.viewBox?.baseVal;
  if (viewBox?.width && viewBox?.height) {
    return { width: viewBox.width, height: viewBox.height };
  }

  const width = Number.parseFloat(svg.getAttribute("width")) || svg.clientWidth || 1200;
  const height = Number.parseFloat(svg.getAttribute("height")) || svg.clientHeight || 720;
  return { width, height };
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function setBusy(button, busy, text) {
  button.disabled = busy;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = text;
  } else {
    button.textContent = button.dataset.originalText || text;
  }
}

function truncate(text, length) {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function slugify(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, "")
    .replace(/[\s/]+/g, "-")
    .replace(/[^\p{Letter}\p{Number}-]+/gu, "")
    .replace(/-+/g, "-");
}
