import {
  deleteRepoSecret,
  getActionsPageUrl,
  isGitHubConnected,
  listWorkflowRuns,
  pullPrivateCheckinBundle,
  savePrivateCheckinFiles,
  triggerWorkflow,
  updateRepoSecret
} from "./github_api.js";
import { parseCurlCommand } from "./credentials.js";

const STATUS_META = {
  success: { label: "签到成功", badge: "badge-success", pill: "ok" },
  already_checked_in: { label: "今日已签", badge: "badge-teal", pill: "ok" },
  paused: { label: "已暂停", badge: "badge-paused", pill: "warn" },
  not_configured: { label: "待配置凭据", badge: "badge-neutral", pill: "warn" },
  auth_expired: { label: "Cookie 已过期", badge: "badge-warn", pill: "warn" },
  manual_required: { label: "需人工验证", badge: "badge-warn", pill: "warn" },
  failed: { label: "执行失败", badge: "badge-danger", pill: "err" }
};

const ALL_SLOTS = ["service_1", "service_2", "service_3", "service_4", "service_5"];
const AUTO_CHECKIN_STORAGE_KEY = "daily_hub_auto_checkin_date_v1";
const DONE_STATUSES = new Set(["success", "already_checked_in"]);
const SKIP_AUTO_STATUSES = new Set(["not_configured", "unconfigured", "paused"]);

function getTodayCstDateStr() {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    if (map.year && map.month && map.day) {
      return `${map.year}-${map.month}-${map.day}`;
    }
  } catch {
    // Fallback below
  }
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function formatCstDateFromIso(iso) {
  if (!iso) return "";
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "";
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(dt);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return map.year && map.month && map.day ? `${map.year}-${map.month}-${map.day}` : "";
  } catch {
    return "";
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTime(iso) {
  if (!iso) return "尚未执行";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return iso;
  }
}

