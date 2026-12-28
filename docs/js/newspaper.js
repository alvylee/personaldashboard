const THEME_KEY = "daily_hub_theme_v1";
const LANG_KEY = "daily_hub_np_lang_v1";
const CLIPS_KEY = "daily_hub_np_clips_v1";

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

function cardClasses(item, forceOriginal = false) {
  const cls = [];
  if (!item?.image_url) cls.push("np-card-no-photo");
  const isSingleLang =
    forceOriginal ||
    item?.lang === "zh" ||
    String(item?.title || "").trim() === String(item?.title_zh || "").trim();
  if (isSingleLang) cls.push("np-card-single-lang");
  return cls.join(" ");
}

function renderHeadlineBlock(item, langMode = "bilingual", tag = "h3") {
  const orig = String(item?.title || "").trim();
  const zh = String(item?.title_zh || orig).trim();
  const isNativeZh = item?.lang === "zh" || orig === zh;

  if (isNativeZh || langMode === "original") {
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

  if (isNativeZh || langMode === "original") {
    return `<p class="np-sum-primary">${escapeHtml(orig)}</p>`;
  }
  if (langMode === "zh") {
    return `<p class="np-sum-primary">${escapeHtml(zh)}</p><p class="np-sum-secondary">${escapeHtml(orig)}</p>`;
  }
  return `<p class="np-sum-primary">${escapeHtml(orig)}</p><p class="np-sum-secondary">${escapeHtml(zh)}</p>`;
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
    langGroup: document.getElementById("np-lang-group"),
    clippingsBtn: document.getElementById("btn-np-clippings"),
    clipCount: document.getElementById("np-clip-count"),
    printBtn: document.getElementById("btn-np-print"),
    earLeft: document.getElementById("np-ear-left"),
    dateCenter: document.getElementById("np-date-center"),
    earRight: document.getElementById("np-ear-right"),
    sectionNav: document.getElementById("np-section-nav"),
    paper: document.getElementById("np-paper"),
    readerModal: document.getElementById("np-reader-modal"),
    readerKicker: document.getElementById("np-reader-kicker"),
    readerBody: document.getElementById("np-reader-body"),
    readerClose: document.getElementById("btn-np-close-reader"),
    toggleClipBtn: document.getElementById("btn-np-toggle-clip"),
    readerExtLink: document.getElementById("np-reader-ext-link"),
    clipsModal: document.getElementById("np-clippings-modal"),
    clipsList: document.getElementById("np-clippings-list"),
    clipsClose: document.getElementById("btn-np-close-clips"),
    clipsDone: document.getElementById("btn-np-clips-done"),
    toastContainer: document.getElementById("np-toast-container")
  };

  let editions = [];
  let activeEditionId = "";
  let activeSection = "all";
  let langMode = loadLangMode();
  let clips = loadClips();
  let activeArticle = null;
  let storyMap = new Map();

  function showToast(msg) {
    if (!els.toastContainer) return;
    const node = document.createElement("div");
    node.className = "np-toast";
    node.textContent = msg;
    els.toastContainer.appendChild(node);
    setTimeout(() => node.remove(), 2600);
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

  function loadClips() {
    try {
      const raw = localStorage.getItem(CLIPS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveClips() {
    try {
      localStorage.setItem(CLIPS_KEY, JSON.stringify(clips));
    } catch {
      // ignore
    }
    if (els.clipCount) els.clipCount.textContent = String(clips.length);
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
    for (const item of collectStoriesBySection(edition, "all")) {
      if (item && item.id) storyMap.set(item.id, item);
    }
    for (const clip of clips) {
      if (clip && clip.id && !storyMap.has(clip.id)) storyMap.set(clip.id, clip);
    }
  }

  function renderMetaLine(item) {
    return `
      <div class="np-meta-line">
        ${item.region ? `<span class="np-region-tag">${escapeHtml(item.region)}</span>` : ""}
        <span>${escapeHtml(item.source || "")}</span>
        ${item.published_label ? `<span>· ${escapeHtml(item.published_label)}</span>` : ""}
      </div>
    `;
  }

  function renderVocabPills(vocab) {
    if (!Array.isArray(vocab) || vocab.length === 0) return "";
    return `
      <div class="np-vocab-row">
        ${vocab
          .map((v) => `<span class="np-vocab-pill"><strong>${escapeHtml(v.fr)}</strong><span>${escapeHtml(v.zh)}</span></span>`)
          .join("")}
      </div>
    `;
  }

  function renderFrontPage(edition) {
    const wireHtml = (edition.world_wire || [])
      .slice(0, 6)
      .map(
        (item) => `
        <article class="np-wire-item np-story-clickable" data-story-id="${escapeHtml(item.id)}">
          ${renderHeadlineBlock(item, langMode, "h3")}
          ${renderMetaLine(item)}
        </article>
      `
      )
      .join("");

    const lead = edition.lead;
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

    const subLeadsHtml = (edition.sub_leads || [])
      .map(
        (item) => `
        <article class="np-sublead-card ${cardClasses(item, langMode === "original")} np-story-clickable" data-story-id="${escapeHtml(item.id)}" data-lang="${escapeHtml(item.lang || "en")}">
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
      .map(
        (item) => `
        <article class="np-analysis-item np-story-clickable" data-story-id="${escapeHtml(item.id)}">
          ${item.kicker ? `<span class="np-kicker">${escapeHtml(item.kicker)}</span>` : ""}
          ${renderHeadlineBlock(item, langMode, "h3")}
          ${renderSummaryBlock(item, langMode)}
          ${renderMetaLine(item)}
        </article>
      `
      )
      .join("");

    const desksHtml = DESK_META.map((desk) => {
      const items = edition.desks?.[desk.key] || [];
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
              <article class="np-desk-card ${cardClasses(item, langMode === "original")} np-story-clickable" data-story-id="${escapeHtml(item.id)}" data-lang="${escapeHtml(item.lang || "en")}">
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

    const frItems = edition.french_kiosque || [];
    const frenchHtml = frItems.length
      ? `
        <section class="np-french-band" data-desk-band="french">
          <div class="np-desk-band-header">
            <h2 class="np-desk-band-title">🇫🇷 Le Kiosque Français · 法语报刊亭</h2>
            <span class="np-desk-band-sub">Édition originale · 法国与加拿大原版法语 · Le Monde · Le Figaro · Radio-Canada · La Presse · Le Devoir</span>
          </div>
          <div class="np-desk-grid-3">
            ${frItems
              .map(
                (item) => `
              <article class="np-desk-card ${cardClasses(item, true)} np-story-clickable" data-story-id="${escapeHtml(item.id)}" data-lang="fr">
                ${renderStoryPhotoHtml(item, "original", "card")}
                <span class="np-kicker np-kicker-fr">${escapeHtml(item.region || "FR")} · ${escapeHtml(item.source)}</span>
                ${renderHeadlineBlock(item, "original", "h3")}
                ${renderSummaryBlock(item, "original")}
                ${renderVocabPills(item.vocab)}
                ${renderMetaLine(item)}
              </article>
            `
              )
              .join("")}
          </div>
        </section>
      `
      : "";

    const subLeadCount = (edition.sub_leads || []).length;
    const subLeadGridClass = subLeadCount === 2 ? "np-subleads-grid np-subleads-cols-2" : "np-subleads-grid";

    return `
      <section class="np-front-grid">
        <aside class="np-col-wire">
          <h2 class="np-col-heading"><span>🌍 全球电讯 · World Wire</span></h2>
          ${wireHtml}
        </aside>

        <section class="np-col-lead">
          ${
            lead
              ? `
            <article class="np-lead-story ${langMode === "zh" ? "" : "has-dropcap"} np-story-clickable" data-story-id="${escapeHtml(lead.id)}">
              <div class="np-lead-art">${leadArtHtml}</div>
              ${leadCap ? `<p class="np-lead-caption">${escapeHtml(leadCap)}</p>` : ""}
              <span class="np-kicker">${escapeHtml(lead.kicker || "WORLD LEAD")}</span>
              ${renderHeadlineBlock(lead, langMode, "h2")}
              ${renderSummaryBlock(lead, langMode)}
              ${perspHtml}
              ${renderMetaLine(lead)}
            </article>
          `
              : ""
          }
        </section>

        <aside class="np-col-side">
          <div class="np-briefing-box">
            <h2 class="np-col-heading"><span>⚡ 三分钟简报 · Briefing</span></h2>
            <ul class="np-brief-list">${briefingHtml}</ul>
          </div>
          <h2 class="np-col-heading"><span>✍️ 深度与评论 · Analysis</span></h2>
          ${analysisHtml}
        </aside>
      </section>
      ${subLeadsHtml ? `<section class="np-subleads-band"><div class="${subLeadGridClass}">${subLeadsHtml}</div></section>` : ""}
      ${desksHtml}
      ${frenchHtml}
    `;
  }

  function renderFilteredSection(edition, sectionKey) {
    const items = collectStoriesBySection(edition, sectionKey);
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
              <article class="np-brief-card np-story-clickable" data-story-id="${escapeHtml(item.id)}">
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
        <div class="np-desk-grid-3" style="row-gap:22px;">
          ${richItems
            .map(
              (item) => `
            <article class="np-desk-card ${cardClasses(item, isFr || langMode === "original")} np-story-clickable" data-story-id="${escapeHtml(item.id)}" data-lang="${escapeHtml(isFr ? "fr" : item.lang || "en")}">
              ${renderStoryPhotoHtml(item, isFr ? "original" : langMode, "card")}
              ${item.kicker ? `<span class="np-kicker ${isFr ? "np-kicker-fr" : ""}">${escapeHtml(item.kicker)}</span>` : ""}
              ${renderHeadlineBlock(item, isFr ? "original" : langMode, "h3")}
              ${renderSummaryBlock(item, isFr ? "original" : langMode)}
              ${isFr ? renderVocabPills(item.vocab) : ""}
              ${renderMetaLine(item)}
            </article>
          `
            )
            .join("")}
        </div>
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
    }
  }

  function openReader(articleId) {
    const item = storyMap.get(articleId);
    if (!item || !els.readerModal) return;
    activeArticle = item;
    if (els.readerKicker) {
      els.readerKicker.textContent = item.kicker || `${item.region || "GLOBAL"} · ${item.source || ""}`;
      els.readerKicker.className = `np-kicker ${item.section === "french" ? "np-kicker-fr" : ""}`;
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
            <h4>🇫🇷 核心新闻词汇 · TCF Canada 积累</h4>
            ${renderVocabPills(item.vocab)}
          </div>
        `
        : "";

    const isFrenchItem = item.section === "french" || item.lang === "fr";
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
        <div style="margin-top:14px;">${renderSummaryBlock(item, "original")}</div>
        ${vocabHtml}
        ${frZhToggleHtml}
        ${perspHtml}
      `
        : `
        ${renderHeadlineBlock(item, langMode, "h2")}
        ${renderMetaLine(item)}
        ${renderStoryPhotoHtml(item, langMode, "reader")}
        <div style="margin-top:14px;">${renderSummaryBlock(item, "bilingual")}</div>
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
    els.readerModal.classList.remove("hidden");
  }

  function renderClippingsModal() {
    if (!els.clipsList) return;
    if (clips.length === 0) {
      els.clipsList.innerHTML = `<p class="np-sum-secondary" style="margin:0;">还没有收藏任何剪报。点击任意新闻卡片后点「📌 收藏剪报」即可保存。</p>`;
      return;
    }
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
    if (e.target.closest("a")) return;
    const card = e.target.closest("[data-story-id]");
    if (!card) return;
    openReader(card.dataset.storyId);
  });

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
    renderClippingsModal();
    els.clipsModal?.classList.remove("hidden");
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
      renderClippingsModal();
      return;
    }
    const open = e.target.closest("[data-clip-open]");
    if (open) {
      els.clipsModal?.classList.add("hidden");
      openReader(open.dataset.clipOpen);
    }
  });

  els.printBtn?.addEventListener("click", () => window.print());

  els.themeBtn?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    applyTheme(cur === "dark" ? "light" : "dark");
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      els.readerModal?.classList.add("hidden");
      els.clipsModal?.classList.add("hidden");
    }
  });

  // Boot
  const savedTheme = (() => {
    try {
      return localStorage.getItem(THEME_KEY) || "light";
    } catch {
      return "light";
    }
  })();
  applyTheme(savedTheme);
  saveLangMode(langMode);
  saveClips();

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
          els.editionBadge.textContent = match ? `LIVE · 更新于 ${match[1]} ${match[2]}` : "每日自动发刊 · LIVE";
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
    })
    .catch((err) => {
      if (els.paper) {
        els.paper.innerHTML = `<div class="np-loading">加载样例版面失败：${escapeHtml(err.message)}</div>`;
      }
    });
}

initNewspaper();
