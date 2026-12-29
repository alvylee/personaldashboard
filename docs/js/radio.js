const RADIO_STORAGE_KEY = "daily_hub_radio_v1";

export const RADIO_STATIONS = [
  {
    id: "nts-memory-lane",
    group: "mhc",
    emoji: "🌀",
    name: "迷幻复古 · NTS Memory Lane",
    shortName: "NTS 迷幻",
    desc: "60/70s 迷幻软摇滚、复古流行与迷雾和声，极具 Mild High Club 质感",
    tag: "MHC 同源 / 迷幻",
    keywords: "mild high club mhc skiptracing homage psych psychedelic retro",
    url: "https://stream-mixtape-geo.ntslive.net/mixtape6"
  },
  {
    id: "nts-poolside",
    group: "mhc",
    emoji: "🌴",
    name: "日落泳池 · NTS Poolside",
    shortName: "Poolside",
    desc: "微醺 Sophisti-pop、慵懒合成器与加州落日氛围",
    tag: "慵懒 / 迷幻流行",
    keywords: "mild high club mhc sunset poolside synth sophisti-pop",
    url: "https://stream-mixtape-geo.ntslive.net/mixtape4"
  },
  {
    id: "nts-expansions",
    group: "mhc",
    emoji: "🪐",
    name: "迷幻爵士 · NTS Expansions",
    shortName: "Expansions",
    desc: "Skiptracing 质感宇宙融合爵士与自由实验律动",
    tag: "迷幻爵士 / 融合",
    keywords: "mild high club mhc skiptracing jazz fusion cosmic",
    url: "https://stream-mixtape-geo.ntslive.net/mixtape3"
  },
  {
    id: "dkfm-dreampop",
    group: "mhc",
    emoji: "☁️",
    name: "卧室迷幻 · DKFM Dream Pop",
    shortName: "DKFM",
    desc: "24 小时 Dream Pop、盯鞋（Shoegaze）与卧室独立",
    tag: "梦幻 / 卧室独立",
    keywords: "mild high club mhc dream pop shoegaze bedroom indie",
    url: "https://kathy.torontocast.com:2005/stream"
  },
  {
    id: "nts-lowkey",
    group: "mhc",
    emoji: "📼",
    name: "慵懒低保真 · NTS Low Key",
    shortName: "Low Key",
    desc: "松弛 Lo-Fi 节奏与顺滑 R&B，适合放空与写字",
    tag: "Lo-Fi / 松弛",
    keywords: "mild high club mhc lofi lo-fi chill rnb",
    url: "https://stream-mixtape-geo.ntslive.net/mixtape2"
  },
  {
    id: "fip-paris",
    group: "fip",
    emoji: "🇫🇷",
    name: "FIP Paris · 巴黎精选",
    shortName: "FIP Paris",
    desc: "法国广播电台无广告主台 · 香颂、爵士与独立精选",
    tag: "香颂 / 爵士",
    url: "https://icecast.radiofrance.fr/fip-midfi.mp3"
  },
  {
    id: "fip-jazz",
    group: "fip",
    emoji: "🎷",
    name: "FIP Jazz · 午后爵士",
    shortName: "FIP Jazz",
    desc: "适合晨读全球日报与咖啡馆氛围的温暖爵士",
    tag: "爵士 / 读报",
    url: "https://icecast.radiofrance.fr/fipjazz-midfi.mp3"
  },
  {
    id: "fip-groove",
    group: "fip",
    emoji: "🪩",
    name: "FIP Groove · 律动放克",
    shortName: "FIP Groove",
    desc: "灵魂乐、R&B 与轻松律动的午后背景乐",
    tag: "灵魂 / 律动",
    url: "https://icecast.radiofrance.fr/fipgroove-midfi.mp3"
  },
  {
    id: "fip-electro",
    group: "fip",
    emoji: "✨",
    name: "FIP Electro · 电子氛围",
    shortName: "FIP Electro",
    desc: "专注写作、整理笔记与刷题的轻电音节奏",
    tag: "专注 / 电音",
    url: "https://icecast.radiofrance.fr/fipelectro-midfi.mp3"
  },
  {
    id: "rp-mellow",
    group: "focus",
    emoji: "🌿",
    name: "Radio Paradise · 轻柔民谣",
    shortName: "RP Mellow",
    desc: "零广告众筹名台 · 温暖民谣、原声吉他与舒缓摇滚",
    tag: "民谣 / 舒缓",
    url: "https://stream.radioparadise.com/mellow-128"
  },
  {
    id: "nightride-chill",
    group: "focus",
    emoji: "🌙",
    name: "Nightride · 深夜微醺",
    shortName: "Chillsynth",
    desc: "无广告 Chillsynth 夜晚专注与放松氛围音乐",
    tag: "深夜 / 氛围",
    url: "https://stream.nightride.fm/chillsynth.mp3"
  },
  {
    id: "kexp-indie",
    group: "focus",
    emoji: "🎸",
    name: "KEXP 90.3 · 西雅图独立",
    shortName: "KEXP 90.3",
    desc: "非营利独立音乐名台 · 宝藏新歌与现场录音",
    tag: "独立 / 摇滚",
    url: "https://kexp-mp3-128.streamguys1.com/kexp128.mp3"
  }
];

