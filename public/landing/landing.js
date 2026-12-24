/* The landing page's motion and its few controls (markup: src/landing/landing.html). Plain browser script, no
   framework, so the first page anyone opens stays light. With scripts off, every section still shows finished. */
/* run once the element is within two screens of the reader */
const near = (el, fn) => new IntersectionObserver((es, io) => es.forEach(e => { if (e.isIntersecting || e.boundingClientRect.top < 0) { io.disconnect(); fn(); } }), { rootMargin: '0px 0px 200% 0px' }).observe(el);

(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const hero = $('#hero'), tour = $('.tour'), phone = $('.phone'), cap = $('.cap'), ball = $('.ball'), mk = $('#mk'), mkL = $('#mk-l'), mkR = $('#mk-r'), mkS = $('#mk-spot');
  const navEl = $('.nav'), air = $$('.pin > .cl'), caps = $$('.cap-item'), dashes = $$('.dashes b'), chaps = $$('.chap button'), fills = $$('.chap b');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOut = t => 1 - Math.pow(1 - t, 4);
  const easeInOut = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const seek = new URLSearchParams(location.search).has('seek');

  /* the whole phone always shows, at Pear's size: about 230-270 wide on a phone, up to 300 on a tablet and 333 beside the
     words. Heights come from the pinned box (100svh), so a phone browser hiding its bars doesn't resize anything. */
  const wideTour = matchMedia('(min-width:900px),(min-width:600px) and (max-height:560px)');
  const pin = $('.pin'), TALL = 2.086;                               // the phone's height over its width
  function size() {
    const vh = pin.offsetHeight, vw = document.documentElement.clientWidth, st = getComputedStyle(pin);
    const room = vh - parseFloat(st.paddingTop) - parseFloat(st.paddingBottom) - (wideTour.matches ? 0 : parseFloat(st.rowGap) + $('.cap').offsetHeight);
    const W = Math.min(room / TALL, wideTour.matches ? 333 : Math.min(300, vw - 64, Math.max(262, (vh - 304) * .49)));
    document.documentElement.style.setProperty('--W', W + 'px');
    document.documentElement.style.setProperty('--k', W * .93 / 393);
  }
  size(); addEventListener('resize', size);

  /* springs on scroll values, same feel as Pear's (stiffness 120, damping 40, mass .8) */
  function spring(x) { return { x, v: 0, to: x }; }
  function stepSpring(s, dt) {
    if (reduce || seek) { s.x = s.to; s.v = 0; return s.x; }
    const F = -120 * (s.x - s.to) - 40 * s.v; s.v += F / .8 * dt; s.x += s.v * dt; return s.x;
  }
  const rise = spring(0), fly = spring(0);

  /* ball entrance (from the hero), then scroll takes over */
  const FRAMES = 60, COLS = 10, ROWS = 6, SPIN = 1500, GLIDE = 1150, DELAY = 250;
  function frame(i) { ball.style.backgroundPosition = `${(i % COLS) * 100 / (COLS - 1)}% ${Math.floor(i / COLS) * 100 / (ROWS - 1)}%`; }

  let step = -1, t0 = null;
  function setStep(i) {
    if (i === step) return; step = i;
    chaps.forEach((c, k) => { c.classList.toggle('on', k === i); k === i ? c.setAttribute('aria-current', 'step') : c.removeAttribute('aria-current'); });
    caps.forEach((c, k) => c.classList.toggle('on', k === i));
  }

  function render(now, dt) {
    const y = scrollY, vh = innerHeight;
    /* 1 · the phone rises: Pear maps the first 30% of a 1340px hero window to fade, 100%→0 lift and .92→1 scale */
    rise.to = clamp(y / 420);
    fly.to = clamp(y / 380);
    const r = stepSpring(rise, dt), f = stepSpring(fly, dt);
    phone.style.opacity = r;
    phone.style.transform = `translateY(${(1 - r) * 100}%) scale(${.92 + .08 * r})`;

    /* caption fades in as the tour reaches the top (Pear: 'start 0.35' → 'start start') */
    const tr = tour.getBoundingClientRect();
    document.body.classList.toggle('pinned', tr.top <= 0 && tr.bottom >= vh);
    cap.style.opacity = clamp(1 - tr.top / (vh * .35));
    air.forEach(c => c.style.opacity = clamp(1.4 - tr.top / (vh * .4)));   // the tour's own clouds stay out of the hero's pitch

    /* 2 · steps: 5 chapters over the pinned scroll; dashes fill linearly */
    const u = clamp(-tr.top / (tr.height - vh));
    const pos = u * 5, i = Math.min(4, Math.floor(pos)), lt = clamp(pos - i);
    setStep(i);
    dashes.forEach((d, k) => d.style.transform = `scaleX(${clamp(pos - k)})`);
    fills.forEach((d, k) => d.style.transform = `scaleY(${clamp(pos - k)})`);
    play(i, dt);

    /* 3 · the ball: spin-in entrance, then it flies into the match card's centre spot */
    const te = (t0 === null ? 0 : now - t0) - DELAY;
    const g = easeOut(clamp(te / GLIDE));
    frame(Math.min(FRAMES - 1, Math.max(0, Math.floor(clamp(te / SPIN) * FRAMES))));
    const settle = clamp((te - SPIN) / 900);
    const float = Math.sin((te - SPIN) / 5200 * Math.PI * 2) * 6 * settle;
    const hr = hero.getBoundingClientRect(), mr = mk.getBoundingClientRect();
    const c = clamp(f);
    const hold = easeOut(clamp(c / .1));                      // once it lifts off, it no longer scrolls with the page
    const w = innerWidth, big = w >= 900, mid = big && w < 1400, B = mid ? 148 : big ? 208 : w < 350 ? 100 : w < 400 ? 112 : 124;
    const hx = (big ? hr.left + Math.min(hr.width * .5 + 560, hr.width - (mid ? 84 : 120)) : hr.right - 24) + 190 * (1 - g), hy = lerp(hr.top, 0, hold) + (mid ? 168 : big ? 236 : w < 350 ? 126 : w < 400 ? 146 : 154) - 30 * (1 - g) + float * (1 - hold);
    // the mark's circle (r 47 of its 120 drawing) on screen
    const mu = mr.height / (113.72 - 6.28), mx = mr.left + (60 - 13) * mu, my = mr.top + (60 - 6.28) * mu, md = 94 * mu;
    const k = 1 - Math.pow(1 - clamp(c / .8), 2.2);       // flight: leaves at once, eases into the logo
    const sizeNow = lerp(B * (.86 + .14 * g), md, k);
    const cx = lerp(hx, mx, k), cy = lerp(hy, my, k) - Math.sin(k * Math.PI) * 26;
    ball.style.width = ball.style.height = sizeNow + 'px';
    ball.style.transform = `translate3d(${cx - sizeNow / 2}px, ${cy - sizeNow / 2}px, 0)`;
    // the logo makes room as the ball leaves (closes into a ball shape and fades), then takes it in
    const away = easeOut(clamp(c / .12)) * (1 - clamp((c - .8) / .08));   // 1 while the ball is travelling
    const swap = clamp((c - .8) / .08);                    // ball → closed mark
    const open = easeInOut(clamp((c - .88) / .12));        // closed mark → the real, offset mark
    const closed = Math.max(away, 1 - open) * (c > .02 ? 1 : 0);
    ball.style.opacity = c < .8 ? 1 : 1 - swap;
    mk.style.opacity = c <= .02 ? 1 : (c < .8 ? 1 - away : swap);
    mkL.style.transform = `translate(${12.5 * closed}px, ${9 * closed}px)`;
    mkR.style.transform = `translate(${-12.5 * closed}px, ${-9 * closed}px)`;
    mkS.style.opacity = c <= .02 ? 1 : open;
    mkS.style.transform = `scale(${.4 + .6 * (c <= .02 ? 1 : open)})`;
    mkS.style.transformOrigin = '60px 60px';
  }

  /* ── the tour player, Pear's model: scroll only picks the step; inside a step the beats play on a
     clock at real speed (recordings at 1×, taps timed in ms), then hold on the last frame. Coming
     back into a step replays it. Paused while the tab is hidden; reduced motion shows each end frame. */
  const L = id => $('#L-' + id);
  const vids = $$('video.m'), screens = $$('.m');
  const net = navigator.connection, light = reduce || !!net && (net.saveData || /2g/.test(net.effectiveType || ''));
  async function loadClips() {
    for (const src of new Set(vids.map(v => v.dataset.src))) {
      try { const u = URL.createObjectURL(await (await fetch(src)).blob()); vids.forEach(v => { if (v.dataset.src === src) { v.preload = 'auto'; v.src = u; } }); } catch { /* its still stays up */ }
    }
  }
  if (!light) { if (document.readyState === 'complete') loadClips(); else addEventListener('load', loadClips, { once: true }); }
  const tap = $('#tap'), ring = tap.firstElementChild, K = 393 / 390;  // recordings are 390pt wide
  // segments: [from ms, to ms, layer, clip start s, clip end s, enter]  · taps: Pear's land 0.28s into a beat
  const CH = [
    { T: 0, seg: [[0, 1e9, 'home']], taps: [] },
    { T: 4300,                                                      // 02 · Side
      seg: [[0, 640, 'home'], [640, 2180, 'room', 0, 0, 'slide'], [2180, 4300, 'stake', .25, 2.35]],
      taps: [{ land: 280, x: 195, y: 330 },                         // the Chelsea card
             { land: 1820, x: 113, y: 653 },                        // Back YES
             { land: 3230, x: 190, y: 483 }] },                     // the stake amount
    { T: 6000,                                                      // 03 · Rivals
      seg: [[0, 1200, 'stake', 2.3, 3.5], [1200, 2400, 'stake2', 5.4, 6.6], [2400, 6000, 'fill', 5.0, 8.6]],
      taps: [{ swipe: 1, land: 250, from: [73, 728], to: [343, 728], d0: 420, d1: 1180,      // slide to join, on the thumb's
               path: [[0, 0], [.105, .033], [.237, .118], [.368, .23], [.5, .43], [.632, .63], [.763, .8], [.895, .92], [1, 1]] }, // measured track
             { swipe: 1, land: 2750, from: [200, 640], to: [200, 300], d0: 2850, d1: 3900 }] }, // up to the chat
    { T: 7200,                                                      // 04 · Live: 1-1 chat → the goal → the chat explodes
      seg: [[0, 1600, 'goal', 3.6, 5.2], [1600, 4900, 'goal2', .2, 3.5], [4900, 7200, 'goal', 5.4, 7.7]],
      taps: [{ swipe: 1, land: 4200, from: [200, 640], to: [200, 340], d0: 4350, d1: 4850 }] },
    { T: 2600, seg: [[0, 2600, 'won', 0, 2.6]], taps: [] },          // 05 · Paid
  ];
  const bez = (x1, y1, x2, y2) => t => {                          // cubic-bezier, solved for x
    let u = t; for (let n = 0; n < 6; n++) { const x = 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u * u * x2 + u ** 3 - t;
      const dx = 3 * (1 - u) ** 2 * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (1 - x2); if (Math.abs(dx) < 1e-6) break; u = clamp(u - x / dx); }
    return 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u * u * y2 + u ** 3; };
  const ew = bez(.33, 1, .68, 1), eB = bez(.45, 0, .55, 1), ek = bez(.42, 0, .58, 1);
  const keys = (t, times, vals) => {                              // keyframes with Pear's ease between each pair
    if (t <= times[0]) return vals[0];
    for (let n = 1; n < times.length; n++) if (t <= times[n]) return lerp(vals[n - 1], vals[n], ew((t - times[n - 1]) / (times[n] - times[n - 1] || 1)));
    return vals[vals.length - 1];
  };
  function touch(c, t) {                                          // where the finger is at chapter time t (ms)
    let out = null;
    for (const p of c.taps) {
      const s0 = p.land - 180;
      if (!p.swipe) {
        const q = (t - s0) / 770; if (q < 0 || q > 1) continue;
        out = { x: p.x, y: p.y, o: keys(q, [0, .234, .338, .506, 1], [0, 1, 1, 1, 0]), sc: keys(q, [0, .234, .338, .506, 1], [1.35, 1, .86, 1, 1]), land: p.land };
      } else {
        const a = p.d1 + 180 - s0, q = (t - s0) / a; if (q < 0 || q > 1) continue;
        const l = (p.land - s0) / a, w = clamp((t - p.d0) / (p.d1 - p.d0));
        let m = eB(w);
        if (p.path) for (let n = 1; n < p.path.length; n++) if (w <= p.path[n][0]) { const [a0, b0] = p.path[n - 1], [a1, b1] = p.path[n]; m = lerp(b0, b1, (w - a0) / (a1 - a0)); break; }
        out = { x: lerp(p.from[0], p.to[0], m), y: lerp(p.from[1], p.to[1], m), land: p.land,
                o: keys(q, [0, l, (p.d1 - s0) / a, 1], [0, 1, 1, 0]), sc: keys(q, [0, l, (p.land + 80 - s0) / a, 1], [1.35, 1, .9, .9]) };
      }
    }
    return out;
  }
  let chapter = -1, cms = 0, seekCh = null;
  const lastLayer = i => i > 0 ? CH[i - 1].seg[CH[i - 1].seg.length - 1][2] : 'home';
  function play(i, dt) {
    const c = CH[i];
    if (i !== chapter) { chapter = i; cms = 0; }                     // a new step (or coming back to one) starts over
    const tr = tour.getBoundingClientRect(), inView = tr.top < innerHeight && tr.bottom > 0;
    if (light) {                                                    // reduced motion, data saver: each step's last frame, still
      screens.forEach(m => { m.style.opacity = 0; m.style.transform = ''; });
      L(i ? 'end' + i : 'home').style.opacity = 1; vids.forEach(v => v.paused || v.pause());
      tap.style.opacity = 0; ring.style.opacity = 0; return;
    }
    if (seek) cms = seekCh ?? c.T;
    else if (inView && document.visibilityState === 'visible') cms = Math.min(c.T, cms + dt * 1000);
    const t = cms;
    // which segment is on, and the layer it fades in over
    let k = c.seg.findIndex(g => t < g[1]); if (k < 0) k = c.seg.length - 1;
    const g = c.seg[k], under = k > 0 ? c.seg[k - 1][2] : lastLayer(i);
    const e = ek(clamp((t - g[0]) / (g[5] === 'slide' ? 150 : 220)));
    const top = L(g[2]), bot = L(under);
    screens.forEach(m => { if (m === top || m === bot) return; m.style.opacity = 0; m.style.transform = ''; m.style.zIndex = 0; });
    if (bot !== top) { bot.style.opacity = 1; bot.style.zIndex = 1; bot.style.transform = ''; }
    top.style.zIndex = 2;                                           // the incoming screen always paints over the outgoing one
    top.style.opacity = bot === top ? 1 : e;
    top.style.transform = g[5] === 'slide' ? `translateX(${(1 - e) * 50}px)` : '';   // Pear's screen change: in from the right
    // the recording plays at 1× inside its segment, then holds
    vids.forEach(v => { if (v !== top && !v.paused) v.pause(); });
    // a video that hasn't played yet is slow to show a new frame, so each hidden one waits at its next start
    const upcoming = [...c.seg.slice(k + 1), ...(CH[i + 1]?.seg ?? [])];
    vids.forEach(v => {
      if (v === top || v === bot || v.readyState < 1 || v.seeking) return;
      const nx = upcoming.find(n => L(n[2]) === v);
      if (nx && Math.abs(v.currentTime - nx[3]) > .05) v.currentTime = nx[3];
    });
    if (top.tagName === 'VIDEO' && top.readyState >= 1) {
      const want = Math.min(g[4], g[3] + (t - g[0]) / 1000, (top.duration || 1e9) - .06);   // never ask for the very last instant
      const done = want >= Math.min(g[4], (top.duration || 1e9) - .06) - .001 || seek || reduce;
      if (done) { if (!top.paused) top.pause(); if (Math.abs(top.currentTime - want) > .03) top.currentTime = want; }
      else {
        if (Math.abs(top.currentTime - want) > .25) top.currentTime = want;
        if (top.paused) top.play().catch(() => {});
      }
    }
    // the finger
    const f = touch(c, t);
    if (!f) { tap.style.opacity = 0; ring.style.opacity = 0; return; }
    tap.style.opacity = f.o;
    tap.style.transform = `translate(${f.x * K}px, ${f.y * K}px) scale(${f.sc})`;
    const r = (t - f.land) / 500;                                   // the ring on contact
    ring.style.opacity = r < 0 || r > 1 ? 0 : keys(r, [0, .05, 1], [0, .45, 0]);
    ring.style.transform = `scale(${r < 0 ? 1 : lerp(1, 2.1, ew(clamp(r)))})`;
  }

  let last = performance.now(), fade = -1, gone = 0;
  function tick(now) {
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    document.body.classList.toggle('past', hero.getBoundingClientRect().bottom < 64);
    const nf = clamp(scrollY / 60); if (nf !== fade) { fade = nf; navEl.style.setProperty('--navfade', nf); }
    // well past the tour nothing here shows: let the springs settle, then rest until the reader comes back up
    gone = tour.getBoundingClientRect().bottom < -200 ? gone + dt : 0;
    if (gone < 1.5) render(now, dt);
    requestAnimationFrame(tick);
  }
  chaps.forEach((c, k) => c.addEventListener('click', () => {
    const r = tour.getBoundingClientRect(); scrollTo({ top: scrollY + r.top + (r.height - innerHeight) * (k + .04) / 5, behavior: reduce ? 'auto' : 'smooth' }); }));
  if (seek) window.seekTo = (y, ms = 4000, ch = null) => { seekCh = ch; scrollTo(0, y); last = performance.now(); t0 = last - ms; render(last, 0); };
  const img = new Image(); img.onload = () => { t0 = performance.now(); }; img.src = '/landing/ball_spin.webp';
  if (reduce) t0 = -1e9;
  requestAnimationFrame(tick);
})();

