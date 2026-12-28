import {
  isGitHubConnected,
  pullGistState,
  pullPrivateNewspaperState,
  savePrivateNewspaperState
} from "./github_api.js?v=47";

const THEME_KEY = "daily_hub_theme_v1";
const LANG_KEY = "daily_hub_np_lang_v1";
const FONT_KEY = "daily_hub_np_font_v1";
const CLIPS_KEY = "daily_hub_np_clips_v1";
const READ_KEY = "daily_hub_np_read_v1";
const VOCAB_KEY = "daily_hub_np_vocab_v1";
const WEATHER_CITIES_KEY = "daily_hub_weather_cities_v1";
const WEATHER_CACHE_KEY = "daily_hub_weather_cache_v1";

const FONT_LEVELS = ["sm", "md", "lg"];

const DESK_META = [
  { key: "china", title: "中国视角 · China", sub: "SCMP · BBC · NYT中文 · FT中文 · RFI · 中央社 · Sixth Tone · 中新网" },
  { key: "asia", title: "亚太版 · Asia-Pacific", sub: "CNA · BBC Asia · BBC 中文 · RFI 中文" },
  { key: "europe", title: "欧洲版 · Europe", sub: "France 24 · BBC Europe · Euronews" },
  { key: "americas", title: "美洲与加拿大 · Americas & Canada", sub: "CBC News · CBC Canada · CBC World" },
  { key: "business_tech", title: "商业与科技 · Business & Tech", sub: "BBC Business · BBC Tech · MIT Tech Review · CBC" },
  { key: "culture", title: "文化与思想 · Culture & Ideas", sub: "NYT Arts · NPR Culture · Aeon · The Atlantic" }
];

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeWeatherIcon(code) {
  const n = Number(code);
  if (n === 0) return "☀️";
  if (n === 1) return "🌤️";
  if (n === 2) return "⛅";
  if (n === 3) return "☁️";
  if (n === 45 || n === 48) return "🌫️";
  if ([51, 53, 55, 56, 57].includes(n)) return "🌦️";
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(n)) return "🌧️";
  if ([71, 73, 75, 77, 85, 86].includes(n)) return "🌨️";
  if ([95, 96, 99].includes(n)) return "⛈️";
  return "🌡️";
}

function cardClasses(item, forceOriginal = false, isRead = false) {
  const cls = [];
  if (!item?.image_url) cls.push("np-card-no-photo");
  const isSingleLang =
    forceOriginal ||
    item?.lang === "zh" ||
    String(item?.title || "").trim() === String(item?.title_zh || "").trim();
  if (isSingleLang) cls.push("np-card-single-lang");
  if (isRead) cls.push("is-read");
  return cls.join(" ");
}

function renderHeadlineBlock(item, langMode = "bilingual", tag = "h3") {
  const orig = String(item?.title || "").trim();
  const zh = String(item?.title_zh || orig).trim();
  const isNativeZh = item?.lang === "zh" || orig === zh;

  if (isNativeZh) {
    return `<${tag} class="np-hl-primary">${escapeHtml(langMode === "original" ? orig : zh)}</${tag}>`;
  }
  if (langMode === "original") {
    return `<${tag} class="np-hl-primary">${escapeHtml(orig)}</${tag}>`;
  }
  if (langMode === "zh") {
    return `<${tag} class="np-hl-primary">${escapeHtml(zh)}</${tag}><p class="np-hl-secondary">${escapeHtml(orig)}</p>`;
  }
  return `<${tag} class="np-hl-primary">${escapeHtml(orig)}</${tag}><p class="np-hl-secondary">${escapeHtml(zh)}</p>`;
}

function renderSummaryBlock(item, langMode = "bilingual") {
  const orig = String(item?.summary || "").trim();
  const zh = String(item?.summary_zh || orig).trim();
  if (!orig && !zh) return "";
  const isNativeZh = item?.lang === "zh" || orig === zh;

  if (isNativeZh) {
    return `<p class="np-sum-primary">${escapeHtml(langMode === "original" ? orig : zh)}</p>`;
  }
  if (langMode === "original") {
    return `<p class="np-sum-primary">${escapeHtml(orig)}</p>`;
  }
  if (langMode === "zh") {
    return `<p class="np-sum-primary">${escapeHtml(zh)}</p><p class="np-sum-secondary">${escapeHtml(orig)}</p>`;
  }
  return `<p class="np-sum-primary">${escapeHtml(orig)}</p><p class="np-sum-secondary">${escapeHtml(zh)}</p>`;
}

function renderReaderParagraphs(item, langMode = "bilingual") {
  const paras = Array.isArray(item?.paragraphs) ? item.paragraphs.filter(Boolean) : [];
  const parasZh = Array.isArray(item?.paragraphs_zh) ? item.paragraphs_zh.filter(Boolean) : [];
  if (paras.length === 0) {
    return renderSummaryBlock(item, langMode);
  }
  if (item?.lang === "zh") {
    const list = langMode === "original" ? paras : parasZh.length ? parasZh : paras;
    return `<div class="np-reader-paras">${list.map((p) => `<p class="np-reader-para">${escapeHtml(p)}</p>`).join("")}</div>`;
  }
  if (langMode === "original") {
    return `<div class="np-reader-paras">${paras.map((p) => `<p class="np-reader-para">${escapeHtml(p)}</p>`).join("")}</div>`;
  }
  if (langMode === "zh") {
    const list = parasZh.length ? parasZh : paras;
    return `<div class="np-reader-paras">${list.map((p) => `<p class="np-reader-para">${escapeHtml(p)}</p>`).join("")}</div>`;
  }
  const count = Math.max(paras.length, parasZh.length);
  const pairs = [];
  for (let i = 0; i < count; i += 1) {
    const en = paras[i] || "";
    const zh = parasZh[i] || "";
    pairs.push(`
      <div class="np-reader-para-pair">
        ${en ? `<p class="np-reader-para">${escapeHtml(en)}</p>` : ""}
        ${zh && zh !== en ? `<p class="np-reader-para-zh">${escapeHtml(zh)}</p>` : ""}
      </div>
    `);
  }
  return `<div class="np-reader-paras">${pairs.join("")}</div>`;
}

function renderStoryPhotoHtml(item, langMode = "bilingual", variant = "card") {
  if (!item?.image_url) return "";
  const enCap = String(item.image_caption_en || "").trim();
  const zhCap = String(item.image_caption_zh || "").trim();
  const cap =
    variant === "reader"
      ? langMode === "original"
        ? enCap
        : langMode === "zh"
          ? zhCap || enCap
          : [enCap, zhCap].filter(Boolean).join(" · ")
      : langMode === "original"
        ? enCap
        : zhCap || enCap;

  return `
    <figure class="np-photo-frame np-photo-${escapeHtml(variant)}">
      <div class="np-photo-box">
        <img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.title || "")}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
      </div>
      ${cap ? `<figcaption class="np-photo-caption">${escapeHtml(cap)}</figcaption>` : ""}
    </figure>
  `;
}

