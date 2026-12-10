import { offset } from './route.mjs';
import { basemaps, basemapTileUrl, fallbackBasemap } from './basemaps.mjs';

const rad = Math.PI / 180;
const tileSize = 256;
const zoomRange = [2, 19];

function project(point, world) {
  const lat = Math.max(-85.05, Math.min(85.05, point.lat));
  return [(point.lon + 180) / 360 * world, (1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2 * world];
}

function unproject(x, y, world) {
  return { lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / world))) / rad, lon: ((x / world * 360 % 360 + 360) % 360) - 180 };
}

export function createMap(canvas, onPick, onBasemap) {
  const context = canvas.getContext('2d');
  const tiles = new Map();
  let scene = null;
  let view = null;
  let zoom = 15;
  let picking = false;
  let gesture = null;
  let pendingFrame = 0;
  let size = { width: 0, height: 0 };
  let basemap = null;

  function schedule() {
    if (!pendingFrame) pendingFrame = requestAnimationFrame(draw);
  }

  function announce(state, status) {
    onBasemap({ id: state.id, provider: state.provider, status, fallbackFrom: state.fallbackFrom });
  }

  function clearBasemapTimer(state) {
    if (!state) return;
    clearTimeout(state.timer);
    state.timer = null;
  }

  function useBasemap(id, key, fallbackFrom = '') {
    clearBasemapTimer(basemap);
    tiles.clear();
    basemap = { id, key, provider: basemaps[id], fallbackFrom, timer: null, ready: false, failed: false, failures: 0 };
    announce(basemap, 'loading');
    schedule();
  }

  function checkFirstFrame(state) {
    if (state !== basemap || !scene?.live || state.ready || state.failed) return;
    clearBasemapTimer(state);
    if (!state.fallbackFrom) useBasemap(fallbackBasemap(state.id), state.key, state.id);
    else {
      state.failed = true;
      announce(state, 'failed');
    }
  }

  function markBaseReady(state) {
    if (state.ready) return;
    state.ready = true;
    clearBasemapTimer(state);
    announce(state, 'ready');
  }

  function tileImage(state, layer, z, x, y) {
    const key = `${layer}/${z}/${x}/${y}`;
    if (tiles.has(key)) return tiles.get(key);
    const image = new Image();
    image.onload = () => {
      if (state !== basemap) return;
      if (scene?.live && layer === state.provider.layers[0] && image.naturalWidth) markBaseReady(state);
      schedule();
    };
    image.onerror = () => {
      if (state !== basemap || !scene?.live || layer !== state.provider.layers[0]) return;
      if (++state.failures >= 3) checkFirstFrame(state);
    };
    tiles.set(key, image);
    if (tiles.size > 300) tiles.delete(tiles.keys().next().value);
    image.src = basemapTileUrl(layer, z, x, y, state.key);
    return image;
  }

  function drawTiles(world, left, top, width, height) {
    if (!basemap) return;
    const state = basemap;
    const z = Math.min(state.provider.maxNativeZoom, Math.ceil(zoom));
    const count = 2 ** z;
    const side = world / count;
    const endX = Math.floor((left + width) / side);
    const endY = Math.min(count - 1, Math.floor((top + height) / side));
    if (!state.ready && !state.failed && state.timer === null) {
      state.timer = setTimeout(() => checkFirstFrame(state), 12_000);
    }
    let hasBase = false;
    for (const [index, layer] of state.provider.layers.entries()) {
      for (let y = Math.max(0, Math.floor(top / side)); y <= endY; y++) {
        for (let x = Math.floor(left / side); x <= endX; x++) {
          const image = tileImage(state, layer, z, (x % count + count) % count, y);
          if (!image.complete || !image.naturalWidth) continue;
          context.drawImage(image, Math.floor(x * side - left), Math.floor(y * side - top), Math.ceil(side) + 1, Math.ceil(side) + 1);
          if (index === 0) hasBase = true;
        }
      }
    }
    if (hasBase) markBaseReady(state);
  }

  function draw() {
    pendingFrame = 0;
    if (!scene || !size.width || !size.height) return;
    const { width, height } = size;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.fillStyle = '#17262c';
    context.fillRect(0, 0, width, height);
    const world = tileSize * 2 ** zoom;
    const [viewX, viewY] = project(view, world);
    const left = viewX - width / 2;
    const top = viewY - height / 2;
    const screen = point => {
      const [x, y] = project(point, world);
      const delta = x - viewX;
      return [((delta + world * 1.5) % world) - world / 2 + width / 2, y - top];
    };
    if (scene.live) drawTiles(world, left, top, width, height);
    else {
      context.strokeStyle = '#22363d';
      context.lineWidth = 1;
      context.beginPath();
      for (let x = ((-left % 32) + 32) % 32; x < width; x += 32) { context.moveTo(x, 0); context.lineTo(x, height); }
      for (let y = ((-top % 32) + 32) % 32; y < height; y += 32) { context.moveTo(0, y); context.lineTo(width, y); }
      context.stroke();
    }
    const line = (points, color, lineWidth) => {
      if (!points.length) return;
      context.beginPath();
      context.moveTo(...screen(points[0]));
      for (const point of points.slice(1)) context.lineTo(...screen(point));
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.stroke();
    };
    context.lineCap = 'round';
    context.lineJoin = 'round';
    const [cx, cy] = screen(scene.center);
    context.beginPath();
    for (let step = 0; step < 96; step++) {
      const angle = step * Math.PI / 48;
      const point = screen(offset(scene.center, Math.cos(angle) * scene.radius, Math.sin(angle) * scene.radius));
      if (step === 0) context.moveTo(...point);
      else context.lineTo(...point);
    }
    context.closePath();
    context.fillStyle = '#6acdc21d';
    context.fill();
    context.setLineDash([5, 6]);
    context.strokeStyle = '#82d4c8';
    context.lineWidth = 1.65;
    context.stroke();
    context.setLineDash([]);
    context.beginPath();
    for (const [a, b] of scene.roads) {
      context.moveTo(...screen(a));
      context.lineTo(...screen(b));
    }
    context.strokeStyle = '#66838c';
    context.lineWidth = 1.7;
    context.stroke();
    if (scene.route.length) {
      line(scene.route, '#172725', 7.5);
      line(scene.route, '#d6fa6a', 3.75);
    }
    context.beginPath();
    context.moveTo(cx - 5, cy); context.lineTo(cx + 5, cy);
    context.moveTo(cx, cy - 5); context.lineTo(cx, cy + 5);
    context.strokeStyle = '#e3f9f5';
    context.lineWidth = 2;
    context.stroke();
    if (scene.route.length) {
      context.beginPath();
      context.arc(...screen(scene.route[0]), 5, 0, 2 * Math.PI);
      context.fillStyle = '#172725';
      context.fill();
      context.strokeStyle = '#d6fa6a';
      context.lineWidth = 2.5;
      context.stroke();
    }
  }

  function fit() {
    if (!scene || !size.width || !size.height) return;
    view = scene.center;
    const projected = project(offset(view, scene.radius, 0), tileSize);
    const center = project(view, tileSize);
    const edge = Math.abs(projected[0] - center[0]);
    const radiusAtZero = Math.min(edge, tileSize - edge);
    zoom = Math.max(zoomRange[0], Math.min(zoomRange[1], Math.log2(Math.min(size.width, size.height) * .405 / radiusAtZero)));
    schedule();
  }

  new ResizeObserver(([entry]) => {
    const first = !size.width;
    size = { width: entry.contentRect.width, height: entry.contentRect.height };
    if (first) fit();
    schedule();
  }).observe(canvas);

  canvas.addEventListener('pointerdown', event => {
    if (!view || event.button !== 0 || gesture) return;
    const world = tileSize * 2 ** zoom;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: project(view, world), moved: false };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    const world = tileSize * 2 ** zoom;
    const y = Math.max(0, Math.min(world, gesture.origin[1] - dy));
    view = unproject(gesture.origin[0] - dx, y, world);
    schedule();
  });
  canvas.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    if (picking && !gesture.moved) {
      const world = tileSize * 2 ** zoom;
      const rect = canvas.getBoundingClientRect();
      const [x, y] = project(view, world);
      onPick(unproject(x + event.clientX - rect.left - size.width / 2, y + event.clientY - rect.top - size.height / 2, world));
    }
    gesture = null;
  });
  canvas.addEventListener('pointercancel', () => { gesture = null; });

  return {
    set(next, recenter = false) {
      scene = next;
      if (!scene.live) clearBasemapTimer(basemap);
      if (!view || recenter) fit();
      schedule();
    },
    setBasemap: useBasemap,
    centerTile(point, z) {
      const [x, y] = project(point, tileSize * 2 ** z);
      return { z, x: Math.floor(x / tileSize), y: Math.floor(y / tileSize) };
    },
    fit,
    zoomBy(delta) { zoom = Math.max(zoomRange[0], Math.min(zoomRange[1], zoom + delta)); schedule(); },
    pick(active) { picking = active; canvas.classList.toggle('picking', active); },
  };
}
