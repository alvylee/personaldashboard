import {
  isGitHubConnected,
  pullPrivatePodcastBundle,
  savePrivatePodcastConfig,
  triggerWorkflow
} from "./github_api.js?v=14";

const STARTER_PODCASTS = [
  {
    id: "podcast_sheng_espresso",
    name: "声动早咖啡",
    category: "podcast",
    tag: "商业科技",
    url: "https://www.xiaoyuzhoufm.com/podcast/60de7c003dd577b40d5a40f3",
    limit: 6
  },
  {
    id: "podcast_sv101",
    name: "硅谷101",
    category: "podcast",
    tag: "科技创投",
    url: "https://feeds.fireside.fm/sv101/rss",
    limit: 6
  },
  {
    id: "podcast_daopub",
    name: "津津乐道",
    category: "podcast",
    tag: "泛科技",
    url: "https://feeds.daopub.com/all.xml",
    limit: 6
  },
  {
    id: "podcast_lexfridman",
    name: "Lex Fridman Podcast",
    category: "podcast",
    tag: "英文深度",
    url: "https://lexfridman.com/feed/podcast/",
    limit: 6
  },
  {
    id: "podcast_latentspace",
    name: "Latent Space",
    category: "podcast",
    tag: "AI 工程",
    url: "https://api.substack.com/feed/podcast/1084089.rss",
    limit: 6
  }
];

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

