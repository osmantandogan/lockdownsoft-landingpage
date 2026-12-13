// klasik theme: colour scheme toggle, drifting shapes, contact form.
// Every visible string comes from the page (data attributes and rendered
// message elements), never from this file.
(function () {
  'use strict';

  var root = document.documentElement;
  var STORE_KEY = 'klasik-scheme';
  var lightQuery = window.matchMedia('(prefers-color-scheme: light)');
  var motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ---- Colour scheme ----

  function activeScheme() {
    var chosen = root.getAttribute('data-scheme');
    if (chosen === 'dark' || chosen === 'light') return chosen;
    var forced = root.getAttribute('data-default-scheme');
    if (forced === 'dark' || forced === 'light') return forced;
    return lightQuery.matches ? 'light' : 'dark';
  }

  var schemeListeners = [];
  function schemeChanged() {
    var scheme = activeScheme();
    root.setAttribute('data-active-scheme', scheme);
    for (var i = 0; i < schemeListeners.length; i++) schemeListeners[i](scheme);
  }

  function setupToggle() {
    var button = document.querySelector('.scheme-toggle');
    if (!button) return;
    function label(scheme) {
      button.setAttribute('aria-label', button.getAttribute(scheme === 'dark' ? 'data-label-light' : 'data-label-dark'));
    }
    schemeListeners.push(label);
    button.hidden = false;
    button.addEventListener('click', function () {
      var next = activeScheme() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-scheme', next);
      try { localStorage.setItem(STORE_KEY, next); } catch (e) { /* private mode */ }
      schemeChanged();
    });
  }

  lightQuery.addEventListener('change', schemeChanged);

  // ---- Drifting shapes ----

  function setupField() {
    var canvas = document.querySelector('canvas.field');
    if (!canvas || !canvas.getContext) return;
    var ctx = canvas.getContext('2d');
    var W = 0, H = 0, dpr = 1;
    var shapes = [];
    var pointer = { x: -9999, y: -9999, active: false };
    var glow = { x: -9999, y: -9999, a: 0 };
    var ink = '236,235,231';
    var inkScale = 1;
    var running = false;
    var REPEL = 220;
    var LINK = 230;
    // Text the shapes must not cross: they fade out as they approach it.
    var PROTECT = '.topbar .logo, .tools, .status, h1, .subtitle, .mail, .locations, .footer p, .login-link';
    var FADE = 72;   // set per viewport in resize()
    var zones = [];
    var narrow = 1;
    var FLOOR = 0;   // how much of a shape survives over text

    function measureZones() {
      zones = [];
      var els = document.querySelectorAll(PROTECT);
      for (var i = 0; i < els.length; i++) {
        var r = els[i].getBoundingClientRect();
        if (r.width > 0 && r.height > 0) zones.push(r);
      }
    }

    // 0 over protected text, rising to 1 at FADE px away from it.
    function clearance(x, y, radius) {
      var f = 1;
      for (var i = 0; i < zones.length; i++) {
        var z = zones[i];
        var dx = Math.max(z.left - x, 0, x - z.right);
        var dy = Math.max(z.top - y, 0, y - z.bottom);
        var d = Math.sqrt(dx * dx + dy * dy) - radius;
        if (d < FADE) f = Math.min(f, Math.max(0, d / FADE));
      }
      return FLOOR + (1 - FLOOR) * f * f * (3 - 2 * f);
    }

    function readInk() {
      var m = getComputedStyle(document.body).color.match(/\d+(\.\d+)?/g);
      if (m && m.length >= 3) ink = m[0] + ',' + m[1] + ',' + m[2];
      inkScale = activeScheme() === 'light' ? 1.25 : 1;
    }

    function rand(a, b) { return a + Math.random() * (b - a); }

    function makeShape() {
      return {
        x: rand(0, W), y: rand(0, H),
        vx: rand(-.25, .25), vy: rand(-.25, .25),
        size: rand(18, 58),
        base: rand(.07, .15), alpha: 0,
        rot: rand(0, Math.PI * 2), spin: rand(-.0025, .0025),
        type: Math.floor(rand(0, 3)),
        width: rand(.8, 1.5)
      };
    }

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      narrow = W < 720 ? .7 : 1;
      // On phones the text spans the whole width: shapes only dim over it.
      FADE = W < 720 ? 32 : 72;
      FLOOR = W < 720 ? .3 : 0;
      measureZones();
      var want = Math.max(10, Math.min(28, Math.round(W * H / 46000)));
      while (shapes.length < want) shapes.push(makeShape());
      shapes.length = want;
      for (var i = 0; i < shapes.length; i++) {
        if (shapes[i].alpha === 0) shapes[i].alpha = shapes[i].base;
      }
    }

    function step(s) {
      s.x += s.vx; s.y += s.vy; s.rot += s.spin;
      if (s.x < -s.size) s.x = W + s.size;
      if (s.x > W + s.size) s.x = -s.size;
      if (s.y < -s.size) s.y = H + s.size;
      if (s.y > H + s.size) s.y = -s.size;
      var dx = s.x - pointer.x, dy = s.y - pointer.y;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d < REPEL && d > 0) {
        var k = 1 - d / REPEL;
        s.vx += dx / d * k * .05;
        s.vy += dy / d * k * .05;
        s.alpha = s.base + .2 * k;
      } else {
        s.alpha += (s.base - s.alpha) * .02;
      }
      // Ease back towards a slow drift so shapes never stall or race.
      s.vx *= .992; s.vy *= .992;
      var v = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
      if (v < .06) { s.vx += rand(-.02, .02); s.vy += rand(-.02, .02); }
    }

    function drawShape(s) {
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.rot);
      ctx.strokeStyle = 'rgba(' + ink + ',' + Math.min(1, s.alpha * inkScale * narrow * s.clear) + ')';
      ctx.lineWidth = s.width;
      var h = s.size / 2;
      ctx.beginPath();
      if (s.type === 0) {
        var r = h * .22;
        ctx.moveTo(-h + r, -h);
        ctx.arcTo(h, -h, h, h, r);
        ctx.arcTo(h, h, -h, h, r);
        ctx.arcTo(-h, h, -h, -h, r);
        ctx.arcTo(-h, -h, h, -h, r);
        ctx.closePath();
      } else if (s.type === 1) {
        ctx.moveTo(0, -h);
        ctx.lineTo(h * .866, h * .5);
        ctx.lineTo(-h * .866, h * .5);
        ctx.closePath();
      } else {
        ctx.arc(0, 0, h, 0, Math.PI * 2);
      }
      ctx.stroke();
      ctx.restore();
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      // Soft light under the pointer.
      glow.a += ((pointer.active ? 1 : 0) - glow.a) * .06;
      if (glow.a > .01) {
        glow.x += (pointer.x - glow.x) * .12;
        glow.y += (pointer.y - glow.y) * .12;
        var g = ctx.createRadialGradient(glow.x, glow.y, 0, glow.x, glow.y, 340);
        g.addColorStop(0, 'rgba(' + ink + ',' + (.07 * glow.a * inkScale) + ')');
        g.addColorStop(1, 'rgba(' + ink + ',0)');
        ctx.fillStyle = g;
        ctx.fillRect(glow.x - 340, glow.y - 340, 680, 680);
      }
      for (var i = 0; i < shapes.length; i++) {
        shapes[i].clear = clearance(shapes[i].x, shapes[i].y, shapes[i].size / 2);
        if (shapes[i].clear > 0.01) drawShape(shapes[i]);
      }
      ctx.lineWidth = .8;
      for (var a = 0; a < shapes.length; a++) {
        for (var b = a + 1; b < shapes.length; b++) {
          var dx = shapes[a].x - shapes[b].x, dy = shapes[a].y - shapes[b].y;
          var d = Math.sqrt(dx * dx + dy * dy);
          var lineClear = Math.min(shapes[a].clear, shapes[b].clear,
            clearance((shapes[a].x + shapes[b].x) / 2, (shapes[a].y + shapes[b].y) / 2, 0));
          if (d < LINK && lineClear > 0.01) {
            ctx.strokeStyle = 'rgba(' + ink + ',' + (.06 * (1 - d / LINK) * inkScale * narrow * lineClear) + ')';
            ctx.beginPath();
            ctx.moveTo(shapes[a].x, shapes[a].y);
            ctx.lineTo(shapes[b].x, shapes[b].y);
            ctx.stroke();
          }
        }
      }
    }

    function frame() {
      if (!running) return;
      for (var i = 0; i < shapes.length; i++) step(shapes[i]);
      draw();
      requestAnimationFrame(frame);
    }

    function start() {
      if (motionQuery.matches) { running = false; draw(); return; }
      if (!running) { running = true; requestAnimationFrame(frame); }
    }

    function movePointer(x, y) {
      if (!pointer.active) { glow.x = x; glow.y = y; }
      pointer.x = x; pointer.y = y; pointer.active = true;
    }
    function leavePointer() { pointer.x = -9999; pointer.y = -9999; pointer.active = false; }

    window.addEventListener('pointermove', function (e) { movePointer(e.clientX, e.clientY); }, { passive: true });
    document.addEventListener('pointerleave', leavePointer);
    window.addEventListener('blur', leavePointer);
    window.addEventListener('pointerup', function (e) { if (e.pointerType !== 'mouse') leavePointer(); });
    window.addEventListener('resize', function () { resize(); if (!running) draw(); });
    // Text moves under the fixed canvas when the page scrolls or fonts swap.
    window.addEventListener('scroll', function () { measureZones(); if (!running) draw(); }, { passive: true });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { measureZones(); if (!running) draw(); });
    motionQuery.addEventListener('change', start);
    schemeListeners.push(function () { readInk(); if (!running) draw(); });

    readInk();
    resize();
    start();
  }

  // ---- Contact form ----

  function setupForm() {
    var section = document.querySelector('.contact');
    var form = section && section.querySelector('form');
    if (!form || !window.fetch || !window.URLSearchParams) return;
    var status = form.querySelector('.form-status');
    var button = form.querySelector('button[type="submit"]');
    var sent = section.querySelector('.sent');
    var again = section.querySelector('.again');
    var idleLabel = button.textContent;
    var busy = false;

    // Collect the rendered messages, then let JS own the live region.
    var messages = {};
    var spans = status.querySelectorAll('[data-msg]');
    for (var i = 0; i < spans.length; i++) messages[spans[i].getAttribute('data-msg')] = spans[i].textContent;
    var initial = section.getAttribute('data-flash') || '';
    status.textContent = messages[initial] || '';

    function setState(state) {
      section.setAttribute('data-flash', state);
      status.textContent = messages[state] || '';
      if (state === 'sent') sent.focus();
    }

    function setBusy(on) {
      busy = on;
      button.setAttribute('aria-disabled', on ? 'true' : 'false');
      button.textContent = on ? button.getAttribute('data-sending') : idleLabel;
    }

    function fieldValid(el) {
      var v = el.value.trim();
      if (v === '') return false;
      if (el.type === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
      return true;
    }

    function validate() {
      var fields = form.querySelectorAll('[required]');
      var first = null;
      for (var j = 0; j < fields.length; j++) {
        var ok = fieldValid(fields[j]);
        if (ok) fields[j].removeAttribute('aria-invalid');
        else { fields[j].setAttribute('aria-invalid', 'true'); first = first || fields[j]; }
      }
      if (first) first.focus();
      return first === null;
    }

    form.addEventListener('input', function (e) {
      if (e.target.getAttribute('aria-invalid') === 'true' && fieldValid(e.target)) {
        e.target.removeAttribute('aria-invalid');
      }
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      if (!validate()) { setState('error_invalid'); return; }
      setState('');
      setBusy(true);
      fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams(new FormData(form)),
        credentials: 'same-origin'
      }).then(function (res) {
        return res.json().then(function (data) { return data; }, function () { return null; });
      }).then(function (data) {
        setBusy(false);
        resetTurnstile();
        if (data && data.ok === true) {
          form.reset();
          setState('sent');
        } else {
          var key = data && typeof data.error === 'string' ? 'error_' + data.error : '';
          setState(messages[key] ? key : 'error_network');
        }
      }, function () {
        setBusy(false);
        resetTurnstile();
        setState('error_network');
      });
    });

    if (again) {
      again.addEventListener('click', function (e) {
        e.preventDefault();
        if (window.history.replaceState && /[?&]sent=1/.test(location.search)) {
          window.history.replaceState(null, '', location.pathname);
        }
        setState('');
        var name = form.querySelector('[name="name"]');
        if (name) name.focus();
      });
    }
  }

  // ---- Turnstile (only present when a site key is configured) ----

  var turnstileId = null;

  function renderTurnstile() {
    var el = document.querySelector('.cf-turnstile');
    if (!el || !window.turnstile) return;
    if (turnstileId !== null) window.turnstile.remove(turnstileId);
    turnstileId = window.turnstile.render(el, {
      sitekey: el.getAttribute('data-sitekey'),
      language: el.getAttribute('data-language') || 'auto',
      size: 'flexible',
      appearance: 'interaction-only',
      theme: activeScheme()
    });
  }

  function resetTurnstile() {
    if (turnstileId !== null && window.turnstile) window.turnstile.reset(turnstileId);
  }

  function setupTurnstile() {
    if (!document.querySelector('.cf-turnstile')) return;
    if (window.turnstile) renderTurnstile();
    else window.klasikTurnstileReady = renderTurnstile;
    schemeListeners.push(function () { if (turnstileId !== null) renderTurnstile(); });
  }

  setupToggle();
  setupField();
  setupForm();
  setupTurnstile();
  schemeChanged();
}());
