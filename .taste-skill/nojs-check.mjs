import { Browser } from '/Users/tartarusx/Library/Application Support/kimi-desktop/daimon-share/daimon/runtime/kimi-code/home/plugins/managed/taste-skill@taste-skill/skills/taste-skill/scripts/lib/cdp.mjs';

const browser = await Browser.launch({ width: 390, height: 844 });
try {
  const page = await browser.newPage({ width: 390, height: 844 });
  await page.send('Emulation.setScriptExecutionDisabled', { value: true });
  await page.goto('http://localhost:7103/', { settleMs: 300 });
  const result = await page.eval(`JSON.stringify({
    title: document.querySelector('h1')?.textContent.trim(),
    enhanced: document.querySelector('[data-reference-section]')?.hasAttribute('data-enhanced'),
    motionReady: document.querySelector('.home-page')?.classList.contains('motion-ready'),
    referenceCount: document.querySelectorAll('[data-reference]').length,
    visibleReferenceContent: [...document.querySelectorAll('.reference-card-content')].filter(e => getComputedStyle(e).visibility === 'visible' && getComputedStyle(e).opacity !== '0').length,
    visibleSpines: [...document.querySelectorAll('[data-reference-spine]')].filter(e => getComputedStyle(e).display !== 'none').length,
    promptLength: document.getElementById('prompt-example')?.textContent.length,
    openMethods: [...document.querySelectorAll('.method-panel')].filter(e => e.open).length,
    quickLinks: document.querySelectorAll('.mobile-quick-nav a').length
  })`);
  console.log(result);
  const parsed = JSON.parse(result);
  if (!parsed.title || parsed.enhanced || parsed.motionReady || parsed.referenceCount !== 12 || parsed.visibleReferenceContent !== 12 || parsed.visibleSpines !== 0 || !parsed.promptLength || parsed.openMethods !== 1 || parsed.quickLinks < 2) {
    throw new Error('No-JavaScript reading fallback did not meet expectations.');
  }
} finally {
  await browser.close();
}
