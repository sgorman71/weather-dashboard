const colors = { temp:'#e04444', feels:'#ad5bb8', dew:'#6ca653', precip:'#4faee4', humidity:'#4faee4', cloud:'#c8c8c8', pressure:'#6ca653', wind:'#3d78d4' };
const forecastDisplayDays = 10;
// Open-Meteo returns daily dates as calendar values (YYYY-MM-DD), not
// instants in time. Parsing those strings with Date treats them as midnight
// UTC, which moves them to the previous evening in North American timezones.
// Format date-only values in UTC so the calendar day cannot shift.
const fmtDay = value => {
  const text = String(value ?? '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [year, month, day] = text.split('-').map(Number);
    return new Intl.DateTimeFormat(undefined, {
      weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC'
    }).format(new Date(Date.UTC(year, month - 1, day))).replace(',', '');
  }
  return new Date(value).toLocaleDateString(undefined, {
    weekday: 'short', month: 'numeric', day: 'numeric'
  }).replace(',', '');
};
const fmtTime = s => new Date(s).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'});
const weatherText = code => ({0:'Clear',1:'Mainly clear',2:'Partly cloudy',3:'Overcast',45:'Fog',48:'Rime fog',51:'Light drizzle',53:'Drizzle',55:'Heavy drizzle',56:'Freezing drizzle',57:'Heavy freezing drizzle',61:'Light rain',63:'Rain',65:'Heavy rain',66:'Freezing rain',67:'Heavy freezing rain',71:'Light snow',73:'Snow',75:'Heavy snow',80:'Rain showers',81:'Rain showers',82:'Heavy showers',85:'Snow showers',86:'Heavy snow showers',95:'Thunderstorm',96:'Thunderstorm with hail',99:'Thunderstorm with heavy hail'})[code] || '—';
window.weatherText = weatherText;
let tooltipGroup;
let activeLocation = null;
let loadedLocation = null;
let sourceSettingsDirty = false;
let forecastDataCache = null;
let forecastDataLocationKey = null;
let marineDataCache = null;
let forecastFetchedAt = null;
let pageRenderedAt = null;
let freshnessTimer;
const FAVORITES_KEY = 'weather-favorites';
let radarMap;
let radarLayer;
let radarFrames = [];
let radarHost = '';
let radarFrameIndex = 0;
let radarDisplayedFrameIndex = -1;
let radarTimer;
let radarSpeed = 1;
let radarPendingLayer;
let radarMetadataPromise;
let radarMetadataLoadedAt = 0;
let radarLocationKey = '';
let radarRequestSerial = 0;
let radarLeafletRetryCount = 0;
let radarLeafletRetryTimer;
const radarMetadataCacheMs = 5 * 60 * 1000;
const radarRequestTimeoutMs = 10 * 1000;
const radarCrossfadeMs = 400;
const refreshOptions = [
  { value: '30m', label: '30 minutes', ms: 30 * 60 * 1000 },
  { value: '1hr', label: '1 hour', ms: 60 * 60 * 1000 },
  { value: '2hr', label: '2 hours', ms: 2 * 60 * 60 * 1000 },
  { value: '4hr', label: '4 hours', ms: 4 * 60 * 60 * 1000 },
  { value: '6hr', label: '6 hours', ms: 6 * 60 * 60 * 1000 },
  { value: '12hr', label: '12 hours', ms: 12 * 60 * 60 * 1000 }
];
let refreshTimer;
function formatAge(timestamp, now = Date.now()) {
  if (!Number.isFinite(timestamp)) return 'unknown';
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}
function renderFreshness() {
  const now = Date.now();
  const forecast = document.querySelector('#forecast-freshness');
  const page = document.querySelector('#page-freshness');
  if (forecast) {
    forecast.textContent = `Forecast data: ${formatAge(forecastFetchedAt, now)} old`;
    forecast.title = Number.isFinite(forecastFetchedAt) ? `Provider data: ${new Date(forecastFetchedAt).toLocaleString()}` : 'Provider data timestamp unavailable';
  }
  if (page) {
    page.textContent = `Page: ${formatAge(pageRenderedAt, now)} old`;
    page.title = Number.isFinite(pageRenderedAt) ? `Page rendered: ${new Date(pageRenderedAt).toLocaleString()}` : 'Page render timestamp unavailable';
  }
}
function setRefreshStatus(message = '') {
  const status = document.querySelector('#refresh-status');
  if (status) status.textContent = message;
}
function installFreshnessClock() {
  clearInterval(freshnessTimer);
  renderFreshness();
  freshnessTimer = setInterval(renderFreshness, 1000);
}
const windDirection = degrees => { if (!Number.isFinite(Number(degrees))) return ''; const dirs=['N','NNE','NE','ENE','E','ESE','SE','S','SSW','SW','WSW','W','WNW','NW','NNW']; return dirs[Math.round(Number(degrees)/22.5)%16]; };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const locationKey = location => location?.id ? `id:${location.id}` : `coord:${location?.latitude},${location?.longitude}`;
function getFavorites() {
  try { const value = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]'); return Array.isArray(value) ? value : []; }
  catch (_) { return []; }
}
function saveFavorites(favorites) { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); }
function renderFavoriteToggle() {
  const button = document.querySelector('#favorite-toggle');
  if (!button) return;
  const favorite = Boolean(activeLocation && getFavorites().some(item => locationKey(item) === locationKey(activeLocation)));
  button.textContent = favorite ? '★' : '☆';
  button.classList.toggle('is-favorite', favorite);
  button.setAttribute('aria-pressed', String(favorite));
  button.setAttribute('aria-label', favorite ? 'Remove current location from favorites' : 'Add current location to favorites');
  button.title = favorite ? 'Remove from favorites' : 'Add to favorites';
}
function renderFavorites() {
  const list = document.querySelector('#favorites-list');
  if (!list) return;
  const favorites = getFavorites();
  list.innerHTML = favorites.length ? favorites.map((item, index) => `<div class="favorite-row"><button class="favorite-select" type="button" data-favorite-index="${index}">${escapeHtml(item.displayName || item.name || 'Unnamed location')}<small>${item.id ? `Location ID ${escapeHtml(item.id)}` : `${escapeHtml(item.latitude)}, ${escapeHtml(item.longitude)}`}</small></button><button class="favorite-remove" type="button" data-remove-favorite-index="${index}" aria-label="Remove ${escapeHtml(item.displayName || item.name || 'location')} from favorites">Delete</button></div>`).join('') : '<div class="favorites-empty">No favorite locations yet. Select the star beside a location name to add one.</div>';
  list.querySelectorAll('[data-favorite-index]').forEach(button => button.addEventListener('click', () => {
    const selected = getFavorites()[Number(button.dataset.favoriteIndex)];
    if (!selected) return;
    activeLocation = selected;
    localStorage.setItem('weather-location', JSON.stringify(activeLocation));
    setLocationUrl(activeLocation);
    load().catch(error => { setRefreshStatus(error.message); });
    document.querySelector('[data-view="forecast-view"]')?.click();
  }));
  list.querySelectorAll('[data-remove-favorite-index]').forEach(button => button.addEventListener('click', () => {
    const favorites = getFavorites();
    favorites.splice(Number(button.dataset.removeFavoriteIndex), 1);
    saveFavorites(favorites);
    renderFavorites();
    renderFavoriteToggle();
  }));
}
function toggleCurrentFavorite() {
  if (!activeLocation) return;
  const favorites = getFavorites();
  const index = favorites.findIndex(item => locationKey(item) === locationKey(activeLocation));
  if (index >= 0) favorites.splice(index, 1);
  else favorites.push({...activeLocation});
  saveFavorites(favorites);
  renderFavoriteToggle();
  renderFavorites();
}

