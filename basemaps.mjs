const osmAttribution = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
const tiandituAttribution = '© <a href="https://www.tianditu.gov.cn/">天地图</a>';

export const basemaps = {
  tdt: { name: '天地图矢量', layers: ['vec', 'cva'], needsKey: true, maxNativeZoom: 18, attribution: `${tiandituAttribution} · 路网 ${osmAttribution}` },
  tdtimg: { name: '天地图影像', layers: ['img', 'cia'], needsKey: true, maxNativeZoom: 18, attribution: `${tiandituAttribution} · 路网 ${osmAttribution}` },
  topo: { name: 'OpenTopoMap', layers: ['topo'], maxNativeZoom: 17, attribution: `${osmAttribution}, SRTM · © <a href="https://opentopomap.org/">OpenTopoMap</a> (CC BY-SA)` },
  osm: { name: 'OpenStreetMap', layers: ['osm'], maxNativeZoom: 19, attribution: osmAttribution },
};

export function normalizeTiandituKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return /^[a-zA-Z0-9_-]{16,128}$/.test(key) ? key : '';
}

export function fallbackBasemap(id) {
  return id === 'topo' ? 'osm' : 'topo';
}

export function basemapTileUrl(layer, z, x, y, key) {
  if (layer === 'topo') return `https://tile.opentopomap.org/${z}/${x}/${y}.png`;
  if (layer === 'osm') return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
  const params = new URLSearchParams({
    SERVICE: 'WMTS', REQUEST: 'GetTile', VERSION: '1.0.0', LAYER: layer, STYLE: 'default',
    TILEMATRIXSET: 'w', FORMAT: 'tiles', TILEMATRIX: z, TILEROW: y, TILECOL: x, tk: key,
  });
  return `https://t0.tianditu.gov.cn/${layer}_w/wmts?${params}`;
}

export async function checkTiandituKey(key, id, { z, x, y }, signal) {
  const controller = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  await Promise.all(basemaps[id].layers.map(layer => new Promise((resolve, reject) => {
    const image = new Image();
    const settle = error => {
      controller.removeEventListener('abort', abort);
      image.onload = image.onerror = null;
      if (error) reject(error);
      else resolve();
    };
    const failed = () => settle(new Error('天地图瓦片加载失败。请检查 Key 是否已授权当前站点。'));
    const abort = () => {
      settle(controller.reason);
      image.removeAttribute('src');
    };
    if (controller.aborted) { abort(); return; }
    controller.addEventListener('abort', abort, { once: true });
    image.onload = () => {
      if (image.naturalWidth === 256 && image.naturalHeight === 256) settle();
      else failed();
    };
    image.onerror = failed;
    image.src = basemapTileUrl(layer, z, x, y, key);
  })));
}