/* ── 3 · the sentence opens line by line as you read: each line starts narrow and pale, then breathes out
   to its full width and colour. Lines are fixed from the sentence's final layout, so nothing re-wraps.
   Scroll-driven with the tour's spring (Pear's 120/40/.8); reduced motion shows it finished. */
(() => {
  const ask = document.getElementById('ask'), said = ask.querySelector('.said');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
  const eio = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const PALE = [142, 180, 218], INK = [20, 26, 58], SLATE = [75, 92, 128];
  const mix = (a, b, t) => `rgb(${a.map((c, i) => Math.round(lerp(c, b[i], t))).join(' ')})`;
  const words = [];                                                  // [text, colour] in reading order
  said.querySelector('.lead').textContent.trim().split(/\s+/).forEach(w => words.push([w, INK]));
  said.querySelector('.rest').textContent.trim().split(/\s+/).forEach(w => words.push([w, SLATE]));
  const dotHTML = said.querySelector('.dot').outerHTML + said.querySelector('.sr-dot').outerHTML;
  let dot = null;
  let lines = [];
  function layout() {                                                // break into lines at the final width, then freeze them
    const nLead = words.filter(w => w[1] === INK).length;           // the first sentence gets its own lines
    const put = (from, to) => `<span class="half">${words.slice(from, to).map(([w], n) => `<span class="w" data-i="${from + n}">${w}${from + n === words.length - 1 ? dotHTML : ''}</span>`).join(' ')}</span>`;
    said.innerHTML = put(0, nLead) + put(nLead, words.length);
    const ws = [...said.querySelectorAll('.w')], groups = [];
    ws.forEach(w => { const top = w.offsetTop; const g = groups[groups.length - 1]; if (!g || Math.abs(g.top - top) > 4) groups.push({ top, ws: [w] }); else g.ws.push(w); });
    const end = groups[groups.length - 1], prev = groups[groups.length - 2];
    if (end.ws.length === 1 && prev?.ws.length > 2) end.ws.unshift(prev.ws.pop());   // the last word never sits on a line alone
    said.innerHTML = groups.map(g => `<span class="line">${g.ws.map(w => `<span style="color:${'rgb(' + words[+w.dataset.i][1].join(' ') + ')'}" data-i="${w.dataset.i}">${w.innerHTML}</span>`).join(' ')}</span>`).join('');
    dot = said.querySelector('.dot');
    lines = [...said.querySelectorAll('.line')].map(l => ({ el: l, ws: [...l.children].map(w => [w, words[+w.dataset.i][1]]) }));
  }
  let x = 0, v = 0, last = performance.now(), ready = false;
  document.fonts.ready.then(() => { layout(); ready = true; });
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { ready && layout(); }, 150); });
  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    const r = ask.getBoundingClientRect(), to = reduce ? 1 : clamp(-r.top / (r.height - innerHeight));
    if (reduce) x = to; else { const F = -120 * (x - to) - 40 * v; v += F / .8 * dt; x += v * dt; }
    if (ready && r.bottom > -200 && r.top < innerHeight + 200) {
      const n = lines.length, win = .2, step = (.74 - win) / Math.max(1, n - 1);
      lines.forEach((ln, i) => {
        const e = eio(clamp((x - .08 - i * step) / win));
        ln.el.style.fontVariationSettings = `"wdth" ${lerp(76, 100, e).toFixed(1)}`;
        ln.el.style.fontWeight = Math.round(lerp(430, 700, e));
        ln.ws.forEach(([w, c]) => w.style.color = mix(PALE, c, e));
      });
      if (dot) {                                                     // the mark lands once the last line has opened
        const d = clamp((x - .84) / .1), close = eio(clamp((x - .9) / .08));
        dot.style.opacity = clamp(d * 2);
        dot.style.transform = `translateY(${(1 - eio(d)) * -.35}em) scale(${lerp(.55, 1, eio(d))})`;
        dot.querySelector('.dl').style.transform = `translate(${12.5 * (1 - close)}px, ${9 * (1 - close)}px)`;
        dot.querySelector('.dr').style.transform = `translate(${-12.5 * (1 - close)}px, ${-9 * (1 - close)}px)`;
        dot.querySelector('.ds').style.transform = `scale(${lerp(.3, 1, close)})`;
        dot.querySelector('.ds').style.opacity = close;
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();

/* ── 4 · How Rivaly works. Each scene plays once on a clock (like Pear's cards and Oddie's chat) when it
   comes into view; scroll only fills the match-clock rail. draw(t) is pure, so any moment can be shown:
   reduced motion and no-script both get the finished scene. ─────────────────────────────────────── */
(() => {
  const how = document.getElementById('how'), rail = how.querySelector('.rail'), fill = rail.querySelector('b');
  const sts = [...how.querySelectorAll('.st')], reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
  const eo = x => 1 - Math.pow(1 - x, 4), eio = x => x < .5 ? 8 * x ** 4 : 1 - Math.pow(-2 * x + 2, 4) / 2;
  const seg = (t, a, d) => clamp((t - a) / d);
  const $ = (r, q) => r.querySelector(q);
  const enter = (art, t) => { const k = eo(seg(t, 0, 520)); art.style.opacity = k; art.style.transform = `translateY(${(1 - k) * 16}px)`; };

  const scenes = [
    (art => { const typed = $(art, '.typed'), caret = $(art, '.caret'), mine = $(art, '.mine'), side = $(art, '.side'); const full = typed.textContent;
      return t => { enter(art, t);
        typed.textContent = full.slice(0, Math.round(full.length * seg(t, 520, 760)));
        caret.style.opacity = t > 380 && t < 1650 ? (Math.floor(t / 420) % 2 || t < 1290 ? 1 : 0) : 0;
        const k = eo(seg(t, 1420, 440)); mine.style.opacity = k; mine.style.transform = `translateY(${(1 - k) * 8}px)`;
        const c = eo(seg(t, 1560, 260)); side.style.transform = `scale(${lerp(.9, 1, c)})`; }; }),
    (art => { const slot = $(art, '.slot'), dots = [...slot.children], av = $(art, '.p-no .av'), w8 = $(art, '.w8'), nm = $(art, '.nm'), nm2 = $(art, '.nm2'),
        bn = $(art, '.bn'), by = $(art, '.by'), pool = $(art, '.pool'), vs = $(art, '.vs');
      return t => { enter(art, t);
        const k = eo(seg(t, 1250, 520));
        slot.style.opacity = 1 - k; dots.forEach((d, i) => d.style.opacity = t < 1250 ? .35 + .65 * (Math.floor(t / 260 - i) % 3 === 0) : 1);
        av.style.opacity = k; av.style.transform = `translateX(${(1 - k) * 22}px) scale(${lerp(.9, 1, k)})`;
        w8.style.opacity = 1 - k; nm.style.opacity = k; nm2.style.opacity = eo(seg(t, 1380, 400));
        vs.style.color = k > .5 ? 'var(--ink)' : '#a7b0c2';
        const b = eio(seg(t, 1450, 760)), gap = b > 0 ? 1.5 : 0;
        by.style.clipPath = `inset(0 calc(${50 * b}% + ${gap}px) 0 0 round 4px)`; bn.style.clipPath = `inset(0 0 0 calc(${100 - 50 * b}% + ${gap}px) round 4px)`;
        pool.style.opacity = eo(seg(t, 1900, 420)); }; }),
    (art => { const goal = $(art, '.goal'), roll = [...art.querySelectorAll('.roll em')], msgs = $(art, '.msgs'), ps = [...msgs.children], min = $(art, '.min'), board = $(art, '.board');
      const arrive = [-1, -1, 650, 3050, 3550];                       // when each chat line lands (the first two are already there)
      return t => { enter(art, t);
        let shift = 0;
        ps.forEach((p, i) => { const a = arrive[i]; const k = a < 0 ? 1 : eo(seg(t, a, 380)); p.style.opacity = a < 0 ? 1 : k; shift += (1 - k) * 36; });
        msgs.style.transform = `translateY(${shift}px)`;
        // the one loud moment: the goal sweeps across the board, the score turns over under it
        const g0 = 1650, inK = eio(seg(t, g0, 300)), outK = eio(seg(t, g0 + 1150, 240));
        goal.style.clipPath = outK > 0 ? `inset(0 0 0 ${outK * 100}%)` : `inset(0 ${(1 - inK) * 100}% 0 0)`;
        const sh = seg(t, g0, 260); board.style.transform = sh > 0 && sh < 1 ? `translateX(${Math.sin(sh * Math.PI * 5) * (1 - sh) * 3}px)` : '';
        const r = eio(seg(t, g0 + 250, 420)); roll.forEach(e => e.style.transform = `translateY(${-100 * r}%)`);
        const tint = seg(t, g0 + 1450, 900); roll[1].style.color = r > 0 ? `color-mix(in srgb, var(--yes) ${Math.round((1 - tint) * 100)}%, var(--ink))` : '';
        min.textContent = '89′'; }; }),
    (art => { const won = $(art, '.won em'), path = $(art, '.to path'), to = $(art, '.to'), split = $(art, '.split'), again = $(art, '.again');
      return t => { enter(art, t);
        const w = eo(seg(t, 420, 620)); won.style.display = 'inline-block'; won.style.transformOrigin = '0 100%'; won.style.opacity = eo(seg(t, 420, 260)); won.style.transform = `translateY(${(1 - w) * 18}px) scale(${lerp(.94, 1, w)})`;
        path.style.strokeDashoffset = 16 * (1 - eo(seg(t, 1150, 360))); to.style.opacity = eo(seg(t, 1050, 300));
        split.style.opacity = eo(seg(t, 1300, 400));
        const k = eo(seg(t, 1900, 480)); again.style.opacity = k; again.style.transform = `translateY(${(1 - k) * 10}px)`; }; }),
  ];
  const S = sts.map((st, i) => ({ st, art: $(st, '.art'), T: +st.dataset.t || 3000, draw: scenes[i]($(st, '.art')), t0: null, done: false }));
  // the roll's resting state in markup is the full-time score (2); the scene starts it at 1
  if (reduce) { S.forEach(s => { s.draw(1e9); s.done = true; }); }
  else S.forEach(s => s.draw(0));

  function layoutRail() {
    const knots = sts.map(st => $(st, '.knot')), b = how.querySelector('.how-body').getBoundingClientRect();
    const y0 = knots[0].getBoundingClientRect().top - b.top + 6, y1 = knots[knots.length - 1].getBoundingClientRect().top - b.top + 6;
    rail.style.top = y0 + 'px'; rail.style.height = (y1 - y0) + 'px';
  }
  document.fonts.ready.then(layoutRail); addEventListener('resize', layoutRail); layoutRail();

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(50, now - last); last = now;
    const vh = innerHeight, r = how.getBoundingClientRect();
    if (r.bottom > -100 && r.top < vh + 100) {
      const rr = rail.getBoundingClientRect(), line = vh * .62;
      fill.style.setProperty('--fill', clamp((line - rr.top) / Math.max(1, rr.height)).toFixed(4));
      S.forEach(s => {
        const k = $(s.st, '.knot').getBoundingClientRect().top; s.st.classList.toggle('lit', k < line);
        if (s.done) return;
        const ar = s.art.getBoundingClientRect(); if (s.t0 === null && (ar.top < vh * .8 || ar.bottom < vh - 8)) s.t0 = 0;   // most of it on screen, or all of it
        if (s.t0 !== null) { s.t0 += dt; s.draw(Math.min(s.t0, s.T)); if (s.t0 >= s.T) s.done = true; }
      });
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();

/* ── Entrances. Headings rise out of their own line, a line at a time; supporting text follows; the host panel
   comes up to meet you. Each plays once. Nothing is hidden unless this script runs and the element is still below
   the fold, so no-JS, reduced motion and jump-scrolls always show finished text. ── */
(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const EASE = 'cubic-bezier(.16,1,.3,1)';
  const rise = el => {
    const keep = el.innerHTML, words = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = []; while (walk.nextNode()) nodes.push(walk.currentNode);
    nodes.forEach(n => { const f = document.createDocumentFragment();
      n.nodeValue.split(/(\s+)/).forEach(t => { if (!t) return; if (/^\s+$/.test(t)) { f.append(' '); return; }
        const w = document.createElement('span'), i = document.createElement('span'); w.className = 'rw'; i.className = 'ri'; i.textContent = t; w.append(i); f.append(w); words.push(w); }); n.replaceWith(f); });
    let line = -1, top = null, last; words.forEach(w => { const y = w.getBoundingClientRect().bottom; if (top === null || y - top > 8) { line++; top = y; }
      last = w.firstChild.animate([{ transform: 'translateY(118%)' }, { transform: 'none' }], { duration: 820, delay: line * 90, easing: EASE, fill: 'backwards' }); });
    el.style.visibility = ''; last.finished.then(() => { el.innerHTML = keep; });
  };
  const follow = el => { el.style.visibility = ''; el.animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 640, delay: 180, easing: EASE, fill: 'backwards' }); };
  const lift = el => { el.style.visibility = ''; el.animate([{ transform: 'translateY(64px) scale(.9)' }, { transform: 'none' }], { duration: 900, easing: EASE }); };
  const press = el => { el.style.visibility = ''; el.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'scale(1.015)', offset: .62 }, { opacity: 1, transform: 'none' }], { duration: 560, delay: 120, easing: 'ease-out', fill: 'backwards' }); };
  const set = [['.how-head h2, #fee-h, .host h3, #faq-h', rise], ['.how-head p, .fee > .fee-sub, .host p, .faq details, .faq-all', follow], ['.host', lift], ['.host-go', press]];
  const job = new Map(), io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting || e.boundingClientRect.top < 0) { io.unobserve(e.target); job.get(e.target)(e.target); } }), { rootMargin: '0px 0px -9% 0px' });
  document.fonts.ready.then(() => set.forEach(([q, fn]) => document.querySelectorAll(q).forEach(el => {
    if (el.getBoundingClientRect().top < innerHeight) return;
    el.style.visibility = 'hidden'; job.set(el, fn); io.observe(el); })));
})();

