const WEATHER_CACHE_KEY = "daily_hub_weather_cache_v1";
const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;

const CITIES = [
  { id: "shanghai", name: "上海", lat: 31.2304, lon: 121.4737 },
  { id: "xuzhou", name: "徐州", lat: 34.2058, lon: 117.2841 },
  { id: "luan", name: "六安", lat: 31.7337, lon: 116.5197 }
];

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

export function createWeatherModule({ showToast }) {
  let cityWeatherList = [];
  let selectedCityId = "";
  let lastError = "";
  let updatedAtMs = 0;

  const els = {
    updatedMeta: document.getElementById("weather-updated-meta"),
    refreshBtn: document.getElementById("btn-refresh-weather"),
    citiesGrid: document.getElementById("weather-cities-grid"),
    detailPanel: document.getElementById("weather-detail-panel")
  };

  function readCache() {
    try {
      const raw = localStorage.getItem(WEATHER_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        Array.isArray(parsed.cities) &&
        parsed.cities.length === CITIES.length &&
        Date.now() - Number(parsed.updatedAtMs || 0) < WEATHER_CACHE_TTL_MS
      ) {
        return parsed;
      }
    } catch {
      // Ignore invalid cache
    }
    return null;
  }

  function writeCache(cities, ts) {
    try {
      localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify({ cities, updatedAtMs: ts }));
    } catch {
      // Ignore storage quota errors
    }
  }

  function renderDetailPanel() {
    if (!els.detailPanel) return;
    const city = cityWeatherList.find((c) => c.id === selectedCityId);
    if (!city) {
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
          <p class="muted-text" style="font-size:0.8rem;margin:2px 0 0;">${cond.icon} ${escapeHtml(cond.label)} · ${escapeHtml(aqiMeta.advice)}</p>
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

    if (els.updatedMeta) {
      if (updatedAtMs > 0) {
        const dt = new Date(updatedAtMs);
        const hh = String(dt.getHours()).padStart(2, "0");
        const mi = String(dt.getMinutes()).padStart(2, "0");
        els.updatedMeta.textContent = `上海 · 徐州 · 六安 · 更新于 ${hh}:${mi} · 点击城市展开详情与 7 天预报`;
      } else {
        els.updatedMeta.textContent = "上海 · 徐州 · 六安 · 点击城市展开详情与未来 7 天预报";
      }
    }

    if (lastError && cityWeatherList.length === 0) {
      els.citiesGrid.innerHTML = `<div class="notice-banner err" style="grid-column:1 / -1;margin-bottom:0;">天气加载失败：${escapeHtml(lastError)}</div>`;
      renderDetailPanel();
      return;
    }

    if (cityWeatherList.length === 0) {
      els.citiesGrid.innerHTML = CITIES.map(
        (c) => `
          <div class="weather-city-card">
            <div class="wc-top"><strong>${escapeHtml(c.name)}</strong><span class="muted-text">加载中…</span></div>
          </div>
        `
      ).join("");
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
          <button class="weather-city-card ${isActive ? "active" : ""}" data-weather-city="${escapeHtml(city.id)}" type="button" aria-expanded="${isActive ? "true" : "false"}">
            <div class="wc-top">
              <div class="wc-city-wrap">
                <span class="wc-city">${escapeHtml(city.name)}</span>
                <span class="wc-cond">${cond.icon} ${escapeHtml(cond.label)}</span>
              </div>
              <span class="wc-chevron">${isActive ? "收起 ▴" : "详情 ▾"}</span>
            </div>
            <div class="wc-main">
              <div class="wc-temp">${formatNum(cur.temperature_2m)}°<span>C</span></div>
              <div class="wc-subtemps">
                <span>${tMin}° ~ ${tMax}°</span>
                <span>体感 ${formatNum(cur.apparent_temperature)}°</span>
              </div>
            </div>
            <div class="wc-footer">
              <span class="aqi-pill ${aqiMeta.cls}">AQI ${aqiMeta.value} · ${aqiMeta.level}</span>
              <span class="wc-pm">PM2.5 ${formatNum(aqi.pm2_5)} · 湿度 ${formatNum(cur.relative_humidity_2m)}%</span>
            </div>
          </button>
        `;
      })
      .join("");

    renderDetailPanel();
  }

  async function load(forceRefresh = false) {
    if (!els.citiesGrid) return;
    lastError = "";

    if (!forceRefresh) {
      const cached = readCache();
      if (cached) {
        cityWeatherList = cached.cities;
        updatedAtMs = cached.updatedAtMs;
        render();
        return;
      }
    }

    if (cityWeatherList.length === 0) {
      render();
    }

    const lats = CITIES.map((c) => c.lat).join(",");
    const lons = CITIES.map((c) => c.lon).join(",");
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

      cityWeatherList = CITIES.map((c, idx) => ({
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
        showToast("已刷新上海、徐州、六安实时天气与空气质量");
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

  els.citiesGrid?.addEventListener("click", (e) => {
    const card = e.target.closest("[data-weather-city]");
    if (!card) return;
    const cityId = card.dataset.weatherCity;
    if (!cityId) return;
    selectedCityId = selectedCityId === cityId ? "" : cityId;
    render();
  });

  els.refreshBtn?.addEventListener("click", () => load(true));

  return {
    load,
    render
  };
}
