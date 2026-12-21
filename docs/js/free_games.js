import {
  isGitHubConnected,
  listWorkflowRuns,
  triggerWorkflow
} from "./github_api.js?v=44";

const GAMES_STORAGE_KEY = "daily_hub_games_v1";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDeadline(iso) {
  if (!iso) return { label: "限时免费", urgent: false };
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return { label: "限时免费", urgent: false };
  const diffMs = target - Date.now();
  if (diffMs <= 0) return { label: "即将结束", urgent: true };
  const hours = Math.floor(diffMs / 3600000);
  if (hours < 24) {
    return { label: `剩 ${Math.max(1, hours)} 小时`, urgent: true };
  }
  const days = Math.floor(hours / 24);
  if (days <= 7) {
    const mm = String(new Date(iso).getMonth() + 1).padStart(2, "0");
    const dd = String(new Date(iso).getDate()).padStart(2, "0");
    return { label: `剩 ${days} 天（${mm}-${dd} 截止）`, urgent: false };
  }
  const d = new Date(iso);
  return {
    label: `截止 ${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    urgent: false
  };
}

function formatStart(iso) {
  if (!iso) return "即将开启";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "即将开启";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi} 开启`;
}

function formatGeneratedTime(iso) {
  if (!iso) return "尚未抓取";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function createFreeGamesModule({ showToast, onPrefsChange, onOpenSettings, onSwitchToGames }) {
  let payload = { generated_at: "", is_seed: true, counts: { active: 0, upcoming: 0, total: 0 }, sources: [], items: [] };
  let activeFilter = "active";
  let searchQuery = "";
  let prefs = loadLocalPrefs();

  const els = {
    pill: document.getElementById("pill-games"),
    overviewList: document.getElementById("overview-games-list"),
    overviewMeta: document.getElementById("overview-games-meta"),
    filterChips: document.getElementById("games-filter-chips"),
    searchInput: document.getElementById("games-search"),
    notifyBtn: document.getElementById("btn-games-notify"),
    triggerBtn: document.getElementById("btn-trigger-games"),
    statusBanner: document.getElementById("games-refresh-status"),
    sourcesStrip: document.getElementById("games-sources-strip"),
    list: document.getElementById("games-list")
  };

  function loadLocalPrefs() {
    try {
      const raw = localStorage.getItem(GAMES_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        claimedIds: Array.isArray(parsed.claimedIds) ? parsed.claimedIds.slice(-300) : [],
        notifiedIds: Array.isArray(parsed.notifiedIds) ? parsed.notifiedIds.slice(-300) : [],
        browserNotify: parsed.browserNotify === true,
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { claimedIds: [], notifiedIds: [], browserNotify: false, updatedAt: 0 };
    }
  }

  function savePrefs(notifySync = true) {
    prefs.claimedIds = Array.from(new Set(prefs.claimedIds)).slice(-300);
    prefs.notifiedIds = Array.from(new Set(prefs.notifiedIds)).slice(-300);
    try {
      localStorage.setItem(GAMES_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
    if (notifySync && typeof onPrefsChange === "function") {
      onPrefsChange();
    }
  }

  function getPrefs() {
    return prefs;
  }

  function applyRemotePrefs(remote) {
    if (!remote || typeof remote !== "object") return;
    prefs = {
      claimedIds: Array.isArray(remote.claimedIds) ? remote.claimedIds.slice(-300) : [],
      notifiedIds: Array.isArray(remote.notifiedIds) ? remote.notifiedIds.slice(-300) : [],
      browserNotify: remote.browserNotify === true,
      updatedAt: Number(remote.updatedAt || Date.now())
    };
    savePrefs(false);
    renderAll();
  }

  function toggleClaimed(id) {
    if (!id) return;
    const idx = prefs.claimedIds.indexOf(id);
    if (idx >= 0) {
      prefs.claimedIds.splice(idx, 1);
      showToast("已取消已领标记");
    } else {
      prefs.claimedIds.push(id);
      showToast("✓ 已标记为已领取");
    }
    prefs.updatedAt = Date.now();
    savePrefs(true);
    renderAll();
  }

  function checkAndNotifyNewGames() {
    if (!prefs.browserNotify || !("Notification" in window) || Notification.permission !== "granted") {
      return;
    }
    const claimedSet = new Set(prefs.claimedIds);
    const notifiedSet = new Set(prefs.notifiedIds);
    const fresh = (payload.items || []).filter(
      (g) => g.status === "active" && !claimedSet.has(g.id) && !notifiedSet.has(g.id)
    );
    if (fresh.length === 0) return;

    const preview = fresh
      .slice(0, 3)
      .map((g) => `[${g.platform_label}] ${g.title}`)
      .join("、");
    const extra = fresh.length > 3 ? ` 等 ${fresh.length} 款` : "";
    try {
      const n = new Notification(`🎁 发现 ${fresh.length} 款新免费游戏`, {
        body: `${preview}${extra}`,
        icon: "icons/icon.svg"
      });
      n.onclick = () => {
        window.focus();
        onSwitchToGames?.();
      };
    } catch {
      // ignore Notification errors on unsupported contexts
    }
    prefs.notifiedIds.push(...fresh.map((g) => g.id));
    prefs.updatedAt = Date.now();
    savePrefs(true);
  }

  function renderNotifyButton() {
    if (!els.notifyBtn) return;
    const supported = "Notification" in window;
    if (!supported) {
      els.notifyBtn.textContent = "🔔 不支持弹窗";
      els.notifyBtn.disabled = true;
      return;
    }
    const enabled = prefs.browserNotify && Notification.permission === "granted";
    els.notifyBtn.textContent = enabled ? "🔔 通知已开启" : "🔕 开启新游戏通知";
    els.notifyBtn.classList.toggle("btn-secondary", enabled);
    els.notifyBtn.classList.toggle("btn-ghost", !enabled);
  }

  function renderHeaderPill() {
    if (!els.pill) return;
    const items = payload.items || [];
    const claimedSet = new Set(prefs.claimedIds);
    const activeItems = items.filter((g) => g.status === "active");
    const unclaimedCount = activeItems.filter((g) => !claimedSet.has(g.id)).length;
    els.pill.classList.remove("ok", "warn", "err");
    if (activeItems.length === 0) {
      els.pill.textContent = "🎁 喜加一：暂无";
    } else if (unclaimedCount > 0) {
      els.pill.textContent = `🎁 喜加一：${unclaimedCount} 款可领`;
      els.pill.classList.add("ok");
    } else {
      els.pill.textContent = "🎁 喜加一：已全领";
    }
  }

  function renderOverviewCard() {
    if (!els.overviewList) return;
    const items = payload.items || [];
    const claimedSet = new Set(prefs.claimedIds);
    const activeUnclaimed = items.filter((g) => g.status === "active" && !claimedSet.has(g.id));
    const display = activeUnclaimed.length > 0
      ? activeUnclaimed.slice(0, 4)
      : items.filter((g) => g.status === "upcoming").slice(0, 3);

    if (els.overviewMeta) {
      const updated = formatGeneratedTime(payload.generated_at);
      els.overviewMeta.textContent =
        activeUnclaimed.length > 0
          ? `${activeUnclaimed.length} 款未领 · ${updated} 更新`
          : `当前已全部标记领取 · ${updated} 更新`;
    }

    if (display.length === 0) {
      els.overviewList.innerHTML = `<p class="muted-text" style="margin:0;">当前暂无限时免费游戏，GitHub Actions 每 4 小时自动搜索更新。</p>`;
      return;
    }

    els.overviewList.innerHTML = display
      .map((g) => {
        const isUpcoming = g.status === "upcoming";
        const timeInfo = isUpcoming ? { label: formatStart(g.start_at), urgent: false } : formatDeadline(g.end_at);
        const priceHtml = g.original_price
          ? `<span class="game-price-orig">${escapeHtml(g.original_price)}</span> → <strong>免费</strong>`
          : `<strong>${isUpcoming ? "即将免费" : "限时免费"}</strong>`;
        return `
          <div class="game-ov-row">
            <span class="game-plat-badge plat-${escapeHtml(g.platform || "other")}">${escapeHtml(g.platform_label || "PC")}</span>
            <div class="game-ov-main">
              <a class="game-ov-title" href="${escapeHtml(g.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(g.title)}</a>
              <div class="game-ov-sub">${priceHtml} · <span class="${timeInfo.urgent ? "game-urgent" : "muted-text"}">${escapeHtml(timeInfo.label)}</span></div>
            </div>
            <div class="game-ov-actions">
              ${
                isUpcoming
                  ? `<span class="badge badge-neutral">预告</span>`
                  : `<a class="btn btn-primary btn-sm" href="${escapeHtml(g.url)}" target="_blank" rel="noopener noreferrer">领取</a>
                     <button class="btn btn-ghost btn-sm" data-game-claim="${escapeHtml(g.id)}" type="button" title="标记已领">✓</button>`
              }
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderChips() {
    if (!els.filterChips) return;
    const items = payload.items || [];
    const claimedSet = new Set(prefs.claimedIds);
    const active = items.filter((g) => g.status === "active");
    const count = (fn) => active.filter(fn).length;

    const chips = [
      { id: "active", label: `全部可领 (${active.length})` },
      { id: "epic", label: `Epic (${count((g) => g.platform === "epic")})` },
      { id: "steam", label: `Steam (${count((g) => g.platform === "steam")})` },
      { id: "gog", label: `GOG (${count((g) => g.platform === "gog")})` },
      { id: "other", label: `其他 (${count((g) => !["epic", "steam", "gog"].includes(g.platform))})` },
      { id: "upcoming", label: `⏳ 即将免费 (${items.filter((g) => g.status === "upcoming").length})` },
      { id: "claimed", label: `✅ 已领取 (${items.filter((g) => claimedSet.has(g.id)).length})` }
    ];

    els.filterChips.innerHTML = chips
      .map(
        (c) =>
          `<button class="chip ${activeFilter === c.id ? "active" : ""}" data-game-filter="${escapeHtml(c.id)}" type="button">${escapeHtml(c.label)}</button>`
      )
      .join("");
  }

  function renderSourcesStrip() {
    if (!els.sourcesStrip) return;
    const sources = payload.sources || [];
    if (sources.length === 0) {
      els.sourcesStrip.innerHTML = "";
      return;
    }
    const pills = sources.map(
      (s) =>
        `<span class="source-dot-pill ${s.status === "ok" ? "" : "fail"}">${
          s.status === "ok" ? "●" : "○"
        } ${escapeHtml(s.name)}（${s.count || 0}）</span>`
    );
    pills.push(
      `<span class="source-dot-pill">更新于 ${escapeHtml(formatGeneratedTime(payload.generated_at))}</span>`
    );
    els.sourcesStrip.innerHTML = pills.join("");
  }

  function renderGrid() {
    if (!els.list) return;
    const items = payload.items || [];
    const claimedSet = new Set(prefs.claimedIds);
    const q = searchQuery.trim().toLowerCase();

    const filtered = items.filter((g) => {
      if (activeFilter === "active" && g.status !== "active") return false;
      if (activeFilter === "upcoming" && g.status !== "upcoming") return false;
      if (activeFilter === "claimed" && !claimedSet.has(g.id)) return false;
      if (["epic", "steam", "gog"].includes(activeFilter) && (g.status !== "active" || g.platform !== activeFilter)) {
        return false;
      }
      if (activeFilter === "other" && (g.status !== "active" || ["epic", "steam", "gog"].includes(g.platform))) {
        return false;
      }
      if (q && !`${g.title} ${g.platform_label} ${g.description} ${g.source}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      els.list.innerHTML = `<div class="notice-banner" style="margin-bottom:0;grid-column:1 / -1;">当前筛选条件下暂无免费游戏，可切换标签或点击右上角「立即搜索刷新」。</div>`;
      return;
    }

    els.list.innerHTML = filtered
      .map((g) => {
        const isClaimed = claimedSet.has(g.id);
        const isUpcoming = g.status === "upcoming";
        const timeInfo = isUpcoming ? { label: formatStart(g.start_at), urgent: false } : formatDeadline(g.end_at);
        const coverHtml = g.image_url
          ? `<img class="game-cover-img" src="${escapeHtml(g.image_url)}" alt="${escapeHtml(g.title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none';" />`
          : `<div class="game-cover-fallback">🎮</div>`;

        return `
          <article class="game-card ${isClaimed ? "is-claimed" : ""}">
            <div class="game-cover-wrap">
              ${coverHtml}
              <span class="game-plat-badge plat-${escapeHtml(g.platform || "other")} game-cover-badge">${escapeHtml(g.platform_label || "PC")}</span>
              ${
                timeInfo.urgent && !isClaimed
                  ? `<span class="game-urgent-pill">${escapeHtml(timeInfo.label)}</span>`
                  : isClaimed
                    ? `<span class="game-claimed-pill">✓ 已领取</span>`
                    : ""
              }
            </div>
            <div class="game-card-body">
              <h3 class="game-card-title">${escapeHtml(g.title)}</h3>
              <div class="game-card-meta">
                ${g.original_price ? `<span class="game-price-orig">${escapeHtml(g.original_price)}</span>` : ""}
                <span class="badge ${isUpcoming ? "badge-neutral" : "badge-success"}">${isUpcoming ? "即将免费" : "免费喜加一"}</span>
                <span class="${timeInfo.urgent ? "game-urgent" : "muted-text"}">${escapeHtml(timeInfo.label)}</span>
              </div>
              <p class="game-card-desc">${escapeHtml(g.description || "限时免费入库，领取后永久保留。")}</p>
              <div class="game-card-actions">
                <a class="btn btn-primary btn-sm" href="${escapeHtml(g.url)}" target="_blank" rel="noopener noreferrer">${isUpcoming ? "查看预告 ↗" : "🎁 前往领取 ↗"}</a>
                ${
                  isUpcoming
                    ? ""
                    : `<button class="btn ${isClaimed ? "btn-secondary" : "btn-ghost"} btn-sm" data-game-claim="${escapeHtml(g.id)}" type="button">${isClaimed ? "取消已领" : "✓ 标记已领"}</button>`
                }
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderAll() {
    renderNotifyButton();
    renderHeaderPill();
    renderOverviewCard();
    renderChips();
    renderSourcesStrip();
    renderGrid();
  }

  async function load() {
    try {
      const resp = await fetch(`data/free_games.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      payload = await resp.json();
    } catch {
      payload = { generated_at: "", is_seed: true, counts: { active: 0, upcoming: 0, total: 0 }, sources: [], items: [] };
    }
    renderAll();
    checkAndNotifyNewGames();
  }

  async function pollFreeGamesRun() {
    for (let i = 0; i < 8; i += 1) {
      await new Promise((r) => setTimeout(r, 5000));
      try {
        const runs = await listWorkflowRuns("fetch-free-games.yml");
        const latest = runs[0];
        if (!latest || !els.statusBanner) continue;
        els.statusBanner.classList.remove("hidden", "warn", "err");
        els.statusBanner.innerHTML = `免费游戏搜索任务状态：<strong>${escapeHtml(latest.status)}</strong>${
          latest.conclusion ? `（结果：${escapeHtml(latest.conclusion)}）` : ""
        } · <a href="${escapeHtml(latest.html_url)}" target="_blank" rel="noopener noreferrer">查看 GitHub Actions 日志 ↗</a>`;
        if (latest.status === "completed") {
          setTimeout(() => load(), 2000);
          break;
        }
      } catch {
        break;
      }
    }
  }

  els.pill?.addEventListener("click", () => onSwitchToGames?.());

  els.filterChips?.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-game-filter]");
    if (!chip) return;
    activeFilter = chip.dataset.gameFilter;
    renderAll();
  });

  els.searchInput?.addEventListener("input", () => {
    searchQuery = els.searchInput.value;
    renderGrid();
  });

  els.list?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-game-claim]");
    if (!btn) return;
    toggleClaimed(btn.dataset.gameClaim);
  });

  els.overviewList?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-game-claim]");
    if (!btn) return;
    toggleClaimed(btn.dataset.gameClaim);
  });

  els.notifyBtn?.addEventListener("click", async () => {
    if (!("Notification" in window)) {
      showToast("当前浏览器不支持桌面/弹窗通知", true);
      return;
    }
    if (prefs.browserNotify && Notification.permission === "granted") {
      prefs.browserNotify = false;
      prefs.updatedAt = Date.now();
      savePrefs(true);
      renderNotifyButton();
      showToast("已关闭新免费游戏浏览器弹窗通知");
      return;
    }
    const perm = Notification.permission === "granted"
      ? "granted"
      : await Notification.requestPermission();
    if (perm !== "granted") {
      showToast("浏览器拒绝了通知权限，请在浏览器设置中允许通知", true);
      return;
    }
    prefs.browserNotify = true;
    prefs.updatedAt = Date.now();
    savePrefs(true);
    renderNotifyButton();
    showToast("已开启新免费游戏通知！下次发现新喜加一时将自动提醒");
    checkAndNotifyNewGames();
  });

  els.triggerBtn?.addEventListener("click", async () => {
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」中配置仓库与 Token", true);
      onOpenSettings?.();
      return;
    }
    els.triggerBtn.disabled = true;
    try {
      await triggerWorkflow("fetch-free-games.yml");
      if (els.statusBanner) {
        els.statusBanner.classList.remove("hidden", "warn", "err");
        els.statusBanner.textContent = "已触发 GitHub Actions 立即搜索 Epic / Steam / GamerPower 免费游戏…";
      }
      showToast("已触发免费游戏搜索，约 20~40 秒后自动刷新");
      pollFreeGamesRun();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.triggerBtn.disabled = false;
    }
  });

  return {
    load,
    getPrefs,
    applyRemotePrefs,
    render: renderAll
  };
}