function phaseInfo(value) {
  const phase = Number(value);
  if (!Number.isFinite(phase)) return {name:'Unavailable', icon:'◐'};
  const normalized = ((phase % 1) + 1) % 1;
  const phases = [['New moon','🌑'],['Waxing crescent','🌒'],['First quarter','🌓'],['Waxing gibbous','🌔'],['Full moon','🌕'],['Waning gibbous','🌖'],['Last quarter','🌗'],['Waning crescent','🌘']];
  const index = Math.round(normalized * 8) % 8;
  return {name:phases[index][0], icon:phases[index][1]};
}

function localDateKey(value, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone, year:'numeric', month:'2-digit', day:'2-digit'}).formatToParts(new Date(value));
  return `${parts.find(part=>part.type==='year')?.value}-${parts.find(part=>part.type==='month')?.value}-${parts.find(part=>part.type==='day')?.value}`;
}

function tideEvents(marine, timeZone) {
  const times = marine?.hourly?.time || [], heights = marine?.hourly?.sea_level_height_msl || [], events = [];
  for (let i=1; i<Math.min(times.length, heights.length)-1; i++) {
    const previous=Number(heights[i-1]), current=Number(heights[i]), next=Number(heights[i+1]);
    if (![previous,current,next].every(Number.isFinite)) continue;
    if ((current>previous && current>=next) || (current<previous && current<=next)) events.push({time:times[i],height:current,type:current>previous?'High':'Low',day:localDateKey(times[i],timeZone)});
  }
  return events;
}

function renderAstronomy(daily, marine) {
  const astronomy=document.querySelector('#astronomy');
  const availableDays = daily.time || [];
  const cards = availableDays.map((day,index)=>{const phase=phaseInfo(daily.moon_phase?.[index]);return `<article class="astronomy-day"><div class="date">${fmtDay(day)}</div><div class="moon-phase"><span class="moon-symbol" aria-hidden="true">${phase.icon}</span><span>${escapeHtml(phase.name)}</span></div><div class="moon-times"><span><span class="moon-time-icon" aria-hidden="true">☾</span>${daily.moonrise?.[index]?fmtTime(daily.moonrise[index]):'—'}</span><span><span class="moon-time-icon" aria-hidden="true">☽</span>${daily.moonset?.[index]?fmtTime(daily.moonset[index]):'—'}</span></div></article>`;});
  if (availableDays.length && availableDays.length < forecastDisplayDays) {
    for (let index = availableDays.length; index < forecastDisplayDays; index += 1) {
      const day = addLocalDays(availableDays[0], index);
      cards.push(`<article class="astronomy-day unavailable-day"><div class="date">${fmtDay(day)}</div><div class="moon-phase"><span class="moon-symbol" aria-hidden="true">—</span><span>Unavailable</span></div><div class="moon-times">—</div></article>`);
    }
  }
  astronomy.innerHTML=`<section class="astronomy-card"><div class="astronomy-scroll"><div class="astronomy-grid">${cards.join('')}</div></div></section>`;
}

function setLocationUrl(location) {
  const url = new URL(window.location.href);
  url.searchParams.delete('location');
  if (location.id) url.searchParams.set('id', String(location.id));
  window.history.replaceState(null, '', `${url.pathname}?${url.searchParams.toString()}${url.hash}`);
}

function setDocumentTitle(locationName) {
  const stateAbbreviations = {
    Alabama:'AL', Alaska:'AK', Arizona:'AZ', Arkansas:'AR', California:'CA', Colorado:'CO', Connecticut:'CT', Delaware:'DE',
    Florida:'FL', Georgia:'GA', Hawaii:'HI', Idaho:'ID', Illinois:'IL', Indiana:'IN', Iowa:'IA', Kansas:'KS', Kentucky:'KY',
    Louisiana:'LA', Maine:'ME', Maryland:'MD', Massachusetts:'MA', Michigan:'MI', Minnesota:'MN', Mississippi:'MS', Missouri:'MO',
    Montana:'MT', Nebraska:'NE', Nevada:'NV', 'New Hampshire':'NH', 'New Jersey':'NJ', 'New Mexico':'NM', 'New York':'NY',
    'North Carolina':'NC', 'North Dakota':'ND', Ohio:'OH', Oklahoma:'OK', Oregon:'OR', Pennsylvania:'PA', 'Rhode Island':'RI',
    'South Carolina':'SC', 'South Dakota':'SD', Tennessee:'TN', Texas:'TX', Utah:'UT', Vermont:'VT', Virginia:'VA', Washington:'WA',
    'West Virginia':'WV', Wisconsin:'WI', Wyoming:'WY'
  };
  const parts = String(locationName || 'Local').replace(/\s+Weather$/i, '').split(',').map(part => part.trim()).filter(Boolean);
  if (parts.length >= 3 && stateAbbreviations[parts[1]]) parts.splice(0, parts.length, parts[0], stateAbbreviations[parts[1]]);
  const name = parts.join(', ') || 'Local';
  document.title = `${name || 'Local'} Weather`;
}

function scheduleRefresh(value = '1hr') {
  const option = refreshOptions.find(item => item.value === value) || refreshOptions[1];
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => load(activeLocation).catch(error => {
    setRefreshStatus(error.message);
    scheduleRefresh(option.value);
  }), option.ms);
}

function redrawForecast() {
  return load(activeLocation, {uiOnly: true});
}

