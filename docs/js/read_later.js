import { isGitHubConnected } from "./github_api.js?v=47";

const READ_LATER_STORAGE_KEY = "daily_hub_read_later_v1";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(s)) return `https://${s}`;
  return "";
}

function deriveTitleFromUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "").slice(0, 36);
    return path ? `${host}${path}` : host;
  } catch {
    return url.slice(0, 40);
  }
}

function getDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function genId() {
  return `rl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function createReadLaterModule({ showToast, onStateChange, onOpenSettings }) {
  let state = loadLocalState();
  let filterMode = "active";
  let showAll = false;

  const els = {
    meta: document.getElementById("read-later-meta"),
    locked: document.getElementById("read-later-locked"),
    unlockBtn: document.getElementById("btn-unlock-read-later"),
    body: document.getElementById("read-later-body"),
    form: document.getElementById("read-later-form"),
    urlInput: document.getElementById("rl-url-input"),
    titleInput: document.getElementById("rl-title-input"),
    tagSelect: document.getElementById("rl-tag-select"),
    filters: document.getElementById("rl-filter-chips"),
    list: document.getElementById("read-later-list")
  };

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(READ_LATER_STORAGE_KEY);
      if (!raw) return { items: [], updatedAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        items: Array.isArray(parsed.items)
          ? parsed.items.filter((x) => x && x.url)
          : [],
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { items: [], updatedAt: 0 };
    }
  }

  function saveLocalState() {
    state.updatedAt = Date.now();
    try {
      localStorage.setItem(READ_LATER_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
    onStateChange?.();
  }

  function getState() {
    return state;
  }

  function applyRemoteState(remote) {
    if (!remote || typeof remote !== "object") return;
    state = {
      items: Array.isArray(remote.items)
        ? remote.items.filter((x) => x && x.url)
        : [],
      updatedAt: Number(remote.updatedAt || Date.now())
    };
    try {
      localStorage.setItem(READ_LATER_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore
    }
    render();
  }

  function addQuickUrl(rawUrl, customTitle = "", tag = "文章") {
    if (!isGitHubConnected()) {
      showToast("请先连接 GitHub Token，稍后阅读箱将私密保存于 Private Gist", true);
      onOpenSettings?.();
      return false;
    }
    const url = normalizeUrl(rawUrl);
    if (!url) {
      showToast("请输入有效的 http/https 链接", true);
      return false;
    }
    const existing = state.items.find((x) => x.url === url);
    if (existing) {
      existing.archived = false;
      existing.addedAt = Date.now();
      if (customTitle) existing.title = customTitle.slice(0, 80);
      saveLocalState();
      filterMode = "active";
      render();
      showToast("该链接已在阅读箱中，已置顶待读");
      return true;
    }
    const item = {
      id: genId(),
      url,
      title: String(customTitle || "").trim().slice(0, 80) || deriveTitleFromUrl(url),
      tag: String(tag || "文章").trim().slice(0, 10) || "文章",
      archived: false,
      addedAt: Date.now()
    };
    state.items.unshift(item);
    saveLocalState();
    filterMode = "active";
    render();
    showToast(`🔖 已存入稍后阅读：${item.title}`);
    return true;
  }

  function render() {
    const unlocked = isGitHubConnected();
    els.locked?.classList.toggle("hidden", unlocked);
    els.body?.classList.toggle("hidden", !unlocked);

    const activeItems = state.items.filter((x) => !x.archived);
    const archivedItems = state.items.filter((x) => x.archived);

    if (els.meta) {
      els.meta.textContent = unlocked
        ? `待读 ${activeItems.length} · 已归档 ${archivedItems.length} · 私密同步`
        : "已锁定 · 仅存 Private Gist";
    }
    if (!unlocked) return;

    if (els.filters) {
      els.filters.innerHTML = `
        <button type="button" class="chip ${filterMode === "active" ? "active" : ""}" data-rl-filter="active">待读 (${activeItems.length})</button>
        <button type="button" class="chip ${filterMode === "archived" ? "active" : ""}" data-rl-filter="archived">已归档 (${archivedItems.length})</button>
      `;
    }

    const pool = filterMode === "archived" ? archivedItems : activeItems;
    const limit = showAll ? pool.length : 8;
    const visible = pool.slice(0, limit);

    if (!els.list) return;
    if (!visible.length) {
      els.list.innerHTML = `<p class="muted-text" style="margin:6px 0;">${
        filterMode === "archived"
          ? "还没有已归档的阅读记录。"
          : "阅读箱是空的。在上方粘贴链接，或按 ⌘K 直接粘贴网址收藏。"
      }</p>`;
      return;
    }

    const rowsHtml = visible
      .map((it) => {
        const domain = escapeHtml(getDomain(it.url));
        const toggleTitle = it.archived ? "恢复到待读" : "标为已读并归档";
        const toggleIcon = it.archived ? "↩" : "✓";
        return `
          <div class="read-later-item ${it.archived ? "is-archived" : ""}">
            <div class="rl-item-main">
              <a href="${escapeHtml(it.url)}" target="_blank" rel="noopener noreferrer" class="rl-item-title">${escapeHtml(it.title || it.url)}</a>
              <div class="rl-item-meta">
                <span class="rl-tag-pill">${escapeHtml(it.tag || "文章")}</span>
                ${domain ? `<span class="muted-text">${domain}</span>` : ""}
              </div>
            </div>
            <div class="rl-item-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-rl-toggle="${escapeHtml(it.id)}" title="${toggleTitle}">${toggleIcon}</button>
              <button type="button" class="btn btn-danger-ghost btn-sm" data-rl-del="${escapeHtml(it.id)}" title="删除">✕</button>
            </div>
          </div>
        `;
      })
      .join("");

    const moreBtn =
      pool.length > 8
        ? `<button type="button" class="btn btn-link btn-sm" data-rl-more="1">${showAll ? "收起" : `展开全部 (${pool.length})`}</button>`
        : "";

    els.list.innerHTML = `${rowsHtml}${moreBtn}`;
  }

  els.unlockBtn?.addEventListener("click", () => onOpenSettings?.());

  els.form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const ok = addQuickUrl(
      els.urlInput?.value || "",
      els.titleInput?.value || "",
      els.tagSelect?.value || "文章"
    );
    if (ok) {
      if (els.urlInput) els.urlInput.value = "";
      if (els.titleInput) els.titleInput.value = "";
    }
  });

  els.filters?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-rl-filter]");
    if (!btn) return;
    filterMode = btn.dataset.rlFilter || "active";
    showAll = false;
    render();
  });

  els.list?.addEventListener("click", (e) => {
    const toggleBtn = e.target.closest("[data-rl-toggle]");
    if (toggleBtn) {
      const id = toggleBtn.dataset.rlToggle;
      const item = state.items.find((x) => x.id === id);
      if (!item) return;
      item.archived = !item.archived;
      saveLocalState();
      render();
      return;
    }
    const delBtn = e.target.closest("[data-rl-del]");
    if (delBtn) {
      const id = delBtn.dataset.rlDel;
      state.items = state.items.filter((x) => x.id !== id);
      saveLocalState();
      render();
      return;
    }
    if (e.target.closest("[data-rl-more]")) {
      showAll = !showAll;
      render();
    }
  });

  return { render, getState, applyRemoteState, addQuickUrl };
}
