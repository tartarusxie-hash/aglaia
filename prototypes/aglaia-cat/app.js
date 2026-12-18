const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const finePointer = window.matchMedia('(pointer: fine)');
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (from, to, amount) => from + (to - from) * amount;

let paused = false;
const motionToggle = document.querySelector('#motion-toggle');

function motionIsOff() {
  return paused || reducedMotion.matches;
}

function syncMotionControl() {
  const off = motionIsOff();
  document.body.dataset.motion = off ? 'paused' : 'playing';
  motionToggle.textContent = reducedMotion.matches ? '已减少动态' : (off ? '继续动画' : '暂停动画');
  motionToggle.disabled = reducedMotion.matches;
  motionToggle.setAttribute('aria-pressed', String(off));
  if (off) {
    observeHead.style.transform = '';
    observeEyes.style.transform = '';
    yarnBody.style.transform = '';
    yarnPaw.style.transform = '';
    yarnHead.style.transform = '';
  }
}

motionToggle.addEventListener('click', () => {
  paused = !paused;
  syncMotionControl();
});
reducedMotion.addEventListener('change', syncMotionControl);

// Scene one: the cat looks at the pointer, then rests its gaze on the chosen archive.
const observe = document.querySelector('#observe');
const observeHead = document.querySelector('#observe-head');
const observeEyes = document.querySelector('#observe-eyes');
const choiceStatus = document.querySelector('#choice-status');
const choices = [...document.querySelectorAll('[data-choice]')];
const gaze = { x: 0, y: 0, angle: 0, targetX: 0, targetY: 0, targetAngle: 0 };
let gazeHoldUntil = 0;
if (!finePointer.matches) {
  choiceStatus.textContent = '点按一个入口，看看它看向哪里';
  document.querySelector('#rest-instruction').textContent = '进入这一屏，它会伸个懒腰，再慢慢趴下。点按猫咪，可以叫醒它，或让它继续休息。';
}

function lookAtChoice(button) {
  const angle = Number(button.dataset.angle);
  gaze.targetAngle = angle;
  gaze.targetX = angle * 0.32;
  gaze.targetY = -1;
  gazeHoldUntil = performance.now() + 1600;
  choices.forEach((choice) => choice.classList.toggle('is-active', choice === button));
  choiceStatus.textContent = `它正在看向「${button.dataset.choice}」`;
}

choices.forEach((button) => {
  button.addEventListener('pointerenter', () => lookAtChoice(button));
  button.addEventListener('focus', () => lookAtChoice(button));
  button.addEventListener('click', () => lookAtChoice(button));
});

observe.addEventListener('pointermove', (event) => {
  if (!finePointer.matches || performance.now() < gazeHoldUntil || motionIsOff()) return;
  const rect = observe.getBoundingClientRect();
  const x = clamp((event.clientX - rect.left) / rect.width, 0, 1) * 2 - 1;
  const y = clamp((event.clientY - rect.top) / rect.height, 0, 1) * 2 - 1;
  gaze.targetAngle = x * 11;
  gaze.targetX = x * 3.4;
  gaze.targetY = y * 2;
  choices.forEach((choice) => choice.classList.remove('is-active'));
  choiceStatus.textContent = '它的目光正跟着你移动';
});

observe.addEventListener('pointerleave', () => {
  if (performance.now() < gazeHoldUntil) return;
  gaze.targetAngle = 0;
  gaze.targetX = 0;
  gaze.targetY = 0;
  choiceStatus.textContent = finePointer.matches ? '移动鼠标，或指向一个入口' : '点按一个入口，看看它看向哪里';
});

// Scene two: a short, interruptible stretch → lie → curl sequence.
const rest = document.querySelector('#rest');
const restFigure = document.querySelector('#rest-figure');
const restCat = document.querySelector('#rest-cat');
const restStatus = document.querySelector('#rest-status');
const replayRest = document.querySelector('#replay-rest');
const restStates = {
  stretch: '它正在伸懒腰。',
  lie: '它趴下来，抬头看了看你。',
  curl: '它蜷起身体，安静休息。'
};
let restTimers = [];
let restHasPlayed = false;
let restAwakeTimer;

function setRestState(state) {
  restCat.dataset.state = state;
  restStatus.textContent = restStates[state];
}

function runRestSequence() {
  restTimers.forEach(clearTimeout);
  clearTimeout(restAwakeTimer);
  restTimers = [];
  if (motionIsOff()) {
    setRestState('curl');
    return;
  }
  setRestState('stretch');
  restTimers.push(setTimeout(() => setRestState('lie'), 1450));
  restTimers.push(setTimeout(() => setRestState('curl'), 3050));
}

const restObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting && !restHasPlayed) {
      restHasPlayed = true;
      runRestSequence();
    }
  });
}, { threshold: 0.45 });
restObserver.observe(rest);

replayRest.addEventListener('click', runRestSequence);