/* ── 5 · Two rings that put themselves together (Blender: pool2/pool_in.py, host/host_in.py), each ending on a sharp
   still of its last frame. Pool: YES and NO lock together, the 5% cut slides out, turns green and parts.
   Host: rooms build up round the ring, then one live room settles. Markup is the end state. ── */
(() => {
  const fee = document.getElementById('fees'), ring = fee.querySelector('.ring-art'), host = fee.querySelector('.host .ring-art'), $ = q => ring.querySelector(q);
  const sides = [$('.s-yes'), $('.s-no')], pool = $('.m-pool'), paid = $('.m-paid'), cuts = [$('.c-riv'), $('.c-host')], two = host.querySelector('.mid');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const clamp = v => Math.min(1, Math.max(0, v)), eo = x => 1 - Math.pow(1 - x, 4), seg = (f, a, d) => clamp((f - a) / d);
  const back = x => { x -= 1; return x * x * (2.4 * x + 1.4) + 1; };
  const FPS = 27;
  const reel = (box, n, cols, rows) => { const play = box.querySelector('.ring-play'), end = box.querySelector('.ring-end'); return f => {
    const i = Math.min(n - 1, Math.max(0, Math.floor(f))), over = f >= n;
    play.style.visibility = over ? 'hidden' : 'visible'; end.style.visibility = over ? 'visible' : 'hidden'; play.style.opacity = seg(f, 0, 4);
    play.style.backgroundPosition = `${(i % cols) / (cols - 1) * 100}% ${Math.floor(i / cols) / (rows - 1) * 100}%`; }; };
  const poolReel = reel(ring, 46, 8, 6), hostReel = reel(host, 50, 10, 5);
  const poolDraw = f => {
    poolReel(f);
    sides.forEach((s, n) => { s.style.opacity = eo(seg(f, 15 + n * 2, 8)); });
    const a = eo(seg(f, 10, 8)), x = eo(seg(f, 27, 5)), y = eo(seg(f, 30, 12));
    pool.style.opacity = a * (1 - x); pool.style.transform = `translate(-50%,-50%) translateY(${-8 * x}px) scale(${.9 + .1 * a})`;
    paid.style.opacity = y; paid.style.transform = `translate(-50%,-50%) translateY(${(1 - y) * 10}px)`;
    cuts.forEach((c, n) => { const k = eo(seg(f, 35 + n * 3, 11)); c.style.opacity = k; c.style.transform = `translate(${(1 - k) * (n ? -12 : 12)}px,-50%)`; });
  };
  const hostDraw = f => { hostReel(f); const k = seg(f, 9, 13); two.style.opacity = eo(k); two.style.transform = `translate(-50%,-50%) scale(${.7 + .3 * back(k)})`; };
  const S = [{ el: ring, T: 52, draw: poolDraw, src: '/landing/fees/ring_sky.webp' }, { el: host, T: 51, draw: hostDraw, src: '/landing/fees/host.webp' }];
  S.forEach(x => near(x.el, () => { const im = new Image(); im.src = x.src; im.decode().then(() => { x.el.querySelector('.ring-play').style.backgroundImage = `url(${x.src})`; if (x.el.getBoundingClientRect().top > innerHeight) { x.draw(0); x.f = -1; } else x.done = true; }, () => { x.done = true; }); }));
  let last = performance.now();
  (function tick(now) {
    const dt = Math.min(50, Math.max(0, now - last)); last = now;
    S.forEach(x => {
      if (x.done || x.f === undefined) return;
      if (x.f < 0) { const r = x.el.getBoundingClientRect(); if (r.top < innerHeight * .56 || r.bottom < innerHeight - 8) x.f = 0; else return; }
      x.f += dt / 1000 * FPS; x.draw(x.f); if (x.f >= x.T) x.done = true;
    });
    if (S.some(x => !x.done)) requestAnimationFrame(tick);
  })(last);
})();

