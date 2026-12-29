import {
  clearGitHubPat,
  getRateLimitStatus,
  invalidateSyncGistCache,
  isGitHubConnected,
  loadGitHubConfig,
  pullGistState,
  pushGistState,
  saveGitHubConfig,
  setupPrivateGistAndActionsSecrets,
  testConnection
} from "./github_api.js?v=47";
import { createFeedsModule } from "./feeds.js?v=45";
import { createPodcastsModule } from "./podcasts.js?v=58";
import { createTodosModule } from "./todos.js";
import { createCheckinsModule } from "./checkins.js?v=45";
import { createCredentialsModule } from "./credentials.js";
import { createPodcastManagerModule } from "./podcast_manager.js?v=45";
import { createWeatherModule } from "./weather.js?v=45";
import { createQuickLinksModule } from "./quick_links.js?v=45";
import { createScratchpadModule } from "./scratchpad.js?v=45";
import { createFrenchModule } from "./french.js?v=61";
import { createFreeGamesModule } from "./free_games.js?v=45";
import { createWorldClockModule } from "./world_clock.js?v=49";
import { createReadLaterModule } from "./read_later.js?v=49";
import { createDiaryModule } from "./diary.js?v=53";
import { createRadioModule } from "./radio.js?v=58";

const THEME_STORAGE_KEY = "daily_hub_theme_v1";

