import { encryptSecretForGitHub } from "./sealed_box.js";

const CONFIG_STORAGE_KEY = "daily_hub_gh_config_v1";
const GIST_FILENAME = "daily_hub_state.json";
const GIST_CHECKINS_FILENAME = "daily_hub_checkins.json";
const GIST_CONFIG_FILENAME = "daily_hub_checkin_config.json";
const GIST_PODCAST_CONFIG_FILENAME = "daily_hub_podcast_config.json";
const GIST_PODCAST_DATA_FILENAME = "daily_hub_podcasts_data.json";
const GIST_PODCAST_TRANSCRIPTS_FILENAME = "daily_hub_podcast_transcripts.json";
const GIST_FRENCH_FILENAME = "daily_hub_french.json";
const GIST_NEWSPAPER_FILENAME = "daily_hub_newspaper.json";
const GIST_DESCRIPTION = "Personal Daily Hub Cloud Sync State (Private)";
const RATE_LIMIT_UNTIL_KEY = "daily_hub_gh_rl_until_v1";
const GIST_CACHE_TTL_MS = 10000;
const KEEPALIVE_MAX_BYTES = 55000;

let gistCache = { gistId: "", data: null, etag: "", fetchedAt: 0 };
let gistFetchInFlight = null;
let findGistInFlight = null;
let gistPatchQueue = Promise.resolve();

function formatClockHHMM(ms) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function getRateLimitUntilMs() {
  try {
    const raw = localStorage.getItem(RATE_LIMIT_UNTIL_KEY);
    const val = Number(raw || 0);
    if (!Number.isFinite(val) || val <= Date.now()) {
      return 0;
    }
    return val;
  } catch {
    return 0;
  }
}

function setRateLimitUntilMs(untilMs) {
  try {
    if (!untilMs || untilMs <= Date.now()) {
      localStorage.removeItem(RATE_LIMIT_UNTIL_KEY);
    } else {
      localStorage.setItem(RATE_LIMIT_UNTIL_KEY, String(Math.floor(untilMs)));
    }
  } catch {
    // ignore storage errors
  }
}

export function getRateLimitStatus() {
  const untilMs = getRateLimitUntilMs();
  const now = Date.now();
  return {
    blocked: untilMs > now,
    untilMs,
    remainingSec: untilMs > now ? Math.max(0, Math.ceil((untilMs - now) / 1000)) : 0
  };
}

export function invalidateSyncGistCache() {
  gistCache.fetchedAt = 0;
}

function resetGistCacheAndBackoff() {
  gistCache = { gistId: "", data: null, etag: "", fetchedAt: 0 };
  gistFetchInFlight = null;
  findGistInFlight = null;
  setRateLimitUntilMs(0);
}

function buildRateLimitError(message, untilMs) {
  const err = new Error(message);
  err.isRateLimit = true;
  err.retryAt = untilMs;
  return err;
}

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
  const prev = loadGitHubConfig();
  const clean = {
    owner: (cfg.owner || "").trim(),
    repo: (cfg.repo || "").trim(),
    branch: (cfg.branch || "main").trim() || "main",
    gistId: (cfg.gistId || "").trim(),
    pat: (cfg.pat || "").trim()
  };
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(clean));
  if (clean.pat !== prev.pat || clean.gistId !== prev.gistId) {
    resetGistCacheAndBackoff();
  }
  return clean;
}

export function clearGitHubPat() {
  const current = loadGitHubConfig();
  current.pat = "";
  resetGistCacheAndBackoff();
  return saveGitHubConfig(current);
}

export function isGitHubConnected() {
  const cfg = loadGitHubConfig();
  return Boolean(cfg.owner && cfg.repo && cfg.pat);
}

