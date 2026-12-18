import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, root), 'utf8');
const ids = ['y2k', 'bauhaus', 'art-nouveau', 'surrealism', 'ukiyo-e'];

test('all five aligned WebP layers exist', async () => {
  await Promise.all(ids.map((id) => access(new URL(`assets/${id}.webp`, root))));
});

test('scene has the approved title, five sources and exact quadrant mapping', async () => {
  const html = await read('index.html');
  assert.match(html, /Aglaia，专为 Agent 设计的美学档案馆/);
  assert.match(html, /id="scene-canvas"/);
  for (const id of ids) assert.match(html, new RegExp(`data-layer="${id}"`));
  assert.match(html, /data-corner="top-left" data-style="bauhaus"/);
  assert.match(html, /data-corner="top-right" data-style="art-nouveau"/);
  assert.match(html, /data-corner="bottom-left" data-style="surrealism"/);
  assert.match(html, /data-corner="bottom-right" data-style="ukiyo-e"/);
});

test('style records include useful full-screen scenes and real archive routes', async () => {
  const [html, js] = await Promise.all([read('index.html'), read('app.js')]);
  for (const id of ids) assert.match(js, new RegExp(`id: '${id}'`));
  for (const path of ['/styles/y2k', '/styles/bauhaus', '/styles/art-nouveau', '/styles/surrealism', '/styles/ukiyo-e']) {
    assert.match(js, new RegExp(path));
  }
  assert.match(js, /prompt:/);
  assert.match(js, /organicBlob/);
  assert.match(js, /destination-in/);
  assert.match(js, /emitTrail/);
  assert.match(html, /class="style-dialog"/);
  assert.match(html, /class="search-dialog"/);
  assert.match(html, /id="search-open"/);
});

test('responsive, keyboard, reduced-motion and no-script fallbacks are present', async () => {
  const [html, css, js] = await Promise.all([read('index.html'), read('styles.css'), read('app.js')]);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /pointer: coarse/);
  assert.match(css, /@media \(max-width: 700px\)/);
  assert.match(css, /@media \(max-width: 1000px\)/);
  assert.match(js, /event.metaKey \|\| event.ctrlKey/);
  assert.match(js, /focus-visible/);
  assert.match(html, /<noscript>/);
  assert.match(html, /class="noscript-links"/);
});
