import { isGitHubConnected, triggerWorkflow } from "./github_api.js";

const FEED_PREFS_KEY = "daily_hub_feed_prefs_v1";

const OVERVIEW_PRIORITY_SOURCES = [
  "sspai",
  "ifanr",
  "solidot",
  "v2ex_hot",
  "ruanyifeng",
  "simonwillison",
  "hacker_news",
  "hn_best"
];
const OVERVIEW_LOW_PRIORITY_SOURCES = new Set([
  "lobsters",
  "reddit_programming",
  "reddit_localllama"
]);

function pickMixedOverviewItems(articleItems, readSet, limit = 8) {
  const nonGithub = articleItems.filter((item) => item.category !== "github");
  if (nonGithub.length === 0) return [];

  const unread = nonGithub.filter((item) => !readSet.has(item.id));
  const read = nonGithub.filter((item) => readSet.has(item.id));
  const candidatePool = unread.length >= limit ? unread : [...unread, ...read];

  const buckets = new Map();
  for (const item of candidatePool) {
    const key = item.source_id || item.source_name || "other";
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }

  const allKeys = Array.from(buckets.keys());
  const highKeys = OVERVIEW_PRIORITY_SOURCES.filter((k) => buckets.has(k));
  const midKeys = allKeys.filter(
    (k) => !OVERVIEW_PRIORITY_SOURCES.includes(k) && !OVERVIEW_LOW_PRIORITY_SOURCES.has(k)
  );
  const lowKeys = allKeys.filter((k) => OVERVIEW_LOW_PRIORITY_SOURCES.has(k));
  const orderedKeys = [...highKeys, ...midKeys, ...lowKeys];

  const picked = [];
  while (picked.length < limit) {
    let addedInRound = false;
    for (const key of orderedKeys) {
      const queue = buckets.get(key);
      if (queue && queue.length > 0) {
        picked.push(queue.shift());
        addedInRound = true;
        if (picked.length >= limit) break;
      }
    }
    if (!addedInRound) break;
  }
  return picked;
}

const CATEGORY_LABELS = [
  { id: "all", label: "全部" },
  { id: "rss", label: "RSS 精选" },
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

export function createFeedsModule({ onPrefsChange, showToast, onOpenSettings, onDataLoaded }) {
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
    sourcesStrip: document.getElementById("feed-sources-strip"),
    list: document.getElementById("feed-list"),
    overviewList: document.getElementById("overview-feeds-list"),
    overviewMeta: document.getElementById("overview-feeds-meta"),
    pillFeeds: document.getElementById("pill-feeds")
  };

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

  function getArticleItems() {
    return (feedData.items || []).filter((item) => item.category !== "podcast");
  }

  function getFilteredItems() {
    const readSet = new Set(prefs.readIds);
    const savedSet = new Set(prefs.savedIds);
    const q = searchQuery.trim().toLowerCase();

    return getArticleItems().filter((item) => {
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
    const items = getArticleItems();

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
    const statuses = (feedData.sources_status || []).filter((s) => s.category !== "podcast");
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

    const articleItems = getArticleItems();
    const timeLabel = formatTimeShort(feedData.updated_at);
    const readSet = new Set(prefs.readIds);
    const unreadCount = articleItems.filter((i) => !readSet.has(i.id)).length;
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

    // Overview preview (8 balanced mixed items, excluding GitHub Trending)
    const previewItems = pickMixedOverviewItems(articleItems, readSet, 8);
    els.overviewMeta.textContent = `多源混合精选（不含 GitHub 热榜）· 未读 ${unreadCount} 篇 · 更新于 ${timeLabel || "刚刚"}`;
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
      onDataLoaded?.(feedData);
    } catch (err) {
      els.pillFeeds.textContent = "信息流：加载失败";
      els.pillFeeds.className = "status-pill err";
      els.list.innerHTML = `<p class="muted-text">加载 feeds.json 失败：${escapeHtml(err.message)}</p>`;
    }
  }

  function handleListClick(e) {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    if (!id) return;

    if (action === "read") toggleRead(id);
    else if (action === "save") toggleSaved(id);
    else if (action === "open") markRead(id);
  }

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
