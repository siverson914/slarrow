// Snake Arrow demo playground.
import { Slarrow } from './slarrow.js';

document.addEventListener('DOMContentLoaded', () => {
  const arrow = new Slarrow({ color: '#e1251b', width: 16, shadow: true });
  window.Slarrow = Slarrow; // exposed for console tinkering / previews
  window.arrow = arrow;

  // Keep every target point (start, destinations, detour waypoints) inside the
  // viewport so none of them ever land off-page. The arrow body itself may still
  // swing past an edge while carving a wide turn — that's fine; only the points
  // the arrow is told to hit are kept on-screen.
  const PAD = 70;
  const clampPt = ([x, y, a]) => {
    const cx = Math.max(PAD, Math.min(window.innerWidth - PAD, x));
    const cy = Math.max(PAD, Math.min(window.innerHeight - PAD, y));
    return a == null ? [cx, cy] : [cx, cy, a];
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // overlay layer for the target/waypoint markers (sits just under the arrow)
  const targetLayer = document.createElement('div');
  targetLayer.className = 'target-layer';
  document.body.appendChild(targetLayer);

  // --- controls ----------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const detours = $('detours'),
    speed = $('speed'),
    smooth = $('smooth'),
    startLength = $('startLength'),
    midLength = $('midLength'),
    endLength = $('endLength'),
    thick = $('thick'),
    headLength = $('headLength'),
    headWidth = $('headWidth'),
    openHead = $('openHead'),
    tailPoint = $('tailPoint'),
    curve = $('curve'),
    color = $('color'),
    showTargets = $('showTargets'),
    lockLengths = $('lockLengths'),
    loopBtn = $('loop');
  const sliders = [detours, speed, smooth, startLength, midLength, endLength, thick, headLength, headWidth, tailPoint, curve, color];
  const lengthSliders = [startLength, midLength, endLength];

  // --- persistence: remember every setting across refreshes ---------------
  const STORE = 'slarrow-settings-v2'; // bumped: head dims are now px, not %
  const loadSettings = () => {
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem(STORE) || '{}');
    } catch {
      saved = {};
    }
    sliders.forEach((el) => {
      if (saved[el.id] != null) el.value = saved[el.id];
    });
    if (saved.showTargets != null) showTargets.checked = saved.showTargets;
    if (saved.lockLengths != null) lockLengths.checked = saved.lockLengths;
    if (saved.openHead != null) openHead.checked = saved.openHead;
  };
  const saveSettings = () => {
    const data = {};
    sliders.forEach((el) => (data[el.id] = el.value));
    data.showTargets = showTargets.checked;
    data.lockLengths = lockLengths.checked;
    data.openHead = openHead.checked;
    try {
      localStorage.setItem(STORE, JSON.stringify(data));
    } catch {
      /* storage unavailable — settings just won't persist */
    }
  };

  let flying = false;
  let looping = false;
  let lastWaypoints = [];
  let lastDest = null;

  const curveVal = () => +curve.value / 100;
  const shapeAt = (x, y, angle, len) => Slarrow.arrowAt({ x, y, angle, length: len, curve: curveVal() });
  // mid body length in arc-length px (matches how the component measures lengths)
  const midArc = () => Slarrow.shapeLength(shapeAt(0, 0, 0, +midLength.value));

  const sync = () => {
    $('detoursVal').textContent = detours.value;
    $('speedVal').textContent = speed.value + 'ms';
    $('smoothVal').textContent = smooth.value + 'px';
    $('startLengthVal').textContent = startLength.value + 'px';
    $('midLengthVal').textContent = midLength.value + 'px';
    $('endLengthVal').textContent = endLength.value + 'px';
    $('thickVal').textContent = thick.value + 'px';
    $('headLengthVal').textContent = headLength.value + 'px';
    $('headWidthVal').textContent = headWidth.value + 'px';
    $('tailPointVal').textContent = tailPoint.value;
    $('curveVal').textContent = curveVal().toFixed(2);
    arrow.width = +thick.value;
    arrow.headLength = +headLength.value;
    arrow.headWidth = +headWidth.value;
    arrow.openHead = openHead.checked;
    arrow.tail = +tailPoint.value / 100;
    arrow.color = color.value;
    arrow.body.setAttribute('fill', color.value);
    arrow.head.setAttribute('fill', color.value);
    // live preview the resting arrow at the Start length + current style
    if (!flying && !looping && arrow._shape) {
      const head = arrow._shape[3];
      const ang = Math.atan2(head[1] - arrow._shape[2][1], head[0] - arrow._shape[2][0]);
      arrow.set(shapeAt(head[0], head[1], ang, +startLength.value));
    }
    saveSettings();
  };

  loadSettings();

  // start the arrow resting near the bottom-left, sweeping upward
  const startPt = clampPt([window.innerWidth * 0.25, window.innerHeight * 0.78]);
  arrow.set(Slarrow.arrowAt({ x: startPt[0], y: startPt[1], angle: -0.5, length: +startLength.value, curve: 0.4 }));

  // lock: moving any length slider drags the other two with it
  lengthSliders.forEach((el) =>
    el.addEventListener('input', () => {
      if (lockLengths.checked) lengthSliders.forEach((o) => o !== el && (o.value = el.value));
    })
  );
  lockLengths.addEventListener('change', () => {
    if (lockLengths.checked) lengthSliders.forEach((o) => (o.value = startLength.value));
    sync();
  });

  sliders.forEach((el) => el.addEventListener('input', sync));
  sync();

  // --- target markers -----------------------------------------------------
  const renderTargets = () => {
    targetLayer.innerHTML = '';
    if (!showTargets.checked) return;
    lastWaypoints.forEach(([x, y, a]) => addArrow(x, y, a ?? 0, 'wp'));
    if (lastDest) addArrow(lastDest[0], lastDest[1], lastDest[2] ?? 0, 'dest');
  };
  const addArrow = (x, y, angle, cls) => {
    const big = cls === 'dest';
    const size = big ? 34 : 24;
    const stroke = big ? '#16a34a' : '#3478f6';
    const m = document.createElement('div');
    m.className = `marker ${cls}`;
    m.style.left = `${x}px`;
    m.style.top = `${y}px`;
    m.style.transform = `translate(-50%, -50%) rotate(${angle}rad)`;
    m.innerHTML =
      `<svg viewBox="0 0 28 28" width="${size}" height="${size}" fill="none" ` +
      `stroke="${stroke}" stroke-width="${big ? 4 : 3.4}" ` +
      `stroke-linecap="round" stroke-linejoin="round">` +
      `<line x1="4" y1="14" x2="20" y2="14"/>` +
      `<polyline points="14,8 21,14 14,20"/></svg>`;
    targetLayer.appendChild(m);
  };
  showTargets.addEventListener('change', () => {
    renderTargets();
    saveSettings();
  });
  openHead.addEventListener('change', sync);

  // --- one flight: start at Start length, grow to Mid, settle at End -------
  const flightTo = (x, y, angle) => {
    // rebuild the resting shape so the flight begins at exactly the Start length,
    // keeping the current head position and heading
    const head = arrow._shape[3];
    const curAngle = Math.atan2(head[1] - arrow._shape[2][1], head[0] - arrow._shape[2][0]);
    arrow.set(shapeAt(head[0], head[1], curAngle, +startLength.value));

    lastWaypoints = Slarrow.randomWaypoints(+detours.value).map(clampPt);
    lastDest = [x, y, angle];
    renderTargets();

    return arrow.flyTo(shapeAt(x, y, angle, +endLength.value), {
      waypoints: lastWaypoints,
      duration: +speed.value,
      turnRadius: +smooth.value,
      midLength: midArc(),
    });
  };

  // --- send the arrow to wherever you click -------------------------------
  document.addEventListener('click', (e) => {
    if (e.target.closest('.panel, .usage, h1, .lede')) return; // ignore the UI
    if (flying || looping) return;
    flying = true;
    const head = arrow._shape[3];
    const angle = Math.atan2(e.clientY - head[1], e.clientX - head[0]);
    flightTo(e.clientX, e.clientY, angle).then(() => (flying = false));
  });

  // --- buttons ------------------------------------------------------------
  const rndPoint = () =>
    clampPt([
      PAD + Math.random() * (window.innerWidth - 2 * PAD),
      PAD + Math.random() * (window.innerHeight - 2 * PAD),
    ]);
  const rndAngle = () => Math.random() * Math.PI * 2;

  $('surprise').addEventListener('click', (e) => {
    e.stopPropagation();
    if (flying || looping) return;
    flying = true;
    const [x, y] = rndPoint();
    flightTo(x, y, rndAngle()).then(() => (flying = false));
  });

  // loop: keep flying to random spots (pausing 1s between) until stopped
  loopBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (looping) {
      looping = false;
      loopBtn.textContent = '▶ Loop';
      loopBtn.classList.remove('active');
      return;
    }
    if (flying) return;
    looping = true;
    loopBtn.textContent = '⏸ Stop';
    loopBtn.classList.add('active');
    while (looping) {
      const [x, y] = rndPoint();
      await flightTo(x, y, rndAngle());
      if (!looping) break;
      await sleep(1000);
    }
  });

  // keep the overlay sane on resize (re-snap to current head)
  window.addEventListener('resize', () => arrow.set(arrow._shape));
});
