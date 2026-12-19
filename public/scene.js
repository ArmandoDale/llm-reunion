// Pixel art scene: you at the door, Claude at the control desk, agents at their workstations.
// Logical resolution 480x200, scaled by integer multiples to stay crisp.
'use strict';
(function () {
  const W = 480, H = 200;
  const F = window.PixelFont;

  const PERSON = [
    '....HHHH....',
    '...HHHHHH...',
    '..HHSSSSHH..',
    '..HSSSSSSH..',
    '..SSESSESS..',
    '..SSSSSSSS..',
    '...SSRRSS...',
    '....SSSS....',
    '..BBBBBBBB..',
    '.BBBBDDBBBB.',
    '.SBBBDDBBBS.',
    '.SBBBBBBBBS.',
    '..BBBBBBBB..',
    '..LLL..LLL..',
    '..LLL..LLL..',
    '..KKK..KKK..',
  ];
  const ROBOT = [
    '.....AA.....',
    '.....A......',
    '..MMMMMMMM..',
    '..MVVVVVVM..',
    '..MVEVVEVM..',
    '..MVVVVVVM..',
    '..MMMMMMMM..',
    '....MMMM....',
    '..BBBBBBBB..',
    '.BBBDDDDBBB.',
    '.MBBDLLDBBM.',
    '.MBBDDDDBBM.',
    '..BBBBBBBB..',
    '..MM....MM..',
    '..MM....MM..',
    '..KK....KK..',
  ];
  const CHECK = ['......#', '.....##', '#...##.', '##.##..', '.###...'];
  const CROSS = ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'];

  function darken(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.round(((n >> 16) & 255) * f), g = Math.round(((n >> 8) & 255) * f), b = Math.round((n & 255) * f);
    return '#' + ((1 << 24) | (Math.min(r, 255) << 16) | (Math.min(g, 255) << 8) | Math.min(b, 255)).toString(16).slice(1);
  }

  let cv, cx, readState;
  const particles = [];
  const slotOf = new Map();
  const SLOTS = [];
  for (const y of [74, 138]) for (const x of [200, 268, 336, 404]) SLOTS.push({ x, y });
  const POS_YOU = { x: 30, y: 98 };
  const POS_CLAUDE = { x: 100, y: 92 };

  function px(x, y, w, h, c) { cx.fillStyle = c; cx.fillRect(Math.round(x), Math.round(y), w, h); }

  function sprite(tpl, x, y, pal) {
    for (let r = 0; r < tpl.length; r++) {
      const row = tpl[r];
      for (let c = 0; c < row.length; c++) {
        const col = pal[row[c]];
        if (col) px(x + c, y + r, 1, 1, col);
      }
    }
  }

  function icon(m, x, y, col) {
    for (let r = 0; r < m.length; r++) for (let c = 0; c < m[r].length; c++) if (m[r][c] === '#') px(x + c, y + r, 1, 1, col);
  }

  function palette(color, robot, t, active) {
    if (robot) {
      const eyes = (Math.floor(t / 2600) % 7 === 0 && t % 2600 < 140) ? darken(color, 0.5) : '#f4f4f4';
      return {
        A: active && Math.floor(t / 300) % 2 ? '#ffcd75' : '#566c86',
        M: '#94b0c2', V: '#1a1c2c', E: active ? color : eyes, B: color, D: darken(color, 0.65), L: '#ffcd75', K: '#333c57',
      };
    }
    return { H: darken(color, 0.45), S: '#f2c6a0', E: '#1a1c2c', R: '#c76b6b', B: color, D: darken(color, 0.7), L: '#333c57', K: '#1a1c2c' };
  }

  // ---- Room scenery ------------------------------------------------------------------------------
  function background(t) {
    // wall
    px(0, 0, W, 60, '#29366f');
    for (let x = 0; x < W; x += 16) px(x, 0, 1, 60, '#243058');
    px(0, 56, W, 4, '#1a1c2c');
    // checkered floor
    for (let y = 60; y < H; y += 10) for (let x = 0; x < W; x += 10) px(x, y, 10, 10, ((x + y) / 10) % 2 ? '#262b44' : '#2c3150');
    // control room rug
    px(8, 126, 158, 64, '#5d275d');
    px(11, 129, 152, 58, '#7a3473');
    for (let x = 14; x < 160; x += 8) px(x, 186, 4, 3, '#ffcd75');
    // door
    px(6, 20, 18, 40, '#7a4b2f'); px(8, 22, 14, 36, '#a0683f'); px(19, 40, 2, 2, '#ffcd75');
    // window with real-time sky
    const hour = new Date().getHours();
    const sky = hour >= 7 && hour < 18 ? '#41a6f6' : hour >= 18 && hour < 20 ? '#ef7d57' : '#1a1c2c';
    px(38, 10, 46, 30, '#566c86'); px(40, 12, 42, 26, sky);
    if (sky === '#1a1c2c') {
      for (const [sx, sy] of [[45, 16], [60, 22], [74, 14], [52, 30], [70, 33]]) if ((Math.floor(t / 700) + sx) % 3) px(sx, sy, 1, 1, '#f4f4f4');
      px(73, 18, 4, 4, '#ffcd75'); px(75, 18, 2, 2, '#1a1c2c');
    } else {
      const cxCloud = 40 + ((t / 400) % 50) - 6;
      px(cxCloud, 18, 10, 3, '#f4f4f4'); px(cxCloud + 2, 16, 5, 2, '#f4f4f4');
    }
    px(60, 12, 2, 26, '#566c86'); px(40, 24, 42, 2, '#566c86');
    // main sign
    px(90, 10, 94, 18, '#1a1c2c'); px(91, 11, 92, 16, '#333c57');
    F.centered(cx, 'LLM REUNION', 137, 14, Math.floor(t / 900) % 6 ? '#ef7d57' : '#ffcd75', 2);
    // agent room sign
    px(250, 14, 120, 14, '#1a1c2c'); px(251, 15, 118, 12, '#333c57');
    F.centered(cx, 'AGENT ROOM', 310, 19, '#73eff7');
    // wall clock
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
    px(420, 12, 46, 16, '#1a1c2c'); px(421, 13, 44, 14, '#0c0d16');
    F.centered(cx, `${hh}${d.getSeconds() % 2 ? ':' : ' '}${mm}`, 443, 18, '#a7f070');
    // plant
    px(178, 46, 10, 10, '#b13e53'); px(176, 36, 4, 10, '#38b764'); px(182, 30, 4, 16, '#38b764'); px(186, 38, 4, 8, '#257179');
    // divider between control room and agent room
    px(186, 60, 2, 140, '#1a1c2c');
  }

  function desk(x, y, color, active, t, wide) {
    const w = wide ? 36 : 30;
    // monitor
    px(x + 13, y + 1, 12, 9, '#333c57');
    if (active) {
      px(x + 14, y + 2, 10, 7, darken(color, 0.35));
      for (let r = 0; r < 7; r += 2) {
        const len = 2 + ((r * 3 + Math.floor(t / 110)) % 7);
        px(x + 15, y + 2 + r, Math.min(len, 8), 1, color);
      }
    } else {
      px(x + 14, y + 2, 10, 7, '#0c0d16');
    }
    px(x + 18, y + 10, 2, 2, '#333c57');
    if (wide) { px(x - 10, y + 2, 9, 8, '#333c57'); px(x - 9, y + 3, 7, 6, active ? darken(color, 0.5) : '#0c0d16'); }
    // tabletop and legs
    px(x - 6 - (wide ? 6 : 0), y + 11, w + (wide ? 6 : 0), 2, '#c08552');
    px(x - 6 - (wide ? 6 : 0), y + 13, w + (wide ? 6 : 0), 6, '#7a4b2f');
    px(x - 5 - (wide ? 6 : 0), y + 19, 2, 4, '#5a3722'); px(x + w - 9, y + 19, 2, 4, '#5a3722');
    // keyboard
    px(x + 2, y + 10, 8, 1, active && Math.floor(t / 90) % 2 ? '#f4f4f4' : '#94b0c2');
  }

  function bubble(xc, yBottom, text, border) {
    const s = F.clean(text).slice(0, 18);
    const w = F.width(s) + 6, h = 9;
    const x0 = Math.max(2, Math.min(W - w - 2, Math.round(xc - w / 2)));
    const y0 = yBottom - h - 3;
    px(x0, y0, w, h, border);
    px(x0 + 1, y0 + 1, w - 2, h - 2, '#f4f4f4');
    px(xc - 1, y0 + h, 3, 1, border); px(xc, y0 + h + 1, 1, 1, border);
    px(xc, y0 + h - 1, 1, 1, '#f4f4f4');
    F.draw(cx, s, x0 + 3, y0 + 2, '#1a1c2c');
  }

  function envelope(x, y, col) {
    px(x, y, 9, 7, col);
    px(x + 1, y + 1, 7, 5, '#f4f4f4');
    px(x + 1, y + 1, 1, 1, col); px(x + 2, y + 2, 1, 1, col); px(x + 3, y + 3, 3, 1, col); px(x + 6, y + 2, 1, 1, col); px(x + 7, y + 1, 1, 1, col);
  }

  const fmt = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(r).padStart(2, '0');
  };

  // ---- Workstations ------------------------------------------------------------------------------
  function updateSlots(agents) {
    const visible = agents.slice(0, SLOTS.length).map((a) => a.name);
    for (const name of [...slotOf.keys()]) if (!visible.includes(name)) slotOf.delete(name);
    const used = new Set(slotOf.values());
    for (const name of visible) {
      if (slotOf.has(name)) continue;
      let i = 0;
      while (used.has(i)) i++;
      slotOf.set(name, i);
      used.add(i);
    }
  }

  function positionOf(who) {
    if (who === 'you') return { x: POS_YOU.x + 6, y: POS_YOU.y };
    if (who === 'claude') return { x: POS_CLAUDE.x + 6, y: POS_CLAUDE.y + 2 };
    if (readState) updateSlots(readState().agents);
    const i = slotOf.get(who);
    if (i === undefined) return { x: 330, y: 120 };
    return { x: SLOTS[i].x + 6, y: SLOTS[i].y + 2 };
  }

  function drawAgent(a, slot, t, now) {
    const { x, y } = slot;
    const active = a.status === 'working';
    const robot = a.robot;
    const bob = active ? Math.floor(t / 160) % 2 : (Math.floor(t / 1400) % 2);
    sprite(robot ? ROBOT : PERSON, x, y - bob, palette(a.color, robot, t, active));
    desk(x, y, a.color, active, t, false);
    const name = F.clean(a.name).slice(0, 15);
    F.centered(cx, name, x + 10, y + 25, a.color);
    const duration = a.started ? (a.ended || now) - a.started : 0;
    F.centered(cx, fmt(duration), x + 10, y + 32, active ? '#f4f4f4' : '#566c86');
    if (active) bubble(x + 6, y - 1, a.tool || (Math.floor(t / 400) % 4 === 0 ? 'THINK' : 'THINK' + '.'.repeat(Math.floor(t / 400) % 4)), a.color);
    else if (a.status === 'done') icon(CHECK, x + 3, y - 8 - (Math.floor(t / 600) % 2), '#38b764');
    else if (a.status === 'error' || a.status === 'cancelled') icon(CROSS, x + 4, y - 8, '#b13e53');
    else if (a.status === 'blocked') { icon(CROSS, x + 4, y - 8, '#ffcd75'); bubble(x + 6, y - 10, 'COMMAND DENIED', '#ffcd75'); }
  }

  function draw(t) {
    const st = readState();
    const now = Date.now();
    background(t);

    // you
    const youActive = st.you.active;
    sprite(PERSON, POS_YOU.x, POS_YOU.y - (youActive ? Math.floor(t / 200) % 2 : 0), palette('#38b764', false, t, false));
    F.centered(cx, 'YOU', POS_YOU.x + 6, POS_YOU.y + 19, '#a7f070');
    if (youActive) bubble(POS_YOU.x + 6, POS_YOU.y - 1, st.you.text || 'MESSAGE', '#a7f070');

    // Claude at the control desk
    const c = st.claude;
    const busy = c.status === 'working' || c.status === 'thinking';
    sprite(PERSON, POS_CLAUDE.x, POS_CLAUDE.y - (busy ? Math.floor(t / 150) % 2 : Math.floor(t / 1600) % 2), palette('#ef7d57', false, t, busy));
    px(POS_CLAUDE.x + 1, POS_CLAUDE.y + 2, 1, 4, '#1a1c2c'); px(POS_CLAUDE.x + 10, POS_CLAUDE.y + 2, 1, 4, '#1a1c2c'); px(POS_CLAUDE.x + 1, POS_CLAUDE.y + 1, 10, 1, '#1a1c2c'); // director headset
    desk(POS_CLAUDE.x, POS_CLAUDE.y, '#ef7d57', busy, t, true);
    F.centered(cx, 'CLAUDE', POS_CLAUDE.x + 8, POS_CLAUDE.y + 25, '#ef7d57');
    F.centered(cx, c.since ? fmt(now - c.since) : '', POS_CLAUDE.x + 8, POS_CLAUDE.y + 32, busy ? '#f4f4f4' : '#566c86');
    if (c.status === 'working') bubble(POS_CLAUDE.x + 6, POS_CLAUDE.y - 1, c.tool || 'WORKING', '#ef7d57');
    else if (c.status === 'thinking') bubble(POS_CLAUDE.x + 6, POS_CLAUDE.y - 1, 'THINK' + '.'.repeat(Math.floor(t / 400) % 4), '#ef7d57');
    else if (c.status === 'permission') { if (Math.floor(t / 400) % 2) bubble(POS_CLAUDE.x + 6, POS_CLAUDE.y - 1, '! YOUR OK?', '#ffcd75'); }
    else {
      const z = Math.floor(t / 500) % 3;
      F.draw(cx, 'Z', POS_CLAUDE.x + 10, POS_CLAUDE.y - 4 - z * 2, '#94b0c2');
      if (z > 0) F.draw(cx, 'Z', POS_CLAUDE.x + 14, POS_CLAUDE.y - 9 - z, '#566c86');
    }

    // agents
    updateSlots(st.agents);
    if (!st.agents.length) {
      F.centered(cx, 'NO AGENTS YET', 334, 110, '#566c86');
      F.centered(cx, 'DELEGATIONS APPEAR HERE', 334, 118, '#566c86');
    }
    for (const a of st.agents) {
      const i = slotOf.get(a.name);
      if (i !== undefined) drawAgent(a, SLOTS[i], t, now);
    }

    // flying envelopes
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      const k = (now - p.t0) / p.duration;
      if (k >= 1) { particles.splice(i, 1); continue; }
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      const bx = p.from.x + (p.to.x - p.from.x) * e;
      const by = p.from.y + (p.to.y - p.from.y) * e - Math.sin(Math.PI * k) * 26;
      envelope(bx - 4, by - 3, p.color);
      if (k > 0.1) px(bx - 6 - (p.to.x > p.from.x ? 0 : -12), by, 2, 1, p.color);
    }
  }

  function resize() {
    const avail = cv.parentElement.clientWidth - 40;
    const k = Math.max(1, Math.min(4, Math.floor(avail / W)));
    cv.style.width = W * k + 'px';
    cv.style.height = H * k + 'px';
  }

  function loop(t) {
    draw(t);
    requestAnimationFrame(loop);
  }

  window.Scene = {
    start(element, stateFn) {
      cv = element;
      cx = cv.getContext('2d');
      cx.imageSmoothingEnabled = false;
      readState = stateFn;
      resize();
      window.addEventListener('resize', resize);
      requestAnimationFrame(loop);
    },
    send(from, to, color) {
      particles.push({ from: positionOf(from), to: positionOf(to), color, t0: Date.now(), duration: 1100 });
    },
  };
})();
