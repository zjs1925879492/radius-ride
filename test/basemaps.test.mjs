import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basemapTileUrl, basemaps, checkTiandituKey, normalizeTiandituKey } from '../basemaps.mjs';
import { createMap } from '../map.mjs';

const center = { lat: 32.071492, lon: 118.7800241 };
const scene = { center, radius: 1000, live: true, roads: [], route: [center, { lat: 32.073, lon: 118.781 }, center] };
const exampleKey = 'project-browser-key-for-test';

function createCanvasHarness(t) {
  const images = [], draws = [], notices = [], frames = new Map(), timers = new Map();
  let nextId = 0;
  let onResize;
  const stubs = {
    window: { devicePixelRatio: 1 },
    requestAnimationFrame(callback) { frames.set(++nextId, callback); return nextId; },
    setTimeout(callback) { timers.set(++nextId, callback); return nextId; },
    clearTimeout(id) { timers.delete(id); },
    ResizeObserver: class { constructor(callback) { onResize = callback; } observe() {} },
    Image: class {
      constructor() { images.push(this); }
      load() { this.complete = true; this.naturalWidth = this.naturalHeight = 256; this.onload(); }
      fail() { this.complete = true; this.naturalWidth = 0; this.onerror(); }
      removeAttribute(name) { delete this[name]; }
    },
  };
  for (const [name, stub] of Object.entries(stubs)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: stub });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  const context = {
    setTransform() {}, fillRect() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, fill() {}, setLineDash() {},
    drawImage(image) { draws.push(new URL(image.src).searchParams.get('LAYER')); },
    stroke() { if (this.strokeStyle === '#d6fa6a' && this.lineWidth === 3.75) draws.push('route'); },
    arc(x, y) { draws.push([x, y]); },
  };
  const canvas = { getContext: () => context, addEventListener() {} };
  const map = createMap(canvas, () => {}, notice => notices.push(notice));
  map.set(scene, true);
  onResize([{ contentRect: { width: 640, height: 420 } }]);
  const render = () => {
    const work = [...frames.values()];
    if (work.length) draws.length = 0;
    frames.clear();
    for (const frame of work) frame();
  };
  return { map, images, notices, draw: draws, render, timers };
}

test('Web Mercator WMTS addresses carry the correct row, column and annotation layer', () => {
  assert.equal(normalizeTiandituKey(' invalid '), '');
  assert.equal(normalizeTiandituKey(` ${exampleKey} `), exampleKey);
  assert.deepEqual(basemaps.tdt.layers, ['vec', 'cva']);
  assert.deepEqual(basemaps.tdtimg.layers, ['img', 'cia']);
  const url = new URL(basemapTileUrl('cva', 16, 54392, 26599, exampleKey));
  assert.equal(url.origin + url.pathname, 'https://t0.tianditu.gov.cn/cva_w/wmts');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    SERVICE: 'WMTS', REQUEST: 'GetTile', VERSION: '1.0.0', LAYER: 'cva', STYLE: 'default',
    TILEMATRIXSET: 'w', FORMAT: 'tiles', TILEMATRIX: '16', TILEROW: '26599', TILECOL: '54392', tk: exampleKey,
  });
});

test('Canvas draws imagery, then Chinese annotations, then route and start marker', t => {
  const { map, images, draw, render, notices } = createCanvasHarness(t);
  map.setBasemap('tdtimg', exampleKey);
  assert.deepEqual(map.centerTile(center, 16), { z: 16, x: 54391, y: 26598 });
  render();
  for (const image of images) image.load();
  render();
  assert.ok(draw.includes('img') && draw.includes('cia'));
  assert.ok(draw.lastIndexOf('img') < draw.indexOf('cia') && draw.lastIndexOf('cia') < draw.indexOf('route'));
  assert.deepEqual(draw.at(-1).map(Math.round), [320, 210]);
  assert.equal(notices.at(-1).status, 'ready');
});

test('a blank first frame falls back once and retains route geometry when both providers fail', t => {
  const { map, images, draw, render, notices, timers } = createCanvasHarness(t);
  map.setBasemap('tdt', exampleKey);
  render();
  const first = images.filter(image => new URL(image.src).searchParams.get('LAYER') === 'vec');
  assert.ok(first.length >= 3);
  first.slice(0, 3).forEach(image => image.fail());
  assert.equal(notices.at(-1).id, 'topo');
  assert.equal(notices.at(-1).fallbackFrom, 'tdt');
  render();
  assert.equal(timers.size, 1);
  [...timers.values()][0]();
  render();
  assert.deepEqual(notices.map(notice => [notice.id, notice.status]), [['tdt', 'loading'], ['topo', 'loading'], ['topo', 'failed']]);
  assert.ok(draw.includes('route'));
  assert.deepEqual(draw.at(-1).map(Math.round), [320, 210]);
  map.setBasemap('topo', '');
  render();
  [...timers.values()][0]();
  assert.equal(notices.at(-1).id, 'osm');
  assert.equal(notices.at(-1).fallbackFrom, 'topo');
});

test('validating a custom key requires decoded tiles for both layers', async t => {
  const { images } = createCanvasHarness(t);
  const signal = new AbortController().signal;
  const valid = checkTiandituKey(exampleKey, 'tdt', { z: 16, x: 1, y: 1 }, signal);
  assert.deepEqual(images.map(image => new URL(image.src).searchParams.get('LAYER')), ['vec', 'cva']);
  images[0].load();
  images[1].load();
  await valid;
  const failed = checkTiandituKey(exampleKey, 'tdtimg', { z: 16, x: 1, y: 1 }, signal);
  images[2].load();
  images[3].fail();
  await assert.rejects(failed, /瓦片加载失败/);
});
