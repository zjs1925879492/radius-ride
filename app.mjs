import { initialCenter, makeDemo } from './demo.mjs';
import { basemaps, checkTiandituKey, normalizeTiandituKey } from './basemaps.mjs';
import { createMap } from './map.mjs';
import { distance, toGpx } from './route.mjs';

const byId = id => document.getElementById(id);
const radiusInput = byId('radius');
const latInput = byId('lat');
const lonInput = byId('lon');
const generate = byId('generate');
const download = byId('download');
const status = byId('status');
const inlineWorker = byId('route-worker');
const workerUrl = inlineWorker
  ? URL.createObjectURL(new Blob([inlineWorker.textContent], { type: 'text/javascript' }))
  : new URL('./compute.mjs', import.meta.url);
const number = new Intl.NumberFormat('zh-CN');
const demoData = makeDemo(initialCenter);
const sources = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const mapSelect = byId('basemap-provider');
const mapDialog = byId('basemap-dialog');
const mapKeyInput = byId('tianditu-key');
const mapKeyStatus = byId('basemap-key-status');
const savedKeyName = 'radius-ride.tianditu-browser-key';
const map = createMap(byId('map'), point => {
  writeCenter(point);
  setPicking(false);
  changeSettings();
}, showBasemap);

let mode = '';
let worker = null;
let controller = null;
let pending = 0;
let seed = 0;
let cached = null;
let snapshot = byId('osm-snapshot') ? JSON.parse(byId('osm-snapshot').textContent) : null;
let scene = { center: initialCenter, radius: 1000, live: true, roads: [], route: [] };
let best = null;
let projectMapKey = '';
let browserMapKey = readSavedMapKey();
let currentBasemap = null;
let pendingBasemap = 'tdt';
let changedBasemap = false;
let keyValidation = null;

function readSavedMapKey() {
  try { return normalizeTiandituKey(localStorage.getItem(savedKeyName)); } catch { return ''; }
}

function storeMapKey(key) {
  try {
    if (key) localStorage.setItem(savedKeyName, key);
    else localStorage.removeItem(savedKeyName);
  } catch {
    // Storage can be disabled in a private window or a file preview.
  }
}

async function readProjectMapKey() {
  if (location.protocol === 'file:') return '';
  const url = location.hostname === 'zjs1925879492.github.io' && location.pathname.startsWith('/radius-ride/')
    ? 'https://radius-ride.pages.dev/map-config.json'
    : './map-config.json';
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3500), credentials: 'omit' });
    if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
      return normalizeTiandituKey((await response.json()).tiandituKey);
    }
  } catch {
    // The public configuration is optional. OpenTopoMap works without a key.
  }
  return '';
}

function activeMapKey() {
  return browserMapKey || projectMapKey;
}

function showBasemap(selection) {
  currentBasemap = selection;
  mapSelect.value = selection.id;
  updateMapLabels();
}

function updateMapLabels() {
  const live = mode === 'live';
  const attribution = byId('attribution');
  const notice = byId('basemap-notice');
  byId('basemap-controls').hidden = !live;
  if (!live) attribution.textContent = '模拟路网 · 仅供演示';
  else attribution.innerHTML = currentBasemap?.provider.attribution ?? `路网 ${basemaps.osm.attribution}`;

  const { status: stage, fallbackFrom, provider } = currentBasemap ?? {};
  let message = '';
  if (live && stage === 'failed') message = '底图未能加载，轨迹仍可查看。';
  else if (live && fallbackFrom) {
    message = stage === 'ready'
      ? `${basemaps[fallbackFrom].name}暂不可用，已切换到 ${provider.name}。`
      : `正在尝试备用底图 ${provider.name}…`;
  }
  notice.textContent = message;
  notice.hidden = !message;
}

function openMapSettings(provider) {
  pendingBasemap = provider === 'tdtimg' ? 'tdtimg' : 'tdt';
  mapKeyInput.value = '';
  mapKeyStatus.textContent = '';
  byId('clear-tianditu-key').hidden = !browserMapKey;
  mapDialog.showModal();
}

function selectBasemap(id) {
  const key = activeMapKey();
  if (basemaps[id].needsKey && !key) {
    mapSelect.value = currentBasemap?.id ?? 'topo';
    openMapSettings(id);
    return;
  }
  changedBasemap = true;
  map.setBasemap(id, key);
}

function meters(value) {
  return `${number.format(Math.round(value))} m`;
}