function refreshWhenVisible() {
  if (document.visibilityState !== 'visible' || !activeLocation) return;
  redrawForecast().catch(error => {
    setRefreshStatus(error.message);
  });
}

function installRefreshControl() {
  const refresh = document.querySelector('#refresh');
  if (!refresh) return;
  let select = document.querySelector('#refresh-interval');
  if (!select) {
    select = document.createElement('select');
    select.id = 'refresh-interval';
    select.setAttribute('aria-label', 'Refresh interval');
    select.title = 'Automatic refresh interval';
    select.innerHTML = refreshOptions.map(option => `<option value="${option.value}">${option.label}</option>`).join('');
    select.value = '1hr';
    refresh.insertAdjacentElement('afterend', select);
  }
  if (!select.dataset.bound) {
    select.dataset.bound = 'true';
    select.addEventListener('change', () => scheduleRefresh(select.value));
  }
  scheduleRefresh(select.value);
}

function initViewTabs() {
  document.querySelectorAll('.view-tab').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('.view-tab').forEach(item => item.classList.toggle('active', item === button));
    document.querySelectorAll('.view-panel').forEach(panel => { panel.hidden = panel.id !== button.dataset.view; panel.classList.toggle('active', panel.id === button.dataset.view); });
    if (button.dataset.view === 'radar-view') setTimeout(() => updateRadar(activeLocation || loadedLocation), 0);
    if (button.dataset.view === 'forecast-view' && activeLocation) {
      setRefreshStatus(sourceSettingsDirty ? 'Reloading forecast…' : 'Redrawing forecast…');
      redrawForecast().then(() => { sourceSettingsDirty = false; }).catch(error => { setRefreshStatus(error.message); });
    }
  }));
}

function showSourceConfigAlert() {
  const alert = document.querySelector('#source-config-alert');
  if (alert) alert.hidden = false;
  document.querySelector('[data-view="sources-view"]')?.click();
}

async function installSourceTests() {
  const list = document.querySelector('#source-list');
  if (!list) return;
  let config;
  try {
    const response = await fetch('/api/sources', {cache:'no-store'});
    config = await response.json();
    if (!response.ok || config.error) throw Error(config.error || 'Unable to load source settings.');
  } catch (error) {
    list.innerHTML = `<p class="source-result error">${escapeHtml(error.message)}</p>`;
    return;
  }
  const render = () => {
    list.innerHTML = `<div class="source-actions"><button type="button" id="save-sources">Save source settings</button><span id="source-save-status" class="source-save-status" aria-live="polite">Changes apply to the next forecast request.</span></div>` + config.sources.map((source,index) => `<article class="source-card" data-source-card="${source.id}"><div class="source-order"><strong>${index + 1}</strong><div class="source-order-buttons"><button type="button" class="source-move" data-direction="up" data-source="${source.id}" aria-label="Move ${escapeHtml(source.name)} earlier" ${index === 0 ? 'disabled' : ''}>↑</button><button type="button" class="source-move" data-direction="down" data-source="${source.id}" aria-label="Move ${escapeHtml(source.name)} later" ${index === config.sources.length - 1 ? 'disabled' : ''}>↓</button></div></div><div class="source-info"><h3>${escapeHtml(source.name)}</h3><p>${escapeHtml(source.description)}</p><label class="source-enabled"><input type="checkbox" data-enabled="${source.id}" ${source.enabled ? 'checked' : ''}> Enabled</label></div><div class="source-settings">${source.requires_key ? `<label class="source-key-label" for="source-key-${source.id}">API key <span>(required)</span> <a class="source-key-link" href="${escapeHtml(source.key_url)}" target="_blank" rel="noreferrer">Get an API key</a></label><input id="source-key-${source.id}" class="source-key" data-key="${source.id}" type="password" autocomplete="off" placeholder="${source.key_configured ? '••••••••••••' : 'No key configured'}">` : '<span class="source-no-key">No API key required</span>'}<div class="source-result" id="source-result-${source.id}" aria-live="polite"></div><button type="button" class="source-save" data-source="${source.id}">Save</button><button type="button" class="source-test" data-source="${source.id}">Test API</button></div></article>`).join('');
    bindSourceControls();
  };
  const saveSourceSettings = async () => {
    config.sources.forEach(source => { const input = document.querySelector(`[data-key="${source.id}"]`); if (input?.value) source.key = input.value; });
    const response = await fetch('/api/sources', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(config)});
    const data = await response.json();
    if (!response.ok || data.error) throw Error(data.error || 'Unable to save source settings.');
    config = data;
    sourceSettingsDirty = true;
    return data;
  };
  const bindSourceControls = () => {
    list.querySelectorAll('.source-move').forEach(button => button.addEventListener('click', () => {
      const index = config.sources.findIndex(source => source.id === button.dataset.source);
      const target = button.dataset.direction === 'up' ? index - 1 : index + 1;
      if (index < 0 || target < 0 || target >= config.sources.length) return;
      [config.sources[index], config.sources[target]] = [config.sources[target], config.sources[index]];
      render();
    }));
    list.querySelectorAll('[data-enabled]').forEach(input => input.addEventListener('change', () => {
      const source = config.sources.find(item => item.id === input.dataset.enabled); if (source) source.enabled = input.checked;
    }));
    list.querySelectorAll('.source-save').forEach(button => button.addEventListener('click', async () => {
      const status = document.querySelector('#source-save-status');
      button.disabled = true; if (status) status.textContent = `Saving ${button.dataset.source}…`;
      try { await saveSourceSettings(); if (status) status.textContent = 'Saved. Return to Forecast to reload the charts.'; }
      catch (error) { if (status) status.textContent = error.message; }
      finally { button.disabled = false; }
    }));
    list.querySelectorAll('.source-test').forEach(button => button.addEventListener('click', async () => {
      const source = button.dataset.source; const result = document.querySelector(`#source-result-${source}`); const location = activeLocation || loadedLocation;
      const params = new URLSearchParams({source, lat:location?.latitude || '', lon:location?.longitude || '', tz:location?.timezone || '', name:location?.displayName || location?.name || 'Selected location'});
      button.disabled = true; if (result) { result.className = 'source-result pending'; result.textContent = 'Testing…'; }
      try {
        const keyInput = document.querySelector(`[data-key="${source}"]`);
        if (keyInput?.value) {
          if (result) result.textContent = 'Saving key and testing…';
          await saveSourceSettings();
        }
        const response = await fetch(`/api/source-test?${params.toString()}`, {cache:'no-store'}); const data = await response.json(); if (!response.ok || data.error) throw Error(data.error || 'Source test failed.'); if (result) { result.className = `source-result ${data.status}`; result.textContent = `${data.status === 'ok' ? 'Available' : data.status === 'not_configured' ? 'Not configured' : 'Unavailable'} — ${data.detail}${data.latency_ms ? ` (${data.latency_ms} ms)` : ''}`; }
      }
      catch (error) { if (result) { result.className = 'source-result error'; result.textContent = error.message; } }
      finally { button.disabled = false; }
    }));
    document.querySelector('#save-sources')?.addEventListener('click', async () => {
      const saveButton = document.querySelector('#save-sources'); const status = document.querySelector('#source-save-status');
      config.sources.forEach(source => { const input = document.querySelector(`[data-key="${source.id}"]`); if (input?.value) source.key = input.value; });
      saveButton.disabled = true; status.textContent = 'Saving…';
      try { await saveSourceSettings(); status.textContent = 'Saved. Return to Forecast to reload the charts.'; render(); }
      catch (error) { status.textContent = error.message; saveButton.disabled = false; }
    });
  };
  render();
}

