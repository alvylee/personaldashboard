import { isGitHubConnected } from "./github_api.js?v=34";

const SCRATCHPAD_KEY = "daily_hub_scratchpad_v1";

function formatClock(ts) {
  if (!ts) return "";
  try {
    const dt = new Date(ts);
    if (Number.isNaN(dt.getTime())) return "";
    const hh = String(dt.getHours()).padStart(2, "0");
    const mm = String(dt.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  } catch {
    return "";
  }
}

export function createScratchpadModule({ showToast, onStateChange, onOpenSettings }) {
  let state = loadLocalState();
  let saveTimer = null;
  let dirtyPending = false;

  const els = {
    meta: document.getElementById("scratchpad-meta"),
    lockedNotice: document.getElementById("scratchpad-locked"),
    unlockBtn: document.getElementById("btn-unlock-scratchpad"),
    body: document.getElementById("scratchpad-body"),
    textarea: document.getElementById("scratchpad-input"),
    copyBtn: document.getElementById("btn-scratchpad-copy"),
    clearBtn: document.getElementById("btn-scratchpad-clear")
  };

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(SCRATCHPAD_KEY);
      if (!raw) return { content: "", updatedAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        content: typeof parsed.content === "string" ? parsed.content : "",
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { content: "", updatedAt: 0 };
    }
  }

  function saveLocalState() {
    try {
      localStorage.setItem(SCRATCHPAD_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }

  function getState() {
    return state;
  }

  function updateMeta(statusPrefix = "") {
    if (!els.meta) return;
    const len = state.content.length;
    const clock = formatClock(state.updatedAt);
    if (!isGitHubConnected()) {
      els.meta.textContent = "已锁定 · 仅保存于 Private Gist";
      return;
    }
    if (statusPrefix) {
      els.meta.textContent = `${statusPrefix} · ${len} 字`;
      return;
    }
    els.meta.textContent = clock
      ? `自动保存至云端 · ${clock} · ${len} 字`
      : `自动保存至云端 · ${len} 字`;
  }

  function render() {
    const unlocked = isGitHubConnected();
    els.lockedNotice?.classList.toggle("hidden", unlocked);
    els.body?.classList.toggle("hidden", !unlocked);
    if (els.copyBtn) els.copyBtn.disabled = !unlocked;
    if (els.clearBtn) els.clearBtn.disabled = !unlocked;

    if (unlocked && els.textarea && document.activeElement !== els.textarea) {
      els.textarea.value = state.content;
    }
    updateMeta();
  }

  function applyRemoteState(remote) {
    if (!remote || typeof remote !== "object") return;
    const remoteContent = typeof remote.content === "string" ? remote.content : "";
    const remoteUpdated = Number(remote.updatedAt || Date.now());
    state = {
      content: remoteContent,
      updatedAt: remoteUpdated
    };
    dirtyPending = false;
    saveLocalState();
    render();
  }

  function commitContentNow(syncRemote = true) {
    clearTimeout(saveTimer);
    dirtyPending = false;
    if (els.textarea) {
      state.content = els.textarea.value;
    }
    state.updatedAt = Date.now();
    saveLocalState();
    updateMeta();
    if (syncRemote) {
      onStateChange?.();
    }
  }

  els.unlockBtn?.addEventListener("click", () => {
    onOpenSettings?.();
  });

  els.textarea?.addEventListener("input", () => {
    state.content = els.textarea.value;
    state.updatedAt = Date.now();
    dirtyPending = true;
    saveLocalState();
    updateMeta("正在输入…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      commitContentNow(true);
    }, 450);
  });

  els.textarea?.addEventListener("blur", () => {
    if (dirtyPending) {
      commitContentNow(true);
    }
  });

  els.textarea?.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      commitContentNow(true);
      showToast("随手便签已保存到云端");
    }
  });

  els.copyBtn?.addEventListener("click", async () => {
    const text = els.textarea?.value || state.content;
    if (!text) {
      showToast("便签内容为空", true);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast("已复制便签内容");
    } catch {
      els.textarea?.select();
      document.execCommand("copy");
      showToast("已复制便签内容");
    }
  });

  els.clearBtn?.addEventListener("click", () => {
    if (!state.content && !(els.textarea?.value || "")) return;
    if (!window.confirm("确定要清空当前随手便签内容吗？")) return;
    if (els.textarea) els.textarea.value = "";
    state.content = "";
    commitContentNow(true);
    showToast("已清空随手便签");
  });

  return {
    render,
    getState,
    applyRemoteState
  };
}
