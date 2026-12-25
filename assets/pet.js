/*
 * DSH Live2D pet — 钢盆小鲸鱼 runtime (v2).
 *
 * Two modes:
 *   attached   — the 报余额小鲸鱼 widget (dsh-whale-widget) is present: a transparent
 *                canvas is layered under its sprite, inside `.dshwv-body`, so every
 *                transform (drag, scale, squish, left/right mirror) is inherited for
 *                free. The sprite stays in the DOM and keeps owning all pointer
 *                events, so bubbles / drag / hit-testing keep working untouched.
 *   standalone — no whale widget: the runtime provides its own draggable corner pet.
 *
 * Global: window.__DSH_L2D_PET__ = { version, mount, current, mode }
 */
(function (global) {
  'use strict';

  var VERSION = '1.4.3';
  var LS_PET = 'dsh-l2d-pet.v1';
  var LS_SKIN = 'dsh-l2d-pet.skin';
  var LS_PHYS = 'dsh-l2d-pet.phys';
  var LS_POS = 'dsh-l2d-pet.pos';
  var Z_INDEX = 2147482000;

  var loaded = Object.create(null);

  function loadScript(src) {
    if (loaded[src]) return loaded[src];
    loaded[src] = new Promise(function (resolve, reject) {
      var el = document.createElement('script');
      el.src = src;
      el.async = false;
      el.onload = function () { resolve(src); };
      el.onerror = function () { delete loaded[src]; reject(new Error('failed to load ' + src)); };
      (document.head || document.documentElement).appendChild(el);
    });
    return loaded[src];
  }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  var HIT_ROWS = 36;

  // Row extents -> one closed polygon (top-left down the left edge, then back up
  // the right edge). Padding is in % of the box, so it scales with the widget.
  function rowsToPolygon(rows, padX, padY) {
    if (!rows) return '';
    var n = rows.lefts.length;
    var pts = [];
    var any = false;
    var r;
    for (r = 0; r < n; r++) {
      if (rows.lefts[r] < 0) continue;
      any = true;
      pts.push([rows.lefts[r] - padX, ((r + 0.5) / n) * 100 - padY]);
    }
    for (r = n - 1; r >= 0; r--) {
      if (rows.rights[r] < 0) continue;
      pts.push([rows.rights[r] + padX, ((r + 0.5) / n) * 100 - padY]);
    }
    if (!any || pts.length < 6) return '';
    var parts = [];
    for (var i = 0; i < pts.length; i++) {
      parts.push(clamp(pts[i][0], 0, 100).toFixed(2) + '% ' + clamp(pts[i][1], 0, 100).toFixed(2) + '%');
    }
    return 'polygon(' + parts.join(', ') + ')';
  }

  function unionRows(a, b) {
    if (!a) return b;
    if (!b) return a;
    var out = { lefts: a.lefts.slice(), rights: a.rights.slice() };
    for (var i = 0; i < out.lefts.length; i++) {
      var l = b.lefts[i];
      var r = b.rights[i];
      if (l < 0) continue;
      if (out.lefts[i] < 0 || l < out.lefts[i]) out.lefts[i] = l;
      if (out.rights[i] < 0 || r > out.rights[i]) out.rights[i] = r;
    }
    return out;
  }

  function readJson(key, fallback) {
    try {
      var raw = global.localStorage && global.localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : fallback;
    } catch (e) { return fallback; }
  }

  function writeJson(key, patch) {
    try {
      global.localStorage.setItem(key, JSON.stringify(Object.assign(readJson(key, {}), patch)));
    } catch (e) { /* storage unavailable */ }
  }

  function css(el, styles) {
    for (var k in styles) if (Object.prototype.hasOwnProperty.call(styles, k)) el.style[k] = styles[k];
  }

  function el(tag, styles, attrs) {
    var node = document.createElement(tag);
    if (styles) css(node, styles);
    if (attrs) for (var k in attrs) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'html') node.innerHTML = attrs[k];
      else node.setAttribute(k, attrs[k]);
    }
    return node;
  }

  // The whale widget only initializes on the chat view; there is no point in
  // putting a pet on the plugin market page.
  function isChatPage() {
    try {
      return !!(
        document.querySelector('[data-composer-input]') ||
        document.querySelector('[data-composer-seat],[data-composer-card]') ||
        document.querySelector('textarea') ||
        document.querySelector('[contenteditable="true"]') ||
        document.querySelector('[role="textbox"][aria-multiline="true"]')
      );
    } catch (e) { return false; }
  }

  function waitFor(pick, timeoutMs) {
    return new Promise(function (resolve) {
      var started = Date.now();
      (function tick() {
        var v = null;
        try { v = pick(); } catch (e) { v = null; }
        if (v) { resolve(v); return; }
        if (Date.now() - started > timeoutMs) { resolve(null); return; }
        global.setTimeout(tick, 300);
      })();
    });
  }

  /* ------------------------------------------------------------------ engine */

  // PIXI + Cubism model on one canvas. Box size comes from the canvas' CSS box,
  // so the parent can size it however it likes (fixed px or percentage).
  function createEngine(canvas, opts) {
    var app = null;
    var model = null;
    var disposed = false;
    var natural = { w: 1, h: 1 };
    var content = { cx: 0.5, cy: 0.5, w: 1, h: 1 };
    var zoom = typeof opts.zoom === 'number' ? opts.zoom : 1;
    var poke = { t: -1, dur: 760, last: 0, blinkUntil: 0 };
    var basin = { v: -1, target: 0, ready: false };
    var basinLocked = false;   // true while the basin is off flying on its own
    var gaze = { tx: 0, ty: 0, idleAt: 0 };
    var paused = false;
    var reducedMotion = false;

    try {
      reducedMotion = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { reducedMotion = false; }

    // PIXI's autoDensity owns the canvas' inline width/height, so the box has to
    // be measured on the canvas' parent — measuring the canvas would feed its own
    // last resize back in and freeze the pet at its first (wrong) size.
    var hostEl = canvas.parentNode || canvas;

    function box() {
      var w = hostEl.clientWidth || 0;
      var h = hostEl.clientHeight || 0;
      if (w < 8 || h < 8) {
        var r = hostEl.getBoundingClientRect();
        w = Math.round(r.width) || 0;
        h = Math.round(r.height) || 0;
      }
      return { w: Math.max(40, Math.round(w)), h: Math.max(40, Math.round(h)) };
    }

    function measureContent() {
      var im = model.internalModel;
      var cm = im.coreModel;
      var ppu = im.pixelsPerUnit || 1;
      var ox = im.originalWidth / 2;
      var oy = im.originalHeight / 2;
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      var count = 0;
      try { count = cm.getDrawableCount(); } catch (e) { count = 0; }
      for (var i = 0; i < count; i++) {
        try {
          if (cm.getDrawableDynamicFlagIsVisible && !cm.getDrawableDynamicFlagIsVisible(i)) continue;
          if (cm.getDrawableOpacity(i) <= 0.02) continue;
          var v = cm.getDrawableVertices(i);
          if (!v || v.length < 2) continue;
          for (var k = 0; k < v.length; k += 2) {
            var x = v[k] * ppu + ox;
            var y = -v[k + 1] * ppu + oy;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        } catch (e) { /* skip drawable */ }
      }
      if (!isFinite(minX) || maxX - minX < 1 || maxY - minY < 1) {
        return { cx: natural.w / 2, cy: natural.h / 2, w: natural.w, h: natural.h };
      }
      var pad = Math.max(10, 0.03 * Math.max(maxX - minX, maxY - minY));
      return {
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2,
        w: (maxX - minX) + pad * 2,
        h: (maxY - minY) + pad * 2
      };
    }

    // Fit the visible content into the box, bottom-centred: the character stands
    // on the box bottom and may grow upward when zoom > 1.
    function layout() {
      if (!app || !model) return;
      var b = box();
      app.renderer.resize(b.w, b.h);
      var s = Math.min(b.w / content.w, b.h / content.h) * zoom;
      model.scale.set(s);
      model.anchor.set(0, 0);
      model.position.set(
        b.w / 2 - content.cx * s,
        b.h - (content.cy + content.h / 2) * s
      );
      if (typeof opts.onLayout === 'function') {
        try { opts.onLayout(); } catch (e) {}
      }
    }

    function onPointerMove(ev) {
      if (!model || disposed || paused) return;
      var r = canvas.getBoundingClientRect();
      if (r.width < 4) return;
      var cx = r.left + r.width * 0.5;
      var cy = r.top + r.height * 0.42;
      var div = Math.max(110, r.width * 1.15);
      var dx = (ev.clientX - cx) / div;
      var dy = (ev.clientY - cy) / div;
      var len = Math.sqrt(dx * dx + dy * dy);
      if (len > 1) { dx /= len; dy /= len; }
      gaze.tx = dx;
      gaze.ty = -dy;
      gaze.idleAt = Date.now();
      model.internalModel.focusController.focus(gaze.tx, gaze.ty);
    }

    function idleGazeLoop() {
      if (disposed) return;
      if (!paused && Date.now() - gaze.idleAt > 4200 && model) {
        gaze.tx = (Math.random() * 2 - 1) * 0.55;
        gaze.ty = (Math.random() * 2 - 1) * 0.45;
        gaze.idleAt = Date.now();
        model.internalModel.focusController.focus(gaze.tx, gaze.ty, false);
      }
      global.setTimeout(idleGazeLoop, 2600 + Math.random() * 2200);
    }

    function hookUpdate() {
      var cm = model.internalModel.coreModel;
      model.internalModel.on('beforeModelUpdate', function () {
        if (poke.blinkUntil && performance.now() < poke.blinkUntil) {
          try {
            cm.setParameterValueById('ParamEyeLOpen', 0, 1);
            cm.setParameterValueById('ParamEyeROpen', 0, 1);
          } catch (e) {}
        }
        if (poke.t >= 0) {
          var now = performance.now();
          var step = poke.last ? Math.min(80, now - poke.last) : 16;
          poke.last = now;
          poke.t += step;
          var p = poke.t / poke.dur;
          if (p >= 1) { poke.t = -1; poke.last = 0; }
          else {
            var env = Math.sin(Math.PI * p);
            try {
              cm.addParameterValueById('ParamAngleZ', Math.sin(p * Math.PI * 2.1) * 15 * env);
              cm.addParameterValueById('ParamAngleY', -9 * env);
              cm.addParameterValueById('ParamBodyAngleX', Math.sin(p * Math.PI * 2.1) * 5 * env);
            } catch (e) {}
          }
        }
        // the framework restores the saved parameter snapshot after every update,
        // so a held parameter must be written on every frame.
        if (basin.v >= 0) {
          var d = basin.target - basin.v;
          if (Math.abs(d) > 0.002) basin.v += d * 0.18;
          else basin.v = basin.target;
        }
      });

    // ...but a write from beforeModelUpdate is discarded: the framework
    // loadParameters() at the top of the next update restores the snapshot
    // taken at the end of the previous one. A plain rAF lands *after* the
    // ticker, so the value becomes part of that snapshot and sticks.
    (function basinWriter() {
      if (disposed) return;
      if (basin.ready) {
        try { cm.setParameterValueById('Param4', basin.v >= 0 ? basin.v : 0, 1); } catch (e) {}
      }
      global.requestAnimationFrame(basinWriter);
    })();
  }

    function pokeNow(cssHost) {
      poke.t = 0;
      poke.last = 0;
      poke.blinkUntil = performance.now() + 130;
      if (!cssHost || !cssHost.animate || reducedMotion) return;
      try {
        cssHost.animate([
          { transform: 'translateY(0) scale(1, 1)' },
          { transform: 'translateY(3px) scale(1.035, 0.965)', offset: 0.18 },
          { transform: 'translateY(-11px) scale(0.985, 1.02)', offset: 0.46 },
          { transform: 'translateY(1px) scale(1.01, 0.99)', offset: 0.76 },
          { transform: 'translateY(0) scale(1, 1)' }
        ], { duration: 620, easing: 'cubic-bezier(.3,1.4,.5,1)' });
      } catch (e) {}
    }

    var engine = {
      get model() { return model; },
      get app() { return app; },
      get content() { return content; },
      poke: pokeNow,
      pokeState: poke,
      basinState: basin,
      layout: layout,
      // Clickable silhouette read back from the last rendered frame, as row
      // extents in % of the canvas box (0 = empty row). Returns null when the
      // frame cannot be read (no frame yet, context lost).
      hitRows: function () {
        var gl = app && app.renderer && app.renderer.gl;
        if (!gl) return null;
        var w = gl.drawingBufferWidth || 0;
        var h = gl.drawingBufferHeight || 0;
        if (w < 8 || h < 8) return null;
        var buf;
        try {
          buf = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        } catch (e) { return null; }
        var lefts = [];
        var rights = [];
        var any = false;
        for (var r = 0; r < HIT_ROWS; r++) {
          var y0 = Math.floor(h * r / HIT_ROWS);
          var y1 = Math.max(y0 + 1, Math.ceil(h * (r + 1) / HIT_ROWS));
          var lo = -1;
          var hi = -1;
          for (var y = y0; y < y1 && y < h; y++) {
            var base = y * w * 4;
            for (var x = 0; x < w; x++) {
              if (buf[base + x * 4 + 3] > 20) {
                if (lo < 0 || x < lo) lo = x;
                if (x > hi) hi = x;
              }
            }
          }
          // GL rows are bottom-up, CSS is top-down
          var pctY = r;
          lefts[pctY] = lo < 0 ? -1 : lo / w * 100;
          rights[pctY] = hi < 0 ? -1 : hi / w * 100;
          if (lo >= 0) any = true;
        }
        if (!any) return null;
        // store top-down so index 0 is the top of the box
        lefts.reverse();
        rights.reverse();
        return { lefts: lefts, rights: rights };
      },
      toggleBasin: function () {
        if (!basin.ready) return false;
        basin.target = basin.target > 0.5 ? 0 : 1;
        return basin.target > 0.5;
      },
      setBasin: function (on) {
        if (!basin.ready) return;
        // while the basin is flying around it cannot be put back on her head
        if (on && basinLocked) return;
        basin.target = on ? 1 : 0;
        if (on && basin.v < 0.02) basin.v = 0;
      },
      setBasinLock: function (v) { basinLocked = !!v; },
      setPaused: function (v) {
        paused = !!v;
        if (!app) return;
        if (paused) app.stop();
        else app.start();
      },
      destroy: function () {
        disposed = true;
        try { if (app) app.destroy(false, { children: true }); } catch (e) {}
      }
    };

    var PIXI = global.PIXI;
    var live2d = PIXI && PIXI.live2d;
    if (!live2d || !live2d.Live2DModel) return Promise.reject(new Error('pixi-live2d-display unavailable'));
    if (live2d.config) live2d.config.logLevel = live2d.config.LOG_LEVEL_WARNING;

    var b0 = box();
    app = new PIXI.Application({
      view: canvas,
      width: b0.w,
      height: b0.h,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(global.devicePixelRatio || 1, 2),
      powerPreference: 'low-power',
      // the clickable silhouette is read back from the rendered frame
      preserveDrawingBuffer: true
    });
    app.ticker.maxFPS = 30;

    return live2d.Live2DModel.from(opts.modelUrl, {
      autoInteract: false,
      autoUpdate: true
    }).then(function (m) {
      model = m;
      natural.w = m.internalModel.originalWidth || 1024;
      natural.h = m.internalModel.originalHeight || 1024;
      app.stage.addChild(m);
      content = measureContent();
      layout();
      try {
        var cm = m.internalModel.coreModel;
        basin.ready = cm.getParameterIndex('Param4') >= 0;
        basin.v = 0;
        basin.target = 0;
      } catch (e) { basin.ready = false; }
      hookUpdate();
      global.addEventListener('pointermove', onPointerMove, { passive: true });
      idleGazeLoop();
      if (typeof global.ResizeObserver === 'function') {
        try {
          new global.ResizeObserver(function () { layout(); }).observe(hostEl);
        } catch (e) {}
      }
      return engine;
    });
  }

  /* --------------------------------------------------------- standalone mode */

  function mountStandalone(base, opts, modelUrl) {
    var saved = readJson(LS_PET, {});
    var state = {
      height: clamp(Number(saved.height) || 280, 120, 720),
      left: typeof saved.left === 'number' ? saved.left : null,
      top: typeof saved.top === 'number' ? saved.top : null,
      hintSeen: !!saved.hintSeen,
      basinOn: saved.basinOn !== false   // she wears the basin by default
    };

    if (document.getElementById('dsh-l2d-pet-root')) return Promise.resolve(null);

    var root = el('div', {
      position: 'fixed', right: '28px', bottom: '18px', left: 'auto', top: 'auto',
      zIndex: String(Z_INDEX), width: '0px', height: '0px',
      pointerEvents: 'none', userSelect: 'none', WebkitUserSelect: 'none',
      transition: 'opacity .35s ease', opacity: '0'
    }, { id: 'dsh-l2d-pet-root' });

    var stage = el('div', {
      position: 'absolute', left: '0', top: '0', width: '100%', height: '100%',
      pointerEvents: 'auto', cursor: 'grab', touchAction: 'none',
      filter: 'drop-shadow(0 14px 16px rgba(9, 22, 46, .28))',
      transformOrigin: '50% 100%'
    }, { role: 'img', 'aria-label': '钢盆小鲸鱼桌宠', title: '钢盆小鲸鱼 · 拖动我，点我一下' });

    var canvas = el('canvas', { display: 'block', width: '100%', height: '100%' });
    stage.appendChild(canvas);

    var bar = el('div', {
      position: 'absolute', right: '0px', top: '-26px', display: 'flex', gap: '6px',
      opacity: '0', transform: 'translateY(4px)',
      transition: 'opacity .18s ease, transform .18s ease', pointerEvents: 'auto'
    });

    root.appendChild(stage);
    root.appendChild(bar);
    (opts.container || document.body).appendChild(root);

    var hint = null;
    if (!state.hintSeen) {
      hint = el('div', {
        position: 'absolute', right: '0px', top: '-52px', maxWidth: '220px',
        padding: '6px 9px', borderRadius: '9px', background: 'rgba(16, 30, 54, .86)',
        color: '#e6f0ff', fontSize: '11px', lineHeight: '1.45', whiteSpace: 'nowrap',
        border: '1px solid rgba(148, 178, 226, .35)', pointerEvents: 'none',
        transition: 'opacity .4s ease'
      }, { text: '拖动我换位置 · 点一下互动 · 双击戴钢盆' });
      root.appendChild(hint);
    }

    var engine = null;
    var box = { w: 280, h: 280 };

    function applyLayout() {
      var h = Math.round(state.height);
      var ratio = engine ? engine.content.w / engine.content.h : 0.8;
      var w = Math.max(40, Math.round(h * ratio));
      box = { w: w, h: h };
      root.style.width = w + 'px';
      root.style.height = h + 'px';
      if (state.left !== null && state.top !== null) {
        root.style.left = Math.round(state.left) + 'px';
        root.style.top = Math.round(state.top) + 'px';
        root.style.right = 'auto';
        root.style.bottom = 'auto';
      }
      if (engine) engine.layout();
      clampIntoView();
    }

    function clampIntoView() {
      if (state.left === null || state.top === null) return;
      var maxL = Math.max(-box.w * 0.35, global.innerWidth - box.w * 0.65);
      var maxT = Math.max(0, global.innerHeight - box.h * 0.35);
      var nl = clamp(state.left, -box.w * 0.35, maxL);
      var nt = clamp(state.top, 0, maxT);
      if (nl !== state.left || nt !== state.top) {
        state.left = nl;
        state.top = nt;
        root.style.left = Math.round(nl) + 'px';
        root.style.top = Math.round(nt) + 'px';
      }
    }

    function setHeight(h) {
      state.height = clamp(Math.round(h), 120, 720);
      applyLayout();
      writeJson(LS_PET, { height: state.height });
      if (hint) hint.style.opacity = '0';
    }

    function makeButton(label, title, onClick) {
      var b = el('button', {
        width: '20px', height: '20px', borderRadius: '50%',
        border: '1px solid rgba(148, 178, 226, .55)', background: 'rgba(16, 30, 54, .78)',
        color: '#dbe7ff', fontSize: '12px', lineHeight: '17px', padding: '0',
        cursor: 'pointer', backdropFilter: 'blur(6px)', fontFamily: 'inherit'
      }, { type: 'button', title: title, text: label, 'aria-label': title });
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        onClick();
      });
      return b;
    }

    bar.appendChild(makeButton('−', '缩小', function () { setHeight(state.height - 40); }));
    bar.appendChild(makeButton('+', '放大', function () { setHeight(state.height + 40); }));
    bar.appendChild(makeButton('⟲', '回到右下角', function () {
      state.left = null;
      state.top = null;
      root.style.left = 'auto';
      root.style.top = 'auto';
      root.style.right = '28px';
      root.style.bottom = '18px';
      writeJson(LS_PET, { left: null, top: null });
    }));

    root.addEventListener('pointerenter', function () {
      bar.style.opacity = '1';
      bar.style.transform = 'translateY(0)';
    });
    root.addEventListener('pointerleave', function () {
      bar.style.opacity = '0';
      bar.style.transform = 'translateY(4px)';
    });

    var drag = null;
    stage.addEventListener('pointerdown', function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      var r = root.getBoundingClientRect();
      drag = { id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, l0: r.left, t0: r.top, moved: false };
      try { stage.setPointerCapture(ev.pointerId); } catch (e) {}
      stage.style.cursor = 'grabbing';
      ev.preventDefault();
    });
    stage.addEventListener('pointermove', function (ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      var dx = ev.clientX - drag.x0;
      var dy = ev.clientY - drag.y0;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      state.left = drag.l0 + dx;
      state.top = drag.t0 + dy;
      root.style.left = Math.round(state.left) + 'px';
      root.style.top = Math.round(state.top) + 'px';
      root.style.right = 'auto';
      root.style.bottom = 'auto';
    });
    function endDrag(ev) {
      if (!drag || (ev && ev.pointerId !== drag.id)) return;
      var moved = drag.moved;
      drag = null;
      stage.style.cursor = 'grab';
      if (moved) {
        clampIntoView();
        if (typeof state.left === 'number' && typeof state.top === 'number') {
          writeJson(LS_PET, { left: Math.round(state.left), top: Math.round(state.top) });
        }
      } else if (engine) {
        engine.poke(stage);
      }
    }
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('lostpointercapture', endDrag);

    global.addEventListener('resize', clampIntoView);
    document.addEventListener('visibilitychange', function () {
      if (engine) engine.setPaused(document.hidden);
    });

    return createEngine(canvas, { modelUrl: modelUrl }).then(function (e) {
      engine = e;
      engine.setBasin(true);   // always starts on; only a split takes it off
      applyLayout();
      root.style.opacity = '1';
      global.__DSH_L2D_PET__.current = { mode: 'standalone', engine: engine, root: root };
      if (hint) {
        global.setTimeout(function () {
          if (hint) hint.style.opacity = '0';
        }, 6500);
        writeJson(LS_PET, { hintSeen: true });
      }
      return {
        mode: 'standalone',
        engine: engine,
        dead: false,
        teardown: function () {
          this.dead = true;
          try { engine.destroy(); } catch (e) {}
          try { if (root.parentNode) root.parentNode.removeChild(root); } catch (e) {}
        }
      };
    }).catch(function (err) {
      if (root.parentNode) root.parentNode.removeChild(root);
      throw err;
    });
  }

  /* ----------------------------------------------------------- attached mode */

  function mountAttached(sprite, base, opts, modelUrl) {
    var body = sprite.parentNode;
    if (!body) return Promise.resolve(null);

    var root = sprite.closest ? sprite.closest('.dshwv-root') : null;
    var savedSkin = readJson(LS_SKIN, {});
    var state = {
      skin: savedSkin.skin === 'sprite' ? 'sprite' : 'live2d',
      hintSeen: !!savedSkin.hintSeen
    };

    // The widget gives the sprite a square box (59.45% of its own square) and
    // keeps the top 40% for bubbles, so a whole-body model rendered in that box
    // gets its head cropped. In Live2D form the canvas — and the (invisible)
    // sprite, which owns the pointer hit-test — grow upward instead, keeping the
    // same bottom-right anchor so switching forms does not shift the pet.
    var LAYER_W = 66; // % of the widget box
    var LAYER_H = 82; // ~0.8 aspect matches the model's visible bounds

    // Own stylesheet: removing the plugin removes the rule, so the sprite can
    // never stay hidden after an uninstall.
    var styleId = 'dsh-l2d-pet-style';
    if (!document.getElementById(styleId)) {
      var st = el('style', null, { id: styleId });
      st.textContent = [
        '.dsh-l2d-layer{position:absolute;right:0;bottom:0;width:' + LAYER_W + '%;height:' + LAYER_H + '%;' +
          'pointer-events:none;opacity:0;transition:opacity .28s ease;z-index:0;will-change:transform}',
        '.dsh-l2d-layer>.dsh-l2d-poke{position:absolute;left:0;top:0;width:100%;height:100%;will-change:transform}',
        '.dsh-l2d-layer canvas{display:block;width:100%;height:100%;pointer-events:none}',
        '.dsh-l2d-skin .dshwv-img{opacity:0 !important;transition:opacity .28s ease;' +
          'width:' + LAYER_W + '% !important;height:' + LAYER_H + '% !important}',
        '.dsh-l2d-skin .dsh-l2d-layer{opacity:1}',
        // The widget mirrors the whole box when the pet is on the left half.
        // Counter-transforming only the art would drag the bubble, the menu
        // button and the hit box out of their designed places, so neutralise
        // the mirror itself and let the widget's geometry stay untouched.
        '.dsh-l2d-skin.dshwv-left{transform:none !important}',
        // ...and the bubble's own counter-mirror keys off that class, so it has
        // to be cancelled too, otherwise the text reads backwards.
        '.dsh-l2d-skin.dshwv-left .dshwv-text{transform:translate(-50%,-50%) !important}',
        '.dsh-l2d-skin.dshwv-left .dshwv-gif{transform:translate(-50%,-50%) !important}',
        // With the mirror neutralised there is no transform to animate, but the
        // widget's own `.3s transform` transition would still animate the
        // *mode switch* back from a mirrored sprite (flattening the pet for
        // 300ms). Keep only the position transitions, and hand dragging its
        // instant 1:1 follow back.
        '.dshwv-root.dsh-l2d-skin{transition:left .16s ease,top .16s ease}',
        '.dshwv-root.dsh-l2d-skin.dshwv-dragging{transition:none !important}',
        // physics flight: no CSS easing on the widget's own left/top
        '.dsh-l2d-flying{transition:none !important}'
      ].join('\n');
      (document.head || document.documentElement).appendChild(st);
    }

    var layer = el('div', null, { class: 'dsh-l2d-layer', 'aria-hidden': 'true' });
    // the poke animation owns this wrapper, the flight lean owns the canvas, the
    // counter-flip owns the layer — three nested transforms that never collide
    var pokeHost = el('div', null, { class: 'dsh-l2d-poke' });
    var canvas = el('canvas', { display: 'block', width: '100%', height: '100%' });
    pokeHost.appendChild(canvas);
    layer.appendChild(pokeHost);
    body.insertBefore(layer, sprite);

    var engine = null;
    var skin = 'sprite';
    var savedClip = null;
    var clipTimer = 0;

    /* --------------------------------------------------- mirror + physics */

    // The widget mirrors the whole widget box when the pet is on the left half.
    // For the Live2D form that is undesirable, so the layer (and the invisible
    // sprite, whose clip-path would otherwise mirror away from the character)
    // counter-flip. Kept in one place because three things depend on it.
    function isFlipped() {
      try { return !!(root && root.classList && root.classList.contains('dshwv-left')); } catch (e) { return false; }
    }

    function syncMirror() {
      // Nothing to transform any more: `.dsh-l2d-skin.dshwv-left` neutralises
      // the widget's mirror in CSS, so the layer and the sprite (hit box) both
      // stay exactly where the widget expects them.
      try {
        layer.style.transform = '';
        sprite.style.transform = '';
      } catch (e) {}
    }

    var phys = {
      raf: 0,
      flying: false,
      x: 0, y: 0, vx: 0, vy: 0, w: 0, h: 0,
      lastT: 0, lean: 0, squash: 0,
      samples: [],
      down: null,
      timer: 0
    };

    var REST = 0.78;        // wall restitution
    var AIR_DRAG = 0.85;    // 1/s
    var GROUND_DECEL = 240; // px/s^2
    var SNAP_SPEED = 320;   // below this the widget-style snap takes over
    var THROW_MIN = 380;    // below this the release is a normal drop
    var SFX_FILES = ['basin-1.wav', 'basin-2.wav', 'basin-3.wav', 'basin-4.wav', 'basin-5.wav'];
    var SFX_PIPE = 'pipe-hit.wav';   // heavy one, only for very fast hits
    var SFX_SOFT = 'soft-hit.wav';   // whale with no basin on her head
    var PIPE_SPEED = 1800;           // px/s
    var sfx = { ctx: null, gain: null, buffers: [], pipe: null, soft: null, ready: false, loading: false, last: -1, plays: 0, pipePlays: 0 };
    var sfxCbEl = null;
    // everything user-tunable lives here and in the menu
    var physOpt = {
      inertia: true,   // throw physics on/off
      sfxOn: true,     // impact sounds on/off
      shake: true,     // UI shake on/off
      amp: 1,          // shake amplitude multiplier
      thr: 550,        // px/s before anything is drawn/shaken
      hard: 0.5,       // basin clang hardness 0..1 (high-pass + playback rate)
      splitThr: 2600   // px/s before the basin comes off (>= 8000 = never)
    };
    try {
      var savedPhys = readJson(LS_PHYS, {});
      physOpt.inertia = savedPhys.inertia !== false;
      physOpt.sfxOn = savedPhys.sfxOn !== false;
      physOpt.shake = savedPhys.shake !== false;
      if (isFinite(savedPhys.amp)) physOpt.amp = clamp(savedPhys.amp, 0.2, 1.6);
      if (isFinite(savedPhys.thr)) physOpt.thr = clamp(savedPhys.thr, 200, 1600);
      if (isFinite(savedPhys.hard)) physOpt.hard = clamp(savedPhys.hard, 0, 1);
      if (isFinite(savedPhys.splitThr)) physOpt.splitThr = clamp(savedPhys.splitThr, 1200, 8000);
    } catch (e) {}

    function vp() {
      return {
        w: global.innerWidth || document.documentElement.clientWidth || 1280,
        h: global.innerHeight || document.documentElement.clientHeight || 800
      };
    }

    // Same rule as the widget: the desktop shell paints its window controls
    // above the page, so the pet must not fly under them.
    function titlebarBottom() {
      try {
        var wco = global.navigator && global.navigator.windowControlsOverlay;
        if (!wco || wco.visible === false) return 0;
        if (typeof wco.getTitlebarAreaRect === 'function') {
          var r = wco.getTitlebarAreaRect();
          if (r && isFinite(r.y) && isFinite(r.height) && r.height > 0) return Math.max(0, Math.round(r.y + r.height));
        }
        return 44;
      } catch (e) { return 0; }
    }

    // Bounds are expressed on the widget box, but derived from the *character*
    // rect (the layer): that is what the user sees bounce off the edge.
    function bounds(w, h) {
      var v = vp();
      var top = titlebarBottom();
      var lx = w * (1 - LAYER_W / 100);
      var ty = h * (1 - LAYER_H / 100);
      var minX = -lx;
      var maxX = Math.max(minX, v.w - w);
      var minY = top - ty;
      var maxY = Math.max(minY, v.h - h);
      return { minX: minX, maxX: maxX, minY: minY, maxY: maxY, lx: lx, ty: ty };
    }

    function readRootPos() {
      var r = root.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }

    function applyPosition(x, y) {
      root.style.right = 'auto';
      root.style.bottom = 'auto';
      root.style.left = Math.round(x) + 'px';
      root.style.top = Math.round(y) + 'px';
      composeCanvasTransform();
      shiftBubble(x, y);
    }

    // one place for the canvas' own transforms: flight lean + squash live here,
    // and the impact shake adds a translate on top so it never fights them.
    function composeCanvasTransform() {
      var parts = [];
      if (fx.petDx || fx.petDy) {
        parts.push('translate3d(' + fx.petDx.toFixed(2) + 'px,' + fx.petDy.toFixed(2) + 'px,0)');
      }
      if (phys.lean) parts.push('rotate(' + phys.lean.toFixed(2) + 'deg)');
      if (phys.squash) parts.push('scale(' + (1 + phys.squash).toFixed(3) + ',' + (1 - phys.squash).toFixed(3) + ')');
      try { canvas.style.transform = parts.join(' '); } catch (e) {}
    }

    /* ------------------------------------------- impact FX: sparks + shake */

    var reducedMotionFx = false;
    try {
      reducedMotionFx = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { reducedMotionFx = false; }

    var fx = {
      cv: null, ctx: null, cv2: null, ctx2: null, raf: 0, parts: [], petDx: 0, petDy: 0,
      lastTick: 0, shakeEl: null, shakeBase: '', shakeRaf: 0, shakeStart: 0,
      shakeDur: 0, shakeAmp: 0, shakeFreq: 20, shakeAxis: 'x', shakePetToo: false
    };

    function sizeFxCanvas(c, ctx) {
      if (!c || !ctx) return;
      var dpr = Math.min(global.devicePixelRatio || 1, 2);
      c.width = Math.round(global.innerWidth * dpr);
      c.height = Math.round(global.innerHeight * dpr);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(dpr, dpr);
    }

    function resizeFx() {
      sizeFxCanvas(fx.cv, fx.ctx);
      sizeFxCanvas(fx.cv2, fx.ctx2);
    }

    function fxCanvas(z, cls) {
      var c = el('canvas', {
        position: 'fixed', left: '0px', top: '0px', width: '100vw', height: '100vh',
        pointerEvents: 'none', zIndex: z
      }, { class: cls, 'aria-hidden': 'true' });
      (document.body || document.documentElement).appendChild(c);
      return c;
    }

    function fxOverlay() {
      // two canvases: rings/sparks/flames go *behind* the pet (9998), the combo
      // numbers go in front of it (10000) — they must not be hidden by her hair.
      if (!fx.cv || !fx.cv.isConnected || !fx.ctx) {
        fx.cv = fxCanvas('9998', 'dsh-l2d-fx');
        try { fx.ctx = fx.cv.getContext('2d'); } catch (e) { fx.ctx = null; }
      }
      if (!fx.cv2 || !fx.cv2.isConnected || !fx.ctx2) {
        fx.cv2 = fxCanvas('10000', 'dsh-l2d-fx-top');
        try { fx.ctx2 = fx.cv2.getContext('2d'); } catch (e) { fx.ctx2 = null; }
      }
      resizeFx();
      return fx.cv;
    }

    // The app shell: shake this, not <body> (a transformed body would re-base
    // every position:fixed node, the pet included).
    function shakeTarget() {
      if (fx.shakeEl && fx.shakeEl.isConnected) return fx.shakeEl;
      var found = null;
      try { found = document.getElementById('root'); } catch (e) { found = null; }
      if (!found) {
        var kids = document.body ? document.body.children : [];
        for (var i = 0; i < kids.length; i++) {
          var node = kids[i];
          if (!node || node.tagName !== 'DIV') continue;
          var cn = String(node.className || '');
          if (cn.indexOf('dshwv-') === 0 || cn.indexOf('dsh-l2d') === 0) continue;
          if (!node.querySelector) continue;
          if (node.querySelector('[data-composer-input],textarea,[contenteditable="true"]')) { found = node; break; }
        }
      }
      fx.shakeEl = found;
      if (found) {
        fx.shakeBase = found.style.transform || '';
        // if the pet lives inside the shaken subtree it moves along already
        try { fx.shakePetToo = !(root && found.contains && found.contains(root)); } catch (e) { fx.shakePetToo = true; }
      }
      return found;
    }

    function doShake(t, axis) {
      if (reducedMotionFx || !physOpt.shake) return;
      var elx = shakeTarget();
      if (!elx) return;
      var mult = clamp(physOpt.amp, 0.2, 1.6);
      fx.shakeAmp = Math.min(24, (1.4 + 13 * t * t) * mult);
      fx.shakeDur = 150 + 130 * t;
      fx.shakeFreq = 15 + 10 * t;
      fx.shakeAxis = axis;
      fx.shakeStart = performance.now();
      try { if (elx) elx.style.willChange = 'transform'; } catch (e) {}
      if (!fx.shakeRaf) fx.shakeRaf = global.requestAnimationFrame(shakeTick);
    }

    function shakeTick(now) {
      var k = (now - fx.shakeStart) / fx.shakeDur;
      if (k >= 1) {
        fx.shakeRaf = 0;
        try {
          if (fx.shakeEl) {
            fx.shakeEl.style.transform = fx.shakeBase || '';
            fx.shakeEl.style.willChange = '';
          }
        } catch (e) {}
        fx.petDx = 0;
        fx.petDy = 0;
        composeCanvasTransform();
        return;
      }
      var env = Math.pow(1 - k, 2.2);
      var phase = (now - fx.shakeStart) / 1000 * fx.shakeFreq * Math.PI * 2;
      var main = Math.sin(phase) * fx.shakeAmp * env;
      var cross = Math.cos(phase * 1.63) * fx.shakeAmp * 0.34 * env;
      var dx = fx.shakeAxis === 'x' ? main : cross;
      var dy = fx.shakeAxis === 'x' ? cross : main;
      try {
        if (fx.shakeEl) fx.shakeEl.style.transform = 'translate3d(' + dx.toFixed(2) + 'px,' + dy.toFixed(2) + 'px,0)';
      } catch (e) {}
      if (fx.shakePetToo) {
        fx.petDx = dx;
        fx.petDy = dy;
        composeCanvasTransform();
      }
      fx.shakeRaf = global.requestAnimationFrame(shakeTick);
    }

    function fxTick(now) {
      fx.lastTick = now;
      var ctx = fx.ctx;
      if (!ctx) { fx.raf = 0; return; }
      var top = fx.ctx2;
      var w = global.innerWidth;
      var h = global.innerHeight;
      ctx.clearRect(0, 0, w, h);
      if (top) top.clearRect(0, 0, w, h);
      var alive = false;
      for (var i = fx.parts.length - 1; i >= 0; i--) {
        var p = fx.parts[i];
        if (now < p.t0) { alive = true; continue; } // scheduled (second ring)
        var k = (now - p.t0) / p.life;
        if (k >= 1) { fx.parts.splice(i, 1); continue; }
        alive = true;
        var a = Math.pow(1 - k, 1.6);
        var c = (p.front && top) ? top : ctx;
        if (p.kind === 'ring') {
          var rr = p.r0 + (p.r1 - p.r0) * Math.sqrt(k);
          var lw = Math.max(0.7, p.w * (1 - k * 0.8));
          c.beginPath();
          c.arc(p.x, p.y, rr, 0, Math.PI * 2);
          // dark halo first so the ring reads on a light UI too
          c.strokeStyle = 'rgba(18,22,30,' + (a * 0.34).toFixed(3) + ')';
          c.lineWidth = lw + 2.4;
          c.stroke();
          c.strokeStyle = 'rgba(255,249,235,' + (a * 0.95).toFixed(3) + ')';
          c.lineWidth = lw;
          c.stroke();
        } else if (p.kind === 'spark') {
          var d = k * p.len;
          var x0 = p.x + p.ux * d;
          var y0 = p.y + p.uy * d;
          var x1 = p.x + p.ux * (d + p.tail);
          var y1 = p.y + p.uy * (d + p.tail);
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.strokeStyle = 'rgba(18,22,30,' + (a * 0.32).toFixed(3) + ')';
          c.lineWidth = p.w + 2;
          c.lineCap = 'round';
          c.stroke();
          c.beginPath();
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.strokeStyle = 'rgba(255,241,212,' + (a * 0.95).toFixed(3) + ')';
          c.lineWidth = p.w;
          c.stroke();
        } else if (p.kind === 'glow') {
          var g = c.createLinearGradient(p.x0, p.y0, p.x1, p.y1);
          g.addColorStop(0, 'rgba(255,246,226,' + (a * p.a).toFixed(3) + ')');
          g.addColorStop(1, 'rgba(255,246,226,0)');
          c.fillStyle = g;
          c.fillRect(p.rx, p.ry, p.rw, p.rh);
        } else if (p.kind === 'flame') {
          var ts = (now - p.t0) / 1000;
          var fx2 = p.x + p.vx * ts + Math.sin(ts * 7 + p.phase) * 7 * p.sway;
          var fy = p.y + p.vy * ts + 42 * ts * ts;
          var rad = p.r * (1 - k * 0.45);
          if (rad > 0.5) {
            // stretched vertically so it reads as a flame licking upward, not a dot
            var fw = rad * 1.35;
            var fh = rad * 2.5;
            c.globalCompositeOperation = 'lighter';
            c.globalAlpha = Math.pow(Math.max(0, 1 - k), 1.25) * 0.92;
            c.drawImage(flameSprite(), fx2 - fw / 2, fy - fh * 0.62, fw, fh);
            c.globalAlpha = 1;
            c.globalCompositeOperation = 'source-over';
          }
        } else if (p.kind === 'combo') {
          // the "legendary MMO" number: pop-in overshoot, thick outline,
          // vertical gradient fill, small COMBO/RECORD tag, then it floats up
          // and fades. Blue normally, fiery orange past the record.
          var pop = k < 0.16 ? (0.45 + (k / 0.16) * 0.75) : 1.2 - Math.min(1, (k - 0.16) / 0.14) * 0.2;
          var alpha = k < 0.66 ? 1 : 1 - (k - 0.66) / 0.34;
          var rise = -80 * Math.pow(k, 0.75);
          var size = p.size * pop;
          var nx = p.x + p.drift * k;
          var ny = p.y + rise;
          c.save();
          c.globalAlpha = Math.max(0, alpha);
          c.translate(nx, ny);
          c.rotate(p.rot);
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          if (k < 0.34) {
            var ba = 1 - k / 0.34;
            c.save();
            c.strokeStyle = p.record
              ? 'rgba(255,186,86,' + (ba * 0.9).toFixed(3) + ')'
              : 'rgba(142,198,255,' + (ba * 0.9).toFixed(3) + ')';
            c.lineWidth = 3 * ba + 1;
            c.lineCap = 'round';
            for (var bi = 0; bi < 10; bi++) {
              var ang = p.phase + (bi / 10) * Math.PI * 2;
              var r0 = size * 0.6;
              var r1 = size * (0.95 + 0.55 * ba);
              c.beginPath();
              c.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
              c.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
              c.stroke();
            }
            c.restore();
          }
          var txt = '\u00d7' + p.n;
          c.font = 'italic 900 ' + size.toFixed(1) + 'px "Segoe UI Black","Arial Black","Microsoft YaHei",system-ui,sans-serif';
          c.lineJoin = 'round';
          c.lineWidth = Math.max(3, size * 0.17);
          c.strokeStyle = p.record ? '#4a1a00' : '#0b2a5b';
          c.strokeText(txt, 0, 0);
          c.lineWidth = Math.max(1.5, size * 0.075);
          c.strokeStyle = 'rgba(255,255,255,.96)';
          c.strokeText(txt, 0, 0);
          var grad = c.createLinearGradient(0, -size * 0.55, 0, size * 0.55);
          if (p.record) {
            grad.addColorStop(0, '#fff5cc');
            grad.addColorStop(0.45, '#ffb04a');
            grad.addColorStop(1, '#ef5a12');
          } else {
            grad.addColorStop(0, '#e4f2ff');
            grad.addColorStop(0.45, '#3f8cf5');
            grad.addColorStop(1, '#17399c');
          }
          c.fillStyle = grad;
          c.fillText(txt, 0, 0);
          var tag = p.record ? 'RECORD' : 'COMBO';
          c.font = 'italic 800 ' + (size * 0.24).toFixed(1) + 'px "Segoe UI",system-ui,sans-serif';
          c.lineWidth = Math.max(2, size * 0.055);
          c.strokeStyle = p.record ? '#4a1a00' : '#0b2a5b';
          c.strokeText(tag, 0, size * 0.66);
          c.fillStyle = p.record ? '#ffe6b0' : '#cfe4ff';
          c.fillText(tag, 0, size * 0.66);
          c.restore();
        }
      }
      if (alive) fx.raf = global.requestAnimationFrame(fxTick);
      else {
        fx.raf = 0;
        ctx.clearRect(0, 0, w, h);
        if (top) top.clearRect(0, 0, w, h);
      }
    }

    function fxKick() {
      // a stale handle (a frame left pending while the tab was hidden) would
      // otherwise block every future kick and freeze the effects for good
      var now = performance.now();
      if (fx.raf && now - fx.lastTick < 400) return;
      fx.raf = global.requestAnimationFrame(fxTick);
      fx.lastTick = now;
    }

    /* ------------------------------------------------ combo: big numbers */

    // default record is 3: the first three hits of a run are blue, the fourth
    // and everything after it are the orange "record" style with fire.
    var COMBO_DEFAULT_BEST = 3;
    var combo = { n: 0, last: 0, best: COMBO_DEFAULT_BEST, bestAtStart: COMBO_DEFAULT_BEST, timer: 0 };

    try {
      var savedBest = readJson('dsh-l2d-pet.best', {});
      if (isFinite(savedBest.best)) combo.best = Math.max(COMBO_DEFAULT_BEST, Math.round(savedBest.best));
    } catch (e) {}

    function endCombo() {
      if (combo.timer) { global.clearTimeout(combo.timer); combo.timer = 0; }
      if (combo.n > combo.best) {
        combo.best = combo.n;
        try { writeJson('dsh-l2d-pet.best', { best: combo.best }); } catch (e) {}
      }
      combo.n = 0;
    }

    function comboHit(x, y) {
      var now = performance.now();
      if (now - combo.last > 1500) {
        if (combo.n > 0) endCombo();
        combo.n = 1;
        combo.bestAtStart = combo.best;
      } else {
        combo.n++;
      }
      combo.last = now;
      if (combo.timer) global.clearTimeout(combo.timer);
      combo.timer = global.setTimeout(endCombo, 1700);

      var record = combo.n > combo.bestAtStart;
      fxOverlay();
      if (!fx.ctx2) return;
      // one thunderous number per hit, front canvas so the pet can't cover it
      fx.parts.push({
        kind: 'combo', front: true,
        t0: now, life: 1050,
        x: x + (Math.random() - 0.5) * 40,
        y: y - 30 - Math.random() * 16,
        n: combo.n,
        record: record,
        size: 32 + Math.min(20, combo.n * 2.6),
        rot: (Math.random() - 0.5) * 0.14,
        drift: (Math.random() - 0.5) * 40,
        phase: Math.random() * Math.PI * 2
      });
      if (record) flameBurst(x, y - 14, 12);
      fxKick();
    }

    var flameCv = null;
    function flameSprite() {
      if (flameCv) return flameCv;
      var c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      var g2 = c.getContext('2d');
      var grd = g2.createRadialGradient(32, 36, 1, 32, 32, 31);
      grd.addColorStop(0, 'rgba(255,250,222,1)');
      grd.addColorStop(0.32, 'rgba(255,196,86,0.95)');
      grd.addColorStop(0.68, 'rgba(255,112,32,0.5)');
      grd.addColorStop(1, 'rgba(255,80,20,0)');
      g2.fillStyle = grd;
      g2.beginPath();
      g2.arc(32, 32, 31, 0, Math.PI * 2);
      g2.fill();
      flameCv = c;
      return c;
    }

    function flameBurst(x, y, count) {
      fxOverlay();
      if (!fx.ctx) return;
      var n = typeof count === 'number' ? count : 26;
      var now = performance.now();
      for (var i = 0; i < n; i++) {
        fx.parts.push({
          kind: 'flame', front: true, t0: now + Math.random() * 140,
          life: 460 + Math.random() * 420,
          x: x + (Math.random() - 0.5) * 54,
          y: y + (Math.random() - 0.5) * 18,
          vx: (Math.random() - 0.5) * 60,
          vy: -70 - Math.random() * 120,
          r: 9 + Math.random() * 17,
          sway: 0.5 + Math.random() * 1.8,
          phase: Math.random() * Math.PI * 2
        });
      }
      fxKick();
    }

    // intensity tiers (px/s -> everything else), all tunable from the menu:
    //   < thr     nothing (a nudge)
    //   thr..2.5k small ring, ~1-3px shake
    //   1.4-2.4k  medium ring, 4-8px shake, few sparks
    //   > 2.4k    big double ring, up to 16px (x amp) shake, sparks + edge glow
    function impactFx(edge, speed, fxOpts) {
      var thr = clamp(physOpt.thr, 200, 1600);
      if (!edge || speed < thr) return;
      var t = clamp((speed - thr) / 2900, 0, 1);
      var r = readRootPos();
      var cx = r.left + r.width * (1 - LAYER_W / 200);
      var cy = r.top + r.height * (1 - LAYER_H / 200);
      var vw = global.innerWidth;
      var vh = global.innerHeight;
      var x = cx;
      var y = cy;
      var ux = 0;
      var uy = 0; // spark direction hint (along the wall)
      // the ring centre sits a bit inside the wall so its visible half is large
      var inset = 10 + 16 * t;
      if (edge === 'left') { x = inset; ux = 1; }
      else if (edge === 'right') { x = vw - inset; ux = -1; }
      else if (edge === 'top') { y = titlebarBottom() + inset; uy = 1; }
      else { y = vh - inset; uy = -1; }

      fxOverlay();
      if (!fx.ctx) return;
      var now = performance.now();

      fx.parts.push({
        kind: 'ring', t0: now, life: 260 + 200 * t, x: x, y: y,
        r0: 8 + 6 * t, r1: 40 + 60 * t, w: 1.6 + 2.6 * t
      });
      if (t > 0.45) {
        fx.parts.push({
          kind: 'ring', t0: now + 45, life: 340 + 220 * t, x: x, y: y,
          r0: 4, r1: 26 + 40 * t, w: 1.2 + 1.4 * t
        });
      }
      var sparks = Math.round(1 + 7 * t);
      for (var i = 0; i < sparks; i++) {
        var vx;
        var vy;
        var skew = Math.random() < 0.5 ? -1 : 1;
        if (ux) {
          vx = (0.35 + Math.random() * 0.5) * ux;              // away from the wall
          vy = skew * (0.55 + Math.random() * 0.8);            // scattered along it
        } else {
          vy = (0.35 + Math.random() * 0.5) * uy;
          vx = skew * (0.55 + Math.random() * 0.8);
        }
        var len = Math.sqrt(vx * vx + vy * vy) || 1;
        vx /= len;
        vy /= len;
        fx.parts.push({
          kind: 'spark', t0: now, life: 200 + Math.random() * 160,
          x: x, y: y, ux: vx, uy: vy,
          len: 26 + 42 * t + Math.random() * 18,
          tail: 5 + 9 * t,
          w: 1 + 1.6 * t
        });
      }
      if (!reducedMotionFx && t > 0.25) {
        var thick = 80 + 70 * t;
        var glow = { kind: 'glow', t0: now, life: 150 + 120 * t, a: 0.1 + 0.3 * t };
        if (edge === 'left') { glow.x0 = 0; glow.y0 = y; glow.x1 = thick; glow.y1 = y; glow.rx = 0; glow.ry = y - vh * 0.18; glow.rw = thick; glow.rh = vh * 0.36; }
        else if (edge === 'right') { glow.x0 = vw; glow.y0 = y; glow.x1 = vw - thick; glow.y1 = y; glow.rx = vw - thick; glow.ry = y - vh * 0.18; glow.rw = thick; glow.rh = vh * 0.36; }
        else if (edge === 'top') { glow.x0 = x; glow.y0 = 0; glow.x1 = x; glow.y1 = thick; glow.rx = x - vw * 0.2; glow.ry = 0; glow.rw = vw * 0.4; glow.rh = thick; }
        else { glow.x0 = x; glow.y0 = vh; glow.x1 = x; glow.y1 = vh - thick; glow.rx = x - vw * 0.2; glow.ry = vh - thick; glow.rw = vw * 0.4; glow.rh = thick; }
        fx.parts.push(glow);
      }

      fxKick();
      // the combo badge and the flame belong to the pet, not to the wall it hit
      if (!fxOpts || !fxOpts.noCombo) {
        var pr = readRootPos();
        comboHit(pr.left + pr.width * (1 - LAYER_W / 200), pr.top + pr.height * (1 - LAYER_H / 200));
      }
      doShake(t, edge === 'left' || edge === 'right' ? 'x' : 'y');
    }

    global.addEventListener('resize', function () { resizeFx(); });

    // Hugging the left/top edge means the widget box hangs off-screen, and the
    // bubble lives in that hanging margin. Push the bubble back inside by the
    // amount the box is out.
    var popEl = null;
    function shiftBubble(x, y) {
      if (!popEl) {
        try { popEl = root.querySelector('.dshwv-pop'); } catch (e) { popEl = null; }
        if (!popEl) return;
      }
      try {
        var ox = Math.max(0, Math.round(-x));
        var oy = Math.max(0, Math.round(-y));
        popEl.style.marginLeft = ox ? ox + 'px' : '';
        popEl.style.marginTop = oy ? oy + 'px' : '';
      } catch (e) {}
    }

    function stopFlight(land) {
      if (phys.raf) { global.cancelAnimationFrame(phys.raf); phys.raf = 0; }
      phys.flying = false;
      phys.squash = 0;
      phys.lean = 0;
      phys.samples = [];
      try { canvas.style.transform = ''; } catch (e) {}
      if (root) {
        root.classList.remove('dsh-l2d-flying');
        try { root.style.transition = ''; } catch (e) {}
      }
      if (land) {
        var r = readRootPos();
        persistPosition(r.left, r.top, r.width, r.height);
        scheduleHitClip(220);
      }
    }

    // dshw-snap mirrors the widget's own config; identical zone math so a
    // custom snap area keeps working with the physics.
    var SNAP_DEFAULTS = {
      mode: 'ratio',
      ratio: { L: 10, T: 0, R: 10, B: 15, F: 50 },
      px: { L: 80, T: 0, R: 80, B: 80, F: -1 }
    };

    function snapConfig() {
      try {
        var raw = global.localStorage && global.localStorage.getItem('dshw-snap');
        if (raw) {
          var d = JSON.parse(raw);
          if (d && d.v === 3 && d.mode) {
            if (d.mode === 'off') return { mode: 'off' };
            return {
              mode: d.mode,
              ratio: Object.assign({}, SNAP_DEFAULTS.ratio, d.ratio || {}),
              px: Object.assign({}, SNAP_DEFAULTS.px, d.px || {})
            };
          }
        }
      } catch (e) {}
      return { mode: SNAP_DEFAULTS.mode, ratio: SNAP_DEFAULTS.ratio, px: SNAP_DEFAULTS.px };
    }

    function snapBounds(cfg, v) {
      var b = { L: 0, T: 0, R: v.w, B: v.h, F: v.w / 2 };
      if (cfg.mode === 'px') {
        b.L = cfg.px.L;
        b.T = cfg.px.T;
        b.R = v.w - cfg.px.R;
        b.B = v.h - cfg.px.B;
        if (cfg.px.F >= 0) b.F = cfg.px.F;
      } else if (cfg.mode === 'ratio') {
        b.L = v.w * cfg.ratio.L / 100;
        b.T = v.h * cfg.ratio.T / 100;
        b.R = v.w * (100 - cfg.ratio.R) / 100;
        b.B = v.h * (100 - cfg.ratio.B) / 100;
        b.F = v.w * cfg.ratio.F / 100;
      }
      return b;
    }

  // Where should the pet settle? Zones are matched against the *character*
  // edges, and the snap puts the character flush with the edge. Two reasons:
  // the widget's own rule measures the art centre (with a box this much wider
  // than the character its left zone can never be reached), and its landing is
  // box-flush — which leaves a 34%-of-box air wall on the left.
    function snapTarget(x, y, w, h) {
      var cfg = snapConfig();
      if (!cfg || cfg.mode === 'off') return null;
      var v = vp();
      var b = snapBounds(cfg, v);
      var bd = bounds(w, h);
      var nx = x;
      var ny = y;
      var moved = false;
      if (x + bd.lx < b.L) { nx = bd.minX; moved = true; }
      else if (x + w > b.R) { nx = bd.maxX; moved = true; }
      if (y + bd.ty < b.T) { ny = bd.minY; moved = true; }
      else if (y + h > b.B) { ny = bd.maxY; moved = true; }
      return moved ? { x: nx, y: ny } : null;
    }

    // Snap glide: the widget animates this with its CSS transition, so re-enable
    // it for the settle and go back to instant once it lands.
    function glideTo(x, y) {
      try { root.style.transition = ''; } catch (e) {}
      applyPosition(x, y);
      phys.timer = global.setTimeout(function () {
        phys.timer = 0;
        var r = readRootPos();
        persistPosition(r.left, r.top, r.width, r.height);
        scheduleHitClip(220);
      }, 260);
    }

    function persistPosition(x, y, w, h) {
      // our own copy: the widget's format cannot express a box that hangs off
      // the left edge (it clamps the distance to >= 0), and with the mirror
      // neutralised the pet legitimately can.
      try { writeJson(LS_POS, { left: Math.round(x), top: Math.round(y) }); } catch (e) {}
      try {
        var v = vp();
        var leftDist = x;
        var rightDist = v.w - x - w;
        var topDist = y;
        var bottomDist = v.h - y - h;
        var hAnchor = leftDist <= rightDist ? 'left' : 'right';
        var vAnchor = topDist <= bottomDist ? 'top' : 'bottom';
        global.localStorage.setItem('dshw-pos', JSON.stringify({
          v: 2,
          hAnchor: hAnchor,
          hDist: Math.max(0, Math.round(Math.min(leftDist, rightDist))),
          vAnchor: vAnchor,
          vDist: Math.max(0, Math.round(Math.min(topDist, bottomDist)))
        }));
      } catch (e) {}
    }

    function landFlight() {
      var r = readRootPos();
      stopFlight(false);
      finishRelease(r.left, r.top, r.width, r.height);
    }

    // Place the pet at (x, y) and let the (fixed) zone math decide whether it
    // sticks to an edge.
    function finishRelease(x, y, w, h) {
      var target = snapTarget(x, y, w, h);
      if (target) { glideTo(target.x, target.y); return; }
      try { root.style.transition = ''; } catch (e) {}
      persistPosition(x, y, w, h);
      scheduleHitClip(220);
    }

    /* ------------------------------------------- whale / basin separation */

    // Where the basin sits inside the 66%x82% layer, measured from the model
    // itself (the sprite was cut out of the rendered atlas).
    var BASIN_POS = { x: 0.050, y: 0.120, w: 0.833, h: 0.348 };
    var BASIN_REST = 0.9;        // lighter than the whale -> bouncier
    var BASIN_DRAG = 0.55;       // per-second exponential drag
    var BASIN_SPIN_DRAG = 1.3;
    var SPLIT_OFF = 8000;        // slider max = never separate

    var split = {
      on: false, el: null, img: null, raf: 0, lastT: 0,
      x: 0, y: 0, w: 120, h: 62, vx: 0, vy: 0, rot: 0, omega: 0,
      flying: false, down: null, samples: [], graceUntil: 0, noMergeUntil: 0
    };

    function splitThreshold() {
      var v = isFinite(physOpt.splitThr) ? physOpt.splitThr : 2600;
      return v >= SPLIT_OFF ? Infinity : v;
    }

    function charBox() {
      var r = readRootPos();
      var bd = bounds(r.width, r.height);
      return {
        x: r.left + bd.lx,
        y: r.top + bd.ty,
        w: r.width * LAYER_W / 100,
        h: r.height * LAYER_H / 100
      };
    }

    function basinHomeBox() {
      // BASIN_POS is measured inside the 66%x82% layer, so map it through the
      // layer rect (right/bottom aligned inside the widget box), not the box.
      var r = readRootPos();
      var lw = r.width * LAYER_W / 100;
      var lh = r.height * LAYER_H / 100;
      var lx = r.left + r.width - lw;
      var ly = r.top + r.height - lh;
      return {
        x: lx + lw * BASIN_POS.x,
        y: ly + lh * BASIN_POS.y,
        w: lw * BASIN_POS.w,
        h: lh * BASIN_POS.h
      };
    }

    function placeBasin() {
      if (!split.el) return;
      split.el.style.width = split.w.toFixed(1) + 'px';
      split.el.style.height = split.h.toFixed(1) + 'px';
      split.el.style.transform = 'translate3d(' + split.x.toFixed(1) + 'px,' + split.y.toFixed(1) + 'px,0)'
        + ' rotate(' + (split.rot * 180 / Math.PI).toFixed(2) + 'deg)';
    }

    function basinEl() {
      if (split.el && split.el.isConnected) return split.el;
      var d = el('div', {
        position: 'fixed', left: '0px', top: '0px', zIndex: '10001',
        pointerEvents: 'auto', cursor: 'grab', transformOrigin: '50% 50%',
        willChange: 'transform', touchAction: 'none', userSelect: 'none',
        filter: 'drop-shadow(0 4px 8px rgba(20,28,48,.28))'
      }, { class: 'dsh-l2d-basin' });
      var img = el('img', {
        display: 'block', width: '100%', height: '100%',
        pointerEvents: 'none', userSelect: 'none', webkitUserDrag: 'none'
      }, { src: base + '/basin.png', alt: '', draggable: 'false' });
      d.appendChild(img);
      (document.body || document.documentElement).appendChild(d);
      d.addEventListener('pointerdown', basinDown, true);
      split.el = d;
      split.img = img;
      return d;
    }

    function doSplit(edge, speed) {
      if (split.on || !engine || skin !== 'live2d') return;
      var thr = splitThreshold();
      if (!isFinite(thr) || speed < thr) return;
      var b = basinHomeBox();
      split.on = true;
      split.w = b.w;
      split.h = b.h;
      split.x = b.x;
      split.y = b.y;
      split.graceUntil = performance.now() + 320;   // do not re-merge on the same frame
      // while this throw is still playing out she keeps flying: the basin may
      // only find its way back in the tail end of it (by luck)
      split.noMergeUntil = performance.now() + clamp(speed * 0.7, 1400, 4200);
      var k = 1.2 + Math.random() * 0.22;   // the basin is light: it outruns her, but not by much
      var nx = edge === 'left' ? 1 : edge === 'right' ? -1 : 0;
      var ny = edge === 'top' ? 1 : edge === 'bottom' ? -1 : 0;
      split.vx = phys.vx * k + nx * 280;
      split.vy = phys.vy * k + ny * 240 - 140;
      split.rot = (Math.random() - 0.5) * 0.16;
      split.omega = (Math.random() - 0.5) * 9 + (nx ? -nx * 7 : 0);
      split.flying = true;
      split.lastT = 0;
      split.samples = [];
      split.down = null;
      basinEl();
      placeBasin();
      // model loses the basin (written every frame from here on) and cannot
      // take it back until they merge
      try { engine.setBasinLock(true); } catch (e) {}
      try { engine.setBasin(false); } catch (e) {}
      try { engine.basinState.target = 0; engine.basinState.v = 0; } catch (e) {}
      // and she keeps going, a little slower than before
      phys.vx *= 0.68;
      phys.vy *= 0.68;
      phys.squash = 0.09;
      try { root.classList.add('dsh-l2d-split'); } catch (e) {}
      scheduleHitClip(220);
      if (!split.raf) split.raf = global.requestAnimationFrame(basinStep);
    }

    function doMerge() {
      if (!split.on) return;
      split.on = false;
      split.flying = false;
      split.down = null;
      var elx = split.el;
      split.el = null;
      split.img = null;
      if (elx) {
        elx.style.transition = 'opacity .18s ease';
        elx.style.opacity = '0';
        global.setTimeout(function () { if (elx.parentNode) elx.parentNode.removeChild(elx); }, 220);
      }
      try { engine.setBasinLock(false); } catch (e) {}
      try { engine.setBasin(true); } catch (e) {}
      try { engine.basinState.target = 1; engine.basinState.v = 1; } catch (e) {}
      try { root.classList.remove('dsh-l2d-split'); } catch (e) {}
      scheduleHitClip(260);
      // clicking back together is a light metal tick, not the heavy pipe
      playImpact('bottom', 900, 'soft');
    }

    function checkMerge() {
      if (!split.on) return;
      var dragging = (down && down.moved) || (split.down && split.down.moved);
      // grabbing either one and putting them together always works; a
      // chance collision has to wait out this throw
      if (!dragging) {
        if (performance.now() < split.graceUntil) return;
        if (performance.now() < split.noMergeUntil) return;
      }
      var moving = phys.flying || split.flying || !!split.down || (down && down.moved);
      if (!moving) return;
      var c = charBox();
      var ox = Math.min(c.x + c.w, split.x + split.w) - Math.max(c.x, split.x);
      var oy = Math.min(c.y + c.h, split.y + split.h) - Math.max(c.y, split.y);
      if (ox > 4 && oy > 4) doMerge();
    }

    function basinStep(now) {
      if (!split.on) { split.raf = 0; return; }
      var dt = split.lastT ? Math.min(0.05, Math.max(0.008, (now - split.lastT) / 1000)) : 0.016;
      split.lastT = now;
      if (split.flying) {
        var dampB = Math.exp(-BASIN_DRAG * dt);
        split.vx *= dampB;
        split.vy *= dampB;
        split.x += split.vx * dt;
        split.y += split.vy * dt;
        var vw = global.innerWidth;
        var vh = global.innerHeight;
        var top = titlebarBottom();
        var hit = 0;
        var hedge = '';
        var s2;
        if (split.x < 0) { s2 = -split.vx; if (s2 > hit) { hit = s2; hedge = 'left'; } split.x = 0; split.vx = -split.vx * BASIN_REST; }
        else if (split.x + split.w > vw) { s2 = split.vx; if (s2 > hit) { hit = s2; hedge = 'right'; } split.x = vw - split.w; split.vx = -split.vx * BASIN_REST; }
        if (split.y < top) { s2 = -split.vy; if (s2 > hit) { hit = s2; hedge = 'top'; } split.y = top; split.vy = -split.vy * BASIN_REST; }
        else if (split.y + split.h > vh) { s2 = split.vy; if (s2 > hit) { hit = s2; hedge = 'bottom'; } split.y = vh - split.h; split.vy = -split.vy * BASIN_REST; }
        if (hit > 120) {
          // free spin: the wall steals tangential motion and turns it into spin
          split.omega = clamp(split.omega + (Math.random() < 0.5 ? -1 : 1) * Math.min(9, hit / 420) * (0.6 + Math.random() * 0.9), -9, 9);
          playImpact(hedge, hit, 'basin');
          impactFx(hedge, Math.min(3200, hit * 0.75), { noCombo: true });
        }
        split.omega *= Math.exp(-BASIN_SPIN_DRAG * dt);
        split.rot += split.omega * dt;
        if (Math.abs(split.rot) > 100) split.rot = split.rot % (Math.PI * 2);
        placeBasin();
        if (Math.sqrt(split.vx * split.vx + split.vy * split.vy) < 26) split.flying = false;
      }
      checkMerge();
      split.raf = global.requestAnimationFrame(basinStep);
    }

    function basinVelocity(now) {
      var s = split.samples;
      if (s.length < 2) return { vx: 0, vy: 0 };
      var last = s[s.length - 1];
      if (now - last.t > 80) return { vx: 0, vy: 0 };
      var first = s[0];
      for (var i = s.length - 1; i >= 0; i--) {
        if (last.t - s[i].t <= 120) first = s[i];
        else break;
      }
      var dt = (last.t - first.t) / 1000;
      if (dt < 0.012) return { vx: 0, vy: 0 };
      return { vx: (last.x - first.x) / dt * 1.5, vy: (last.y - first.y) / dt * 1.5 };
    }

    function basinDown(ev) {
      if (!split.on) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      ensureAudio();
      split.flying = false;
      split.down = { x: ev.clientX, y: ev.clientY, bx: split.x, by: split.y, moved: false };
      split.samples = [{ t: performance.now(), x: ev.clientX, y: ev.clientY }];
      document.addEventListener('pointermove', basinMove, true);
      document.addEventListener('pointerup', basinUp, true);
      document.addEventListener('pointercancel', basinUp, true);
    }

    function basinMove(ev) {
      if (!split.down) return;
      ev.preventDefault();
      ev.stopPropagation();
      var dx = ev.clientX - split.down.x;
      var dy = ev.clientY - split.down.y;
      if (!split.down.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      split.down.moved = true;
      split.x = split.down.bx + dx;
      split.y = split.down.by + dy;
      split.samples.push({ t: performance.now(), x: ev.clientX, y: ev.clientY });
      if (split.samples.length > 12) split.samples.shift();
      split.rot += dx * 0.004;   // dragging a bowl makes it swing
      placeBasin();
      checkMerge();
    }

    function basinUp(ev) {
      document.removeEventListener('pointermove', basinMove, true);
      document.removeEventListener('pointerup', basinUp, true);
      document.removeEventListener('pointercancel', basinUp, true);
      var d = split.down;
      split.down = null;
      if (!d || !split.on) return;
      if (!d.moved) return;
      var v = basinVelocity(performance.now());
      if (Math.sqrt(v.vx * v.vx + v.vy * v.vy) > 260) {
        split.vx = v.vx;
        split.vy = v.vy;
        split.flying = true;
        split.lastT = 0;
        split.omega = clamp(split.omega + (Math.random() - 0.5) * 8, -9, 9);
        if (!split.raf) split.raf = global.requestAnimationFrame(basinStep);
      }
    }

    function flightStep(now) {
      if (!phys.flying) return;
      var dt = Math.min(0.05, Math.max(0.008, (now - phys.lastT) / 1000 || 0.016));
      phys.lastT = now;

      var damp = Math.exp(-AIR_DRAG * dt);
      phys.vx *= damp;
      phys.vy *= damp;
      var sp = Math.sqrt(phys.vx * phys.vx + phys.vy * phys.vy);
      if (sp > 0) {
        var dec = GROUND_DECEL * dt;
        var k = Math.max(0, sp - dec) / sp;
        phys.vx *= k;
        phys.vy *= k;
        sp = sp * k;
      }

      phys.x += phys.vx * dt;
      phys.y += phys.vy * dt;

      var bd = bounds(phys.w, phys.h);
      var impact = 0;
      var edge = '';
      var s;
      if (phys.x < bd.minX) { s = -phys.vx; if (s > impact) { impact = s; edge = 'left'; } phys.x = bd.minX; phys.vx = -phys.vx * REST; }
      else if (phys.x > bd.maxX) { s = phys.vx; if (s > impact) { impact = s; edge = 'right'; } phys.x = bd.maxX; phys.vx = -phys.vx * REST; }
      if (phys.y < bd.minY) { s = -phys.vy; if (s > impact) { impact = s; edge = 'top'; } phys.y = bd.minY; phys.vy = -phys.vy * REST; }
      else if (phys.y > bd.maxY) { s = phys.vy; if (s > impact) { impact = s; edge = 'bottom'; } phys.y = bd.maxY; phys.vy = -phys.vy * REST; }

      if (impact > 90) {
        if (!split.on && impact >= splitThreshold()) {
          // hard enough: the basin comes off her head and they part ways.
          // the break itself is the heavy one; every bounce after it is light
          doSplit(edge, impact);
          playImpact(edge, impact, 'break');
          impactFx(edge, impact);
        } else if (split.on) {
          playImpact(edge, impact, 'soft');   // whale with no basin: dull knock
          impactFx(edge, impact);
        } else {
          playImpact(edge, impact); // random steel-basin hit (or the heavy pipe take)
          impactFx(edge, impact);
        }
        phys.squash = Math.min(0.1, impact / 4200);
      }
      phys.squash *= 0.86;
      phys.lean = clamp(phys.vx * 0.0075, -13, 13) * (1 - Math.min(1, Math.abs(phys.vy) / 2400));

      applyPosition(phys.x, phys.y);

      sp = Math.sqrt(phys.vx * phys.vx + phys.vy * phys.vy);
      // Slow enough -> hand over to the widget-style snap (glide into the edge).
      if (sp < SNAP_SPEED) {
        var r = readRootPos();
        var target = snapTarget(r.left, r.top, r.width, r.height);
        if (target) {
          stopFlight(false);
          glideTo(target.x, target.y);
          return;
        }
      }
      if (sp < 34) { landFlight(); return; }
      phys.raf = global.requestAnimationFrame(flightStep);
    }

    function startFlight(vx, vy, w, h) {
      stopFlight(false);
      phys.w = w;
      phys.h = h;
      var r = readRootPos();
      phys.x = r.left;
      phys.y = r.top;
      phys.vx = vx;
      phys.vy = vy;
      phys.flying = true;
      phys.lastT = 0;
      phys.squash = 0;
      phys.lean = 0;
      try { root.style.transition = 'none'; } catch (e) {}
      if (root) root.classList.add('dsh-l2d-flying');
      phys.raf = global.requestAnimationFrame(flightStep);
    }

    function samplePush(t, x, y) {
      phys.samples.push({ t: t, x: x, y: y });
      while (phys.samples.length > 2 && t - phys.samples[0].t > 150) phys.samples.shift();
    }

    // Velocity of the *throw*: the tail of the gesture only, and only if the
    // pointer was still moving when it was released. Holding the pet at a spot
    // for a moment before letting go must not fling it away.
    function sampleVelocity(tNow) {
      var s = phys.samples;
      if (s.length < 2) return { vx: 0, vy: 0 };
      var last = s[s.length - 1];
      if (tNow - last.t > 60) return { vx: 0, vy: 0 };
      var first = s[0];
      for (var i = s.length - 1; i >= 0; i--) {
        if (last.t - s[i].t <= 110) first = s[i];
        else break;
      }
      var dt = (last.t - first.t) / 1000;
      if (dt < 0.012) return { vx: 0, vy: 0 };
      return { vx: (last.x - first.x) / dt, vy: (last.y - first.y) / dt };
    }

    /* ---------------------------------------------------- steel basin hits */

    function ensureAudio() {
      if (sfx.ctx || sfx.loading) return;
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      sfx.loading = true;
      try {
        sfx.ctx = new AC();
        sfx.gain = sfx.ctx.createGain();
        sfx.gain.gain.value = 0.9;
        sfx.gain.connect(sfx.ctx.destination);
      } catch (e) { sfx.ctx = null; sfx.loading = false; return; }
      var ctx = sfx.ctx;
      var pending = SFX_FILES.length + 2;
      var loaded = function () {
        pending--;
        if (pending > 0) return;
        sfx.ready = sfx.buffers.some(Boolean) || !!sfx.pipe;
        if (!sfx.ready) {
          // routes are registered by the host at start-up: a fresh install or a
          // host that has not restarted yet cannot serve them.
          if (sfxCbEl) sfxCbEl.title = '音效没加载到（新路由要重启一次 DSH 才注册）';
          if (global.console && console.warn) console.warn('[dsh-l2d-pet] sfx unavailable');
        }
      };
      var load = function (url, assign) {
        global.fetch(url, { cache: 'force-cache' })
          .then(function (r) { return r.arrayBuffer(); })
          .then(function (buf) {
            return new Promise(function (resolve) {
              try { ctx.decodeAudioData(buf, function (a) { assign(a); resolve(); }, function () { resolve(); }); }
              catch (e) { resolve(); }
            });
          })
          .catch(function () { /* ignore */ })
          .then(loaded);
      };
      SFX_FILES.forEach(function (name, i) {
        load(base + '/sfx/' + name, function (a) { sfx.buffers[i] = a; });
      });
      // the heavy one, only for very fast hits
      load(base + '/sfx/' + SFX_PIPE, function (a) { sfx.pipe = a; });
      // a dull knock for the whale when the basin is off her head
      load(base + '/sfx/' + SFX_SOFT, function (a) { sfx.soft = a; });
    }

    // Which wall was hit also places the sound: left/right hard-panned, top
    // pushed "farther" (duller + quieter), bottom pulled "closer" (brighter +
    // a touch louder). Same impact, four directions.
    function placeHit(edge) {
      if (edge === 'left') return { pan: -0.88, dist: 0 };
      if (edge === 'right') return { pan: 0.88, dist: 0 };
      if (edge === 'top') return { pan: (Math.random() - 0.5) * 0.26, dist: 1 };
      if (edge === 'bottom') return { pan: (Math.random() - 0.5) * 0.26, dist: -1 };
      return { pan: (Math.random() * 2 - 1) * 0.5, dist: 0 };
    }

    function playImpact(edge, speed, which) {
      if (!physOpt.sfxOn || !sfx.ctx) return;
      var usePipe = false;
      var fixed = false;
      var buffer;
      if (which === 'soft') {
        // whale with the basin off: always the same dull knock
        buffer = sfx.soft;
        if (!buffer) return;
        fixed = true;
      } else if (which === 'basin') {
        // the flying basin is steel: it always lands with the heavy pipe hit
        buffer = sfx.pipe;
        if (!buffer) return;
        usePipe = true;
        fixed = true;
      } else if (which === 'break') {
        // only the moment they come apart is the heavy steel-pipe landing
        buffer = sfx.pipe;
        if (!buffer) return;
        usePipe = true;
        fixed = true;
      } else {
        usePipe = speed >= PIPE_SPEED && !!sfx.pipe;
        if (usePipe) {
          buffer = sfx.pipe;
        } else {
          if (!sfx.buffers.length) return;
          var idx = sfx.last;
          for (var tries = 0; tries < 4 && (idx === sfx.last || !sfx.buffers[idx]); tries++) {
            idx = Math.floor(Math.random() * sfx.buffers.length);
          }
          buffer = sfx.buffers[idx];
          if (!buffer) return;
          sfx.last = idx;
        }
      }
      var place = placeHit(edge);
      var ctx = sfx.ctx;
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
      try {
        var src = ctx.createBufferSource();
        src.buffer = buffer;
        var hard = clamp(physOpt.hard, 0, 1);
        var vel = clamp(speed / 2600, 0.18, 1);
        // 硬度 = 抬高通 + 提播放速率：越硬越薄越短
        src.playbackRate.value = fixed
          ? 1
          : (usePipe ? 0.98 + Math.random() * 0.06 : 0.94 + Math.random() * 0.12) * (0.92 + 0.30 * hard);
        var g = ctx.createGain();
        // the pipe take is pre-levelled ~5dB hotter, so it gets a little less gain
        var gainBase = which === 'soft' ? 0.95 : (usePipe ? 0.72 : 0.8);
        var distGain = place.dist > 0 ? 0.7 : (place.dist < 0 ? 1.08 : 1);
        g.gain.value = vel * gainBase * distGain;
        var node = src;
        try {
          if (ctx.createBiquadFilter) {
            var hp = ctx.createBiquadFilter();
            hp.type = 'highpass';
            hp.frequency.value = usePipe ? (70 + 300 * hard) : (90 + 640 * hard);
            hp.Q.value = 0.7;
            node.connect(hp);
            node = hp;
            if (place.dist > 0) {
              // 上方 = 更远：再压一层低通，听上去"隔着东西"
              var lp = ctx.createBiquadFilter();
              lp.type = 'lowpass';
              lp.frequency.value = 1700 + 1100 * (1 - hard);
              lp.Q.value = 0.5;
              node.connect(lp);
              node = lp;
            }
          }
        } catch (e) { /* filters are optional */ }
        node.connect(g);
        var panner = null;
        if (ctx.createStereoPanner) {
          panner = ctx.createStereoPanner();
          panner.pan.value = clamp(place.pan, -1, 1);
          g.connect(panner);
          panner.connect(sfx.gain);
        } else {
          g.connect(sfx.gain);
        }
        src.start(0);
        sfx.plays++;
        if (usePipe) sfx.pipePlays++;
      } catch (e) { /* ignore */ }
    }

    // The sprite is invisible in Live2D form but still owns every pointer event
    // (the widget hit-tests against it). Its own clip-path is the silhouette of
    // the *sprite*, stretched into a taller box — that leaves transparent
    // corners that swallow clicks. Replace it with the silhouette actually
    // rendered by the model, so only the character itself is clickable.
    function restoreHitClip() {
      if (savedClip === null) return;
      try {
        sprite.style.clipPath = savedClip;
        sprite.style.webkitClipPath = savedClip;
      } catch (e) {}
      savedClip = null;
    }

    function commitHitClip(rows) {
      if (!engine || skin !== 'live2d') return;
      if (savedClip === null) savedClip = sprite.style.clipPath || '';
      var poly = rowsToPolygon(rows, 2.0, 2.4);
      if (!poly) return; // keep the widget's own clip rather than making it worse
      try {
        sprite.style.clipPath = poly;
        sprite.style.webkitClipPath = poly;
      } catch (e) {}
    }

    // Union a few samples ~300ms apart: the idle breathing and gaze drift move
    // the silhouette by a few pixels, and the clip must not lag behind it.
    function sampleHitClip(left, accum) {
      if (!engine || skin !== 'live2d') return;
      var rows = null;
      try { rows = engine.hitRows(); } catch (e) { rows = null; }
      accum = unionRows(accum, rows);
      if (left > 1) {
        global.setTimeout(function () { sampleHitClip(left - 1, accum); }, 300);
        return;
      }
      commitHitClip(accum);
    }

    function scheduleHitClip(delay) {
      if (clipTimer) global.clearTimeout(clipTimer);
      clipTimer = global.setTimeout(function () {
        clipTimer = 0;
        if (skin === 'live2d') sampleHitClip(3, null);
        else restoreHitClip();
      }, typeof delay === 'number' ? delay : 160);
    }

    function applySkin(next, silent) {
      if (next !== 'live2d' && split.on) doMerge();
      var prev = skin;
      skin = next;
      state.skin = next;
      writeJson(LS_SKIN, { skin: next });
      if (root && root.classList) {
        if (next === 'live2d') root.classList.add('dsh-l2d-skin');
        else root.classList.remove('dsh-l2d-skin');
      } else {
        // no widget root to carry the class: hide the sprite in place instead
        sprite.style.opacity = next === 'live2d' ? '0' : '';
      }
      if (engine) {
        engine.setPaused(next !== 'live2d');
        if (next === 'live2d') {
          engine.layout();
          if (!silent && prev !== 'live2d') engine.poke(pokeHost);
        } else {
          stopFlight(false); // a flight belongs to the Live2D form
        }
      }
      syncMirror();
      scheduleHitClip(next === 'live2d' ? 260 : 0);
      updateButton();
    }

    var skinBtn = null;
    function updateButton() {
      if (!skinBtn) return;
      skinBtn.textContent = skin === 'live2d' ? '切成贴图' : '切成 Live2D';
      skinBtn.title = skin === 'live2d'
        ? '当前是 Live2D 形态，点一下换回原来的贴图小鲸鱼'
        : '当前是贴图形态，点一下换成 Live2D 小鲸鱼';
    }

    // The toggle lives in the whale widget's own menu, right under 角色.
    function attachMenuRow() {
      if (skinBtn && skinBtn.isConnected) return true;
      var menu = document.querySelector('.dshwv-menu');
      if (!menu) return false;
      var row = el('div', null, { class: 'dshwv-menu-row' });
      var label = el('span', null, { text: '形态' });
      var btn = el('button', {
        flex: '1', fontFamily: 'inherit', cursor: 'pointer'
      }, { type: 'button', class: 'dshwv-roleimport' });
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        applySkin(skin === 'live2d' ? 'sprite' : 'live2d');
      });
      skinBtn = btn;
      row.appendChild(label);
      row.appendChild(btn);
      // sit right under 角色 when we can find that row, otherwise before the
      // first separator (never after the version label at the bottom).
      var roleRow = null;
      try {
        var roleBtnEl = menu.querySelector('.dshwv-rolebtn');
        if (roleBtnEl && roleBtnEl.closest) roleRow = roleBtnEl.closest('.dshwv-menu-row');
      } catch (e) { roleRow = null; }
      if (roleRow && roleRow.parentNode === menu) {
        menu.insertBefore(row, roleRow.nextSibling);
      } else {
        var sep = menu.querySelector('.dshwv-menu-sep');
        if (sep && sep.parentNode === menu) menu.insertBefore(row, sep);
        else menu.appendChild(row);
      }
      var rows = buildPhysRows();
      var anchor = row;
      for (var ri = 0; ri < rows.length; ri++) {
        menu.insertBefore(rows[ri], anchor.nextSibling);
        anchor = rows[ri];
      }
      updateButton();
      return true;
    }

    function menuCheck(label, checked, title, onChange) {
      var row = el('div', null, { class: 'dshwv-menu-row' });
      row.appendChild(el('span', null, { text: label }));
      var cb = el('input', null, { type: 'checkbox', class: 'dshwv-check' });
      cb.checked = !!checked;
      if (title) cb.title = title;
      cb.addEventListener('change', function (ev) {
        ev.stopPropagation();
        onChange(!!cb.checked);
      });
      row.appendChild(cb);
      return { row: row, input: cb };
    }

    function menuSlider(label, min, max, step, value, fmt, onInput) {
      var row = el('div', null, { class: 'dshwv-menu-row' });
      row.appendChild(el('span', null, { text: label }));
      var input = el('input', { flex: '1', minWidth: '0' }, {
        type: 'range', class: 'dshwv-range',
        min: String(min), max: String(max), step: String(step)
      });
      input.value = String(value);
      var out = el('span', {
        minWidth: '34px', textAlign: 'right', fontSize: '11px', opacity: '0.85'
      }, { text: fmt(value) });
      input.addEventListener('input', function (ev) {
        ev.stopPropagation();
        var v = parseFloat(input.value);
        out.textContent = fmt(v);
        onInput(v);
      });
      row.appendChild(input);
      row.appendChild(out);
      return { row: row, input: input, out: out };
    }

    // 惯性 / 撞音 / 抖动 / 幅度 / 阈值 / 硬度 —— all in the widget's own menu.
    function buildPhysRows() {
      var rows = [];

      var r1 = el('div', null, { class: 'dshwv-menu-row' });
      r1.appendChild(el('span', null, { text: '惯性' }));
      var inertiaCb = el('input', null, { type: 'checkbox', class: 'dshwv-check' });
      inertiaCb.checked = !!physOpt.inertia;
      inertiaCb.title = '关掉后不再甩出去：松手就停在原地（位置仍按吸附区判断）';
      inertiaCb.addEventListener('change', function (ev) {
        ev.stopPropagation();
        physOpt.inertia = !!inertiaCb.checked;
        writeJson(LS_PHYS, { inertia: physOpt.inertia });
        if (!physOpt.inertia) stopFlight(false);
      });
      r1.appendChild(inertiaCb);
      r1.appendChild(el('span', null, { text: '撞音' }));
      var sfxCb = el('input', null, { type: 'checkbox', class: 'dshwv-check' });
      sfxCb.checked = !!physOpt.sfxOn;
      sfxCb.title = '撞到窗口边缘时随机播放钢盆撞击声';
      sfxCb.addEventListener('change', function (ev) {
        ev.stopPropagation();
        physOpt.sfxOn = !!sfxCb.checked;
        writeJson(LS_PHYS, { sfxOn: physOpt.sfxOn });
        if (physOpt.sfxOn) ensureAudio();
      });
      sfxCbEl = sfxCb;
      r1.appendChild(sfxCb);
      rows.push(r1);

      var shake = menuCheck('抖动', physOpt.shake, '撞击时整个界面被震一下（关掉只保留冲击环和火花）', function (on) {
        physOpt.shake = on;
        writeJson(LS_PHYS, { shake: on });
        if (!on) {
          fx.shakeAmp = 0;
          fx.petDx = 0;
          fx.petDy = 0;
          composeCanvasTransform();
        }
      });
      rows.push(shake.row);

      var amp = menuSlider('幅度', 0.2, 1.6, 0.1, physOpt.amp, function (v) { return v.toFixed(1) + '×'; }, function (v) {
        physOpt.amp = v;
        writeJson(LS_PHYS, { amp: v });
      });
      amp.input.title = '抖动幅度倍率（0.2× 几乎只是颤一下，1.6× 很夸张）';
      rows.push(amp.row);

      var thr = menuSlider('阈值', 200, 1600, 50, physOpt.thr, function (v) { return Math.round(v) + ''; }, function (v) {
        physOpt.thr = v;
        writeJson(LS_PHYS, { thr: v });
      });
      thr.input.title = '多快的撞击才开始抖/炸火花（px/s）';
      rows.push(thr.row);

      var hard = menuSlider('硬度', 0, 1, 0.05, physOpt.hard, function (v) { return v.toFixed(2); }, function (v) {
        physOpt.hard = v;
        writeJson(LS_PHYS, { hard: v });
      });
      hard.input.title = '钢盆音硬度：越高越薄越脆（抬高通 + 提播放速率）';
      rows.push(hard.row);

      var sp = menuSlider('分离', 1200, 8000, 200, physOpt.splitThr, function (v) { return v >= SPLIT_OFF ? '关' : Math.round(v) + ''; }, function (v) {
        physOpt.splitThr = v;
        writeJson(LS_PHYS, { splitThr: v });
      });
      sp.input.title = '撞多快钢盆会甩飞出去（拉到最右 = 永远不分离）';
      rows.push(sp.row);

      return rows;
    }

    // A click on the sprite is already owned by the widget (bubbles, drag).
    // Listen passively so the Live2D can react to the same click, and so a
    // throw can be measured and then continued by our own physics.
    //
    // NOTE: these must live on `document` in the capture phase, not on the
    // sprite. The widget's own pointerdown handler runs on document capture and
    // calls `stopPropagation()` for whale hits, so a listener on the sprite
    // never sees the event at all.
    var down = null;

    function hitsSprite(ev) {
      try {
        return !!ev && (ev.target === sprite || sprite.contains(ev.target));
      } catch (e) { return false; }
    }

    // The widget clamps the box to the viewport, so the character can never get
    // closer than its own 34% bubble margin to the left edge — that is the
    // "invisible wall". Re-apply the position with our own bounds (character
    // rect against the viewport) right after the widget wrote its value.
    function onDragMove(ev) {
      if (!down) return;
      samplePush(performance.now(), ev.clientX, ev.clientY);
      if (Math.abs(ev.clientX - down.x) + Math.abs(ev.clientY - down.y) > 5) down.moved = true;
      if (skin !== 'live2d' || !engine) return;
      var bd = bounds(down.w, down.h);
      var x = clamp(down.rx + (ev.clientX - down.x), bd.minX, bd.maxX);
      var y = clamp(down.ry + (ev.clientY - down.y), bd.minY, bd.maxY);
      applyPosition(x, y);
    }

    function detachDragListeners() {
      document.removeEventListener('pointermove', onDragMove, true);
      document.removeEventListener('pointerup', onDragUp, true);
      document.removeEventListener('pointercancel', onDragCancel, true);
    }

    function onDragCancel() {
      detachDragListeners();
      down = null;
    }

    // The release can happen anywhere on the page. The widget's release handler
    // is a document capture listener registered before ours, so ours runs right
    // after it — same task, nothing painted in between, which is what lets the
    // throw undo the snap it just applied.
    function onDragUp(ev) {
      detachDragListeners();
      var d = down;
      down = null;
      if (!d) return;
      if (skin !== 'live2d' || !engine) return;
      if (!d.moved) {
        engine.poke(null);
        return;
      }
      var v = sampleVelocity(performance.now());
      var speed = Math.sqrt(v.vx * v.vx + v.vy * v.vy);
      // Undo the snap the widget just applied (same task, so it is never
      // painted) and keep the point the pointer let go at.
      var bd = bounds(d.w, d.h);
      var x0 = clamp(d.rx + (ev.clientX - d.x), bd.minX, bd.maxX);
      var y0 = clamp(d.ry + (ev.clientY - d.y), bd.minY, bd.maxY);
      try { root.style.transition = 'none'; } catch (e) {}
      applyPosition(x0, y0);
      // Fast release + inertia on -> throw. Otherwise settle right here, with
      // our own zone math (the widget's uses a flipped centre we no longer flip).
      if (physOpt.inertia && speed >= THROW_MIN) {
        startFlight(v.vx, v.vy, d.w, d.h);
        return;
      }
      finishRelease(x0, y0, d.w, d.h);
    }

    document.addEventListener('pointerdown', function (ev) {
      if (skin !== 'live2d' || !engine) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      if (!hitsSprite(ev)) return;
      ensureAudio(); // first gesture unlocks WebAudio
      stopFlight(false); // catching a pet mid-flight stops it
      var r = readRootPos();
      down = {
        x: ev.clientX, y: ev.clientY, moved: false,
        rx: r.left, ry: r.top,
        w: r.width, h: r.height
      };
      phys.samples = [];
      samplePush(performance.now(), ev.clientX, ev.clientY);
      document.addEventListener('pointermove', onDragMove, true);
      document.addEventListener('pointerup', onDragUp, true);
      document.addEventListener('pointercancel', onDragCancel, true);
    }, true);



    root = root || (sprite.closest ? sprite.closest('.dshwv-root') : null);

    // Nothing to mirror any more (the CSS neutralises the flip), but the class
    // still toggles and the hit polygon is built from the rendered frame, so a
    // cheap refresh keeps things honest after a flip.
    if (root && global.MutationObserver) {
      try {
        new global.MutationObserver(function () { scheduleHitClip(200); })
          .observe(root, { attributes: true, attributeFilter: ['class'] });
      } catch (e) {}
    }

    // On resize the widget re-settles from its own stored anchor, which is stale
    // once physics has moved the pet. Put our position back afterwards.
    global.addEventListener('resize', function () {
      if (skin !== 'live2d') return;
      global.setTimeout(function () {
        if (skin !== 'live2d' || phys.flying) { scheduleHitClip(240); return; }
        var r = readRootPos();
        var bd = bounds(r.width, r.height);
        var x = clamp(r.left, bd.minX, bd.maxX);
        var y = clamp(r.top, bd.minY, bd.maxY);
        if (Math.abs(x - r.left) > 0.5 || Math.abs(y - r.top) > 0.5) {
          try { root.style.transition = 'none'; } catch (e) {}
          applyPosition(x, y);
          global.setTimeout(function () { try { root.style.transition = ''; } catch (e) {} }, 60);
        }
        scheduleHitClip(240);
      }, 280);
    });

    return createEngine(canvas, {
      modelUrl: modelUrl,
      onLayout: function () { scheduleHitClip(200); }
    })
      .then(function (e) {
        engine = e;
        ensureAudio(); // decode eagerly; the context is resumed on the first gesture
        // restore our own position (the widget restores a box-flush one, which
        // loses the ability to hug the left edge)
        try {
          var savedPos = readJson(LS_POS, {});
          if (state.skin === 'live2d' && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
            var pr = readRootPos();
            var pbd = bounds(pr.width, pr.height);
            try { root.style.transition = 'none'; } catch (e) {}
            applyPosition(clamp(savedPos.left, pbd.minX, pbd.maxX), clamp(savedPos.top, pbd.minY, pbd.maxY));
            global.setTimeout(function () { try { root.style.transition = ''; } catch (e) {} }, 80);
          }
        } catch (e) {}
        var petState = readJson(LS_PET, {});
        engine.setBasin(true);   // she always starts with it; only a split takes it off
        applySkin(state.skin, true);
        attachMenuRow();
        var tries = 0;
        var t = global.setInterval(function () {
          tries++;
          if (attachMenuRow() || tries > 40) global.clearInterval(t);
        }, 500);
        global.__DSH_L2D_PET__.current = {
          mode: 'attached', engine: engine, layer: layer, sprite: sprite,
          get skin() { return skin; }, setSkin: applySkin,
          phys: phys, sfx: sfx, physOpt: physOpt, fx: fx, impactFx: impactFx, doShake: doShake,
          split: split, doSplit: doSplit, doMerge: doMerge, playImpact: playImpact,
          get down() { return down; }, debugThrow: startFlight
        };
        return { mode: 'attached', engine: engine, setSkin: applySkin };
      })
      .catch(function (err) {
        // keep the sprite: a broken model must never blank the pet
        try { if (layer.parentNode) layer.parentNode.removeChild(layer); } catch (e) {}
        throw err;
      });
  }

  /* ------------------------------------------------------------------- mount */

  function mount(opts) {
    opts = opts || {};
    var base = (opts.base || '').replace(/\/+$/, '');
    var modelUrl = opts.modelUrl || (base + '/model/whale.model3.json');
    var vendor = opts.vendor || {
      pixi: base + '/vendor/pixi.min.js',
      core: base + '/vendor/live2dcubismcore.min.js',
      live2d: base + '/vendor/pixi-live2d-display.cubism4.min.js'
    };

    // Start the vendor download immediately: it runs in parallel with waiting
    // for the page (composer) and for the balance widget.
    var scripts = loadScript(vendor.pixi)
      .then(function () { return loadScript(vendor.core); })
      .then(function () { return loadScript(vendor.live2d); });
    scripts.catch(function () { /* handled where it is actually awaited */ });

    return waitFor(function () { return isChatPage() ? true : null; }, 8000)
      .then(function (onChat) {
        if (!onChat) return null;
        return waitFor(function () {
          return document.querySelector('.dshwv-root .dshwv-img') || null;
        }, 5000).then(function (sprite) {
          return scripts.then(function () {
            if (sprite) return mountAttached(sprite, base, opts, modelUrl);
            return mountStandalone(base, opts, modelUrl);
          }).then(function (result) {
            if (result && result.mode === 'standalone') watchLateAttach(result, base, opts, modelUrl);
            return result;
          });
        });
      })
      .catch(function (err) {
        if (global.console && console.warn) {
          console.warn('[dsh-l2d-pet]', err && err.message ? err.message : err);
        }
        throw err;
      });
  }

  // If the balance widget shows up after we already went standalone, swap over
  // instead of leaving two pets in the corner.
  function watchLateAttach(standalone, base, opts, modelUrl) {
    var tries = 0;
    var timer = global.setInterval(function () {
      tries++;
      if (tries > 40 || standalone.dead) { global.clearInterval(timer); return; }
      var img = null;
      try { img = document.querySelector('.dshwv-root .dshwv-img'); } catch (e) {}
      if (!img) return;
      global.clearInterval(timer);
      try { standalone.teardown(); } catch (e) {}
      mountAttached(img, base, opts, modelUrl).catch(function () {});
    }, 1000);
  }

  global.__DSH_L2D_PET__ = { version: VERSION, mount: mount, current: null };
})(window);
