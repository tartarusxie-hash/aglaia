const styles = [
  {
    id: 'bauhaus', name: '包豪斯', english: 'Bauhaus', readout: 'Bauhaus', readoutName: '包豪斯',
    description: '用几何、原色与清晰秩序建立视觉。形式追随功能，每一个圆、线与色块都有明确的结构任务。',
    prompt: '以包豪斯为核心视觉语言，使用几何网格、原色色块、清晰非对称构图与功能主义排版，保持留白和明确的信息层级。',
    path: '/styles/bauhaus', keywords: '几何 原色 现代主义 网格 bauhaus',
    accent: '#e0583f', action: '#a93429', actionInk: '#f3f1e9', surface: '#f1e7d2', soft: '#dfd2b8'
  },
  {
    id: 'art-nouveau', name: '新艺术', english: 'Art Nouveau', readout: 'Art Nouveau', readoutName: '新艺术',
    description: '让植物、曲线与装饰工艺进入界面。优雅不是堆叠纹样，而是让有机线条引导视线与阅读节奏。',
    prompt: '采用新艺术风格，以植物曲线、鸢尾花、有机轮廓、细腻装饰线与柔和金绿配色建立优雅而连续的界面节奏。',
    path: '/styles/art-nouveau', keywords: '植物 曲线 装饰 鸢尾花 art nouveau',
    accent: '#d5ad58', action: '#365e56', actionInk: '#f3f1e9', surface: '#f1e5c9', soft: '#ded1ac'
  },
  {
    id: 'y2k', name: 'Y2K 千禧未来', english: 'Y2K / Millennium futurism', readout: 'Y2K', readoutName: '千禧未来',
    description: '千禧年前后的数字乐观主义，以液态金属、透明材质、青绿光泽和未来感曲面表达轻盈的技术想象。',
    prompt: '采用克制的 Y2K 千禧未来主义，使用液态铬、透明薄膜、青绿高光、浅色数字背景与流线型空间，保持主体清晰。',
    path: '/styles/y2k', keywords: '千禧 金属 透明 铬 未来 y2k',
    accent: '#59d8cb', action: '#126f72', actionInk: '#f3f1e9', surface: '#e3efeb', soft: '#cbded9'
  },
  {
    id: 'surrealism', name: '超现实主义', english: 'Surrealism', readout: 'Surrealism', readoutName: '超现实主义',
    description: '用不可能的空间、悬浮物体与意外尺度制造梦境。画面可以反常，视觉重心与叙事仍然必须清晰。',
    prompt: '以安静的超现实主义构建画面，加入悬浮岛屿、不可能的建筑、柔和云层与意外投影，保持诗意、留白和明确主体。',
    path: '/styles/surrealism', keywords: '梦境 悬浮 不可能 超现实 surrealism',
    accent: '#62c4b5', action: '#176c6d', actionInk: '#f3f1e9', surface: '#e7eadc', soft: '#d0dbcf'
  },
  {
    id: 'ukiyo-e', name: '浮世绘', english: 'Ukiyo-e', readout: 'Ukiyo-e', readoutName: '浮世绘',
    description: '以平面色层、波浪纹样与木版画肌理组织画面。保留东方留白，让装饰细节服务于整体轮廓。',
    prompt: '采用浮世绘视觉语言，使用靛蓝波浪、平面色层、木版画颗粒、朱红圆日与自然留白，形成清晰的东方装饰构图。',
    path: '/styles/ukiyo-e', keywords: '日本 波浪 木版画 浮世绘 ukiyo-e',
    accent: '#db6348', action: '#923b31', actionInk: '#f3f1e9', surface: '#eee3c9', soft: '#ddcfb1'
  }
];

const byId = (id) => styles.find((style) => style.id === id);
const artwork = document.querySelector('#artwork');
const canvas = document.querySelector('#scene-canvas');
const context = canvas.getContext('2d', { alpha: false });
const cursorMark = document.querySelector('#cursor-mark');
const zones = [...document.querySelectorAll('[data-corner]')];
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const finePointer = window.matchMedia('(pointer: fine)');
const sourceImages = new Map([...document.querySelectorAll('[data-layer]')].map((image) => [image.dataset.layer, image]));

