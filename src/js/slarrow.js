// slarrow.js — a dependency-free overlay arrow that crawls across the page
// like a snake, morphing from one bezier shape to another, optionally taking
// detours along the way.
//
// Quick start:
//   import { Slarrow } from './slarrow.js';
//   const arrow = new Slarrow({ color: '#e1251b', width: 16 });
//   arrow.set(Slarrow.arrowAt({ x: 120, y: 120, angle: 0 }));   // start shape
//   await arrow.flyTo(Slarrow.arrowAt({ x: 700, y: 400, angle: Math.PI }), {
//     detours: 3,        // visit 3 random spots first (looks "lost")
//     duration: 2600,
//   });
//
// A "shape" is a cubic bezier given as 4 [x, y] points: [tail, ctrl1, ctrl2, head].
// The head end (last point) is where the arrowhead points. Coordinates are in CSS
// pixels relative to the viewport (the overlay is position:fixed).

const SVGNS = 'http://www.w3.org/2000/svg';
let _uid = 0;

// ---------------------------------------------------------------------------
// small vector + math helpers
// ---------------------------------------------------------------------------
const lerp = (a, b, t) => a + (b - a) * t;
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const smoothstep = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const easeInOutCubic = (t) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

// deterministic RNG so detours can be reproduced with a seed
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// sample a cubic bezier [p0,p1,p2,p3] into n+1 points
function sampleCubic([p0, p1, p2, p3], n) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const a = u * u * u,
      b = 3 * u * u * t,
      c = 3 * u * t * t,
      d = t * t * t;
    out.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Dubins paths — the shortest route for a vehicle that is always moving forward
// and has a fixed MINIMUM TURN RADIUS (think car / truck / train). Every path is
// circular arcs of exactly that radius joined by straight runs, so the curvature
// never exceeds 1/R: the turn limit is ALWAYS honoured, and the snake arrives at
// each pose (position + heading) head-on instead of side-swiping it. A bigger R
// forces wide sweeping turns — even a loop — to line up correctly.
// Formulas after Andrew Walker's pydubins (Shkel & Lumelsky).
// ---------------------------------------------------------------------------
function mod2pi(x) {
  const t = x % (2 * Math.PI);
  return t < 0 ? t + 2 * Math.PI : t;
}