function splitKeywords(raw) {
  return String(raw || "")
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function inferSecretEnv(svc) {
  if (svc?.secret_env) return svc.secret_env;
  const m = /^service_(\d+)$/i.exec(svc?.id || "");
  return m ? `CHECKIN_SERVICE_${m[1]}_SECRET` : "";
}

export function createCheckinsModule({ showToast, onOpenSettings, onAddService }) {
  let checkinData = null;
  let checkinConfig = {};
  let loadError = "";
  let autoTriggeredDate = "";
  let lastLoadedCstDate = "";

  const els = {
    servicesGrid: document.getElementById("checkin-services-grid"),
    historyBody: document.getElementById("checkin-history-body"),
    addBtn: document.getElementById("btn-add-checkin-service"),
    triggerBtn: document.getElementById("btn-trigger-checkin"),
    refreshBtn: document.getElementById("btn-refresh-checkins"),
    runStatusBanner: document.getElementById("checkin-run-status"),
    actionsLink: document.getElementById("checkin-actions-link"),
    overviewList: document.getElementById("overview-checkin-list"),
    pillCheckins: document.getElementById("pill-checkins"),
    editModal: document.getElementById("checkin-edit-modal"),
    editId: document.getElementById("edit-svc-id"),
    editSecretEnv: document.getElementById("edit-svc-secret-env"),
    editName: document.getElementById("edit-svc-name"),
    editEnabled: document.getElementById("edit-svc-enabled"),
    editMode: document.getElementById("edit-svc-mode"),
    editBtnText: document.getElementById("edit-svc-btn-text"),
    editUrl: document.getElementById("edit-svc-url"),
    editSuccessKw: document.getElementById("edit-svc-success-kw"),
    editExpiredKw: document.getElementById("edit-svc-expired-kw"),
    editCredential: document.getElementById("edit-svc-credential"),
    btnSaveEdit: document.getElementById("btn-save-edit-svc"),
    btnCancelEdit: document.getElementById("btn-cancel-edit-svc"),
    btnCloseEdit: document.getElementById("btn-close-edit-svc")
  };

  function getStatusMeta(status) {
    return STATUS_META[status] || { label: status || "未知", badge: "badge-neutral", pill: "warn" };
  }

  function renderLockedState() {
    els.pillCheckins.textContent = "打卡：已锁定 🔒";
    els.pillCheckins.className = "status-pill";

    els.servicesGrid.innerHTML = `
      <div class="notice-banner" style="margin-bottom:0;">
        <strong>🔒 私密模式已锁定</strong><br />
        为防止在 Public 仓库中泄露你的目标网站、服务名称与执行记录，所有打卡信息均加密保存在你的 <strong>Private Gist</strong> 中。
        点击右上角「GitHub 连接」填入你的个人 Token 后即可解锁查看。
        <div style="margin-top:10px;">
          <button id="btn-unlock-checkins-inline" class="btn btn-primary btn-sm" type="button">连接 GitHub 解锁查看</button>
        </div>
      </div>
    `;
    document.getElementById("btn-unlock-checkins-inline")?.addEventListener("click", () => {
      onOpenSettings?.();
    });

    els.overviewList.innerHTML = `
      <div class="todo-row">
        <div class="todo-left">
          <span class="todo-text">🔒 私密打卡状态已锁定（仅本人连接 Token 后可见）</span>
        </div>
        <button id="btn-unlock-overview-inline" class="btn btn-secondary btn-sm" type="button">解锁</button>
      </div>
    `;
    document.getElementById("btn-unlock-overview-inline")?.addEventListener("click", () => {
      onOpenSettings?.();
    });

    els.historyBody.innerHTML = `<tr><td colspan="5" class="muted-text">🔒 连接你的 GitHub Token 后，将从私密 Gist 加载执行记录。</td></tr>`;
  }

  function render() {
    els.actionsLink.href = getActionsPageUrl();

    if (!isGitHubConnected()) {
      renderLockedState();
      return;
    }

    if (loadError) {
      els.pillCheckins.textContent = "打卡：读取异常";
      els.pillCheckins.className = "status-pill err";
      els.servicesGrid.innerHTML = `<p class="muted-text">从私密 Gist 读取打卡状态失败：${escapeHtml(loadError)}</p>`;
      els.overviewList.innerHTML = `<p class="muted-text">读取私密打卡状态失败</p>`;
      els.historyBody.innerHTML = `<tr><td colspan="5" class="muted-text">读取失败</td></tr>`;
      return;
    }

    const services = Object.values(checkinData?.services || {});
    if (!checkinData || services.length === 0) {
      els.pillCheckins.textContent = "打卡：等待配置";
      els.pillCheckins.className = "status-pill warn";
      els.servicesGrid.innerHTML = `
        <div class="notice-banner" style="margin-bottom:0;">
          已连接你的 Private Gist，目前尚未添加或运行打卡服务。<br />
          1. 若首次使用，先在「GitHub 连接」点击 <strong>一键初始化私密 Gist 并同步 Actions Secrets</strong>；<br />
          2. 在下方「凭据管理」保存你的服务 cURL 或 Cookie；<br />
          3. 点击上方 <strong>立即测试打卡</strong> 即可运行并显示服务卡片。
        </div>
      `;
      els.overviewList.innerHTML = `<p class="muted-text">尚无私密打卡记录，请在「打卡与凭据」添加或测试。</p>`;
      els.historyBody.innerHTML = `<tr><td colspan="5" class="muted-text">暂无执行历史记录。</td></tr>`;
      return;
    }

    els.servicesGrid.innerHTML = services
      .map((svc) => {
        const cfg = checkinConfig[svc.id] || {};
        const isPaused = cfg.enabled === false || svc.last_status === "paused";
        const effectiveStatus = isPaused ? "paused" : svc.last_status;
        const meta = getStatusMeta(effectiveStatus);
        const displayName = cfg.name || svc.name;
        const displayUrl = cfg.url || svc.url;
        const urlHtml = displayUrl
          ? `<a class="muted-text" href="${escapeHtml(displayUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(displayUrl)}</a>`
          : `<span class="muted-text">目标网址已加密托管</span>`;

        return `
          <article class="service-card" data-svc-id="${escapeHtml(svc.id)}">
            <div class="service-card-head">
              <div>
                <h3>${escapeHtml(displayName)}</h3>
                ${urlHtml}
              </div>
              <span class="badge ${meta.badge}">${meta.label}</span>
            </div>
            <p class="muted-text">计划：${escapeHtml(svc.schedule_desc || "每日定时")}</p>
            <p class="muted-text">最近执行：${escapeHtml(formatTime(svc.last_ran_at))} · 模式：<code>${escapeHtml(cfg.mode || svc.mode || "unconfigured")}</code></p>
            <p style="margin:8px 0 0;font-size:0.87rem;">${escapeHtml(svc.last_message || "")}</p>
            <div class="service-card-actions">
              <button class="btn btn-secondary btn-sm" data-svc-action="test" data-id="${escapeHtml(svc.id)}" type="button">单独测试</button>
              <button class="btn btn-ghost btn-sm" data-svc-action="edit" data-id="${escapeHtml(svc.id)}" type="button">编辑</button>
              <button class="btn btn-ghost btn-sm" data-svc-action="toggle" data-id="${escapeHtml(svc.id)}" type="button">${isPaused ? "恢复启用" : "暂停"}</button>
              <button class="btn btn-danger-ghost btn-sm" data-svc-action="delete" data-id="${escapeHtml(svc.id)}" type="button">删除</button>
            </div>
          </article>
        `;
      })
      .join("");

    els.overviewList.innerHTML = services
      .map((svc) => {
        const cfg = checkinConfig[svc.id] || {};
        const isPaused = cfg.enabled === false || svc.last_status === "paused";
        const meta = getStatusMeta(isPaused ? "paused" : svc.last_status);
        return `
          <div class="todo-row">
            <div class="todo-left">
              <span class="todo-text"><strong>${escapeHtml(cfg.name || svc.name)}</strong></span>
            </div>
            <div class="todo-badges">
              <span class="muted-text" style="font-size:0.8rem;">${escapeHtml(formatTime(svc.last_ran_at))}</span>
              <span class="badge ${meta.badge}">${meta.label}</span>
            </div>
          </div>
        `;
      })
      .join("");

    const activeFirst = services.find((s) => (checkinConfig[s.id]?.enabled ?? true) !== false) || services[0];
    if (activeFirst) {
      const isPaused = checkinConfig[activeFirst.id]?.enabled === false || activeFirst.last_status === "paused";
      const meta = getStatusMeta(isPaused ? "paused" : activeFirst.last_status);
      els.pillCheckins.textContent = `打卡：${meta.label}`;
      els.pillCheckins.className = `status-pill ${meta.pill}`;
    }

    const history = checkinData.history || [];
    if (history.length === 0) {
      els.historyBody.innerHTML = `<tr><td colspan="5" class="muted-text">暂无执行历史记录。</td></tr>`;
    } else {
      els.historyBody.innerHTML = history
        .map((row) => {
          const meta = getStatusMeta(row.status);
          return `
            <tr>
              <td>${escapeHtml(formatTime(row.ran_at))}</td>
              <td>${escapeHtml(row.service_name || row.service_id)}</td>
              <td><code>${escapeHtml(row.mode || "-")}</code></td>
              <td><span class="badge ${meta.badge}">${meta.label}</span></td>
              <td>${escapeHtml(row.message || "")}</td>
            </tr>
          `;
        })
        .join("");
    }
  }

  async function maybeAutoTriggerToday() {
    if (!isGitHubConnected() || !checkinData) return;
    const todayCst = getTodayCstDateStr();
    if (autoTriggeredDate === todayCst) return;
    try {
      if (localStorage.getItem(AUTO_CHECKIN_STORAGE_KEY) === todayCst) return;
    } catch {
      // Ignore storage access restrictions
    }

    const services = Object.values(checkinData?.services || {});
    const needsCatchup = services.some((svc) => {
      const cfg = checkinConfig[svc.id] || {};
      if (cfg.enabled === false) return false;
      const status = String(svc.last_status || "");
      if (SKIP_AUTO_STATUSES.has(status)) return false;
      const doneToday =
        DONE_STATUSES.has(status) && formatCstDateFromIso(svc.last_ran_at) === todayCst;
      return !doneToday;
    });
    if (!needsCatchup) return;

    autoTriggeredDate = todayCst;
    try {
      localStorage.setItem(AUTO_CHECKIN_STORAGE_KEY, todayCst);
    } catch {
      // Ignore storage errors
    }

    try {
      await triggerWorkflow("daily-checkin.yml", {
        skip_delay: "true",
        skip_if_done_today: "true"
      });
      if (els.runStatusBanner) {
        els.runStatusBanner.classList.remove("hidden", "warn", "err");
        els.runStatusBanner.textContent = "检测到今日尚未打卡，已在后台自动触发补签（跳过随机延迟），正在查询执行状态…";
      }
      showToast("检测到今日尚未打卡，已在后台自动触发补签…");
      pollRecentRun();
    } catch (err) {
      console.warn("[checkins] auto-trigger failed:", err);
      showToast(`自动补签触发失败：${err.message}`, true);
      // Clear guard on failure so user/next refresh can retry without blocking
      autoTriggeredDate = "";
      try {
        localStorage.removeItem(AUTO_CHECKIN_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  }

  async function load() {
    loadError = "";
    if (!isGitHubConnected()) {
      checkinData = null;
      checkinConfig = {};
      render();
      return;
    }
    try {
      const bundle = await pullPrivateCheckinBundle();
      checkinData = bundle.checkins;
      checkinConfig = bundle.checkinConfig || {};
      lastLoadedCstDate = getTodayCstDateStr();
      render();
      maybeAutoTriggerToday();
    } catch (err) {
      loadError = err.message;
      render();
    }
  }

  function ensureCheckinDataObj() {
    if (!checkinData) {
      checkinData = {
        updated_at: new Date().toISOString(),
        private_mode: true,
        timezone: "Asia/Shanghai",
        services: {},
        history: []
      };
    }
    checkinData.services = checkinData.services || {};
    return checkinData;
  }

  function openEditModal(svcId) {
    const svc = checkinData?.services?.[svcId];
    if (!svc) return;
    const cfg = checkinConfig[svcId] || {};
    const isPaused = cfg.enabled === false || svc.last_status === "paused";

    els.editId.value = svcId;
    els.editSecretEnv.value = inferSecretEnv(svc);
    els.editName.value = cfg.name || svc.name || "";
    els.editEnabled.value = isPaused ? "false" : "true";
    els.editMode.value = cfg.mode || "";
    els.editBtnText.value = cfg.button_text || "";
    els.editUrl.value = cfg.url || svc.url || "";
    els.editSuccessKw.value = Array.isArray(cfg.success_keywords) ? cfg.success_keywords.join(", ") : "";
    els.editExpiredKw.value = Array.isArray(cfg.expired_keywords) ? cfg.expired_keywords.join(", ") : "";
    els.editCredential.value = "";
    els.editModal.classList.remove("hidden");
  }

  function closeEditModal() {
    els.editModal.classList.add("hidden");
  }

  async function saveEditModal() {
    const svcId = els.editId.value;
    const secretEnv = els.editSecretEnv.value;
    const svc = checkinData?.services?.[svcId];
    if (!svcId || !svc) return;

    const newName = els.editName.value.trim() || svc.name;
    const newEnabled = els.editEnabled.value === "true";
    const newMode = els.editMode.value;
    const newBtnText = els.editBtnText.value.trim();
    const newUrl = els.editUrl.value.trim();
    const successKws = splitKeywords(els.editSuccessKw.value);
    const expiredKws = splitKeywords(els.editExpiredKw.value);
    const rawCred = els.editCredential.value.trim();

    els.btnSaveEdit.disabled = true;
    try {
      if (rawCred) {
        if (!secretEnv) {
          throw new Error("未找到对应的 Secret 名称，无法更新加密凭据");
        }
        let secretPayload = null;
        if (/^curl\b/i.test(rawCred)) {
          const parsed = parseCurlCommand(rawCred);
          if (!parsed) {
            throw new Error("未能从输入的 cURL 中解析出有效的请求地址");
          }
          secretPayload = {
            ...parsed,
            name: newName,
            url: newUrl || parsed.url
          };
          if (newMode) secretPayload.mode = newMode;
        } else {
          const targetUrl = newUrl || svc.url;
          if (!/^https?:\/\/.+/i.test(targetUrl)) {
            throw new Error("更新 Cookie 时必须填写有效的目标页面 URL");
          }
          secretPayload = {
            mode: newMode || "playwright",
            name: newName,
            url: targetUrl,
            cookie: rawCred
              .replace(/^cookie\s*:\s*/i, "")
              .replace(/[\r\n\t]+/g, " ")
              .trim()
          };
        }
        if (newBtnText) secretPayload.button_text = newBtnText;
        if (successKws.length) secretPayload.success_keywords = successKws;
        if (expiredKws.length) secretPayload.expired_keywords = expiredKws;

        await updateRepoSecret(secretEnv, JSON.stringify(secretPayload));
      }

      checkinConfig[svcId] = {
        ...(checkinConfig[svcId] || {}),
        enabled: newEnabled,
        name: newName,
        url: newUrl,
        mode: newMode,
        button_text: newBtnText,
        success_keywords: successKws,
        expired_keywords: expiredKws
      };

      const dataObj = ensureCheckinDataObj();
      dataObj.services[svcId] = {
        ...svc,
        secret_env: secretEnv,
        name: newName,
        url: newUrl,
        enabled: newEnabled,
        mode: newMode || (newEnabled ? (svc.mode === "paused" ? "auto" : svc.mode) : "paused"),
        last_status: newEnabled ? (svc.last_status === "paused" ? "not_configured" : svc.last_status) : "paused",
        last_message: newEnabled
          ? rawCred
            ? "已更新配置与加密凭据，可点击「单独测试」验证"
            : "已在网页端更新服务配置"
          : "已在网页端暂停自动执行"
      };

      await savePrivateCheckinFiles({ checkins: dataObj, checkinConfig });
      closeEditModal();
      render();
      showToast(rawCred ? "配置与加密凭据已保存" : "服务配置已更新到 Private Gist");
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.btnSaveEdit.disabled = false;
    }
  }

  async function toggleServicePause(svcId) {
    const svc = checkinData?.services?.[svcId];
    if (!svc) return;
    const prevCfg = checkinConfig[svcId] || {};
    const currentlyPaused = prevCfg.enabled === false || svc.last_status === "paused";
    const nextEnabled = currentlyPaused;

    checkinConfig[svcId] = {
      ...prevCfg,
      enabled: nextEnabled,
      name: prevCfg.name || svc.name,
      url: prevCfg.url || svc.url || ""
    };

    const dataObj = ensureCheckinDataObj();
    dataObj.services[svcId] = {
      ...svc,
      enabled: nextEnabled,
      last_status: nextEnabled ? "not_configured" : "paused",
      mode: nextEnabled ? (svc.mode === "paused" ? "auto" : svc.mode) : "paused",
      last_message: nextEnabled ? "已恢复启用，将在下次定时任务执行" : "已在网页端暂停自动执行"
    };

    try {
      await savePrivateCheckinFiles({ checkins: dataObj, checkinConfig });
      render();
      showToast(nextEnabled ? `已恢复启用「${checkinConfig[svcId].name}」` : `已暂停「${checkinConfig[svcId].name}」`);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function deleteService(svcId) {
    const svc = checkinData?.services?.[svcId];
    if (!svc) return;
    const displayName = checkinConfig[svcId]?.name || svc.name || svcId;
    const secretEnv = inferSecretEnv(svc);

    if (
      !window.confirm(
        `确定要删除「${displayName}」吗？\n这将同时清除 GitHub Secret (${secretEnv || svcId}) 和该服务的私密配置。`
      )
    ) {
      return;
    }

    try {
      if (secretEnv) {
        await deleteRepoSecret(secretEnv);
      }
      delete checkinConfig[svcId];
      const dataObj = ensureCheckinDataObj();
      delete dataObj.services[svcId];
      await savePrivateCheckinFiles({ checkins: dataObj, checkinConfig });
      render();
      showToast(`已删除打卡服务「${displayName}」`);
    } catch (err) {
      showToast(`删除失败：${err.message}`, true);
    }
  }

  async function runTrigger(serviceId = "") {
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」中配置仓库与 Token", true);
      onOpenSettings?.();
      return;
    }
    els.triggerBtn.disabled = true;
    try {
      const inputs = { skip_delay: "true" };
      if (serviceId) inputs.service = serviceId;
      await triggerWorkflow("daily-checkin.yml", inputs);
      els.runStatusBanner.classList.remove("hidden", "warn", "err");
      els.runStatusBanner.textContent = serviceId
        ? `已触发单项打卡测试（${serviceId}，跳过随机延迟），正在后台查询运行状态…`
        : "已触发全部服务立即打卡测试（跳过随机延迟），正在后台查询运行状态…";
      showToast("已触发打卡测试，约 20~60 秒完成");
      pollRecentRun();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.triggerBtn.disabled = false;
    }
  }

  async function pollRecentRun() {
    for (let i = 0; i < 8; i += 1) {
      await new Promise((r) => setTimeout(r, 5000));
      try {
        const runs = await listWorkflowRuns("daily-checkin.yml");
        const latest = runs[0];
        if (!latest) continue;
        els.runStatusBanner.classList.remove("hidden", "warn", "err");
        els.runStatusBanner.innerHTML = `最近一次打卡任务状态：<strong>${escapeHtml(latest.status)}</strong>${
          latest.conclusion ? `（结果：${escapeHtml(latest.conclusion)}）` : ""
        } · <a href="${escapeHtml(latest.html_url)}" target="_blank" rel="noopener noreferrer">查看 GitHub Actions 日志 ↗</a>`;

        if (latest.status === "completed") {
          setTimeout(() => load(), 2000);
          break;
        }
      } catch {
        break;
      }
    }
  }

  els.servicesGrid.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-svc-action]");
    if (!btn) return;
    const action = btn.dataset.svcAction;
    const svcId = btn.dataset.id;
    if (!svcId) return;

    if (action === "test") runTrigger(svcId);
    else if (action === "edit") openEditModal(svcId);
    else if (action === "toggle") toggleServicePause(svcId);
    else if (action === "delete") deleteService(svcId);
  });

  els.addBtn?.addEventListener("click", () => {
    const usedIds = new Set(Object.keys(checkinData?.services || {}));
    const nextSlot = ALL_SLOTS.find((id) => !usedIds.has(id)) || ALL_SLOTS[0];
    const num = nextSlot.split("_")[1] || "1";
    const secretEnv = `CHECKIN_SERVICE_${num}_SECRET`;
    onAddService?.(secretEnv);
  });

  els.refreshBtn?.addEventListener("click", async () => {
    await load();
    if (isGitHubConnected()) {
      showToast("已从私密 Gist 刷新打卡状态");
    }
  });

  els.triggerBtn.addEventListener("click", () => runTrigger(""));
  els.btnSaveEdit?.addEventListener("click", saveEditModal);
  els.btnCancelEdit?.addEventListener("click", closeEditModal);
  els.btnCloseEdit?.addEventListener("click", closeEditModal);
  els.editModal?.addEventListener("click", (e) => {
    if (e.target === els.editModal) closeEditModal();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && isGitHubConnected()) {
      if (getTodayCstDateStr() !== lastLoadedCstDate) {
        load();
      }
    }
  });

  return {
    load,
    render
  };
}
