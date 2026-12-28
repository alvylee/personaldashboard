const TODOS_STORAGE_KEY = "daily_hub_todos_v1";

function getLocalDateKey(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function createStarterState() {
  const today = getLocalDateKey();
  return {
    seeded: true,
    updatedAt: Date.now(),
    items: [
      {
        id: "starter-1",
        title: "浏览今日精选信息流，挑 1 篇深度阅读",
        type: "daily",
        priority: "P2",
        tag: "输入",
        doneDates: [],
        done: false,
        createdAt: today
      },
      {
        id: "starter-2",
        title: "查看每日自动打卡执行状态",
        type: "daily",
        priority: "P1",
        tag: "自动化",
        doneDates: [],
        done: false,
        createdAt: today
      },
      {
        id: "starter-3",
        title: "在「打卡与凭据」中完成凭据配置",
        type: "once",
        priority: "P1",
        tag: "部署",
        doneDates: [],
        done: false,
        createdAt: today
      }
    ],
    completionHistory: {}
  };
}

function computeStreak(doneDates, todayKey) {
  const set = new Set(doneDates || []);
  let streak = 0;
  const cursor = new Date();
  if (!set.has(todayKey)) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (true) {
    const key = getLocalDateKey(cursor);
    if (!set.has(key)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function createTodosModule({ onStateChange, showToast }) {
  let state = loadLocalState();

  const els = {
    form: document.getElementById("todo-form"),
    titleInput: document.getElementById("todo-title-input"),
    typeSelect: document.getElementById("todo-type-select"),
    prioritySelect: document.getElementById("todo-priority-select"),
    tagInput: document.getElementById("todo-tag-input"),
    dailyList: document.getElementById("todo-daily-list"),
    onceList: document.getElementById("todo-once-list"),
    clearCompletedBtn: document.getElementById("btn-clear-completed"),
    progressText: document.getElementById("todo-progress-text"),
    progressFill: document.getElementById("todo-progress-fill"),
    heatmap: document.getElementById("todo-heatmap"),
    overviewList: document.getElementById("overview-todo-list"),
    overviewSummary: document.getElementById("overview-todo-summary"),
    overviewBar: document.getElementById("overview-todo-bar")
  };

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(TODOS_STORAGE_KEY);
      if (!raw) {
        const starter = createStarterState();
        localStorage.setItem(TODOS_STORAGE_KEY, JSON.stringify(starter));
        return starter;
      }
      const parsed = JSON.parse(raw);
      return {
        seeded: true,
        updatedAt: Number(parsed.updatedAt || 0),
        items: Array.isArray(parsed.items) ? parsed.items : [],
        completionHistory: parsed.completionHistory || {}
      };
    } catch {
      return createStarterState();
    }
  }

  function isItemDoneToday(item, todayKey) {
    if (item.type === "daily") {
      return Array.isArray(item.doneDates) && item.doneDates.includes(todayKey);
    }
    return Boolean(item.done);
  }

  function updateTodayHistoryCount(todayKey) {
    const doneCount = state.items.filter((it) => isItemDoneToday(it, todayKey)).length;
    state.completionHistory[todayKey] = doneCount;
  }

  function saveLocalState(notify = true) {
    updateTodayHistoryCount(getLocalDateKey());
    localStorage.setItem(TODOS_STORAGE_KEY, JSON.stringify(state));
    if (notify && typeof onStateChange === "function") {
      onStateChange();
    }
  }

  function getState() {
    return state;
  }

  function applyRemoteState(remoteState) {
    if (!remoteState || !Array.isArray(remoteState.items)) return;
    state = {
      seeded: true,
      updatedAt: Number(remoteState.updatedAt || Date.now()),
      items: remoteState.items,
      completionHistory: remoteState.completionHistory || {}
    };
    saveLocalState(false);
    render();
  }

  function toggleItem(id) {
    const todayKey = getLocalDateKey();
    const item = state.items.find((it) => it.id === id);
    if (!item) return;

    if (item.type === "daily") {
      item.doneDates = Array.isArray(item.doneDates) ? item.doneDates : [];
      const idx = item.doneDates.indexOf(todayKey);
      if (idx >= 0) {
        item.doneDates.splice(idx, 1);
      } else {
        item.doneDates.push(todayKey);
        item.doneDates = item.doneDates.slice(-90);
      }
    } else {
      item.done = !item.done;
    }
    state.updatedAt = Date.now();
    saveLocalState(true);
    render();
  }

  function deleteItem(id) {
    state.items = state.items.filter((it) => it.id !== id);
    state.updatedAt = Date.now();
    saveLocalState(true);
    render();
  }

  function renderTodoRow(item, todayKey, compact = false) {
    const done = isItemDoneToday(item, todayKey);
    const priorityClass = `badge-${(item.priority || "P2").toLowerCase()}`;
    const streak = item.type === "daily" ? computeStreak(item.doneDates, todayKey) : 0;
    const streakHtml =
      item.type === "daily" && streak > 0
        ? `<span class="badge badge-warn">🔥 ${streak}天</span>`
        : "";
    const tagHtml = item.tag ? `<span class="badge badge-neutral">${escapeHtml(item.tag)}</span>` : "";

    return `
      <div class="todo-row ${done ? "done" : ""}" data-id="${escapeHtml(item.id)}">
        <label class="todo-left">
          <input type="checkbox" data-todo-action="toggle" data-id="${escapeHtml(item.id)}" ${done ? "checked" : ""} />
          <span class="todo-text">${escapeHtml(item.title)}</span>
        </label>
        <div class="todo-badges">
          ${streakHtml}
          ${tagHtml}
          <span class="badge ${priorityClass}">${escapeHtml(item.priority || "P2")}</span>
          ${
            compact
              ? ""
              : `<button class="btn btn-ghost btn-sm" data-todo-action="delete" data-id="${escapeHtml(item.id)}" type="button" title="删除">✕</button>`
          }
        </div>
      </div>
    `;
  }

  function renderHeatmap(todayKey) {
    const cells = [];
    for (let offset = 13; offset >= 0; offset -= 1) {
      const d = new Date();
      d.setDate(d.getDate() - offset);
      const key = getLocalDateKey(d);
      const count = Number(state.completionHistory[key] || 0);
      let lvl = "";
      if (count >= 5) lvl = "lvl-3";
      else if (count >= 3) lvl = "lvl-2";
      else if (count >= 1) lvl = "lvl-1";
      const label = `${d.getMonth() + 1}/${d.getDate()}`;
      const isToday = key === todayKey ? " (今日)" : "";
      cells.push(
        `<div class="heat-cell ${lvl}" title="${key}${isToday}: 完成 ${count} 项"><span>${label}</span><strong>${count}</strong></div>`
      );
    }
    els.heatmap.innerHTML = cells.join("");
  }

  function render() {
    const todayKey = getLocalDateKey();
    const priorityRank = { P1: 1, P2: 2, P3: 3 };
    const sorted = [...state.items].sort((a, b) => {
      const doneDiff = Number(isItemDoneToday(a, todayKey)) - Number(isItemDoneToday(b, todayKey));
      if (doneDiff !== 0) return doneDiff;
      return (priorityRank[a.priority] || 9) - (priorityRank[b.priority] || 9);
    });

    const dailyItems = sorted.filter((it) => it.type === "daily");
    const onceItems = sorted.filter((it) => it.type !== "daily");

    els.dailyList.innerHTML = dailyItems.length
      ? dailyItems.map((it) => renderTodoRow(it, todayKey)).join("")
      : `<p class="muted-text">还没有每日重复任务，可在上方添加。</p>`;

    els.onceList.innerHTML = onceItems.length
      ? onceItems.map((it) => renderTodoRow(it, todayKey)).join("")
      : `<p class="muted-text">暂无一次性待办。</p>`;

    const total = state.items.length;
    const completed = state.items.filter((it) => isItemDoneToday(it, todayKey)).length;
    const pct = total ? Math.round((completed / total) * 100) : 0;

    els.progressText.textContent = `${completed} / ${total} (${pct}%)`;
    els.progressFill.style.width = `${pct}%`;
    els.overviewSummary.textContent = `今日已完成 ${completed} / ${total} 项 (${pct}%)`;
    els.overviewBar.style.width = `${pct}%`;

    const overviewItems = sorted.slice(0, 6);
    els.overviewList.innerHTML = overviewItems.length
      ? overviewItems.map((it) => renderTodoRow(it, todayKey, true)).join("")
      : `<p class="muted-text">今日暂无待办任务。</p>`;

    renderHeatmap(todayKey);
  }

  els.form.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = els.titleInput.value.trim();
    if (!title) return;
    const todayKey = getLocalDateKey();
    state.items.unshift({
      id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      type: els.typeSelect.value,
      priority: els.prioritySelect.value,
      tag: els.tagInput.value.trim(),
      doneDates: [],
      done: false,
      createdAt: todayKey
    });
    state.updatedAt = Date.now();
    els.titleInput.value = "";
    els.tagInput.value = "";
    saveLocalState(true);
    render();
    showToast("已添加待办任务");
  });

  els.clearCompletedBtn.addEventListener("click", () => {
    const before = state.items.length;
    state.items = state.items.filter((it) => it.type === "daily" || !it.done);
    const removed = before - state.items.length;
    if (removed > 0) {
      state.updatedAt = Date.now();
      saveLocalState(true);
      render();
      showToast(`已清理 ${removed} 项已完成的一次性待办`);
    }
  });

  function handleAction(e) {
    const target = e.target.closest("[data-todo-action]");
    if (!target) return;
    const action = target.dataset.todoAction;
    const id = target.dataset.id;
    if (!id) return;
    if (action === "toggle") toggleItem(id);
    else if (action === "delete") deleteItem(id);
  }

  els.dailyList.addEventListener("click", handleAction);
  els.onceList.addEventListener("click", handleAction);
  els.overviewList.addEventListener("click", handleAction);

  function addQuickTodo(rawTitle) {
    const title = String(rawTitle || "").trim();
    if (!title) return false;
    state.items.unshift({
      id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      type: "once",
      priority: "P2",
      tag: "快捷",
      doneDates: [],
      done: false,
      createdAt: getLocalDateKey()
    });
    state.updatedAt = Date.now();
    saveLocalState(true);
    render();
    showToast(`已添加待办：${title}`);
    return true;
  }

  return {
    render,
    getState,
    applyRemoteState,
    addQuickTodo
  };
}