const maskRaw = document.createElement('canvas');
const mask = document.createElement('canvas');
const reveal = document.createElement('canvas');
const maskRawContext = maskRaw.getContext('2d');
const maskContext = mask.getContext('2d');
const revealContext = reveal.getContext('2d');

let width = 1;
let height = 1;
let dpr = 1;
let activeStyle = null;
let pinnedStyle = null;
let pointerInside = false;
let dirty = true;
let hadReveal = false;
let toastTimer;
let trails = [];
const pointer = {
  x: 0, y: 0, targetX: 0, targetY: 0,
  lastX: 0, lastY: 0, lastEmit: 0, lastMove: 0
};

function drawCover(ctx, image) {
  if (!image?.naturalWidth) return;
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const focalX = window.innerWidth <= 1000 ? 0.27 : 0.5;
  const drawWidth = image.naturalWidth * scale;
  const drawHeight = image.naturalHeight * scale;
  const x = (width - drawWidth) * focalX;
  const y = (height - drawHeight) * 0.5;
  ctx.drawImage(image, x, y, drawWidth, drawHeight);
}

function resetContext(ctx, targetCanvas) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function resizeCanvas() {
  const rect = artwork.getBoundingClientRect();
  width = Math.max(1, rect.width);
  height = Math.max(1, rect.height);
  dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  for (const target of [canvas, maskRaw, mask, reveal]) {
    target.width = Math.round(width * dpr);
    target.height = Math.round(height * dpr);
  }
  trails = [];
  dirty = true;
}

function renderReadout(id = 'y2k') {
  const style = byId(id) || byId('y2k');
  artwork.dataset.activeStyle = style.id;
  artwork.style.setProperty('--active-accent', style.accent);
  document.querySelector('#readout-english').textContent = style.readout;
  document.querySelector('#readout-name').textContent = style.readoutName;
  const readout = document.querySelector('#style-readout');
  readout.dataset.openStyle = style.id;
  readout.setAttribute('aria-label', `查看当前${style.name}风格档案`);
  document.querySelectorAll('[data-mobile-style]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.mobileStyle === style.id);
  });
}

function setActiveStyle(id, { pin = false } = {}) {
  if (!byId(id)) return;
  if (pin) pinnedStyle = id;
  if (activeStyle !== id) {
    activeStyle = id;
    pointer.lastEmit = 0;
    renderReadout(id);
  }
  dirty = true;
}

function clearStyle({ force = false } = {}) {
  if (pinnedStyle && !force) return;
  pointerInside = false;
  pinnedStyle = null;
  activeStyle = null;
  cursorMark.classList.remove('is-visible');
  renderReadout('y2k');
  dirty = true;
}