async function ghFetchWithMeta(path, options = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("请先在右上角「GitHub 连接」中填写 Personal Access Token");
  }

  const rl = getRateLimitStatus();
  if (rl.blocked && !options.bypassRateLimit) {
    throw buildRateLimitError(
      `GitHub API 暂时限流，将于 ${formatClockHHMM(rl.untilMs)} 后自动恢复（本地保存不受影响）`,
      rl.untilMs
    );
  }

  const { bypassRateLimit: _ignored, ...fetchOptions } = options;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${cfg.pat}`,
    "X-GitHub-Api-Version": "2022-11-28",
    ...(fetchOptions.headers || {})
  };

  const resp = await fetch(`https://api.github.com${path}`, {
    ...fetchOptions,
    headers
  });

  if (resp.status === 204 || resp.status === 304) {
    return { status: resp.status, data: null, headers: resp.headers };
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
    const remaining = resp.headers?.get?.("X-RateLimit-Remaining");
    const retryAfter = resp.headers?.get?.("Retry-After");
    const resetHeader = resp.headers?.get?.("X-RateLimit-Reset");
    const isRateLimited =
      resp.status === 429 ||
      (resp.status === 403 &&
        (/rate limit/i.test(msg) || remaining === "0" || Boolean(retryAfter)));
    if (isRateLimited) {
      const now = Date.now();
      let untilMs = now + 120 * 1000;
      const retrySec = Number(retryAfter);
      const resetEpoch = Number(resetHeader);
      if (Number.isFinite(retrySec) && retrySec > 0) {
        untilMs = now + Math.min(3660, Math.max(30, retrySec)) * 1000;
      } else if (remaining === "0" && Number.isFinite(resetEpoch) && resetEpoch * 1000 > now) {
        untilMs = Math.min(now + 3660 * 1000, resetEpoch * 1000 + 2000);
      }
      setRateLimitUntilMs(untilMs);
      throw buildRateLimitError(
        `GitHub API 限流 (${resp.status})，将于 ${formatClockHHMM(untilMs)} 后自动恢复：${msg}`,
        untilMs
      );
    }
    throw new Error(`GitHub API 错误 (${resp.status}): ${msg}`);
  }
  return { status: resp.status, data, headers: resp.headers };
}

async function ghFetch(path, options = {}) {
  const res = await ghFetchWithMeta(path, options);
  return res.data;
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
  if (findGistInFlight) {
    return findGistInFlight;
  }
  findGistInFlight = (async () => {
    const cfg = loadGitHubConfig();
    if (cfg.gistId) {
      try {
        const res = await ghFetchWithMeta(`/gists/${encodeURIComponent(cfg.gistId)}`);
        if (res.data && res.data.id) {
          gistCache = {
            gistId: res.data.id,
            data: res.data,
            etag: res.headers?.get?.("ETag") || res.headers?.get?.("etag") || "",
            fetchedAt: Date.now()
          };
          return res.data.id;
        }
      } catch (err) {
        if (err?.isRateLimit) throw err;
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
            content: JSON.stringify(initialState)
          }
        }
      })
    });
    saveGitHubConfig({ ...cfg, gistId: created.id });
    gistCache = { gistId: created.id, data: created, etag: "", fetchedAt: Date.now() };
    return created.id;
  })();

  try {
    return await findGistInFlight;
  } finally {
    findGistInFlight = null;
  }
}

async function resolveSyncGistId(initialState = { updatedAt: 0 }) {
  const cfg = loadGitHubConfig();
  if (cfg.gistId) {
    return cfg.gistId;
  }
  return findOrCreateSyncGist(initialState);
}

