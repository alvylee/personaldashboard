import { encryptSecretForGitHub } from "./sealed_box.js";

const CONFIG_STORAGE_KEY = "daily_hub_gh_config_v1";
const GIST_FILENAME = "daily_hub_state.json";
const GIST_CHECKINS_FILENAME = "daily_hub_checkins.json";
const GIST_DESCRIPTION = "Personal Daily Hub Cloud Sync State (Private)";

export function inferRepoFromLocation() {
  try {
    const host = window.location.hostname.toLowerCase();
    if (host.endsWith(".github.io")) {
      const owner = host.split(".")[0];
      const pathParts = window.location.pathname.split("/").filter(Boolean);
      const repo = pathParts[0] || `${owner}.github.io`;
      return { owner, repo };
    }
  } catch {
    // ignore
  }
  return { owner: "", repo: "" };
}

export function loadGitHubConfig() {
  const inferred = inferRepoFromLocation();
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      owner: parsed.owner || inferred.owner || "",
      repo: parsed.repo || inferred.repo || "",
      branch: parsed.branch || "main",
      gistId: parsed.gistId || "",
      pat: parsed.pat || ""
    };
  } catch {
    return {
      owner: inferred.owner || "",
      repo: inferred.repo || "",
      branch: "main",
      gistId: "",
      pat: ""
    };
  }
}

export function saveGitHubConfig(cfg) {
  const clean = {
    owner: (cfg.owner || "").trim(),
    repo: (cfg.repo || "").trim(),
    branch: (cfg.branch || "main").trim() || "main",
    gistId: (cfg.gistId || "").trim(),
    pat: (cfg.pat || "").trim()
  };
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(clean));
  return clean;
}

export function clearGitHubPat() {
  const current = loadGitHubConfig();
  current.pat = "";
  return saveGitHubConfig(current);
}

export function isGitHubConnected() {
  const cfg = loadGitHubConfig();
  return Boolean(cfg.owner && cfg.repo && cfg.pat);
}

async function ghFetch(path, options = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("请先在右上角「GitHub 连接」中填写 Personal Access Token");
  }

  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${cfg.pat}`,
    "X-GitHub-Api-Version": "2022-11-28",
    ...(options.headers || {})
  };

  const resp = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers
  });

  if (resp.status === 204) {
    return null;
  }

  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }

  if (!resp.ok) {
    const msg = data?.message || `HTTP ${resp.status}`;
    throw new Error(`GitHub API 错误 (${resp.status}): ${msg}`);
  }
  return data;
}

function assertRepoConfigured() {
  const cfg = loadGitHubConfig();
  if (!cfg.owner || !cfg.repo) {
    throw new Error("请先填写 GitHub 用户名（Owner）与仓库名称（Repo）");
  }
  return cfg;
}

export async function testConnection() {
  const cfg = assertRepoConfigured();
  const user = await ghFetch("/user");
  const repo = await ghFetch(`/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`);
  return {
    login: user.login,
    repoFullName: repo.full_name,
    privateRepo: Boolean(repo.private)
  };
}

export async function findOrCreateSyncGist(initialState = {}) {
  const cfg = loadGitHubConfig();
  if (cfg.gistId) {
    try {
      const existing = await ghFetch(`/gists/${encodeURIComponent(cfg.gistId)}`);
      if (existing && existing.id) {
        return existing.id;
      }
    } catch {
      // Fall through to search/create
    }
  }

  const gists = await ghFetch("/gists?per_page=50");
  const matched = (gists || []).find(
    (g) =>
      g.files &&
      (Object.prototype.hasOwnProperty.call(g.files, GIST_FILENAME) ||
        Object.prototype.hasOwnProperty.call(g.files, GIST_CHECKINS_FILENAME))
  );
  if (matched) {
    saveGitHubConfig({ ...cfg, gistId: matched.id });
    return matched.id;
  }

  const created = await ghFetch("/gists", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      description: GIST_DESCRIPTION,
      public: false,
      files: {
        [GIST_FILENAME]: {
          content: JSON.stringify(initialState, null, 2)
        }
      }
    })
  });
  saveGitHubConfig({ ...cfg, gistId: created.id });
  return created.id;
}

export async function pullGistState() {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return null;
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: 0 }));
  const gist = await ghFetch(`/gists/${encodeURIComponent(gistId)}`);
  const file = gist?.files?.[GIST_FILENAME];
  if (!file || !file.content) {
    return null;
  }
  try {
    return JSON.parse(file.content);
  } catch {
    return null;
  }
}

export async function pullPrivateCheckins() {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return null;
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: 0 }));
  const gist = await ghFetch(`/gists/${encodeURIComponent(gistId)}`);
  const file = gist?.files?.[GIST_CHECKINS_FILENAME];
  if (!file || !file.content) {
    return null;
  }
  try {
    return JSON.parse(file.content);
  } catch {
    return null;
  }
}

export async function pushGistState(stateObj) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法同步到 Gist");
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist(stateObj));
  await ghFetch(`/gists/${encodeURIComponent(gistId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      description: GIST_DESCRIPTION,
      files: {
        [GIST_FILENAME]: {
          content: JSON.stringify(stateObj, null, 2)
        }
      }
    })
  });
  return gistId;
}

export async function updateRepoSecret(secretName, secretPlaintext) {
  const cfg = assertRepoConfigured();
  const cleanName = String(secretName || "").trim();
  if (!/^[A-Z_][A-Z0-9_]*$/i.test(cleanName)) {
    throw new Error("Secret 名称仅允许字母、数字和下划线，且不能以数字开头");
  }

  const keyResp = await ghFetch(
    `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/secrets/public-key`
  );
  const encryptedValue = await encryptSecretForGitHub(keyResp.key, secretPlaintext);

  await ghFetch(
    `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/secrets/${encodeURIComponent(cleanName)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        encrypted_value: encryptedValue,
        key_id: keyResp.key_id
      })
    }
  );
  return cleanName;
}

export async function setupPrivateGistAndActionsSecrets(initialState = { updatedAt: Date.now() }) {
  const cfg = assertRepoConfigured();
  if (!cfg.pat) {
    throw new Error("请先填写 GitHub Personal Access Token");
  }
  const gistId = await findOrCreateSyncGist(initialState);
  await updateRepoSecret("SYNC_GIST_ID", gistId);
  await updateRepoSecret("SYNC_GIST_TOKEN", cfg.pat);
  return { gistId, secretsSynced: true };
}

export async function triggerWorkflow(workflowFile, inputs = {}) {
  const cfg = assertRepoConfigured();
  await ghFetch(
    `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ref: cfg.branch || "main",
        inputs
      })
    }
  );
}

export async function listWorkflowRuns(workflowFile) {
  const cfg = assertRepoConfigured();
  const data = await ghFetch(
    `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=5`
  );
  return data?.workflow_runs || [];
}

export function getSecretsSettingsUrl() {
  const cfg = loadGitHubConfig();
  if (cfg.owner && cfg.repo) {
    return `https://github.com/${cfg.owner}/${cfg.repo}/settings/secrets/actions/new`;
  }
  return "https://github.com";
}

export function getActionsPageUrl() {
  const cfg = loadGitHubConfig();
  if (cfg.owner && cfg.repo) {
    return `https://github.com/${cfg.owner}/${cfg.repo}/actions`;
  }
  return "https://github.com";
}