/* ── Open app, warmed. After the first scroll, once the page is quiet, the app's files are fetched into the browser's
   cache one at a time at low priority: Home's own (read from /home) and the sign-in and wallet kit (listed by the build in
   meta[name=rivaly-app-files]). Tapping Open app then only waits for the page itself. Never on Save-Data or 2G. ── */
(() => {
  const go = document.querySelector('a[data-go]'), net = navigator.connection;
  if (!go || net && (net.saveData || /2g/.test(net.effectiveType || ''))) return;
  const app = new URL(go.href).origin;
  const get = url => fetch(url, { mode: 'no-cors', credentials: 'include', priority: 'low' }).catch(() => {});
  let started = false;
  const warm = () => { if (started) return; started = true;
    (window.requestIdleCallback || (f => setTimeout(f, 1500)))(async () => {
      const files = new Set((document.querySelector('meta[name="rivaly-app-files"]')?.content || '').split(',').filter(Boolean));
      try { for (const m of (await (await fetch('/home', { priority: 'low' })).text()).matchAll(/static\/(?:chunks|css|media)\/[\w.~\/-]+?\.(?:js|css|woff2)/g)) files.add(m[0]); } catch { /* only the kit, then */ }
      for (const f of files) await get(`${app}/_next/${f}`);
    }, { timeout: 4000 });
  };
  if (scrollY > 0) warm(); else addEventListener('scroll', warm, { once: true, passive: true });
})();