function pointFromEvent(event) {
  const rect = artwork.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function organicBlob(ctx, point, life, now) {
  const appear = Math.min(1, (now - point.born) / 100);
  const radius = Math.max(0, point.radius * appear * Math.pow(life, 0.42));
  if (radius < 0.5) return;
  const vertices = 12;
  ctx.beginPath();
  for (let index = 0; index <= vertices; index += 1) {
    const angle = (index / vertices) * Math.PI * 2;
    const wobble = 1 + Math.sin(angle * 3 + point.phase) * 0.09 + Math.cos(angle * 5 - point.phase) * 0.045;
    const x = point.x + Math.cos(angle) * radius * wobble;
    const y = point.y + Math.sin(angle) * radius * wobble;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = `rgba(255,255,255,${Math.min(1, life * 1.5)})`;
  ctx.fill();
}

function buildMask(points, now) {
  resetContext(maskRawContext, maskRaw);
  maskRawContext.lineCap = 'round';
  maskRawContext.lineJoin = 'round';
  const lives = points.map((point) => {
    const age = now - point.born;
    return age <= 300 ? 1 : Math.max(0, 1 - (age - 300) / 820);
  });

  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const point = points[index];
    const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
    if (distance > 190 || point.born - previous.born > 180) continue;
    const life = Math.min(lives[index - 1], lives[index]);
    maskRawContext.beginPath();
    maskRawContext.moveTo(previous.x, previous.y);
    maskRawContext.lineTo(point.x, point.y);
    maskRawContext.lineWidth = (previous.radius + point.radius) * Math.pow(life, 0.42);
    maskRawContext.strokeStyle = `rgba(255,255,255,${Math.min(1, life * 1.5)})`;
    maskRawContext.stroke();
  }
  points.forEach((point, index) => organicBlob(maskRawContext, point, lives[index], now));

  maskContext.setTransform(1, 0, 0, 1, 0, 0);
  maskContext.clearRect(0, 0, mask.width, mask.height);
  maskContext.filter = `blur(${Math.max(3, 5 * dpr)}px)`;
  maskContext.drawImage(maskRaw, 0, 0);
  maskContext.filter = 'none';
}

function compositeStyle(id, points, now) {
  const image = sourceImages.get(id);
  if (!image?.naturalWidth) return;
  buildMask(points, now);
  resetContext(revealContext, reveal);
  drawCover(revealContext, image);
  revealContext.setTransform(1, 0, 0, 1, 0, 0);
  revealContext.globalCompositeOperation = 'destination-in';
  revealContext.drawImage(mask, 0, 0);
  revealContext.globalCompositeOperation = 'source-over';
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(reveal, 0, 0);
}

function emitTrail(now) {
  if (!activeStyle || activeStyle === 'y2k' || !pointerInside) return;
  const moved = Math.hypot(pointer.x - pointer.lastX, pointer.y - pointer.lastY);
  const sinceLast = now - pointer.lastEmit;
  if (moved < 1.6 && sinceLast < 52) return;

  const baseRadius = Math.min(150, Math.max(105, width * 0.105));
  const velocity = Math.min(48, moved * 1.25);
  const dwell = Math.min(70, Math.max(0, now - pointer.lastMove - 120) * 0.035);
  const radius = baseRadius + velocity + dwell;
  const steps = Math.max(1, Math.ceil(moved / 22));
  for (let step = 1; step <= steps; step += 1) {
    const amount = step / steps;
    trails.push({
      styleId: activeStyle,
      x: pointer.lastX + (pointer.x - pointer.lastX) * amount,
      y: pointer.lastY + (pointer.y - pointer.lastY) * amount,
      radius: radius * (0.9 + Math.sin(now * 0.009 + step) * 0.08),
      born: now - (steps - step) * 5,
      phase: now * 0.0027 + step * 0.8
    });
  }
  pointer.lastX = pointer.x;
  pointer.lastY = pointer.y;
  pointer.lastEmit = now;
  if (trails.length > 170) trails = trails.slice(-170);
}

function renderScene(now) {
  resetContext(context, canvas);
  context.globalCompositeOperation = 'source-over';
  drawCover(context, sourceImages.get('y2k'));

  if (reducedMotion.matches || !finePointer.matches) {
    if (activeStyle) drawCover(context, sourceImages.get(activeStyle));
    hadReveal = Boolean(activeStyle && activeStyle !== 'y2k');
    artwork.dataset.trailPoints = '0';
    dirty = false;
    return;
  }

  trails = trails.filter((point) => now - point.born < 1120);
  const grouped = new Map();
  for (const point of trails) {
    if (!grouped.has(point.styleId)) grouped.set(point.styleId, []);
    grouped.get(point.styleId).push(point);
  }
  const ordered = [...grouped.keys()].sort((a, b) => Number(a === activeStyle) - Number(b === activeStyle));
  for (const id of ordered) compositeStyle(id, grouped.get(id), now);
  artwork.dataset.trailPoints = String(trails.length);
  hadReveal = trails.length > 0;
  dirty = false;
}

function frame(now) {
  requestAnimationFrame(frame);
  if (document.hidden || !artwork.dataset.canvasReady) return;

  if (pointerInside && activeStyle && !reducedMotion.matches && finePointer.matches) {
    pointer.x += (pointer.targetX - pointer.x) * 0.2;
    pointer.y += (pointer.targetY - pointer.y) * 0.2;
    cursorMark.style.transform = `translate3d(${pointer.x - 18}px, ${pointer.y - 18}px, 0)`;
    emitTrail(now);
    dirty = true;
  }

  if (dirty || trails.length || hadReveal) renderScene(now);
}

artwork.addEventListener('pointermove', (event) => {
  if (!finePointer.matches || event.pointerType === 'touch') return;
  const zone = event.target.closest('[data-corner]');
  if (!zone) {
    if (!pinnedStyle) clearStyle({ force: true });
    return;
  }
  const point = pointFromEvent(event);
  if (!pointerInside) {
    pointer.x = point.x;
    pointer.y = point.y;
    pointer.lastX = point.x;
    pointer.lastY = point.y;
  }
  pointer.targetX = point.x;
  pointer.targetY = point.y;
  pointer.lastMove = performance.now();
  pointerInside = true;
  setActiveStyle(zone.dataset.style);
  if (!reducedMotion.matches) cursorMark.classList.add('is-visible');
  dirty = true;
});

artwork.addEventListener('pointerleave', () => {
  if (finePointer.matches && !pinnedStyle) clearStyle({ force: true });
});

function revealFromKeyboard(zone) {
  const artworkRect = artwork.getBoundingClientRect();
  const rect = zone.getBoundingClientRect();
  const x = rect.left - artworkRect.left + rect.width / 2;
  const y = rect.top - artworkRect.top + rect.height / 2;
  pointer.x = pointer.targetX = pointer.lastX = x;
  pointer.y = pointer.targetY = pointer.lastY = y;
  pointer.lastMove = performance.now();
  pointerInside = !reducedMotion.matches && finePointer.matches;
  setActiveStyle(zone.dataset.style, { pin: true });
}

zones.forEach((zone) => {
  zone.addEventListener('focus', () => {
    if (zone.matches(':focus-visible')) revealFromKeyboard(zone);
  });
  zone.addEventListener('blur', () => clearStyle({ force: true }));
  zone.addEventListener('click', (event) => {
    const id = zone.dataset.style;
    if (finePointer.matches || event.detail === 0) {
      openPreview(id);
      return;
    }
    if (pinnedStyle === id && activeStyle === id) {
      openPreview(id);
    } else {
      const point = pointFromEvent(event);
      pointer.x = pointer.targetX = point.x;
      pointer.y = pointer.targetY = point.y;
      setActiveStyle(id, { pin: true });
      showToast(`已切换为${byId(id).name}，再次点按进入档案`);
    }
  });
});

document.querySelectorAll('[data-mobile-style]').forEach((button) => {
  button.addEventListener('click', () => {
    const id = button.dataset.mobileStyle;
    pinnedStyle = id;
    pointerInside = false;
    setActiveStyle(id, { pin: true });
  });
});

const styleDialog = document.querySelector('#style-dialog');
let previewStyle = null;
function openPreview(id) {
  const style = byId(id);
  if (!style) return;
  previewStyle = style;
  styleDialog.dataset.style = id;
  styleDialog.style.setProperty('--scene-accent', style.action);
  styleDialog.style.setProperty('--scene-action-ink', style.actionInk);
  styleDialog.style.setProperty('--scene-surface', style.surface);
  styleDialog.style.setProperty('--scene-soft', style.soft);
  const image = document.querySelector('#preview-image');
  image.src = `./assets/${id}.webp`;
  image.alt = `${style.name}风格中的阿格莱亚披风猫与青绿球`;
  document.querySelector('#preview-title').textContent = style.name;
  document.querySelector('#preview-english').textContent = style.english;
  document.querySelector('#preview-description').textContent = style.description;
  document.querySelector('#preview-prompt').textContent = style.prompt;
  document.querySelector('#preview-link').href = `https://aglaia.design${style.path}`;
  if (!styleDialog.open) styleDialog.showModal();
}

document.querySelector('#style-readout').addEventListener('click', (event) => {
  openPreview(event.currentTarget.dataset.openStyle);
});

function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2200);
}

