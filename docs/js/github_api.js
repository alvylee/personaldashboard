import { encryptSecretForGitHub } from "./sealed_box.js";

const CONFIG_STORAGE_KEY = "daily_hub_gh_config_v1";
const GIST_FILENAME = "daily_hub_state.json";
const GIST_CHECKINS_FILENAME = "daily_hub_checkins.json";
const GIST_CONFIG_FILENAME = "daily_hub_checkin_config.json";
const GIST_PODCAST_CONFIG_FILENAME = "daily_hub_podcast_config.json";
const GIST_PODCAST_DATA_FILENAME = "daily_hub_podcasts_data.json";
const GIST_PODCAST_TRANSCRIPTS_FILENAME = "daily_hub_podcast_transcripts.json";
const GIST_FRENCH_FILENAME = "daily_hub_french.json";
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

export async function pullPrivateCheckinBundle() {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return { checkins: null, checkinConfig: {} };
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: 0 }));
  const gist = await ghFetch(`/gists/${encodeURIComponent(gistId)}`);

  let checkins = null;
  const checkinsFile = gist?.files?.[GIST_CHECKINS_FILENAME];
  if (checkinsFile && checkinsFile.content) {
    try {
      checkins = JSON.parse(checkinsFile.content);
    } catch {
      checkins = null;
    }
  }

  let checkinConfig = {};
  const configFile = gist?.files?.[GIST_CONFIG_FILENAME];
  if (configFile && configFile.content) {
    try {
      const parsed = JSON.parse(configFile.content);
      if (parsed && typeof parsed === "object") {
        checkinConfig = parsed;
      }
    } catch {
      checkinConfig = {};
    }
  }

  return { checkins, checkinConfig };
}

export async function pullPrivateCheckins() {
  const bundle = await pullPrivateCheckinBundle();
  return bundle.checkins;
}

export async function savePrivateCheckinFiles({ checkins, checkinConfig } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法同步到 Private Gist");
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: Date.now() }));
  const files = {};
  if (checkins !== undefined) {
    files[GIST_CHECKINS_FILENAME] = {
      content: JSON.stringify(checkins, null, 2)
    };
  }
  if (checkinConfig !== undefined) {
    files[GIST_CONFIG_FILENAME] = {
      content: JSON.stringify(checkinConfig, null, 2)
    };
  }
  if (Object.keys(files).length === 0) {
    return gistId;
  }

  await ghFetch(`/gists/${encodeURIComponent(gistId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      description: GIST_DESCRIPTION,
      files
    })
  });
  return gistId;
}

export async function pullPrivatePodcastBundle() {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return { podcastData: null, podcastConfig: null };
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: 0 }));
  const gist = await ghFetch(`/gists/${encodeURIComponent(gistId)}`);

  let podcastData = null;
  const dataFile = gist?.files?.[GIST_PODCAST_DATA_FILENAME];
  if (dataFile && dataFile.content) {
    try {
      podcastData = JSON.parse(dataFile.content);
    } catch {
      podcastData = null;
    }
  }

  let podcastConfig = null;
  const cfgFile = gist?.files?.[GIST_PODCAST_CONFIG_FILENAME];
  if (cfgFile && cfgFile.content) {
    try {
      podcastConfig = JSON.parse(cfgFile.content);
    } catch {
      podcastConfig = null;
    }
  }

  return { podcastData, podcastConfig };
}

export async function savePrivatePodcastConfig(podcasts) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法保存到 Private Gist");
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: Date.now() }));
  const payload = {
    updated_at: new Date().toISOString(),
    private_mode: true,
    podcasts: Array.isArray(podcasts) ? podcasts : []
  };

  await ghFetch(`/gists/${encodeURIComponent(gistId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      description: GIST_DESCRIPTION,
      files: {
        [GIST_PODCAST_CONFIG_FILENAME]: {
          content: JSON.stringify(payload, null, 2)
        }
      }
    })
  });
  return gistId;
}

export async function pullPrivatePodcastTranscripts() {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return null;
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: 0 }));
  const gist = await ghFetch(`/gists/${encodeURIComponent(gistId)}`);
  const file = gist?.files?.[GIST_PODCAST_TRANSCRIPTS_FILENAME];
  if (!file || !file.content) {
    return { transcripts: {}, updatedAt: 0 };
  }
  try {
    const parsed = JSON.parse(file.content);
    return {
      transcripts: parsed.transcripts && typeof parsed.transcripts === "object" ? parsed.transcripts : {},
      updatedAt: Number(parsed.updatedAt || 0)
    };
  } catch {
    return { transcripts: {}, updatedAt: 0 };
  }
}