function renderArchivalGlobeSvg() {
  return `
    <svg viewBox="0 0 640 360" width="100%" height="100%" role="img" aria-label="Archival meridian world illustration">
      <rect width="640" height="360" fill="none" />
      <g stroke="currentColor" stroke-opacity="0.16" stroke-width="1" fill="none">
        <line x1="0" y1="60" x2="640" y2="60" />
        <line x1="0" y1="120" x2="640" y2="120" />
        <line x1="0" y1="180" x2="640" y2="180" />
        <line x1="0" y1="240" x2="640" y2="240" />
        <line x1="0" y1="300" x2="640" y2="300" />
        <line x1="128" y1="0" x2="128" y2="360" />
        <line x1="256" y1="0" x2="256" y2="360" />
        <line x1="384" y1="0" x2="384" y2="360" />
        <line x1="512" y1="0" x2="512" y2="360" />
      </g>
      <g stroke="currentColor" stroke-opacity="0.55" fill="none">
        <circle cx="320" cy="180" r="126" stroke-width="1.6" />
        <circle cx="320" cy="180" r="118" stroke-width="0.6" stroke-opacity="0.35" />
        <ellipse cx="320" cy="180" rx="52" ry="126" stroke-width="1" />
        <ellipse cx="320" cy="180" rx="96" ry="126" stroke-width="1" />
        <ellipse cx="320" cy="180" rx="126" ry="44" stroke-width="1" />
        <ellipse cx="320" cy="180" rx="126" ry="88" stroke-width="1" />
        <line x1="320" y1="54" x2="320" y2="306" stroke-width="1" />
        <line x1="194" y1="180" x2="446" y2="180" stroke-width="1" />
      </g>
      <g stroke="#8b1e1e" stroke-width="2" fill="none" stroke-dasharray="5 4">
        <path d="M235 148 Q318 82 405 152" />
        <path d="M225 162 Q325 220 422 178" />
        <path d="M268 134 Q340 165 372 214" />
      </g>
      <g fill="#8b1e1e">
        <circle cx="235" cy="148" r="4.5" />
        <circle cx="332" cy="126" r="4.5" />
        <circle cx="405" cy="152" r="4.5" />
        <circle cx="268" cy="134" r="4.5" />
        <circle cx="372" cy="214" r="4.5" />
      </g>
      <text x="320" y="338" text-anchor="middle" font-size="11" letter-spacing="2.8" fill="currentColor" fill-opacity="0.55" font-family="Georgia, serif">
        INTER-REGIONAL DISPATCH · GLOBAL EDITION
      </text>
    </svg>
  `;
}

function collectStoriesBySection(edition, sectionKey) {
  if (!edition) return [];
  const all = [];
  if (edition.lead) all.push(edition.lead);
  all.push(...(edition.sub_leads || []));
  all.push(...(edition.world_wire || []));
  all.push(...(edition.analysis || []));
  for (const deskItems of Object.values(edition.desks || {})) {
    all.push(...(deskItems || []));
  }
  all.push(...(edition.french_kiosque || []));
  if (sectionKey === "all") return all;
  return all.filter((item) => item && item.section === sectionKey);
}

