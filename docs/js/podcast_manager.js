import {
  isGitHubConnected,
  readRepoJsonFile,
  writeRepoJsonFile
} from "./github_api.js?v=13";

const CONFIG_PATH = "config/feeds.json";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeFeedUrl(url) {
  return String(url || "").trim().replace(/\/+$/, "").toLowerCase();
}

function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isXimalayaUrl(url) {
  return normalizeFeedUrl(url).includes("ximalaya.com");
}

function isXiaoyuzhouUrl(url) {
  return normalizeFeedUrl(url).includes("xiaoyuzhoufm.com/podcast/");
}

function isValidHttpUrl(url) {
  try {
    const u = new URL(String(url || "").trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function buildPodcastId(name, existingIds) {
  const ascii = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
  const base = ascii ? `podcast_${ascii}` : `podcast_${Date.now().toString(36)}`;
  let candidate = base;
  let n = 2;
  while (existingIds.has(candidate)) {
    candidate = `${base}_${n}`;
    n += 1;
  }
  return candidate;
}

export function createPodcastManagerModule({
  showToast,
  onOpenSettings,
  onSubscriptionsSaved
}) {
  let repoConfig = null;
  let fileSha = "";
  let podcastsDraft = [];
  let searchResults = [];
  let dirty = false;

  const els = {
    modal: document.getElementById("podcast-manager-modal"),
    btnClose: document.getElementById("btn-close-pod-mgr"),
    btnDoneClose: document.getElementById("btn-pod-mgr-close"),
    btnSave: document.getElementById("btn-pod-mgr-save"),
    statusBanner: document.getElementById("pod-mgr-status"),
    searchInput: document.getElementById("pod-mgr-search-input"),
    countrySelect: document.getElementById("pod-mgr-country"),
    btnSearch: document.getElementById("btn-pod-mgr-search"),
    searchResultsBox: document.getElementById("pod-mgr-search-results"),
    editIndex: document.getElementById("pod-mgr-edit-index"),
    nameInput: document.getElementById("pod-mgr-name"),
    urlInput: document.getElementById("pod-mgr-url"),
    tagInput: document.getElementById("pod-mgr-tag"),
    limitInput: document.getElementById("pod-mgr-limit"),
    btnAdd: document.getElementById("btn-pod-mgr-add"),
    btnCancelEdit: document.getElementById("btn-pod-mgr-cancel-edit"),
    subCount: document.getElementById("pod-mgr-sub-count"),
    subList: document.getElementById("pod-mgr-sub-list")
  };

  function setStatus(message, type = "") {
    if (!els.statusBanner) return;
    if (!message) {
      els.statusBanner.classList.add("hidden");
      return;
    }
    els.statusBanner.textContent = message;
    els.statusBanner.classList.remove("hidden", "warn", "err");
    if (type) els.statusBanner.classList.add(type);
  }

  function updateSaveButtonUI() {
    if (!els.btnSave) return;
    els.btnSave.textContent = dirty ? "保存更改并触发刷新 *" : "保存更改并触发刷新";
  }

  function resetManualForm() {
    if (els.editIndex) els.editIndex.value = "";
    if (els.nameInput) els.nameInput.value = "";
    if (els.urlInput) els.urlInput.value = "";
    if (els.tagInput) els.tagInput.value = "";
    if (els.limitInput) els.limitInput.value = "6";
    if (els.btnAdd) els.btnAdd.textContent = "+ 添加订阅";
    els.btnCancelEdit?.classList.add("hidden");
  }

  function isUrlSubscribed(url) {
    const norm = normalizeFeedUrl(url);
    return podcastsDraft.some((p) => normalizeFeedUrl(p.url) === norm);
  }

  function renderSearchResults() {
    if (!els.searchResultsBox) return;
    if (searchResults.length === 0) {
      els.searchResultsBox.innerHTML = "";
      return;
    }

    els.searchResultsBox.innerHTML = searchResults
      .map((item, idx) => {
        const subscribed = isUrlSubscribed(item.feedUrl);
        const host = getHostname(item.feedUrl);
        const xmWarn = isXimalayaUrl(item.feedUrl)
          ? `<div class="pod-mgr-warn">⚠️ 喜马拉雅音频源网页端可能受限（403），如遇无法播放推荐改贴该节目小宇宙链接</div>`
          : "";
        return `
          <div class="pod-search-item">
            ${
              item.artwork
                ? `<img class="pod-cover-img pod-cover-search" src="${escapeHtml(item.artwork)}" alt="${escapeHtml(item.title)}" loading="lazy" />`
                : `<div class="pod-cover-fallback pod-cover-search">🎙️</div>`
            }
            <div class="pod-search-info">
              <div class="pod-search-title">${escapeHtml(item.title)}</div>
              <div class="pod-search-meta">
                <span>${escapeHtml(item.artist || "未知作者")}</span>
                ${item.genre ? `<span>· ${escapeHtml(item.genre)}</span>` : ""}
                ${host ? `<span class="feed-source-tag">${escapeHtml(host)}</span>` : ""}
              </div>
              ${xmWarn}
            </div>
            <div class="pod-search-actions">
              <button class="btn ${subscribed ? "btn-secondary" : "btn-primary"} btn-sm" data-pod-search-add="${idx}" type="button" ${subscribed ? "disabled" : ""}>
                ${subscribed ? "✓ 已订阅" : "+ 订阅"}
              </button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderSubscriptions() {
    if (!els.subList || !els.subCount) return;
    els.subCount.textContent = String(podcastsDraft.length);

    if (podcastsDraft.length === 0) {
      els.subList.innerHTML = `<p class="muted-text" style="margin:6px 0;">当前暂无已订阅播客，请在上方搜索或粘贴链接添加。</p>`;
      return;
    }

    els.subList.innerHTML = podcastsDraft
      .map((pod, idx) => {
        const isXyz = isXiaoyuzhouUrl(pod.url);
        const sourceTypeTag = isXyz ? "小宇宙" : "RSS";
        const host = getHostname(pod.url);
        return `
          <div class="pod-sub-item">
            <div class="pod-sub-main">
              <div class="pod-sub-title-row">
                <strong>${escapeHtml(pod.name)}</strong>
                <span class="feed-source-tag">${sourceTypeTag}</span>
                <span class="badge badge-neutral">${escapeHtml(pod.tag || "播客")}</span>
                <span class="muted-text" style="font-size:0.78rem;">抓 ${Number(pod.limit || 6)} 集</span>
              </div>
              <div class="pod-sub-url">${escapeHtml(host ? `${host} · ` : "")}${escapeHtml(pod.url)}</div>
            </div>
            <div class="pod-sub-actions">
              <button class="btn btn-ghost btn-sm" data-pod-sub-edit="${idx}" type="button">编辑</button>
              <button class="btn btn-danger-ghost btn-sm" data-pod-sub-del="${idx}" type="button">退订</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  async function runPodcastSearch() {
    const query = (els.searchInput?.value || "").trim();
    if (!query) {
      showToast("请输入播客名称或关键词", true);
      els.searchInput?.focus();
      return;
    }

    const country = els.countrySelect?.value || "cn";
    const limit = 10;
    const apiUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(
      query
    )}&media=podcast&limit=${limit}${country ? `&country=${encodeURIComponent(country)}` : ""}`;

    els.btnSearch.disabled = true;
    els.btnSearch.textContent = "搜索中…";
    if (els.searchResultsBox) {
      els.searchResultsBox.innerHTML = `<p class="muted-text" style="padding:8px 0;">正在检索 Apple Podcasts 目录…</p>`;
    }

    try {
      const resp = await fetch(apiUrl);
      if (!resp.ok) {
        throw new Error(`搜索接口错误 (HTTP ${resp.status})`);
      }
      const data = await resp.json();
      const rawResults = Array.isArray(data.results) ? data.results : [];
      searchResults = rawResults
        .filter((r) => isValidHttpUrl(r.feedUrl))
        .map((r) => ({
          title: r.collectionName || r.trackName || "未命名播客",
          artist: r.artistName || "",
          genre: r.primaryGenreName || "播客",
          artwork: r.artworkUrl100 || r.artworkUrl60 || "",
          feedUrl: r.feedUrl
        }));

      if (searchResults.length === 0) {
        els.searchResultsBox.innerHTML = `<p class="muted-text" style="padding:8px 0;">未找到带公开 RSS 地址的匹配播客，可直接在下方粘贴小宇宙节目链接添加。</p>`;
        return;
      }
      renderSearchResults();
    } catch (err) {
      if (els.searchResultsBox) {
        els.searchResultsBox.innerHTML = `<p class="muted-text" style="padding:8px 0;">搜索失败：${escapeHtml(err.message)}</p>`;
      }
    } finally {
      els.btnSearch.disabled = false;
      els.btnSearch.textContent = "搜索";
    }
  }

  function addSubscription({ name, url, tag, limit }) {
    const cleanName = String(name || "").trim();
    const cleanUrl = String(url || "").trim();
    const cleanTag = String(tag || "").trim() || "播客";
    const parsedLimit = Math.min(20, Math.max(1, Number(limit) || 6));

    if (!cleanName || !isValidHttpUrl(cleanUrl)) {
      showToast("请填写有效的播客名称与 http/https 链接", true);
      return false;
    }

    const existingIds = new Set(podcastsDraft.map((p) => p.id).filter(Boolean));
    const editIdxRaw = els.editIndex?.value;
    if (editIdxRaw !== "") {
      const idx = Number(editIdxRaw);
      const target = podcastsDraft[idx];
      if (target) {
        const dupIdx = podcastsDraft.findIndex(
          (p, i) => i !== idx && normalizeFeedUrl(p.url) === normalizeFeedUrl(cleanUrl)
        );
        if (dupIdx >= 0) {
          showToast("该播客链接已在订阅列表中", true);
          return false;
        }
        podcastsDraft[idx] = {
          ...target,
          name: cleanName,
          category: "podcast",
          tag: cleanTag,
          url: cleanUrl,
          limit: parsedLimit
        };
        dirty = true;
        updateSaveButtonUI();
        resetManualForm();
        renderSubscriptions();
        renderSearchResults();
        setStatus("已更新订阅草稿，点击底部「保存更改并触发刷新」生效。", "warn");
        return true;
      }
    }

    if (isUrlSubscribed(cleanUrl)) {
      showToast("该播客已经在订阅列表中");
      return false;
    }

    podcastsDraft.push({
      id: buildPodcastId(cleanName, existingIds),
      name: cleanName,
      category: "podcast",
      tag: cleanTag,
      url: cleanUrl,
      limit: parsedLimit
    });
    dirty = true;
    updateSaveButtonUI();
    renderSubscriptions();
    renderSearchResults();
    setStatus(`已加入订阅列表（${cleanName}），点击底部「保存更改并触发刷新」后生效。`, "warn");
    return true;
  }

  function close() {
    if (dirty && !window.confirm("有尚未保存的播客订阅修改，确定直接关闭吗？")) {
      return;
    }
    els.modal?.classList.add("hidden");
  }

  async function open() {
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」中配置仓库与 Token", true);
      onOpenSettings?.();
      return;
    }

    searchResults = [];
    dirty = false;
    resetManualForm();
    updateSaveButtonUI();
    if (els.searchInput) els.searchInput.value = "";
    if (els.searchResultsBox) els.searchResultsBox.innerHTML = "";
    setStatus("正在从 GitHub 仓库读取现有播客订阅配置 (config/feeds.json)…");
    els.modal?.classList.remove("hidden");

    try {
      const res = await readRepoJsonFile(CONFIG_PATH);
      repoConfig = res.data && typeof res.data === "object" ? res.data : {};
      fileSha = res.sha || "";
      podcastsDraft = Array.isArray(repoConfig.podcasts)
        ? repoConfig.podcasts.map((p) => ({ ...p }))
        : [];
      renderSubscriptions();
      setStatus("");
      els.searchInput?.focus();
    } catch (err) {
      podcastsDraft = [];
      renderSubscriptions();
      setStatus(`读取订阅配置失败：${err.message}`, "err");
    }
  }

  async function saveToGitHub() {
    if (!repoConfig || !fileSha) {
      showToast("配置尚未加载完成，请先重新打开弹窗", true);
      return;
    }
    els.btnSave.disabled = true;
    setStatus("正在保存播客订阅到 GitHub 仓库 (config/feeds.json)…");
    try {
      const nextConfig = {
        ...repoConfig,
        podcasts: podcastsDraft
      };
      const res = await writeRepoJsonFile(
        CONFIG_PATH,
        nextConfig,
        fileSha,
        "chore(podcasts): update podcast subscriptions from web dashboard"
      );
      repoConfig = nextConfig;
      fileSha = res.sha;
      dirty = false;
      updateSaveButtonUI();
      setStatus("");
      els.modal?.classList.add("hidden");
      showToast("已保存播客订阅！GitHub 后台正在自动抓取新节目，约 30~60 秒更新");
      onSubscriptionsSaved?.();
    } catch (err) {
      setStatus(`保存失败：${err.message}`, "err");
      showToast(`保存失败：${err.message}`, true);
    } finally {
      els.btnSave.disabled = false;
    }
  }

  // Event wiring
  els.btnClose?.addEventListener("click", close);
  els.btnDoneClose?.addEventListener("click", close);
  els.modal?.addEventListener("click", (e) => {
    if (e.target === els.modal) close();
  });

  els.btnSearch?.addEventListener("click", runPodcastSearch);
  els.searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runPodcastSearch();
    }
  });

  els.searchResultsBox?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pod-search-add]");
    if (!btn) return;
    const item = searchResults[Number(btn.dataset.podSearchAdd)];
    if (!item) return;
    addSubscription({
      name: item.title,
      url: item.feedUrl,
      tag: item.genre || "播客",
      limit: 6
    });
  });

  els.btnAdd?.addEventListener("click", () => {
    const ok = addSubscription({
      name: els.nameInput?.value,
      url: els.urlInput?.value,
      tag: els.tagInput?.value || "播客",
      limit: els.limitInput?.value || 6
    });
    if (ok) resetManualForm();
  });

  els.btnCancelEdit?.addEventListener("click", resetManualForm);

  els.subList?.addEventListener("click", (e) => {
    const editBtn = e.target.closest("[data-pod-sub-edit]");
    if (editBtn) {
      const idx = Number(editBtn.dataset.podSubEdit);
      const pod = podcastsDraft[idx];
      if (!pod) return;
      if (els.editIndex) els.editIndex.value = String(idx);
      if (els.nameInput) els.nameInput.value = pod.name || "";
      if (els.urlInput) els.urlInput.value = pod.url || "";
      if (els.tagInput) els.tagInput.value = pod.tag || "";
      if (els.limitInput) els.limitInput.value = String(pod.limit || 6);
      if (els.btnAdd) els.btnAdd.textContent = "更新此条";
      els.btnCancelEdit?.classList.remove("hidden");
      els.nameInput?.focus();
      return;
    }

    const delBtn = e.target.closest("[data-pod-sub-del]");
    if (delBtn) {
      const idx = Number(delBtn.dataset.podSubDel);
      const pod = podcastsDraft[idx];
      if (!pod) return;
      podcastsDraft.splice(idx, 1);
      if (els.editIndex?.value === String(idx)) {
        resetManualForm();
      }
      dirty = true;
      updateSaveButtonUI();
      renderSubscriptions();
      renderSearchResults();
      setStatus(`已移除「${pod.name}」，点击底部「保存更改并触发刷新」生效。`, "warn");
    }
  });

  els.btnSave?.addEventListener("click", saveToGitHub);

  return {
    open,
    close
  };
}