function extractApplePodcastId(url) {
  const m = /(?:podcasts|itunes)\.apple\.com\/.*?\bid(\d+)/i.exec(String(url || ""));
  return m ? m[1] : "";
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

async function lookupApplePodcastById(podId) {
  const resp = await fetch(
    `https://itunes.apple.com/lookup?id=${encodeURIComponent(podId)}&entity=podcast`
  );
  if (!resp.ok) {
    throw new Error(`Apple Podcasts 查询失败 (HTTP ${resp.status})`);
  }
  const data = await resp.json();
  const raw = Array.isArray(data.results) ? data.results[0] : null;
  if (!raw || !isValidHttpUrl(raw.feedUrl)) {
    throw new Error("未在该 Apple Podcasts 链接下找到公开 RSS 订阅地址");
  }
  return {
    title: raw.collectionName || raw.trackName || "未命名播客",
    artist: raw.artistName || "",
    genre: raw.primaryGenreName || "播客",
    artwork: raw.artworkUrl100 || raw.artworkUrl60 || "",
    feedUrl: raw.feedUrl
  };
}

export function createPodcastManagerModule({
  showToast,
  onOpenSettings,
  onSubscriptionsSaved
}) {
  let podcastsDraft = [];
  let searchResults = [];
  let loaded = false;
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
    btnImportDefaults: document.getElementById("btn-pod-mgr-import-defaults"),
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
    els.btnSave.textContent = dirty
      ? "私密保存并抓取更新 *"
      : "私密保存并抓取更新";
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
    els.btnImportDefaults?.classList.toggle("hidden", podcastsDraft.length > 0);

    if (podcastsDraft.length === 0) {
      els.subList.innerHTML = `<p class="muted-text" style="margin:6px 0;">当前 Private Gist 中暂无已订阅播客。你可以在上方搜索、粘贴 Apple Podcasts / 小宇宙 / RSS 链接，或直接点击右上角导入 5 档推荐播客。</p>`;
      return;
    }

    els.subList.innerHTML = podcastsDraft
      .map((pod, idx) => {
        const sourceTypeTag = isXiaoyuzhouUrl(pod.url)
          ? "小宇宙"
          : extractApplePodcastId(pod.url)
            ? "Apple Podcasts"
            : "RSS";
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
      showToast("请输入播客名称、英文关键词或粘贴播客链接", true);
      els.searchInput?.focus();
      return;
    }

    els.btnSearch.disabled = true;
    els.btnSearch.textContent = "搜索中…";
    if (els.searchResultsBox) {
      els.searchResultsBox.innerHTML = `<p class="muted-text" style="padding:8px 0;">正在检索 Apple Podcasts 目录…</p>`;
    }

    try {
      const appleId = extractApplePodcastId(query);
      if (appleId) {
        const resolved = await lookupApplePodcastById(appleId);
        searchResults = [resolved];
        renderSearchResults();
        return;
      }

      if (isXiaoyuzhouUrl(query)) {
        if (els.urlInput) els.urlInput.value = query;
        if (els.nameInput && !els.nameInput.value.trim()) {
          els.nameInput.focus();
        }
        searchResults = [];
        els.searchResultsBox.innerHTML = `<p class="muted-text" style="padding:8px 0;">已识别小宇宙链接并填入下方「手动添加」表单，请填写播客名称后点击 <strong>+ 添加订阅</strong>。</p>`;
        return;
      }

      const region = els.countrySelect?.value || "both";
      const countries = region === "both" ? ["cn", "us"] : [region];
      const responses = await Promise.all(
        countries.map((cc) =>
          fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(
              query
            )}&media=podcast&limit=8&country=${encodeURIComponent(cc)}`
          ).then((resp) => {
            if (!resp.ok) throw new Error(`搜索接口错误 (HTTP ${resp.status})`);
            return resp.json();
          })
        )
      );

      const seenUrls = new Set();
      const merged = [];
      for (const data of responses) {
        const rawResults = Array.isArray(data.results) ? data.results : [];
        for (const r of rawResults) {
          if (!isValidHttpUrl(r.feedUrl)) continue;
          const norm = normalizeFeedUrl(r.feedUrl);
          if (seenUrls.has(norm)) continue;
          seenUrls.add(norm);
          merged.push({
            title: r.collectionName || r.trackName || "未命名播客",
            artist: r.artistName || "",
            genre: r.primaryGenreName || "播客",
            artwork: r.artworkUrl100 || r.artworkUrl60 || "",
            feedUrl: r.feedUrl
          });
        }
      }

      searchResults = merged.slice(0, 12);
      if (searchResults.length === 0) {
        els.searchResultsBox.innerHTML = `<p class="muted-text" style="padding:8px 0;">未找到带公开 RSS 地址的匹配播客，可直接在下方粘贴 Apple Podcasts / 小宇宙 / RSS 链接添加。</p>`;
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
        setStatus("已更新私密订阅草稿，点击底部「私密保存并抓取更新」生效。", "warn");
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
    setStatus(`已加入私密订阅列表（${cleanName}），点击底部「私密保存并抓取更新」生效。`, "warn");
    return true;
  }

  function importStarterPodcasts() {
    let added = 0;
    for (const pod of STARTER_PODCASTS) {
      if (!isUrlSubscribed(pod.url)) {
        podcastsDraft.push({ ...pod });
        added += 1;
      }
    }
    if (added > 0) {
      dirty = true;
      updateSaveButtonUI();
      renderSubscriptions();
      renderSearchResults();
      setStatus(`已导入 ${added} 档推荐播客到私密订阅草稿，点击底部「私密保存并抓取更新」生效。`, "warn");
    }
  }

  function close() {
    if (dirty && !window.confirm("有尚未保存的播客订阅修改，确定直接关闭吗？")) {
      return;
    }
    els.modal?.classList.add("hidden");
  }

  async function open() {
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」中配置仓库与 Token（播客订阅加密保存在 Private Gist）", true);
      onOpenSettings?.();
      return;
    }

    searchResults = [];
    loaded = false;
    dirty = false;
    resetManualForm();
    updateSaveButtonUI();
    if (els.searchInput) els.searchInput.value = "";
    if (els.searchResultsBox) els.searchResultsBox.innerHTML = "";
    setStatus("正在从你的 Private Gist 读取私密播客订阅列表…");
    els.modal?.classList.remove("hidden");

    try {
      const bundle = await pullPrivatePodcastBundle();
      const cfgPodcasts = bundle?.podcastConfig?.podcasts;
      podcastsDraft = Array.isArray(cfgPodcasts) ? cfgPodcasts.map((p) => ({ ...p })) : [];
      loaded = true;
      renderSubscriptions();
      setStatus("");
      els.searchInput?.focus();
    } catch (err) {
      podcastsDraft = [];
      renderSubscriptions();
      setStatus(`读取 Private Gist 订阅失败：${err.message}`, "err");
    }
  }

  async function saveToGist() {
    if (!loaded) {
      showToast("订阅配置尚未加载完成，请稍候或重新打开弹窗", true);
      return;
    }
    els.btnSave.disabled = true;
    setStatus("正在保存私密播客订阅到 Private Gist，并触发后台抓取…");
    try {
      await savePrivatePodcastConfig(podcastsDraft);
      await triggerWorkflow("fetch-feeds.yml");
      dirty = false;
      updateSaveButtonUI();
      setStatus("");
      els.modal?.classList.add("hidden");
      showToast("已私密保存播客订阅！后台正在抓取最新单集（约 30~60 秒更新）");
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

  els.btnAdd?.addEventListener("click", async () => {
    let rawName = (els.nameInput?.value || "").trim();
    let rawUrl = (els.urlInput?.value || "").trim();
    let rawTag = (els.tagInput?.value || "").trim();
    const limitVal = els.limitInput?.value || 6;

    const appleId = extractApplePodcastId(rawUrl);
    if (appleId) {
      els.btnAdd.disabled = true;
      els.btnAdd.textContent = "解析中…";
      try {
        const resolved = await lookupApplePodcastById(appleId);
        rawUrl = resolved.feedUrl;
        if (!rawName) rawName = resolved.title;
        if (!rawTag) rawTag = resolved.genre || "播客";
      } catch (err) {
        showToast(err.message, true);
        els.btnAdd.disabled = false;
        els.btnAdd.textContent = els.editIndex?.value !== "" ? "更新此条" : "+ 添加订阅";
        return;
      } finally {
        els.btnAdd.disabled = false;
        els.btnAdd.textContent = els.editIndex?.value !== "" ? "更新此条" : "+ 添加订阅";
      }
    }

    const ok = addSubscription({
      name: rawName,
      url: rawUrl,
      tag: rawTag || "播客",
      limit: limitVal
    });
    if (ok) resetManualForm();
  });

  els.btnCancelEdit?.addEventListener("click", resetManualForm);
  els.btnImportDefaults?.addEventListener("click", importStarterPodcasts);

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
      setStatus(`已移除「${pod.name}」，点击底部「私密保存并抓取更新」生效。`, "warn");
    }
  });

  els.btnSave?.addEventListener("click", saveToGist);

  return {
    open,
    close
  };
}