function setRadarStatus(message = '', state = '') {
  const status = document.querySelector('#radar-status');
  if (!status) return;
  status.textContent = message;
  if (state) status.dataset.state = state;
  else delete status.dataset.state;
}

function setRadarFrame(index) {
  if (!radarMap || !radarFrames.length) return;
  const targetIndex = Math.max(0, Math.min(radarFrames.length - 1, Number(index)));
  radarFrameIndex = targetIndex;
  const frame = radarFrames[targetIndex];
  const slider = document.querySelector('#radar-slider');
  const timestamp = document.querySelector('#radar-time');
  if (slider) slider.value = String(targetIndex);
  if (timestamp) timestamp.textContent = new Date(frame.time * 1000).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
  if (radarPendingLayer || targetIndex === radarDisplayedFrameIndex) return;
  const previousLayer = radarLayer;
  const nextLayer = L.tileLayer(`${radarHost}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`, {opacity:previousLayer ? 0 : .72, tileSize:256, maxNativeZoom:7, maxZoom:19, className:'radar-frame-layer', attribution:'RainViewer'}).addTo(radarMap);
  radarPendingLayer = nextLayer;
  let settled = false;
  const fail = () => {
    if (settled || radarPendingLayer !== nextLayer) return;
    settled = true;
    radarPendingLayer = undefined;
    if (radarMap.hasLayer(nextLayer)) radarMap.removeLayer(nextLayer);
    setRadarStatus(previousLayer ? 'Using last radar frame' : 'Radar tiles unavailable', 'error');
  };
  const reveal = () => {
    if (settled || radarPendingLayer !== nextLayer) return;
    settled = true;
    radarPendingLayer = undefined;
    radarLayer = nextLayer;
    radarDisplayedFrameIndex = targetIndex;
    nextLayer.setOpacity(.72);
    if (previousLayer && previousLayer !== nextLayer) {
      // Crossfade the old layer out only after the new layer is visible. The
      // CSS transition keeps Leaflet from presenting a blank compositor frame.
      previousLayer.setOpacity(0);
      setTimeout(() => {
        if (radarMap.hasLayer(previousLayer)) radarMap.removeLayer(previousLayer);
      }, radarCrossfadeMs + 80);
    }
    setRadarStatus('');
    if (radarFrameIndex !== targetIndex) setTimeout(() => setRadarFrame(radarFrameIndex), 0);
  };
  nextLayer.once('load', reveal);
  nextLayer.once('tileerror', () => setRadarStatus('Loading radar tiles…'));
  setTimeout(fail, radarRequestTimeoutMs);
}

function stopRadarAnimation() {
  clearInterval(radarTimer);
  radarTimer = undefined;
  const button = document.querySelector('#radar-play');
  if (button) button.textContent = 'Play';
}

function toggleRadarAnimation() {
  if (radarTimer || !radarFrames.length) { stopRadarAnimation(); return; }
  const button = document.querySelector('#radar-play');
  if (button) button.textContent = 'Pause';
  radarTimer = setInterval(() => setRadarFrame((radarFrameIndex + 1) % radarFrames.length), 650 / radarSpeed);
}

function restartRadarAnimation() {
  if (!radarTimer) return;
  clearInterval(radarTimer);
  radarTimer = undefined;
  const button = document.querySelector('#radar-play');
  if (button) button.textContent = 'Pause';
  radarTimer = setInterval(() => setRadarFrame((radarFrameIndex + 1) % radarFrames.length), 650 / radarSpeed);
}

function installRadarControls() {
  document.querySelector('#radar-play')?.addEventListener('click', toggleRadarAnimation);
  document.querySelector('#radar-slider')?.addEventListener('input', event => { stopRadarAnimation(); setRadarFrame(event.target.value); });
  document.querySelector('#radar-speed')?.addEventListener('change', event => { radarSpeed = Number(event.target.value) || 1; restartRadarAnimation(); });
}

function ensureRadarMap(location) {
  if (!location || !window.L) return false;
  const center = [Number(location.latitude), Number(location.longitude)];
  if (!radarMap) {
    radarMap = L.map('radar-map', {maxZoom:19}).setView(center, 7);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom:19, attribution:'© OpenStreetMap contributors'}).addTo(radarMap);
  } else {
    radarMap.setView(center, Math.max(radarMap.getZoom(), 7));
  }
  setTimeout(() => radarMap?.invalidateSize(), 0);
  return true;
}

async function fetchRadarMetadata() {
  if (radarMetadataPromise) return radarMetadataPromise;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), radarRequestTimeoutMs);
  radarMetadataPromise = fetch('https://api.rainviewer.com/public/weather-maps.json', {cache:'no-store', signal:controller.signal})
    .then(response => {
      if (!response.ok) throw Error(`RainViewer returned HTTP ${response.status}`);
      return response.json();
    })
    .finally(() => {
      clearTimeout(timeout);
      radarMetadataPromise = undefined;
    });
  return radarMetadataPromise;
}

