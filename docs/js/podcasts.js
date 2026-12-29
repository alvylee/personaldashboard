import {
  invalidateSyncGistCache,
  isGitHubConnected,
  listWorkflowRuns,
  pullPrivatePodcastBundle,
  pullPrivatePodcastTranscripts,
  savePrivatePodcastTranscripts,
  triggerWorkflow
} from "./github_api.js?v=45";
import { DRAG_HANDLE_SVG, enableDragSort } from "./drag_sort.js?v=45";

const PODCAST_PREFS_KEY = "daily_hub_podcasts_v1";
const PODCAST_TRANSCRIPTS_KEY = "daily_hub_pod_transcripts_v1";
const PLAYER_COLLAPSED_KEY = "daily_hub_player_collapsed_v1";
const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2];

function parseTsToSeconds(raw) {
  const clean = String(raw || "").trim().replace(",", ".");
  if (!clean) return 0;
  const parts = clean.split(":");
  if (parts.length === 3) {
    return (Number(parts[0]) || 0) * 3600 + (Number(parts[1]) || 0) * 60 + (Number(parts[2]) || 0);
  }
  if (parts.length === 2) {
    return (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0);
  }
  return Number(parts[0]) || 0;
}

function parseTranscriptText(rawText) {
  const text = String(rawText || "").replace(/\ufeff/g, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!text) return [];

  const segments = [];
  const blocks = text.split(/\n{2,}/);
  const arrowRe = /^\s*((?:\d{1,2}:)?\d{2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}(?:[.,]\d{1,3})?)/;
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length || /^WEBVTT/i.test(lines[0]) || /^NOTE/i.test(lines[0])) continue;
    let arrowIdx = -1;
    let match = null;
    for (let i = 0; i < Math.min(3, lines.length); i += 1) {
      const m = lines[i].match(arrowRe);
      if (m) {
        arrowIdx = i;
        match = m;
        break;
      }
    }
    if (arrowIdx >= 0 && match) {
      const s = parseTsToSeconds(match[1]);
      const e = Math.max(s, parseTsToSeconds(match[2]));
      const body = lines.slice(arrowIdx + 1).join(" ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (body) segments.push({ s: Math.round(s * 100) / 100, e: Math.round(e * 100) / 100, t: body });
    }
  }

  if (segments.length === 0) {
    const lrcRe = /^\[(\d{1,2}:\d{2}(?:[.:]\d{1,3})?)\]\s*(.+)$/;
    const plainTsRe = /^(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+)$/;
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const ml = trimmed.match(lrcRe);
      const mp = ml ? null : trimmed.match(plainTsRe);
      const m = ml || mp;
      if (m) {
        const s = parseTsToSeconds(m[1]);
        const body = m[2].replace(/\s+/g, " ").trim();
        if (body) segments.push({ s: Math.round(s * 100) / 100, e: Math.round((s + 4) * 100) / 100, t: body });
      }
    }
    segments.sort((a, b) => a.s - b.s);
    for (let i = 0; i < segments.length - 1; i += 1) {
      if (segments[i + 1].s > segments[i].s) {
        segments[i].e = segments[i + 1].s;
      }
    }
  } else {
    segments.sort((a, b) => a.s - b.s);
  }
  return segments;
}