async function fetchSyncGist({ force = false, maxAgeMs = GIST_CACHE_TTL_MS } = {}) {
  const gistId = await resolveSyncGistId({ updatedAt: 0 });
  if (
    !force &&
    gistCache.data &&
    gistCache.gistId === gistId &&
    Date.now() - gistCache.fetchedAt < maxAgeMs
  ) {
    return gistCache.data;
  }
  if (gistFetchInFlight && gistFetchInFlight.gistId === gistId) {
    return gistFetchInFlight.promise;
  }

  const headers = {};
  if (gistCache.gistId === gistId && gistCache.etag && gistCache.data) {
    headers["If-None-Match"] = gistCache.etag;
  }

  const promise = (async () => {
    const res = await ghFetchWithMeta(`/gists/${encodeURIComponent(gistId)}`, { headers });
    if (res.status === 304 && gistCache.data && gistCache.gistId === gistId) {
      gistCache.fetchedAt = Date.now();
      return gistCache.data;
    }
    gistCache = {
      gistId,
      data: res.data,
      etag: res.headers?.get?.("ETag") || res.headers?.get?.("etag") || "",
      fetchedAt: Date.now()
    };
    return res.data;
  })();

  gistFetchInFlight = { gistId, promise };
  try {
    return await promise;
  } finally {
    if (gistFetchInFlight && gistFetchInFlight.promise === promise) {
      gistFetchInFlight = null;
    }
  }
}

async function patchSyncGist(filesPayload, { keepalive = false } = {}) {
  const gistId = await resolveSyncGistId({ updatedAt: Date.now() });
  const bodyStr = JSON.stringify({
    description: GIST_DESCRIPTION,
    files: filesPayload
  });

  const runPatch = async () => {
    const fetchOpts = {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: bodyStr
    };
    if (keepalive && bodyStr.length <= KEEPALIVE_MAX_BYTES) {
      fetchOpts.keepalive = true;
    }
    const res = await ghFetchWithMeta(`/gists/${encodeURIComponent(gistId)}`, fetchOpts);
    if (res.data) {
      gistCache = {
        gistId,
        data: res.data,
        etag: res.headers?.get?.("ETag") || res.headers?.get?.("etag") || gistCache.etag,
        fetchedAt: Date.now()
      };
    }
    return gistId;
  };

  if (keepalive) {
    return runPatch();
  }

  const queued = gistPatchQueue.catch(() => {}).then(runPatch);
  gistPatchQueue = queued;
  return queued;
}

export async function pullGistState({ force = false } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return null;
  }
  const gist = await fetchSyncGist({ force });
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

export async function pullPrivateCheckinBundle({ force = false } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return { checkins: null, checkinConfig: {} };
  }
  const gist = await fetchSyncGist({ force });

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

export async function pullPrivateCheckins({ force = false } = {}) {
  const bundle = await pullPrivateCheckinBundle({ force });
  return bundle.checkins;
}

export async function savePrivateCheckinFiles({ checkins, checkinConfig } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法同步到 Private Gist");
  }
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
    return resolveSyncGistId({ updatedAt: Date.now() });
  }
  return patchSyncGist(files);
}

export async function pullPrivatePodcastBundle({ force = false } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return { podcastData: null, podcastConfig: null };
  }
  const gist = await fetchSyncGist({ force });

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
  const payload = {
    updated_at: new Date().toISOString(),
    private_mode: true,
    podcasts: Array.isArray(podcasts) ? podcasts : []
  };
  return patchSyncGist({
    [GIST_PODCAST_CONFIG_FILENAME]: {
      content: JSON.stringify(payload, null, 2)
    }
  });
}

export async function pullPrivatePodcastTranscripts({ force = false } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return null;
  }
  const gist = await fetchSyncGist({ force });
  const file = gist?.files?.[GIST_PODCAST_TRANSCRIPTS_FILENAME];
  if (!file) {
    return { transcripts: {}, updatedAt: 0 };
  }
  let rawText = file.content || "";
  if (file.truncated && file.raw_url) {
    try {
      const resp = await fetch(file.raw_url);
      if (resp.ok) {
        rawText = await resp.text();
      }
    } catch {
      // fall back to inline content if raw_url fails
    }
  }
  if (!rawText) {
    return { transcripts: {}, updatedAt: 0 };
  }
  try {
    const parsed = JSON.parse(rawText);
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
  const payload = {
    updatedAt: Number(transcriptState?.updatedAt || Date.now()),
    private_mode: true,
    transcripts:
      transcriptState?.transcripts && typeof transcriptState.transcripts === "object"
        ? transcriptState.transcripts
        : {}
  };
  return patchSyncGist({
    [GIST_PODCAST_TRANSCRIPTS_FILENAME]: {
      content: JSON.stringify(payload)
    }
  });
}