// Each solver takes normalized angles a, b and normalized gap d and returns the
// three segment params [t, p, q] (turn angles in rad, straight length in units
// of R), or null when that manoeuvre is geometrically impossible.
function _LSL(a, b, d) {
  const sa = Math.sin(a), sb = Math.sin(b), ca = Math.cos(a), cb = Math.cos(b);
  const p2 = 2 + d * d - 2 * Math.cos(a - b) + 2 * d * (sa - sb);
  if (p2 < 0) return null;
  const tmp = Math.atan2(cb - ca, d + sa - sb);
  return [mod2pi(tmp - a), Math.sqrt(p2), mod2pi(b - tmp)];
}
function _RSR(a, b, d) {
  const sa = Math.sin(a), sb = Math.sin(b), ca = Math.cos(a), cb = Math.cos(b);
  const p2 = 2 + d * d - 2 * Math.cos(a - b) + 2 * d * (sb - sa);
  if (p2 < 0) return null;
  const tmp = Math.atan2(ca - cb, d - sa + sb);
  return [mod2pi(a - tmp), Math.sqrt(p2), mod2pi(tmp - b)];
}
function _LSR(a, b, d) {
  const sa = Math.sin(a), sb = Math.sin(b), ca = Math.cos(a), cb = Math.cos(b);
  const p2 = -2 + d * d + 2 * Math.cos(a - b) + 2 * d * (sa + sb);
  if (p2 < 0) return null;
  const p = Math.sqrt(p2);
  const tmp = Math.atan2(-ca - cb, d + sa + sb) - Math.atan2(-2, p);
  return [mod2pi(tmp - a), p, mod2pi(tmp - b)];
}
function _RSL(a, b, d) {
  const sa = Math.sin(a), sb = Math.sin(b), ca = Math.cos(a), cb = Math.cos(b);
  const p2 = -2 + d * d + 2 * Math.cos(a - b) - 2 * d * (sa + sb);
  if (p2 < 0) return null;
  const p = Math.sqrt(p2);
  const tmp = Math.atan2(ca + cb, d - sa - sb) - Math.atan2(2, p);
  return [mod2pi(a - tmp), p, mod2pi(b - tmp)];
}
function _RLR(a, b, d) {
  const sa = Math.sin(a), sb = Math.sin(b), ca = Math.cos(a), cb = Math.cos(b);
  const tmp = (6 - d * d + 2 * Math.cos(a - b) + 2 * d * (sa - sb)) / 8;
  if (Math.abs(tmp) > 1) return null;
  const p = mod2pi(2 * Math.PI - Math.acos(tmp));
  const t = mod2pi(a - Math.atan2(ca - cb, d - sa + sb) + p / 2);
  return [t, p, mod2pi(a - b - t + p)];
}
function _LRL(a, b, d) {
  const sa = Math.sin(a), sb = Math.sin(b), ca = Math.cos(a), cb = Math.cos(b);
  const tmp = (6 - d * d + 2 * Math.cos(a - b) + 2 * d * (sb - sa)) / 8;
  if (Math.abs(tmp) > 1) return null;
  const p = mod2pi(2 * Math.PI - Math.acos(tmp));
  const t = mod2pi(-a - Math.atan2(ca - cb, d + sa - sb) + p / 2);
  return [t, p, mod2pi(b - a - t + p)];
}
const DUBINS_WORDS = [
  { f: _LSL, s: ['L', 'S', 'L'] },
  { f: _RSR, s: ['R', 'S', 'R'] },
  { f: _LSR, s: ['L', 'S', 'R'] },
  { f: _RSL, s: ['R', 'S', 'L'] },
  { f: _RLR, s: ['R', 'L', 'R'] },
  { f: _LRL, s: ['L', 'R', 'L'] },
];

// advance a config q = [x, y, theta] along one primitive (L/R/S) by `seg` (a turn
// angle in rad, or a straight length in units of R) with real turn radius R
function _dubinsStep(q, type, seg, R) {
  const th = q[2];
  if (type === 'L')
    return [q[0] + R * (Math.sin(th + seg) - Math.sin(th)), q[1] - R * (Math.cos(th + seg) - Math.cos(th)), th + seg];
  if (type === 'R')
    return [q[0] - R * (Math.sin(th - seg) - Math.sin(th)), q[1] + R * (Math.cos(th - seg) - Math.cos(th)), th - seg];
  return [q[0] + R * seg * Math.cos(th), q[1] + R * seg * Math.sin(th), th]; // S
}

// shortest Dubins path between poses p0, p1 ([x, y, heading]) with turn radius R,
// sampled to a polyline roughly every `ds` px
function dubinsPair(p0, p1, R, ds) {
  const th = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  const d = dist(p0, p1) / R;
  const a = mod2pi(p0[2] - th);
  const b = mod2pi(p1[2] - th);
  let best = null, bestLen = Infinity, bestTypes = null;
  for (const w of DUBINS_WORDS) {
    const r = w.f(a, b, d);
    if (!r) continue;
    const len = r[0] + r[1] + r[2];
    if (len < bestLen) { bestLen = len; best = r; bestTypes = w.s; }
  }
  if (!best) return [[p0[0], p0[1]], [p1[0], p1[1]]]; // degenerate fallback
  const pts = [[p0[0], p0[1]]];
  let q = p0.slice();
  for (let i = 0; i < 3; i++) {
    const seg = best[i];
    const steps = Math.max(1, Math.ceil((seg * R) / ds));
    for (let k = 1; k <= steps; k++) {
      const sub = _dubinsStep(q, bestTypes[i], (seg * k) / steps, R);
      pts.push([sub[0], sub[1]]);
    }
    q = _dubinsStep(q, bestTypes[i], seg, R);
  }
  return pts;
}