function findActiveTranscriptIndex(segments, curSec) {
  if (!Array.isArray(segments) || segments.length === 0) return -1;
  const t = Number(curSec) || 0;
  let lo = 0;
  let hi = segments.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Number(segments[mid].s) <= t + 0.15) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function suggestTranscriptOffset(ep, rec, browserDur) {
  const segments = rec && Array.isArray(rec.segments) ? rec.segments : [];
  if (segments.length === 0) return null;
  const cloudDur = Number(rec?.audioDuration || segments[segments.length - 1]?.e || 0);
  const bDur = Number(browserDur) || 0;

  // Case 1: Opening English sponsor ad inside the first 150s of the transcript
  const sponsorRe =
    /\b(brought to you by|sponsored by|use code|promo code|free trial|learn more at|go to [a-z0-9-]+\.(com|co|org|io)|visit [a-z0-9-]+\.(com|co|org|io)|auraring\.com|shipstation\.com)\b/i;
  let adEnd = 0;
  let lastMatchedStart = -1;
  for (const seg of segments) {
    const s = Number(seg.s || 0);
    if (s >= 150) break;
    if (sponsorRe.test(String(seg.t || ""))) {
      if (lastMatchedStart < 0 || s - lastMatchedStart <= 45) {
        adEnd = Math.max(adEnd, Number(seg.e || s));
        lastMatchedStart = s;
      }
    }
  }
  if (adEnd >= 15) {
    const est =
      bDur > 60 && cloudDur > 60 && cloudDur - bDur >= 10
        ? -Math.round(Math.min(adEnd, cloudDur - bDur))
        : -Math.round(adEnd);
    if (Math.abs(est) >= 10) {
      return {
        offsetSec: Math.max(-600, est),
        reason: `检测到逐字稿片头含约 ${Math.round(adEnd)} 秒英文赞助广告`
      };
    }
  }

  // Case 2: Duration difference between browser audio and cloud/official transcript
  if (bDur > 60 && cloudDur > 60) {
    const diff = Math.round(bDur - cloudDur);
    if (diff >= 15 && diff <= 240 && Number(segments[0].s || 0) <= 20) {
      return {
        offsetSec: diff,
        reason: `本机音频比逐字稿长 ${diff} 秒（可能含动态片头广告）`
      };
    }
    if (diff <= -15 && diff >= -240) {
      return {
        offsetSec: diff,
        reason: `云端逐字稿比本机音频长 ${Math.abs(diff)} 秒（可能含动态片头广告）`
      };
    }
  }

  return null;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTimeShort(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${mm}-${dd}`;
  } catch {
    return iso;
  }
}

function formatSeconds(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function normalizePlayableAudioUrl(url) {
  const clean = String(url || "").trim();
  if (!clean) return "";
  try {
    let parsed = new URL(clean);
    if (parsed.hostname.toLowerCase().endsWith("ximalaya.com")) {
      const jt = parsed.searchParams.get("jt");
      if (jt && /^https?:\/\//i.test(jt)) {
        parsed = new URL(jt);
      }
    }
    if (parsed.hostname.toLowerCase() === "podcast.xmcdn.com") {
      parsed.protocol = "https:";
      parsed.hostname = "aod.cos.tx.xmcdn.com";
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return clean;
  }
}

function pickLatestPerShow(epList, limit = 6) {
  const sorted = [...(epList || [])].sort((a, b) =>
    String(b?.published_at || "").localeCompare(String(a?.published_at || ""))
  );
  const seenShows = new Set();
  const result = [];
  for (const ep of sorted) {
    const showKey = String(ep?.source_id || ep?.source_name || ep?.id || "").trim();
    if (!showKey || seenShows.has(showKey)) continue;
    seenShows.add(showKey);
    result.push(ep);
    if (result.length >= limit) break;
  }
  return result;
}

function renderCoverInnerHtml(imageUrl, showName, sizeClass) {
  const label = String(showName || "播客").trim();
  const initial = escapeHtml(label.slice(0, 1).toUpperCase() || "🎙️");
  const cleanUrl = String(imageUrl || "").trim();
  if (!cleanUrl) {
    return `<div class="pod-cover-fallback ${sizeClass}">${initial}</div>`;
  }
  return `
    <img class="pod-cover-img ${sizeClass}" src="${escapeHtml(cleanUrl)}" alt="${escapeHtml(label)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='flex';" />
    <div class="pod-cover-fallback ${sizeClass}" style="display:none">${initial}</div>
  `;
}

export function createPodcastsModule({
  showToast,
  onPrefsChange,
  onImmediateSync,
  onOpenSettings,
  onOpenManager,
  onReloadFeeds,
  onSwitchToPodcasts
}) {
  let episodes = [];
  let privateConfigPodcasts = [];
  let privateLoaded = false;
  let privateLoadError = "";
  let activeFilter = "all";
  let searchQuery = "";
  let currentTab = "overview";
  let isSeeking = false;
  let pendingSeekTime = null;
  let lastLocalSaveMs = 0;
  let lastGistSaveMs = 0;
  let lastSyncedEpId = "";
  let lastSyncedSec = -1;
  let suppressNextSeekedSync = false;
  let lastCompletedId = "";
  let lastCompletedAt = 0;
  let heroNotesExpanded = false;
  let heroTranscriptExpanded = false;
  let transcriptModalEpId = "";
  let transcriptSearch = "";
  let transcriptAutoFollow = true;
  let transcriptImportOpen = false;
  let transcribingEpId = "";
  let transcribingRunUrl = "";
  let transcribingStatusText = "";
  let transcriptLangByEp = {};
  let transcriptAlignMode = false;
  let manualScrollPauseUntil = 0;

  function getEpisodeDurationSeconds(ep) {
    if (!ep) return 0;
    if (currentEpisode?.id === ep.id && Number.isFinite(els.audio?.duration) && els.audio.duration > 0) {
      return els.audio.duration;
    }
    const savedDur = Number(state.positions?.[ep.id]?.duration || 0);
    if (savedDur > 0) return savedDur;
    if (ep.duration) {
      const parsed = parseTsToSeconds(ep.duration);
      if (parsed > 0) return parsed;
    }
    return 0;
  }

  function inferDefaultTranscriptLang(ep) {
    const text = `${ep?.source_name || ""} ${ep?.title || ""}`;
    if (/[\u3040-\u30ff]{3,}/.test(text)) return "ja";
    const hanMatches = text.match(/[\u4e00-\u9fff]/g);
    if (hanMatches && hanMatches.length >= 2) return "zh";
    return "auto";
  }
  const lastActiveTsIdx = { hero: -1, modal: -1 };
  let transcriptStore = (() => {
    try {
      const raw = localStorage.getItem(PODCAST_TRANSCRIPTS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        transcripts: parsed.transcripts && typeof parsed.transcripts === "object" ? parsed.transcripts : {},
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { transcripts: {}, updatedAt: 0 };
    }
  })();
  const expandedNoteIds = new Set();
  let state = loadLocalState();
  let currentEpisode = state.currentEpisode || null;
  let isPlayerCollapsed = (() => {
    try {
      return localStorage.getItem(PLAYER_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  })();

  const els = {
    audio: document.getElementById("podcast-audio"),
    nowCover: document.getElementById("pod-now-cover"),
    nowShow: document.getElementById("pod-now-show"),
    nowMeta: document.getElementById("pod-now-meta"),
    nowTitle: document.getElementById("pod-now-title"),
    nowSummary: document.getElementById("pod-now-summary"),
    timeCurrent: document.getElementById("pod-time-current"),
    timeTotal: document.getElementById("pod-time-total"),
    seekSlider: document.getElementById("pod-seek"),
    btnPrev: document.getElementById("btn-pod-prev"),
    btnBack15: document.getElementById("btn-pod-back15"),
    btnPlayPause: document.getElementById("btn-pod-playpause"),
    btnFwd30: document.getElementById("btn-pod-fwd30"),
    btnNext: document.getElementById("btn-pod-next"),
    speedGroup: document.getElementById("pod-speed-group"),
    showChips: document.getElementById("podcast-show-chips"),
    search: document.getElementById("podcast-search"),
    triggerBtn: document.getElementById("btn-trigger-podcasts"),
    refreshBanner: document.getElementById("podcast-refresh-status"),
    episodeList: document.getElementById("podcast-episode-list"),
    overviewList: document.getElementById("overview-podcasts-list"),
    playlistCount: document.getElementById("podcast-playlist-count"),
    btnPlayAll: document.getElementById("btn-pl-play-all"),
    btnClearPl: document.getElementById("btn-pl-clear"),
    autoNextCheck: document.getElementById("pod-auto-next"),
    playlistList: document.getElementById("podcast-playlist-list"),
    miniBar: document.getElementById("podcast-player-bar"),
    miniCover: document.getElementById("mini-cover"),
    miniShow: document.getElementById("player-show"),
    miniTitle: document.getElementById("player-title"),
    miniSeek: document.getElementById("mini-seek"),
    miniTimeCurrent: document.getElementById("mini-time-current"),
    miniTimeTotal: document.getElementById("mini-time-total"),
    miniPrev: document.getElementById("btn-mini-prev"),
    miniBack15: document.getElementById("btn-mini-back15"),
    miniPlayPause: document.getElementById("btn-mini-playpause"),
    miniFwd30: document.getElementById("btn-mini-fwd30"),
    miniNext: document.getElementById("btn-mini-next"),
    miniSpeed: document.getElementById("btn-player-speed"),
    miniClose: document.getElementById("btn-player-close"),
    btnCollapse: document.getElementById("btn-player-collapse"),
    playerPill: document.getElementById("podcast-player-pill"),
    btnPillExpand: document.getElementById("btn-pill-expand"),
    pillCover: document.getElementById("pill-cover"),
    pillLabel: document.getElementById("pill-label"),
    btnPillPlayPause: document.getElementById("btn-pill-playpause"),
    btnPodMute: document.getElementById("btn-pod-mute"),
    podVolume: document.getElementById("pod-volume"),
    podVolumeVal: document.getElementById("pod-volume-val"),
    miniVolumeWrap: document.getElementById("mini-volume-wrap"),
    btnMiniMute: document.getElementById("btn-mini-mute"),
    miniVolumePopover: document.getElementById("mini-volume-popover"),
    btnMiniMuteToggle: document.getElementById("btn-mini-mute-toggle"),
    miniVolume: document.getElementById("mini-volume"),
    miniVolumeVal: document.getElementById("mini-volume-val"),
    btnHeroNotes: document.getElementById("btn-hero-notes"),
    btnHeroTranscript: document.getElementById("btn-hero-transcript"),
    heroShownotes: document.getElementById("pod-hero-shownotes"),
    heroTranscript: document.getElementById("pod-hero-transcript"),
    btnMiniNotes: document.getElementById("btn-mini-notes"),
    btnMiniTranscript: document.getElementById("btn-mini-transcript"),
    shownotesModal: document.getElementById("shownotes-modal"),
    shownotesClose: document.getElementById("btn-close-shownotes"),
    shownotesDone: document.getElementById("btn-shownotes-done"),
    shownotesTitle: document.getElementById("shownotes-modal-title"),
    shownotesMeta: document.getElementById("shownotes-modal-meta"),
    shownotesBody: document.getElementById("shownotes-modal-body"),
    transcriptModal: document.getElementById("transcript-modal"),
    transcriptClose: document.getElementById("btn-close-transcript"),
    transcriptDone: document.getElementById("btn-transcript-done"),
    transcriptTitle: document.getElementById("transcript-modal-title"),
    transcriptMeta: document.getElementById("transcript-modal-meta"),
    transcriptBody: document.getElementById("transcript-modal-body")
  };

  function clampVolume(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 1;
    return Math.min(1, Math.max(0, Number(n.toFixed(2))));
  }

  function sanitizePositions(rawPos) {
    if (!rawPos || typeof rawPos !== "object") return {};
    const entries = Object.entries(rawPos)
      .filter(([, v]) => v && typeof v === "object" && Number.isFinite(Number(v.time)) && Number(v.time) >= 0)
      .sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0))
      .slice(0, 80);
    const cleaned = {};
    for (const [k, v] of entries) {
      cleaned[k] = {
        time: Number(v.time),
        duration: Number.isFinite(Number(v.duration)) ? Number(v.duration) : 0,
        updatedAt: Number(v.updatedAt || 0)
      };
    }
    return cleaned;
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(PODCAST_PREFS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        playlist: Array.isArray(parsed.playlist) ? parsed.playlist : [],
        speed: SPEED_OPTIONS.includes(Number(parsed.speed)) ? Number(parsed.speed) : 1,
        volume: clampVolume(parsed.volume),
        muted: parsed.muted === true,
        autoNext: parsed.autoNext !== false,
        playedIds: Array.isArray(parsed.playedIds) ? parsed.playedIds : [],
        savedIds: Array.isArray(parsed.savedIds) ? parsed.savedIds : [],
        currentEpisode: parsed.currentEpisode && parsed.currentEpisode.audio_url ? parsed.currentEpisode : null,
        positions: sanitizePositions(parsed.positions),
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return {
        playlist: [],
        speed: 1,
        volume: 1,
        muted: false,
        autoNext: true,
        playedIds: [],
        savedIds: [],
        currentEpisode: null,
        positions: {},
        updatedAt: 0
      };
    }
  }

  function saveState(notify = true) {
    state.playedIds = state.playedIds.slice(-400);
    state.savedIds = state.savedIds.slice(-200);
    state.playlist = state.playlist.slice(0, 100);
    state.positions = sanitizePositions(state.positions);
    localStorage.setItem(PODCAST_PREFS_KEY, JSON.stringify(state));
    if (notify && typeof onPrefsChange === "function") {
      onPrefsChange();
    }
  }

  function getState() {
    return state;
  }

  function pinEpisodeToTop(ep) {
    if (!ep || !ep.id || !ep.audio_url) return;
    const snap = snapshotEpisode(ep);
    snap.audio_url = normalizePlayableAudioUrl(snap.audio_url);
    state.playlist = [snap, ...state.playlist.filter((p) => p.id !== snap.id)];
  }

  function isPlayingAtTop() {
    return Boolean(
      currentEpisode &&
        els.audio &&
        !els.audio.paused &&
        !els.audio.ended &&
        els.audio.src &&
        state.playlist[0]?.id === currentEpisode.id
    );
  }

  function applyRemoteState(remote) {
    if (!remote || typeof remote !== "object") return;
    const remoteUpdatedAt = Number(remote.updatedAt || 0);
    const localUpdatedAt = Number(state.updatedAt || 0);
    const remoteIsNewer = remoteUpdatedAt > localUpdatedAt;

    // Merge per-episode playback positions by timestamp so newer remote progress is never blocked
    const mergedPositions = { ...sanitizePositions(state.positions) };
    const remotePositions = sanitizePositions(remote.positions);
    let currentPosUpdated = false;
    for (const [epId, rPos] of Object.entries(remotePositions)) {
      const lPos = mergedPositions[epId];
      if (!lPos || Number(rPos.updatedAt || 0) > Number(lPos.updatedAt || 0)) {
        mergedPositions[epId] = rPos;
        if (currentEpisode?.id === epId) {
          currentPosUpdated = true;
        }
      }
    }

    const remoteCurrentEp =
      remote.currentEpisode && remote.currentEpisode.audio_url ? remote.currentEpisode : null;
    const remoteCurrentChanged = Boolean(
      remoteIsNewer && remoteCurrentEp && remoteCurrentEp.id !== currentEpisode?.id
    );

    if (remoteIsNewer) {
      state = {
        playlist: Array.isArray(remote.playlist) ? remote.playlist : state.playlist,
        speed: SPEED_OPTIONS.includes(Number(remote.speed)) ? Number(remote.speed) : state.speed,
        volume: remote.volume !== undefined ? clampVolume(remote.volume) : state.volume,
        muted: remote.muted === true,
        autoNext: remote.autoNext !== false,
        playedIds: Array.from(
          new Set([...(state.playedIds || []), ...(Array.isArray(remote.playedIds) ? remote.playedIds : [])])
        ),
        savedIds: Array.isArray(remote.savedIds) ? remote.savedIds : state.savedIds,
        currentEpisode: remoteCurrentEp,
        positions: sanitizePositions(mergedPositions),
        updatedAt: remoteUpdatedAt
      };
    } else {
      state.positions = sanitizePositions(mergedPositions);
      if (Array.isArray(remote.playedIds) && remote.playedIds.length > 0) {
        state.playedIds = Array.from(new Set([...(state.playedIds || []), ...remote.playedIds]));
      }
    }

    saveState(false);
    applySpeedUI();
    applyVolumeUI();
    if (els.autoNextCheck) els.autoNextCheck.checked = state.autoNext;
    if ((!els.audio || els.audio.paused || !els.audio.src) && (remoteIsNewer || remoteCurrentChanged || currentPosUpdated)) {
      restoreSavedEpisode();
    }
    if (currentEpisode) {
      lastSyncedEpId = currentEpisode.id;
      lastSyncedSec = Math.floor(getSavedResumeSeconds(currentEpisode.id));
    }
    renderAll();
  }

  function formatSpeedLabel(rate) {
    return `${rate === 1 || rate === 2 ? rate.toFixed(1) : rate}x`;
  }

  function applySpeedUI() {
    if (els.audio) {
      els.audio.playbackRate = state.speed;
    }
    els.speedGroup?.querySelectorAll(".speed-btn").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.speed) === state.speed);
    });
    if (els.miniSpeed) {
      els.miniSpeed.textContent = formatSpeedLabel(state.speed);
    }
  }

  function setSpeed(rate) {
    const val = Number(rate);
    if (!SPEED_OPTIONS.includes(val)) return;
    state.speed = val;
    state.updatedAt = Date.now();
    applySpeedUI();
    saveState(true);
  }

  function renderVolumeSvg(effectivePct, size = 16) {
    const base = `<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>`;
    let waves = "";
    if (effectivePct <= 0) {
      waves = `<line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>`;
    } else if (effectivePct <= 50) {
      waves = `<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>`;
    } else {
      waves = `<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>`;
    }
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${base}${waves}</svg>`;
  }

  function isRadioDock() {
    return Boolean(els.miniBar?.classList.contains("is-radio-mode"));
  }

  function applyVolumeUI() {
    const vol = clampVolume(state.volume);
    const muted = state.muted === true || vol === 0;
    const effectivePct = muted ? 0 : Math.round(vol * 100);
    if (els.audio) {
      els.audio.volume = vol;
      els.audio.muted = state.muted === true;
    }
    const pctText = `${effectivePct}%`;
    const pctCss = `${effectivePct}%`;
    if (els.podVolume) {
      els.podVolume.value = String(effectivePct);
      els.podVolume.style.setProperty("--vol-pct", pctCss);
    }
    if (els.podVolumeVal) els.podVolumeVal.textContent = pctText;
    if (els.btnPodMute) {
      els.btnPodMute.innerHTML = renderVolumeSvg(effectivePct, 16);
      els.btnPodMute.title = muted ? "取消静音" : "静音";
      els.btnPodMute.setAttribute("aria-label", muted ? "取消静音" : "静音");
    }
    if (!isRadioDock()) {
      if (els.miniVolume) {
        els.miniVolume.value = String(effectivePct);
        els.miniVolume.style.setProperty("--vol-pct", pctCss);
      }
      if (els.miniVolumeVal) els.miniVolumeVal.textContent = pctText;
      if (els.btnMiniMute) {
        els.btnMiniMute.innerHTML = renderVolumeSvg(effectivePct, 16);
        els.btnMiniMute.title = `音量 ${pctText}（点击调节）`;
      }
      if (els.btnMiniMuteToggle) {
        els.btnMiniMuteToggle.innerHTML = renderVolumeSvg(effectivePct, 14);
        els.btnMiniMuteToggle.title = muted ? "取消静音" : "静音";
        els.btnMiniMuteToggle.setAttribute("aria-label", muted ? "取消静音" : "静音");
      }
    }
  }

  function setVolumePercent(pct, notify = true) {
    const clamped = Math.min(100, Math.max(0, Number(pct) || 0));
    state.volume = clampVolume(clamped / 100);
    state.muted = clamped === 0;
    state.updatedAt = Date.now();
    applyVolumeUI();
    saveState(notify);
  }

  function toggleMute() {
    if (state.muted || state.volume === 0) {
      state.muted = false;
      if (state.volume === 0) state.volume = 0.7;
    } else {
      state.muted = true;
    }
    state.updatedAt = Date.now();
    applyVolumeUI();
    saveState(true);
  }

  function setMiniVolumePopoverOpen(open) {
    if (!els.miniVolumeWrap || !els.btnMiniMute) return;
    const next = Boolean(open);
    els.miniVolumeWrap.classList.toggle("is-open", next);
    els.btnMiniMute.setAttribute("aria-expanded", next ? "true" : "false");
  }

  function syncPlayButtonsUI() {
    const playing = Boolean(els.audio && !els.audio.paused && els.audio.src);
    const label = playing ? "⏸ 暂停" : "▶ 播放";
    if (els.btnPlayPause) els.btnPlayPause.textContent = label;
    if (!isRadioDock()) {
      if (els.miniPlayPause) {
        els.miniPlayPause.innerHTML = playing
          ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.2" height="14" rx="1.4"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.4"/></svg>`
          : `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>`;
        els.miniPlayPause.title = playing ? "暂停" : "播放";
        els.miniPlayPause.setAttribute("aria-label", playing ? "暂停" : "播放");
        els.miniPlayPause.classList.toggle("is-playing", playing);
      }
      if (els.btnPillPlayPause) {
        els.btnPillPlayPause.innerHTML = playing
          ? `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.2" height="14" rx="1.4"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.4"/></svg>`
          : `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>`;
        els.btnPillPlayPause.title = playing ? "暂停" : "播放";
        els.btnPillPlayPause.setAttribute("aria-label", playing ? "暂停" : "播放");
      }
      els.playerPill?.classList.toggle("is-playing", playing);
    }
    updateMiniBarVisibility();
  }

  function updateMiniBarVisibility() {
    if (!els.miniBar) return;
    els.miniBar.classList.remove("hidden");
    els.miniBar.classList.toggle("is-collapsed", isPlayerCollapsed);
    els.playerPill?.classList.toggle("is-visible", isPlayerCollapsed);
    document.body.classList.toggle("has-mini-player", !isPlayerCollapsed);
    document.body.classList.toggle("player-collapsed", isPlayerCollapsed);
  }

  function setPlayerCollapsed(collapsed) {
    isPlayerCollapsed = Boolean(collapsed);
    if (isPlayerCollapsed) {
      setMiniVolumePopoverOpen(false);
    }
    try {
      localStorage.setItem(PLAYER_COLLAPSED_KEY, isPlayerCollapsed ? "1" : "0");
    } catch {
      // ignore storage errors
    }
    updateMiniBarVisibility();
  }

  function setActiveTab(tabId) {
    currentTab = tabId || "overview";
    updateMiniBarVisibility();
  }

  function setFeedData(feedData) {
    if (!privateLoaded && isGitHubConnected()) {
      const legacyPods = (feedData?.items || []).filter((i) => i.category === "podcast");
      if (legacyPods.length > 0) {
        episodes = legacyPods;
        renderAll();
      }
    }
  }

  async function loadPrivatePodcasts() {
    privateLoadError = "";
    if (!isGitHubConnected()) {
      episodes = [];
      privateConfigPodcasts = [];
      privateLoaded = false;
      renderAll();
      return;
    }
    try {
      const bundle = await pullPrivatePodcastBundle();
      privateConfigPodcasts = Array.isArray(bundle?.podcastConfig?.podcasts)
        ? bundle.podcastConfig.podcasts
        : [];
      episodes = Array.isArray(bundle?.podcastData?.items)
        ? bundle.podcastData.items.filter((i) => i && i.title)
        : [];
      privateLoaded = true;
      if (!currentEpisode) {
        resetMiniPlayerMeta();
      } else {
        renderHeroShownotes();
      }
      renderAll();
      loadPrivateTranscripts();
    } catch (err) {
      privateLoadError = err.message;
      renderAll();
    }
  }

  function findEpisodeById(id) {
    return (
      episodes.find((e) => e.id === id) ||
      state.playlist.find((e) => e.id === id) ||
      (currentEpisode?.id === id ? currentEpisode : null) ||
      null
    );
  }

  function syncSeekDisplays(curSec, durSec) {
    const curText = formatSeconds(curSec);
    if (els.timeCurrent) els.timeCurrent.textContent = curText;
    if (els.miniTimeCurrent) els.miniTimeCurrent.textContent = curText;
    if (durSec > 0) {
      const durText = formatSeconds(durSec);
      const pctNum = Math.min(100, Math.max(0, (curSec / durSec) * 100));
      const pct = String(pctNum);
      if (els.timeTotal) els.timeTotal.textContent = durText;
      if (els.miniTimeTotal) els.miniTimeTotal.textContent = durText;
      if (els.seekSlider) {
        els.seekSlider.value = pct;
        els.seekSlider.style.setProperty("--seek-pct", `${pctNum}%`);
      }
      if (els.miniSeek) {
        els.miniSeek.value = pct;
        els.miniSeek.style.setProperty("--seek-pct", `${pctNum}%`);
      }
    } else {
      if (els.seekSlider) {
        els.seekSlider.value = "0";
        els.seekSlider.style.setProperty("--seek-pct", "0%");
      }
      if (els.miniSeek) {
        els.miniSeek.value = "0";
        els.miniSeek.style.setProperty("--seek-pct", "0%");
      }
    }
  }

  function getEpisodeShownotes(ep) {
    if (!ep) return "";
    if (ep.shownotes) return ep.shownotes;
    const full = episodes.find((e) => e.id === ep.id);
    return full?.shownotes || ep.summary || full?.summary || "";
  }

  function formatShownotesHtml(rawText, epId = "") {
    const text = String(rawText || "").trim();
    if (!text) return `<p class="muted-text" style="margin:0;">暂无单集简介 / Shownotes</p>`;

    const tokenRe = /(https?:\/\/[^\s<>"'）)]+)|(?<![:\d])(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)(?!\d)/g;
    let htmlOut = "";
    let lastIdx = 0;
    let match;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > lastIdx) {
        htmlOut += escapeHtml(text.slice(lastIdx, match.index)).replace(/\n/g, "<br />");
      }
      if (match[1]) {
        let rawUrl = match[1];
        let trailing = "";
        const trimMatch = rawUrl.match(/[.,;!?。，；！？]+$/);
        if (trimMatch) {
          trailing = trimMatch[0];
          rawUrl = rawUrl.slice(0, -trailing.length);
        }
        htmlOut += `<a href="${escapeHtml(rawUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rawUrl)}</a>${escapeHtml(trailing)}`;
      } else {
        const hh = match[2] ? Number(match[2]) : 0;
        const mm = Number(match[3]);
        const ss = Number(match[4]);
        const sec = hh * 3600 + mm * 60 + ss;
        const label = match[0];
        htmlOut += `<button class="shownotes-ts" type="button" data-pod-seek="${sec}" data-id="${escapeHtml(epId)}" title="跳转到 ${escapeHtml(label)}">⏱ ${escapeHtml(label)}</button>`;
      }
      lastIdx = tokenRe.lastIndex;
    }
    if (lastIdx < text.length) {
      htmlOut += escapeHtml(text.slice(lastIdx)).replace(/\n/g, "<br />");
    }
    return htmlOut;
  }

  function saveLocalTranscripts() {
    try {
      localStorage.setItem(PODCAST_TRANSCRIPTS_KEY, JSON.stringify(transcriptStore));
    } catch {
      // ignore storage quota errors
    }
  }

  async function loadPrivateTranscripts({ force = false } = {}) {
    if (!isGitHubConnected()) return;
    try {
      if (force) {
        invalidateSyncGistCache();
      }
      const remote = await pullPrivatePodcastTranscripts({ force });
      if (remote && remote.transcripts && typeof remote.transcripts === "object") {
        const merged = { ...transcriptStore.transcripts };
        for (const [epId, rec] of Object.entries(remote.transcripts)) {
          if (rec && Array.isArray(rec.segments)) {
            if (!merged[epId] || Number(rec.updatedAt || 0) >= Number(merged[epId].updatedAt || 0)) {
              merged[epId] = rec;
            }
          }
        }
        transcriptStore = {
          transcripts: merged,
          updatedAt: Math.max(Number(remote.updatedAt || 0), transcriptStore.updatedAt)
        };
        saveLocalTranscripts();
        renderActiveTranscriptViews();
        renderEpisodes();
      }
    } catch {
      // Keep local transcripts cache on transient errors
    }
  }

  async function persistTranscriptRecord(epId, record) {
    transcriptStore.transcripts[epId] = record;
    transcriptStore.updatedAt = Date.now();
    saveLocalTranscripts();
    renderActiveTranscriptViews();
    renderEpisodes();
    if (!isGitHubConnected()) return;
    try {
      await savePrivatePodcastTranscripts(transcriptStore);
    } catch (err) {
      showToast(`逐字稿已存本地，云端同步失败：${err.message}`, true);
    }
  }

  function highlightQueryHtml(text, q) {
    const safe = escapeHtml(text);
    if (!q) return safe;
    const escapedQ = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return safe.replace(new RegExp(`(${escapedQ})`, "gi"), '<mark class="ts-mark">$1</mark>');
  }

  function buildTranscriptInnerHtml(ep) {
    if (!ep) {
      return `<div class="transcript-empty">请选择一期播客单集查看或生成逐字稿。</div>`;
    }
    const rec = transcriptStore.transcripts?.[ep.id];
    const segments = rec && Array.isArray(rec.segments) ? rec.segments : [];
    const offsetSec = Number(rec?.offsetSec || 0);
    const q = transcriptSearch.trim();
    const qLower = q.toLowerCase();
    const isGenerating = transcribingEpId === ep.id;
    const selectedLang = transcriptLangByEp[ep.id] || inferDefaultTranscriptLang(ep);

    const statusText = rec
      ? `共 ${segments.length} 句${rec.language ? ` · ${escapeHtml(rec.language)}` : ""}${rec.engine ? ` · ${escapeHtml(rec.engine)}` : ""}`
      : ep.transcript_url
        ? "RSS 自带官方字幕，可一键拉取"
        : "暂无逐字稿";

    const progressBannerHtml = isGenerating
      ? `
        <div class="transcript-progress-banner">
          <span>${escapeHtml(
            transcribingStatusText ||
              "⏳ 正在从官网与公开逐字稿库抓取（通常 15~30 秒），完成后会自动刷新显示…"
          )}</span>
          ${
            transcribingRunUrl
              ? `<a href="${escapeHtml(transcribingRunUrl)}" target="_blank" rel="noopener noreferrer">查看 GitHub Actions 进度 ↗</a>`
              : ""
          }
        </div>
      `
      : "";

    const browserDur = getEpisodeDurationSeconds(ep);
    const cloudDur = Number(rec?.audioDuration || segments[segments.length - 1]?.e || 0);
    const suggestion = offsetSec === 0 ? suggestTranscriptOffset(ep, rec, browserDur) : null;
    const hasDurationMismatch =
      segments.length > 0 &&
      offsetSec === 0 &&
      browserDur > 60 &&
      cloudDur > 60 &&
      Math.abs(cloudDur - browserDur) >= 15;

    const mismatchBannerHtml =
      suggestion || hasDurationMismatch
        ? `
        <div class="transcript-mismatch-banner">
          <span>⚠️ ${
            suggestion
              ? escapeHtml(suggestion.reason)
              : `检测到本机音频（${formatSeconds(browserDur)}）与云端逐字稿（${formatSeconds(cloudDur)}）相差约 ${Math.round(Math.abs(cloudDur - browserDur))} 秒`
          }；如有片中广告差异，也可随时点「<strong>🎯 点句对齐</strong>」。</span>
          ${
            suggestion
              ? `<button class="btn btn-secondary btn-sm ts-apply-suggest-btn" type="button" data-ts-apply-offset="${suggestion.offsetSec}" data-ts-ep="${escapeHtml(ep.id)}">⚡ 一键应用建议偏移（${suggestion.offsetSec >= 0 ? "+" : ""}${suggestion.offsetSec}s）</button>`
              : ""
          }
        </div>
      `
        : "";

    const alignBannerHtml = transcriptAlignMode
      ? `<div class="transcript-align-banner">🎯 对齐模式已开启：请直接点击下方你耳边正在听到的那一句，系统会自动将时间轴对齐到当前播放位置。</div>`
      : "";

    const offsetBarHtml = segments.length
      ? `
        <div class="transcript-offset-bar">
          <button class="ts-offset-btn ${transcriptAlignMode ? "is-active" : ""}" type="button" data-ts-align-mode="1" title="点击你正听到的句子一键对齐时间轴">${transcriptAlignMode ? "🎯 取消对齐" : "🎯 点句对齐"}</button>
          <span class="muted-text">⏱ 偏移 ${offsetSec >= 0 ? "+" : ""}${offsetSec}s</span>
          <button class="ts-offset-btn" type="button" data-ts-offset-delta="-30" data-ts-ep="${escapeHtml(ep.id)}" title="字幕提前 30 秒">-30s</button>
          <button class="ts-offset-btn" type="button" data-ts-offset-delta="-5" data-ts-ep="${escapeHtml(ep.id)}" title="字幕提前 5 秒">-5s</button>
          <button class="ts-offset-btn" type="button" data-ts-offset-delta="-1" data-ts-ep="${escapeHtml(ep.id)}" title="字幕提前 1 秒">-1s</button>
          ${offsetSec !== 0 ? `<button class="ts-offset-btn" type="button" data-ts-offset-delta="reset" data-ts-ep="${escapeHtml(ep.id)}" title="重置偏移">归零</button>` : ""}
          <button class="ts-offset-btn" type="button" data-ts-offset-delta="1" data-ts-ep="${escapeHtml(ep.id)}" title="字幕延后 1 秒">+1s</button>
          <button class="ts-offset-btn" type="button" data-ts-offset-delta="5" data-ts-ep="${escapeHtml(ep.id)}" title="字幕延后 5 秒">+5s</button>
          <button class="ts-offset-btn" type="button" data-ts-offset-delta="30" data-ts-ep="${escapeHtml(ep.id)}" title="字幕延后 30 秒">+30s</button>
        </div>
      `
      : "";

    const importBoxHtml = transcriptImportOpen
      ? `
        <div class="transcript-import-box">
          <div class="transcript-import-head">
            <span class="muted-text">支持导入 <code>.srt</code> / <code>.vtt</code> / <code>.lrc</code> 或带时间戳（如 <code>01:23 ...</code>）的文本</span>
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
              选择字幕文件
              <input type="file" accept=".srt,.vtt,.lrc,.txt" class="hidden" data-ts-file="${escapeHtml(ep.id)}" />
            </label>
          </div>
          <textarea class="textarea" rows="4" data-ts-paste="${escapeHtml(ep.id)}" placeholder="在此粘贴字幕或带时间戳的逐字稿内容…"></textarea>
          <div class="toolbar-actions" style="justify-content:flex-end;">
            <button class="btn btn-ghost btn-sm" type="button" data-ts-import-cancel="1">取消</button>
            <button class="btn btn-primary btn-sm" type="button" data-ts-import-save="${escapeHtml(ep.id)}">解析并保存</button>
          </div>
        </div>
      `
      : "";

    let listHtml = "";
    if (segments.length === 0) {
      listHtml = isGenerating
        ? ""
        : `
        <div class="transcript-empty">
          <p style="margin:0;">这期播客还没有逐字稿。点击上方「🌐 抓取逐字稿」从官网/公开字幕库秒速拉取（约 15 秒），也可直接导入字幕文件。</p>
        </div>
      `;
    } else {
      const visible = [];
      for (let idx = 0; idx < segments.length; idx += 1) {
        const seg = segments[idx];
        if (qLower && !String(seg.t || "").toLowerCase().includes(qLower)) continue;
        const rawStart = Number(seg.s);
        const adjusted = rawStart + offsetSec;
        const isPreroll = offsetSec < 0 && adjusted < -0.5;
        const displaySec = Math.max(0, adjusted);
        visible.push(
          `<button class="transcript-line ${isPreroll ? "is-preroll" : ""}" type="button" data-ts-idx="${idx}" data-ts-raw="${rawStart}" data-ts-start="${displaySec}" data-ts-ep="${escapeHtml(ep.id)}">
            <span class="ts-time">${isPreroll ? "--:--" : formatSeconds(displaySec)}</span>
            <span class="ts-text">${highlightQueryHtml(seg.t, q)}</span>
          </button>`
        );
      }
      listHtml = visible.length
        ? `<div class="transcript-scroll-list ${transcriptAlignMode ? "is-align-mode" : ""}">${visible.join("")}</div>`
        : `<div class="transcript-empty">未找到包含「${escapeHtml(q)}」的句子。</div>`;
    }

    return `
      <div class="transcript-toolbar">
        <input class="input transcript-search-input" type="search" data-ts-search="1" value="${escapeHtml(transcriptSearch)}" placeholder="搜索逐字稿关键词…" />
        <div class="toolbar-actions">
          <select class="input transcript-lang-select" data-ts-lang="${escapeHtml(ep.id)}" title="选择转写语言">
            <option value="zh" ${selectedLang === "zh" ? "selected" : ""}>中文 (zh)</option>
            <option value="en" ${selectedLang === "en" ? "selected" : ""}>English (en)</option>
            <option value="fr" ${selectedLang === "fr" ? "selected" : ""}>Français (fr)</option>
            <option value="ja" ${selectedLang === "ja" ? "selected" : ""}>日本語 (ja)</option>
            <option value="auto" ${selectedLang === "auto" ? "selected" : ""}>自动检测</option>
          </select>
          <button class="btn ${transcriptAutoFollow ? "btn-secondary" : "btn-ghost"} btn-sm" type="button" data-ts-follow="1" title="播放时自动滚动高亮当前句">${transcriptAutoFollow ? "🎯 跟随中" : "⏸ 已暂停跟随"}</button>
          <button class="btn btn-primary btn-sm" type="button" data-ts-generate="${escapeHtml(ep.id)}" ${isGenerating ? "disabled" : ""}>${isGenerating ? "⏳ 获取中…" : segments.length ? "🌐 重新抓取" : "🌐 抓取逐字稿"}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-ts-ai="${escapeHtml(ep.id)}" ${isGenerating ? "disabled" : ""} title="仅在公开库未收录时使用 AI 语音转写">🤖 AI转写</button>
          <button class="btn btn-ghost btn-sm" type="button" data-ts-refresh="1" title="从 Private Gist 刷新逐字稿">🔄 刷新</button>
          <button class="btn btn-secondary btn-sm" type="button" data-ts-import="1">📥 导入字幕</button>
          ${segments.length ? `<button class="btn btn-ghost btn-sm" type="button" data-ts-copy="${escapeHtml(ep.id)}">📋 复制</button>` : ""}
        </div>
      </div>
      <div class="transcript-status-row muted-text">
        <span>${statusText}</span>
        ${offsetBarHtml}
      </div>
      ${mismatchBannerHtml}
      ${alignBannerHtml}
      ${progressBannerHtml}
      ${importBoxHtml}
      ${listHtml}
    `;
  }

  function renderTranscriptContainer(containerEl, ep, slotKey) {
    if (!containerEl) return;
    lastActiveTsIdx[slotKey] = -1;
    containerEl.innerHTML = buildTranscriptInnerHtml(ep);
    const listEl = containerEl.querySelector(".transcript-scroll-list");
    if (listEl) {
      const pauseAuto = () => {
        manualScrollPauseUntil = Date.now() + 4500;
      };
      listEl.addEventListener("wheel", pauseAuto, { passive: true });
      listEl.addEventListener("touchmove", pauseAuto, { passive: true });
    }
    if (ep && currentEpisode?.id === ep.id) {
      const cur = Number(els.audio?.currentTime || getSavedResumeSeconds(ep.id) || 0);
      syncActiveTranscriptLine(cur, true);
    }
  }

  function renderActiveTranscriptViews() {
    if (heroTranscriptExpanded && els.heroTranscript) {
      els.heroTranscript.classList.remove("hidden");
      renderTranscriptContainer(els.heroTranscript, currentEpisode, "hero");
    } else if (els.heroTranscript) {
      els.heroTranscript.classList.add("hidden");
    }
    if (els.btnHeroTranscript) {
      els.btnHeroTranscript.textContent = heroTranscriptExpanded ? "📝 收起逐字稿" : "📝 逐字稿";
    }
    if (els.transcriptModal && !els.transcriptModal.classList.contains("hidden")) {
      const ep = findEpisodeById(transcriptModalEpId) || currentEpisode || episodes[0];
      if (ep) {
        transcriptModalEpId = ep.id;
        if (els.transcriptTitle) els.transcriptTitle.textContent = ep.title || "同步逐字稿";
        if (els.transcriptMeta) {
          els.transcriptMeta.textContent = [
            ep.source_name || "",
            ep.duration ? `时长 ${ep.duration}` : "",
            "点击任意一句即可跳转播放"
          ]
            .filter(Boolean)
            .join(" · ");
        }
        renderTranscriptContainer(els.transcriptBody, ep, "modal");
      }
    }
  }

  function syncActiveTranscriptLine(curSec, forceScroll = false) {
    const slots = [];
    if (heroTranscriptExpanded && els.heroTranscript && currentEpisode) {
      slots.push({ key: "hero", el: els.heroTranscript, ep: currentEpisode });
    }
    if (
      els.transcriptModal &&
      !els.transcriptModal.classList.contains("hidden") &&
      els.transcriptBody &&
      currentEpisode &&
      (!transcriptModalEpId || transcriptModalEpId === currentEpisode.id)
    ) {
      slots.push({ key: "modal", el: els.transcriptBody, ep: currentEpisode });
    }
    if (slots.length === 0) return;

    for (const slot of slots) {
      const rec = transcriptStore.transcripts?.[slot.ep.id];
      const segments = rec && Array.isArray(rec.segments) ? rec.segments : [];
      if (segments.length === 0) continue;
      const offsetSec = Number(rec?.offsetSec || 0);
      const activeIdx = findActiveTranscriptIndex(segments, curSec - offsetSec);
      if (!forceScroll && activeIdx === lastActiveTsIdx[slot.key]) continue;
      lastActiveTsIdx[slot.key] = activeIdx;

      const listEl = slot.el.querySelector(".transcript-scroll-list");
      if (!listEl) continue;
      listEl.querySelectorAll(".transcript-line.is-active").forEach((node) => {
        node.classList.remove("is-active");
      });
      if (activeIdx < 0) continue;
      const targetBtn = listEl.querySelector(`[data-ts-idx="${activeIdx}"]`);
      if (!targetBtn) continue;
      targetBtn.classList.add("is-active");

      const canScroll = forceScroll || (transcriptAutoFollow && Date.now() > manualScrollPauseUntil);
      if (canScroll) {
        const targetTop = Math.max(0, targetBtn.offsetTop - listEl.clientHeight / 2 + targetBtn.offsetHeight / 2);
        listEl.scrollTo({ top: targetTop, behavior: forceScroll ? "auto" : "smooth" });
      }
    }
  }

  function openTranscriptModal(epId = "") {
    const ep = (epId ? findEpisodeById(epId) : null) || currentEpisode || episodes[0];
    if (!ep) {
      showToast("暂无可查看逐字稿的单集", true);
      return;
    }
    transcriptModalEpId = ep.id;
    transcriptImportOpen = false;
    transcriptAlignMode = false;
    els.transcriptModal?.classList.remove("hidden");
    renderActiveTranscriptViews();
  }

  async function pollTranscribeRun(epId, triggeredAt = 0, mode = "scrape") {
    const startMs = Date.now();
    const isAi = mode === "ai";
    const intervalMs = isAi ? 10000 : 4000;
    const maxLoops = isAi ? 75 : 36;
    const prevUpdatedAt = Number(transcriptStore.transcripts?.[epId]?.updatedAt || 0);
    let lastRenderedKey = "";
    for (let i = 0; i < maxLoops; i += 1) {
      await new Promise((r) => setTimeout(r, intervalMs));
      try {
        const runs = await listWorkflowRuns("transcribe-podcast.yml");
        const latest = runs[0];
        if (!latest) continue;
        const createdMs = Date.parse(latest.created_at || "");
        if (triggeredAt && Number.isFinite(createdMs) && createdMs < triggeredAt) continue;

        const nextUrl = latest.html_url || "";
        const elapsedSec = Math.max(Math.round(intervalMs / 1000), Math.round((Date.now() - startMs) / 1000));
        const mm = Math.floor(elapsedSec / 60);
        const ss = String(elapsedSec % 60).padStart(2, "0");
        const statusLabel =
          latest.status === "queued"
            ? "排队中"
            : latest.status === "in_progress"
              ? isAi
                ? "AI 转写中"
                : "正在抓取网页逐字稿"
              : latest.status;
        const hintText = isAi
          ? "15 分钟节目约 1~2 分钟，1 小时节目约 5~8 分钟，完成后会自动刷新显示…"
          : "通常 15~30 秒完成，完成后会自动刷新显示…";
        const nextText = `⏳ ${statusLabel}（已等待 ${mm}:${ss}）· ${hintText}`;
        const stateKey = `${latest.status}|${nextUrl}`;
        if (stateKey !== lastRenderedKey || i % 3 === 0) {
          transcribingRunUrl = nextUrl;
          transcribingStatusText = nextText;
          lastRenderedKey = stateKey;
          renderActiveTranscriptViews();
        }

        if (latest.status === "completed") {
          transcribingEpId = "";
          transcribingRunUrl = "";
          transcribingStatusText = "";
          if (latest.conclusion === "success") {
            await loadPrivateTranscripts({ force: true });
            const nextUpdatedAt = Number(transcriptStore.transcripts?.[epId]?.updatedAt || 0);
            if (nextUpdatedAt > prevUpdatedAt) {
              showToast(isAi ? "✨ AI 逐字稿已生成并同步到 Private Gist！" : "✨ 逐字稿已抓取并同步到 Private Gist！");
            } else if (!isAi) {
              showToast("未在官网/公开库找到该期逐字稿，可点「📥 导入字幕」或改用「🤖 AI转写」", true);
              renderActiveTranscriptViews();
            } else {
              showToast("✨ 任务已完成，已刷新逐字稿");
            }
          } else {
            showToast(`逐字稿任务结束：${latest.conclusion || "失败"}`, true);
            renderActiveTranscriptViews();
          }
          return;
        }
      } catch {
        break;
      }
    }
    transcribingEpId = "";
    transcribingRunUrl = "";
    transcribingStatusText = "";
    renderActiveTranscriptViews();
    showToast(isAi ? "后台仍在转写长播客，稍后点击「🔄 刷新」即可拉取结果" : "抓取超时，稍后可点击「🔄 刷新」查看结果");
  }

  async function triggerCloudTranscript(epId, mode = "scrape") {
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」中配置仓库与 Token", true);
      onOpenSettings?.();
      return;
    }
    const ep = findEpisodeById(epId);
    if (!ep) return;
    const isAi = mode === "ai";
    transcribingEpId = ep.id;
    transcribingRunUrl = "";
    transcribingStatusText = isAi
      ? "⏳ 已触发 AI 语音转写，正在排队启动（1 小时节目约需 5~8 分钟）…"
      : "⏳ 已触发网页逐字稿抓取，正在排队启动（通常 15~30 秒）…";
    renderActiveTranscriptViews();
    try {
      const triggeredAt = Date.now() - 10000;
      const chosenLang = transcriptLangByEp[ep.id] || inferDefaultTranscriptLang(ep);
      await triggerWorkflow("transcribe-podcast.yml", {
        episode_id: ep.id,
        language: chosenLang,
        model: "small",
        mode: isAi ? "ai" : "scrape"
      });
      showToast(isAi ? "已触发 AI 转写，可点击面板内链接查看实时进度" : "正在从官网/公开库抓取逐字稿（约 15 秒）");
      pollTranscribeRun(ep.id, triggeredAt, isAi ? "ai" : "scrape");
    } catch (err) {
      transcribingEpId = "";
      transcribingRunUrl = "";
      transcribingStatusText = "";
      renderActiveTranscriptViews();
      showToast(`触发逐字稿任务失败：${err.message}`, true);
    }
  }

  function handleTranscriptContainerClick(e) {
    if (e.target.closest("[data-ts-align-mode]")) {
      transcriptAlignMode = !transcriptAlignMode;
      renderActiveTranscriptViews();
      return;
    }
    const lineBtn = e.target.closest("[data-ts-start]");
    if (lineBtn) {
      if (transcriptAlignMode) {
        const epId = lineBtn.dataset.tsEp;
        const rawStart = Number(lineBtn.dataset.tsRaw);
        const rec = transcriptStore.transcripts?.[epId];
        if (!rec || !Array.isArray(rec.segments)) return;
        const curAudioSec =
          currentEpisode?.id === epId && els.audio?.src
            ? Number(els.audio.currentTime || 0)
            : Number(getSavedResumeSeconds(epId) || 0);
        const newOffset = Math.max(-900, Math.min(900, Math.round(curAudioSec - rawStart)));
        transcriptAlignMode = false;
        const updatedRec = { ...rec, offsetSec: newOffset, updatedAt: Date.now() };
        persistTranscriptRecord(epId, updatedRec);
        syncActiveTranscriptLine(curAudioSec, true);
        showToast(`🎯 已对齐到 ${formatSeconds(curAudioSec)}（时间偏移 ${newOffset >= 0 ? "+" : ""}${newOffset}s）`);
        return;
      }
      seekEpisodeTo(lineBtn.dataset.tsEp, Number(lineBtn.dataset.tsStart));
      return;
    }
    if (e.target.closest("[data-ts-follow]")) {
      transcriptAutoFollow = !transcriptAutoFollow;
      manualScrollPauseUntil = 0;
      renderActiveTranscriptViews();
      return;
    }
    if (e.target.closest("[data-ts-refresh]")) {
      loadPrivateTranscripts({ force: true }).then(() => {
        showToast("已从 Private Gist 刷新逐字稿");
      });
      return;
    }
    const applyOffsetBtn = e.target.closest("[data-ts-apply-offset]");
    if (applyOffsetBtn) {
      const epId = applyOffsetBtn.dataset.tsEp;
      const rec = transcriptStore.transcripts?.[epId];
      if (!rec || !Array.isArray(rec.segments)) return;
      const nextOffset = Math.max(-900, Math.min(900, Number(applyOffsetBtn.dataset.tsApplyOffset || 0)));
      const updatedRec = { ...rec, offsetSec: nextOffset, updatedAt: Date.now() };
      persistTranscriptRecord(epId, updatedRec);
      syncActiveTranscriptLine(Number(els.audio?.currentTime || getSavedResumeSeconds(epId) || 0), true);
      showToast(`⚡ 已应用建议偏移 ${nextOffset >= 0 ? "+" : ""}${nextOffset}s（不准可随时点「🎯 点句对齐」微调）`);
      return;
    }
    const offsetBtn = e.target.closest("[data-ts-offset-delta]");
    if (offsetBtn) {
      const epId = offsetBtn.dataset.tsEp;
      const rec = transcriptStore.transcripts?.[epId];
      if (!rec || !Array.isArray(rec.segments)) return;
      const deltaRaw = offsetBtn.dataset.tsOffsetDelta;
      const nextOffset =
        deltaRaw === "reset"
          ? 0
          : Math.max(-900, Math.min(900, Number(rec.offsetSec || 0) + Number(deltaRaw || 0)));
      const updatedRec = { ...rec, offsetSec: nextOffset, updatedAt: Date.now() };
      persistTranscriptRecord(epId, updatedRec);
      syncActiveTranscriptLine(Number(els.audio?.currentTime || getSavedResumeSeconds(epId) || 0), true);
      showToast(`字幕偏移已调整为 ${nextOffset >= 0 ? "+" : ""}${nextOffset}s`);
      return;
    }
    const genBtn = e.target.closest("[data-ts-generate]");
    if (genBtn) {
      triggerCloudTranscript(genBtn.dataset.tsGenerate, "scrape");
      return;
    }
    const aiBtn = e.target.closest("[data-ts-ai]");
    if (aiBtn) {
      triggerCloudTranscript(aiBtn.dataset.tsAi, "ai");
      return;
    }
    if (e.target.closest("[data-ts-import]")) {
      transcriptImportOpen = !transcriptImportOpen;
      renderActiveTranscriptViews();
      return;
    }
    if (e.target.closest("[data-ts-import-cancel]")) {
      transcriptImportOpen = false;
      renderActiveTranscriptViews();
      return;
    }
    const saveBtn = e.target.closest("[data-ts-import-save]");
    if (saveBtn) {
      const epId = saveBtn.dataset.tsImportSave;
      const container = saveBtn.closest(".hero-transcript-box, .transcript-modal-body");
      const textarea = container?.querySelector(`[data-ts-paste="${epId}"]`);
      const raw = textarea?.value || "";
      const segs = parseTranscriptText(raw);
      if (segs.length === 0) {
        showToast("未识别到带时间戳的内容，请粘贴 SRT/VTT/LRC 或 '01:23 文本' 格式", true);
        return;
      }
      transcriptImportOpen = false;
      persistTranscriptRecord(epId, {
        segments: segs,
        language: "auto",
        engine: "manual_import",
        updatedAt: Date.now()
      });
      showToast(`已导入 ${segs.length} 句逐字稿并同步至 Private Gist`);
      return;
    }
    const copyBtn = e.target.closest("[data-ts-copy]");
    if (copyBtn) {
      const rec = transcriptStore.transcripts?.[copyBtn.dataset.tsCopy];
      const text = (rec?.segments || []).map((s) => `[${formatSeconds(s.s)}] ${s.t}`).join("\n");
      if (!text) return;
      navigator.clipboard?.writeText(text).then(
        () => showToast("已复制带时间戳的完整逐字稿"),
        () => showToast("复制失败，请手动选中复制", true)
      );
    }
  }

  function handleTranscriptContainerInput(e) {
    const searchEl = e.target.closest("[data-ts-search]");
    if (!searchEl) return;
    transcriptSearch = searchEl.value;
    const container = searchEl.closest(".hero-transcript-box, .transcript-modal-body");
    const pos = searchEl.selectionStart ?? searchEl.value.length;
    renderActiveTranscriptViews();
    const nextSearch = container?.querySelector("[data-ts-search]");
    if (nextSearch) {
      nextSearch.focus();
      nextSearch.setSelectionRange(pos, pos);
    }
  }

  function handleTranscriptContainerChange(e) {
    const langSel = e.target.closest("[data-ts-lang]");
    if (langSel) {
      transcriptLangByEp[langSel.dataset.tsLang] = langSel.value;
      return;
    }
    const fileInput = e.target.closest("[data-ts-file]");
    if (!fileInput || !fileInput.files?.[0]) return;
    const epId = fileInput.dataset.tsFile;
    const file = fileInput.files[0];
    file.text().then((raw) => {
      const segs = parseTranscriptText(raw);
      if (segs.length === 0) {
        showToast("无法从该文件解析出时间戳字幕", true);
        return;
      }
      transcriptImportOpen = false;
      persistTranscriptRecord(epId, {
        segments: segs,
        language: "auto",
        engine: "file_import",
        updatedAt: Date.now()
      });
      showToast(`已从「${file.name}」导入 ${segs.length} 句逐字稿`);
    });
  }

  function renderHeroShownotes() {
    if (!els.heroShownotes || !els.btnHeroNotes) return;
    if (!currentEpisode) {
      els.heroShownotes.classList.add("hidden");
      els.heroShownotes.innerHTML = "";
      els.btnHeroNotes.textContent = "📖 展开 Shownotes";
      return;
    }
    els.btnHeroNotes.textContent = heroNotesExpanded ? "📖 收起 Shownotes" : "📖 展开 Shownotes";
    els.heroShownotes.classList.toggle("hidden", !heroNotesExpanded);
    if (heroNotesExpanded) {
      const notes = getEpisodeShownotes(currentEpisode);
      els.heroShownotes.innerHTML = `<div class="shownotes-body">${formatShownotesHtml(notes, currentEpisode.id)}</div>`;
    }
  }

  function openShownotesModal() {
    const ep = currentEpisode || episodes[0];
    if (!ep) {
      showToast("暂无可查看的单集 Shownotes", true);
      return;
    }
    if (els.shownotesTitle) els.shownotesTitle.textContent = ep.title || "单集详情";
    if (els.shownotesMeta) {
      els.shownotesMeta.textContent = [
        ep.source_name || "",
        ep.duration ? `时长 ${ep.duration}` : "",
        formatTimeShort(ep.published_at)
      ]
        .filter(Boolean)
        .join(" · ");
    }
    if (els.shownotesBody) {
      els.shownotesBody.innerHTML = `<div class="shownotes-body">${formatShownotesHtml(getEpisodeShownotes(ep), ep.id)}</div>`;
    }
    els.shownotesModal?.classList.remove("hidden");
  }

  function seekEpisodeTo(epId, rawSec) {
    const seconds = Math.max(0, Number(rawSec) || 0);
    const ep = (epId ? findEpisodeById(epId) : null) || currentEpisode;
    if (!ep) return;
    if (currentEpisode?.id === ep.id && els.audio?.src) {
      pendingSeekTime = null;
      const dur = Number.isFinite(els.audio.duration) ? els.audio.duration : 0;
      const target = dur > 0 ? Math.min(seconds, Math.max(0, dur - 1)) : seconds;
      els.audio.currentTime = target;
      syncSeekDisplays(target, dur);
      if (els.audio.paused) {
        els.audio.playbackRate = state.speed;
        els.audio.play().catch(() => {});
      }
      recordCurrentPosition({ notifyGist: true });
      showToast(`已跳转至 ${formatSeconds(target)}`);
      return;
    }
    playEpisode(ep);
    pendingSeekTime = seconds;
    const savedDur = Number(state.positions?.[ep.id]?.duration || 0);
    syncSeekDisplays(seconds, savedDur);
    applyPendingSeek();
    showToast(`正在从 ${formatSeconds(seconds)} 开始播放`);
  }

  function updateHeroPlayerMeta(ep) {
    if (!ep) return;
    if (els.nowCover) {
      els.nowCover.innerHTML = renderCoverInnerHtml(ep.image_url, ep.source_name, "pod-cover-hero");
    }
    els.nowShow.textContent = ep.source_name || "播客";
    els.nowMeta.textContent = [ep.duration ? `时长 ${ep.duration}` : "", formatTimeShort(ep.published_at)]
      .filter(Boolean)
      .join(" · ");
    els.nowTitle.textContent = ep.title || "未知单集";
    els.nowSummary.textContent = ep.summary || "";
    if (!isRadioDock()) {
      if (els.miniCover) {
        els.miniCover.innerHTML = renderCoverInnerHtml(ep.image_url, ep.source_name, "pod-cover-mini");
      }
      if (els.miniShow) els.miniShow.textContent = ep.source_name || "播客";
      if (els.miniTitle) els.miniTitle.textContent = ep.title || "正在播放";
      if (els.pillCover) {
        els.pillCover.innerHTML = renderCoverInnerHtml(ep.image_url, ep.source_name, "pod-cover-pill");
      }
      if (els.pillLabel) els.pillLabel.textContent = ep.source_name || "播客";
    }
    renderHeroShownotes();
    transcriptAlignMode = false;
    renderActiveTranscriptViews();
  }

  function resetMiniPlayerMeta() {
    if (isRadioDock()) return;
    if (els.miniCover) {
      els.miniCover.innerHTML = `<div class="pod-cover-fallback pod-cover-mini">🎙️</div>`;
    }
    if (els.pillCover) {
      els.pillCover.innerHTML = `<div class="pod-cover-fallback pod-cover-pill">🎙️</div>`;
    }
    if (els.pillLabel) els.pillLabel.textContent = "播客";
    if (els.miniShow) els.miniShow.textContent = "播客";
    if (els.miniTitle) {
      const nextHint =
        state.playlist.length > 0
          ? `播放列表待播（${state.playlist.length} 期）· 点击 ▶ 开始`
          : episodes.length > 0
            ? `最新：${episodes[0].title}`
            : "点击 ▶ 播放最新一期播客";
      els.miniTitle.textContent = nextHint;
    }
    syncSeekDisplays(0, 0);
    if (els.miniTimeTotal) els.miniTimeTotal.textContent = "00:00";
    renderHeroShownotes();
    transcriptAlignMode = false;
    renderActiveTranscriptViews();
  }

  function getSavedResumeSeconds(epId) {
    const entry = state.positions?.[epId];
    if (!entry || !Number.isFinite(entry.time) || entry.time <= 5) return 0;
    if (entry.duration > 0 && entry.time >= entry.duration - 5) return 0;
    return entry.time;
  }

  function applyPendingSeek() {
    if (pendingSeekTime === null || !els.audio || els.audio.readyState < 1) return;
    const dur = Number.isFinite(els.audio.duration) ? els.audio.duration : 0;
    const target = dur > 0 ? Math.min(pendingSeekTime, Math.max(0, dur - 2)) : pendingSeekTime;
    try {
      suppressNextSeekedSync = true;
      els.audio.currentTime = target;
      syncSeekDisplays(target, dur);
    } catch {
      suppressNextSeekedSync = false;
      // ignore if media not yet seekable
    }
    pendingSeekTime = null;
  }

  function recordCurrentPosition({ notifyGist = false, immediate = false, keepalive = false } = {}) {
    if (!currentEpisode || !els.audio || !els.audio.src) return;
    const cur = els.audio.currentTime || 0;
    const dur = Number.isFinite(els.audio.duration) ? els.audio.duration : (state.positions?.[currentEpisode.id]?.duration || 0);
    if (cur <= 0) return;

    const now = Date.now();
    const secInt = Math.floor(cur);
    const posChangedForCloud =
      currentEpisode.id !== lastSyncedEpId || Math.abs(secInt - lastSyncedSec) >= 3;
    const shouldNotifyCloud = (notifyGist || immediate) && posChangedForCloud;

    state.currentEpisode = snapshotEpisode(currentEpisode);
    state.positions[currentEpisode.id] = {
      time: secInt,
      duration: Math.floor(dur),
      updatedAt: now
    };
    if (shouldNotifyCloud) {
      state.updatedAt = now;
      lastSyncedEpId = currentEpisode.id;
      lastSyncedSec = secInt;
      lastGistSaveMs = now;
    }
    if (immediate && shouldNotifyCloud && typeof onImmediateSync === "function") {
      saveState(false);
      onImmediateSync({ keepalive });
      return;
    }
    saveState(shouldNotifyCloud);
  }

  function restoreSavedEpisode() {
    const savedEp = state.currentEpisode;
    if (!savedEp || !savedEp.audio_url || !els.audio) {
      resetMiniPlayerMeta();
      syncPlayButtonsUI();
      return;
    }

    currentEpisode = savedEp;
    updateHeroPlayerMeta(savedEp);
    const playableUrl = normalizePlayableAudioUrl(savedEp.audio_url);
    const sameSrc = els.audio.src === playableUrl;
    if (!sameSrc) {
      els.audio.src = playableUrl;
    }
    els.audio.playbackRate = state.speed;

    const savedSec = getSavedResumeSeconds(savedEp.id);
    const savedDur = Number(state.positions?.[savedEp.id]?.duration || 0);
    pendingSeekTime = savedSec > 0 ? savedSec : null;

    if (sameSrc && els.audio.readyState >= 1 && pendingSeekTime !== null) {
      applyPendingSeek();
    } else {
      syncSeekDisplays(savedSec, savedDur);
      if (savedDur <= 0 && savedEp.duration) {
        if (els.timeTotal) els.timeTotal.textContent = savedEp.duration;
        if (els.miniTimeTotal) els.miniTimeTotal.textContent = savedEp.duration;
      }
    }
    if (els.audio && !els.audio.paused && state.playlist.some((p) => p.id === savedEp.id)) {
      pinEpisodeToTop(savedEp);
    }
    syncPlayButtonsUI();
  }

  function playEpisode(ep) {
    if (!ep) return;
    if (!ep.audio_url) {
      showToast("当前为示例占位节目，请先点击「立即刷新播客」拉取真实音频单集", true);
      return;
    }

    // Save outgoing episode progress before switching
    if (currentEpisode && currentEpisode.id !== ep.id) {
      recordCurrentPosition({ notifyGist: false });
    }

    const snap = snapshotEpisode(ep);
    snap.audio_url = normalizePlayableAudioUrl(snap.audio_url);
    currentEpisode = snap;
    state.currentEpisode = snap;
    pinEpisodeToTop(snap);
    updateHeroPlayerMeta(snap);

    const isDifferentSource = els.audio.src !== snap.audio_url;
    if (isDifferentSource) {
      els.audio.src = snap.audio_url;
      const resumeSec = getSavedResumeSeconds(snap.id);
      const savedDur = Number(state.positions?.[snap.id]?.duration || 0);
      pendingSeekTime = resumeSec > 0 ? resumeSec : null;
      syncSeekDisplays(resumeSec, savedDur);
      if (savedDur <= 0) {
        const fallbackDur = snap.duration || "00:00";
        if (els.timeTotal) els.timeTotal.textContent = fallbackDur;
        if (els.miniTimeTotal) els.miniTimeTotal.textContent = fallbackDur;
      }
      if (resumeSec >= 10) {
        showToast(`已从上次进度 ${formatSeconds(resumeSec)} 继续播放`);
      }
    }

    els.audio.playbackRate = state.speed;
    els.audio
      .play()
      .then(() => {
        els.audio.playbackRate = state.speed;
        applyPendingSeek();
        syncPlayButtonsUI();
      })
      .catch(() => {
        syncPlayButtonsUI();
        showToast("浏览器限制了自动播放，请点击播放器上的「▶ 播放」");
      });

    if (!state.playedIds.includes(snap.id)) {
      state.playedIds.push(snap.id);
    }
    state.updatedAt = Date.now();
    saveState(true);
    renderAll();
  }

  function togglePlayPause() {
    if (!els.audio) return;
    if (!els.audio.src) {
      if (currentEpisode?.audio_url) {
        playEpisode(currentEpisode);
        return;
      }
      const firstFromPl = state.playlist.find((e) => e.audio_url);
      const firstFromEp = episodes.find((e) => e.audio_url);
      if (firstFromPl || firstFromEp) {
        playEpisode(firstFromPl || firstFromEp);
      } else {
        showToast("暂无可播放音频，请先点击「立即刷新播客」抓取最新节目", true);
      }
      return;
    }
    if (els.audio.paused) {
      if (currentEpisode && state.playlist[0]?.id !== currentEpisode.id) {
        pinEpisodeToTop(currentEpisode);
        state.updatedAt = Date.now();
        saveState(true);
        renderPlaylist();
      }
      els.audio.playbackRate = state.speed;
      els.audio
        .play()
        .then(() => {
          els.audio.playbackRate = state.speed;
          applyPendingSeek();
          syncPlayButtonsUI();
        })
        .catch(() => {});
    } else {
      els.audio.pause();
    }
    syncPlayButtonsUI();
  }

  function skipSeconds(delta) {
    if (!els.audio || !els.audio.src) return;
    const base = pendingSeekTime !== null ? pendingSeekTime : (els.audio.currentTime || 0);
    const duration = Number.isFinite(els.audio.duration) ? els.audio.duration : Infinity;
    const next = Math.max(0, Math.min(duration, base + delta));
    pendingSeekTime = null;
    if (Number.isFinite(duration) && duration > 5 && next >= duration - 0.5 && currentEpisode?.id) {
      handleEpisodeCompleted(currentEpisode.id);
      return;
    }
    els.audio.currentTime = next;
    recordCurrentPosition({ notifyGist: true, immediate: false });
  }

  function getPlayableSequence() {
    if (
      currentEpisode &&
      state.playlist.some((p) => p.id === currentEpisode.id)
    ) {
      return state.playlist.filter((p) => p.audio_url);
    }
    const playablePl = state.playlist.filter((p) => p.audio_url);
    if (!currentEpisode && playablePl.length > 0) {
      return playablePl;
    }
    return episodes.filter((e) => e.audio_url);
  }

  function playStep(offset) {
    if (
      currentEpisode &&
      state.playlist.some((p) => p.id === currentEpisode.id) &&
      state.playlist.length > 1
    ) {
      if (offset > 0) {
        const [first, ...rest] = state.playlist;
        state.playlist = [...rest, first];
        playEpisode(state.playlist[0]);
      } else if (offset < 0) {
        const last = state.playlist[state.playlist.length - 1];
        state.playlist = [last, ...state.playlist.slice(0, -1)];
        playEpisode(last);
      }
      return;
    }

    const seq = getPlayableSequence();
    if (seq.length === 0) {
      showToast("播放列表和节目列表中暂无可播放单集", true);
      return;
    }
    if (!currentEpisode) {
      playEpisode(seq[0]);
      return;
    }
    const idx = seq.findIndex((e) => e.id === currentEpisode.id);
    if (idx < 0) {
      playEpisode(seq[0]);
      return;
    }
    const nextIdx = idx + offset;
    if (nextIdx >= 0 && nextIdx < seq.length) {
      playEpisode(seq[nextIdx]);
    } else if (offset > 0) {
      showToast("已播放完列表中最后一期节目");
    }
  }

  function snapshotEpisode(ep) {
    return {
      id: ep.id,
      title: ep.title,
      source_name: ep.source_name,
      audio_url: ep.audio_url,
      duration: ep.duration || "",
      published_at: ep.published_at || "",
      summary: ep.summary || "",
      url: ep.url || "",
      image_url: ep.image_url || ""
    };
  }

  function isAnotherEpisodePlaying(excludeId = "") {
    return Boolean(
      currentEpisode &&
        currentEpisode.id !== excludeId &&
        els.audio &&
        !els.audio.paused &&
        !els.audio.ended &&
        els.audio.src
    );
  }

  function handleEpisodeCompleted(finishedId) {
    if (!finishedId) return;
    const now = Date.now();
    if (finishedId === lastCompletedId && now - lastCompletedAt < 1500) {
      return;
    }
    lastCompletedId = finishedId;
    lastCompletedAt = now;

    let nextEp = null;
    if (state.autoNext) {
      const seq = getPlayableSequence();
      const curIdx = seq.findIndex((e) => e.id === finishedId);
      if (curIdx >= 0 && curIdx + 1 < seq.length) {
        nextEp = seq[curIdx + 1];
      }
    }

    state.playlist = state.playlist.filter((p) => p.id !== finishedId);
    if (state.positions?.[finishedId]) {
      delete state.positions[finishedId];
    }
    if (!state.playedIds.includes(finishedId)) {
      state.playedIds.push(finishedId);
    }

    currentEpisode = null;
    state.currentEpisode = null;
    pendingSeekTime = null;
    state.updatedAt = now;
    saveState(true);

    if (nextEp) {
      playEpisode(nextEp);
      return;
    }

    els.audio?.pause();
    if (els.audio) els.audio.removeAttribute("src");
    resetMiniPlayerMeta();
    syncPlayButtonsUI();
    renderAll();
    showToast(state.autoNext ? "已播完列表中最后一期节目" : "已播完并移出播放列表");
  }

  function addToPlaylist(epId, playNow = false) {
    const ep = findEpisodeById(epId);
    if (!ep) return;
    if (!ep.audio_url) {
      showToast("示例条目不含音频链接，请先点击「立即刷新播客」获取真实单集", true);
      return;
    }
    if (!state.playlist.some((p) => p.id === ep.id)) {
      const insertAtSecond = !playNow && isAnotherEpisodePlaying(ep.id) && state.playlist.length > 0;
      const insertIdx = insertAtSecond ? 1 : 0;
      state.playlist.splice(insertIdx, 0, snapshotEpisode(ep));
      state.updatedAt = Date.now();
      saveState(true);
      renderPlaylist();
      renderEpisodes();
      if (!playNow) {
        showToast(
          insertAtSecond
            ? `已加入下一首（播放列表第 2 位）：${ep.title}`
            : `已置顶加入播放列表：${ep.title}`
        );
      }
    } else if (!playNow) {
      showToast("该单集已在播放列表中");
    }
    if (playNow) {
      playEpisode(ep);
    }
  }

  function removeFromPlaylist(epId) {
    state.playlist = state.playlist.filter((p) => p.id !== epId);
    state.updatedAt = Date.now();
    saveState(true);
    renderPlaylist();
    renderEpisodes();
  }

  function reorderPlaylist(fromIdx, toIdx) {
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= state.playlist.length ||
      toIdx >= state.playlist.length
    ) {
      return;
    }
    if (isPlayingAtTop()) {
      if (fromIdx === 0) {
        showToast("正在播放的播客固定在播放列表顶端");
        return;
      }
      if (toIdx === 0) {
        toIdx = 1;
      }
      if (fromIdx === toIdx) return;
    }
    const copy = [...state.playlist];
    const [item] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, item);
    state.playlist = copy;
    state.updatedAt = Date.now();
    saveState(true);
    renderPlaylist();
  }

  function clearPlaylist() {
    if (state.playlist.length === 0) return;
    state.playlist = [];
    state.updatedAt = Date.now();
    saveState(true);
    renderPlaylist();
    renderEpisodes();
    showToast("已清空播放列表");
  }

  function fillLatestToPlaylist(limit = 5) {
    const playable = episodes.filter((e) => e.audio_url).slice(0, limit);
    if (playable.length === 0) {
      showToast("暂无可添加的真实音频，请先点击「立即刷新播客」", true);
      return;
    }
    let added = 0;
    for (const ep of playable) {
      if (!state.playlist.some((p) => p.id === ep.id)) {
        state.playlist.push(snapshotEpisode(ep));
        added += 1;
      }
    }
    state.updatedAt = Date.now();
    saveState(true);
    renderPlaylist();
    renderEpisodes();
    showToast(added > 0 ? `已将最新 ${added} 期加入播放列表` : "最新单集已在列表中");
  }

  function playAllPlaylist() {
    if (state.playlist.length === 0) {
      fillLatestToPlaylist(5);
    }
    const first = state.playlist.find((p) => p.audio_url);
    if (first) {
      playEpisode(first);
    }
  }

  function toggleSaved(id) {
    const idx = state.savedIds.indexOf(id);
    if (idx >= 0) state.savedIds.splice(idx, 1);
    else state.savedIds.push(id);
    state.updatedAt = Date.now();
    saveState(true);
    renderAll();
  }

  function getFilteredEpisodes() {
    const playedSet = new Set(state.playedIds);
    const savedSet = new Set(state.savedIds);
    const q = searchQuery.trim().toLowerCase();

    return episodes.filter((ep) => {
      if (activeFilter === "unplayed" && playedSet.has(ep.id)) return false;
      if (activeFilter === "saved" && !savedSet.has(ep.id)) return false;
      if (!["all", "unplayed", "saved"].includes(activeFilter) && ep.source_id !== activeFilter) {
        return false;
      }
      if (!q) return true;
      return `${ep.title} ${ep.summary} ${ep.source_name} ${ep.tag}`.toLowerCase().includes(q);
    });
  }

  function renderChips() {
    const playedSet = new Set(state.playedIds);
    const savedSet = new Set(state.savedIds);

    const showMap = new Map();
    for (const ep of episodes) {
      if (!showMap.has(ep.source_id)) {
        showMap.set(ep.source_id, { id: ep.source_id, name: ep.source_name, count: 0 });
      }
      showMap.get(ep.source_id).count += 1;
    }

    const chips = [
      { id: "all", label: `全部节目 (${episodes.length})` },
      { id: "unplayed", label: `未听 (${episodes.filter((e) => !playedSet.has(e.id)).length})` },
      { id: "saved", label: `收藏 (${episodes.filter((e) => savedSet.has(e.id)).length})` },
      ...Array.from(showMap.values()).map((s) => ({ id: s.id, label: `${s.name} (${s.count})` }))
    ];

    els.showChips.innerHTML = chips
      .map(
        (c) =>
          `<button class="chip ${activeFilter === c.id ? "active" : ""}" data-pod-filter="${escapeHtml(c.id)}" type="button">${escapeHtml(c.label)}</button>`
      )
      .join("");
  }

  function formatResumeBadge(epId) {
    const sec = getSavedResumeSeconds(epId);
    if (sec < 10) return "";
    return `<span class="badge badge-neutral">已听 ${formatSeconds(sec)}</span>`;
  }

  function formatTileResumePill(epId) {
    const sec = getSavedResumeSeconds(epId);
    if (sec < 10) return "";
    return `<span class="pod-tile-resume">已听 ${formatSeconds(sec)}</span>`;
  }

  function renderEpisodes() {
    if (!isGitHubConnected()) {
      els.episodeList.innerHTML = `
        <div class="notice-banner" style="margin-bottom:0;">
          <strong>🔒 私密播客订阅已锁定</strong><br />
          为保护你的个人订阅偏好，所有播客订阅列表与单集数据均仅保存在你的 <strong>Private Gist</strong> 中，公开仓库不保存任何播客订阅。<br />
          <div style="margin-top:10px;">
            <button id="btn-unlock-podcasts-tab" class="btn btn-primary btn-sm" type="button">连接 GitHub 解锁播客</button>
          </div>
        </div>
      `;
      document.getElementById("btn-unlock-podcasts-tab")?.addEventListener("click", () => {
        onOpenSettings?.();
      });

      if (els.overviewList) {
        els.overviewList.innerHTML = `
          <div class="notice-banner" style="margin-bottom:0;grid-column:1 / -1;">
            🔒 私密播客订阅已锁定（连接右上角 GitHub Token 后显示最新节目）
            <button id="btn-unlock-podcasts-overview" class="btn btn-secondary btn-sm" style="margin-left:10px;" type="button">立即解锁</button>
          </div>
        `;
        document.getElementById("btn-unlock-podcasts-overview")?.addEventListener("click", () => {
          onOpenSettings?.();
        });
      }
      return;
    }

    if (privateLoadError) {
      els.episodeList.innerHTML = `<div class="notice-banner err">读取私密播客失败：${escapeHtml(privateLoadError)}</div>`;
      if (els.overviewList) {
        els.overviewList.innerHTML = `<p class="muted-text" style="grid-column:1 / -1;">读取私密播客失败：${escapeHtml(privateLoadError)}</p>`;
      }
      return;
    }

    if (privateLoaded && episodes.length === 0) {
      const hasSubs = privateConfigPodcasts.length > 0;
      els.episodeList.innerHTML = hasSubs
        ? `
          <div class="notice-banner" style="margin-bottom:0;">
            你在 Private Gist 中已订阅 <strong>${privateConfigPodcasts.length}</strong> 档播客，点击上方 <strong>立即刷新播客</strong> 即可抓取最新单集并同步到私密 Gist。
          </div>
        `
        : `
          <div class="notice-banner" style="margin-bottom:0;">
            当前尚未配置私密播客订阅，点击下方按钮即可搜索 Apple Podcasts、小宇宙或 RSS 节目，或一键导入 5 档推荐播客：
            <div style="margin-top:10px;">
              <button id="btn-empty-open-pod-mgr" class="btn btn-primary btn-sm" type="button">⚙ 搜播客 / 导入推荐订阅</button>
            </div>
          </div>
        `;
      document.getElementById("btn-empty-open-pod-mgr")?.addEventListener("click", () => {
        onOpenManager?.();
      });

      if (els.overviewList) {
        els.overviewList.innerHTML = hasSubs
          ? `<p class="muted-text" style="grid-column:1 / -1;">已配置 ${privateConfigPodcasts.length} 档私密播客，点击「播客 → 立即刷新播客」同步单集。</p>`
          : `
            <div class="notice-banner" style="margin-bottom:0;grid-column:1 / -1;">
              尚未添加私密播客订阅
              <button id="btn-overview-open-pod-mgr" class="btn btn-primary btn-sm" style="margin-left:10px;" type="button">⚙ 搜索或导入播客</button>
            </div>
          `;
        document.getElementById("btn-overview-open-pod-mgr")?.addEventListener("click", () => {
          onOpenManager?.();
        });
      }
      return;
    }

    const playedSet = new Set(state.playedIds);
    const savedSet = new Set(state.savedIds);
    const playlistSet = new Set(state.playlist.map((p) => p.id));
    const filtered = getFilteredEpisodes();

    if (filtered.length === 0) {
      els.episodeList.innerHTML = `<p class="muted-text">当前筛选条件下暂无播客单集。</p>`;
    } else {
      els.episodeList.innerHTML = filtered
        .map((ep) => {
          const isPlaying = currentEpisode?.id === ep.id;
          const isPlayed = playedSet.has(ep.id);
          const isSaved = savedSet.has(ep.id);
          const inQueue = playlistSet.has(ep.id);
          const durText = ep.duration ? `🎧 ${ep.duration}` : ep.meta_badge || "🎧 播客";
          const coverHtml = renderCoverInnerHtml(ep.image_url, ep.source_name, "pod-cover-card");
          const resumeBadge = formatResumeBadge(ep.id);
          const isNotesOpen = expandedNoteIds.has(ep.id);
          const notesText = isNotesOpen ? getEpisodeShownotes(ep) : "";

          return `
            <article class="feed-item episode-card ${isPlaying ? "is-playing" : ""} ${isPlayed && !isPlaying ? "is-read" : ""}" data-id="${escapeHtml(ep.id)}">
              <div class="episode-row-main">
                <div class="pod-cover-wrap">${coverHtml}</div>
                <div class="episode-row-body">
                  <div class="feed-item-top">
                    <div class="feed-meta">
                      <span class="feed-source-tag">${escapeHtml(ep.source_name)}</span>
                      <span>${escapeHtml(ep.tag || "")}</span>
                      <span>${formatTimeShort(ep.published_at)}</span>
                      <span>· ${escapeHtml(durText)}</span>
                      ${resumeBadge}
                    </div>
                    <div class="feed-actions">
                      <button class="btn btn-primary btn-sm" data-pod-action="play" data-id="${escapeHtml(ep.id)}" type="button">${isPlaying ? "🔊 播放中" : resumeBadge ? "▶ 继续" : "▶ 播放"}</button>
                      <button class="btn btn-secondary btn-sm" data-pod-action="queue" data-id="${escapeHtml(ep.id)}" type="button">${inQueue ? "✓ 已在列表" : "+ 列表"}</button>
                      <button class="btn ${transcriptStore.transcripts?.[ep.id]?.segments?.length ? "btn-secondary" : "btn-ghost"} btn-sm" data-pod-action="transcript" data-id="${escapeHtml(ep.id)}" type="button">${transcriptStore.transcripts?.[ep.id]?.segments?.length ? "📝 逐字稿" : "📝 字幕"}</button>
                      <button class="btn btn-ghost btn-sm" data-pod-action="notes" data-id="${escapeHtml(ep.id)}" type="button">${isNotesOpen ? "📖 收起" : "📖 简介"}</button>
                      <button class="btn btn-ghost btn-sm" data-pod-action="save" data-id="${escapeHtml(ep.id)}" type="button">${isSaved ? "★" : "☆"}</button>
                    </div>
                  </div>
                  <a class="feed-title" href="${escapeHtml(ep.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ep.title)}</a>
                  <p class="feed-summary">${escapeHtml(ep.summary || "")}</p>
                  ${
                    isNotesOpen
                      ? `<div class="episode-shownotes-box"><div class="shownotes-body">${formatShownotesHtml(notesText, ep.id)}</div></div>`
                      : ""
                  }
                </div>
              </div>
            </article>
          `;
        })
        .join("");
    }

    // Overview spotlight card (1 latest episode per show, up to 8 distinct shows)
    const preview = pickLatestPerShow(episodes, 8);
    if (els.overviewList) {
      els.overviewList.innerHTML = preview.length
        ? preview
            .map((ep) => {
              const isPlaying = currentEpisode?.id === ep.id;
              const inQueue = playlistSet.has(ep.id);
              const coverHtml = renderCoverInnerHtml(ep.image_url, ep.source_name, "pod-cover-tile");
              const resumePill = formatTileResumePill(ep.id);
              return `
                <article class="podcast-tile ${isPlaying ? "is-playing" : ""}">
                  <div class="pod-tile-cover">
                    ${coverHtml}
                    ${resumePill}
                    <span class="pod-tile-duration">${escapeHtml(ep.duration || "播客")}</span>
                    <div class="pod-tile-overlay-actions">
                      <button class="btn btn-primary btn-sm pod-tile-play-btn" data-pod-action="play" data-id="${escapeHtml(ep.id)}" type="button" title="${isPlaying ? "正在播放" : resumePill ? "继续播放" : "立即播放"}" aria-label="${isPlaying ? "正在播放" : "播放"}">${isPlaying ? "🔊" : "▶"}</button>
                      <button class="btn btn-secondary btn-sm pod-tile-queue-btn" data-pod-action="queue" data-id="${escapeHtml(ep.id)}" type="button" title="${inQueue ? "已在播放列表" : "加入播放列表"}" aria-label="${inQueue ? "已在播放列表" : "加入播放列表"}">${inQueue ? "✓" : "+"}</button>
                    </div>
                  </div>
                  <div class="pod-tile-body">
                    <div class="pod-tile-meta">
                      <span class="feed-source-tag" title="${escapeHtml(ep.source_name)}">${escapeHtml(ep.source_name)}</span>
                    </div>
                    <div class="pod-tile-title" title="${escapeHtml(ep.title)}">${escapeHtml(ep.title)}</div>
                  </div>
                </article>
              `;
            })
            .join("")
        : `<p class="muted-text">暂无播客单集。</p>`;
    }
  }

  function renderPlaylist() {
    els.playlistCount.textContent = String(state.playlist.length);
    if (state.playlist.length === 0) {
      els.playlistList.innerHTML = `
        <div class="notice-banner" style="margin-bottom:0;">
          播放列表还是空的，点击左侧单集的 <strong>+ 列表</strong>，或直接一键加入最新节目：
          <div style="margin-top:8px;">
            <button id="btn-pl-fill-latest" class="btn btn-secondary btn-sm" type="button">一键添加最新 5 期</button>
          </div>
        </div>
      `;
      document.getElementById("btn-pl-fill-latest")?.addEventListener("click", () => {
        fillLatestToPlaylist(5);
      });
      return;
    }

    els.playlistList.innerHTML = state.playlist
      .map((item, idx) => {
        const isPlaying = currentEpisode?.id === item.id;
        const coverHtml = renderCoverInnerHtml(item.image_url, item.source_name, "pod-cover-pl");
        const resumeSec = getSavedResumeSeconds(item.id);
        const resumeMeta = resumeSec >= 10 ? ` · 已听 ${formatSeconds(resumeSec)}` : "";
        return `
          <div class="playlist-item ${isPlaying ? "is-playing" : ""}">
            <span class="drag-handle" title="按住拖动排序" aria-label="按住拖动排序">${DRAG_HANDLE_SVG}</span>
            <div class="pod-cover-wrap">${coverHtml}</div>
            <div class="playlist-item-main" data-pl-action="play" data-id="${escapeHtml(item.id)}">
              <div class="playlist-item-title">${isPlaying ? "🔊 " : `${idx + 1}. `}${escapeHtml(item.title)}</div>
              <div class="playlist-item-meta">${escapeHtml(item.source_name)}${item.duration ? ` · ${escapeHtml(item.duration)}` : ""}${resumeMeta}</div>
            </div>
            <div class="playlist-actions">
              <button class="btn btn-ghost btn-sm" data-pl-action="remove" data-id="${escapeHtml(item.id)}" type="button" title="移除">✕</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderAll() {
    renderChips();
    renderEpisodes();
    renderPlaylist();
  }

  async function pollRefreshFeedsRun() {
    for (let i = 0; i < 8; i += 1) {
      await new Promise((r) => setTimeout(r, 5000));
      try {
        const runs = await listWorkflowRuns("fetch-feeds.yml");
        const latest = runs[0];
        if (!latest) continue;
        els.refreshBanner.classList.remove("hidden", "warn", "err");
        els.refreshBanner.innerHTML = `播客/信息流抓取任务状态：<strong>${escapeHtml(latest.status)}</strong>${
          latest.conclusion ? `（结果：${escapeHtml(latest.conclusion)}）` : ""
        } · <a href="${escapeHtml(latest.html_url)}" target="_blank" rel="noopener noreferrer">查看 GitHub Actions 日志 ↗</a>`;
        if (latest.status === "completed") {
          setTimeout(async () => {
            await loadPrivatePodcasts();
            onReloadFeeds?.();
          }, 2000);
          break;
        }
      } catch {
        break;
      }
    }
  }

  // Event wiring
  els.showChips.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-pod-filter]");
    if (!chip) return;
    activeFilter = chip.dataset.podFilter;
    renderAll();
  });

  els.search.addEventListener("input", () => {
    searchQuery = els.search.value;
    renderEpisodes();
  });

  function handleEpisodeClick(e) {
    const seekBtn = e.target.closest("[data-pod-seek]");
    if (seekBtn) {
      seekEpisodeTo(seekBtn.dataset.id, seekBtn.dataset.podSeek);
      return;
    }
    const btn = e.target.closest("[data-pod-action]");
    if (!btn) return;
    const action = btn.dataset.podAction;
    const id = btn.dataset.id;
    if (!id) return;
    if (action === "play") playEpisode(findEpisodeById(id));
    else if (action === "queue") addToPlaylist(id, false);
    else if (action === "transcript") openTranscriptModal(id);
    else if (action === "notes") {
      if (expandedNoteIds.has(id)) expandedNoteIds.delete(id);
      else expandedNoteIds.add(id);
      renderEpisodes();
    } else if (action === "save") toggleSaved(id);
  }

  function handleSeekButtonClick(e) {
    const seekBtn = e.target.closest("[data-pod-seek]");
    if (!seekBtn) return;
    seekEpisodeTo(seekBtn.dataset.id, seekBtn.dataset.podSeek);
  }

  els.episodeList.addEventListener("click", handleEpisodeClick);
  els.overviewList?.addEventListener("click", handleEpisodeClick);
  els.heroShownotes?.addEventListener("click", handleSeekButtonClick);
  els.shownotesBody?.addEventListener("click", handleSeekButtonClick);

  els.btnHeroNotes?.addEventListener("click", () => {
    heroNotesExpanded = !heroNotesExpanded;
    if (heroNotesExpanded) heroTranscriptExpanded = false;
    renderHeroShownotes();
    transcriptAlignMode = false;
    renderActiveTranscriptViews();
  });

  els.btnHeroTranscript?.addEventListener("click", () => {
    if (!currentEpisode && episodes[0]) {
      openTranscriptModal(episodes[0].id);
      return;
    }
    heroTranscriptExpanded = !heroTranscriptExpanded;
    if (heroTranscriptExpanded) heroNotesExpanded = false;
    renderHeroShownotes();
    transcriptAlignMode = false;
    renderActiveTranscriptViews();
  });

  els.heroTranscript?.addEventListener("click", handleTranscriptContainerClick);
  els.heroTranscript?.addEventListener("input", handleTranscriptContainerInput);
  els.heroTranscript?.addEventListener("change", handleTranscriptContainerChange);
  els.transcriptBody?.addEventListener("click", handleTranscriptContainerClick);
  els.transcriptBody?.addEventListener("input", handleTranscriptContainerInput);
  els.transcriptBody?.addEventListener("change", handleTranscriptContainerChange);

  els.btnMiniTranscript?.addEventListener("click", () => openTranscriptModal(currentEpisode?.id || ""));
  els.transcriptClose?.addEventListener("click", () => {
    transcriptAlignMode = false;
    els.transcriptModal?.classList.add("hidden");
  });
  els.transcriptDone?.addEventListener("click", () => {
    transcriptAlignMode = false;
    els.transcriptModal?.classList.add("hidden");
  });
  els.transcriptModal?.addEventListener("click", (e) => {
    if (e.target === els.transcriptModal) {
      transcriptAlignMode = false;
      els.transcriptModal.classList.add("hidden");
    }
  });

  els.btnMiniNotes?.addEventListener("click", openShownotesModal);
  els.shownotesClose?.addEventListener("click", () => els.shownotesModal?.classList.add("hidden"));
  els.shownotesDone?.addEventListener("click", () => els.shownotesModal?.classList.add("hidden"));
  els.shownotesModal?.addEventListener("click", (e) => {
    if (e.target === els.shownotesModal) els.shownotesModal.classList.add("hidden");
  });

  els.playlistList.addEventListener("click", (e) => {
    const target = e.target.closest("[data-pl-action]");
    if (!target) return;
    const action = target.dataset.plAction;
    if (action === "play") {
      playEpisode(findEpisodeById(target.dataset.id));
    } else if (action === "remove") {
      removeFromPlaylist(target.dataset.id);
    }
  });

  enableDragSort(els.playlistList, {
    itemSelector: ".playlist-item",
    handleSelector: ".drag-handle",
    ignoreSelector: "button, a, input",
    axis: "y",
    onReorder: reorderPlaylist
  });

  els.btnPlayPause.addEventListener("click", togglePlayPause);
  els.miniPlayPause?.addEventListener("click", () => {
    if (!isRadioDock()) togglePlayPause();
  });
  els.btnBack15.addEventListener("click", () => skipSeconds(-15));
  els.miniBack15?.addEventListener("click", () => skipSeconds(-15));
  els.btnFwd30.addEventListener("click", () => skipSeconds(15));
  els.miniFwd30?.addEventListener("click", () => skipSeconds(15));
  els.btnPrev.addEventListener("click", () => playStep(-1));
  els.miniPrev?.addEventListener("click", () => {
    if (!isRadioDock()) playStep(-1);
  });
  els.btnNext.addEventListener("click", () => playStep(1));
  els.miniNext?.addEventListener("click", () => {
    if (!isRadioDock()) playStep(1);
  });
  els.miniTitle?.addEventListener("click", () => {
    if (!isRadioDock()) onSwitchToPodcasts?.();
  });

  els.speedGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-speed]");
    if (!btn) return;
    setSpeed(Number(btn.dataset.speed));
  });

  els.miniSpeed?.addEventListener("click", () => {
    const idx = SPEED_OPTIONS.indexOf(state.speed);
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setSpeed(next);
  });

  els.miniClose?.addEventListener("click", () => {
    if (isRadioDock()) return;
    els.audio?.pause();
    currentEpisode = null;
    state.currentEpisode = null;
    pendingSeekTime = null;
    if (els.audio) els.audio.removeAttribute("src");
    state.updatedAt = Date.now();
    saveState(true);
    resetMiniPlayerMeta();
    syncPlayButtonsUI();
    renderAll();
  });

  els.btnCollapse?.addEventListener("click", () => setPlayerCollapsed(true));
  els.btnPillExpand?.addEventListener("click", () => setPlayerCollapsed(false));
  els.btnPillPlayPause?.addEventListener("click", (e) => {
    if (isRadioDock()) return;
    e.stopPropagation();
    togglePlayPause();
  });

  els.btnPodMute?.addEventListener("click", toggleMute);
  els.btnMiniMuteToggle?.addEventListener("click", () => {
    if (!isRadioDock()) toggleMute();
  });
  els.btnMiniMute?.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = els.miniVolumeWrap?.classList.contains("is-open");
    setMiniVolumePopoverOpen(!isOpen);
  });

  document.addEventListener("click", (e) => {
    if (
      els.miniVolumeWrap?.classList.contains("is-open") &&
      !els.miniVolumeWrap.contains(e.target)
    ) {
      setMiniVolumePopoverOpen(false);
    }
  });

  [els.podVolume, els.miniVolume].forEach((slider) => {
    if (!slider) return;
    slider.addEventListener("input", () => {
      if (slider === els.miniVolume && isRadioDock()) return;
      setVolumePercent(slider.value, false);
    });
    slider.addEventListener("change", () => {
      if (slider === els.miniVolume && isRadioDock()) return;
      setVolumePercent(slider.value, true);
    });
  });

  els.btnPlayAll.addEventListener("click", playAllPlaylist);
  els.btnClearPl.addEventListener("click", clearPlaylist);

  els.autoNextCheck.checked = state.autoNext;
  els.autoNextCheck.addEventListener("change", () => {
    state.autoNext = els.autoNextCheck.checked;
    state.updatedAt = Date.now();
    saveState(true);
  });

  function bindSeekSlider(slider) {
    if (!slider) return;
    slider.addEventListener("input", () => {
      isSeeking = true;
      const dur = Number.isFinite(els.audio?.duration) ? els.audio.duration : 0;
      const pct = Number(slider.value) / 100;
      const curText = formatSeconds(dur * pct);
      if (els.timeCurrent) els.timeCurrent.textContent = curText;
      if (els.miniTimeCurrent) els.miniTimeCurrent.textContent = curText;
      const pctStr = `${slider.value}%`;
      if (els.seekSlider) els.seekSlider.style.setProperty("--seek-pct", pctStr);
      if (els.miniSeek) els.miniSeek.style.setProperty("--seek-pct", pctStr);
      if (slider === els.seekSlider && els.miniSeek) els.miniSeek.value = slider.value;
      if (slider === els.miniSeek && els.seekSlider) els.seekSlider.value = slider.value;
    });
    slider.addEventListener("change", () => {
      const dur = Number.isFinite(els.audio?.duration) ? els.audio.duration : 0;
      if (dur > 0 && els.audio) {
        pendingSeekTime = null;
        const target = dur * (Number(slider.value) / 100);
        if (dur > 5 && target >= dur - 0.5 && currentEpisode?.id) {
          isSeeking = false;
          handleEpisodeCompleted(currentEpisode.id);
          return;
        }
        els.audio.currentTime = target;
        recordCurrentPosition({ notifyGist: true, immediate: false });
      }
      isSeeking = false;
    });
  }

  bindSeekSlider(els.seekSlider);
  bindSeekSlider(els.miniSeek);

  els.audio?.addEventListener("timeupdate", () => {
    if (isSeeking || !els.audio) return;
    const dur = Number.isFinite(els.audio.duration) ? els.audio.duration : 0;
    const cur = els.audio.currentTime || 0;
    if (pendingSeekTime === null) {
      syncSeekDisplays(cur, dur);
    }
    syncActiveTranscriptLine(cur, false);
    const now = Date.now();
    if (cur > 0 && now - lastLocalSaveMs >= 5000) {
      lastLocalSaveMs = now;
      const shouldSyncGist = now - lastGistSaveMs >= 60000;
      recordCurrentPosition({ notifyGist: shouldSyncGist });
    }
  });

  els.audio?.addEventListener("loadedmetadata", () => {
    if (!els.audio) return;
    els.audio.playbackRate = state.speed;
    applyPendingSeek();
    if (pendingSeekTime === null && Number.isFinite(els.audio.duration)) {
      syncSeekDisplays(els.audio.currentTime || 0, els.audio.duration);
      if (
        heroTranscriptExpanded ||
        (els.transcriptModal && !els.transcriptModal.classList.contains("hidden"))
      ) {
        renderActiveTranscriptViews();
      } else {
        syncActiveTranscriptLine(els.audio.currentTime || 0, true);
      }
    }
  });

  els.audio?.addEventListener("canplay", () => {
    if (els.audio) els.audio.playbackRate = state.speed;
    applyPendingSeek();
  });

  els.audio?.addEventListener("seeked", () => {
    syncActiveTranscriptLine(els.audio.currentTime || 0, true);
    if (suppressNextSeekedSync) {
      suppressNextSeekedSync = false;
      return;
    }
    recordCurrentPosition({ notifyGist: true, immediate: false });
  });

  function restorePodcastDock() {
    els.miniBar?.classList.remove("is-radio-mode");
    els.playerPill?.classList.remove("is-radio-mode");
    if (currentEpisode) updateHeroPlayerMeta(currentEpisode);
    else resetMiniPlayerMeta();
    applyVolumeUI();
    syncPlayButtonsUI();
  }

  window.addEventListener("dock-restore-podcast", restorePodcastDock);

  els.audio?.addEventListener("play", () => {
    if (isRadioDock()) {
      els.miniBar?.classList.remove("is-radio-mode");
      els.playerPill?.classList.remove("is-radio-mode");
      if (currentEpisode) updateHeroPlayerMeta(currentEpisode);
      else resetMiniPlayerMeta();
      applyVolumeUI();
      window.dispatchEvent(new CustomEvent("dock-podcast-activated"));
    }
    if (els.audio) els.audio.playbackRate = state.speed;
    if (currentEpisode && state.playlist[0]?.id !== currentEpisode.id) {
      pinEpisodeToTop(currentEpisode);
      state.updatedAt = Date.now();
      saveState(true);
      renderPlaylist();
    }
    syncPlayButtonsUI();
  });

  els.audio?.addEventListener("pause", () => {
    const nearEnd =
      els.audio.ended ||
      (Number.isFinite(els.audio.duration) &&
        els.audio.duration > 5 &&
        els.audio.currentTime >= els.audio.duration - 0.5);
    if (!nearEnd) {
      recordCurrentPosition({ notifyGist: true, immediate: false });
    }
    syncPlayButtonsUI();
    renderEpisodes();
    renderPlaylist();
  });

  els.audio?.addEventListener("ended", () => {
    if (currentEpisode?.id) {
      handleEpisodeCompleted(currentEpisode.id);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      recordCurrentPosition({ notifyGist: true, immediate: true, keepalive: true });
    }
  });

  window.addEventListener("pagehide", () => {
    recordCurrentPosition({ notifyGist: true, immediate: true, keepalive: true });
  });

  window.addEventListener("beforeunload", () => {
    recordCurrentPosition({ notifyGist: false });
  });

  els.triggerBtn.addEventListener("click", async () => {
    if (!isGitHubConnected()) {
      showToast("请先在右上角「GitHub 连接」中配置仓库与 Token", true);
      onOpenSettings?.();
      return;
    }
    els.triggerBtn.disabled = true;
    try {
      await triggerWorkflow("fetch-feeds.yml");
      els.refreshBanner.classList.remove("hidden", "warn", "err");
      els.refreshBanner.textContent = "已触发后台抓取最新播客与信息流，正在查询运行状态…";
      showToast("已触发抓取，约 30~60 秒后自动刷新列表");
      pollRefreshFeedsRun();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.triggerBtn.disabled = false;
    }
  });

  applySpeedUI();
  applyVolumeUI();
  restoreSavedEpisode();
  renderAll();

  function notifyAndPollRefresh(message = "已更新播客订阅，正在后台抓取最新单集…") {
    if (els.refreshBanner) {
      els.refreshBanner.classList.remove("hidden", "warn", "err");
      els.refreshBanner.textContent = message;
    }
    pollRefreshFeedsRun();
  }

  return {
    setFeedData,
    loadPrivatePodcasts,
    setActiveTab,
    getState,
    applyRemoteState,
    notifyAndPollRefresh,
    render: renderAll
  };
}