function selectedCenter() {
  if (mode === 'demo') return initialCenter;
  if (!latInput.validity.valid || !lonInput.validity.valid) return null;
  return { lat: latInput.valueAsNumber, lon: lonInput.valueAsNumber };
}

function writeCenter(point) {
  latInput.value = Math.max(-84, Math.min(84, point.lat)).toFixed(6);
  lonInput.value = point.lon.toFixed(6);
}

function setPicking(value) {
  byId('pick').setAttribute('aria-pressed', String(value));
  byId('pick').textContent = value ? '点击地图设中心' : '在地图上选中心';
  map.pick(value);
}

function showResult(result) {
  byId('distance').textContent = result ? (result.length / 1000).toFixed(2) : '—';
  byId('farthest').textContent = result ? meters(result.farthest) : '—';
  byId('repeat').textContent = result ? String(result.repeat) : '—';
  byId('loop').textContent = result ? '已回到起点' : '—';
  download.disabled = !result || mode === 'demo';
  generate.textContent = result ? '再试一条' : '寻找闭环';
}

function cancel() {
  pending++;
  controller?.abort();
  worker?.terminate();
  controller = null;
  worker = null;
  generate.disabled = false;
}

function changeSettings() {
  cancel();
  const center = selectedCenter();
  const radius = radiusInput.valueAsNumber;
  byId('radius-value').textContent = meters(radius);
  best = null;
  showResult(null);
  if (mode === 'live') byId('data-label').textContent = 'OpenStreetMap 路网';
  if (!center) { status.textContent = '请输入有效的纬度和经度。'; return; }
  scene = { center, radius, live: mode === 'live', roads: [], route: [] };
  map.set(scene, true);
  status.textContent = '设置已更新，可以开始寻找闭环。';
}

function setMode(next) {
  if (next === mode) return;
  mode = next;
  const live = mode === 'live';
  byId('demo').setAttribute('aria-pressed', String(!live));
  byId('live').setAttribute('aria-pressed', String(live));
  byId('coordinates').hidden = !live;
  latInput.disabled = !live;
  lonInput.disabled = !live;
  byId('data-label').textContent = live ? 'OpenStreetMap 路网' : '模拟路网';
  updateMapLabels();
  setPicking(false);
  changeSettings();
  findLoop();
}

async function fetchRoads(center, radius, signal) {
  const reach = radius + 50;
  if (distance(center, initialCenter) + radius <= 1040) {
    if (!snapshot) {
      const response = await fetch('./nanjing-roads.json', { signal });
      if (response.ok) snapshot = await response.json();
    }
    if (snapshot) return { dataset: snapshot, label: '南京玄武门 · OSM 快照' };
  }
  if (cached && distance(center, cached.center) + radius <= cached.reach) return cached;
  const query = `[out:json][timeout:12];way(around:${reach},${center.lat},${center.lon})[highway]->.roads;rel(bw.roads)[type~"^restriction"]->.limits;(.roads;node(w.roads);.limits;);out body;`;
  for (const source of sources) {
    try {
      const url = `${source}?${new URLSearchParams({ data: query })}`;
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(16_000)]) });
      if (!response.ok) continue;
      const dataset = await response.json();
      if (!Array.isArray(dataset.elements) || dataset.remark) continue;
      cached = { center, reach, dataset, label: 'OpenStreetMap 路网' };
      return cached;
    } catch (error) {
      signal.throwIfAborted();
    }
  }
  throw new Error('没能获取完整的 OpenStreetMap 路网。可以重试，或切回模拟路网体验。');
}

function search(dataset, center, radius, signal) {
  return new Promise((resolve, reject) => {
    worker = new Worker(workerUrl, { type: inlineWorker ? 'classic' : 'module' });
    worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
    worker.onerror = () => reject(new Error('路线计算未能启动，请重试。'));
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    worker.postMessage({ dataset, center, radius, seed: ++seed });
  });
}

