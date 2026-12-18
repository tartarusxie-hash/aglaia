import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Browser, sleep } from '/Users/tartarusx/Library/Application Support/kimi-desktop/daimon-share/daimon/runtime/kimi-code/home/plugins/managed/taste-skill@taste-skill/skills/taste-skill/scripts/lib/cdp.mjs';

const url = 'http://127.0.0.1:7100/';
const out = fileURLToPath(new URL('../.taste-skill/browser/', import.meta.url));
await mkdir(out, { recursive: true });
const browser = await Browser.launch({ width: 1440, height: 900 });

async function mouse(page, type, x, y, extra = {}) {
  await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...extra });
}
async function clickMouse(page, x, y) {
  await mouse(page, 'mousePressed', x, y, { button: 'left', clickCount: 1 });
  await mouse(page, 'mouseReleased', x, y, { button: 'left', clickCount: 1 });
}
async function ready(page) {
  await page.goto(url);
  await sleep(1000);
  assert.equal(await page.eval(`document.querySelector('#artwork').dataset.canvasReady`), 'true');
}

try {
  const page = await browser.newPage({ width: 1440, height: 900 });
  await ready(page);
  assert.equal(await page.eval(`document.querySelector('#artwork').dataset.activeStyle`), 'y2k');
  assert.equal(await page.eval(`document.querySelectorAll('[data-layer]').length`), 5);

  const corners = [
    ['bauhaus', 'Bauhaus', 240, 390],
    ['art-nouveau', 'Art Nouveau', 1220, 390],
    ['surrealism', 'Surrealism', 520, 640],
    ['ukiyo-e', 'Ukiyo-e', 1080, 610]
  ];
  for (const [id, label, x, y] of corners) {
    await mouse(page, 'mouseMoved', x - 55, y - 20);
    await sleep(90);
    await mouse(page, 'mouseMoved', x - 20, y + 16);
    await sleep(90);
    await mouse(page, 'mouseMoved', x + 24, y - 8);
    await sleep(420);
    const state = await page.eval(`({
      active: document.querySelector('#artwork').dataset.activeStyle,
      points: Number(document.querySelector('#artwork').dataset.trailPoints),
      label: document.querySelector('#readout-english').textContent,
      cursor: document.querySelector('#cursor-mark').classList.contains('is-visible')
    })`);
    assert.equal(state.active, id);
    assert.equal(state.label, label);
    assert.ok(state.points > 0);
    assert.equal(state.cursor, true);
    console.log(`liquid corner ${id}: PASS (${state.points} live trail points)`);
    if (id === 'bauhaus') await page.screenshot({ path: `${out}bauhaus-liquid.png`, format: 'png' });
  }

  await clickMouse(page, 1080, 610);
  await sleep(950);
  assert.equal(await page.eval(`document.querySelector('#style-dialog').open`), true);
  assert.equal(await page.eval(`document.querySelector('#preview-title').textContent`), '浮世绘');
  assert.equal(await page.eval(`Math.round(document.querySelector('#style-dialog').getBoundingClientRect().width)`), 1440);
  await page.screenshot({ path: `${out}ukiyo-e-scene.png`, format: 'png' });
  await page.eval(`document.querySelector('#style-dialog [data-close-dialog]').click()`);
  console.log('full-screen scene and close: PASS');

  await page.eval(`document.querySelector('#search-open').click()`);
  await sleep(100);
  assert.equal(await page.eval(`document.querySelector('#search-dialog').open`), true);
  assert.equal(await page.eval(`document.querySelectorAll('[data-suggestion]').length`), 5);
  await page.eval(`(() => {
    const input = document.querySelector('#style-search');
    input.value = '包豪斯';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.equal(await page.eval(`document.querySelectorAll('[data-suggestion]').length`), 1);
  await sleep(650);
  await page.screenshot({ path: `${out}search-scene.png`, format: 'png' });
  await page.eval(`document.querySelector('[data-suggestion="bauhaus"]').click()`);
  assert.equal(await page.eval(`document.querySelector('#search-dialog').open`), false);
  assert.equal(await page.eval(`document.querySelector('#preview-title').textContent`), '包豪斯');
  await page.eval(`document.querySelector('#style-dialog [data-close-dialog]').click()`);
  console.log('search, filtered result and scene navigation: PASS');

  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 4 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', modifiers: 4 });
  await sleep(80);
  assert.equal(await page.eval(`document.querySelector('#search-dialog').open`), true);
  await page.eval(`document.querySelector('#search-dialog [data-close-dialog]').click()`);
  await page.eval(`document.querySelector('#agent-open').click()`);
  assert.equal(await page.eval(`document.querySelector('#agent-dialog').open`), true);
  await page.eval(`document.querySelector('#agent-dialog [data-close-dialog]').click()`);
  console.log('keyboard search shortcut and Agent dialog: PASS');

  await mouse(page, 'mouseMoved', 340, 38);
  await sleep(1250);
  assert.equal(await page.eval(`document.querySelector('#artwork').dataset.activeStyle`), 'y2k');
  assert.equal(await page.eval(`Number(document.querySelector('#artwork').dataset.trailPoints)`), 0);
  await page.screenshot({ path: `${out}desktop-final.png`, format: 'png' });
  assert.equal(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), true);
  assert.deepEqual(page.consoleErrors, []);
  console.log('trail decay, desktop overflow and console: PASS');
  await page.close();

  const mobile = await browser.newPage({ width: 390, height: 844, mobile: true });
  await ready(mobile);
  assert.equal(await mobile.eval(`matchMedia('(pointer: coarse)').matches`), true);
  assert.equal(await mobile.eval(`document.documentElement.scrollWidth <= innerWidth`), true);
  await mobile.screenshot({ path: `${out}mobile-final.png`, format: 'png' });
  await clickMouse(mobile, 82, 310);
  await sleep(180);
  assert.equal(await mobile.eval(`document.querySelector('#artwork').dataset.activeStyle`), 'bauhaus');
  assert.equal(await mobile.eval(`document.querySelector('#style-dialog').open`), false);
  await clickMouse(mobile, 82, 310);
  await sleep(950);
  assert.equal(await mobile.eval(`document.querySelector('#style-dialog').open`), true);
  await mobile.screenshot({ path: `${out}mobile-scene.png`, format: 'png' });
  await mobile.eval(`document.querySelector('#style-dialog [data-close-dialog]').click()`);
  await mobile.eval(`document.querySelector('[data-mobile-style="ukiyo-e"]').click()`);
  assert.equal(await mobile.eval(`document.querySelector('#artwork').dataset.activeStyle`), 'ukiyo-e');
  await mobile.eval(`document.querySelector('#style-readout').click()`);
  assert.equal(await mobile.eval(`document.querySelector('#preview-title').textContent`), '浮世绘');
  assert.deepEqual(mobile.consoleErrors, []);
  console.log('mobile tap reveal, second tap, style rail and full scene: PASS');
  await mobile.close();

  const reduced = await browser.newPage({ width: 1440, height: 900, reducedMotion: true });
  await ready(reduced);
  assert.equal(await reduced.eval(`document.getAnimations().length`), 0);
  await mouse(reduced, 'mouseMoved', 240, 390);
  await sleep(80);
  assert.equal(await reduced.eval(`document.querySelector('#artwork').dataset.activeStyle`), 'bauhaus');
  assert.equal(await reduced.eval(`Number(document.querySelector('#artwork').dataset.trailPoints)`), 0);
  await reduced.eval(`document.querySelector('[data-corner="top-left"]').focus()`);
  await sleep(50);
  assert.equal(await reduced.eval(`document.querySelector('#artwork').dataset.activeStyle`), 'bauhaus');
  assert.deepEqual(reduced.consoleErrors, []);
  console.log('reduced motion and keyboard reveal without trail: PASS');
  await reduced.close();

  const noScript = await browser.newPage({ width: 390, height: 844, mobile: true });
  await noScript.send('Emulation.setScriptExecutionDisabled', { value: true });
  await noScript.goto(url);
  assert.equal(await noScript.eval(`getComputedStyle(document.querySelector('.source-base')).opacity`), '1');
  assert.equal(await noScript.eval(`document.querySelectorAll('.noscript-links a').length`), 4);
  assert.equal(await noScript.eval(`document.documentElement.scrollWidth <= innerWidth`), true);
  console.log('no-JavaScript static image, archive links and mobile overflow: PASS');
  await noScript.close();
} finally {
  await browser.close();
}