async function updateRadar(location) {
  if (!location || document.querySelector('#radar-view')?.hidden) return;
  if (!window.L) {
    setRadarStatus('Loading map library…');
    if (radarLeafletRetryCount < 5 && !radarLeafletRetryTimer) {
      radarLeafletRetryCount += 1;
      radarLeafletRetryTimer = setTimeout(() => {
        radarLeafletRetryTimer = undefined;
        updateRadar(location);
      }, 1000);
    } else if (radarLeafletRetryCount >= 5) {
      setRadarStatus('Map library unavailable', 'error');
    }
    return;
  }
  radarLeafletRetryCount = 0;
  try {
    if (!ensureRadarMap(location)) return;
  } catch (_) {
    setRadarStatus('Map unavailable', 'error');
    return;
  }
  const selectedLocationKey = locationKey(location);
  if (selectedLocationKey === radarLocationKey && radarFrames.length && Date.now() - radarMetadataLoadedAt < radarMetadataCacheMs) return;
  const requestSerial = ++radarRequestSerial;
  setRadarStatus(radarLayer ? 'Checking for newer radar…' : 'Loading radar…');
  try {
    let data;
    try {
      data = await fetchRadarMetadata();
    } catch (error) {
      data = await fetchRadarMetadata();
    }
    if (requestSerial !== radarRequestSerial) return;
    radarFrames = data.radar?.past || [];
    radarHost = data.host || '';
    if (!radarFrames.length || !radarHost) throw Error('RainViewer returned no radar frames');
    radarMetadataLoadedAt = Date.now();
    radarLocationKey = selectedLocationKey;
    radarDisplayedFrameIndex = -1;
    const slider = document.querySelector('#radar-slider');
    if (slider) { slider.max = String(Math.max(0, radarFrames.length - 1)); slider.disabled = !radarFrames.length; }
    stopRadarAnimation();
    setRadarFrame(radarFrames.length - 1);
  } catch (error) {
    if (requestSerial === radarRequestSerial) setRadarStatus(radarLayer ? 'Using last radar frame' : 'Radar unavailable', 'error');
  }
}

function niceAxisStep(value) {
  const target = Math.max(Number(value) || 0, Number.EPSILON);
  const exponent = Math.floor(Math.log10(target));
  const magnitude = 10 ** exponent;
  const fraction = target / magnitude;
  const factor = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return factor * magnitude;
}

function axisPrecision(step) {
  for (let precision = 0; precision <= 4; precision++) {
    const scaled = step * 10 ** precision;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-8) return precision;
  }
  return 4;
}

function formatAxisValue(value, precision) {
  const threshold = 0.5 * 10 ** -precision;
  const normalized = Math.abs(value) < threshold ? 0 : value;
  return normalized.toFixed(precision);
}

// Axis ranges and label precision are calculated together. Fixed percentage
// charts keep 0-100; zero-based charts preserve zero with data-based headroom;
// all other charts use a readable range and nice tick interval. The same
// min/max values are then used by both canvas rendering and tooltip mapping.
function chartAxis(series, title) {
  const values = series.flatMap(item => item.values).filter(Number.isFinite);
  if (!values.length) return {min:0, max:1, step:.25, count:4, precision:2};
  const observedMin = Math.min(...values);
  const observedMax = Math.max(...values);
  const fixedRanges = {'Moisture & cloud cover':[0,100], 'Precipitation probability':[0,100]};
  if (fixedRanges[title]) {
    const [min, max] = fixedRanges[title];
    return {min, max, step:(max - min) / 4, count:4, precision:0};
  }

  const zeroBased = title === 'Precipitation' || title === 'Wind speed';
  let lower = observedMin;
  let upper = observedMax;
  if (zeroBased) {
    lower = 0;
    upper = Math.max(0, observedMax);
    if (upper === 0) upper = 1;
    else upper *= 1.12;
  } else {
    const padding = (observedMax - observedMin || 1) * .12;
    lower -= padding;
    upper += padding;
  }

  const step = niceAxisStep((upper - lower) / 4);
  const min = zeroBased ? 0 : Math.floor(lower / step) * step;
  const max = Math.max(min + step, Math.ceil(upper / step) * step);
  const count = Math.max(1, Math.round((max - min) / step));
  return {min, max, step, count, precision:axisPrecision(step)};
}

function nextLocalDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

function addLocalDays(value, days) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + Number(days)));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

// The forecast and moon rows are laid out as complete local calendar days.
// Charts must use the same boundaries instead of the first/last hourly sample,
// otherwise a series that begins partway through the first day drifts against
// the day columns as it moves to the right.
function chartTimeBounds(daily, hourly) {
  const timeZone = daily?.timezone || hourly?.timezone;
  const firstDay = daily?.time?.[0];
  const lastDay = daily?.time?.[(daily.time.length || 1) - 1];
  const start = SolarChart.toEpoch(firstDay, timeZone);
  const nextDay = nextLocalDate(lastDay);
  const displayEnd = addLocalDays(firstDay, forecastDisplayDays);
  const end = SolarChart.toEpoch(displayEnd || nextDay, timeZone);
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) return {start, end, timeZone};
  const hourlyTimes = (hourly?.time || []).map(value => SolarChart.toEpoch(value, timeZone)).filter(Number.isFinite);
  return {start: hourlyTimes[0], end: hourlyTimes[hourlyTimes.length - 1], timeZone};
}