async function copyText(text, successMessage) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.append(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      textarea.remove();
      if (!copied) throw new Error('copy failed');
    }
    showToast(successMessage);
  } catch {
    showToast('复制失败，请选中文本手动复制');
  }
}

document.querySelector('#copy-prompt').addEventListener('click', () => {
  if (previewStyle) copyText(previewStyle.prompt, `已复制${previewStyle.name} Prompt`);
});

const agentDialog = document.querySelector('#agent-dialog');
document.querySelector('#agent-open').addEventListener('click', () => agentDialog.showModal());
document.querySelector('#copy-agent-code').addEventListener('click', () => {
  copyText(agentDialog.querySelector('code').textContent.trim(), '已复制 Agent 接入示例');
});

document.querySelectorAll('[data-close-dialog]').forEach((button) => {
  button.addEventListener('click', () => button.closest('dialog').close());
});
document.querySelectorAll('dialog').forEach((dialog) => {
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => { dirty = true; });
});

const searchDialog = document.querySelector('#search-dialog');
const searchForm = document.querySelector('#search-form');
const searchInput = document.querySelector('#style-search');
const suggestions = document.querySelector('#search-suggestions');
const searchFeedback = document.querySelector('#search-feedback');
const matchingStyles = (query) => {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return styles;
  return styles.filter((style) => `${style.name} ${style.english} ${style.keywords}`.toLowerCase().includes(normalized));
};