function showToast(message, isError = false) {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${isError ? "err" : ""}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

function updateHeaderClock() {
  const now = new Date();
  const hour = now.getHours();
  let greeting = "你好，保持专注";
  if (hour < 6) greeting = "夜深了，注意休息";
  else if (hour < 11) greeting = "早安，开启高效的一天";
  else if (hour < 14) greeting = "午安，顺手清点今日待办";
  else if (hour < 18) greeting = "下午好，看看关注的新鲜事";
  else greeting = "晚上好，回顾今日收获";

  document.getElementById("greeting-title").textContent = greeting;

  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const formatted = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${weekdays[now.getDay()]}`;
  document.getElementById("today-date").textContent = formatted;
}

function initTheme() {
  const btn = document.getElementById("btn-theme-toggle");
  const metaTheme = document.getElementById("meta-theme-color");
  const saved = localStorage.getItem(THEME_STORAGE_KEY) || "light";

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    btn.textContent = theme === "dark" ? "☀️ 浅色" : "🌙 深色";
    if (metaTheme) {
      metaTheme.setAttribute("content", theme === "dark" ? "#13110e" : "#f4efe4");
    }
    const npFrame = document.getElementById("np-embed-frame");
    if (npFrame?.contentWindow) {
      try {
        npFrame.contentWindow.postMessage({ type: "np-set-theme", theme }, window.location.origin);
      } catch {
        // ignore
      }
    }
  }

  applyTheme(saved);
  btn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });
}

function initPwa(showToast) {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  const installBtn = document.getElementById("btn-install-pwa");
  const pwaModal = document.getElementById("pwa-install-modal");
  const closePwa = document.getElementById("btn-close-pwa-modal");
  const donePwa = document.getElementById("btn-pwa-modal-done");
  let deferredPrompt = null;

  const isStandalone =
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    window.navigator.standalone === true;
  if (isStandalone && installBtn) {
    installBtn.classList.add("hidden");
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    installBtn?.classList.remove("hidden");
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    installBtn?.classList.add("hidden");
    pwaModal?.classList.add("hidden");
    showToast("「每日入口」已安装为独立 App");
  });

  installBtn?.addEventListener("click", async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      try {
        await deferredPrompt.userChoice;
      } catch {
        // ignore prompt cancellation
      }
      deferredPrompt = null;
      return;
    }
    pwaModal?.classList.remove("hidden");
  });

  closePwa?.addEventListener("click", () => pwaModal?.classList.add("hidden"));
  donePwa?.addEventListener("click", () => pwaModal?.classList.add("hidden"));
  pwaModal?.addEventListener("click", (e) => {
    if (e.target === pwaModal) pwaModal.classList.add("hidden");
  });
}

function initNavigation(onTabChange) {
  const tabs = document.querySelectorAll(".nav-tab[data-tab]");
  const views = document.querySelectorAll(".view-panel");

  function switchTab(tabId) {
    if (!tabId) return;
    tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === tabId));
    views.forEach((v) => v.classList.toggle("active", v.id === `view-${tabId}`));
    if (tabId === "newspaper") {
      const frame = document.getElementById("np-embed-frame");
      if (frame && !frame.getAttribute("src") && frame.dataset.src) {
        frame.setAttribute("src", frame.dataset.src);
      }
    }
    onTabChange?.(tabId);
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => switchTab(tab.dataset.tab));
  });

  document.querySelectorAll("[data-goto-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.gotoTab));
  });

  return { switchTab };
}

function initApp() {
  updateHeaderClock();
  initTheme();
  initPwa(showToast);

  const pillSync = document.getElementById("pill-sync");
  const PUSH_DEBOUNCE_MS = 2500;
  const MIN_PUSH_INTERVAL_MS = 10000;
  const AUTO_PULL_COOLDOWN_MS = 60000;
  let syncTimer = null;
  let lastPullMs = 0;
  let isPulling = false;
  let isPushing = false;
  let lastPushMs = 0;
  let pendingPushAfterCurrent = false;
  let lastPushedFingerprint = "";
  let lastRateLimitToastUntil = 0;

  function formatClockHHMM(ms) {
    const d = new Date(ms);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  function computeSyncFingerprint(combined) {
    try {
      return JSON.stringify({
        todos: combined.todos,
        feedPrefs: combined.feedPrefs,
        podcasts: combined.podcasts,
        weather: combined.weather,
        quickLinks: combined.quickLinks,
        scratchpad: combined.scratchpad,
        games: combined.games,
        countdowns: combined.countdowns,
        readLater: combined.readLater,
        diary: combined.diary
      });
    } catch {
      return String(Date.now());
    }
  }

  function setSyncPill(text, cls = "") {
    pillSync.textContent = text;
    pillSync.className = `status-pill ${cls}`;
  }

  let diaryModule = null;

  const todosModule = createTodosModule({
    showToast,
    onStateChange: () => {
      scheduleGistPush();
      diaryModule?.render();
    }
  });

  const worldClockModule = createWorldClockModule({
    showToast,
    onStateChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal()
  });

  const readLaterModule = createReadLaterModule({
    showToast,
    onStateChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal()
  });

  diaryModule = createDiaryModule({
    showToast,
    onStateChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal(),
    getTodosState: () => todosModule.getState()
  });

  const weatherModule = createWeatherModule({
    showToast,
    onStateChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal()
  });

  const quickLinksModule = createQuickLinksModule({
    showToast,
    onStateChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal()
  });

  const scratchpadModule = createScratchpadModule({
    showToast,
    onStateChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal()
  });

  const radioModule = createRadioModule({ showToast });

  const frenchModule = createFrenchModule({
    showToast,
    onOpenSettings: () => openSettingsModal()
  });

  let nav = null;
  let podcastsModule = null;

  const gamesModule = createFreeGamesModule({
    showToast,
    onPrefsChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal(),
    onSwitchToGames: () => nav?.switchTab("games")
  });

  const feedsModule = createFeedsModule({
    showToast,
    onPrefsChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal()
  });

  podcastsModule = createPodcastsModule({
    showToast,
    onPrefsChange: () => scheduleGistPush(),
    onImmediateSync: (opts) => flushGistPush(opts),
    onOpenSettings: () => openSettingsModal(),
    onOpenManager: () => podcastManager?.open(),
    onReloadFeeds: () => feedsModule.load(),
    onSwitchToPodcasts: () => nav?.switchTab("podcasts")
  });

  let podcastManager = null;

  podcastManager = createPodcastManagerModule({
    showToast,
    onOpenSettings: () => openSettingsModal(),
    onSubscriptionsSaved: () => podcastsModule.notifyAndPollRefresh("已私密保存播客订阅，后台正在抓取最新单集…")
  });

  document.getElementById("btn-manage-podcasts")?.addEventListener("click", () => {
    podcastManager.open();
  });

  let credentialsModule = null;

  const checkinsModule = createCheckinsModule({
    showToast,
    onOpenSettings: () => openSettingsModal(),
    onAddService: (secretEnv) => credentialsModule?.selectTargetSlot(secretEnv)
  });

  credentialsModule = createCredentialsModule({
    showToast,
    onOpenSettings: () => openSettingsModal(),
    onCredentialsSaved: () => checkinsModule.load()
  });

  function buildCombinedSyncState() {
    const todos = todosModule.getState();
    const feedPrefs = feedsModule.getPrefs();
    const podcasts = podcastsModule.getState();
    const weather = weatherModule.getState();
    const quickLinks = quickLinksModule.getState();
    const scratchpad = scratchpadModule.getState();
    const games = gamesModule.getPrefs();
    const countdowns = worldClockModule.getState();
    const readLater = readLaterModule.getState();
    const diary = diaryModule.getState();
    return {
      updatedAt: Math.max(
        todos.updatedAt || 0,
        feedPrefs.updatedAt || 0,
        podcasts.updatedAt || 0,
        weather.updatedAt || 0,
        quickLinks.updatedAt || 0,
        scratchpad.updatedAt || 0,
        games.updatedAt || 0,
        countdowns.updatedAt || 0,
        readLater.updatedAt || 0,
        diary.updatedAt || 0,
        Date.now()
      ),
      todos,
      feedPrefs,
      podcasts,
      weather,
      quickLinks,
      scratchpad,
      games,
      countdowns,
      readLater,
      diary
    };
  }

  async function syncPullFromGist(silent = true, { force = false } = {}) {
    if (!isGitHubConnected()) {
      setSyncPill("本地存储");
      return;
    }
    if (isPulling) return;
    const rl = getRateLimitStatus();
    if (rl.blocked) {
      setSyncPill(`限流至 ${formatClockHHMM(rl.untilMs)}`, "warn");
      if (!silent) {
        showToast(`GitHub API 限流冷却中，将于 ${formatClockHHMM(rl.untilMs)} 后恢复`, true);
      }
      return;
    }
    isPulling = true;
    lastPullMs = Date.now();
    try {
      setSyncPill("同步中…");
      const remote = await pullGistState({ force });
      if (remote) {
        const localTodos = todosModule.getState();
        const localFeeds = feedsModule.getPrefs();
        const localWeather = weatherModule.getState();
        const localQuickLinks = quickLinksModule.getState();
        const localScratchpad = scratchpadModule.getState();
        const localGames = gamesModule.getPrefs();
        if (remote.todos && Number(remote.todos.updatedAt || 0) > Number(localTodos.updatedAt || 0)) {
          todosModule.applyRemoteState(remote.todos);
        }
        if (
          remote.feedPrefs &&
          Number(remote.feedPrefs.updatedAt || 0) > Number(localFeeds.updatedAt || 0)
        ) {
          feedsModule.applyRemotePrefs(remote.feedPrefs);
        }
        if (remote.podcasts && typeof remote.podcasts === "object") {
          podcastsModule.applyRemoteState(remote.podcasts);
        }
        if (
          remote.weather &&
          Number(remote.weather.updatedAt || 0) > Number(localWeather.updatedAt || 0)
        ) {
          weatherModule.applyRemoteState(remote.weather);
        }
        if (
          remote.quickLinks &&
          Number(remote.quickLinks.updatedAt || 0) > Number(localQuickLinks.updatedAt || 0)
        ) {
          quickLinksModule.applyRemoteState(remote.quickLinks);
        }
        if (
          remote.scratchpad &&
          Number(remote.scratchpad.updatedAt || 0) > Number(localScratchpad.updatedAt || 0)
        ) {
          scratchpadModule.applyRemoteState(remote.scratchpad);
        }
        if (
          remote.games &&
          Number(remote.games.updatedAt || 0) > Number(localGames.updatedAt || 0)
        ) {
          gamesModule.applyRemotePrefs(remote.games);
        }
        if (
          remote.countdowns &&
          Number(remote.countdowns.updatedAt || 0) > Number(worldClockModule.getState().updatedAt || 0)
        ) {
          worldClockModule.applyRemoteState(remote.countdowns);
        }
        if (
          remote.readLater &&
          Number(remote.readLater.updatedAt || 0) > Number(readLaterModule.getState().updatedAt || 0)
        ) {
          readLaterModule.applyRemoteState(remote.readLater);
        }
        if (remote.diary && typeof remote.diary === "object") {
          diaryModule.applyRemoteState(remote.diary);
        }
      }
      lastPushedFingerprint = computeSyncFingerprint(buildCombinedSyncState());
      setSyncPill("Gist 已同步", "ok");
      if (!silent) showToast("已从私密 Gist 拉取最新数据");
    } catch (err) {
      if (err?.isRateLimit) {
        setSyncPill(`限流至 ${formatClockHHMM(err.retryAt)}`, "warn");
      } else {
        setSyncPill("同步异常", "warn");
      }
      if (!silent) showToast(err.message, true);
    } finally {
      isPulling = false;
    }
  }

  async function flushGistPush({ keepalive = false, force = false } = {}) {
    clearTimeout(syncTimer);
    if (!isGitHubConnected()) {
      setSyncPill("本地存储");
      return;
    }
    const rl = getRateLimitStatus();
    if (rl.blocked) {
      setSyncPill(`限流至 ${formatClockHHMM(rl.untilMs)}`, "warn");
      if (!keepalive && rl.untilMs !== lastRateLimitToastUntil) {
        lastRateLimitToastUntil = rl.untilMs;
        showToast(`GitHub API 暂时限流，将于 ${formatClockHHMM(rl.untilMs)} 后自动恢复（本地已保存）`, true);
      }
      return;
    }

    const combined = buildCombinedSyncState();
    const fp = computeSyncFingerprint(combined);
    if (!force && fp === lastPushedFingerprint) {
      setSyncPill("Gist 已同步", "ok");
      return;
    }
    if (!keepalive && isPushing) {
      pendingPushAfterCurrent = true;
      return;
    }
    if (!keepalive && !force && lastPushMs > 0) {
      const elapsed = Date.now() - lastPushMs;
      if (elapsed < MIN_PUSH_INTERVAL_MS) {
        setSyncPill("待同步…");
        syncTimer = setTimeout(() => {
          flushGistPush({ keepalive: false });
        }, MIN_PUSH_INTERVAL_MS - elapsed);
        return;
      }
    }

    setSyncPill("同步中…");
    isPushing = true;
    try {
      await pushGistState(combined, { keepalive });
      lastPushMs = Date.now();
      lastPushedFingerprint = fp;
      setSyncPill("Gist 已同步", "ok");
    } catch (err) {
      if (err?.isRateLimit) {
        setSyncPill(`限流至 ${formatClockHHMM(err.retryAt)}`, "warn");
        if (!keepalive && err.retryAt !== lastRateLimitToastUntil) {
          lastRateLimitToastUntil = err.retryAt;
          showToast(err.message, true);
        }
      } else {
        setSyncPill("同步失败", "err");
        if (!keepalive) {
          showToast(`Gist 同步失败：${err.message}`, true);
        }
      }
    } finally {
      isPushing = false;
      if (pendingPushAfterCurrent) {
        pendingPushAfterCurrent = false;
        scheduleGistPush();
      }
    }
  }

  function scheduleGistPush() {
    if (!isGitHubConnected()) {
      setSyncPill("本地存储");
      return;
    }
    setSyncPill("待同步…");
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      flushGistPush({ keepalive: false });
    }, PUSH_DEBOUNCE_MS);
  }

  // Modal & Settings
  const modal = document.getElementById("settings-modal");
  const ownerInput = document.getElementById("gh-owner");
  const repoInput = document.getElementById("gh-repo");
  const branchInput = document.getElementById("gh-branch");
  const gistInput = document.getElementById("gh-gist-id");
  const patInput = document.getElementById("gh-pat");
  const statusBox = document.getElementById("gh-settings-status");

  function setModalStatus(msg, type = "") {
    statusBox.textContent = msg;
    statusBox.classList.remove("hidden", "warn", "err");
    if (type) statusBox.classList.add(type);
  }

  function openSettingsModal() {
    const cfg = loadGitHubConfig();
    ownerInput.value = cfg.owner;
    repoInput.value = cfg.repo;
    branchInput.value = cfg.branch;
    gistInput.value = cfg.gistId;
    patInput.value = cfg.pat;
    statusBox.classList.add("hidden");
    modal.classList.remove("hidden");
  }

  function closeSettingsModal() {
    modal.classList.add("hidden");
  }

  function persistModalInputs() {
    const saved = saveGitHubConfig({
      owner: ownerInput.value,
      repo: repoInput.value,
      branch: branchInput.value,
      gistId: gistInput.value,
      pat: patInput.value
    });
    credentialsModule.refreshLinks();
    return saved;
  }

  document.getElementById("btn-open-settings").addEventListener("click", openSettingsModal);
  document.getElementById("btn-close-settings").addEventListener("click", closeSettingsModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeSettingsModal();
  });

  document.getElementById("btn-save-gh-settings").addEventListener("click", () => {
    persistModalInputs();
    invalidateSyncGistCache();
    closeSettingsModal();
    showToast("GitHub 连接配置已保存");
    syncPullFromGist(true, { force: true });
    checkinsModule.load();
    podcastsModule.loadPrivatePodcasts();
    weatherModule.load();
    quickLinksModule.render();
    scratchpadModule.render();
    worldClockModule.render();
    readLaterModule.render();
    diaryModule.render();
    frenchModule.load();
    gamesModule.load();
  });

  document.getElementById("btn-clear-gh-pat").addEventListener("click", () => {
    clearGitHubPat();
    patInput.value = "";
    setModalStatus("已从当前浏览器移除 PAT Token，私密视图已重新锁定。", "warn");
    setSyncPill("本地存储");
    checkinsModule.load();
    podcastsModule.loadPrivatePodcasts();
    weatherModule.load();
    quickLinksModule.render();
    scratchpadModule.render();
    worldClockModule.render();
    readLaterModule.render();
    diaryModule.render();
    frenchModule.load();
    gamesModule.load();
  });

  document.getElementById("btn-test-gh").addEventListener("click", async () => {
    persistModalInputs();
    setModalStatus("正在测试连接 GitHub API…");
    try {
      const info = await testConnection();
      setModalStatus(
        `连接成功！当前登录用户：${info.login} · 目标仓库：${info.repoFullName}（${
          info.privateRepo ? "私有" : "公开"
        }）`
      );
    } catch (err) {
      setModalStatus(err.message, "err");
    }
  });

  document.getElementById("btn-sync-gist-init").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    persistModalInputs();
    btn.disabled = true;
    setModalStatus("正在创建/定位私密 Gist，并加密写入 SYNC_GIST_ID 与 SYNC_GIST_TOKEN 到 Actions Secrets…");
    try {
      const res = await setupPrivateGistAndActionsSecrets(buildCombinedSyncState());
      gistInput.value = res.gistId;
      setModalStatus(
        `已完成！私密 Gist (ID: ${res.gistId}) 与 Actions Secrets (SYNC_GIST_ID, SYNC_GIST_TOKEN) 均已同步就绪。`
      );
      setSyncPill("Gist 已同步", "ok");
      checkinsModule.load();
      podcastsModule.loadPrivatePodcasts();
      frenchModule.load();
    } catch (err) {
      setModalStatus(err.message, "err");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("btn-pull-gist").addEventListener("click", async () => {
    persistModalInputs();
    invalidateSyncGistCache();
    await syncPullFromGist(false, { force: true });
    await checkinsModule.load();
    await podcastsModule.loadPrivatePodcasts();
    weatherModule.load();
    quickLinksModule.render();
    scratchpadModule.render();
    frenchModule.load();
    gamesModule.load();
  });

  document.getElementById("btn-push-gist").addEventListener("click", async () => {
    persistModalInputs();
    try {
      const combined = buildCombinedSyncState();
      const gistId = await pushGistState(combined);
      lastPushMs = Date.now();
      lastPushedFingerprint = computeSyncFingerprint(combined);
      gistInput.value = gistId;
      setModalStatus("已立即上传当前待办与已读状态到私密 Gist");
      setSyncPill("Gist 已同步", "ok");
    } catch (err) {
      setModalStatus(err.message, "err");
    }
  });

  document.getElementById("btn-open-guide-from-settings")?.addEventListener("click", () => {
    closeSettingsModal();
    nav.switchTab("guide");
  });

  nav = initNavigation((tabId) => {
    podcastsModule.setActiveTab(tabId);
  });

  // Load overview newspaper spotlight + system health check
  let cachedNewspaperData = null;
  function escHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function updateHealthPill(npData) {
    const pill = document.getElementById("pill-health");
    if (!pill) return;
    const warnings = [];
    const npTs = Date.parse(npData?.generated_at || "");
    if (Number.isFinite(npTs) && Date.now() - npTs > 18 * 3600 * 1000) {
      warnings.push("日报超过 18 小时未更新");
    }
    if (warnings.length > 0) {
      pill.textContent = `⚠️ ${warnings[0]}`;
      pill.classList.remove("hidden");
    } else {
      pill.classList.add("hidden");
    }
  }

  function loadOverviewNewspaper() {
    const card = document.getElementById("overview-newspaper-card");
    const meta = document.getElementById("overview-np-meta");
    const body = document.getElementById("overview-np-body");
    if (!card || !body) return;
    fetch(`./data/newspaper.json?t=${Math.floor(Date.now() / 300000)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.editions?.length) return;
        cachedNewspaperData = data;
        updateHealthPill(data);
        const ed = data.editions[0];
        const lead = ed.lead;
        if (!lead) return;
        if (meta) {
          meta.textContent = `${ed.label || ed.id} · ${ed.outlet_count || 0} 家媒体 · 边听播客边读报不中断`;
        }
        const briefs = (ed.briefing || [])
          .slice(0, 3)
          .map((b) => `<li>${escHtml(b.zh || b.en)}</li>`)
          .join("");
        body.innerHTML = `
          ${lead.image_url ? `<img src="${escHtml(lead.image_url)}" alt="${escHtml(lead.title || "")}" class="overview-np-photo" loading="lazy" referrerpolicy="no-referrer" />` : ""}
          <div>
            <h3 class="overview-np-headline">${escHtml(lead.title_zh || lead.title)}</h3>
            <p class="overview-np-sub">${escHtml(lead.title)}</p>
            ${briefs ? `<ul class="overview-np-briefs">${briefs}</ul>` : ""}
          </div>
        `;
        card.classList.remove("hidden");
      })
      .catch(() => {});
  }

  // Cmd+K Global Command Palette
  const cmdModal = document.getElementById("cmd-palette-modal");
  const cmdInput = document.getElementById("cmd-palette-input");
  const cmdList = document.getElementById("cmd-palette-list");
  const cmdOpenBtn = document.getElementById("btn-open-cmd");
  const cmdCloseBtn = document.getElementById("btn-close-cmd");
  let cmdResults = [];
  let cmdActiveIdx = 0;

  function renderCmdList(rawQuery) {
    if (!cmdList) return;
    const q = String(rawQuery || "").trim();
    const ql = q.toLowerCase();
    const items = [];

    // Quick-add todo: "t 买牛奶" or "todo 买牛奶"
    const todoMatch = q.match(/^(?:t|todo)\s+(.+)$/i);
    if (todoMatch) {
      const task = todoMatch[1].trim();
      items.push({
        label: `➕ 添加待办：${task}`,
        sub: "Enter 立即创建",
        run: () => todosModule.addQuickTodo?.(task)
      });
    }

    // Quick-add diary: "d 今天天气不错" or "diary ..."
    const diaryMatch = q.match(/^(?:d|diary)\s+(.+)$/i);
    if (diaryMatch) {
      const sentence = diaryMatch[1].trim();
      items.push({
        label: `✍️ 写入今日日记：${sentence}`,
        sub: "Enter 私密保存",
        run: () => diaryModule.appendQuickEntry(sentence)
      });
    }

    // Quick-save URL to Read-It-Later
    const rlMatch = q.match(/^(?:(?:r|read)\s+)?(https?:\/\/\S+)$/i);
    if (rlMatch) {
      const targetUrl = rlMatch[1].trim();
      items.push({
        label: `🔖 存入稍后阅读：${targetUrl}`,
        sub: "Enter 收藏至 Private Gist",
        run: () => readLaterModule.addQuickUrl(targetUrl)
      });
    }

    // Search Read-It-Later items
    if (ql && isGitHubConnected()) {
      for (const rl of readLaterModule.getState().items.slice(0, 40)) {
        if (`${rl.title || ""} ${rl.url || ""} ${rl.tag || ""}`.toLowerCase().includes(ql)) {
          items.push({
            label: `🔖 ${rl.title || rl.url}`,
            sub: `${rl.tag || "稍后阅读"} ↗`,
            run: () => window.open(rl.url, "_blank", "noopener,noreferrer")
          });
        }
      }
    }

    // Tabs
    const tabItems = [
      { id: "french", label: "🇫🇷 法语学习", sub: "B2 进度 · 每日慢速听力 · 学习笔记" },
      { id: "overview", label: "🏠 今日概览", sub: "首页" },
      { id: "newspaper", label: "📰 全球日报", sub: "内嵌阅读（播客不断流）" },
      { id: "podcasts", label: "🎙️ 播客", sub: "订阅与播放列表" },
      { id: "feeds", label: "📡 信息流", sub: "RSS 与社区" },
      { id: "todos", label: "✅ 每日待办", sub: "任务清单" },
      { id: "games", label: "🎁 免费游戏", sub: "喜加一监控" },
      { id: "checkins", label: "🔒 打卡与凭据", sub: "自动签到" },
      { id: "guide", label: "📖 部署指南", sub: "帮助文档" }
    ];
    for (const t of tabItems) {
      if (!ql || `${t.label} ${t.sub}`.toLowerCase().includes(ql)) {
        items.push({ label: t.label, sub: t.sub, run: () => nav.switchTab(t.id) });
      }
    }

    // Ad-free Music Radio stations
    if (!ql || /电台|音乐|背景|radio|music|jazz|爵士|fip|kexp|lofi|mild|mhc|迷幻|nts|dream/i.test(ql)) {
      items.push({
        label: "📻 音乐电台（打开 / 收起无广告背景音乐）",
        sub: "LIVE · 12 台可选",
        run: () => radioModule.toggleDrawer()
      });
    }
    if (ql) {
      for (const st of radioModule.getStations()) {
        if (`${st.name} ${st.shortName} ${st.tag} ${st.desc} ${st.keywords || ""}`.toLowerCase().includes(ql)) {
          items.push({
            label: `${st.emoji} 播放电台：${st.name}`,
            sub: st.tag,
            run: () => radioModule.playStationById(st.id)
          });
        }
      }
    }

    // Private quick links from localStorage
    try {
      const qlRaw = localStorage.getItem("daily_hub_quick_links_v1");
      const qlData = qlRaw ? JSON.parse(qlRaw) : null;
      for (const link of Array.isArray(qlData?.links) ? qlData.links : []) {
        if (ql && `${link.title || ""} ${link.url || ""}`.toLowerCase().includes(ql)) {
          items.push({
            label: `🔗 ${link.title || link.url}`,
            sub: "常用直达 ↗",
            run: () => window.open(link.url, "_blank", "noopener,noreferrer")
          });
        }
      }
    } catch {
      // ignore
    }

    // Global Newspaper archive stories (up to 6)
    if (ql && cachedNewspaperData?.editions) {
      let npHits = 0;
      const seen = new Set();
      for (const ed of cachedNewspaperData.editions) {
        const pool = [
          ed.lead,
          ...(ed.sub_leads || []),
          ...(ed.world_wire || []),
          ...(ed.analysis || []),
          ...Object.values(ed.desks || {}).flat(),
          ...(ed.french_kiosque || [])
        ].filter(Boolean);
        for (const s of pool) {
          if (npHits >= 6 || seen.has(s.id)) continue;
          if (`${s.title || ""} ${s.title_zh || ""} ${s.source || ""}`.toLowerCase().includes(ql)) {
            seen.add(s.id);
            npHits += 1;
            items.push({
              label: `📰 ${s.title_zh || s.title}`,
              sub: `${s.source || ""} · ${ed.id}`,
              run: () => nav.switchTab("newspaper")
            });
          }
        }
      }
    }

    cmdResults = items.slice(0, 14);
    cmdActiveIdx = 0;
    cmdList.innerHTML = cmdResults.length
      ? cmdResults
          .map(
            (it, idx) =>
              `<button type="button" class="cmd-item ${idx === 0 ? "active" : ""}" data-cmd-idx="${idx}"><span>${escHtml(it.label)}</span><span class="cmd-item-sub">${escHtml(it.sub)}</span></button>`
          )
          .join("")
      : `<p class="muted-text" style="padding:10px;margin:0;">没有匹配项，试试输入 <code>t 买牛奶</code> 快速加待办。</p>`;
  }

  function openCmdPalette() {
    if (!cmdModal || !cmdInput) return;
    cmdModal.classList.remove("hidden");
    cmdInput.value = "";
    renderCmdList("");
    cmdInput.focus();
  }

  function closeCmdPalette() {
    cmdModal?.classList.add("hidden");
  }

  cmdOpenBtn?.addEventListener("click", openCmdPalette);
  cmdCloseBtn?.addEventListener("click", closeCmdPalette);
  cmdModal?.addEventListener("click", (e) => {
    if (e.target === cmdModal) closeCmdPalette();
  });
  cmdInput?.addEventListener("input", () => renderCmdList(cmdInput.value));
  cmdInput?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && cmdResults.length) {
      e.preventDefault();
      cmdActiveIdx = (cmdActiveIdx + 1) % cmdResults.length;
      cmdList?.querySelectorAll(".cmd-item").forEach((n, i) => n.classList.toggle("active", i === cmdActiveIdx));
    } else if (e.key === "ArrowUp" && cmdResults.length) {
      e.preventDefault();
      cmdActiveIdx = (cmdActiveIdx - 1 + cmdResults.length) % cmdResults.length;
      cmdList?.querySelectorAll(".cmd-item").forEach((n, i) => n.classList.toggle("active", i === cmdActiveIdx));
    } else if (e.key === "Enter" && cmdResults[cmdActiveIdx]) {
      e.preventDefault();
      const target = cmdResults[cmdActiveIdx];
      closeCmdPalette();
      target.run();
    } else if (e.key === "Escape") {
      closeCmdPalette();
    }
  });
  cmdList?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cmd-idx]");
    if (!btn) return;
    const item = cmdResults[Number(btn.dataset.cmdIdx)];
    if (item) {
      closeCmdPalette();
      item.run();
    }
  });

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (cmdModal?.classList.contains("hidden")) openCmdPalette();
      else closeCmdPalette();
      return;
    }
    if (
      e.key === "/" &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)
    ) {
      e.preventDefault();
      nav.switchTab("feeds");
      feedsModule.focusSearch();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !isPushing && !isPulling && Date.now() - lastPullMs >= AUTO_PULL_COOLDOWN_MS) {
      syncPullFromGist(true);
    }
  });

  window.addEventListener("focus", () => {
    if (!isPushing && !isPulling && Date.now() - lastPullMs >= AUTO_PULL_COOLDOWN_MS) {
      syncPullFromGist(true);
    }
  });

  // Initial render & async data loads
  todosModule.render();
  radioModule.render();
  worldClockModule.render();
  readLaterModule.render();
  diaryModule.render();
  quickLinksModule.render();
  scratchpadModule.render();
  frenchModule.load();
  gamesModule.load();
  weatherModule.load();
  feedsModule.load();
  loadOverviewNewspaper();
  checkinsModule.load();
  podcastsModule.loadPrivatePodcasts();
  syncPullFromGist(true);
}

initApp();
