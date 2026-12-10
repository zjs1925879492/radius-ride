import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const read = name => readFile(new URL(name, import.meta.url), 'utf8');
const asInline = source => source.replace(/^import .* from ['"].*['"];\r?\n/gm, '').replace(/^export (?=(const|function) )/gm, '');
const safeScript = source => source.replace(/<\/script/gi, '<\\/script');
const [html, css, route, basemaps, map, demo, app, worker, snapshot] = await Promise.all([
  'index.html', 'style.css', 'route.mjs', 'basemaps.mjs', 'map.mjs', 'demo.mjs', 'app.mjs', 'compute.mjs', 'nanjing-roads.json',
].map(read));

const workerCode = [route, worker].map(asInline).join('\n');
const appCode = [route, basemaps, map, demo, app].map(asInline).join('\n');
const output = html
  .replace('<link rel="stylesheet" href="./style.css">', () => `<style>\n${css}</style>`)
  .replace('<script type="module" src="./app.mjs"></script>', () => [
    `<script id="route-worker" type="text/plain">\n${safeScript(workerCode)}</script>`,
    `<script id="osm-snapshot" type="application/json">${safeScript(snapshot)}</script>`,
    `<script type="module">\n${safeScript(appCode)}</script>`,
  ].join('\n  '));

if (process.argv.includes('--site')) {
  const directory = new URL('docs/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(new URL('index.html', directory), output, 'utf8'),
    writeFile(new URL('.nojekyll', directory), ''),
    copyFile(new URL('nanjing-radius-1000m.gpx', import.meta.url), new URL('nanjing-radius-1000m.gpx', directory)),
  ]);
} else {
  await writeFile(new URL('preview.html', import.meta.url), output, 'utf8');
}