function drawChart(canvas, title, series, hourly, daily) {
  const wrap = canvas.parentElement, tip = wrap.querySelector('.tip'), rect = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  canvas.width = rect.width*dpr; canvas.height = rect.height*dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr,dpr); const w=rect.width,h=rect.height, plotLeft=38, plotRight=4, plotTop=10, plotBottom=10, plotWidth=w-plotLeft-plotRight, plotHeight=h-plotTop-plotBottom;
  const axis = chartAxis(series, title);
  const {min, max} = axis;
  const bounds = chartTimeBounds(daily, hourly);
  const n=hourly.time.length;
  const x=i=>plotLeft+(SolarChart.toEpoch(hourly.time[i], bounds.timeZone)-bounds.start)/(bounds.end-bounds.start)*plotWidth;
  const y=v=>plotTop+plotHeight-((v-min)/(max-min))*plotHeight;
  ctx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#17191b';ctx.fillRect(0,0,w,h);
  const bands = SolarChart.generateDayNightBands(daily, hourly.time, {timeZone: bounds.timeZone, start:bounds.start, end:bounds.end, width:plotWidth});
  bands.filter(b=>b.type==='day').forEach(b=>{ctx.fillStyle='rgba(255,255,255,.055)';ctx.fillRect(plotLeft+b.startX,0,b.endX-b.startX,h);});
  const now = Date.now();
  const nowRatio = Number.isFinite(bounds.start) && Number.isFinite(bounds.end) && bounds.end > bounds.start ? (now - bounds.start) / (bounds.end - bounds.start) : NaN;
  const nowX = Number.isFinite(nowRatio) ? plotLeft + Math.max(0, Math.min(1, nowRatio)) * plotWidth : NaN;
  if (Number.isFinite(nowX) && now >= bounds.start) {
    ctx.fillStyle='rgba(169,175,180,.14)';
    ctx.fillRect(plotLeft,0,Math.max(0, nowX-plotLeft),h);
  }
  ctx.strokeStyle='#34383b';ctx.lineWidth=1; ctx.font='12px system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';ctx.fillStyle='#a9afb4';ctx.textAlign='right';
  for(let j=0;j<=axis.count;j++){let yy=plotTop+j*plotHeight/axis.count;ctx.beginPath();ctx.moveTo(plotLeft,yy+.5);ctx.lineTo(w,yy+.5);ctx.stroke();let value=max-axis.step*j;ctx.fillText(formatAxisValue(value,axis.precision),plotLeft-8,yy+4);}
  const temperatureValues = title==='Temperature' ? series[0]?.values || [] : [];
  const showsFreezing = temperatureValues.some(value => Number.isFinite(value) && value <= 32) && temperatureValues.some(value => Number.isFinite(value) && value >= 32);
  if(showsFreezing){
    const freezingY=y(32);
    ctx.save();
    ctx.strokeStyle='#55b8e8';
    ctx.lineWidth=1.25;
    ctx.setLineDash([7,5]);
    ctx.beginPath();
    ctx.moveTo(plotLeft,freezingY+.5);
    ctx.lineTo(w-plotRight,freezingY+.5);
    ctx.stroke();
    ctx.restore();
  }
  Array.from({length:forecastDisplayDays},(_,index)=>addLocalDays(daily.time[0],index)).forEach(day=>{let ix=plotLeft+(SolarChart.toEpoch(day, bounds.timeZone)-bounds.start)/(bounds.end-bounds.start)*plotWidth;ctx.strokeStyle='#3c4145';ctx.beginPath();ctx.moveTo(ix,0);ctx.lineTo(ix,h);ctx.stroke();});
  const tracePoints = (context, points, smooth, moveToStart = true) => {
    if (!points.length) return;
    if (moveToStart) context.moveTo(points[0][0], points[0][1]);
    if (!smooth || points.length < 3) {
      points.slice(1).forEach(([px, py]) => context.lineTo(px, py));
      return;
    }
    // Monotone cubic interpolation smooths transitions without overshooting
    // the hourly samples, which keeps precipitation curves physically sane.
    const slopes = points.slice(0, -1).map((point, i) => {
      const next = points[i + 1];
      return (next[1] - point[1]) / Math.max(1, next[0] - point[0]);
    });
    const tangents = points.map((point, i) => {
      if (i === 0) return slopes[0];
      if (i === points.length - 1) return slopes[slopes.length - 1];
      if (slopes[i - 1] * slopes[i] <= 0) return 0;
      return (slopes[i - 1] + slopes[i]) / 2;
    });
    for (let i = 0; i < points.length - 1; i += 1) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const dx = Math.max(1, p2[0] - p1[0]);
      let m1 = tangents[i];
      let m2 = tangents[i + 1];
      const slope = slopes[i];
      if (slope === 0) { m1 = 0; m2 = 0; }
      else {
        const alpha = m1 / slope;
        const beta = m2 / slope;
        const magnitude = alpha * alpha + beta * beta;
        if (magnitude > 9) {
          const scale = 3 / Math.sqrt(magnitude);
          m1 = scale * alpha * slope;
          m2 = scale * beta * slope;
        }
      }
      context.bezierCurveTo(
        p1[0] + dx / 3, p1[1] + m1 * dx / 3,
        p2[0] - dx / 3, p2[1] - m2 * dx / 3,
        p2[0], p2[1]
      );
    }
  };
  series.forEach(s=>{
    const runs = [];
    let run = [];
    s.values.forEach((v, i) => {
      if (Number.isFinite(v)) run.push([x(i), y(v)]);
      else if (run.length) { runs.push(run); run = []; }
    });
    if (run.length) runs.push(run);
    if(!runs.length)return;
    const fillValue = s.fillTo === 'bottom' ? plotTop + plotHeight : y(s.fillTo ?? 0);
    if(s.fill){
      ctx.fillStyle=s.fill;
      runs.forEach(points=>{
        ctx.beginPath();
        ctx.moveTo(points[0][0], fillValue);
        ctx.lineTo(points[0][0], points[0][1]);
        tracePoints(ctx, points, s.smooth, false);
        ctx.lineTo(points[points.length-1][0], fillValue);
        ctx.closePath();
        ctx.fill();
      });
    }
    ctx.strokeStyle=s.color;ctx.lineWidth=2;
    runs.forEach(points=>{
      ctx.beginPath();
      tracePoints(ctx, points, s.smooth);
      ctx.stroke();
    });
    if(s.wind){ctx.fillStyle=s.color;ctx.strokeStyle=s.color;ctx.lineWidth=2.4;for(let i=6;i<s.values.length;i+=6){if(!Number.isFinite(s.values[i]))continue;let px=x(i),py=y(s.values[i]),a=(Number(s.directions?.[i]||0)-90)*Math.PI/180;const ux=Math.cos(a),uy=Math.sin(a),vx=-uy,vy=ux;ctx.beginPath();ctx.moveTo(px-ux*9.6,py-uy*9.6);ctx.lineTo(px+ux*1.2,py+uy*1.2);ctx.stroke();ctx.beginPath();ctx.moveTo(px+ux*12,py+uy*12);ctx.lineTo(px+ux*1.2+vx*5.4,py+uy*1.2+vy*5.4);ctx.lineTo(px+ux*1.2-vx*5.4,py+uy*1.2-vy*5.4);ctx.closePath();ctx.fill();}}
  });
  if (Number.isFinite(nowX)) {
    ctx.save();
    ctx.strokeStyle='#e2e6e9';
    ctx.lineWidth=1.25;
    ctx.beginPath();
    ctx.moveTo(Math.round(nowX)+.5,0);
    ctx.lineTo(Math.round(nowX)+.5,h);
    ctx.stroke();
    ctx.restore();
  }
  tooltipGroup.attach({canvas, hourly, series, tooltip:tip, plotLeft, plotRight, plotTop, plotBottom, plotMin:min, plotMax:max, plotStart:bounds.start, plotEnd:bounds.end, plotTimeZone:bounds.timeZone, formatTimestamp:value=>new Date(value).toLocaleTimeString([], {hour:'numeric'}), crosshairColor:'#56616a', crosshairWidth:2, crosshairDash:[]});
  bindChartHover(wrap, canvas, hourly, bounds);
}