// chain Dubins paths through a list of poses [[x, y, heading], ...]
function dubinsChain(poses, R, ds) {
  const out = [[poses[0][0], poses[0][1]]];
  for (let i = 0; i < poses.length - 1; i++) {
    const seg = dubinsPair(poses[i], poses[i + 1], R, ds);
    for (let k = 1; k < seg.length; k++) out.push(seg[k]);
  }
  return out;
}

// cumulative arc length for a polyline
function arcLengths(points) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + dist(points[i - 1], points[i]));
  return cum;
}

// point on a polyline at arc length s (clamped)
function pointAtArc(points, cum, s) {
  const total = cum[cum.length - 1];
  s = Math.min(total, Math.max(0, s));
  // binary search for the segment
  let lo = 0,
    hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < s) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(1, lo);
  const seg = cum[i] - cum[i - 1] || 1;
  const t = (s - cum[i - 1]) / seg;
  return [lerp(points[i - 1][0], points[i][0], t), lerp(points[i - 1][1], points[i][1], t)];
}

// resample the slice [s0, s1] of a polyline into `count` evenly spaced points
function resampleSlice(points, cum, s0, s1, count) {
  const out = [];
  for (let i = 0; i <= count; i++) out.push(pointAtArc(points, cum, lerp(s0, s1, i / count)));
  return out;
}

// build the outline of a tapered "snake body" from a centerline polyline and
// return an SVG path string. `pointy` (0..1) shapes the tail: 0 keeps it full
// width with a rounded cap, 1 tapers it to a long sharp needle. `headTaperFrac`
// (>0) tapers the HEAD end to a point over that fraction of the body — used with
// the open chevron so the body comes to a point at the tip instead of poking out.
function ribbonPath(center, halfWidth, pointy = 0.5, headTaperFrac = 0) {
  const m = center.length - 1;
  if (m < 1) return '';
  const tailW = halfWidth * (1 - pointy); // half-width at the very tail
  const taperLen = lerp(0.12, 0.6, pointy); // pointier → taper over more length
  const left = [],
    right = [];
  for (let i = 0; i <= m; i++) {
    const prev = center[Math.max(0, i - 1)];
    const next = center[Math.min(m, i + 1)];
    let tx = next[0] - prev[0],
      ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    const nx = -ty,
      ny = tx; // unit normal
    let hw = lerp(tailW, halfWidth, smoothstep(0, taperLen, i / m));
    if (headTaperFrac > 0) hw *= smoothstep(0, headTaperFrac, 1 - i / m); // taper to a point at the head
    left.push([center[i][0] + nx * hw, center[i][1] + ny * hw]);
    right.push([center[i][0] - nx * hw, center[i][1] - ny * hw]);
  }
  let d = `M ${left[0][0]} ${left[0][1]}`;
  for (let i = 1; i <= m; i++) d += ` L ${left[i][0]} ${left[i][1]}`;
  for (let i = m; i >= 0; i--) d += ` L ${right[i][0]} ${right[i][1]}`;
  // round the tail with a semicircular cap when it isn't a sharp point
  if (tailW > 0.5) d += ` A ${tailW} ${tailW} 0 0 1 ${left[0][0]} ${left[0][1]}`;
  return d + ' Z';
}