async function findLoop() {
  const center = selectedCenter();
  if (!center) return;
  const radius = radiusInput.valueAsNumber;
  cancel();
  controller = new AbortController();
  const job = pending;
  generate.disabled = true;
  setPicking(false);
  const signal = controller.signal;
  status.textContent = mode === 'live' ? '正在读取 OpenStreetMap 路网…' : '正在寻找闭环…';
  try {
    const source = mode === 'live' ? await fetchRoads(center, radius, signal) : { dataset: demoData, label: '模拟路网' };
    if (job !== pending) return;
    byId('data-label').textContent = source.label;
    status.textContent = '正在寻找闭环…';
    const { result, roads } = await search(source.dataset, center, radius, signal);
    if (job !== pending) return;
    const shorter = result && best && result.length <= best.length;
    if (result && !shorter) best = result;
    scene = { center, radius, live: mode === 'live', roads, route: best?.points ?? [] };
    map.set(scene);
    showResult(best);
    if (!best) status.textContent = '中心附近未找到符合规则的闭环。试试移动中心或加大半径。';
    else if (shorter || !result) status.textContent = '这次搜索没有超过当前结果，已保留更长的路线。';
    else if (mode === 'demo') status.textContent = '模拟结果仅供演示。切到真实路网后可下载 GPX。';
    else status.textContent = `路线起点距中心 ${meters(best.snap)}。实骑以现场标识为准。`;
  } catch (error) {
    if (job === pending) status.textContent = error?.message ?? '路线计算已中断。';
  } finally {
    if (job === pending) {
      worker?.terminate();
      worker = null;
      controller = null;
      generate.disabled = false;
    }
  }
}

byId('settings').addEventListener('submit', event => { event.preventDefault(); findLoop(); });
byId('settings').addEventListener('invalid', event => {
  if (event.target === latInput || event.target === lonInput) byId('coordinate-fields').open = true;
}, true);
byId('demo').addEventListener('click', () => setMode('demo'));
byId('live').addEventListener('click', () => setMode('live'));
byId('pick').addEventListener('click', () => {
  const picking = byId('pick').getAttribute('aria-pressed') === 'false';
  setPicking(picking);
  if (picking) byId('map').scrollIntoView({ block: 'nearest' });
});
byId('zoom-in').addEventListener('click', () => map.zoomBy(1));
byId('zoom-out').addEventListener('click', () => map.zoomBy(-1));
byId('fit').addEventListener('click', () => map.fit());
mapSelect.addEventListener('change', () => selectBasemap(mapSelect.value));
byId('basemap-settings').addEventListener('click', () => openMapSettings(currentBasemap?.id));
byId('close-basemap-dialog').addEventListener('click', () => mapDialog.close());
mapDialog.addEventListener('close', () => {
  keyValidation?.abort();
  keyValidation = null;
  byId('save-tianditu-key').disabled = false;
  mapKeyInput.value = '';
});
byId('clear-tianditu-key').addEventListener('click', () => {
  keyValidation?.abort();
  browserMapKey = '';
  storeMapKey('');
  selectBasemap(projectMapKey ? 'tdt' : 'topo');
  mapDialog.close();
});
byId('basemap-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (keyValidation) return;
  const key = normalizeTiandituKey(mapKeyInput.value);
  if (!key) { mapKeyStatus.textContent = '请填写天地图浏览器端 Key。'; return; }
  const validation = new AbortController();
  keyValidation = validation;
  const save = byId('save-tianditu-key');
  save.disabled = true;
  mapKeyStatus.textContent = '正在验证底图和中文注记…';
  try {
    await checkTiandituKey(key, pendingBasemap, map.centerTile(initialCenter, 16), validation.signal);
    if (validation.signal.aborted || !mapDialog.open) return;
    browserMapKey = key;
    storeMapKey(key);
    selectBasemap(pendingBasemap);
    mapDialog.close();
  } catch (error) {
    if (!validation.signal.aborted) mapKeyStatus.textContent = error?.name === 'TimeoutError' ? '瓦片请求超时，请重试。' : error.message;
  } finally {
    if (keyValidation === validation) {
      keyValidation = null;
      save.disabled = false;
    }
  }
});
radiusInput.addEventListener('input', changeSettings);
latInput.addEventListener('input', changeSettings);
lonInput.addEventListener('input', changeSettings);
download.addEventListener('click', () => {
  if (!best || mode !== 'live') return;
  const url = URL.createObjectURL(new Blob([toGpx(best, scene.radius)], { type: 'application/gpx+xml' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `radius-ride-${scene.radius}m.gpx`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});
if (browserMapKey) map.setBasemap('tdt', browserMapKey);
setMode('live');
readProjectMapKey().then(key => {
  projectMapKey = key;
  if (!changedBasemap && !browserMapKey) map.setBasemap(key ? 'tdt' : 'topo', key);
});