restFigure.addEventListener('pointerenter', () => {
  if (!finePointer.matches || motionIsOff() || restCat.dataset.state !== 'curl') return;
  clearTimeout(restAwakeTimer);
  setRestState('lie');
  restStatus.textContent = '它感觉到你靠近，醒来看了一眼。';
});
restFigure.addEventListener('pointerleave', () => {
  if (!finePointer.matches || motionIsOff() || restCat.dataset.state !== 'lie') return;
  restAwakeTimer = setTimeout(() => setRestState('curl'), 1800);
});
restFigure.addEventListener('click', () => {
  if (finePointer.matches || motionIsOff()) return;
  setRestState(restCat.dataset.state === 'curl' ? 'lie' : 'curl');
});

// Scene three: scroll is the timeline; the optional button adds a small, reversible nudge.
const yarn = document.querySelector('#yarn');
const yarnBody = document.querySelector('#yarn-body');
const yarnPaw = document.querySelector('#yarn-paw');
const yarnHead = document.querySelector('#yarn-head');
const yarnBall = document.querySelector('#yarn-ball');
const looseThread = document.querySelector('#loose-thread');
const yarnStatus = document.querySelector('#yarn-status');
const nudgeYarn = document.querySelector('#nudge-yarn');
const yarnMotion = { progress: 0, target: 0, nudge: 0, nudgeTarget: 0 };
let yarnStatusTimer;

function updateYarnTarget() {
  const travel = Math.max(1, yarn.offsetHeight - window.innerHeight);
  yarnMotion.target = clamp((window.scrollY - yarn.offsetTop) / travel, 0, 1);
}

function pushYarn() {
  yarnStatus.textContent = '线团滚出去了，它正准备追上去。';
  clearTimeout(yarnStatusTimer);
  yarnStatusTimer = setTimeout(() => {
    yarnStatus.textContent = '再滚动一点，看看它怎么跟上。';
  }, 2200);
  if (motionIsOff()) {
    yarnMotion.progress = 0.58;
    renderYarn();
    return;
  }
  yarnMotion.nudgeTarget = 1;
  setTimeout(() => { yarnMotion.nudgeTarget = 0; }, 520);
}

nudgeYarn.addEventListener('click', pushYarn);
window.addEventListener('scroll', updateYarnTarget, { passive: true });
window.addEventListener('resize', updateYarnTarget);
updateYarnTarget();

function renderYarn() {
  const progress = yarnMotion.progress;
  const nudge = yarnMotion.nudge;
  const maxTravel = window.innerWidth <= 820 ? 45 : 142;
  const ballX = progress * maxTravel + nudge * (window.innerWidth <= 820 ? 16 : 42);
  const ballY = -Math.sin(progress * Math.PI) * 16 - nudge * 8;
  yarnBall.style.transform = `translate(${ballX}px, ${ballY}px) rotate(${progress * 170 + nudge * 45}deg)`;
  yarnBody.style.transform = `translate(${progress * 36 + nudge * 8}px, 0px)`;
  yarnPaw.style.transform = `rotate(${-10 - Math.sin(progress * Math.PI * 3) * 13 - nudge * 12}deg)`;
  yarnHead.style.transform = `rotate(${progress * 7 + nudge * 5}deg)`;
  looseThread.setAttribute('d', `M502 331 C551 ${313 - nudge * 6} ${596 + ballX * 0.45} ${319 + ballY * 0.3} ${650 + ballX} ${333 + ballY}`);
}

function tick() {
  if (!motionIsOff()) {
    gaze.x = lerp(gaze.x, gaze.targetX, 0.085);
    gaze.y = lerp(gaze.y, gaze.targetY, 0.085);
    gaze.angle = lerp(gaze.angle, gaze.targetAngle, 0.085);
    observeHead.style.transform = `translate(${gaze.x * 0.3}px, ${gaze.y * 0.3}px) rotate(${gaze.angle}deg)`;
    observeEyes.style.transform = `translate(${gaze.x}px, ${gaze.y}px)`;

    yarnMotion.progress = lerp(yarnMotion.progress, yarnMotion.target, 0.12);
    yarnMotion.nudge = lerp(yarnMotion.nudge, yarnMotion.nudgeTarget, 0.09);
    renderYarn();
  }
  requestAnimationFrame(tick);
}

// Quiet section entrances; content remains complete without JavaScript.
const revealGroups = [
  ...document.querySelectorAll('.rest-copy > *, .yarn-copy > *, .site-footer > *')
];
revealGroups.forEach((element, index) => {
  element.classList.add('reveal');
  element.style.setProperty('--delay', `${(index % 3) * 75}ms`);
});
if (!reducedMotion.matches) document.documentElement.classList.add('motion-ready');
const revealObserver = new IntersectionObserver((entries, observer) => {
  entries.forEach((entry) => {
    if (!entry.isIntersecting) return;
    entry.target.classList.add('is-visible');
    observer.unobserve(entry.target);
  });
}, { threshold: 0.12 });
revealGroups.forEach((element) => revealObserver.observe(element));

syncMotionControl();
if (reducedMotion.matches) {
  setRestState('curl');
  yarnMotion.progress = 0.35;
  renderYarn();
}
requestAnimationFrame(tick);
