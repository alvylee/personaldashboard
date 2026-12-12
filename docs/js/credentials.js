import {
  getSecretsSettingsUrl,
  isGitHubConnected,
  pullPrivateCheckinBundle,
  savePrivateCheckinFiles,
  updateRepoSecret
} from "./github_api.js";

function tokenizeShell(command) {
  const normalized = String(command || "").replace(/\\\r?\n/g, " ");
  const tokens = [];
  let current = "";
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];

    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      i += 1;
      continue;
    }

    // ANSI-C quoting: $'...'
    if (ch === "$" && normalized[i + 1] === "'") {
      i += 2;
      while (i < normalized.length && normalized[i] !== "'") {
        if (normalized[i] === "\\" && i + 1 < normalized.length) {
          i += 1;
          const esc = normalized[i];
          if (esc === "n") current += "\n";
          else if (esc === "t") current += "\t";
          else if (esc === "r") current += "\r";
          else current += esc;
        } else {
          current += normalized[i];
        }
        i += 1;
      }
      i += 1;
      continue;
    }

    if (ch === "'") {
      i += 1;
      while (i < normalized.length && normalized[i] !== "'") {
        current += normalized[i];
        i += 1;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      i += 1;
      while (i < normalized.length && normalized[i] !== '"') {
        if (normalized[i] === "\\" && i + 1 < normalized.length) {
          i += 1;
          current += normalized[i];
        } else {
          current += normalized[i];
        }
        i += 1;
      }
      i += 1;
      continue;
    }

    if (ch === "\\" && i + 1 < normalized.length) {
      i += 1;
      current += normalized[i];
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  if (current) {
    tokens.push(current);
  }
  return tokens;
}

export function parseCurlCommand(curlText) {
  const tokens = tokenizeShell(curlText);
  if (tokens.length === 0) {
    return null;
  }

  let url = "";
  let method = "";
  const headers = {};
  let cookie = "";
  const dataParts = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (i === 0 && tok.toLowerCase() === "curl") continue;

    if (tok === "-X" || tok === "--request") {
      method = (tokens[++i] || "").toUpperCase();
    } else if (tok === "--url") {
      url = tokens[++i] || url;
    } else if (tok === "-H" || tok === "--header") {
      const headerLine = tokens[++i] || "";
      const sep = headerLine.indexOf(":");
      if (sep > 0) {
        const key = headerLine.slice(0, sep).trim();
        const val = headerLine.slice(sep + 1).trim();
        if (key.toLowerCase() === "cookie") {
          cookie = cookie ? `${cookie}; ${val}` : val;
        } else {
          headers[key] = val;
        }
      }
    } else if (tok === "-b" || tok === "--cookie") {
      const c = tokens[++i] || "";
      if (c) cookie = cookie ? `${cookie}; ${c}` : c;
    } else if (
      tok === "-d" ||
      tok === "--data" ||
      tok === "--data-raw" ||
      tok === "--data-binary" ||
      tok === "--data-urlencode"
    ) {
      const d = tokens[++i];
      if (d !== undefined) dataParts.push(d);
    } else if (tok.startsWith("-")) {
      if (["-A", "--user-agent", "-e", "--referer", "-u", "--user"].includes(tok)) {
        const val = tokens[++i] || "";
        if ((tok === "-e" || tok === "--referer") && val) {
          headers.Referer = val;
        }
      }
    } else if (!url && /^https?:\/\//i.test(tok)) {
      url = tok;
    }
  }

  if (!url) {
    return null;
  }

  const body = dataParts.length ? dataParts.join("&") : "";
  const finalMethod = method || (body ? "POST" : "GET");

  return {
    mode: "http",
    url,
    method: finalMethod,
    headers,
    cookie,
    body
  };
}

function maskValue(val) {
  const str = String(val || "");
  if (!str) return "无";
  if (str.length <= 12) return "*** (已隐藏)";
  return `${str.slice(0, 6)}…${str.slice(-4)} (共 ${str.length} 字符)`;
}

