import assert from 'node:assert/strict';
import { Browser, sleep } from '/Users/tartarusx/Library/Application Support/kimi-desktop/daimon-share/daimon/runtime/kimi-code/home/plugins/managed/taste-skill@taste-skill/skills/taste-skill/scripts/lib/cdp.mjs';

const browser = await Browser.launch({ width: 1440, height: 900 });
try {
  const page = await browser.newPage({ width: 1440, height: 900 });
  await page.goto('http://127.0.0.1:7100/');
  await sleep(900);
  const readPixel = `(() => {
    const canvas = document.querySelector('#scene-canvas');
    const ratio = canvas.width / canvas.clientWidth;
    return Array.from(canvas.getContext('2d').getImageData(Math.round(370 * ratio), Math.round(390 * ratio), 1, 1).data).slice(0, 3);
  })()`;
  const before = await page.eval(readPixel);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 240, y: 390, button: 'none' });
  await sleep(850);
  const after = await page.eval(readPixel);
  const distance = Math.hypot(...before.map((channel, index) => channel - after[index]));
  assert.equal(await page.eval(`document.querySelector('#artwork').dataset.activeStyle`), 'bauhaus');
  assert.ok(distance > 20, `130px from a dwelling cursor should visibly change style; pixel distance was ${distance.toFixed(2)} (${before} → ${after})`);
  console.log(`visible liquid reach: PASS (pixel distance ${distance.toFixed(2)})`);
  await page.screenshot({ path: '.taste-skill/browser/bauhaus-liquid-wide.png', format: 'png' });
} finally {
  await browser.close();
}
