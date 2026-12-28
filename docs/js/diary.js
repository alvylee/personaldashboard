import { isGitHubConnected } from "./github_api.js?v=47";

const DIARY_STORAGE_KEY = "daily_hub_diary_v1";
const NP_READ_KEY = "daily_hub_np_read_v1";
const NP_VOCAB_KEY = "daily_hub_np_vocab_v1";

const MOODS = [
  { key: "happy", emoji: "😊", label: "开心" },
  { key: "calm", emoji: "😌", label: "平静" },
  { key: "focused", emoji: "🔥", label: "充实" },
  { key: "tired", emoji: "😮‍💨", label: "疲惫" },
  { key: "low", emoji: "🌧", label: "低落" }
];

const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const WEEKDAYS_SHORT = ["一", "二", "三", "四", "五", "六", "日"];

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getDateKey(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getOffsetDateKey(daysOffset) {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return getDateKey(d);
}

function getWeekDatesMonToSun(refDate = new Date()) {
  const d = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
  const jsDay = d.getDay(); // 0=Sun..6=Sat
  const diffToMon = jsDay === 0 ? -6 : 1 - jsDay;
  d.setDate(d.getDate() + diffToMon);
  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const cur = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    days.push(getDateKey(cur));
  }
  return days;
}

function getIsoWeekKey(refDate = new Date()) {
  const d = new Date(Date.UTC(refDate.getFullYear(), refDate.getMonth(), refDate.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function formatClock(ts) {
  if (!ts) return "";
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return "";
  return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
}

function getMoodMeta(moodKey) {
  return MOODS.find((m) => m.key === moodKey) || null;
}

function readJsonArrayLen(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.length;
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.readIds)) return parsed.readIds.length;
      if (Array.isArray(parsed.items)) return parsed.items.length;
      return Object.keys(parsed).length;
    }
    return 0;
  } catch {
    return 0;
  }
}