const QUICK_STATION_IDS = ["nts-memory-lane", "nts-poolside", "nts-expansions", "fip-jazz"];

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtSleepCountdown(remainingMs) {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function createRadioModule({ showToast }) {
  const audio = document.getElementById("radio-audio");
  const miniBar = document.getElementById("podcast-player-bar");
  const playerPill = document.getElementById("podcast-player-pill");
  const miniCover = document.getElementById("mini-cover");
  const miniShow = document.getElementById("player-show");
  const miniTitle = document.getElementById("player-title");
  const pillCover = document.getElementById("pill-cover");
  const pillLabel = document.getElementById("pill-label");
  const miniPlayPause = document.getElementById("btn-mini-playpause");
  const miniPrev = document.getElementById("btn-mini-prev");
  const miniNext = document.getElementById("btn-mini-next");
  const miniClose = document.getElementById("btn-player-close");
  const pillPlayPause = document.getElementById("btn-pill-playpause");
  const btnMiniRadio = document.getElementById("btn-mini-radio");
  const btnBackPod = document.getElementById("btn-mini-back-pod");
  const btnPillExpand = document.getElementById("btn-pill-expand");
  const miniRadioRow = document.getElementById("mini-radio-row");
  const miniVolume = document.getElementById("mini-volume");
  const miniVolumeVal = document.getElementById("mini-volume-val");
  const btnMiniMuteToggle = document.getElementById("btn-mini-mute-toggle");
  const popover = document.getElementById("radio-popover");

  let prefs = loadPrefs();
  let isBuffering = false;
  let groupFilter = "all"; // "all" | "mhc" | "fip" | "focus"
  let sleepMinutes = 0;
  let sleepEndMs = 0;
  let sleepTickId = null;

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(RADIO_STORAGE_KEY);
      if (!raw) return { stationId: "nts-memory-lane", volume: 0.7 };
      const parsed = JSON.parse(raw);
      const validId = RADIO_STATIONS.some((s) => s.id === parsed.stationId)
        ? parsed.stationId
        : "nts-memory-lane";
      const vol = Number(parsed.volume);
      return {
        stationId: validId,
        volume: Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 0.7
      };
    } catch {
      return { stationId: "nts-memory-lane", volume: 0.7 };
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(RADIO_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
  }

  function isRadioDock() {
    return Boolean(miniBar?.classList.contains("is-radio-mode"));
  }

  function getCurrentStation() {
    return RADIO_STATIONS.find((s) => s.id === prefs.stationId) || RADIO_STATIONS[0];
  }

  function updateMediaSession(st) {
    if (!("mediaSession" in navigator) || !st) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: st.name,
        artist: "无广告精选音乐电台 · LIVE",
        album: "每日入口",
        artwork: [{ src: "./icons/icon-192.png", sizes: "192x192", type: "image/png" }]
      });
      navigator.mediaSession.setActionHandler("play", () => playCurrentStation());
      navigator.mediaSession.setActionHandler("pause", () => stopStream());
      navigator.mediaSession.setActionHandler("previoustrack", () => stepStation(-1));
      navigator.mediaSession.setActionHandler("nexttrack", () => stepStation(1));
    } catch {
      // ignore unsupported MediaSession handlers
    }
  }

  function pauseOtherAudio() {
    const podAudio = document.getElementById("podcast-audio");
    const frAudio = document.getElementById("fr-listen-audio");
    if (podAudio && !podAudio.paused) podAudio.pause();
    if (frAudio && !frAudio.paused) frAudio.pause();
  }

  function clearSleepTimer() {
    sleepMinutes = 0;
    sleepEndMs = 0;
    if (sleepTickId) {
      clearInterval(sleepTickId);
      sleepTickId = null;
    }
  }

  function setSleepTimer(minutes) {
    clearSleepTimer();
    const mins = Number(minutes) || 0;
    if (mins <= 0) {
      syncRadioDockUI();
      renderPopover();
      return;
    }
    sleepMinutes = mins;
    sleepEndMs = Date.now() + mins * 60000;
    sleepTickId = setInterval(() => {
      const rem = sleepEndMs - Date.now();
      if (rem <= 0) {
        clearSleepTimer();
        stopStream();
        showToast?.("⏱ 睡眠定时结束，已自动暂停音乐电台");
        return;
      }
      const txt = `${fmtSleepCountdown(rem)} 后停止`;
      const cdEl = document.getElementById("radio-sleep-countdown");
      const miniCdEl = document.getElementById("mini-radio-sleep-cd");
      if (cdEl) cdEl.textContent = txt;
      if (miniCdEl) miniCdEl.textContent = `⏱ ${fmtSleepCountdown(rem)}`;
    }, 1000);
    syncRadioDockUI();
    renderPopover();
    showToast?.(`⏱ 音乐电台将在 ${mins} 分钟后自动停止`);
  }

  function syncPlayButtons() {
    if (!isRadioDock()) return;
    const playing = Boolean(audio && !audio.paused);
    if (miniPlayPause) {
      miniPlayPause.innerHTML = playing
        ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.2" height="14" rx="1.4"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.4"/></svg>`
        : `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>`;
      miniPlayPause.title = playing ? "暂停电台" : "播放电台";
      miniPlayPause.classList.toggle("is-playing", playing);
    }
    if (pillPlayPause) {
      pillPlayPause.innerHTML = playing
        ? `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.2" height="14" rx="1.4"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.4"/></svg>`
        : `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>`;
    }
    playerPill?.classList.toggle("is-playing", playing);
  }

  function syncRadioDockUI() {
    if (!isRadioDock()) {
      if (btnMiniRadio) btnMiniRadio.textContent = "📻 电台";
      return;
    }
    const st = getCurrentStation();
    const playing = Boolean(audio && !audio.paused);
    if (btnMiniRadio) btnMiniRadio.textContent = "📻 选台";
    if (miniCover) {
      miniCover.innerHTML = `<div class="pod-cover-fallback pod-cover-mini radio-dock-cover">${st.emoji}</div>`;
    }
    if (miniShow) {
      miniShow.textContent = isBuffering ? "⏳ 连接中" : playing ? "🔴 LIVE" : "📻 电台";
    }
    if (miniTitle) {
      miniTitle.textContent = st.name;
    }
    if (pillCover) {
      pillCover.innerHTML = `<div class="pod-cover-fallback pod-cover-pill">${st.emoji}</div>`;
    }
    if (pillLabel) {
      pillLabel.textContent = st.shortName;
    }
    const volPct = Math.round(prefs.volume * 100);
    if (miniVolume) {
      miniVolume.value = String(volPct);
      miniVolume.style.setProperty("--vol-pct", `${volPct}%`);
    }
    if (miniVolumeVal) miniVolumeVal.textContent = `${volPct}%`;
    syncPlayButtons();

    if (miniRadioRow) {
      const remMs = sleepEndMs > Date.now() ? sleepEndMs - Date.now() : 0;
      const quickChips = QUICK_STATION_IDS.map((id) => RADIO_STATIONS.find((s) => s.id === id))
        .filter(Boolean)
        .map(
          (s) =>
            `<button type="button" class="mini-radio-chip ${s.id === st.id ? "active" : ""}" data-radio-station="${escapeHtml(s.id)}">${s.emoji} ${escapeHtml(s.shortName)}</button>`
        )
        .join("");
      miniRadioRow.innerHTML = `
        <div class="mini-radio-chips">${quickChips}</div>
        <div class="mini-radio-right">
          ${remMs > 0 ? `<span id="mini-radio-sleep-cd" class="radio-sleep-cd">⏱ ${fmtSleepCountdown(remMs)}</span>` : ""}
          <button type="button" class="mini-radio-more-btn" data-radio-open-pop="1">全部 ${RADIO_STATIONS.length} 台 ▴</button>
        </div>
      `;
    }
  }

  function renderPopover() {
    if (!popover || popover.classList.contains("hidden")) return;
    const st = getCurrentStation();
    const isPlaying = Boolean(audio && !audio.paused);
    const remMs = sleepEndMs > Date.now() ? sleepEndMs - Date.now() : 0;

    const groupChipsHtml = [
      { id: "all", label: `全部 (${RADIO_STATIONS.length})` },
      { id: "mhc", label: `🌀 Mild High Club 同好 (${RADIO_STATIONS.filter((s) => s.group === "mhc").length})` },
      { id: "fip", label: `🇫🇷 法国 FIP (${RADIO_STATIONS.filter((s) => s.group === "fip").length})` },
      { id: "focus", label: `✨ 专注 / 独立 (${RADIO_STATIONS.filter((s) => s.group === "focus").length})` }
    ]
      .map(
        (g) =>
          `<button type="button" class="chip ${groupFilter === g.id ? "active" : ""}" data-radio-group="${g.id}">${g.label}</button>`
      )
      .join("");

    const sleepBtns = [0, 15, 30, 60]
      .map(
        (m) =>
          `<button type="button" class="chip ${sleepMinutes === m ? "active" : ""}" data-radio-sleep="${m}">${m === 0 ? "不定时" : `${m}m`}</button>`
      )
      .join("");

    const filteredStations =
      groupFilter === "all"
        ? RADIO_STATIONS
        : RADIO_STATIONS.filter((s) => s.group === groupFilter);

    const stationsHtml = filteredStations
      .map((s) => {
        const active = s.id === st.id;
        const eq =
          active && isPlaying
            ? `<span class="radio-eq" aria-hidden="true"><i></i><i></i><i></i></span>`
            : "";
        return `
          <button type="button" class="radio-station-btn ${active ? "active" : ""}" data-radio-station="${escapeHtml(s.id)}">
            <div class="radio-station-top">
              <span class="radio-station-emoji">${s.emoji}</span>
              <span class="radio-station-tag">${escapeHtml(s.tag)}</span>
              ${eq}
            </div>
            <strong class="radio-station-name">${escapeHtml(s.name)}</strong>
            <span class="radio-station-desc">${escapeHtml(s.desc)}</span>
          </button>
        `;
      })
      .join("");

    popover.innerHTML = `
      <div class="radio-pop-head">
        <div>
          <strong>📻 精选无广告音乐电台</strong>
          <span class="muted-text"> · LIVE 免费完整播放 · 与播客/法语听力自动互斥</span>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-radio-pop-close">✕</button>
      </div>
      <div class="radio-pop-toolbar">
        <div class="chip-group">${groupChipsHtml}</div>
        <div class="radio-sleep-group">
          <span class="muted-text" style="font-size:0.74rem;">定时</span>
          ${sleepBtns}
          ${remMs > 0 ? `<span id="radio-sleep-countdown" class="radio-sleep-cd">${fmtSleepCountdown(remMs)} 后停止</span>` : ""}
        </div>
      </div>
      <div class="radio-station-grid">${stationsHtml}</div>
    `;
  }

  function closePopover() {
    popover?.classList.add("hidden");
  }

  function togglePopover() {
    if (!popover) return;
    const willOpen = popover.classList.contains("hidden");
    popover.classList.toggle("hidden", !willOpen);
    if (willOpen) renderPopover();
  }

  function enterRadioMode({ openPopover = false, uncollapse = false } = {}) {
    miniBar?.classList.add("is-radio-mode");
    playerPill?.classList.add("is-radio-mode");
    if (uncollapse && miniBar?.classList.contains("is-collapsed")) {
      btnPillExpand?.click();
    }
    syncRadioDockUI();
    if (openPopover) {
      popover?.classList.remove("hidden");
      renderPopover();
    }
  }

  function exitRadioMode() {
    closePopover();
    clearSleepTimer();
    if (audio && (!audio.paused || isBuffering)) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    isBuffering = false;
    miniBar?.classList.remove("is-radio-mode");
    playerPill?.classList.remove("is-radio-mode");
    if (btnMiniRadio) btnMiniRadio.textContent = "📻 电台";
    window.dispatchEvent(new CustomEvent("dock-restore-podcast"));
  }

  function stopStream() {
    if (!audio) return;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    isBuffering = false;
    syncRadioDockUI();
    renderPopover();
  }

  function playCurrentStation() {
    if (!audio) return;
    const st = getCurrentStation();
    pauseOtherAudio();
    enterRadioMode({ openPopover: false, uncollapse: false });
    isBuffering = true;
    audio.volume = prefs.volume;
    audio.src = st.url;
    audio.load();
    syncRadioDockUI();
    renderPopover();
    audio
      .play()
      .then(() => {
        isBuffering = false;
        updateMediaSession(st);
        syncRadioDockUI();
        renderPopover();
      })
      .catch(() => {
        isBuffering = false;
        syncRadioDockUI();
        renderPopover();
        showToast?.(`电台「${st.shortName}」暂时无法连接，可切换其他频道`, true);
      });
  }

  function playStationById(stationId) {
    const target = RADIO_STATIONS.find((s) => s.id === stationId);
    if (!target) return;
    prefs.stationId = target.id;
    savePrefs();
    enterRadioMode({ openPopover: false, uncollapse: true });
    playCurrentStation();
  }

  function togglePlay() {
    if (!audio) return;
    if (!audio.paused || isBuffering) stopStream();
    else playCurrentStation();
  }

  function stepStation(delta) {
    const idx = RADIO_STATIONS.findIndex((s) => s.id === prefs.stationId);
    const nextIdx = (idx + delta + RADIO_STATIONS.length) % RADIO_STATIONS.length;
    prefs.stationId = RADIO_STATIONS[nextIdx].id;
    savePrefs();
    playCurrentStation();
  }

  function render() {
    syncRadioDockUI();
  }

  // Dock button bindings
  btnMiniRadio?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!isRadioDock()) {
      enterRadioMode({ openPopover: true, uncollapse: true });
    } else {
      togglePopover();
    }
  });

  btnBackPod?.addEventListener("click", exitRadioMode);

  miniPlayPause?.addEventListener("click", () => {
    if (isRadioDock()) togglePlay();
  });
  pillPlayPause?.addEventListener("click", (e) => {
    if (!isRadioDock()) return;
    e.stopPropagation();
    togglePlay();
  });
  miniPrev?.addEventListener("click", () => {
    if (isRadioDock()) stepStation(-1);
  });
  miniNext?.addEventListener("click", () => {
    if (isRadioDock()) stepStation(1);
  });
  miniClose?.addEventListener("click", () => {
    if (isRadioDock()) stopStream();
  });
  miniTitle?.addEventListener("click", () => {
    if (isRadioDock()) togglePopover();
  });

  miniRadioRow?.addEventListener("click", (e) => {
    if (e.target.closest("[data-radio-open-pop]")) {
      togglePopover();
      return;
    }
    const chip = e.target.closest("[data-radio-station]");
    if (chip) {
      const id = chip.dataset.radioStation;
      if (id === prefs.stationId && audio && !audio.paused) stopStream();
      else playStationById(id);
    }
  });

  miniVolume?.addEventListener("input", () => {
    if (!isRadioDock()) return;
    const pct = Number(miniVolume.value);
    prefs.volume = Math.max(0, Math.min(1, pct / 100));
    if (audio) audio.volume = prefs.volume;
    if (miniVolumeVal) miniVolumeVal.textContent = `${pct}%`;
    miniVolume.style.setProperty("--vol-pct", `${pct}%`);
    savePrefs();
  });

  btnMiniMuteToggle?.addEventListener("click", () => {
    if (!isRadioDock() || !audio) return;
    audio.muted = !audio.muted;
  });

  popover?.addEventListener("click", (e) => {
    if (e.target.closest("#btn-radio-pop-close")) {
      closePopover();
      return;
    }
    const groupBtn = e.target.closest("[data-radio-group]");
    if (groupBtn) {
      groupFilter = groupBtn.dataset.radioGroup || "all";
      renderPopover();
      return;
    }
    const sleepBtn = e.target.closest("[data-radio-sleep]");
    if (sleepBtn) {
      setSleepTimer(Number(sleepBtn.dataset.radioSleep));
      return;
    }
    const stBtn = e.target.closest("[data-radio-station]");
    if (stBtn) {
      const id = stBtn.dataset.radioStation;
      if (id === prefs.stationId && audio && !audio.paused) stopStream();
      else playStationById(id);
    }
  });

  document.addEventListener("click", (e) => {
    if (
      popover &&
      !popover.classList.contains("hidden") &&
      !popover.contains(e.target) &&
      !miniBar?.contains(e.target)
    ) {
      closePopover();
    }
  });

  // 3-way mutual exclusion with Podcast & French Listening
  window.addEventListener("dock-podcast-activated", () => {
    closePopover();
    clearSleepTimer();
    if (audio && (!audio.paused || isBuffering)) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    isBuffering = false;
    if (btnMiniRadio) btnMiniRadio.textContent = "📻 电台";
  });

  document.getElementById("fr-listen-audio")?.addEventListener("play", () => {
    if (audio && (!audio.paused || isBuffering)) stopStream();
  });

  audio?.addEventListener("playing", () => {
    isBuffering = false;
    syncRadioDockUI();
    renderPopover();
  });
  audio?.addEventListener("waiting", () => {
    isBuffering = true;
    syncRadioDockUI();
  });
  audio?.addEventListener("pause", () => {
    isBuffering = false;
    syncRadioDockUI();
    renderPopover();
  });

  return {
    render,
    toggleDrawer: () => enterRadioMode({ openPopover: true, uncollapse: true }),
    playStationById,
    togglePlay,
    getStations: () => RADIO_STATIONS
  };
}
