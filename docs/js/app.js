import {
  clearGitHubPat,
  isGitHubConnected,
  loadGitHubConfig,
  pullGistState,
  pushGistState,
  saveGitHubConfig,
  setupPrivateGistAndActionsSecrets,
  testConnection
} from "./github_api.js?v=23";
import { createFeedsModule } from "./feeds.js?v=23";
import { createPodcastsModule } from "./podcasts.js?v=23";
import { createTodosModule } from "./todos.js";
import { createCheckinsModule } from "./checkins.js?v=23";
import { createCredentialsModule } from "./credentials.js";
import { createPodcastManagerModule } from "./podcast_manager.js?v=23";
import { createWeatherModule } from "./weather.js?v=23";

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
  const saved = localStorage.getItem(THEME_STORAGE_KEY) || "light";

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    btn.textContent = theme === "dark" ? "☀️ 浅色" : "🌙 深色";
  }

  applyTheme(saved);
  btn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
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

  const pillSync = document.getElementById("pill-sync");
  let syncTimer = null;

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

  let nav = null;
  let podcastsModule = null;

  const feedsModule = createFeedsModule({
    showToast,
    onPrefsChange: () => scheduleGistPush(),
    onOpenSettings: () => openSettingsModal()
  });

  podcastsModule = createPodcastsModule({
    showToast,
    onPrefsChange: () => scheduleGistPush(),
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
    return {
      updatedAt: Math.max(
        todos.updatedAt || 0,
        feedPrefs.updatedAt || 0,
        podcasts.updatedAt || 0,
        weather.updatedAt || 0,
        Date.now()
      ),
      todos,
      feedPrefs,
      podcasts,
      weather
    };
  }

  async function syncPullFromGist(silent = true) {
    if (!isGitHubConnected()) {
      setSyncPill("本地存储");
      return;
    }
    try {
      setSyncPill("同步中…");
      const remote = await pullGistState();
      if (remote) {
        const localTodos = todosModule.getState();
        const localFeeds = feedsModule.getPrefs();
        const localPodcasts = podcastsModule.getState();
        const localWeather = weatherModule.getState();
        if (remote.todos && Number(remote.todos.updatedAt || 0) > Number(localTodos.updatedAt || 0)) {
          todosModule.applyRemoteState(remote.todos);
        }
        if (
          remote.feedPrefs &&
          Number(remote.feedPrefs.updatedAt || 0) > Number(localFeeds.updatedAt || 0)
        ) {
          feedsModule.applyRemotePrefs(remote.feedPrefs);
        }
        if (
          remote.podcasts &&
          Number(remote.podcasts.updatedAt || 0) > Number(localPodcasts.updatedAt || 0)
        ) {
          podcastsModule.applyRemoteState(remote.podcasts);
        }
        if (
          remote.weather &&
          Number(remote.weather.updatedAt || 0) > Number(localWeather.updatedAt || 0)
        ) {
          weatherModule.applyRemoteState(remote.weather);
        }
      }
      setSyncPill("Gist 已同步", "ok");
      if (!silent) showToast("已从私密 Gist 拉取最新数据");
    } catch (err) {
      setSyncPill("同步异常", "warn");
      if (!silent) showToast(err.message, true);
    }
  }

  function scheduleGistPush() {
    if (!isGitHubConnected()) {
      setSyncPill("本地存储");
      return;
    }
    setSyncPill("待同步…");
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      try {
        await pushGistState(buildCombinedSyncState());
        setSyncPill("Gist 已同步", "ok");
      } catch (err) {
        setSyncPill("同步失败", "err");
        showToast(`Gist 同步失败：${err.message}`, true);
      }
    }, 900);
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
    closeSettingsModal();
    showToast("GitHub 连接配置已保存");
    syncPullFromGist(true);
    checkinsModule.load();
    podcastsModule.loadPrivatePodcasts();
    weatherModule.load();
  });

  document.getElementById("btn-clear-gh-pat").addEventListener("click", () => {
    clearGitHubPat();
    patInput.value = "";
    setModalStatus("已从当前浏览器移除 PAT Token，私密视图已重新锁定。", "warn");
    setSyncPill("本地存储");
    checkinsModule.load();
    podcastsModule.loadPrivatePodcasts();
    weatherModule.load();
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
    } catch (err) {
      setModalStatus(err.message, "err");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("btn-pull-gist").addEventListener("click", async () => {
    persistModalInputs();
    await syncPullFromGist(false);
    await checkinsModule.load();
    await podcastsModule.loadPrivatePodcasts();
    weatherModule.load();
  });

  document.getElementById("btn-push-gist").addEventListener("click", async () => {
    persistModalInputs();
    try {
      const gistId = await pushGistState(buildCombinedSyncState());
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

  // Initial render & async data loads
  todosModule.render();
  weatherModule.load();
  feedsModule.load();
  checkinsModule.load();
  podcastsModule.loadPrivatePodcasts();
  syncPullFromGist(true);
}

initApp();
