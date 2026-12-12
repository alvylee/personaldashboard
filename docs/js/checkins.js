import {
  getActionsPageUrl,
  isGitHubConnected,
  listWorkflowRuns,
  pullPrivateCheckins,
  triggerWorkflow
} from "./github_api.js";

const STATUS_META = {
  success: { label: "签到成功", badge: "badge-success", pill: "ok" },
  already_checked_in: { label: "今日已签", badge: "badge-teal", pill: "ok" },
  not_configured: { label: "待配置凭据", badge: "badge-neutral", pill: "warn" },
  auth_expired: { label: "Cookie 已过期", badge: "badge-warn", pill: "warn" },
  manual_required: { label: "需人工验证", badge: "badge-warn", pill: "warn" },
  failed: { label: "执行失败", badge: "badge-danger", pill: "err" }
};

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

export function createCheckinsModule({ showToast, onOpenSettings }) {
  let checkinData = null;
  let loadError = "";

  const els = {
    servicesGrid: document.getElementById("checkin-services-grid"),
    historyBody: document.getElementById("checkin-history-body"),
    triggerBtn: document.getElementById("btn-trigger-checkin"),
    refreshBtn: document.getElementById("btn-refresh-checkins"),
    runStatusBanner: document.getElementById("checkin-run-status"),
    actionsLink: document.getElementById("checkin-actions-link"),
    overviewList: document.getElementById("overview-checkin-list"),
    pillCheckins: document.getElementById("pill-checkins")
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

    if (!checkinData) {
      els.pillCheckins.textContent = "打卡：等待首次运行";
      els.pillCheckins.className = "status-pill warn";
      els.servicesGrid.innerHTML = `
        <div class="notice-banner" style="margin-bottom:0;">
          已连接你的 Private Gist，目前尚无自动打卡记录。<br />
          1. 先在「GitHub 连接」弹窗点击 <strong>一键初始化私密 Gist 并同步 Actions Secrets</strong>；<br />
          2. 在下方「凭据管理」保存你的服务 cURL 或 Cookie；<br />
          3. 点击上方 <strong>立即测试打卡</strong> 即可生成首条私密记录。
        </div>
      `;
      els.overviewList.innerHTML = `<p class="muted-text">尚无私密打卡记录，请先配置凭据并运行一次测试。</p>`;
      els.historyBody.innerHTML = `<tr><td colspan="5" class="muted-text">暂无执行历史记录。</td></tr>`;
      return;
    }

    const services = Object.values(checkinData.services || {});
    if (services.length === 0) {
      els.servicesGrid.innerHTML = `<p class="muted-text">暂无启用的打卡服务。</p>`;
      els.overviewList.innerHTML = `<p class="muted-text">暂无打卡服务。</p>`;
    } else {
      els.servicesGrid.innerHTML = services
        .map((svc) => {
          const meta = getStatusMeta(svc.last_status);
          const urlHtml = svc.url
            ? `<a class="muted-text" href="${escapeHtml(svc.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(svc.url)}</a>`
            : `<span class="muted-text">目标网址已加密托管</span>`;
          return `
            <article class="service-card">
              <div class="service-card-head">
                <div>
                  <h3>${escapeHtml(svc.name)}</h3>
                  ${urlHtml}
                </div>
                <span class="badge ${meta.badge}">${meta.label}</span>
              </div>
              <p class="muted-text">计划：${escapeHtml(svc.schedule_desc || "每日定时")}</p>
              <p class="muted-text">最近执行：${escapeHtml(formatTime(svc.last_ran_at))} · 模式：<code>${escapeHtml(svc.mode || "unconfigured")}</code></p>
              <p style="margin:8px 0 0;font-size:0.87rem;">${escapeHtml(svc.last_message || "")}</p>
            </article>
          `;
        })
        .join("");

      els.overviewList.innerHTML = services
        .map((svc) => {
          const meta = getStatusMeta(svc.last_status);
          return `
            <div class="todo-row">
              <div class="todo-left">
                <span class="todo-text"><strong>${escapeHtml(svc.name)}</strong></span>
              </div>
              <div class="todo-badges">
                <span class="muted-text" style="font-size:0.8rem;">${escapeHtml(formatTime(svc.last_ran_at))}</span>
                <span class="badge ${meta.badge}">${meta.label}</span>
              </div>
            </div>
          `;
        })
        .join("");
    }

    const primary = services[0];
    if (primary) {
      const meta = getStatusMeta(primary.last_status);
      els.pillCheckins.textContent = `打卡：${meta.label}`;
      els.pillCheckins.className = `status-pill ${meta.pill}`;
    } else {
      els.pillCheckins.textContent = "打卡：无服务";
      els.pillCheckins.className = "status-pill";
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

  async function load() {
    loadError = "";
    if (!isGitHubConnected()) {
      checkinData = null;
      render();
      return;
    }
    try {
      checkinData = await pullPrivateCheckins();
      render();
    } catch (err) {
      loadError = err.message;
      render();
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

  els.refreshBtn?.addEventListener("click", async () => {
    await load();
    if (isGitHubConnected()) {
      showToast("已从私密 Gist 刷新打卡状态");
    }
  });

  els.triggerBtn.addEventListener("click", async () => {
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」中配置仓库与 Token", true);
      onOpenSettings?.();
      return;
    }
    els.triggerBtn.disabled = true;
    try {
      await triggerWorkflow("daily-checkin.yml", { skip_delay: "true" });
      els.runStatusBanner.classList.remove("hidden", "warn", "err");
      els.runStatusBanner.textContent =
        "已触发立即打卡测试（跳过随机延迟），正在后台查询运行状态…";
      showToast("已触发立即测试打卡，约 20~60 秒完成");
      pollRecentRun();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.triggerBtn.disabled = false;
    }
  });

  return {
    load,
    render
  };
}