function bindChartHover(wrap, canvas, hourly, bounds) {
  const times = (hourly.time || []).map(value => SolarChart.toEpoch(value, bounds.timeZone)).filter(Number.isFinite);
  if (!times.length) return;
  const nearest = target => {
    let best = 0, distance = Infinity;
    times.forEach((time, index) => { const next = Math.abs(time - target); if (next < distance) { best = index; distance = next; } });
    return best;
  };
  const hover = event => {
    const rect = canvas.getBoundingClientRect();
    const plotLeft = 38, plotRight = 4, plotWidth = Math.max(1, rect.width - plotLeft - plotRight);
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left - plotLeft) / plotWidth));
    const target = bounds.start + ratio * (bounds.end - bounds.start);
    tooltipGroup.setIndex(nearest(target), event);
  };
  wrap.addEventListener('mousemove', hover, true);
  wrap.addEventListener('pointermove', hover, true);
  wrap.addEventListener('click', hover, true);
}

function addChart(title, series, hourly, daily) { const card=document.createElement('section');card.className='chart-card';card.innerHTML=`<div class="chart-wrap"><canvas></canvas><div class="tip"></div></div><div class="legend">${series.map(s=>`<span><i style="background:${s.color}"></i>${s.legend || s.name}</span>`).join('')}</div>`;document.querySelector('#charts').append(card);drawChart(card.querySelector('canvas'),title,series,hourly,daily); }

