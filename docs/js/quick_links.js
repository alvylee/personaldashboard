import { isGitHubConnected } from "./github_api.js?v=45";
import { DRAG_HANDLE_SVG, enableDragSort } from "./drag_sort.js?v=45";

const QUICK_LINKS_KEY = "daily_hub_quick_links_v1";

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
      ? ""
      : `https://${trimmed}`;
  if (!candidate) return "";
  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function getFaviconUrl(url) {
  const host = getHostname(url);
  if (!host) return "";
  return `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(host)}`;
}

function sanitizeLink(raw, idx = 0) {
  if (!raw || typeof raw !== "object") return null;
  const url = normalizeHttpUrl(raw.url);
  const name = String(raw.name || "").trim() || getHostname(url);
  if (!url || !name) return null;
  const id = String(raw.id || `ql_${Date.now()}_${idx}`);
  return { id, name, url };
}

export function createQuickLinksModule({ showToast, onStateChange, onOpenSettings }) {
  let state = loadLocalState();
  let editingId = "";

  const els = {
    meta: document.getElementById("quick-links-meta"),
    grid: document.getElementById("quick-links-grid"),
    manageBtn: document.getElementById("btn-manage-quick-links"),
    modal: document.getElementById("quick-links-modal"),
    closeBtn: document.getElementById("btn-close-ql-mgr"),
    doneBtn: document.getElementById("btn-ql-mgr-done"),
    form: document.getElementById("ql-form"),
    nameInput: document.getElementById("ql-name-input"),
    urlInput: document.getElementById("ql-url-input"),
    submitBtn: document.getElementById("btn-ql-submit"),
    cancelEditBtn: document.getElementById("btn-ql-cancel-edit"),
    subCount: document.getElementById("ql-sub-count"),
    subList: document.getElementById("ql-sub-list")
  };

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(QUICK_LINKS_KEY);
      if (!raw) return { items: [], updatedAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        items: Array.isArray(parsed.items)
          ? parsed.items.map((item, idx) => sanitizeLink(item, idx)).filter(Boolean)
          : [],
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { items: [], updatedAt: 0 };
    }
  }

  function saveLocalState() {
    try {
      localStorage.setItem(QUICK_LINKS_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }

  function getState() {
    return state;
  }

  function applyRemoteState(remote) {
    if (!remote || typeof remote !== "object") return;
    state = {
      items: Array.isArray(remote.items)
        ? remote.items.map((item, idx) => sanitizeLink(item, idx)).filter(Boolean)
        : [],
      updatedAt: Number(remote.updatedAt || Date.now())
    };
    saveLocalState();
    render();
    renderModalList();
  }

  function commitMutation(toastMsg) {
    state.updatedAt = Date.now();
    saveLocalState();
    onStateChange?.();
    render();
    renderModalList();
    if (toastMsg) showToast(toastMsg);
  }

  function reorderLinks(fromIdx, toIdx) {
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= state.items.length ||
      toIdx >= state.items.length
    ) {
      return;
    }
    const copy = [...state.items];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    state.items = copy;
    commitMutation("");
  }

  function render() {
    if (!els.grid) return;

    if (!isGitHubConnected()) {
      if (els.meta) {
        els.meta.textContent = "私密常用网址已锁定";
      }
      els.grid.innerHTML = `
        <div class="weather-inline-notice">
          <span>🔒 为保护个人常用入口隐私，连接右上角 GitHub Token 后显示并同步常用网址</span>
          <button id="btn-unlock-ql-inline" class="btn btn-secondary btn-sm" type="button">连接解锁</button>
        </div>
      `;
      document.getElementById("btn-unlock-ql-inline")?.addEventListener("click", () => {
        onOpenSettings?.();
      });
      return;
    }

    if (els.meta) {
      els.meta.textContent = state.items.length
        ? `已保存 ${state.items.length} 个常用入口 · 拖动可排序`
        : "添加常用网站图标直达（仅存 Private Gist）";
    }

    if (state.items.length === 0) {
      els.grid.innerHTML = `
        <div class="weather-inline-notice">
          <span>还没有常用直达网址，添加后即可像浏览器主页一样一键打开（私密同步）。</span>
          <button id="btn-empty-manage-ql" class="btn btn-primary btn-sm" type="button">+ 添加常用网址</button>
        </div>
      `;
      document.getElementById("btn-empty-manage-ql")?.addEventListener("click", openManager);
      return;
    }

    els.grid.innerHTML = state.items
      .map((item) => {
        const iconUrl = getFaviconUrl(item.url);
        const host = getHostname(item.url);
        const initial = escapeHtml((item.name || host || "?").slice(0, 1).toUpperCase());
        const iconHtml = iconUrl
          ? `<img class="ql-favicon" src="${escapeHtml(iconUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';" /><span class="ql-favicon-fallback" style="display:none">${initial}</span>`
          : `<span class="ql-favicon-fallback">${initial}</span>`;

        return `
          <a class="quick-link-pill" data-ql-id="${escapeHtml(item.id)}" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(item.name)} (${escapeHtml(host)}) · 按住拖动可排序">
            <span class="drag-handle ql-drag-handle" aria-hidden="true">${DRAG_HANDLE_SVG}</span>
            ${iconHtml}
            <span class="ql-name">${escapeHtml(item.name)}</span>
          </a>
        `;
      })
      .join("");
  }

  function resetForm() {
    editingId = "";
    if (els.nameInput) els.nameInput.value = "";
    if (els.urlInput) els.urlInput.value = "";
    if (els.submitBtn) els.submitBtn.textContent = "+ 添加";
    els.cancelEditBtn?.classList.add("hidden");
  }

  function renderModalList() {
    if (!els.subList || !els.subCount) return;
    els.subCount.textContent = String(state.items.length);
    if (state.items.length === 0) {
      els.subList.innerHTML = `<p class="muted-text" style="margin:6px 0;">暂无常用网址，请在上方填写名称和网址添加。</p>`;
      return;
    }

    els.subList.innerHTML = state.items
      .map((item, idx) => {
        const host = getHostname(item.url);
        const iconUrl = getFaviconUrl(item.url);
        const initial = escapeHtml((item.name || host || "?").slice(0, 1).toUpperCase());
        return `
          <div class="pod-sub-item">
            <span class="drag-handle" title="按住拖动排序" aria-label="按住拖动排序">${DRAG_HANDLE_SVG}</span>
            ${
              iconUrl
                ? `<img class="ql-favicon ql-favicon-lg" src="${escapeHtml(iconUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';" /><span class="ql-favicon-fallback ql-favicon-lg" style="display:none">${initial}</span>`
                : `<span class="ql-favicon-fallback ql-favicon-lg">${initial}</span>`
            }
            <div class="pod-sub-main">
              <div class="pod-sub-title-row">
                <strong>${idx + 1}. ${escapeHtml(item.name)}</strong>
              </div>
              <div class="pod-sub-url">${escapeHtml(item.url)}</div>
            </div>
            <div class="pod-sub-actions">
              <button class="btn btn-ghost btn-sm" data-ql-edit="${escapeHtml(item.id)}" type="button">编辑</button>
              <button class="btn btn-danger-ghost btn-sm" data-ql-del="${escapeHtml(item.id)}" type="button">移除</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function openManager() {
    if (!isGitHubConnected()) {
      showToast("请先连接右上角 GitHub Token，常用网址将私密保存在 Private Gist 中", true);
      onOpenSettings?.();
      return;
    }
    resetForm();
    renderModalList();
    els.modal?.classList.remove("hidden");
    els.nameInput?.focus();
  }

  function closeManager() {
    els.modal?.classList.add("hidden");
    resetForm();
  }

  els.manageBtn?.addEventListener("click", openManager);
  els.closeBtn?.addEventListener("click", closeManager);
  els.doneBtn?.addEventListener("click", closeManager);
  els.modal?.addEventListener("click", (e) => {
    if (e.target === els.modal) closeManager();
  });

  els.cancelEditBtn?.addEventListener("click", resetForm);

  els.form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const rawUrl = els.urlInput?.value || "";
    const normalized = normalizeHttpUrl(rawUrl);
    if (!normalized) {
      showToast("请输入有效的 http / https 网址", true);
      els.urlInput?.focus();
      return;
    }
    const name = (els.nameInput?.value || "").trim() || getHostname(normalized);
    if (editingId) {
      const target = state.items.find((it) => it.id === editingId);
      if (target) {
        target.name = name;
        target.url = normalized;
        resetForm();
        commitMutation(`已更新「${name}」`);
        return;
      }
    }

    const newItem = {
      id: `ql_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      url: normalized
    };
    state.items.push(newItem);
    resetForm();
    commitMutation(`已添加常用直达「${name}」`);
  });

  els.subList?.addEventListener("click", (e) => {
    const editBtn = e.target.closest("[data-ql-edit]");
    if (editBtn) {
      const item = state.items.find((it) => it.id === editBtn.dataset.qlEdit);
      if (!item) return;
      editingId = item.id;
      if (els.nameInput) els.nameInput.value = item.name;
      if (els.urlInput) els.urlInput.value = item.url;
      if (els.submitBtn) els.submitBtn.textContent = "保存修改";
      els.cancelEditBtn?.classList.remove("hidden");
      els.nameInput?.focus();
      return;
    }

    const delBtn = e.target.closest("[data-ql-del]");
    if (delBtn) {
      const id = delBtn.dataset.qlDel;
      const target = state.items.find((it) => it.id === id);
      if (!target) return;
      state.items = state.items.filter((it) => it.id !== id);
      if (editingId === id) resetForm();
      commitMutation(`已移除「${target.name}」`);
    }
  });

  enableDragSort(els.grid, {
    itemSelector: ".quick-link-pill[data-ql-id]",
    handleSelector: ".ql-drag-handle",
    ignoreSelector: "button, input, select, textarea",
    axis: "both",
    onReorder: reorderLinks
  });

  enableDragSort(els.subList, {
    itemSelector: ".pod-sub-item",
    handleSelector: ".drag-handle",
    ignoreSelector: "button, a, input",
    axis: "y",
    onReorder: reorderLinks
  });

  return {
    render,
    getState,
    applyRemoteState,
    openManager
  };
}
