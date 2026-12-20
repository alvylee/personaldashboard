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
} from "./github_api.js?v=38";
import { createFeedsModule } from "./feeds.js?v=38";
import { createPodcastsModule } from "./podcasts.js?v=38";
import { createTodosModule } from "./todos.js";
import { createCheckinsModule } from "./checkins.js?v=38";
import { createCredentialsModule } from "./credentials.js";
import { createPodcastManagerModule } from "./podcast_manager.js?v=38";
import { createWeatherModule } from "./weather.js?v=38";
import { createQuickLinksModule } from "./quick_links.js?v=38";
import { createScratchpadModule } from "./scratchpad.js?v=38";
import { createFrenchModule } from "./french.js?v=38";
import { createFreeGamesModule } from "./free_games.js?v=38";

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
      metaTheme.setAttribute("content", theme === "dark" ? "#0f1217" : "#f6f7f9");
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
  const tabs = document.querySelectorAll(".nav-tab");
  const views = document.querySelectorAll(".view-panel");

  function switchTab(tabId) {
    tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === tabId));
    views.forEach((v) => v.classList.toggle("active", v.id === `view-${tabId}`));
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
        games: combined.games
      });
    } catch {
      return String(Date.now());
    }
  }

  function setSyncPill(text, cls = "") {
    pillSync.textContent = text;
    pillSync.className = `status-pill ${cls}`;
  }

  const todosModule = createTodosModule({
    showToast,
    onStateChange: () => scheduleGistPush()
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
    return {
      updatedAt: Math.max(
        todos.updatedAt || 0,
        feedPrefs.updatedAt || 0,
        podcasts.updatedAt || 0,
        weather.updatedAt || 0,
        quickLinks.updatedAt || 0,
        scratchpad.updatedAt || 0,
        games.updatedAt || 0,
        Date.now()
      ),
      todos,
      feedPrefs,
      podcasts,
      weather,
      quickLinks,
      scratchpad,
      games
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

  nav = initNavigation((tabId) => {
    podcastsModule.setActiveTab(tabId);
  });

  document.addEventListener("keydown", (e) => {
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
  quickLinksModule.render();
  scratchpadModule.render();
  frenchModule.load();
  gamesModule.load();
  weatherModule.load();
  feedsModule.load();
  checkinsModule.load();
  podcastsModule.loadPrivatePodcasts();
  syncPullFromGist(true);
}

initApp();