function renderSuggestions() {
  const matches = matchingStyles(searchInput.value);
  suggestions.replaceChildren();
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'suggestion-empty';
    empty.textContent = '这张样机地图里还没有匹配项，请尝试“几何”“曲线”或“千禧”。';
    suggestions.append(empty);
  } else {
    matches.forEach((style) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'suggestion';
      button.dataset.suggestion = style.id;
      button.setAttribute('aria-label', `打开${style.name}风格档案`);

      const image = document.createElement('img');
      image.src = `./assets/${style.id}.webp`;
      image.alt = '';
      image.width = 152;
      image.height = 86;
      const copy = document.createElement('span');
      copy.className = 'suggestion-copy';
      const name = document.createElement('strong');
      name.textContent = style.name;
      const english = document.createElement('span');
      english.textContent = style.english;
      copy.append(name, english);
      const arrow = document.createElement('span');
      arrow.className = 'suggestion-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '↗';
      button.append(image, copy, arrow);
      suggestions.append(button);
    });
  }
  searchFeedback.textContent = matches.length ? `找到 ${matches.length} 个可探索风格` : '没有找到匹配风格';
}

function openSearch() {
  if (searchDialog.open) return;
  searchInput.value = '';
  renderSuggestions();
  searchDialog.showModal();
  requestAnimationFrame(() => searchInput.focus());
}

document.querySelector('#search-open').addEventListener('click', openSearch);
searchInput.addEventListener('input', renderSuggestions);
searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown') {
    const first = suggestions.querySelector('button');
    if (first) {
      event.preventDefault();
      first.focus();
    }
  }
});

suggestions.addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
  const buttons = [...suggestions.querySelectorAll('button')];
  const index = buttons.indexOf(document.activeElement);
  if (index < 0) return;
  event.preventDefault();
  if (event.key === 'ArrowUp' && index === 0) searchInput.focus();
  else buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
});

function chooseSearchResult(id) {
  searchDialog.close();
  openPreview(id);
}

suggestions.addEventListener('click', (event) => {
  const button = event.target.closest('[data-suggestion]');
  if (button) chooseSearchResult(button.dataset.suggestion);
});
searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const [match] = matchingStyles(searchInput.value);
  if (match) chooseSearchResult(match.id);
  else renderSuggestions();
});

document.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    if (!styleDialog.open && !agentDialog.open) openSearch();
  }
});

window.addEventListener('resize', resizeCanvas);
reducedMotion.addEventListener('change', () => {
  trails = [];
  pointerInside = false;
  cursorMark.classList.remove('is-visible');
  dirty = true;
});
finePointer.addEventListener('change', () => {
  trails = [];
  pointerInside = false;
  dirty = true;
});
document.addEventListener('visibilitychange', () => { dirty = true; });

async function initialiseCanvas() {
  resizeCanvas();
  try {
    await Promise.all([...sourceImages.values()].map(async (image) => {
      if (image.complete && image.naturalWidth) return;
      await new Promise((resolve, reject) => {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', reject, { once: true });
      });
    }));
    artwork.dataset.canvasReady = 'true';
    artwork.classList.add('canvas-ready');
    dirty = true;
    renderScene(performance.now());
  } catch {
    artwork.dataset.canvasReady = 'false';
  }
}

renderReadout('y2k');
initialiseCanvas();
requestAnimationFrame(frame);