// ---------------------------------------------------------------------------
// Slarrow
// ---------------------------------------------------------------------------
export class Slarrow {
  constructor(opts = {}) {
    this.color = opts.color ?? '#e1251b';
    this.width = opts.width ?? 16; // full body thickness (px)
    this.samples = opts.samples ?? 90; // body smoothness
    this.container = opts.container ?? document.body;
    this.zIndex = opts.zIndex ?? 9999;
    this.shadow = opts.shadow ?? true;
    // default minimum-turn-radius laziness when no explicit turnRadius is given
    // (0 = tight turns, 1 = wide sweeping turns it physically can't beat)
    this.smoothness = opts.smoothness ?? 0.5;
    this.tail = opts.tail ?? 0.5; // tail shape: 0 = round/blunt, 1 = sharp needle
    this.headLength = opts.headLength ?? 28; // arrowhead length in px
    this.headWidth = opts.headWidth ?? 30; // arrowhead total width in px
    this.openHead = opts.openHead ?? false; // true = open chevron (two lines) vs filled triangle

    // overlay SVG, sized to the viewport, never intercepts clicks
    const svg = document.createElementNS(SVGNS, 'svg');
    Object.assign(svg.style, {
      position: 'fixed',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      zIndex: String(this.zIndex),
      overflow: 'visible',
    });
    svg.setAttribute('aria-hidden', 'true');

    const uid = `slarrow-${++_uid}`;
    if (this.shadow) {
      // soft drop shadow like the reference logo
      const s = typeof this.shadow === 'object' ? this.shadow : {};
      const defs = document.createElementNS(SVGNS, 'defs');
      const filter = document.createElementNS(SVGNS, 'filter');
      filter.setAttribute('id', `${uid}-shadow`);
      filter.setAttribute('x', '-50%');
      filter.setAttribute('y', '-50%');
      filter.setAttribute('width', '200%');
      filter.setAttribute('height', '200%');
      const drop = document.createElementNS(SVGNS, 'feDropShadow');
      drop.setAttribute('dx', String(s.dx ?? 3));
      drop.setAttribute('dy', String(s.dy ?? 5));
      drop.setAttribute('stdDeviation', String(s.blur ?? 3));
      drop.setAttribute('flood-color', s.color ?? '#000');
      drop.setAttribute('flood-opacity', String(s.opacity ?? 0.35));
      filter.appendChild(drop);
      defs.appendChild(filter);
      svg.appendChild(defs);
    }

    const g = document.createElementNS(SVGNS, 'g');
    if (this.shadow) g.setAttribute('filter', `url(#${uid}-shadow)`);
    this.body = document.createElementNS(SVGNS, 'path');
    this.body.setAttribute('fill', this.color);
    this.head = document.createElementNS(SVGNS, 'path');
    this.head.setAttribute('fill', this.color);
    g.append(this.body, this.head);
    svg.appendChild(g);

    this.svg = svg;
    this.container.appendChild(svg);

    this._shape = null; // current resting shape (4 bezier points)
    this._raf = null;
    this._resolve = null;
  }

  // ---- static helpers -----------------------------------------------------

  // Build an arrow shape whose head sits at {x,y} pointing EXACTLY toward `angle`
  // (radians, 0 = →). `length` is body length, `curve` bends it convexly (-1..1).
  // We lay out a symmetric convex curve, then rotate the whole shape about the
  // head so the tangent at the head is precisely `angle` — that keeps the natural
  // convex body while guaranteeing the arrowhead points the way you asked.
  static arrowAt({ x, y, angle = 0, length = 180, curve = 0.35 }) {
    const head = [x, y];
    const bend = curve * length;
    // built pointing along +x (dir = →, perp = ↓), curve bulging to +perp
    const tail = [x - length, y];
    const c1 = [x - length * 0.66, y + bend];
    const c2 = [x - length * 0.33, y + bend];
    // the symmetric bend tilts the head tangent (head - c2); rotate everything
    // about the head so that tangent becomes exactly `angle`.
    const delta = angle - Math.atan2(head[1] - c2[1], head[0] - c2[0]);
    const cs = Math.cos(delta),
      sn = Math.sin(delta);
    const rot = (p) => {
      const ox = p[0] - x,
        oy = p[1] - y;
      return [x + ox * cs - oy * sn, y + ox * sn + oy * cs];
    };
    return [rot(tail), rot(c1), rot(c2), head];
  }