/* ── 7 · One answer at a time. Without this script the browser does the same thing, just without the motion.
   The question you tap stays under your thumb even when an answer above it closes. ── */
(() => {
  const all = [...document.querySelectorAll('.faq details')], run = new Map(), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (calm) return;
  all.forEach(d => d.removeAttribute('name'));
  const move = (d, open) => {
    const a = d.querySelector('.ans'), from = d.open ? a.getBoundingClientRect().height : 0;
    run.get(d)?.cancel(); d.open = true; d.classList.toggle('shut', !open);
    const to = open ? a.firstElementChild.offsetHeight : 0, t = { duration: 380, easing: 'cubic-bezier(.3,.9,.25,1)' };
    const go = a.animate([{ height: from + 'px' }, { height: to + 'px' }], t); run.set(d, go);
    a.firstElementChild.animate(open ? [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }] : [{ opacity: 1 }, { opacity: 0 }], { ...t, duration: open ? 380 : 200, fill: open ? 'none' : 'forwards' }).id = 'text';
    go.onfinish = () => { run.delete(d); if (!open) { d.open = false; d.classList.remove('shut'); } a.firstElementChild.getAnimations().forEach(x => x.cancel()); };
  };
  all.forEach(d => d.querySelector('summary').addEventListener('click', e => { e.preventDefault();
    const isOpen = d.open && !d.classList.contains('shut'), above = all.slice(0, all.indexOf(d)).some(o => o.open);
    if (!isOpen && above) { const at = d.getBoundingClientRect().top, t0 = performance.now();
      const hold = now => { scrollBy({ top: d.getBoundingClientRect().top - at, behavior: 'instant' }); if (now - t0 < 420) requestAnimationFrame(hold); }; requestAnimationFrame(hold); }
    all.forEach(o => { if (o !== d && o.open && !o.classList.contains('shut')) move(o, false); });
    move(d, !isOpen); }));
})();

