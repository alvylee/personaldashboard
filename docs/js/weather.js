import { isGitHubConnected } from "./github_api.js?v=41";
import { DRAG_HANDLE_SVG, enableDragSort } from "./drag_sort.js?v=41";

const WEATHER_CITIES_KEY = "daily_hub_weather_cities_v1";
const WEATHER_CACHE_KEY = "daily_hub_weather_cache_v1";
const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizeCity(raw) {
  if (!raw || typeof raw !== "object") return null;
  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  const name = String(raw.name || "").trim();
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const id = String(raw.id || `c_${Math.round(lat * 1000)}_${Math.round(lon * 1000)}`);
  return {
    id,
    name,
    admin1: String(raw.admin1 || "").trim(),
    country: String(raw.country || "").trim(),
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4))
  };
}

function decodeWeatherCode(code) {
  const n = Number(code);
  if (n === 0) return { icon: "☀️", label: "晴朗" };
  if (n === 1) return { icon: "🌤️", label: "大部晴朗" };
  if (n === 2) return { icon: "⛅", label: "多云" };
  if (n === 3) return { icon: "☁️", label: "阴天" };
  if (n === 45 || n === 48) return { icon: "🌫️", label: "有雾" };
  if ([51, 53, 55, 56, 57].includes(n)) return { icon: "🌦️", label: "毛毛雨" };
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(n)) return { icon: "🌧️", label: "有雨" };
  if ([71, 73, 75, 77, 85, 86].includes(n)) return { icon: "🌨️", label: "降雪" };
  if ([95, 96, 99].includes(n)) return { icon: "⛈️", label: "雷阵雨" };
  return { icon: "🌡️", label: "多云" };
}

function classifyAqi(rawAqi) {
  const aqi = Number(rawAqi);
  if (!Number.isFinite(aqi)) {
    return { value: "-", level: "未知", cls: "aqi-moderate", advice: "暂无空气质量监测数据" };
  }
  const rounded = Math.round(aqi);
  if (rounded <= 50) {
    return { value: rounded, level: "优", cls: "aqi-good", advice: "空气清新，适合户外活动" };
  }
  if (rounded <= 100) {
    return { value: rounded, level: "良", cls: "aqi-moderate", advice: "空气质量良好，可正常出行" };
  }
  if (rounded <= 150) {
    return { value: rounded, level: "轻度污染", cls: "aqi-sensitive", advice: "敏感人群减少长时间剧烈户外运动" };
  }
  if (rounded <= 200) {
    return { value: rounded, level: "中度污染", cls: "aqi-unhealthy", advice: "建议减少户外停留，出门注意防护" };
  }
  return { value: rounded, level: "重度污染", cls: "aqi-hazardous", advice: "尽量避免户外活动，注意关闭门窗" };
}

function formatNum(val, digits = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "-";
  return digits > 0 ? n.toFixed(digits) : String(Math.round(n));
}

function formatClockHm(isoOrHm) {
  if (!isoOrHm) return "-";
  const str = String(isoOrHm);
  const idx = str.indexOf("T");
  if (idx >= 0) return str.slice(idx + 1, idx + 6);
  return str.slice(0, 5);
}

function formatForecastDay(dateStr, idx) {
  if (idx === 0) return "今天";
  if (idx === 1) return "明天";
  try {
    const dt = new Date(`${dateStr}T12:00:00+08:00`);
    const mm = String(dt.getMonth() + 1).padStart(2, "0");
    const dd = String(dt.getDate()).padStart(2, "0");
    return `${mm}-${dd} ${WEEKDAYS[dt.getDay()]}`;
  } catch {
    return dateStr;
  }
}