  // Arc length (px) of a shape — handy for matching mid-flight body lengths to
  // the resting start/end lengths in the same (arc-length) units.
  static shapeLength(shape, samples = 64) {
    return arcLengths(sampleCubic(shape, samples)).pop();
  }

  // Generate `n` random waypoints inside the viewport (or given bounds). Each is
  // [x, y, angle] — the angle (radians, 0 = →) is the direction the snake must be
  // travelling as it crosses that point. Pass a `seed` for reproducible craziness.
  static randomWaypoints(n, opts = {}) {
    const w = opts.width ?? window.innerWidth;
    const h = opts.height ?? window.innerHeight;
    const pad = opts.padding ?? 80;
    const rnd = opts.seed != null ? mulberry32(opts.seed) : Math.random;
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push([pad + rnd() * (w - 2 * pad), pad + rnd() * (h - 2 * pad), rnd() * Math.PI * 2]);
    }
    return out;
  }

  // ---- public API ---------------------------------------------------------

  // Snap to a shape immediately (no animation).
  set(shape) {
    this._cancel();
    this._shape = shape.map((p) => p.slice());
    const pts = sampleCubic(this._shape, this.samples);
    this._render(pts, this.width / 2);
    return this;
  }

  // Animate from the current shape to `target`. Options:
  //   detours    : number of random spots to visit first (ignored if waypoints given)
  //   waypoints  : explicit spots to fly the head through. Each is [x,y] or
  //                [x,y,angle] — angle (radians) pins the heading the snake must
  //                be travelling as it crosses that point (its marker's direction).
  //   duration   : ms (default scales with travel distance)
  //   midLength  : body length (arc-length px) at mid-flight. The body covers the
  //                start shape at u=0 and the end shape at u=1; set this larger to
  //                make the snake grow long in the middle then shrink back (or
  //                smaller to pinch). Defaults to a plain linear morph.
  //   turnRadius : minimum turn radius in px (car/truck/train steering). The path
  //                can never curve tighter than this, so it takes wide sweeping
  //                arcs — even a loop — to line up on a target. Overrides smoothness.
  //   smoothness : 0..1 shortcut for turnRadius when none is given (0 = tight)
  //   easing     : t->t function (default easeInOutCubic)
  //   seed       : seed for detour randomness
  // Returns a Promise that resolves when the arrow has arrived.
  flyTo(target, opts = {}) {
    this._cancel();
    if (!this._shape) this.set(Slarrow.arrowAt({ x: target[3][0], y: target[3][1] }));

    const start = this._shape.map((p) => p.slice());
    const end = target.map((p) => p.slice());
    const easing = opts.easing ?? easeInOutCubic;
    const flight = this._buildFlight(start, end, opts);

    // duration scales with how far the head actually travels
    const headTravel = flight.total - flight.startLen;
    const duration = opts.duration ?? Math.max(900, Math.min(5000, headTravel * 1.4));

    return new Promise((resolve) => {
      this._resolve = resolve;
      const t0 = performance.now();
      const tick = (now) => {
        const raw = Math.min(1, (now - t0) / duration);
        this._frame(flight, easing(raw));
        if (raw < 1) {
          this._raf = requestAnimationFrame(tick);
        } else {
          this._shape = end;
          this._raf = null;
          this._resolve = null;
          resolve(this);
        }
      };
      this._raf = requestAnimationFrame(tick);
    });
  }

  // Render a single static frame of a flight at progress u (0..1) without
  // animating or changing the resting shape. Handy for previews and tests.
  preview(target, opts = {}, u = 0.5) {
    const startShape = this._shape ?? Slarrow.arrowAt({ x: target[3][0], y: target[3][1] });
    const start = startShape.map((p) => p.slice());
    const end = target.map((p) => p.slice());
    this._frame(this._buildFlight(start, end, opts), Math.max(0, Math.min(1, u)));
    return this;
  }

  // Convenience: fly the head to a point, auto-deriving an end shape.
  flyToPoint(x, y, opts = {}) {
    const angle =
      opts.angle ??
      (this._shape
        ? Math.atan2(y - this._shape[3][1], x - this._shape[3][0])
        : 0);
    const end = Slarrow.arrowAt({ x, y, angle, length: opts.length ?? 180, curve: opts.curve ?? 0.3 });
    return this.flyTo(end, opts);
  }

  // Remove the overlay from the page.
  destroy() {
    this._cancel();
    this.svg.remove();
  }

  // ---- internals ----------------------------------------------------------

  _cancel() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    if (this._resolve) {
      this._resolve(this);
      this._resolve = null;
    }
  }

  // assemble the master path (startCurve + smoothed travel + endCurve) plus the
  // arc-length bookkeeping the per-frame snake window needs
  _buildFlight(start, end, opts) {
    let waypoints = opts.waypoints;
    if (!waypoints) {
      const n = Math.max(0, Math.min(20, Math.round(opts.detours ?? 0)));
      waypoints = n ? Slarrow.randomWaypoints(n, { seed: opts.seed }) : [];
    }

    const startCurve = sampleCubic(start, this.samples);
    const endCurve = sampleCubic(end, this.samples);
    const headStart = startCurve[startCurve.length - 1];
    const tailEnd = endCurve[0];

    // initial heading = the direction the arrow's head is already pointing, so
    // it sets off THAT way and curves toward its goal (never pivots in place)
    const before = startCurve[startCurve.length - 2] || start[0];
    const startHeading = Math.atan2(headStart[1] - before[1], headStart[0] - before[0]);
    // final heading = the way the end shape's tail flows (tail → head), so the
    // travel feeds smoothly into the resting end arrow.
    const afterTail = endCurve[1] || tailEnd;
    const endHeading = Math.atan2(afterTail[1] - tailEnd[1], afterTail[0] - tailEnd[0]);

    // poses the snake must pass through: start-head, each waypoint, end-tail.
    // Each is [x, y, heading]. A waypoint may carry its own heading as
    // [x, y, angle]; otherwise we aim it along the path (prev → next).
    const startPose = [headStart[0], headStart[1], startHeading];
    const endPose = [tailEnd[0], tailEnd[1], endHeading];
    const wpPoses = waypoints.map((w, i) => {
      if (w.length > 2 && w[2] != null) return [w[0], w[1], w[2]];
      const prev = i === 0 ? headStart : waypoints[i - 1];
      const next = i === waypoints.length - 1 ? tailEnd : waypoints[i + 1];
      return [w[0], w[1], Math.atan2(next[1] - prev[1], next[0] - prev[0])];
    });
    const poses = [startPose, ...wpPoses, endPose];

    // minimum turn radius (px): explicit turnRadius wins, else derived from
    // smoothness 0..1. Bigger R = wider, lazier turns it physically can't beat.
    const smoothness = Math.max(0, Math.min(1, opts.smoothness ?? this.smoothness));
    const R = Math.max(2, opts.turnRadius != null ? opts.turnRadius : lerp(8, 400, smoothness));

    const travel = dubinsChain(poses, R, 5);
    const path = startCurve.concat(travel.slice(1), endCurve.slice(1)); // drop seams
    const cum = arcLengths(path);
    const startLen = arcLengths(startCurve).pop();
    const endLen = arcLengths(endCurve).pop();
    // body length at mid-flight (arc-length px). Defaults to the average of the
    // two ends → a plain linear morph; set it bigger/smaller to make the snake
    // grow then shrink (or pinch) as it travels.
    const midLen = opts.midLength != null ? opts.midLength : (startLen + endLen) / 2;
    return { path, cum, startLen, endLen, midLen, total: cum[cum.length - 1] };
  }

  // render the snake at progress u: the head slides from end-of-startCurve to
  // end-of-path while the body length follows start → mid → end. The body exactly
  // covers the start/end shapes at u=0/1 (seamless), bulging to midLen at u=0.5.
  _frame(flight, u) {
    const { path, cum, startLen, endLen, midLen, total } = flight;
    const headPos = lerp(startLen, total, u);
    const linear = lerp(startLen, endLen, u);
    const bulge = (midLen - (startLen + endLen) / 2) * 4 * u * (1 - u); // 0 at ends, peak at u=0.5
    const bodyLen = Math.max(2, linear + bulge);
    const tailPos = Math.max(0, headPos - bodyLen);
    const center = resampleSlice(path, cum, tailPos, headPos, this.samples);
    this._render(center, this.width / 2);
  }

  _render(center, halfWidth) {
    if (center.length < 2) return;
    const cum = arcLengths(center);
    const total = cum[cum.length - 1];

    // arrowhead dimensions in px: headLength along the arrow, headWidth across.
    const headLen = Math.min(total * 0.9, this.headLength);
    const baseHalf = this.headWidth / 2;
    // Open chevron: run the body straight to the tip at full width (no taper).
    // Filled triangle: overlap the body partway INTO the triangle so a curved
    // path can't leave a gap at the base; clamp the overlap so the body never
    // pokes out past the narrowing triangle sides.
    let bodyEnd;
    if (this.openHead) {
      bodyEnd = total;
    } else {
      const overlap = Math.max(0, Math.min(0.5, 1 - halfWidth / Math.max(1, baseHalf)));
      bodyEnd = Math.max(0, total - headLen * (1 - overlap));
    }
    const headTaperFrac = 0;

    // body centerline, sampled up to the body end
    const n = center.length;
    const bodyCenter = [];
    for (let i = 0; i <= n; i++) bodyCenter.push(pointAtArc(center, cum, (bodyEnd * i) / n));

    // arrowhead: aim it along the true tangent at the very tip (a short lookback,
    // NOT a chord across the whole curved head region) so it points exactly where
    // the path is heading — and at journey's end, exactly the requested angle.
    const tip = center[center.length - 1];
    let behind = center[center.length - 2] || center[0]; // smallest lookback = tip tangent
    let dx = tip[0] - behind[0],
      dy = tip[1] - behind[1];
    if (Math.hypot(dx, dy) < 1e-3) {
      behind = pointAtArc(center, cum, Math.max(0, total - 6));
      dx = tip[0] - behind[0];
      dy = tip[1] - behind[1];
    }
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const nx = -dy,
      ny = dx;
    const baseC = [tip[0] - dx * headLen, tip[1] - dy * headLen]; // symmetric base along the tangent
    const c1 = [baseC[0] + nx * baseHalf, baseC[1] + ny * baseHalf];
    const c2 = [baseC[0] - nx * baseHalf, baseC[1] - ny * baseHalf];

    if (this.openHead) {
      // open chevron: two strokes meeting at the tip (Streamload-logo style)
      this.head.setAttribute('d', `M ${c1[0]} ${c1[1]} L ${tip[0]} ${tip[1]} L ${c2[0]} ${c2[1]}`);
      this.head.setAttribute('fill', 'none');
      this.head.setAttribute('stroke', this.color);
      this.head.setAttribute('stroke-width', Math.max(2, halfWidth * 1.5));
      this.head.setAttribute('stroke-linecap', 'round');
      this.head.setAttribute('stroke-linejoin', 'round');
    } else {
      // solid filled triangle
      this.head.setAttribute('d', `M ${tip[0]} ${tip[1]} L ${c1[0]} ${c1[1]} L ${c2[0]} ${c2[1]} Z`);
      this.head.setAttribute('fill', this.color);
      this.head.setAttribute('stroke', 'none');
    }
    this.body.setAttribute('d', ribbonPath(bodyCenter, halfWidth, this.tail, headTaperFrac));
  }
}

export { Slarrow as SnakeArrow }; // back-compat alias
export default Slarrow;