/* ── 8 · The two ends arrive from their own sides, the halfway line is drawn down between them and the words come out
   of it. Plays once; the markup is the finished picture. ── */
(() => {
  const end = document.querySelector('.end'), art = end.querySelector('.crowd'), h = end.querySelector('h2'), EASE = 'cubic-bezier(.16,1,.3,1)';
  const bar = () => document.body.classList.toggle('ended', end.getBoundingClientRect().top < 40); addEventListener('scroll', bar, { passive: true }); bar();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || art.getBoundingClientRect().top < innerHeight) return;
  const go = (el, from, delay, dur = 1000) => el.animate([from, { transform: 'none', opacity: 1 }], { duration: dur, delay, easing: EASE, fill: 'backwards' });
  const once = (el, at, fn) => new IntersectionObserver((es, io) => es.forEach(e => { if (e.isIntersecting || e.boundingClientRect.top < 0) { io.disconnect(); fn(); } }), { rootMargin: `0px 0px -${at}% 0px` }).observe(el);
  const pics = [...art.children], words = [...h.querySelectorAll('b')], dot = h.querySelector('i');
  end.style.setProperty('--line', 0); pics.forEach(x => x.style.visibility = 'hidden'); [...words, dot].forEach(x => x.style.visibility = 'hidden');
  once(art, 26, () => { end.style.setProperty('--line', 1);
    [[0, -1, 0], [2, 1, 70], [1, -1, 190], [3, 1, 260]].forEach(([i, d, t]) => { pics[i].style.visibility = ''; go(pics[i], { transform: `translateX(${d * 130}%) rotate(${d * 7}deg)`, opacity: 1 }, t); }); });
  once(h, 10, () => { [...words, dot].forEach(x => x.style.visibility = ''); go(dot, { transform: 'scale(0)', opacity: 1 }, 0, 500); go(words[0], { transform: 'translateX(115%)', opacity: 1 }, 160, 900); go(words[1], { transform: 'translateX(-115%)', opacity: 1 }, 160, 900); });
})();
/* ── the day: clouds drift as you scroll, the line paints itself between sections, the bar matches the sky, and the
   floodlights strike when you reach them. Everything is already in place without this. ── */
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches, $$ = q => [...document.querySelectorAll(q)];
  const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  const SKY = [['.top', [[0, '#8cc6f5'], [.3, '#b4dafa'], [.6, '#bfe0fc'], [1, '#b9dcfb']]], ['.ask', [[0, '#b9dcfb'], [1, '#b2d7fa']]], ['.how', [[0, '#b2d7fa'], [1, '#a5cbf7']]],
    ['.fee', [[0, '#a5cbf7'], [.5, '#8fb8f1'], [.7, '#5580d8'], [.9, '#1f3c9c'], [1, '#15297e']]], ['.faq', [[0, '#15297e'], [.6, '#0d1b58'], [1, '#0a1440']]], ['.night', [[0, '#0a1440'], [1, '#0a1440']]]]
    .map(([q, st]) => [document.querySelector(q), st.map(([a, c]) => [a, hex(c)])]);
  const PANELS = [[document.querySelector('.host'), hex('#00834a')]];
  const clouds = $$('.cl').map(el => ({ el, box: el.closest('.tour,.ask') || el.parentElement, d: +el.dataset.d }));
  const nav = document.querySelector('.nav'); let queued = false, was = '', panel = null, st0 = 0;
  function paint() {
    queued = false;
    const at = 30; let c = null, on = null;
    for (const [el, st] of SKY) { const b = el.getBoundingClientRect(); if (b.top <= at && b.bottom > at) { const u = (at - b.top) / b.height; let k = st.findIndex(x => x[0] >= u); if (k < 1) k = 1;
      const [a0, c0] = st[k - 1], [a1, c1] = st[k], t = (u - a0) / (a1 - a0); c = c0.map((v, i) => Math.round(v + (c1[i] - v) * t)); } }
    if (innerWidth < 900) for (const [el, pc] of PANELS) { const b = el.getBoundingClientRect(); if (b.top < 4 && b.bottom > 66) { c = pc; on = el; } }
    const key = c && c.map(v => v & ~3).join(' ');
    const moves = reduce ? [] : clouds.map(o => [o, o.box.getBoundingClientRect()]);
    if (key && key !== was) { was = key; if (on !== panel) { panel = on; nav.classList.add('swap'); clearTimeout(st0); st0 = setTimeout(() => nav.classList.remove('swap'), 320); } nav.style.setProperty('--navbg', `rgb(${key})`); document.body.classList.toggle('dusk', c[0] * .3 + c[1] * .59 + c[2] * .11 < 125); }
    for (const [o, b] of moves) if (b.bottom > -100 && b.top < innerHeight + 100) o.el.style.transform = `translate3d(${(o.d * ((innerHeight - b.top) / (b.height + innerHeight) - .5)).toFixed(1)}px,0,0)`;
  }
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };
  addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask); paint();
  if (reduce) return;
  const once = (el, m, fn) => new IntersectionObserver((es, io) => es.forEach(e => { if (e.isIntersecting || e.boundingClientRect.top < 0) { io.disconnect(); fn(); } }), { rootMargin: `0px 0px -${m}% 0px` }).observe(el);
  $$('.hl').forEach(h => { const p = h.parentElement, y = h.getBoundingClientRect().top; if (y < innerHeight) return; h.style.setProperty('--on', 0);
    const probe = document.createElement('i'); probe.style.cssText = `position:absolute;width:1px;height:1px;left:50%;top:${h.offsetTop}px`; p.append(probe); once(probe, 16, () => { h.style.setProperty('--on', 1); probe.remove(); }); });
  const night = document.querySelector('.night'); if (night.getBoundingClientRect().top > innerHeight) { night.style.setProperty('--lit', 0);
    once(night.querySelector('.mast'), 32, () => { night.classList.add('strike'); night.style.setProperty('--lit', 1); }); }
})();