function initNewspaper() {
  const els = {
    metaTheme: document.getElementById("np-meta-theme"),
    themeBtn: document.getElementById("btn-np-theme"),
    editionSelect: document.getElementById("np-edition-select"),
    editionBadge: document.getElementById("np-edition-badge"),
    syncPill: document.getElementById("np-sync-pill"),
    langGroup: document.getElementById("np-lang-group"),
    searchBtn: document.getElementById("btn-np-search"),
    searchBar: document.getElementById("np-search-bar"),
    searchInput: document.getElementById("np-search-input"),
    searchMeta: document.getElementById("np-search-meta"),
    searchClear: document.getElementById("btn-np-search-clear"),
    searchResults: document.getElementById("np-search-results"),
    moreBtn: document.getElementById("btn-np-more"),
    moreMenu: document.getElementById("np-more-menu"),
    clippingsBtn: document.getElementById("btn-np-clippings"),
    clipCount: document.getElementById("np-clip-count"),
    fontDecBtn: document.getElementById("btn-np-font-dec"),
    fontIncBtn: document.getElementById("btn-np-font-inc"),
    printBtn: document.getElementById("btn-np-print"),
    sheet: document.getElementById("np-sheet"),
    earLeft: document.getElementById("np-ear-left"),
    dateCenter: document.getElementById("np-date-center"),
    earRight: document.getElementById("np-ear-right"),
    earWeather: document.getElementById("np-ear-weather"),
    sectionNav: document.getElementById("np-section-nav"),
    progressText: document.getElementById("np-progress-text"),
    progressFill: document.getElementById("np-progress-fill"),
    hideReadBtn: document.getElementById("btn-np-hide-read"),
    completeBanner: document.getElementById("np-complete-banner"),
    paper: document.getElementById("np-paper"),
    readerModal: document.getElementById("np-reader-modal"),
    readerSheet: document.getElementById("np-reader-sheet"),
    readerKicker: document.getElementById("np-reader-kicker"),
    readerFontDec: document.getElementById("btn-np-reader-font-dec"),
    readerFontInc: document.getElementById("btn-np-reader-font-inc"),
    readerBody: document.getElementById("np-reader-body"),
    readerClose: document.getElementById("btn-np-close-reader"),
    prevBtn: document.getElementById("btn-np-prev-article"),
    nextBtn: document.getElementById("btn-np-next-article"),
    toggleClipBtn: document.getElementById("btn-np-toggle-clip"),
    readerExtLink: document.getElementById("np-reader-ext-link"),
    clipsModal: document.getElementById("np-clippings-modal"),
    savedTabs: document.getElementById("np-saved-tabs"),
    tabClipsCount: document.getElementById("np-tab-clips-count"),
    tabVocabCount: document.getElementById("np-tab-vocab-count"),
    clipsList: document.getElementById("np-clippings-list"),
    vocabList: document.getElementById("np-vocab-list"),
    exportVocabBtn: document.getElementById("btn-np-export-vocab"),
    clipsClose: document.getElementById("btn-np-close-clips"),
    clipsDone: document.getElementById("btn-np-clips-done"),
    toastContainer: document.getElementById("np-toast-container")
  };

  let editions = [];
  let activeEditionId = "";
  let activeSection = "all";
  let langMode = loadLangMode();
  let fontSize = loadFontSize();
  let hideRead = false;
  let clips = loadJsonArray(CLIPS_KEY);
  let readIds = new Set(loadJsonArray(READ_KEY));
  let frVocab = loadJsonArray(VOCAB_KEY);
  let activeArticle = null;
  let activeSavedTab = "clips";
  let storyMap = new Map();
  let currentStoryOrder = [];
  let syncTimer = 0;

  function showToast(msg) {
    if (!els.toastContainer) return;
    const node = document.createElement("div");
    node.className = "np-toast";
    node.textContent = msg;
    els.toastContainer.appendChild(node);
    setTimeout(() => node.remove(), 2600);
  }

  function loadJsonArray(key) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveJsonArray(key, arr) {
    try {
      localStorage.setItem(key, JSON.stringify(arr));
    } catch {
      // ignore
    }
  }

  function loadLangMode() {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === "bilingual" || saved === "original" || saved === "zh") return saved;
    } catch {
      // ignore
    }
    return "bilingual";
  }

  function saveLangMode(mode) {
    langMode = mode;
    try {
      localStorage.setItem(LANG_KEY, mode);
    } catch {
      // ignore
    }
    els.langGroup?.querySelectorAll("[data-lang-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.langMode === mode);
    });
  }

  function loadFontSize() {
    try {
      const saved = localStorage.getItem(FONT_KEY);
      if (FONT_LEVELS.includes(saved)) return saved;
    } catch {
      // ignore
    }
    return "md";
  }

  function applyFontSize(level) {
    fontSize = FONT_LEVELS.includes(level) ? level : "md";
    try {
      localStorage.setItem(FONT_KEY, fontSize);
    } catch {
      // ignore
    }
    if (els.sheet) els.sheet.setAttribute("data-font-size", fontSize);
    if (els.readerSheet) els.readerSheet.setAttribute("data-font-size", fontSize);
  }

  function stepFontSize(delta) {
    const idx = FONT_LEVELS.indexOf(fontSize);
    const nextIdx = Math.max(0, Math.min(FONT_LEVELS.length - 1, idx + delta));
    applyFontSize(FONT_LEVELS[nextIdx]);
    showToast(`字号：${FONT_LEVELS[nextIdx] === "sm" ? "小" : FONT_LEVELS[nextIdx] === "lg" ? "大" : "标准"}`);
  }

  function scheduleCloudSync() {
    if (!isGitHubConnected()) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      try {
        await savePrivateNewspaperState({
          updatedAt: Date.now(),
          clips,
          readIds: Array.from(readIds).slice(-500),
          frVocab
        });
        if (els.syncPill) {
          els.syncPill.textContent = "☁️ 已云同步";
          els.syncPill.classList.remove("hidden");
        }
      } catch {
        // fail quietly; local storage stays authoritative
      }
    }, 2500);
  }

  function updateCountsUI() {
    if (els.clipCount) els.clipCount.textContent = String(clips.length);
    if (els.tabClipsCount) els.tabClipsCount.textContent = String(clips.length);
    if (els.tabVocabCount) els.tabVocabCount.textContent = String(frVocab.length);
  }

  function saveClips() {
    saveJsonArray(CLIPS_KEY, clips);
    updateCountsUI();
    scheduleCloudSync();
  }

  function saveReadIds() {
    const list = Array.from(readIds).slice(-500);
    readIds = new Set(list);
    saveJsonArray(READ_KEY, list);
    scheduleCloudSync();
  }

  function saveFrVocab() {
    saveJsonArray(VOCAB_KEY, frVocab);
    updateCountsUI();
    scheduleCloudSync();
  }

  function isVocabSaved(fr) {
    const key = String(fr || "").trim().toLowerCase();
    return frVocab.some((v) => String(v.fr || "").trim().toLowerCase() === key);
  }

  function applyTheme(theme) {
    const clean = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", clean);
    try {
      localStorage.setItem(THEME_KEY, clean);
    } catch {
      // ignore
    }
    if (els.themeBtn) els.themeBtn.textContent = clean === "dark" ? "☀️ 暖纸" : "🌙 夜读";
    if (els.metaTheme) els.metaTheme.setAttribute("content", clean === "dark" ? "#161411" : "#f8f5ee");
  }

  function getActiveEdition() {
    return editions.find((e) => e.id === activeEditionId) || editions[0] || null;
  }

  function indexEditionStories(edition) {
    storyMap = new Map();
    for (const ed of editions) {
      for (const item of collectStoriesBySection(ed, "all")) {
        if (item && item.id) storyMap.set(item.id, item);
      }
    }
    if (edition) {
      for (const item of collectStoriesBySection(edition, "all")) {
        if (item && item.id) storyMap.set(item.id, item);
      }
    }
    for (const clip of clips) {
      if (clip && clip.id && !storyMap.has(clip.id)) storyMap.set(clip.id, clip);
    }
  }

  function renderMetaLine(item) {
    const isRead = Boolean(item?.id && readIds.has(item.id));
    return `
      <div class="np-meta-line">
        ${item.region ? `<span class="np-region-tag">${escapeHtml(item.region)}</span>` : ""}
        <span>${escapeHtml(item.source || "")}</span>
        ${item.published_label ? `<span>· ${escapeHtml(item.published_label)}</span>` : ""}
        ${isRead ? `<span class="np-read-stamp">✓ 已阅</span>` : ""}
      </div>
    `;
  }

  function renderFrenchKicker(item) {
    const isCa = item?.region === "CA";
    const label = isCa ? "🇨🇦 魁北克法语" : "🇫🇷 法国法语";
    return `<span class="np-kicker np-kicker-fr">${label} · ${escapeHtml(item?.source || "")}</span>`;
  }

  function renderVocabPills(vocab, item = null) {
    if (!Array.isArray(vocab) || vocab.length === 0) return "";
    const region = item?.region || "FR";
    const source = item?.source || "";
    return `
      <div class="np-vocab-row">
        ${vocab
          .map((v) => {
            const saved = isVocabSaved(v.fr);
            return `<button type="button" class="np-vocab-pill np-vocab-btn ${saved ? "is-saved" : ""}" data-vocab-fr="${escapeHtml(v.fr)}" data-vocab-zh="${escapeHtml(v.zh)}" data-vocab-region="${escapeHtml(region)}" data-vocab-source="${escapeHtml(source)}" title="${saved ? "已收入生词本（点击移除）" : "点击收入法语生词本"}"><strong>${saved ? "✓ " : "+ "}${escapeHtml(v.fr)}</strong><span>${escapeHtml(v.zh)}</span></button>`;
          })
          .join("")}
      </div>
    `;
  }

  function updateProgress(edition) {
    const stories = collectStoriesBySection(edition, activeSection);
    const total = stories.length;
    const readCount = stories.filter((s) => s?.id && readIds.has(s.id)).length;
    const pct = total > 0 ? Math.round((readCount / total) * 100) : 0;
    if (els.progressText) {
      els.progressText.textContent = `📖 ${activeSection === "all" ? "本期" : "本版"}已阅 ${readCount} / ${total}`;
    }
    if (els.progressFill) {
      els.progressFill.style.width = `${pct}%`;
    }
    if (els.hideReadBtn) {
      els.hideReadBtn.classList.toggle("active", hideRead);
      els.hideReadBtn.textContent = hideRead ? "显示已阅" : "隐藏已阅";
    }
    if (els.completeBanner) {
      els.completeBanner.classList.toggle("hidden", !(total > 0 && readCount >= total));
    }
  }

  function maybeHide(item) {
    return hideRead && item?.id && readIds.has(item.id);
  }

  function renderFrontPage(edition) {
    const wireHtml = (edition.world_wire || [])
      .slice(0, 6)
      .filter((it) => !maybeHide(it))
      .map(
        (item) => `
        <article class="np-wire-item ${readIds.has(item.id) ? "is-read" : ""} np-story-clickable" data-story-id="${escapeHtml(item.id)}">
          ${renderHeadlineBlock(item, langMode, "h3")}
          ${renderMetaLine(item)}
        </article>
      `
      )
      .join("");

    const lead = edition.lead && !maybeHide(edition.lead) ? edition.lead : null;
    const leadArtHtml = lead?.image_url
      ? `<img src="${escapeHtml(lead.image_url)}" alt="${escapeHtml(lead.title || "")}" loading="lazy" referrerpolicy="no-referrer" />`
      : renderArchivalGlobeSvg();
    const leadCap =
      langMode === "original"
        ? lead?.image_caption_en || ""
        : langMode === "zh"
          ? lead?.image_caption_zh || lead?.image_caption_en || ""
          : [lead?.image_caption_en, lead?.image_caption_zh].filter(Boolean).join(" · ");

    const perspHtml =
      Array.isArray(lead?.perspectives) && lead.perspectives.length > 0
        ? `
          <div class="np-perspectives-box">
            <div class="np-perspectives-head">
              <span class="np-perspectives-label">🌍 多方视角 · ${lead.perspectives.length + 1} 家媒体共报</span>
              <span class="np-perspectives-hint">点击直达原媒体视角</span>
            </div>
            <div class="np-perspectives-grid">
              ${lead.perspectives
                .slice(0, 4)
                .map(
                  (p) => `
                <a class="np-persp-card" href="${escapeHtml(p.url || "#")}" target="_blank" rel="noopener noreferrer">
                  <span class="np-persp-meta">${escapeHtml(p.region)} · ${escapeHtml(p.source)} ↗</span>
                  <span class="np-persp-angle">${escapeHtml(p.angle_zh || "")}</span>
                </a>
              `
                )
                .join("")}
            </div>
          </div>
        `
        : "";

    const subLeadsList = (edition.sub_leads || []).filter((it) => !maybeHide(it));
    const subLeadsHtml = subLeadsList
      .map(
        (item) => `
        <article class="np-sublead-card ${cardClasses(item, langMode === "original", readIds.has(item.id))} np-story-clickable" data-story-id="${escapeHtml(item.id)}" data-lang="${escapeHtml(item.lang || "en")}">
          ${renderStoryPhotoHtml(item, langMode, "sublead")}
          ${item.kicker ? `<span class="np-kicker">${escapeHtml(item.kicker)}</span>` : ""}
          ${renderHeadlineBlock(item, langMode, "h3")}
          ${renderSummaryBlock(item, langMode)}
          ${renderMetaLine(item)}
        </article>
      `
      )
      .join("");

    const briefingHtml = (edition.briefing || [])
      .map((b) => {
        const body =
          langMode === "original"
            ? `<p class="np-brief-primary">${escapeHtml(b.en)}</p>`
            : langMode === "zh"
              ? `<p class="np-brief-primary">${escapeHtml(b.zh)}</p><p class="np-brief-secondary">${escapeHtml(b.en)}</p>`
              : `<p class="np-brief-primary">${escapeHtml(b.en)}</p><p class="np-brief-secondary">${escapeHtml(b.zh)}</p>`;
        return `
          <li class="np-brief-item">
            <span class="np-brief-tag">${escapeHtml(b.tag)}</span>
            ${body}
          </li>
        `;
      })
      .join("");

    const analysisHtml = (edition.analysis || [])
      .slice(0, 2)
      .filter((it) => !maybeHide(it))
      .map(
        (item) => `
        <article class="np-analysis-item ${readIds.has(item.id) ? "is-read" : ""} np-story-clickable" data-story-id="${escapeHtml(item.id)}">
          ${item.kicker ? `<span class="np-kicker">${escapeHtml(item.kicker)}</span>` : ""}
          ${renderHeadlineBlock(item, langMode, "h3")}
          ${renderSummaryBlock(item, langMode)}
          ${renderMetaLine(item)}
        </article>
      `
      )
      .join("");

    const desksHtml = DESK_META.map((desk) => {
      const items = (edition.desks?.[desk.key] || []).filter((it) => !maybeHide(it));
      if (items.length === 0) return "";
      return `
        <section class="np-desk-band" data-desk-band="${desk.key}">
          <div class="np-desk-band-header">
            <h2 class="np-desk-band-title">${escapeHtml(desk.title)}</h2>
            <span class="np-desk-band-sub">${escapeHtml(desk.sub)}</span>
          </div>
          <div class="np-desk-grid-3">
            ${items
              .map(
                (item) => `
              <article class="np-desk-card ${cardClasses(item, langMode === "original", readIds.has(item.id))} np-story-clickable" data-story-id="${escapeHtml(item.id)}" data-lang="${escapeHtml(item.lang || "en")}">
                ${renderStoryPhotoHtml(item, langMode, "card")}
                ${renderHeadlineBlock(item, langMode, "h3")}
                ${renderSummaryBlock(item, langMode)}
                ${renderMetaLine(item)}
              </article>
            `
              )
              .join("")}
          </div>
        </section>
      `;
    }).join("");

    const frItems = (edition.french_kiosque || []).filter((it) => !maybeHide(it));
    const frenchHtml = frItems.length
      ? `
        <section class="np-french-band" data-desk-band="french">
          <div class="np-desk-band-header">
            <h2 class="np-desk-band-title">🇫🇷 Le Kiosque Français · 法语报刊亭</h2>
            <span class="np-desk-band-sub">Édition originale · 法国与加拿大原版法语 · 点击词汇可收入生词本</span>
          </div>
          <div class="np-desk-grid-3">
            ${frItems
              .map(
                (item) => `
              <article class="np-desk-card ${cardClasses(item, true, readIds.has(item.id))} np-story-clickable" data-story-id="${escapeHtml(item.id)}" data-lang="fr">
                ${renderStoryPhotoHtml(item, "original", "card")}
                ${renderFrenchKicker(item)}
                ${renderHeadlineBlock(item, "original", "h3")}
                ${renderSummaryBlock(item, "original")}
                ${renderVocabPills(item.vocab, item)}
                ${renderMetaLine(item)}
              </article>
            `
              )
              .join("")}
          </div>
        </section>
      `
      : "";

    const subLeadGridClass = subLeadsList.length === 2 ? "np-subleads-grid np-subleads-cols-2" : "np-subleads-grid";

    return `
      <section class="np-front-grid">
        <aside class="np-col-wire">
          <h2 class="np-col-heading"><span>🌍 全球电讯 · World Wire</span></h2>
          ${wireHtml || `<p class="np-sum-secondary">当前电讯已全部读完 ✓</p>`}
        </aside>

        <section class="np-col-lead">
          ${
            lead
              ? `
            <article class="np-lead-story ${langMode === "zh" ? "" : "has-dropcap"} ${readIds.has(lead.id) ? "is-read" : ""} np-story-clickable" data-story-id="${escapeHtml(lead.id)}">
              <div class="np-lead-art">${leadArtHtml}</div>
              ${leadCap ? `<p class="np-lead-caption">${escapeHtml(leadCap)}</p>` : ""}
              <span class="np-kicker">${escapeHtml(lead.kicker || "WORLD LEAD")}</span>
              ${renderHeadlineBlock(lead, langMode, "h2")}
              ${renderSummaryBlock(lead, langMode)}
              ${perspHtml}
              ${renderMetaLine(lead)}
            </article>
          `
              : `<div class="np-loading">头版头条已阅毕，可在顶部切换「显示已阅」回看。</div>`
          }
        </section>

        <aside class="np-col-side">
          <div class="np-briefing-box">
            <h2 class="np-col-heading"><span>⚡ 三分钟简报 · Briefing</span></h2>
            <ul class="np-brief-list">${briefingHtml}</ul>
          </div>
          <h2 class="np-col-heading"><span>✍️ 深度与评论 · Analysis</span></h2>
          ${analysisHtml || `<p class="np-sum-secondary">深度评论已全部读完 ✓</p>`}
        </aside>
      </section>
      ${subLeadsHtml ? `<section class="np-subleads-band"><div class="${subLeadGridClass}">${subLeadsHtml}</div></section>` : ""}
      ${desksHtml}
      ${frenchHtml}
    `;
  }

  function renderFilteredSection(edition, sectionKey) {
    const items = collectStoriesBySection(edition, sectionKey).filter((it) => !maybeHide(it));
    const deskTitleMap = {
      world: "国际头条 · World",
      china: "中国视角 · China",
      asia: "亚太版 · Asia-Pacific",
      europe: "欧洲版 · Europe",
      americas: "美洲与加拿大 · Americas & Canada",
      business_tech: "商业与科技 · Business & Tech",
      culture: "文化与思想 · Culture & Ideas",
      french: "🇫🇷 Le Kiosque Français · 法语报刊亭"
    };
    const isFr = sectionKey === "french";
    const richItems = items
      .filter((it) => Boolean(it?.image_url) || String(it?.summary || "").trim().length >= 100)
      .sort((a, b) => (b?.image_url ? 1 : 0) - (a?.image_url ? 1 : 0));
    const briefItems = items.filter((it) => !it?.image_url && String(it?.summary || "").trim().length < 100);
    const briefsHtml = briefItems.length
      ? `
        <div class="np-briefs-strip">
          <h3 class="np-col-heading"><span>📰 简讯速览 · In Brief</span></h3>
          <div class="np-briefs-grid">
            ${briefItems
              .map(
                (item) => `
              <article class="np-brief-card ${readIds.has(item.id) ? "is-read" : ""} np-story-clickable" data-story-id="${escapeHtml(item.id)}">
                ${renderHeadlineBlock(item, isFr ? "original" : langMode, "h4")}
                ${renderMetaLine(item)}
              </article>
            `
              )
              .join("")}
          </div>
        </div>
      `
      : "";
    return `
      <section class="${isFr ? "np-french-band" : "np-desk-band"}" style="margin-top:0;">
        <div class="np-desk-band-header">
          <h2 class="np-desk-band-title">${escapeHtml(deskTitleMap[sectionKey] || sectionKey)}</h2>
          <span class="np-desk-band-sub">共 ${items.length} 篇</span>
        </div>
        ${
          richItems.length
            ? `<div class="np-desk-grid-3" style="row-gap:22px;">
              ${richItems
                .map(
                  (item) => `
                <article class="np-desk-card ${cardClasses(item, isFr || langMode === "original", readIds.has(item.id))} np-story-clickable" data-story-id="${escapeHtml(item.id)}" data-lang="${escapeHtml(isFr ? "fr" : item.lang || "en")}">
                  ${renderStoryPhotoHtml(item, isFr ? "original" : langMode, "card")}
                  ${isFr ? renderFrenchKicker(item) : item.kicker ? `<span class="np-kicker">${escapeHtml(item.kicker)}</span>` : ""}
                  ${renderHeadlineBlock(item, isFr ? "original" : langMode, "h3")}
                  ${renderSummaryBlock(item, isFr ? "original" : langMode)}
                  ${isFr ? renderVocabPills(item.vocab, item) : ""}
                  ${renderMetaLine(item)}
                </article>
              `
                )
                .join("")}
            </div>`
            : `<p class="np-sum-secondary">本版未读报道已全部阅毕 ✓</p>`
        }
        ${briefsHtml}
      </section>
    `;
  }

  function render() {
    const edition = getActiveEdition();
    if (!edition) return;
    indexEditionStories(edition);

    if (els.earLeft) els.earLeft.textContent = edition.vol || "VOL. I";
    if (els.dateCenter) {
      els.dateCenter.textContent =
        langMode === "zh" ? edition.date_zh : langMode === "original" ? edition.date_en : `${edition.date_en} · ${edition.date_zh}`;
    }
    if (els.earRight) els.earRight.textContent = `${edition.edition_time || ""} · ${edition.outlet_count || 0} OUTLETS`;

    els.sectionNav?.querySelectorAll("[data-section]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.section === activeSection);
    });

    if (els.paper) {
      els.paper.innerHTML =
        activeSection === "all"
          ? renderFrontPage(edition)
          : renderFilteredSection(edition, activeSection);
      currentStoryOrder = Array.from(els.paper.querySelectorAll("[data-story-id]"))
        .map((n) => n.dataset.storyId)
        .filter((id, idx, arr) => id && arr.indexOf(id) === idx);
    }
    updateProgress(edition);
  }

  function updateReaderNavButtons() {
    if (!activeArticle) return;
    const idx = currentStoryOrder.indexOf(activeArticle.id);
    if (els.prevBtn) els.prevBtn.disabled = idx <= 0;
    if (els.nextBtn) els.nextBtn.disabled = idx < 0 || idx >= currentStoryOrder.length - 1;
  }

  function openReader(articleId) {
    const item = storyMap.get(articleId);
    if (!item || !els.readerModal) return;
    activeArticle = item;

    if (!readIds.has(item.id)) {
      readIds.add(item.id);
      saveReadIds();
      updateProgress(getActiveEdition());
      els.paper?.querySelectorAll(`[data-story-id="${item.id}"]`).forEach((el) => {
        el.classList.add("is-read");
        const meta = el.querySelector(".np-meta-line");
        if (meta && !meta.querySelector(".np-read-stamp")) {
          const stamp = document.createElement("span");
          stamp.className = "np-read-stamp";
          stamp.textContent = "✓ 已阅";
          meta.appendChild(stamp);
        }
      });
    }

    const isFrenchItem = item.section === "french" || item.lang === "fr";
    if (els.readerKicker) {
      els.readerKicker.textContent = isFrenchItem
        ? `${item.region === "CA" ? "🇨🇦 魁北克法语" : "🇫🇷 法国法语"} · ${item.source || ""}`
        : item.kicker || `${item.region || "GLOBAL"} · ${item.source || ""}`;
      els.readerKicker.className = `np-kicker ${isFrenchItem ? "np-kicker-fr" : ""}`;
    }

    const perspHtml =
      Array.isArray(item.perspectives) && item.perspectives.length > 0
        ? `
          <div class="np-reader-persp">
            <h4>🌍 多方媒体视角 · Compare Coverage</h4>
            ${item.perspectives
              .map(
                (p) => `
              <a class="np-reader-persp-item" href="${escapeHtml(p.url || "#")}" target="_blank" rel="noopener noreferrer">
                <span><strong>${escapeHtml(p.region)} · ${escapeHtml(p.source)}</strong> — ${escapeHtml(p.angle_zh)}</span>
                <span>↗</span>
              </a>
            `
              )
              .join("")}
          </div>
        `
        : "";
    const vocabHtml =
      Array.isArray(item.vocab) && item.vocab.length > 0
        ? `
          <div class="np-reader-vocab">
            <h4>🇫🇷 核心新闻词汇 · 点击收入生词本</h4>
            ${renderVocabPills(item.vocab, item)}
          </div>
        `
        : "";
    const hasZhRef =
      isFrenchItem &&
      ((item.title_zh && item.title_zh !== item.title) ||
        (item.summary_zh && item.summary_zh !== item.summary));
    const frZhToggleHtml = hasZhRef
      ? `
          <details class="np-fr-zh-toggle">
            <summary>📖 查看中文参考译文（点击展开）</summary>
            <div class="np-fr-zh-body">
              ${item.title_zh && item.title_zh !== item.title ? `<p class="np-fr-zh-title">${escapeHtml(item.title_zh)}</p>` : ""}
              ${item.summary_zh ? `<p class="np-fr-zh-sum">${escapeHtml(item.summary_zh)}</p>` : ""}
            </div>
          </details>
        `
      : "";

    if (els.readerBody) {
      els.readerBody.innerHTML = isFrenchItem
        ? `
        ${renderHeadlineBlock(item, "original", "h2")}
        ${renderMetaLine(item)}
        ${renderStoryPhotoHtml(item, "original", "reader")}
        <div style="margin-top:14px;">${renderReaderParagraphs(item, "original")}</div>
        ${vocabHtml}
        ${frZhToggleHtml}
        ${perspHtml}
      `
        : `
        ${renderHeadlineBlock(item, langMode, "h2")}
        ${renderMetaLine(item)}
        ${renderStoryPhotoHtml(item, langMode, "reader")}
        <div style="margin-top:14px;">${renderReaderParagraphs(item, langMode)}</div>
        ${vocabHtml}
        ${perspHtml}
      `;
    }
    if (els.readerExtLink) {
      els.readerExtLink.href = item.url || "#";
    }
    const isClipped = clips.some((c) => c.id === item.id);
    if (els.toggleClipBtn) {
      els.toggleClipBtn.textContent = isClipped ? "✓ 已收藏剪报（点击取消）" : "📌 收藏剪报";
    }
    updateReaderNavButtons();
    els.readerModal.classList.remove("hidden");
  }

  function stepReader(delta) {
    if (!activeArticle) return;
    const idx = currentStoryOrder.indexOf(activeArticle.id);
    const nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < currentStoryOrder.length) {
      openReader(currentStoryOrder[nextIdx]);
    }
  }

  function toggleVocabEntry(btn) {
    const fr = String(btn.dataset.vocabFr || "").trim();
    const zh = String(btn.dataset.vocabZh || "").trim();
    if (!fr) return;
    const key = fr.toLowerCase();
    const exists = frVocab.some((v) => String(v.fr || "").trim().toLowerCase() === key);
    if (exists) {
      frVocab = frVocab.filter((v) => String(v.fr || "").trim().toLowerCase() !== key);
      showToast(`已移出生词本：${fr}`);
    } else {
      frVocab.unshift({
        fr,
        zh,
        region: btn.dataset.vocabRegion || "FR",
        source: btn.dataset.vocabSource || "",
        savedAt: Date.now()
      });
      showToast(`已收入法语生词本：${fr}`);
    }
    saveFrVocab();
    // Sync button states everywhere currently rendered
    document.querySelectorAll(`[data-vocab-fr]`).forEach((node) => {
      if (String(node.dataset.vocabFr || "").trim().toLowerCase() === key) {
        const nowSaved = !exists;
        node.classList.toggle("is-saved", nowSaved);
        const strong = node.querySelector("strong");
        if (strong) strong.textContent = `${nowSaved ? "✓ " : "+ "}${node.dataset.vocabFr}`;
      }
    });
  }

  function renderSavedModal() {
    updateCountsUI();
    els.savedTabs?.querySelectorAll("[data-saved-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.savedTab === activeSavedTab);
    });
    els.clipsList?.classList.toggle("hidden", activeSavedTab !== "clips");
    els.vocabList?.classList.toggle("hidden", activeSavedTab !== "vocab");
    els.exportVocabBtn?.classList.toggle("hidden", activeSavedTab !== "vocab" || frVocab.length === 0);

    if (els.clipsList) {
      if (clips.length === 0) {
        els.clipsList.innerHTML = `<p class="np-sum-secondary" style="margin:0;">还没有收藏任何剪报。点击任意新闻后点「📌 收藏剪报」即可保存。</p>`;
      } else {
        els.clipsList.innerHTML = clips
          .map(
            (c) => `
            <div class="np-clip-row">
              <div class="np-clip-main" data-clip-open="${escapeHtml(c.id)}">
                ${renderHeadlineBlock(c, langMode, "h4")}
                ${renderMetaLine(c)}
              </div>
              <button class="np-util-btn" type="button" data-clip-remove="${escapeHtml(c.id)}" title="移除">✕</button>
            </div>
          `
          )
          .join("");
      }
    }

    if (els.vocabList) {
      if (frVocab.length === 0) {
        els.vocabList.innerHTML = `<p class="np-sum-secondary" style="margin:0;">还没有收藏任何法语生词。点击法语报刊亭卡片里的词汇胶囊即可一键收入生词本。</p>`;
      } else {
        els.vocabList.innerHTML = frVocab
          .map(
            (v) => `
            <div class="np-clip-row">
              <div class="np-clip-main">
                <div class="np-vocab-saved-line">
                  <strong class="np-vocab-saved-fr">${escapeHtml(v.fr)}</strong>
                  <span class="np-vocab-saved-zh">${escapeHtml(v.zh)}</span>
                </div>
                <div class="np-meta-line">
                  <span class="np-region-tag">${v.region === "CA" ? "CA" : "FR"}</span>
                  <span>${escapeHtml(v.source || "Le Kiosque")}</span>
                </div>
              </div>
              <button class="np-util-btn" type="button" data-vocab-remove="${escapeHtml(v.fr)}" title="移除">✕</button>
            </div>
          `
          )
          .join("");
      }
    }
  }

  function runArchiveSearch(rawQuery) {
    const q = String(rawQuery || "").trim().toLowerCase();
    if (!els.searchResults || !els.searchMeta) return;
    if (!q) {
      els.searchResults.classList.add("hidden");
      els.searchResults.innerHTML = "";
      els.searchMeta.textContent = "";
      return;
    }
    const matches = [];
    const seen = new Set();
    for (const ed of editions) {
      for (const item of collectStoriesBySection(ed, "all")) {
        if (!item?.id || seen.has(item.id)) continue;
        const hay = `${item.title || ""} ${item.title_zh || ""} ${item.summary || ""} ${item.summary_zh || ""} ${item.source || ""}`.toLowerCase();
        if (hay.includes(q)) {
          seen.add(item.id);
          matches.push({ item, editionLabel: ed.id });
        }
      }
    }
    els.searchMeta.textContent = `找到 ${matches.length} 条`;
    els.searchResults.classList.remove("hidden");
    if (matches.length === 0) {
      els.searchResults.innerHTML = `<p class="np-sum-secondary" style="margin:6px 0;">未在最近 ${editions.length} 期中找到与「${escapeHtml(rawQuery)}」相关的新闻。</p>`;
      return;
    }
    els.searchResults.innerHTML = matches
      .slice(0, 18)
      .map(
        ({ item, editionLabel }) => `
        <article class="np-search-item np-story-clickable" data-search-open="${escapeHtml(item.id)}">
          <div class="np-search-item-title">${escapeHtml(langMode === "original" ? item.title : item.title_zh || item.title)}</div>
          <div class="np-meta-line">
            <span class="np-region-tag">${escapeHtml(editionLabel)}</span>
            <span>${escapeHtml(item.source || "")}</span>
          </div>
        </article>
      `
      )
      .join("");
  }

  async function loadPrivateWeatherEar() {
    if (!els.earWeather) return;
    let city = null;
    try {
      const raw = localStorage.getItem(WEATHER_CITIES_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed?.cities) && parsed.cities.length > 0) {
        city = parsed.cities[0];
      }
    } catch {
      // ignore
    }
    if (!city && isGitHubConnected()) {
      try {
        const state = await pullGistState();
        if (Array.isArray(state?.weatherCities) && state.weatherCities.length > 0) {
          city = state.weatherCities[0];
        }
      } catch {
        // ignore
      }
    }
    if (!city || !Number.isFinite(Number(city.lat)) || !Number.isFinite(Number(city.lon))) {
      return;
    }

    // Reuse main dashboard weather cache if fresh
    try {
      const cachedRaw = localStorage.getItem(WEATHER_CACHE_KEY);
      const cached = cachedRaw ? JSON.parse(cachedRaw) : null;
      const entry = Array.isArray(cached?.weather) ? cached.weather.find((w) => w.id === city.id || w.name === city.name) : null;
      if (entry && Number.isFinite(Number(entry.current?.temperature_2m))) {
        els.earWeather.textContent = `${decodeWeatherIcon(entry.current.weather_code)} ${city.name} ${Math.round(entry.current.temperature_2m)}°C`;
        els.earWeather.classList.remove("hidden");
        return;
      }
    } catch {
      // ignore
    }

    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(city.lat)}&longitude=${encodeURIComponent(city.lon)}&current=temperature_2m,weather_code&timezone=auto`;
      const resp = await fetch(url);
      if (!resp.ok) return;
      const data = await resp.json();
      const temp = data?.current?.temperature_2m;
      const code = data?.current?.weather_code;
      if (Number.isFinite(Number(temp))) {
        els.earWeather.textContent = `${decodeWeatherIcon(code)} ${city.name} ${Math.round(temp)}°C`;
        els.earWeather.classList.remove("hidden");
      }
    } catch {
      // ignore
    }
  }

  async function hydrateFromCloud() {
    if (!isGitHubConnected()) return;
    try {
      const remote = await pullPrivateNewspaperState();
      if (!remote) return;
      let changed = false;

      // Merge readIds union
      for (const id of remote.readIds || []) {
        if (id && !readIds.has(id)) {
          readIds.add(id);
          changed = true;
        }
      }
      // Merge clips by id
      const clipIds = new Set(clips.map((c) => c.id));
      for (const c of remote.clips || []) {
        if (c?.id && !clipIds.has(c.id)) {
          clips.push(c);
          clipIds.add(c.id);
          changed = true;
        }
      }
      // Merge frVocab by lowercase fr term
      const vocabKeys = new Set(frVocab.map((v) => String(v.fr || "").trim().toLowerCase()));
      for (const v of remote.frVocab || []) {
        const k = String(v?.fr || "").trim().toLowerCase();
        if (k && !vocabKeys.has(k)) {
          frVocab.push(v);
          vocabKeys.add(k);
          changed = true;
        }
      }

      if (changed) {
        saveJsonArray(READ_KEY, Array.from(readIds).slice(-500));
        saveJsonArray(CLIPS_KEY, clips);
        saveJsonArray(VOCAB_KEY, frVocab);
        updateCountsUI();
        render();
      }
      if (els.syncPill) {
        els.syncPill.textContent = "☁️ 已云同步";
        els.syncPill.classList.remove("hidden");
      }
    } catch {
      // ignore cloud pull failures silently
    }
  }

  // Event wiring
  els.editionSelect?.addEventListener("change", () => {
    activeEditionId = els.editionSelect.value;
    render();
  });

  els.langGroup?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lang-mode]");
    if (!btn) return;
    saveLangMode(btn.dataset.langMode);
    render();
  });

  els.sectionNav?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-section]");
    if (!btn) return;
    activeSection = btn.dataset.section;
    render();
  });

  els.hideReadBtn?.addEventListener("click", () => {
    hideRead = !hideRead;
    render();
  });

  els.fontDecBtn?.addEventListener("click", () => stepFontSize(-1));
  els.fontIncBtn?.addEventListener("click", () => stepFontSize(1));
  els.readerFontDec?.addEventListener("click", () => stepFontSize(-1));
  els.readerFontInc?.addEventListener("click", () => stepFontSize(1));

  els.moreBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = els.moreMenu?.classList.toggle("open");
    els.moreBtn.setAttribute("aria-expanded", String(Boolean(open)));
  });
  document.addEventListener("click", (e) => {
    if (els.moreMenu?.classList.contains("open") && !e.target.closest("#np-more-menu") && !e.target.closest("#btn-np-more")) {
      els.moreMenu.classList.remove("open");
      els.moreBtn?.setAttribute("aria-expanded", "false");
    }
  });

  els.searchBtn?.addEventListener("click", () => {
    els.searchBar?.classList.toggle("hidden");
    if (!els.searchBar?.classList.contains("hidden")) {
      els.searchInput?.focus();
    }
  });
  els.searchClear?.addEventListener("click", () => {
    if (els.searchInput) els.searchInput.value = "";
    runArchiveSearch("");
    els.searchBar?.classList.add("hidden");
  });
  els.searchInput?.addEventListener("input", () => runArchiveSearch(els.searchInput.value));
  els.searchResults?.addEventListener("click", (e) => {
    const row = e.target.closest("[data-search-open]");
    if (row) openReader(row.dataset.searchOpen);
  });

  function handleImageError(e) {
    const img = e.target;
    if (!img || img.tagName !== "IMG") return;
    const leadArt = img.closest(".np-lead-art");
    if (leadArt) {
      leadArt.innerHTML = renderArchivalGlobeSvg();
      const cap = leadArt.parentElement?.querySelector(".np-lead-caption");
      if (cap) cap.textContent = "";
      return;
    }
    const frame = img.closest(".np-photo-frame");
    if (frame) {
      const card = frame.closest(".np-desk-card, .np-sublead-card");
      frame.remove();
      if (card) card.classList.add("np-card-no-photo");
    }
  }

  els.paper?.addEventListener("error", handleImageError, true);
  els.readerBody?.addEventListener("error", handleImageError, true);

  els.paper?.addEventListener("click", (e) => {
    const vocabBtn = e.target.closest("[data-vocab-fr]");
    if (vocabBtn) {
      e.stopPropagation();
      toggleVocabEntry(vocabBtn);
      return;
    }
    if (e.target.closest("a")) return;
    const card = e.target.closest("[data-story-id]");
    if (!card) return;
    openReader(card.dataset.storyId);
  });

  els.readerBody?.addEventListener("click", (e) => {
    const vocabBtn = e.target.closest("[data-vocab-fr]");
    if (vocabBtn) {
      toggleVocabEntry(vocabBtn);
    }
  });

  els.prevBtn?.addEventListener("click", () => stepReader(-1));
  els.nextBtn?.addEventListener("click", () => stepReader(1));
  els.readerClose?.addEventListener("click", () => els.readerModal?.classList.add("hidden"));
  els.readerModal?.addEventListener("click", (e) => {
    if (e.target === els.readerModal) els.readerModal.classList.add("hidden");
  });

  els.toggleClipBtn?.addEventListener("click", () => {
    if (!activeArticle) return;
    const exists = clips.some((c) => c.id === activeArticle.id);
    if (exists) {
      clips = clips.filter((c) => c.id !== activeArticle.id);
      if (els.toggleClipBtn) els.toggleClipBtn.textContent = "📌 收藏剪报";
      showToast("已从剪报移除");
    } else {
      clips.unshift(activeArticle);
      if (els.toggleClipBtn) els.toggleClipBtn.textContent = "✓ 已收藏剪报（点击取消）";
      showToast("已收藏到剪报");
    }
    saveClips();
  });

  els.clippingsBtn?.addEventListener("click", () => {
    renderSavedModal();
    els.clipsModal?.classList.remove("hidden");
  });
  els.savedTabs?.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-saved-tab]");
    if (!tab) return;
    activeSavedTab = tab.dataset.savedTab;
    renderSavedModal();
  });
  els.clipsClose?.addEventListener("click", () => els.clipsModal?.classList.add("hidden"));
  els.clipsDone?.addEventListener("click", () => els.clipsModal?.classList.add("hidden"));
  els.clipsModal?.addEventListener("click", (e) => {
    if (e.target === els.clipsModal) els.clipsModal.classList.add("hidden");
  });

  els.clipsList?.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-clip-remove]");
    if (rm) {
      clips = clips.filter((c) => c.id !== rm.dataset.clipRemove);
      saveClips();
      renderSavedModal();
      return;
    }
    const open = e.target.closest("[data-clip-open]");
    if (open) {
      els.clipsModal?.classList.add("hidden");
      openReader(open.dataset.clipOpen);
    }
  });

  els.vocabList?.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-vocab-remove]");
    if (rm) {
      const targetKey = String(rm.dataset.vocabRemove || "").trim().toLowerCase();
      frVocab = frVocab.filter((v) => String(v.fr || "").trim().toLowerCase() !== targetKey);
      saveFrVocab();
      renderSavedModal();
      render();
    }
  });

  els.exportVocabBtn?.addEventListener("click", async () => {
    const md = [
      "# 法语报刊亭生词本（Le Kiosque Français）",
      "",
      ...frVocab.map((v) => `- **${v.fr}** — ${v.zh}（${v.region === "CA" ? "CA" : "FR"} · ${v.source || ""}）`)
    ].join("\n");
    try {
      await navigator.clipboard.writeText(md);
      showToast("已复制 Markdown 生词本，可直接粘贴到法语板块");
    } catch {
      showToast("复制失败，请手动选中复制");
    }
  });

  els.printBtn?.addEventListener("click", () => window.print());

  els.themeBtn?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    applyTheme(cur === "dark" ? "light" : "dark");
  });

  document.addEventListener("keydown", (e) => {
    const tag = (e.target?.tagName || "").toUpperCase();
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (e.key === "Escape") {
      if (!els.readerModal?.classList.contains("hidden")) {
        els.readerModal.classList.add("hidden");
      } else if (!els.clipsModal?.classList.contains("hidden")) {
        els.clipsModal.classList.add("hidden");
      } else if (!els.searchBar?.classList.contains("hidden")) {
        if (els.searchInput) els.searchInput.value = "";
        runArchiveSearch("");
        els.searchBar.classList.add("hidden");
      }
      return;
    }
    if (e.key === "/" && !isTyping && els.readerModal?.classList.contains("hidden")) {
      e.preventDefault();
      els.searchBar?.classList.remove("hidden");
      els.searchInput?.focus();
      return;
    }
    if (!els.readerModal?.classList.contains("hidden")) {
      if (e.key === "ArrowLeft") stepReader(-1);
      if (e.key === "ArrowRight") stepReader(1);
    }
  });

  // Boot
  const isEmbedded = new URLSearchParams(window.location.search).get("embed") === "1";
  if (isEmbedded) {
    document.body.classList.add("np-embedded");
    window.addEventListener("message", (e) => {
      if (e.data && e.data.type === "np-set-theme") {
        applyTheme(e.data.theme);
      }
    });
  }

  const savedTheme = (() => {
    try {
      return localStorage.getItem(THEME_KEY) || "light";
    } catch {
      return "light";
    }
  })();
  applyTheme(savedTheme);
  applyFontSize(fontSize);
  saveLangMode(langMode);
  updateCountsUI();

  const cacheBust = Math.floor(Date.now() / 300000);
  fetch(`./data/newspaper.json?t=${cacheBust}`)
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((data) => {
      if (els.editionBadge) {
        if (data?.is_sample) {
          els.editionBadge.textContent = "样例版 · SAMPLE";
          els.editionBadge.classList.remove("np-live-pill");
        } else {
          const ts = String(data?.generated_at || "");
          const match = ts.match(/\d{4}-(\d{2}-\d{2})T(\d{2}:\d{2})/);
          els.editionBadge.textContent = match ? `LIVE · ${match[1]} ${match[2]}` : "LIVE";
          els.editionBadge.classList.add("np-live-pill");
        }
      }
      editions = Array.isArray(data?.editions) ? data.editions : [];
      if (editions.length === 0) throw new Error("暂无版次数据");
      activeEditionId = editions[0].id;
      if (els.editionSelect) {
        els.editionSelect.innerHTML = editions
          .map((ed) => `<option value="${escapeHtml(ed.id)}">${escapeHtml(ed.label || ed.id)}</option>`)
          .join("");
      }
      render();
      loadPrivateWeatherEar();
      hydrateFromCloud();
    })
    .catch((err) => {
      if (els.paper) {
        els.paper.innerHTML = `<div class="np-loading">加载版面失败：${escapeHtml(err.message)}</div>`;
      }
    });
}

initNewspaper();