function splitKeywords(raw) {
  return String(raw || "")
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function createCredentialsModule({ showToast, onOpenSettings, onCredentialsSaved }) {
  const els = {
    secretSelect: document.getElementById("cred-secret-name"),
    customSecretInput: document.getElementById("cred-custom-secret-name"),
    displayNameInput: document.getElementById("cred-service-display-name"),
    manualLink: document.getElementById("cred-manual-secrets-link"),
    tabs: document.querySelectorAll("[data-cred-mode]"),
    paneCurl: document.getElementById("cred-pane-curl"),
    paneCookie: document.getElementById("cred-pane-cookie"),
    paneWebhook: document.getElementById("cred-pane-webhook"),
    curlInput: document.getElementById("curl-input"),
    curlPreview: document.getElementById("curl-preview"),
    curlSuccessKw: document.getElementById("curl-success-kw"),
    curlExpiredKw: document.getElementById("curl-expired-kw"),
    btnSaveCurl: document.getElementById("btn-save-curl"),
    btnCopyCurlJson: document.getElementById("btn-copy-curl-json"),
    cookieUrlInput: document.getElementById("cookie-url-input"),
    cookieBtnText: document.getElementById("cookie-btn-text"),
    cookieInput: document.getElementById("cookie-input"),
    btnSaveCookie: document.getElementById("btn-save-cookie"),
    btnCopyCookieJson: document.getElementById("btn-copy-cookie-json"),
    webhookInput: document.getElementById("webhook-url-input"),
    btnSaveWebhook: document.getElementById("btn-save-webhook")
  };

  function refreshLinks() {
    els.manualLink.href = getSecretsSettingsUrl();
  }

  function getTargetSecretName() {
    if (els.secretSelect.value === "__custom__") {
      return els.customSecretInput.value.trim();
    }
    return els.secretSelect.value;
  }

  function buildCurlSecretPayload() {
    const parsed = parseCurlCommand(els.curlInput.value);
    if (!parsed) {
      throw new Error("未能从 cURL 中解析出有效的 http/https 请求地址，请确认复制完整");
    }
    const displayName = els.displayNameInput.value.trim();
    if (displayName) {
      parsed.name = displayName;
    }
    const successKws = splitKeywords(els.curlSuccessKw.value);
    const expiredKws = splitKeywords(els.curlExpiredKw.value);
    if (successKws.length) parsed.success_keywords = successKws;
    if (expiredKws.length) parsed.expired_keywords = expiredKws;
    return {
      jsonText: JSON.stringify(parsed),
      meta: {
        mode: "http",
        name: displayName,
        url: parsed.url,
        button_text: "",
        success_keywords: successKws,
        expired_keywords: expiredKws
      }
    };
  }

  function buildCookieSecretPayload() {
    const cookie = els.cookieInput.value
      .trim()
      .replace(/^cookie\s*:\s*/i, "")
      .replace(/[\r\n\t]+/g, " ")
      .trim();
    const url = els.cookieUrlInput.value.trim();
    const buttonText = els.cookieBtnText.value.trim();
    const displayName = els.displayNameInput.value.trim();

    if (!/^https?:\/\/.+/i.test(url)) {
      throw new Error("请填写有效的目标页面 URL（需以 http:// 或 https:// 开头）");
    }
    if (!cookie) {
      throw new Error("请先粘贴 Cookie 字符串");
    }
    const payload = {
      mode: "playwright",
      url,
      cookie
    };
    if (displayName) {
      payload.name = displayName;
    }
    if (buttonText) {
      payload.button_text = buttonText;
    }
    return {
      jsonText: JSON.stringify(payload),
      meta: {
        mode: "playwright",
        name: displayName,
        url,
        button_text: buttonText,
        success_keywords: [],
        expired_keywords: []
      }
    };
  }

  function inferServiceIdFromSecret(secretName) {
    const m = /^CHECKIN_SERVICE_(\d+)_SECRET$/i.exec(String(secretName || "").trim());
    return m ? `service_${m[1]}` : "";
  }

  async function syncMetadataToGist(secretName, meta) {
    const svcId = inferServiceIdFromSecret(secretName);
    if (!svcId || !meta) return;

    const bundle = await pullPrivateCheckinBundle();
    const checkinConfig = { ...(bundle.checkinConfig || {}) };
    const slotNum = svcId.split("_")[1] || "1";
    const fallbackName = `自动打卡服务 ${slotNum}`;
    const existingCfg = checkinConfig[svcId] || {};

    checkinConfig[svcId] = {
      ...existingCfg,
      enabled: true,
      mode: meta.mode || existingCfg.mode || "",
      name: meta.name || existingCfg.name || fallbackName,
      url: meta.url || existingCfg.url || "",
      button_text: meta.button_text || "",
      success_keywords: meta.success_keywords || [],
      expired_keywords: meta.expired_keywords || []
    };

    const checkins = bundle.checkins || {
      updated_at: new Date().toISOString(),
      private_mode: true,
      timezone: "Asia/Shanghai",
      services: {},
      history: []
    };
    checkins.services = { ...(checkins.services || {}) };
    const prevSvc = checkins.services[svcId] || {};
    checkins.services[svcId] = {
      ...prevSvc,
      id: svcId,
      secret_env: secretName,
      name: checkinConfig[svcId].name,
      url: checkinConfig[svcId].url,
      enabled: true,
      schedule_desc: prevSvc.schedule_desc || "每天 00:05 后随机延迟执行",
      last_status: prevSvc.last_status && prevSvc.last_status !== "paused" ? prevSvc.last_status : "not_configured",
      last_message: "已更新加密凭据，可点击「单独测试」或「立即测试打卡」验证",
      last_ran_at: prevSvc.last_ran_at || "",
      mode: meta.mode || prevSvc.mode || "unconfigured"
    };

    await savePrivateCheckinFiles({ checkins, checkinConfig });
  }

  async function saveToGitHubSecret(secretName, plaintext, triggerBtn, meta = null) {
    if (!secretName) {
      showToast("请填写有效的 Secret 名称", true);
      return;
    }
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」配置仓库与 PAT（或使用右侧复制按钮手动粘贴）", true);
      onOpenSettings?.();
      return;
    }
    triggerBtn.disabled = true;
    try {
      await updateRepoSecret(secretName, plaintext);
      if (meta) {
        try {
          await syncMetadataToGist(secretName, meta);
          onCredentialsSaved?.();
        } catch {
          // Secret already saved; Gist metadata sync is best-effort
        }
      }
      showToast(`已加密并成功保存到 GitHub Secret: ${secretName}`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      triggerBtn.disabled = false;
    }
  }

  function selectTargetSlot(secretEnv) {
    const options = Array.from(els.secretSelect.options).map((o) => o.value);
    if (options.includes(secretEnv)) {
      els.secretSelect.value = secretEnv;
      els.customSecretInput.classList.add("hidden");
    } else {
      els.secretSelect.value = "__custom__";
      els.customSecretInput.value = secretEnv;
      els.customSecretInput.classList.remove("hidden");
    }
    document.getElementById("credentials-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    setTimeout(() => els.displayNameInput?.focus(), 250);
  }

  async function copyToClipboard(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已复制 ${label}，可前往 GitHub Secrets 页面手动粘贴`);
    } catch {
      showToast("浏览器拒绝访问剪贴板，请检查权限", true);
    }
  }

  els.secretSelect.addEventListener("change", () => {
    const isCustom = els.secretSelect.value === "__custom__";
    els.customSecretInput.classList.toggle("hidden", !isCustom);
  });

  els.tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const mode = tab.dataset.credMode;
      els.tabs.forEach((t) => t.classList.toggle("active", t === tab));
      els.paneCurl.classList.toggle("active", mode === "curl");
      els.paneCookie.classList.toggle("active", mode === "cookie");
      els.paneWebhook.classList.toggle("active", mode === "webhook");
    });
  });

  els.curlInput.addEventListener("input", () => {
    const raw = els.curlInput.value.trim();
    if (!raw) {
      els.curlPreview.textContent = "等待粘贴 cURL 命令后自动解析 URL、Method、Cookie 与请求头…";
      return;
    }
    const parsed = parseCurlCommand(raw);
    if (!parsed) {
      els.curlPreview.textContent = "暂未识别到有效的 curl URL，请粘贴以 curl 开头的完整命令。";
      return;
    }
    const headerKeys = Object.keys(parsed.headers).join(", ") || "无";
    els.curlPreview.innerHTML = `
      <strong>解析预览：</strong>
      <code>${parsed.method}</code> ${parsed.url}<br />
      <strong>Cookie：</strong>${maskValue(parsed.cookie)} ｜ <strong>请求头：</strong>${headerKeys}${
        parsed.body ? ` ｜ <strong>Body：</strong>${parsed.body.length} 字符` : ""
      }
    `;
  });

  els.btnSaveCurl.addEventListener("click", async () => {
    try {
      const { jsonText, meta } = buildCurlSecretPayload();
      await saveToGitHubSecret(getTargetSecretName(), jsonText, els.btnSaveCurl, meta);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.btnCopyCurlJson.addEventListener("click", () => {
    try {
      const { jsonText } = buildCurlSecretPayload();
      copyToClipboard(jsonText, `${getTargetSecretName()} JSON`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.btnSaveCookie.addEventListener("click", async () => {
    try {
      const { jsonText, meta } = buildCookieSecretPayload();
      await saveToGitHubSecret(getTargetSecretName(), jsonText, els.btnSaveCookie, meta);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.btnCopyCookieJson.addEventListener("click", () => {
    try {
      const { jsonText } = buildCookieSecretPayload();
      copyToClipboard(jsonText, `${getTargetSecretName()} JSON`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.btnSaveWebhook.addEventListener("click", async () => {
    const url = els.webhookInput.value.trim();
    if (!url) {
      showToast("请输入 Webhook URL", true);
      return;
    }
    await saveToGitHubSecret("NOTIFY_WEBHOOK_URL", url, els.btnSaveWebhook);
  });

  refreshLinks();

  return {
    refreshLinks,
    selectTargetSlot
  };
}