/* ── the menu: a native dialog, so focus, Escape and the page behind are the browser's job ── */
(() => {
  const open = document.querySelector('.menu'), box = document.getElementById('menu'), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!box.showModal) return;                                          // an old browser: the button still goes to the links at the foot
  const close = () => { if (!box.open) return; if (calm) return box.close(); box.classList.add('going'); setTimeout(() => { box.classList.remove('going'); box.close(); }, 170); };
  open.addEventListener('click', e => { e.preventDefault(); box.showModal(); });
  open.addEventListener('keydown', e => { if (e.key === ' ') { e.preventDefault(); box.showModal(); } });
  box.addEventListener('cancel', e => { e.preventDefault(); close(); });
  box.addEventListener('click', e => { if (e.target === box || e.target.closest('.shut')) close(); else if (e.target.closest('a')) box.close(); });
  matchMedia('(min-width:900px)').addEventListener('change', e => e.matches && box.open && box.close());
})();

/* ── our own anonymous counts, in the same shape and storage as the app's (src/lib/analytics/track.ts): where a visitor
   came from has to be remembered here, on the first page they see. Off under Do Not Track, Global Privacy Control or the
   app's opt-out. ── */
(() => {
  const J = (k, d) => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') ?? d; } catch { return d; } };
  const rand = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/[+/=]/g, c => c === '+' ? '-' : c === '/' ? '_' : '');
  try {
    if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true || localStorage.getItem('rvl_no_track') === '1') return;
    const q = new URLSearchParams(location.search), who = q.get('ref')?.match(/^[A-Za-z0-9_]{2,30}$/)?.[0];
    const src = { ref: document.referrer && !document.referrer.startsWith(location.origin) ? document.referrer : undefined, utm_source: q.get('utm_source') ?? who ?? undefined,
      utm_medium: q.get('utm_medium') ?? (who ? 'referral' : undefined), utm_campaign: q.get('utm_campaign') ?? undefined };
    if (!localStorage.getItem('rvl_aid')) localStorage.setItem('rvl_aid', rand());
    const session = () => { const now = Date.now(); let s = J('rvl_sess', null); const fresh = (src.utm_source || src.utm_campaign || src.ref) && JSON.stringify(src) !== JSON.stringify(s?.src ?? {});
      if (!s || now - s.last > 18e5 || fresh) s = { id: rand(), last: now, src }; s.last = now; localStorage.setItem('rvl_sess', JSON.stringify(s)); return s; };
    if (!document.cookie.split('; ').some(c => c.startsWith('rvl_ft='))) { let host; try { host = src.ref ? new URL(src.ref).hostname.replace(/^www\./, '') : undefined; } catch { /* no referrer */ }
      document.cookie = `rvl_ft=${encodeURIComponent(JSON.stringify({ source: src.utm_source, medium: src.utm_medium, campaign: src.utm_campaign, referrer_host: host, landing_path: location.pathname, at: new Date().toISOString() }))}; path=/; max-age=${180 * 86400}; samesite=lax`; }
    window.rvl = (e, props) => { try { const s = session(), body = JSON.stringify({ a: localStorage.getItem('rvl_aid'), s: s.id, src: s.src, events: [{ e, p: location.pathname, props, t: Date.now() }] });
      fetch('/api/track', { method: 'POST', body, keepalive: true, headers: { 'content-type': 'application/json' } }).catch(() => {}); } catch { /* counting never gets in the way */ } };
    window.rvl('page_view');
    document.addEventListener('click', e => { const a = e.target.closest?.('[data-go]'); if (a) window.rvl('landing_button', { button: a.dataset.go }); });
  } catch { /* storage blocked: no counts */ }
})();

/* Someone who has read How it works here doesn't need the app's first-visit guide to say it again (how-it-works-store.ts). */
(() => { const last = document.querySelector('#how .st:last-child'); if (last) new IntersectionObserver((es, io) => es.forEach(e => { if (e.isIntersecting) { io.disconnect(); try { localStorage.setItem('rivaly-how-it-works-seen', '1'); } catch { /* storage blocked */ } } }), { threshold: .5 }).observe(last); })();

/* The installed app opens on the app, not on this page. */
if (matchMedia('(display-mode: standalone)').matches || navigator.standalone === true) location.replace('/home');
