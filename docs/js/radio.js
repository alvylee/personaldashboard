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
  const pill = document.getElementById("pill-radio");
  const drawer = document.getElementById("radio-drawer");

  let prefs = loadPrefs();
  let isBuffering = false;
  let groupFilter = "all"; // "all" | "mhc" | "fip" | "focus"
  let sleepMinutes = 0;
  let sleepEndMs = 0;
  let sleepTickId = null;

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(RADIO_STORAGE_KEY);
      if (!raw) return { stationId: "fip-jazz", volume: 0.7 };
      const parsed = JSON.parse(raw);
      const validId = RADIO_STATIONS.some((s) => s.id === parsed.stationId)
        ? parsed.stationId
        : "fip-jazz";
      const vol = Number(parsed.volume);
      return {
        stationId: validId,
        volume: Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 0.7
      };
    } catch {
      return { stationId: "fip-jazz", volume: 0.7 };
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(RADIO_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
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

  function updatePill() {
    if (!pill) return;
    const st = getCurrentStation();
    const isPlaying = Boolean(audio && !audio.paused);
    pill.classList.toggle("is-playing", isPlaying);
    if (isBuffering) {
      pill.textContent = `⏳ ${st.shortName} · 连接中`;
    } else if (isPlaying) {
      pill.textContent = `🎵 ${st.shortName} · 播放中`;
    } else {
      pill.textContent = "📻 音乐电台";
    }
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
      renderDrawer();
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
      const cdEl = document.getElementById("radio-sleep-countdown");
      if (cdEl) cdEl.textContent = `${fmtSleepCountdown(rem)} 后停止`;
    }, 1000);
    renderDrawer();
    showToast?.(`⏱ 音乐电台将在 ${mins} 分钟后自动停止`);
  }

  function stopStream() {
    if (!audio) return;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    isBuffering = false;
    updatePill();
    renderDrawer();
  }

  function playCurrentStation() {
    if (!audio) return;
    const st = getCurrentStation();
    pauseOtherAudio();
    isBuffering = true;
    audio.volume = prefs.volume;
    audio.src = st.url;
    audio.load();
    updatePill();
    renderDrawer();
    audio
      .play()
      .then(() => {
        isBuffering = false;
        updateMediaSession(st);
        updatePill();
        renderDrawer();
      })
      .catch(() => {
        isBuffering = false;
        updatePill();
        renderDrawer();
        showToast?.(`电台「${st.shortName}」暂时无法连接，可切换其他频道`, true);
      });
  }

  function playStationById(stationId) {
    const target = RADIO_STATIONS.find((s) => s.id === stationId);
    if (!target) return;
    prefs.stationId = target.id;
    savePrefs();
    drawer?.classList.remove("hidden");
    playCurrentStation();
  }

  function togglePlay() {
    if (!audio) return;
    if (!audio.paused || isBuffering) {
      stopStream();
    } else {
      playCurrentStation();
    }
  }

  function stepStation(delta) {
    const idx = RADIO_STATIONS.findIndex((s) => s.id === prefs.stationId);
    const nextIdx = (idx + delta + RADIO_STATIONS.length) % RADIO_STATIONS.length;
    prefs.stationId = RADIO_STATIONS[nextIdx].id;
    savePrefs();
    playCurrentStation();
  }

  function toggleDrawer() {
    if (!drawer) return;
    const willOpen = drawer.classList.contains("hidden");
    drawer.classList.toggle("hidden", !willOpen);
    pill?.classList.toggle("is-open", willOpen);
    if (willOpen) {
      renderDrawer();
      drawer.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function renderDrawer() {
    if (!drawer || drawer.classList.contains("hidden")) return;
    const st = getCurrentStation();
    const isPlaying = Boolean(audio && !audio.paused);
    const volPct = Math.round(prefs.volume * 100);
    const remMs = sleepEndMs > Date.now() ? sleepEndMs - Date.now() : 0;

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

    const stationsHtml = filteredStations.map((s) => {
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
    }).join("");

    drawer.innerHTML = `
      <div class="card-header" style="margin-bottom:10px;">
        <div>
          <h2>📻 精选无广告音乐电台</h2>
          <p class="muted-text">LIVE · 免费完整播放 · 切页不中断 · 与播客/法语听力自动互斥</p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-radio-close">▴ 收起</button>
      </div>

      <div class="radio-now-bar">
        <div class="radio-now-info">
          <span class="radio-now-emoji">${st.emoji}</span>
          <div class="radio-now-text">
            <strong>${escapeHtml(st.name)}</strong>
            <span class="muted-text">${isBuffering ? "正在连接实时音频流…" : isPlaying ? "正在实时播放 · 零广告" : escapeHtml(st.desc)}</span>
          </div>
        </div>

        <div class="radio-controls-row">
          <div class="radio-transport">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-radio-prev" title="上一个电台">⏮</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-radio-toggle">${isBuffering ? "连接中…" : isPlaying ? "⏸ 暂停" : "▶ 播放"}</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-radio-next" title="下一个电台">⏭</button>
          </div>

          <div class="radio-vol-wrap" aria-label="电台音量">
            <span class="muted-text" style="font-size:0.78rem;">🔊</span>
            <input id="radio-volume" class="volume-slider" type="range" min="0" max="100" value="${volPct}" aria-label="电台音量" />
            <span id="radio-volume-val" class="volume-val">${volPct}%</span>
          </div>

          <div class="radio-sleep-group">
            <span class="muted-text" style="font-size:0.76rem;">定时</span>
            ${sleepBtns}
            ${remMs > 0 ? `<span id="radio-sleep-countdown" class="radio-sleep-cd">${fmtSleepCountdown(remMs)} 后停止</span>` : ""}
          </div>
        </div>
      </div>

      <div class="chip-group" style="margin-bottom:10px;">${groupChipsHtml}</div>
      <div class="radio-station-grid">${stationsHtml}</div>
    `;
  }

  function render() {
    updatePill();
    renderDrawer();
  }

  pill?.addEventListener("click", toggleDrawer);

  drawer?.addEventListener("click", (e) => {
    if (e.target.closest("#btn-radio-close")) {
      drawer.classList.add("hidden");
      pill?.classList.remove("is-open");
      return;
    }
    if (e.target.closest("#btn-radio-toggle")) {
      togglePlay();
      return;
    }
    if (e.target.closest("#btn-radio-prev")) {
      stepStation(-1);
      return;
    }
    if (e.target.closest("#btn-radio-next")) {
      stepStation(1);
      return;
    }
    const groupBtn = e.target.closest("[data-radio-group]");
    if (groupBtn) {
      groupFilter = groupBtn.dataset.radioGroup || "all";
      renderDrawer();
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
      if (id === prefs.stationId && audio && !audio.paused) {
        stopStream();
      } else {
        playStationById(id);
      }
    }
  });

  drawer?.addEventListener("input", (e) => {
    if (e.target.id === "radio-volume") {
      const pct = Number(e.target.value);
      prefs.volume = Math.max(0, Math.min(1, pct / 100));
      if (audio) audio.volume = prefs.volume;
      const valEl = document.getElementById("radio-volume-val");
      if (valEl) valEl.textContent = `${pct}%`;
      savePrefs();
    }
  });

  // 3-way mutual exclusion with Podcast & French Listening
  document.getElementById("podcast-audio")?.addEventListener("play", () => {
    if (audio && (!audio.paused || isBuffering)) stopStream();
  });
  document.getElementById("fr-listen-audio")?.addEventListener("play", () => {
    if (audio && (!audio.paused || isBuffering)) stopStream();
  });

  audio?.addEventListener("playing", () => {
    isBuffering = false;
    updatePill();
    renderDrawer();
  });
  audio?.addEventListener("waiting", () => {
    isBuffering = true;
    updatePill();
  });
  audio?.addEventListener("pause", () => {
    isBuffering = false;
    updatePill();
    renderDrawer();
  });

  return {
    render,
    toggleDrawer,
    playStationById,
    togglePlay,
    getStations: () => RADIO_STATIONS
  };
}