async function load(location=activeLocation, options={}) {
  const requestedLocationKey = location ? locationKey(location) : forecastDataLocationKey;
  const refreshMs = refreshOptions.find(option => option.value === (document.querySelector('#refresh-interval')?.value || '1hr'))?.ms || refreshOptions[1].ms;
  const hasCurrentForecast = Boolean(forecastDataCache && forecastDataLocationKey === requestedLocationKey);
  const forecastAge = hasCurrentForecast && Number.isFinite(Number(forecastDataCache.fetched_at)) ? Date.now() - Number(forecastDataCache.fetched_at) * 1000 : Infinity;
  const shouldFetch = !hasCurrentForecast || sourceSettingsDirty || (!options.uiOnly && forecastAge >= refreshMs);
  let data = forecastDataCache;
  let marine = marineDataCache;
  if (shouldFetch) {
    const query = location ? new URLSearchParams({lat: location.latitude, lon: location.longitude, tz: location.timezone, name: location.displayName || location.name || 'Selected location'}) : new URLSearchParams();
    const params = query.toString() ? `?${query.toString()}` : '';
    const response=await fetch(`/api/forecast${params}`); data=await response.json(); if(data.error) throw Error(data.error);
    try {
      const marineResponse=await fetch(`/api/marine?lat=${encodeURIComponent(location?.latitude ?? data.latitude)}&lon=${encodeURIComponent(location?.longitude ?? data.longitude)}&tz=${encodeURIComponent(data.timezone)}`, {cache:'no-store'});
      marine=await marineResponse.json();
    } catch (_) { marine=null; }
    forecastDataCache = data;
    forecastDataLocationKey = location ? locationKey(location) : `coord:${data.latitude},${data.longitude}`;
    marineDataCache = marine;
    sourceSettingsDirty = false;
  }
  if (!data) throw Error('No forecast data is available for this location.');
  const d=data.daily,h=data.hourly; d.timezone=data.timezone; h.timezone=data.timezone;
  const locationName = data.location_name || location?.displayName || 'Local';
  document.querySelector('#location').textContent=locationName;
  setDocumentTitle(locationName);
  renderFavoriteToggle();
  renderFavorites();
  const radarLocation = location || {latitude:data.latitude, longitude:data.longitude, timezone:data.timezone, name:locationName};
  loadedLocation = radarLocation;
  if (document.querySelector('#radar-view')?.classList.contains('active') && locationKey(radarLocation) !== radarLocationKey) updateRadar(radarLocation);
  const dataStatus = document.querySelector('#data-status');
  if (dataStatus) {
    dataStatus.hidden = !data.stale;
    dataStatus.textContent = data.stale ? `Weather data is stale. Last updated ${new Date(data.fetched_at*1000).toLocaleString()}. Fresh providers are currently unavailable.` : '';
    dataStatus.className = data.stale ? 'data-status stale' : 'data-status';
  }
  document.querySelector('#source').textContent=`Source: ${data.source}${data.coverage_note ? ` — ${data.coverage_note}` : ''}`;
  const attribution = document.querySelector('#data-attribution');
  if (attribution) {
    const staleRemoved = String(data.source || '').replace(/ \(stale cache\)$/, '');
    const isFallback = / fallback$/.test(staleRemoved);
    const provider = staleRemoved.replace(/ fallback$/, '');
    const urls = {'Open-Meteo':'https://open-meteo.com/', 'WeatherAPI.com':'https://www.weatherapi.com/', 'NOAA/NWS':'https://www.weather.gov/', 'Pirate Weather':'https://pirateweather.net/'};
    const url = urls[provider];
    attribution.innerHTML = url ? `Weather data by <a href="${url}" target="_blank" rel="noreferrer">${escapeHtml(provider)}</a>${isFallback ? ' (fallback)' : ''}.` : `Weather data by ${escapeHtml(provider)}${isFallback ? ' (fallback)' : ''}.`;
  }
  forecastFetchedAt = Number(data.fetched_at) * 1000;
  const availableDays = d.time || [];
  const dayCards = availableDays.map((day,i)=>`<article class="day"><div class="date">${fmtDay(day)}</div><div class="temps"><span class="high">${Math.round(d.temperature_2m_max[i])}°</span><span class="divider">|</span><span class="low">${Math.round(d.temperature_2m_min[i])}°</span></div><div class="condition-icon">${weatherIconSvg(d.weather_code[i],true)}</div><div class="condition">${weatherText(d.weather_code[i])}</div><div class="precip"><img class="wu-small-icon" src="https://www.wunderground.com/wu-static/images/icons/rain-drop.0adb3d09.svg" alt="Precipitation"> ${d.precipitation_sum[i].toFixed(2)} in</div><div class="sun"><span><img class="wu-small-icon" src="https://www.wunderground.com/wu-static/images/icons/sunrise.315587f4.svg" alt="Sunrise"> ${fmtTime(d.sunrise[i])}</span><span><img class="wu-small-icon" src="https://www.wunderground.com/wu-static/images/icons/sunset.48c510d4.svg" alt="Sunset"> ${fmtTime(d.sunset[i])}</span></div></article>`);
  if (availableDays.length && availableDays.length < forecastDisplayDays) {
    for (let index = availableDays.length; index < forecastDisplayDays; index += 1) {
      const day = addLocalDays(availableDays[0], index);
      dayCards.push(`<article class="day unavailable-day"><div class="date">${fmtDay(day)}</div><div class="unavailable-label">Forecast unavailable</div></article>`);
    }
  }
  document.querySelector('#days').innerHTML=dayCards.join('');
  renderAstronomy(d, marine);
  document.querySelector('#charts').innerHTML='';
  tooltipGroup?.clear();
  tooltipGroup = WUChartTooltips.createSynchronizedTooltips();
  addChart('Temperature', [{name:'Temp',legend:'Temperature (°F)',color:colors.temp,unit:' °F',values:h.temperature_2m},{name:'Feels like',legend:'Feels Like (°F)',color:colors.feels,unit:' °F',values:h.apparent_temperature},{name:'Dew point',legend:'Dew Point (°F)',color:colors.dew,unit:' °F',values:h.dew_point_2m}],h,d);
  addChart('Moisture & cloud cover', [{name:'Humidity',legend:'Humidity %',color:colors.humidity,unit:'%',values:h.relative_humidity_2m},{name:'Cloud',legend:'Cloud Cover %',color:colors.cloud,unit:'%',fill:'rgba(200,200,200,.42)',values:h.cloud_cover},{name:'Pressure',legend:'Pressure (in)',color:colors.pressure,unit:' in',values:h.pressure_msl.map(value=>Number(value)*0.02952998)}],h,d);
  addChart('Precipitation probability', [{name:'Chance',legend:'Chance of Precipitation %',color:colors.precip,unit:'%',fill:'rgba(61,120,212,.42)',smooth:true,values:h.precipitation_probability}],h,d);
  addChart('Precipitation', [{name:'Precip total',legend:'Precip Total (in)',color:'#2f64b7',unit:' in',decimals:2,fill:'rgba(47,100,183,.48)',smooth:true,values:h.precipitation},{name:'Liquid',legend:'Hourly Liquid Precip (in)',color:'#6ca653',unit:' in',decimals:2,fill:'rgba(108,166,83,.24)',smooth:true,values:h.rain||[]}],h,d);
  addChart('Wind speed', [{name:'Wind',legend:'Wind Speed (mph)',color:colors.wind,values:h.wind_speed_10m,directions:h.wind_direction_10m,wind:true,formatValue:(v,i)=>{const direction=windDirection(h.wind_direction_10m?.[i]);return `${Number(v).toFixed(0)} mph${direction ? ` ${direction}` : ''}`;}}],h,d);
  const marineTimes = marine?.hourly?.time || [], marineHeights = marine?.hourly?.sea_level_height_msl || [];
  const marineByEpoch = new Map(marineTimes.map((time,index)=>[new Date(time).getTime(), marineHeights[index] == null ? NaN : Number(marineHeights[index])]));
  const tideValues = h.time.map(time => marineByEpoch.get(new Date(time).getTime()));
  const usableTideSamples = marineHeights.filter(value => value != null && Number.isFinite(Number(value))).length;
  if (usableTideSamples >= 6 && tideValues.some(value => Number.isFinite(value))) addChart('Tide height', [{name:'Tide',legend:'Tide Height (ft)',color:'#3d78d4',unit:' ft',decimals:2,values:tideValues.map(value => Number.isFinite(value) ? value * 3.28084 : NaN)}],h,d);
  pageRenderedAt = Date.now();
  setRefreshStatus('');
  renderFreshness();
  if (!options.uiOnly) scheduleRefresh(document.querySelector('#refresh-interval')?.value || '1hr');
}
function resultLabel(result) { return [result.name, result.admin1, result.country].filter(Boolean).join(', '); }
function showLocationResults(results) {
  const box=document.querySelector('#location-results');
  box.innerHTML=results.length ? results.map((result,i)=>`<button type="button" class="location-result" data-index="${i}">${resultLabel(result)}</button>`).join('') : '<span class="location-empty">No locations found</span>';
  results.forEach((result,i)=>box.querySelector(`[data-index="${i}"]`)?.addEventListener('click',()=>{
    activeLocation={...result,displayName:resultLabel(result)};
    localStorage.setItem('weather-location',JSON.stringify(activeLocation));
    setLocationUrl(activeLocation);
    box.innerHTML=''; document.querySelector('#location-search').value='';
    load().catch(e=>alert(e.message));
  }));
}
document.querySelector('#location-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const term=document.querySelector('#location-search').value.trim();
  if(term.length<2)return;
  const box=document.querySelector('#location-results'); box.textContent='Searching…';
  try { const response=await fetch(`/api/geocode?q=${encodeURIComponent(term)}`); const data=await response.json(); if(data.error)throw Error(data.error); showLocationResults(data.results||[]); }
  catch(error) { box.textContent=error.message; }
});
async function resolveUrlLocation() {
  const params = new URLSearchParams(window.location.search);
  const requestedId = params.get('id');
  if (requestedId) {
    const response = await fetch(`/api/location?id=${encodeURIComponent(requestedId)}`);
    const data = await response.json();
    if (data.error) throw Error(data.error);
    if (!data.latitude || !data.longitude) throw Error(`Location ID “${requestedId}” was not found`);
    return { ...data, displayName: resultLabel(data) };
  }
  const requested = params.get('location');
  if (!requested) return null;
  const response = await fetch(`/api/geocode?q=${encodeURIComponent(requested)}`);
  const data = await response.json();
  if (data.error) throw Error(data.error);
  const result = data.results?.[0];
  if (!result) throw Error(`No location found for “${requested}”`);
  return { ...result, displayName: resultLabel(result) };
}

async function start() {
  installFreshnessClock();
  installRefreshControl();
  initViewTabs();
  await installSourceTests();
  installRadarControls();
  document.addEventListener('visibilitychange', refreshWhenVisible);
  window.addEventListener('focus', refreshWhenVisible);
  document.querySelector('#favorite-toggle')?.addEventListener('click', toggleCurrentFavorite);
  renderFavorites();
  try {
    activeLocation = await resolveUrlLocation();
    if (activeLocation) localStorage.setItem('weather-location', JSON.stringify(activeLocation));
  } catch (error) {
    document.querySelector('#location').textContent='Location unavailable';
    setRefreshStatus(error.message);
    setDocumentTitle('Location unavailable');
    return;
  }
  if (!activeLocation) {
    try { activeLocation=JSON.parse(localStorage.getItem('weather-location')||'null'); } catch (_) { activeLocation=null; }
  }
  document.querySelector('#refresh').onclick=()=>load(activeLocation).catch(e=>alert(e.message));
  load().catch(e=>{document.querySelector('#location').textContent='Forecast unavailable';setRefreshStatus(e.message);showSourceConfigAlert();});
}

start();