export async function savePrivatePodcastTranscripts(transcriptState) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法保存到 Private Gist");
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: Date.now() }));
  const payload = {
    updatedAt: Number(transcriptState?.updatedAt || Date.now()),
    private_mode: true,
    transcripts:
      transcriptState?.transcripts && typeof transcriptState.transcripts === "object"
        ? transcriptState.transcripts
        : {}
  };
  await ghFetch(`/gists/${encodeURIComponent(gistId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      description: GIST_DESCRIPTION,
      files: {
        [GIST_PODCAST_TRANSCRIPTS_FILENAME]: {
          content: JSON.stringify(payload)
        }
      }
    })
  });
  return gistId;
}

export async function pullPrivateFrenchNotes() {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return null;
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: 0 }));
  const gist = await ghFetch(`/gists/${encodeURIComponent(gistId)}`);
  const file = gist?.files?.[GIST_FRENCH_FILENAME];
  if (!file || !file.content) {
    return { notes: [], updatedAt: 0 };
  }
  try {
    const parsed = JSON.parse(file.content);
    return {
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      practice: parsed.practice && typeof parsed.practice === "object" ? parsed.practice : {},
      updatedAt: Number(parsed.updatedAt || 0)
    };
  } catch {
    return { notes: [], practice: {}, updatedAt: 0 };
  }
}

export async function savePrivateFrenchNotes(frenchState) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法保存到 Private Gist");
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist({ updatedAt: Date.now() }));
  const payload = {
    updatedAt: Number(frenchState?.updatedAt || Date.now()),
    private_mode: true,
    notes: Array.isArray(frenchState?.notes) ? frenchState.notes : [],
    practice: frenchState?.practice && typeof frenchState.practice === "object" ? frenchState.practice : {}
  };

  await ghFetch(`/gists/${encodeURIComponent(gistId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      description: GIST_DESCRIPTION,
      files: {
        [GIST_FRENCH_FILENAME]: {
          content: JSON.stringify(payload, null, 2)
        }
      }
    })
  });
  return gistId;
}

export async function pushGistState(stateObj, { keepalive = false } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法同步到 Gist");
  }
  const gistId = cfg.gistId || (await findOrCreateSyncGist(stateObj));
  const fetchOpts = {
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
  };
  if (keepalive) {
    fetchOpts.keepalive = true;
  }
  await ghFetch(`/gists/${encodeURIComponent(gistId)}`, fetchOpts);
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

export async function deleteRepoSecret(secretName) {
  const cfg = assertRepoConfigured();
  const cleanName = String(secretName || "").trim();
  if (!cleanName) {
    return;
  }
  try {
    await ghFetch(
      `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/secrets/${encodeURIComponent(cleanName)}`,
      { method: "DELETE" }
    );
  } catch (err) {
    // 404 means the secret does not exist (already deleted)
    if (!String(err?.message || "").includes("(404)")) {
      throw err;
    }
  }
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

function encodeRepoPath(filePath) {
  return String(filePath || "")
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const chunkSize = 0x8000;
  let bin = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

export async function readRepoJsonFile(filePath) {
  const cfg = assertRepoConfigured();
  const encodedPath = encodeRepoPath(filePath);
  const branch = encodeURIComponent(cfg.branch || "main");
  const resp = await ghFetch(
    `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodedPath}?ref=${branch}`
  );
  const text = decodeBase64Utf8(resp.content || "");
  return {
    sha: resp.sha || "",
    data: text ? JSON.parse(text) : {}
  };
}

export async function writeRepoJsonFile(filePath, data, sha, message) {
  const cfg = assertRepoConfigured();
  const encodedPath = encodeRepoPath(filePath);
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const resp = await ghFetch(
    `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodedPath}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: message || `chore: update ${filePath}`,
        content: encodeBase64Utf8(content),
        sha,
        branch: cfg.branch || "main"
      })
    }
  );
  return {
    sha: resp?.content?.sha || sha
  };
}
