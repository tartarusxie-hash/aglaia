import { writeFile } from 'node:fs/promises';
import { Browser, sleep } from '/Users/tartarusx/Library/Application Support/kimi-desktop/daimon-share/daimon/runtime/kimi-code/home/plugins/managed/taste-skill@taste-skill/skills/taste-skill/scripts/lib/cdp.mjs';
const browser = await Browser.launch({ width: 1440, height: 900 });
try {
  const page = await browser.newPage({ width: 1440, height: 900 });
  await page.goto('http://127.0.0.1:7100/');
  await sleep(900);
  for (const [x, y] of [[185, 370], [220, 406], [264, 382]]) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await sleep(100);
  }
  await sleep(160);
  console.log(await page.eval(`(() => {
    const art = document.querySelector('#artwork');
    const canvas = document.querySelector('#scene-canvas');
    const ctx = canvas.getContext('2d');
    const ratio = canvas.width / art.clientWidth;
    return {
      active: art.dataset.activeStyle,
      points: art.dataset.trailPoints,
      maskAlpha: art.dataset.maskAlpha,
      revealAlpha: art.dataset.revealAlpha,
      basePixel: art.dataset.basePixel,
      revealPixel: art.dataset.revealPixel,
      mainPixel: art.dataset.mainPixel,
      canvas: [canvas.width, canvas.height, ratio],
      centerPixel: Array.from(ctx.getImageData(Math.round(264 * ratio), Math.round(382 * ratio), 1, 1).data)
    };
  })()`));
  await page.eval(`window.__aglaiaDebug.stop = true`);
  await sleep(250);
  const direct = await page.eval(`(() => {
    const debug = window.__aglaiaDebug;
    const ctx = debug.scene.getContext('2d');
    const before = Array.from(ctx.getImageData(300, 330, 1, 1).data);
    const sourcePixel = Array.from(debug.reveal.getContext('2d').getImageData(300, 330, 1, 1).data);
    const sourceImage = debug.reveal.toDataURL('image/png');
    ctx.drawImage(debug.reveal, 0, 0);
    return {
      operation: ctx.globalCompositeOperation,
      alpha: ctx.globalAlpha,
      transform: ctx.getTransform().toString(),
      before,
      sourcePixel,
      after: Array.from(ctx.getImageData(300, 330, 1, 1).data),
      sourceImage,
      image: debug.scene.toDataURL('image/png')
    };
  })()`);
  console.log('direct draw', { operation: direct.operation, alpha: direct.alpha, transform: direct.transform, before: direct.before, sourcePixel: direct.sourcePixel, after: direct.after });
  await writeFile('.taste-skill/browser/debug-direct-scene.png', Buffer.from(direct.image.split(',')[1], 'base64'));
  await writeFile('.taste-skill/browser/debug-direct-source.png', Buffer.from(direct.sourceImage.split(',')[1], 'base64'));
  for (const name of ['scene', 'maskRaw', 'mask', 'reveal']) {
    const data = await page.eval(`window.__aglaiaDebug.${name}.toDataURL('image/png')`);
    await writeFile(`.taste-skill/browser/debug-canvas-${name}.png`, Buffer.from(data.split(',')[1], 'base64'));
  }
  console.log('after exports', await page.eval(`({ active: document.querySelector('#artwork').dataset.activeStyle, points: document.querySelector('#artwork').dataset.trailPoints, main: document.querySelector('#artwork').dataset.mainPixel })`));
  await page.screenshot({ path: '.taste-skill/browser/debug-reveal.png', format: 'png' });
} finally {
  await browser.close();
}