export async function pullPrivateFrenchNotes({ force = false } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return null;
  }
  const gist = await fetchSyncGist({ force });
  const file = gist?.files?.[GIST_FRENCH_FILENAME];
  if (!file || !file.content) {
    return { notes: [], practice: {}, pendingImportUrl: "", lastImportStatus: null, updatedAt: 0 };
  }
  try {
    const parsed = JSON.parse(file.content);
    return {
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      practice: parsed.practice && typeof parsed.practice === "object" ? parsed.practice : {},
      pendingImportUrl: String(parsed.pendingImportUrl || ""),
      lastImportStatus:
        parsed.lastImportStatus && typeof parsed.lastImportStatus === "object"
          ? parsed.lastImportStatus
          : null,
      updatedAt: Number(parsed.updatedAt || 0)
    };
  } catch {
    return { notes: [], practice: {}, pendingImportUrl: "", lastImportStatus: null, updatedAt: 0 };
  }
}

export async function savePrivateFrenchNotes(frenchState) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法保存到 Private Gist");
  }
  const payload = {
    updatedAt: Number(frenchState?.updatedAt || Date.now()),
    private_mode: true,
    notes: Array.isArray(frenchState?.notes) ? frenchState.notes : [],
    practice: frenchState?.practice && typeof frenchState.practice === "object" ? frenchState.practice : {}
  };
  if (frenchState?.pendingImportUrl !== undefined) {
    payload.pendingImportUrl = String(frenchState.pendingImportUrl || "");
  }
  if (frenchState?.lastImportStatus !== undefined) {
    payload.lastImportStatus = frenchState.lastImportStatus;
  }
  return patchSyncGist({
    [GIST_FRENCH_FILENAME]: {
      content: JSON.stringify(payload, null, 2)
    }
  });
}

export async function pullPrivateNewspaperState({ force = false } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    return null;
  }
  const gist = await fetchSyncGist({ force });
  const file = gist?.files?.[GIST_NEWSPAPER_FILENAME];
  if (!file || !file.content) {
    return { clips: [], readIds: [], frVocab: [], updatedAt: 0 };
  }
  try {
    const parsed = JSON.parse(file.content);
    return {
      clips: Array.isArray(parsed.clips) ? parsed.clips : [],
      readIds: Array.isArray(parsed.readIds) ? parsed.readIds : [],
      frVocab: Array.isArray(parsed.frVocab) ? parsed.frVocab : [],
      updatedAt: Number(parsed.updatedAt || 0)
    };
  } catch {
    return { clips: [], readIds: [], frVocab: [], updatedAt: 0 };
  }
}

export async function savePrivateNewspaperState(npState) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法保存到 Private Gist");
  }
  const payload = {
    updatedAt: Number(npState?.updatedAt || Date.now()),
    private_mode: true,
    clips: Array.isArray(npState?.clips) ? npState.clips.slice(0, 120) : [],
    readIds: Array.isArray(npState?.readIds) ? npState.readIds.slice(-500) : [],
    frVocab: Array.isArray(npState?.frVocab) ? npState.frVocab.slice(0, 300) : []
  };
  return patchSyncGist({
    [GIST_NEWSPAPER_FILENAME]: {
      content: JSON.stringify(payload, null, 2)
    }
  });
}

export async function pushGistState(stateObj, { keepalive = false } = {}) {
  const cfg = loadGitHubConfig();
  if (!cfg.pat) {
    throw new Error("未配置 PAT，无法同步到 Gist");
  }
  return patchSyncGist(
    {
      [GIST_FILENAME]: {
        content: JSON.stringify(stateObj)
      }
    },
    { keepalive }
  );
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