export function createWeatherModule({ showToast, onStateChange, onOpenSettings }) {
  let state = loadLocalState();
  let cityWeatherList = [];
  let selectedCityId = "";
  let lastError = "";
  let updatedAtMs = 0;
  let searchResults = [];

  const els = {
    updatedMeta: document.getElementById("weather-updated-meta"),
    manageBtn: document.getElementById("btn-manage-weather"),
    refreshBtn: document.getElementById("btn-refresh-weather"),
    citiesGrid: document.getElementById("weather-cities-grid"),
    detailPanel: document.getElementById("weather-detail-panel"),
    mgrModal: document.getElementById("weather-manager-modal"),
    mgrClose: document.getElementById("btn-close-weather-mgr"),
    mgrDoneClose: document.getElementById("btn-weather-mgr-close"),
    mgrSearchInput: document.getElementById("weather-mgr-search-input"),
    mgrSearchBtn: document.getElementById("btn-weather-mgr-search"),
    mgrResultsBox: document.getElementById("weather-mgr-search-results"),
    mgrSubCount: document.getElementById("weather-mgr-sub-count"),
    mgrSubList: document.getElementById("weather-mgr-sub-list")
  };

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(WEATHER_CITIES_KEY);
      if (!raw) return { cities: [], updatedAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        cities: Array.isArray(parsed.cities) ? parsed.cities.map(sanitizeCity).filter(Boolean) : [],
        updatedAt: Number(parsed.updatedAt || 0)
      };
    } catch {
      return { cities: [], updatedAt: 0 };
    }
  }

  function saveLocalState() {
    try {
      localStorage.setItem(WEATHER_CITIES_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage errors
    }
  }

  function getCitiesSignature(cities = state.cities) {
    return cities.map((c) => `${c.id}:${c.lat},${c.lon}`).join("|");
  }

  function readCache() {
    try {
      const raw = localStorage.getItem(WEATHER_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        parsed.signature === getCitiesSignature() &&
        Array.isArray(parsed.weather) &&
        Date.now() - Number(parsed.updatedAtMs || 0) < WEATHER_CACHE_TTL_MS
      ) {
        return parsed;
      }
    } catch {
      // Ignore cache error
    }
    return null;
  }

  function writeCache(weather, ts) {
    try {
      localStorage.setItem(
        WEATHER_CACHE_KEY,
        JSON.stringify({
          signature: getCitiesSignature(),
          weather,
          updatedAtMs: ts
        })
      );
    } catch {
      // Ignore storage errors
    }
  }

  function clearWeatherCache() {
    try {
      localStorage.removeItem(WEATHER_CACHE_KEY);
    } catch {
      // Ignore
    }
  }

  function getState() {
    return {
      cities: state.cities.map((c) => ({ ...c })),
      updatedAt: state.updatedAt || 0
    };
  }

  function applyRemoteState(remote) {
    if (!remote || typeof remote !== "object") return;
    if (Number(remote.updatedAt || 0) <= Number(state.updatedAt || 0)) return;
    state = {
      cities: Array.isArray(remote.cities) ? remote.cities.map(sanitizeCity).filter(Boolean) : [],
      updatedAt: Number(remote.updatedAt || Date.now())
    };
    saveLocalState();
    if (selectedCityId && !state.cities.some((c) => c.id === selectedCityId)) {
      selectedCityId = "";
    }
    renderModalSubscriptions();
    load(false);
  }

  function renderDetailPanel() {
    if (!els.detailPanel) return;
    const city = cityWeatherList.find((c) => c.id === selectedCityId);
    if (!city || !isGitHubConnected()) {
      els.detailPanel.classList.add("hidden");
      els.detailPanel.innerHTML = "";
      return;
    }

    const cur = city.current || {};
    const aqi = city.aqi || {};
    const daily = city.daily || {};
    const cond = decodeWeatherCode(cur.weather_code);
    const aqiMeta = classifyAqi(aqi.us_aqi);

    const times = Array.isArray(daily.time) ? daily.time : [];
    const mins = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min : [];
    const maxs = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max : [];
    const codes = Array.isArray(daily.weather_code) ? daily.weather_code : [];
    const pops = Array.isArray(daily.precipitation_probability_max)
      ? daily.precipitation_probability_max
      : [];

    const validNums = [...mins, ...maxs].map(Number).filter(Number.isFinite);
    const weekMin = validNums.length ? Math.min(...validNums) : 0;
    const weekMax = validNums.length ? Math.max(...validNums) : 30;
    const span = Math.max(1, weekMax - weekMin);

    const todayPop = pops[0] !== undefined ? `${formatNum(pops[0])}%` : "-";
    const todayUv = daily.uv_index_max?.[0] !== undefined ? formatNum(daily.uv_index_max[0], 1) : "-";
    const sunrise = formatClockHm(daily.sunrise?.[0]);
    const sunset = formatClockHm(daily.sunset?.[0]);

    const forecastRowsHtml = times
      .map((dateStr, idx) => {
        const dCond = decodeWeatherCode(codes[idx]);
        const lo = Number(mins[idx]);
        const hi = Number(maxs[idx]);
        const leftPct = Number.isFinite(lo) ? ((lo - weekMin) / span) * 100 : 0;
        const widthPct =
          Number.isFinite(lo) && Number.isFinite(hi) ? Math.max(8, ((hi - lo) / span) * 100) : 20;
        const popVal = Number(pops[idx]);
        const popHtml =
          Number.isFinite(popVal) && popVal > 0
            ? `<span class="weather-pop">💧${Math.round(popVal)}%</span>`
            : `<span class="weather-pop"></span>`;

        return `
          <div class="weather-forecast-row">
            <span class="wf-day">${escapeHtml(formatForecastDay(dateStr, idx))}</span>
            <span class="wf-cond">${dCond.icon} ${escapeHtml(dCond.label)}</span>
            ${popHtml}
            <span class="wf-temp-lo">${formatNum(lo)}°</span>
            <div class="weather-temp-track">
              <div class="weather-temp-bar" style="left:${leftPct.toFixed(1)}%;width:${widthPct.toFixed(1)}%;"></div>
            </div>
            <span class="wf-temp-hi">${formatNum(hi)}°</span>
          </div>
        `;
      })
      .join("");

    els.detailPanel.classList.remove("hidden");
    els.detailPanel.innerHTML = `
      <div class="weather-detail-head">
        <div>
          <strong>${escapeHtml(city.name)} · 实时详情与未来 7 天预报</strong>
          <p class="muted-text" style="font-size:0.8rem;margin:2px 0 0;">${cond.icon} ${escapeHtml(cond.label)} · 体感 ${formatNum(cur.apparent_temperature, 1)}°C · ${escapeHtml(aqiMeta.advice)}</p>
        </div>
        <button id="btn-close-weather-detail" class="btn btn-ghost btn-sm" type="button">收起 ▲</button>
      </div>

      <div class="weather-detail-cols">
        <div class="weather-detail-box">
          <h3>常规气象详情</h3>
          <div class="weather-metrics-grid">
            <div class="weather-metric"><span>体感温度</span><strong>${formatNum(cur.apparent_temperature, 1)}°C</strong></div>
            <div class="weather-metric"><span>相对湿度</span><strong>${formatNum(cur.relative_humidity_2m)}%</strong></div>
            <div class="weather-metric"><span>风速</span><strong>${formatNum(cur.wind_speed_10m, 1)} km/h</strong></div>
            <div class="weather-metric"><span>今日降水概率</span><strong>${todayPop}</strong></div>
            <div class="weather-metric"><span>最大紫外线</span><strong>UV ${todayUv}</strong></div>
            <div class="weather-metric"><span>日出 / 日落</span><strong>${sunrise} / ${sunset}</strong></div>
          </div>

          <h3 style="margin-top:12px;">空气质量详情</h3>
          <div class="weather-metrics-grid">
            <div class="weather-metric"><span>综合 AQI (US)</span><strong><span class="aqi-pill ${aqiMeta.cls}">${aqiMeta.value} · ${aqiMeta.level}</span></strong></div>
            <div class="weather-metric"><span>PM2.5</span><strong>${formatNum(aqi.pm2_5, 1)} μg/m³</strong></div>
            <div class="weather-metric"><span>PM10</span><strong>${formatNum(aqi.pm10, 1)} μg/m³</strong></div>
            <div class="weather-metric"><span>臭氧 O₃</span><strong>${formatNum(aqi.ozone, 1)} μg/m³</strong></div>
            <div class="weather-metric"><span>二氧化氮 NO₂</span><strong>${formatNum(aqi.nitrogen_dioxide, 1)} μg/m³</strong></div>
            <div class="weather-metric"><span>当前降水量</span><strong>${formatNum(cur.precipitation, 1)} mm</strong></div>
          </div>
        </div>

        <div class="weather-detail-box">
          <h3>未来 7 天天气趋势</h3>
          <div class="weather-forecast-list">
            ${forecastRowsHtml || `<p class="muted-text">暂无 7 天预报数据</p>`}
          </div>
        </div>
      </div>
    `;

    document.getElementById("btn-close-weather-detail")?.addEventListener("click", () => {
      selectedCityId = "";
      render();
    });
  }

  function render() {
    if (!els.citiesGrid) return;

    if (!isGitHubConnected()) {
      if (els.updatedMeta) {
        els.updatedMeta.textContent = "私密城市订阅已锁定";
      }
      els.citiesGrid.innerHTML = `
        <div class="weather-inline-notice">
          <span>🔒 为保护你的关注城市隐私，连接右上角 GitHub Token 后展示并管理城市天气</span>
          <button id="btn-unlock-weather-inline" class="btn btn-secondary btn-sm" type="button">连接解锁</button>
        </div>
      `;
      document.getElementById("btn-unlock-weather-inline")?.addEventListener("click", () => {
        onOpenSettings?.();
      });
      renderDetailPanel();
      return;
    }

    if (els.updatedMeta) {
      if (state.cities.length === 0) {
        els.updatedMeta.textContent = "私密订阅 · 暂无关注城市";
      } else if (updatedAtMs > 0) {
        const dt = new Date(updatedAtMs);
        const hh = String(dt.getHours()).padStart(2, "0");
        const mi = String(dt.getMinutes()).padStart(2, "0");
        els.updatedMeta.textContent = `私密订阅 ${state.cities.length} 城 · ${hh}:${mi} 更新 · 点击查看 7 天预报 · 拖动可排序`;
      } else {
        els.updatedMeta.textContent = `私密订阅 ${state.cities.length} 城 · 点击查看 7 天预报 · 拖动可排序`;
      }
    }

    if (state.cities.length === 0) {
      els.citiesGrid.innerHTML = `
        <div class="weather-inline-notice">
          <span>尚未订阅任何城市天气（城市列表将私密同步至你的 Private Gist）</span>
          <button id="btn-empty-manage-weather" class="btn btn-primary btn-sm" type="button">⚙ 搜索添加关注城市</button>
        </div>
      `;
      document.getElementById("btn-empty-manage-weather")?.addEventListener("click", openManager);
      renderDetailPanel();
      return;
    }

    if (lastError && cityWeatherList.length === 0) {
      els.citiesGrid.innerHTML = `<div class="weather-inline-notice err">天气加载失败：${escapeHtml(lastError)}</div>`;
      renderDetailPanel();
      return;
    }

    if (cityWeatherList.length === 0) {
      els.citiesGrid.innerHTML = state.cities
        .map(
          (c) => `
            <div class="weather-city-card">
              <span class="wc-city">${escapeHtml(c.name)}</span>
              <span class="muted-text" style="font-size:0.78rem;">加载中…</span>
            </div>
          `
        )
        .join("");
      renderDetailPanel();
      return;
    }

    els.citiesGrid.innerHTML = cityWeatherList
      .map((city) => {
        const cur = city.current || {};
        const aqi = city.aqi || {};
        const daily = city.daily || {};
        const cond = decodeWeatherCode(cur.weather_code);
        const aqiMeta = classifyAqi(aqi.us_aqi);
        const isActive = selectedCityId === city.id;
        const tMin = formatNum(daily.temperature_2m_min?.[0]);
        const tMax = formatNum(daily.temperature_2m_max?.[0]);

        return `
          <button class="weather-city-card ${isActive ? "active" : ""}" data-weather-city="${escapeHtml(city.id)}" type="button" aria-expanded="${isActive ? "true" : "false"}" title="点击查看 7 天预报，按住拖动调整顺序">
            <span class="drag-handle wc-drag-handle" aria-hidden="true">${DRAG_HANDLE_SVG}</span>
            <span class="wc-city">${escapeHtml(city.name)}</span>
            <span class="wc-cond" title="${escapeHtml(cond.label)}">${cond.icon}</span>
            <span class="wc-temp">${formatNum(cur.temperature_2m)}°</span>
            <span class="wc-range">${tMin}~${tMax}°</span>
            <span class="aqi-pill ${aqiMeta.cls}">AQI ${aqiMeta.value} ${aqiMeta.level}</span>
            <span class="wc-chevron">${isActive ? "▴" : "▾"}</span>
          </button>
        `;
      })
      .join("");

    renderDetailPanel();
  }

  async function load(forceRefresh = false) {
    if (!els.citiesGrid) return;
    lastError = "";

    if (!isGitHubConnected()) {
      cityWeatherList = [];
      selectedCityId = "";
      render();
      return;
    }

    if (state.cities.length === 0) {
      cityWeatherList = [];
      selectedCityId = "";
      updatedAtMs = 0;
      render();
      return;
    }

    if (!forceRefresh) {
      const cached = readCache();
      if (cached) {
        cityWeatherList = cached.weather;
        updatedAtMs = cached.updatedAtMs;
        render();
        return;
      }
    }

    if (cityWeatherList.length === 0) {
      render();
    }

    const lats = state.cities.map((c) => c.lat).join(",");
    const lons = state.cities.map((c) => c.lon).join(",");
    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
      "&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,sunrise,sunset" +
      "&timezone=Asia%2FShanghai&forecast_days=7";
    const aqiUrl =
      `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lats}&longitude=${lons}` +
      "&current=us_aqi,pm2_5,pm10,nitrogen_dioxide,ozone" +
      "&timezone=Asia%2FShanghai";

    if (els.refreshBtn) els.refreshBtn.disabled = true;
    try {
      const [wResp, aResp] = await Promise.all([fetch(forecastUrl), fetch(aqiUrl)]);
      if (!wResp.ok) throw new Error(`天气接口错误 (HTTP ${wResp.status})`);
      if (!aResp.ok) throw new Error(`空气质量接口错误 (HTTP ${aResp.status})`);

      const [wRaw, aRaw] = await Promise.all([wResp.json(), aResp.json()]);
      const wArr = Array.isArray(wRaw) ? wRaw : [wRaw];
      const aArr = Array.isArray(aRaw) ? aRaw : [aRaw];

      cityWeatherList = state.cities.map((c, idx) => ({
        id: c.id,
        name: c.name,
        current: wArr[idx]?.current || {},
        daily: wArr[idx]?.daily || {},
        aqi: aArr[idx]?.current || {}
      }));
      updatedAtMs = Date.now();
      writeCache(cityWeatherList, updatedAtMs);
      render();
      if (forceRefresh) {
        showToast("已刷新关注城市的实时天气与空气质量");
      }
    } catch (err) {
      lastError = err.message;
      render();
      if (forceRefresh) {
        showToast(`刷新天气失败：${err.message}`, true);
      }
    } finally {
      if (els.refreshBtn) els.refreshBtn.disabled = false;
    }
  }

  function renderModalSearchResults() {
    if (!els.mgrResultsBox) return;
    if (searchResults.length === 0) {
      els.mgrResultsBox.innerHTML = "";
      return;
    }
    const existingIds = new Set(state.cities.map((c) => c.id));
    els.mgrResultsBox.innerHTML = searchResults
      .map((item, idx) => {
        const added = existingIds.has(item.id);
        const locParts = [item.admin1, item.country].filter(Boolean).join(" · ");
        return `
          <div class="pod-sub-item">
            <div class="pod-sub-main">
              <div class="pod-sub-title-row">
                <strong>${escapeHtml(item.name)}</strong>
                ${locParts ? `<span class="badge badge-neutral">${escapeHtml(locParts)}</span>` : ""}
              </div>
              <div class="pod-sub-url">坐标：${item.lat}, ${item.lon}</div>
            </div>
            <div class="pod-sub-actions">
              <button class="btn ${added ? "btn-secondary" : "btn-primary"} btn-sm" data-wm-add="${idx}" type="button" ${added ? "disabled" : ""}>
                ${added ? "✓ 已添加" : "+ 添加"}
              </button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function renderModalSubscriptions() {
    if (!els.mgrSubList || !els.mgrSubCount) return;
    els.mgrSubCount.textContent = String(state.cities.length);
    if (state.cities.length === 0) {
      els.mgrSubList.innerHTML = `<p class="muted-text" style="margin:6px 0;">暂无已订阅城市，请在上方搜索添加。</p>`;
      return;
    }
    els.mgrSubList.innerHTML = state.cities
      .map((city, idx) => {
        const locParts = [city.admin1, city.country].filter(Boolean).join(" · ");
        return `
          <div class="pod-sub-item">
            <span class="drag-handle" title="按住拖动排序" aria-label="按住拖动排序">${DRAG_HANDLE_SVG}</span>
            <div class="pod-sub-main">
              <div class="pod-sub-title-row">
                <strong>${idx + 1}. ${escapeHtml(city.name)}</strong>
                ${locParts ? `<span class="badge badge-neutral">${escapeHtml(locParts)}</span>` : ""}
              </div>
              <div class="pod-sub-url">坐标：${city.lat}, ${city.lon}</div>
            </div>
            <div class="pod-sub-actions">
              <button class="btn btn-danger-ghost btn-sm" data-wm-del="${idx}" type="button">移除</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  async function runCitySearch() {
    const query = (els.mgrSearchInput?.value || "").trim();
    if (!query) {
      showToast("请输入城市中文或英文名称", true);
      els.mgrSearchInput?.focus();
      return;
    }
    if (els.mgrSearchBtn) {
      els.mgrSearchBtn.disabled = true;
      els.mgrSearchBtn.textContent = "搜索中…";
    }
    if (els.mgrResultsBox) {
      els.mgrResultsBox.innerHTML = `<p class="muted-text" style="padding:6px 0;">正在检索全球城市坐标…</p>`;
    }

    try {
      const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
        query
      )}&count=8&language=zh&format=json`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`城市搜索失败 (HTTP ${resp.status})`);
      const data = await resp.json();
      const rawList = Array.isArray(data.results) ? data.results : [];
      searchResults = rawList
        .map((r) =>
          sanitizeCity({
            id: r.id ? `om_${r.id}` : "",
            name: r.name,
            admin1: r.admin1 || "",
            country: r.country || "",
            lat: r.latitude,
            lon: r.longitude
          })
        )
        .filter(Boolean);

      if (searchResults.length === 0) {
        els.mgrResultsBox.innerHTML = `<p class="muted-text" style="padding:6px 0;">未找到匹配城市，请尝试更简短的城市名或拼音。</p>`;
        return;
      }
      renderModalSearchResults();
    } catch (err) {
      if (els.mgrResultsBox) {
        els.mgrResultsBox.innerHTML = `<p class="muted-text" style="padding:6px 0;">搜索出错：${escapeHtml(err.message)}</p>`;
      }
    } finally {
      if (els.mgrSearchBtn) {
        els.mgrSearchBtn.disabled = false;
        els.mgrSearchBtn.textContent = "搜索";
      }
    }
  }

  function reorderCities(fromIdx, toIdx) {
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= state.cities.length ||
      toIdx >= state.cities.length
    ) {
      return;
    }
    const nextCities = [...state.cities];
    const [moved] = nextCities.splice(fromIdx, 1);
    nextCities.splice(toIdx, 0, moved);
    state.cities = nextCities;

    if (cityWeatherList.length > 0) {
      const byId = new Map(cityWeatherList.map((item) => [item.id, item]));
      const reorderedWeather = state.cities.map((c) => byId.get(c.id)).filter(Boolean);
      if (reorderedWeather.length === state.cities.length) {
        cityWeatherList = reorderedWeather;
        if (updatedAtMs > 0) {
          writeCache(cityWeatherList, updatedAtMs);
        }
      }
    }

    state.updatedAt = Date.now();
    saveLocalState();
    onStateChange?.();
    render();
    renderModalSubscriptions();
  }

  function commitCityMutation(toastMsg) {
    state.updatedAt = Date.now();
    saveLocalState();
    clearWeatherCache();
    cityWeatherList = [];
    if (selectedCityId && !state.cities.some((c) => c.id === selectedCityId)) {
      selectedCityId = "";
    }
    onStateChange?.();
    renderModalSearchResults();
    renderModalSubscriptions();
    load(true);
    if (toastMsg) showToast(toastMsg);
  }

  function openManager() {
    if (!isGitHubConnected()) {
      showToast("请先连接右上角 GitHub Token，城市订阅将同步保存在 Private Gist 中", true);
      onOpenSettings?.();
      return;
    }
    searchResults = [];
    if (els.mgrSearchInput) els.mgrSearchInput.value = "";
    if (els.mgrResultsBox) els.mgrResultsBox.innerHTML = "";
    renderModalSubscriptions();
    els.mgrModal?.classList.remove("hidden");
    els.mgrSearchInput?.focus();
  }

  function closeManager() {
    els.mgrModal?.classList.add("hidden");
  }

  els.citiesGrid?.addEventListener("click", (e) => {
    const card = e.target.closest("[data-weather-city]");
    if (!card) return;
    const cityId = card.dataset.weatherCity;
    if (!cityId) return;
    selectedCityId = selectedCityId === cityId ? "" : cityId;
    render();
  });

  els.refreshBtn?.addEventListener("click", () => {
    if (!isGitHubConnected()) {
      onOpenSettings?.();
      return;
    }
    load(true);
  });

  els.manageBtn?.addEventListener("click", openManager);
  els.mgrClose?.addEventListener("click", closeManager);
  els.mgrDoneClose?.addEventListener("click", closeManager);
  els.mgrModal?.addEventListener("click", (e) => {
    if (e.target === els.mgrModal) closeManager();
  });

  els.mgrSearchBtn?.addEventListener("click", runCitySearch);
  els.mgrSearchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runCitySearch();
    }
  });

  els.mgrResultsBox?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-wm-add]");
    if (!btn) return;
    const item = searchResults[Number(btn.dataset.wmAdd)];
    if (!item || state.cities.some((c) => c.id === item.id)) return;
    state.cities.push(item);
    commitCityMutation(`已订阅「${item.name}」并同步到 Private Gist`);
  });

  els.mgrSubList?.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-wm-del]");
    if (delBtn) {
      const idx = Number(delBtn.dataset.wmDel);
      const removed = state.cities[idx];
      if (!removed) return;
      state.cities.splice(idx, 1);
      commitCityMutation(`已移除城市「${removed.name}」`);
    }
  });

  enableDragSort(els.citiesGrid, {
    itemSelector: ".weather-city-card[data-weather-city]",
    handleSelector: ".wc-drag-handle",
    ignoreSelector: "a, input, select, textarea",
    axis: "both",
    onReorder: reorderCities
  });

  enableDragSort(els.mgrSubList, {
    itemSelector: ".pod-sub-item",
    handleSelector: ".drag-handle",
    ignoreSelector: "button, a, input",
    axis: "y",
    onReorder: reorderCities
  });

  return {
    load,
    render,
    getState,
    applyRemoteState,
    openManager
  };
}