export function createDiaryModule({ showToast, onStateChange, onOpenSettings, getTodosState }) {
  let state = loadLocalState();
  let subTab = "today"; // "today" | "weekly"
  let saveTimer = null;
  let historyQuery = "";

  const els = {
    meta: document.getElementById("diary-meta"),
    subtabs: document.getElementById("diary-subtabs"),
    openHistoryBtn: document.getElementById("btn-diary-history"),
    locked: document.getElementById("diary-locked"),
    unlockBtn: document.getElementById("btn-unlock-diary"),
    body: document.getElementById("diary-body"),
    scratchpadPane: document.getElementById("diary-scratchpad-pane"),
    historyModal: document.getElementById("diary-history-modal"),
    closeHistoryBtn: document.getElementById("btn-close-diary-history"),
    historyDoneBtn: document.getElementById("btn-diary-history-done"),
    historySearch: document.getElementById("diary-history-search"),
    exportBtn: document.getElementById("btn-diary-export-md"),
    historyList: document.getElementById("diary-history-list")
  };

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(DIARY_STORAGE_KEY);
      if (!raw) return { entries: {}, weeklyNotes: {}, updatedAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        entries: parsed.entries && typeof parsed.entries === "object" ? parsed.entries : {},
        weeklyNotes: parsed.weeklyNotes && typeof parsed.weeklyNotes === "object" ? parsed.weeklyNotes : {},
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { entries: {}, weeklyNotes: {}, updatedAt: 0 };
    }
  }

  function persistLocal(triggerSync = true) {
    state.updatedAt = Date.now();
    try {
      localStorage.setItem(DIARY_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore
    }
    if (triggerSync) onStateChange?.();
  }

  function getState() {
    return state;
  }

  function applyRemoteState(remote) {
    if (!remote || typeof remote !== "object") return;
    const remoteEntries = remote.entries && typeof remote.entries === "object" ? remote.entries : {};
    const remoteWeekly = remote.weeklyNotes && typeof remote.weeklyNotes === "object" ? remote.weeklyNotes : {};
    let changed = false;

    for (const [dayKey, rEntry] of Object.entries(remoteEntries)) {
      if (!rEntry || typeof rEntry !== "object") continue;
      const lEntry = state.entries[dayKey];
      if (!lEntry || Number(rEntry.updatedAt || 0) > Number(lEntry.updatedAt || 0)) {
        state.entries[dayKey] = {
          text: String(rEntry.text || ""),
          mood: String(rEntry.mood || ""),
          updatedAt: Number(rEntry.updatedAt || Date.now())
        };
        changed = true;
      }
    }

    for (const [wk, rNote] of Object.entries(remoteWeekly)) {
      if (!rNote || typeof rNote !== "object") continue;
      const lNote = state.weeklyNotes[wk];
      if (!lNote || Number(rNote.updatedAt || 0) > Number(lNote.updatedAt || 0)) {
        state.weeklyNotes[wk] = {
          highlight: String(rNote.highlight || ""),
          updatedAt: Number(rNote.updatedAt || Date.now())
        };
        changed = true;
      }
    }

    if (changed) {
      state.updatedAt = Math.max(state.updatedAt || 0, Number(remote.updatedAt || 0));
      try {
        localStorage.setItem(DIARY_STORAGE_KEY, JSON.stringify(state));
      } catch {
        // ignore
      }
      render();
    }
  }

  function updateTodayEntry(text, mood) {
    const todayKey = getDateKey();
    const cur = state.entries[todayKey] || { text: "", mood: "", updatedAt: 0 };
    state.entries[todayKey] = {
      text: text !== undefined ? String(text) : cur.text,
      mood: mood !== undefined ? String(mood) : cur.mood,
      updatedAt: Date.now()
    };
    persistLocal(true);
  }

  function appendQuickEntry(sentence) {
    if (!isGitHubConnected()) {
      showToast("请先连接 GitHub Token，日记仅私密保存于 Private Gist", true);
      onOpenSettings?.();
      return;
    }
    const clean = String(sentence || "").trim();
    if (!clean) return;
    const todayKey = getDateKey();
    const cur = state.entries[todayKey] || { text: "", mood: "", updatedAt: 0 };
    const nextText = cur.text.trim() ? `${cur.text.trim()}\n${clean}` : clean;
    updateTodayEntry(nextText, cur.mood);
    subTab = "today";
    render();
    showToast("✍️ 已写入今日日记并私密同步");
  }

  function computeTotalLoggedDays() {
    return Object.values(state.entries).filter((e) => e && String(e.text || "").trim()).length;
  }

  function computeWeeklyTodoDone(weekDays) {
    const todoState = getTodosState?.();
    if (!todoState) return 0;
    const hist = todoState.completionHistory || {};
    let total = 0;
    for (const day of weekDays) {
      const val = hist[day];
      if (typeof val === "number") total += val;
      else if (Array.isArray(val)) total += val.length;
    }
    if (total === 0 && Array.isArray(todoState.items)) {
      const weekSet = new Set(weekDays);
      for (const item of todoState.items) {
        if (Array.isArray(item.doneDates)) {
          total += item.doneDates.filter((d) => weekSet.has(d)).length;
        }
      }
    }
    return total;
  }

  function renderTodaySubView() {
    const today = new Date();
    const todayKey = getDateKey(today);
    const entry = state.entries[todayKey] || { text: "", mood: "", updatedAt: 0 };
    const yesterdayKey = getOffsetDateKey(-1);
    const yEntry = state.entries[yesterdayKey];
    const totalDays = computeTotalLoggedDays();
    const clock = formatClock(entry.updatedAt);

    const moodButtons = MOODS.map(
      (m) => `<button type="button" class="diary-mood-btn ${entry.mood === m.key ? "active" : ""}" data-diary-mood="${m.key}" title="${m.label}">${m.emoji} <span>${m.label}</span></button>`
    ).join("");

    const yesterdayHtml =
      yEntry && yEntry.text?.trim()
        ? `<div class="diary-yesterday"><strong>昨天 (${yesterdayKey.slice(5)})：</strong>${escapeHtml(yEntry.text.trim().slice(0, 72))}${yEntry.text.trim().length > 72 ? "…" : ""}</div>`
        : "";

    els.body.innerHTML = `
      <div class="diary-today-head">
        <span class="muted-text">${todayKey} ${WEEKDAYS_ZH[today.getDay()]} · 累计已记 ${totalDays} 天</span>
        <span id="diary-save-status" class="muted-text">${clock ? `已保存 ${clock}` : "自动私密同步"} · ${entry.text.length} 字</span>
      </div>
      <div class="diary-mood-row">${moodButtons}</div>
      <textarea id="diary-today-input" class="textarea diary-textarea" rows="3" placeholder="记下今天最值得留住的几句话…（停止输入自动同步至 Private Gist）">${escapeHtml(entry.text)}</textarea>
      ${yesterdayHtml}
    `;
  }

  function renderWeeklySubView() {
    const weekKey = getIsoWeekKey();
    const weekDays = getWeekDatesMonToSun();
    const todoDone = computeWeeklyTodoDone(weekDays);
    const npReadTotal = readJsonArrayLen(NP_READ_KEY);
    const npVocabTotal = readJsonArrayLen(NP_VOCAB_KEY);
    const loggedDays = weekDays.filter((d) => state.entries[d]?.text?.trim()).length;
    const weeklyHighlight = state.weeklyNotes[weekKey]?.highlight || "";

    const dotsHtml = weekDays
      .map((day, idx) => {
        const e = state.entries[day];
        const hasText = Boolean(e?.text?.trim());
        const mood = getMoodMeta(e?.mood);
        const label = mood ? mood.emoji : hasText ? "●" : "·";
        return `
          <div class="weekly-dot ${hasText ? "filled" : ""}" title="${day}${hasText ? `：${e.text.slice(0, 40)}` : "（未记录）"}">
            <span class="weekly-dot-icon">${label}</span>
            <span class="weekly-dot-day">${WEEKDAYS_SHORT[idx]}</span>
          </div>
        `;
      })
      .join("");

    const snippets = weekDays
      .filter((d) => state.entries[d]?.text?.trim())
      .reverse()
      .map((d) => {
        const e = state.entries[d];
        const mood = getMoodMeta(e.mood);
        return `
          <div class="weekly-snippet-row">
            <span class="weekly-snippet-date">${d.slice(5)} ${mood ? mood.emoji : ""}</span>
            <span class="weekly-snippet-text">${escapeHtml(e.text.trim())}</span>
          </div>
        `;
      })
      .join("");

    els.body.innerHTML = `
      <div class="weekly-stats-grid">
        <div class="weekly-stat-box">
          <strong>${todoDone}</strong>
          <span>本周完成待办</span>
        </div>
        <div class="weekly-stat-box">
          <strong>${npReadTotal}</strong>
          <span>累计已阅日报</span>
        </div>
        <div class="weekly-stat-box">
          <strong>${npVocabTotal}</strong>
          <span>报刊法语生词</span>
        </div>
        <div class="weekly-stat-box">
          <strong>${loggedDays}/7</strong>
          <span>本周日记天数</span>
        </div>
      </div>
      <div class="weekly-dots-row" aria-label="本周每日记录情况">${dotsHtml}</div>
      <div class="weekly-highlight-row">
        <label class="muted-text" for="weekly-highlight-input">✨ ${weekKey} 最值得记住的一句话</label>
        <input id="weekly-highlight-input" class="input" type="text" maxlength="120" value="${escapeHtml(weeklyHighlight)}" placeholder="写下本周的一句小结或高光瞬间…" />
      </div>
      ${snippets ? `<div class="weekly-snippets">${snippets}</div>` : `<p class="muted-text" style="margin:8px 0 0;">本周还没有日记记录，切回「今日日记」写下第一句吧。</p>`}
    `;
  }

  function render() {
    const unlocked = isGitHubConnected();
    const isSp = subTab === "scratchpad";
    els.locked?.classList.toggle("hidden", unlocked || isSp);
    els.body?.classList.toggle("hidden", !unlocked || isSp);
    els.scratchpadPane?.classList.toggle("hidden", !isSp);
    if (els.openHistoryBtn) els.openHistoryBtn.disabled = !unlocked;
    if (els.meta) {
      els.meta.textContent = unlocked
        ? "微日记 · 每周回顾 · 便签 · 仅存 Private Gist"
        : "已锁定 · 仅存 Private Gist";
    }
    els.subtabs?.querySelectorAll("[data-diary-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.diaryTab === subTab);
    });
    if (isSp || !unlocked || !els.body) return;

    // Avoid clobbering focused textarea during background re-renders
    const activeId = document.activeElement?.id;
    if (subTab === "today" && activeId === "diary-today-input") return;
    if (subTab === "weekly" && activeId === "weekly-highlight-input") return;

    if (subTab === "weekly") renderWeeklySubView();
    else renderTodaySubView();
  }

  function renderHistoryList() {
    if (!els.historyList) return;
    const q = historyQuery.trim().toLowerCase();
    const keys = Object.keys(state.entries)
      .filter((k) => state.entries[k]?.text?.trim())
      .sort((a, b) => b.localeCompare(a))
      .filter((k) => {
        if (!q) return true;
        const e = state.entries[k];
        const m = getMoodMeta(e.mood);
        return `${k} ${e.text} ${m?.label || ""}`.toLowerCase().includes(q);
      });

    if (!keys.length) {
      els.historyList.innerHTML = `<p class="muted-text" style="margin:10px 0;">没有匹配的往日日记记录。</p>`;
      return;
    }

    els.historyList.innerHTML = keys
      .map((k) => {
        const e = state.entries[k];
        const m = getMoodMeta(e.mood);
        return `
          <div class="diary-history-item">
            <div class="diary-history-head">
              <strong>${escapeHtml(k)} ${m ? `${m.emoji} ${m.label}` : ""}</strong>
              <button type="button" class="btn btn-danger-ghost btn-sm" data-diary-del="${escapeHtml(k)}">删除</button>
            </div>
            <p class="diary-history-text">${escapeHtml(e.text)}</p>
          </div>
        `;
      })
      .join("");
  }

  function openHistoryModal() {
    if (!isGitHubConnected()) {
      showToast("请先连接 GitHub Token 解锁私人日记", true);
      onOpenSettings?.();
      return;
    }
    historyQuery = "";
    if (els.historySearch) els.historySearch.value = "";
    renderHistoryList();
    els.historyModal?.classList.remove("hidden");
  }

  function closeHistoryModal() {
    els.historyModal?.classList.add("hidden");
  }

  function exportMarkdown() {
    const lines = ["# 每日几句话 · 私人日记导出", ""];
    const weekKeys = Object.keys(state.weeklyNotes).sort((a, b) => b.localeCompare(a));
    if (weekKeys.length) {
      lines.push("## 每周高光一句", "");
      for (const wk of weekKeys) {
        const hl = state.weeklyNotes[wk]?.highlight?.trim();
        if (hl) lines.push(`- **${wk}**：${hl}`);
      }
      lines.push("");
    }
    lines.push("## 每日记录", "");
    const dayKeys = Object.keys(state.entries)
      .filter((k) => state.entries[k]?.text?.trim())
      .sort((a, b) => b.localeCompare(a));
    for (const dk of dayKeys) {
      const e = state.entries[dk];
      const m = getMoodMeta(e.mood);
      lines.push(`### ${dk}${m ? ` · ${m.emoji} ${m.label}` : ""}`);
      lines.push("", e.text.trim(), "");
    }
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `daily-diary-${getDateKey()}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("已导出日记为 Markdown 文件");
  }

  els.unlockBtn?.addEventListener("click", () => onOpenSettings?.());
  els.openHistoryBtn?.addEventListener("click", openHistoryModal);
  els.closeHistoryBtn?.addEventListener("click", closeHistoryModal);
  els.historyDoneBtn?.addEventListener("click", closeHistoryModal);
  els.exportBtn?.addEventListener("click", exportMarkdown);
  els.historyModal?.addEventListener("click", (e) => {
    if (e.target === els.historyModal) closeHistoryModal();
  });

  els.historySearch?.addEventListener("input", () => {
    historyQuery = els.historySearch.value || "";
    renderHistoryList();
  });

  els.historyList?.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-diary-del]");
    if (!delBtn) return;
    const key = delBtn.dataset.diaryDel;
    if (!window.confirm(`确定删除 ${key} 的日记吗？`)) return;
    delete state.entries[key];
    persistLocal(true);
    renderHistoryList();
    render();
    showToast(`已删除 ${key} 的日记`);
  });

  els.subtabs?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-diary-tab]");
    if (!btn) return;
    subTab = btn.dataset.diaryTab || "today";
    render();
  });

  els.body?.addEventListener("click", (e) => {
    const moodBtn = e.target.closest("[data-diary-mood]");
    if (moodBtn) {
      const moodKey = moodBtn.dataset.diaryMood;
      const todayKey = getDateKey();
      const cur = state.entries[todayKey] || { text: "", mood: "", updatedAt: 0 };
      const nextMood = cur.mood === moodKey ? "" : moodKey;
      updateTodayEntry(cur.text, nextMood);
      els.body.querySelectorAll("[data-diary-mood]").forEach((b) => {
        b.classList.toggle("active", b.dataset.diaryMood === nextMood);
      });
      const statusEl = document.getElementById("diary-save-status");
      if (statusEl) statusEl.textContent = `已保存 ${formatClock(Date.now())} · ${cur.text.length} 字`;
    }
  });

  els.body?.addEventListener("input", (e) => {
    if (e.target.id === "diary-today-input") {
      const text = e.target.value;
      const statusEl = document.getElementById("diary-save-status");
      if (statusEl) statusEl.textContent = `保存中… · ${text.length} 字`;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        updateTodayEntry(text);
        const s2 = document.getElementById("diary-save-status");
        if (s2) s2.textContent = `已保存 ${formatClock(Date.now())} · ${text.length} 字`;
      }, 900);
    } else if (e.target.id === "weekly-highlight-input") {
      const val = e.target.value;
      const weekKey = getIsoWeekKey();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        state.weeklyNotes[weekKey] = { highlight: val, updatedAt: Date.now() };
        persistLocal(true);
      }, 800);
    }
  });

  els.body?.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && e.target.id === "diary-today-input") {
      e.preventDefault();
      clearTimeout(saveTimer);
      const text = e.target.value;
      updateTodayEntry(text);
      const statusEl = document.getElementById("diary-save-status");
      if (statusEl) statusEl.textContent = `已保存 ${formatClock(Date.now())} · ${text.length} 字`;
      showToast("日记已立即保存");
    }
  });

  return { render, getState, applyRemoteState, openHistoryModal, appendQuickEntry };
}
