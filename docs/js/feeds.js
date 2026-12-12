import { isGitHubConnected, loadGitHubConfig, triggerWorkflow } from "./github_api.js";

const FEED_PREFS_KEY = "daily_hub_feed_prefs_v1";

const CATEGORY_LABELS = [
  { id: "all", label: "全部" },
  { id: "rss", label: "RSS 精选" },
  { id: "podcast", label: "🎙️ 播客" },
  { id: "github", label: "GitHub Trending" },
  { id: "hn", label: "Hacker News" },
  { id: "v2ex", label: "V2EX" },
  { id: "reddit", label: "Reddit" },
  { id: "unread", label: "未读" },
  { id: "saved", label: "收藏" }
];

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTimeShort(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return iso;
  }
}

export function createFeedsModule({ onPrefsChange, showToast, onOpenSettings }) {
  let feedData = { updated_at: "", is_seed: true, total_items: 0, sources_status: [], items: [] };
  let activeCategory = "all";
  let searchQuery = "";
  let prefs = loadLocalPrefs();

  const els = {
    categories: document.getElementById("feed-categories"),
    search: document.getElementById("feed-search"),
    markAllRead: document.getElementById("btn-mark-all-read"),
    triggerBtn: document.getElementById("btn-trigger-feeds"),
    seedBanner: document.getElementById("feed-seed-banner"),
    podcastHint: document.getElementById("podcast-manage-hint"),
    sourcesStrip: document.getElementById("feed-sources-strip"),
    list: document.getElementById("feed-list"),
    overviewList: document.getElementById("overview-feeds-list"),
    overviewMeta: document.getElementById("overview-feeds-meta"),
    pillFeeds: document.getElementById("pill-feeds"),
    playerBar: document.getElementById("podcast-player-bar"),
    playerShow: document.getElementById("player-show"),
    playerTitle: document.getElementById("player-title"),
    playerAudio: document.getElementById("podcast-audio"),
    playerSpeedBtn: document.getElementById("btn-player-speed"),
    playerCloseBtn: document.getElementById("btn-player-close")
  };
  const PLAYBACK_SPEEDS = [1.0, 1.25, 1.5, 2.0];
  let speedIdx = 0;

  function loadLocalPrefs() {
    try {
      const raw = localStorage.getItem(FEED_PREFS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        readIds: Array.isArray(parsed.readIds) ? parsed.readIds : [],
        savedIds: Array.isArray(parsed.savedIds) ? parsed.savedIds : [],
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { readIds: [], savedIds: [], updatedAt: 0 };
    }
  }

  function saveLocalPrefs(notify = true) {
    // Keep bounded history to prevent unbounded localStorage growth
    prefs.readIds = prefs.readIds.slice(-600);
    prefs.savedIds = prefs.savedIds.slice(-300);
    localStorage.setItem(FEED_PREFS_KEY, JSON.stringify(prefs));
    if (notify && typeof onPrefsChange === "function") {
      onPrefsChange();
    }
  }

  function getPrefs() {
    return prefs;
  }

  function applyRemotePrefs(remotePrefs) {
    if (!remotePrefs) return;
    prefs = {
      readIds: Array.isArray(remotePrefs.readIds) ? remotePrefs.readIds : [],
      savedIds: Array.isArray(remotePrefs.savedIds) ? remotePrefs.savedIds : [],
      updatedAt: Number(remotePrefs.updatedAt || Date.now())
    };
    saveLocalPrefs(false);
    render();
  }

  function toggleRead(id) {
    const idx = prefs.readIds.indexOf(id);
    if (idx >= 0) {
      prefs.readIds.splice(idx, 1);
    } else {
      prefs.readIds.push(id);
    }
    prefs.updatedAt = Date.now();
    saveLocalPrefs(true);
    render();
  }

  function markRead(id) {
    if (!prefs.readIds.includes(id)) {
      prefs.readIds.push(id);
      prefs.updatedAt = Date.now();
      saveLocalPrefs(true);
      render();
    }
  }

  function toggleSaved(id) {
    const idx = prefs.savedIds.indexOf(id);
    if (idx >= 0) {
      prefs.savedIds.splice(idx, 1);
    } else {
      prefs.savedIds.push(id);
    }
    prefs.updatedAt = Date.now();
    saveLocalPrefs(true);
    render();
  }

  function getFilteredItems() {
    const readSet = new Set(prefs.readIds);
    const savedSet = new Set(prefs.savedIds);
    const q = searchQuery.trim().toLowerCase();

    return (feedData.items || []).filter((item) => {
      if (activeCategory === "unread" && readSet.has(item.id)) return false;
      if (activeCategory === "saved" && !savedSet.has(item.id)) return false;
      if (
        !["all", "unread", "saved"].includes(activeCategory) &&
        item.category !== activeCategory
      ) {
        return false;
      }
      if (!q) return true;
      const haystack = `${item.title} ${item.summary} ${item.source_name} ${item.tag}`.toLowerCase();
      return haystack.includes(q);
    });
  }

  function renderCategories() {
    const readSet = new Set(prefs.readIds);
    const savedSet = new Set(prefs.savedIds);
    const items = feedData.items || [];

    els.categories.innerHTML = CATEGORY_LABELS.map((cat) => {
      let count = 0;
      if (cat.id === "all") count = items.length;
      else if (cat.id === "unread") count = items.filter((i) => !readSet.has(i.id)).length;
      else if (cat.id === "saved") count = items.filter((i) => savedSet.has(i.id)).length;
      else count = items.filter((i) => i.category === cat.id).length;

      const activeClass = activeCategory === cat.id ? "active" : "";
      return `<button class="chip ${activeClass}" data-cat="${cat.id}" type="button">${cat.label} (${count})</button>`;
    }).join("");
  }

  function renderSourcesStrip() {
    const statuses = feedData.sources_status || [];
    els.sourcesStrip.innerHTML = statuses
      .map((s) => {
        const cls = s.ok ? "source-dot-pill" : "source-dot-pill fail";
        const label = s.ok ? `${s.name} · ${s.count}` : `${s.name} · 失败`;
        const title = s.ok ? "抓取正常" : `错误: ${s.error || "未知"}`;
        return `<span class="${cls}" title="${escapeHtml(title)}">${escapeHtml(label)}</span>`;
      })
      .join("");
  }

  function renderItemCard(item, compact = false) {
    const isRead = prefs.readIds.includes(item.id);
    const isSaved = prefs.savedIds.includes(item.id);
    const badgeHtml = item.meta_badge
      ? `<span>· ${escapeHtml(item.meta_badge)}</span>`
      : "";
    const discussionHtml =
      item.discussion_url && item.discussion_url !== item.url
        ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(item.discussion_url)}" target="_blank" rel="noopener noreferrer">讨论</a>`
        : "";
    const playHtml = item.audio_url
      ? `<button class="btn btn-secondary btn-sm" data-action="play" data-id="${escapeHtml(item.id)}" type="button">▶ 收听</button>`
      : "";

    return `
      <article class="feed-item ${isRead ? "is-read" : ""}" data-id="${escapeHtml(item.id)}">
        <div class="feed-item-top">
          <div class="feed-meta">
            <span class="feed-source-tag">${escapeHtml(item.source_name)}</span>
            <span>${escapeHtml(item.tag || "")}</span>
            <span>${formatTimeShort(item.published_at)}</span>
            ${badgeHtml}
          </div>
          <div class="feed-actions">
            ${playHtml}
            ${discussionHtml}
            <button class="btn btn-ghost btn-sm" data-action="save" data-id="${escapeHtml(item.id)}" type="button">${isSaved ? "★ 已收藏" : "☆ 收藏"}</button>
            <button class="btn btn-ghost btn-sm" data-action="read" data-id="${escapeHtml(item.id)}" type="button">${isRead ? "标未读" : "已读"}</button>
          </div>
        </div>
        <a class="feed-title" data-action="open" data-id="${escapeHtml(item.id)}" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>
        ${compact ? "" : `<p class="feed-summary">${escapeHtml(item.summary || "")}</p>`}
      </article>
    `;
  }

  function render() {
    renderCategories();
    renderSourcesStrip();

    els.seedBanner.classList.toggle("hidden", !feedData.is_seed);

    if (els.podcastHint) {
      if (activeCategory === "podcast") {
        const cfg = loadGitHubConfig();
        const editUrl =
          cfg.owner && cfg.repo
            ? `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/edit/${encodeURIComponent(cfg.branch || "main")}/config/feeds.json`
            : "";
        const linkHtml = editUrl
          ? ` · <a href="${escapeHtml(editUrl)}" target="_blank" rel="noopener noreferrer">在 GitHub 编辑播客源 (config/feeds.json) ↗</a>`
          : "";
        els.podcastHint.innerHTML = `🎙️ 支持在线播放 RSS 音频与倍速切换，切换页面时播放器会在底部持续播放。${linkHtml}`;
        els.podcastHint.classList.remove("hidden");
      } else {
        els.podcastHint.classList.add("hidden");
      }
    }

    const timeLabel = formatTimeShort(feedData.updated_at);
    const readSet = new Set(prefs.readIds);
    const unreadCount = (feedData.items || []).filter((i) => !readSet.has(i.id)).length;
    els.pillFeeds.textContent = feedData.is_seed
      ? `信息流：示例 (${unreadCount} 未读)`
      : `信息流：${timeLabel} (${unreadCount} 未读)`;
    els.pillFeeds.className = `status-pill ${feedData.is_seed ? "warn" : "ok"}`;

    const filtered = getFilteredItems();
    if (filtered.length === 0) {
      els.list.innerHTML = `<p class="muted-text">当前筛选条件下暂无内容。</p>`;
    } else {
      els.list.innerHTML = filtered.map((item) => renderItemCard(item, false)).join("");
    }

    // Overview preview (top 6 unread or latest)
    const unreadItems = (feedData.items || []).filter((i) => !readSet.has(i.id));
    const previewItems = (unreadItems.length ? unreadItems : feedData.items || []).slice(0, 6);
    els.overviewMeta.textContent = `未读 ${unreadCount} 篇 · 更新于 ${timeLabel || "刚刚"}`;
    els.overviewList.innerHTML = previewItems.length
      ? previewItems.map((item) => renderItemCard(item, true)).join("")
      : `<p class="muted-text">暂无信息流内容。</p>`;
  }

  async function load() {
    try {
      const resp = await fetch(`data/feeds.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      feedData = await resp.json();
      render();
    } catch (err) {
      els.pillFeeds.textContent = "信息流：加载失败";
      els.pillFeeds.className = "status-pill err";
      els.list.innerHTML = `<p class="muted-text">加载 feeds.json 失败：${escapeHtml(err.message)}</p>`;
    }
  }

  function playEpisode(id) {
    const item = (feedData.items || []).find((i) => i.id === id);
    if (!item || !item.audio_url || !els.playerAudio) return;

    els.playerShow.textContent = item.source_name || "播客";
    els.playerTitle.textContent = item.title || "正在播放";
    els.playerBar.classList.remove("hidden");
    if (els.playerAudio.src !== item.audio_url) {
      els.playerAudio.src = item.audio_url;
    }
    els.playerAudio.playbackRate = PLAYBACK_SPEEDS[speedIdx];
    els.playerAudio.play().catch(() => {
      showToast("浏览器阻止了自动播放，请点击底部播放器的 ▶ 按钮开始收听");
    });
    markRead(id);
  }

  function handleListClick(e) {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    if (!id) return;

    if (action === "play") playEpisode(id);
    else if (action === "read") toggleRead(id);
    else if (action === "save") toggleSaved(id);
    else if (action === "open") markRead(id);
  }

  els.playerSpeedBtn?.addEventListener("click", () => {
    speedIdx = (speedIdx + 1) % PLAYBACK_SPEEDS.length;
    const rate = PLAYBACK_SPEEDS[speedIdx];
    if (els.playerAudio) els.playerAudio.playbackRate = rate;
    els.playerSpeedBtn.textContent = `${rate.toFixed(rate % 1 === 0 ? 1 : 2).replace(/0$/, "")}x`;
  });

  els.playerCloseBtn?.addEventListener("click", () => {
    els.playerAudio?.pause();
    els.playerBar?.classList.add("hidden");
  });

  els.categories.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-cat]");
    if (!chip) return;
    activeCategory = chip.dataset.cat;
    render();
  });

  els.search.addEventListener("input", () => {
    searchQuery = els.search.value;
    render();
  });

  els.markAllRead.addEventListener("click", () => {
    const visible = getFilteredItems();
    for (const item of visible) {
      if (!prefs.readIds.includes(item.id)) {
        prefs.readIds.push(item.id);
      }
    }
    prefs.updatedAt = Date.now();
    saveLocalPrefs(true);
    render();
    showToast(`已将当前 ${visible.length} 条内容标为已读`);
  });

  els.triggerBtn.addEventListener("click", async () => {
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」中配置仓库与 Token", true);
      onOpenSettings?.();
      return;
    }
    els.triggerBtn.disabled = true;
    try {
      await triggerWorkflow("fetch-feeds.yml");
      showToast("已触发 GitHub Actions 抓取信息流，约 30~60 秒后刷新页面即可看到最新内容");
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.triggerBtn.disabled = false;
    }
  });

  els.list.addEventListener("click", handleListClick);
  els.overviewList.addEventListener("click", handleListClick);

  return {
    load,
    render,
    getPrefs,
    applyRemotePrefs,
    focusSearch: () => els.search?.focus()
  };
}
