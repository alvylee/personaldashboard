import { isGitHubConnected } from "./github_api.js?v=47";

const COUNTDOWNS_STORAGE_KEY = "daily_hub_countdowns_v1";

const WORLD_CITIES = [
  { flag: "🇨🇳", label: "上海", tz: "Asia/Shanghai" },
  { flag: "🇨🇦", label: "蒙特利尔", tz: "America/Toronto" },
  { flag: "🇫🇷", label: "巴黎", tz: "Europe/Paris" }
];

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getDatePartsInTz(dateObj, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const parts = {};
  for (const p of fmt.formatToParts(dateObj)) {
    parts[p.type] = p.value;
  }
  const hh = parts.hour === "24" ? "00" : parts.hour;
  return {
    dayKey: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${hh}:${parts.minute}`
  };
}

function getLocalTodayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function calcDaysDiff(targetDateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(targetDateStr || ""))) return null;
  const [ty, tm, td] = targetDateStr.split("-").map(Number);
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((targetUtc - todayUtc) / 86400000);
}

function formatCountdownLabel(days) {
  if (days === null) return "";
  if (days === 0) return "就是今天 🎉";
  if (days > 0) return `还有 ${days} 天`;
  return `已过 ${Math.abs(days)} 天`;
}

function genId() {
  return `cd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function createWorldClockModule({ showToast, onStateChange, onOpenSettings }) {
  let state = loadLocalState();
  let timerId = null;

  const els = {
    strip: document.getElementById("world-clock-strip"),
    modal: document.getElementById("countdown-modal"),
    closeBtn: document.getElementById("btn-close-countdown-modal"),
    doneBtn: document.getElementById("btn-countdown-done"),
    form: document.getElementById("countdown-form"),
    emojiInput: document.getElementById("cd-emoji-input"),
    titleInput: document.getElementById("cd-title-input"),
    dateInput: document.getElementById("cd-date-input"),
    list: document.getElementById("countdown-manage-list")
  };

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(COUNTDOWNS_STORAGE_KEY);
      if (!raw) return { items: [], updatedAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        items: Array.isArray(parsed.items)
          ? parsed.items.filter((x) => x && x.title && x.date)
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
      localStorage.setItem(COUNTDOWNS_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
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
        ? remote.items.filter((x) => x && x.title && x.date)
        : [],
      updatedAt: Number(remote.updatedAt || Date.now())
    };
    try {
      localStorage.setItem(COUNTDOWNS_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore
    }
    render();
  }

  function renderStrip() {
    if (!els.strip) return;
    const now = new Date();
    const shDay = getDatePartsInTz(now, "Asia/Shanghai").dayKey;

    const clocksHtml = WORLD_CITIES.map((c) => {
      const info = getDatePartsInTz(now, c.tz);
      let dayTag = "";
      if (info.dayKey < shDay) dayTag = '<span class="clock-day-tag">昨</span>';
      else if (info.dayKey > shDay) dayTag = '<span class="clock-day-tag">明</span>';
      return `<span class="clock-city-chip">${c.flag} <span class="clock-city-name">${c.label}</span> <strong>${info.time}</strong>${dayTag}</span>`;
    }).join("");

    let countdownsHtml = "";
    if (!isGitHubConnected()) {
      countdownsHtml = `<button type="button" class="countdown-pill locked" id="btn-cd-unlock" title="连接 GitHub 后可私密管理倒计时">⏳ 目标倒计时 · 🔒 连接后自定义</button>`;
    } else {
      const sorted = [...state.items]
        .map((it) => ({ ...it, days: calcDaysDiff(it.date) }))
        .filter((it) => it.days !== null)
        .sort((a, b) => {
          const aPast = a.days < 0 ? 1 : 0;
          const bPast = b.days < 0 ? 1 : 0;
          if (aPast !== bPast) return aPast - bPast;
          return Math.abs(a.days) - Math.abs(b.days);
        });

      const visible = sorted.slice(0, 3);
      const pills = visible
        .map((it) => {
          const soon = it.days >= 0 && it.days <= 14;
          const past = it.days < 0;
          const emoji = escapeHtml(it.emoji || "⏳");
          return `<button type="button" class="countdown-pill ${soon ? "soon" : ""} ${past ? "past" : ""}" data-cd-open="1" title="目标日期：${escapeHtml(it.date)}（点击管理）">${emoji} ${escapeHtml(it.title)} <strong>${formatCountdownLabel(it.days)}</strong></button>`;
        })
        .join("");

      const addLabel = visible.length === 0 ? "+ 添加目标倒计时" : "⚙";
      const addBtn = `<button type="button" class="countdown-add-btn" data-cd-open="1" title="管理私密目标倒计时">${addLabel}</button>`;
      countdownsHtml = `${pills}${addBtn}`;
    }

    els.strip.innerHTML = `
      <div class="clock-cities" aria-label="世界时钟">${clocksHtml}</div>
      <div class="countdown-pills" aria-label="目标倒计时">${countdownsHtml}</div>
    `;
  }

  function renderManageList() {
    if (!els.list) return;
    if (!state.items.length) {
      els.list.innerHTML = `<p class="muted-text" style="margin:6px 0;">暂无倒计时。可在上方添加考试、旅行或重要节点（仅保存在你的 Private Gist）。</p>`;
      return;
    }
    const sorted = [...state.items].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    els.list.innerHTML = sorted
      .map((it) => {
        const days = calcDaysDiff(it.date);
        return `
          <div class="cd-manage-row">
            <div class="cd-manage-info">
              <span class="cd-manage-title">${escapeHtml(it.emoji || "⏳")} ${escapeHtml(it.title)}</span>
              <span class="muted-text">${escapeHtml(it.date)} · ${formatCountdownLabel(days)}</span>
            </div>
            <button type="button" class="btn btn-danger-ghost btn-sm" data-cd-del="${escapeHtml(it.id)}">删除</button>
          </div>
        `;
      })
      .join("");
  }

  function openModal() {
    if (!isGitHubConnected()) {
      showToast("请先连接 GitHub Token，目标倒计时将私密保存于 Private Gist", true);
      onOpenSettings?.();
      return;
    }
    if (els.dateInput && !els.dateInput.value) {
      els.dateInput.value = getLocalTodayKey();
    }
    renderManageList();
    els.modal?.classList.remove("hidden");
  }

  function closeModal() {
    els.modal?.classList.add("hidden");
  }

  function render() {
    renderStrip();
    if (els.modal && !els.modal.classList.contains("hidden")) {
      renderManageList();
    }
  }

  els.strip?.addEventListener("click", (e) => {
    if (e.target.closest("#btn-cd-unlock")) {
      onOpenSettings?.();
      return;
    }
    if (e.target.closest("[data-cd-open]")) {
      openModal();
    }
  });

  els.closeBtn?.addEventListener("click", closeModal);
  els.doneBtn?.addEventListener("click", closeModal);
  els.modal?.addEventListener("click", (e) => {
    if (e.target === els.modal) closeModal();
  });

  els.form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const emoji = (els.emojiInput?.value || "⏳").trim().slice(0, 4) || "⏳";
    const title = (els.titleInput?.value || "").trim().slice(0, 32);
    const date = (els.dateInput?.value || "").trim();
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      showToast("请填写目标名称和有效日期", true);
      return;
    }
    state.items.push({ id: genId(), emoji, title, date });
    saveLocalState();
    if (els.titleInput) els.titleInput.value = "";
    render();
    showToast(`已添加倒计时「${title}」（已私密保存）`);
  });

  els.list?.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-cd-del]");
    if (!delBtn) return;
    const id = delBtn.dataset.cdDel;
    state.items = state.items.filter((x) => x.id !== id);
    saveLocalState();
    render();
    showToast("已删除该倒计时");
  });

  if (!timerId) {
    timerId = setInterval(() => {
      if (!document.hidden) renderStrip();
    }, 30000);
  }

  return { render, getState, applyRemoteState, openModal };
}
