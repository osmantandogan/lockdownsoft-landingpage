/* geri-sayim: scheme toggle, countdown, contact form. No visible strings
   live here; they come from data attributes rendered by the templates. */
(function () {
  'use strict';

  var root = document.documentElement;
  var STORE_KEY = 'gate-scheme';

  /* ---- Scheme ------------------------------------------------------- */

  function storedScheme() {
    try {
      var s = localStorage.getItem(STORE_KEY);
      return s === 'dark' || s === 'light' ? s : null;
    } catch (e) {
      return null;
    }
  }

  function setupScheme() {
    var buttons = document.querySelectorAll('[data-scheme-toggle]');
    function label() {
      var dark = root.getAttribute('data-theme') === 'dark';
      for (var i = 0; i < buttons.length; i++) {
        var b = buttons[i];
        var text = dark ? b.getAttribute('data-to-light') : b.getAttribute('data-to-dark');
        b.setAttribute('aria-label', text);
        b.setAttribute('title', text);
      }
    }
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].hidden = false;
      buttons[i].addEventListener('click', function () {
        var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        try { localStorage.setItem(STORE_KEY, next); } catch (e) { /* private mode */ }
        label();
      });
    }
    label();
    // Follow the system only while nothing was chosen and nothing is forced.
    var forced = root.getAttribute('data-scheme');
    if (window.matchMedia && forced !== 'dark' && forced !== 'light') {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () {
        if (storedScheme() !== null) return;
        root.setAttribute('data-theme', mq.matches ? 'dark' : 'light');
        label();
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  }

  /* ---- Countdown ---------------------------------------------------- */

  // launch-parse-start
  // A launch date counts only as a full ISO 8601 timestamp with an explicit
  // Z or +HH:MM offset; anything else means "no date" and the page says
  // "soon". The same regex is in the boot scripts of page.html and
  // login.html: keep the three identical (test/model-theme.test.js checks).
  var LAUNCH_FORMAT = /*launch-format*/ /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
  function parseLaunch(s) {
    return typeof s === 'string' && LAUNCH_FORMAT.test(s) ? Date.parse(s) : NaN;
  }
  // launch-parse-end

  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }

  /* Hero figures. The bundled serif has no tabular figures, so the layout
     comes from the font's own ink metrics (canvas measureText; it ignores
     font-variant-numeric, which is why the CSS sets none for the figures).
     The gap to the label is the number's CSS margin, so it is measured from
     the ink edge.
     - Single row (wide screens): hours, minutes and seconds get a box as
       wide as the ink of their widest possible value and are right-aligned
       in it by ink, so labels never move and slack sits in the gutter before
       the unit. Days, on the left margin, are hung by ink (their box is the
       current value's ink) and reflow at most once a day.
     - Two columns (NARROW): every unit is hung by ink from the start of its
       grid column, so the left ink edges of both columns stay fixed; a label
       may move a few px when its own number's ink width changes. */
  var NARROW = window.matchMedia ? window.matchMedia('(max-width: 860px)') : { matches: false };
  var RANGE = { hours: 24, minutes: 60, seconds: 60 };
  var metrics = {};
  var measureCtx = null;

  function ink(family, text) {
    var key = family + '|' + text;
    if (!metrics[key]) {
      if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
      measureCtx.font = '400 100px ' + family;
      var m = measureCtx.measureText(text);
      metrics[key] = { left: -m.actualBoundingBoxLeft / 100, right: m.actualBoundingBoxRight / 100 };
    }
    return metrics[key];
  }

  function widest(family, unit) {
    var key = family + '|widest|' + unit;
    if (metrics[key] === undefined) {
      var w = 0;
      for (var v = 0; v < RANGE[unit]; v++) {
        var k = ink(family, pad(v));
        w = Math.max(w, k.right - k.left);
      }
      metrics[key] = w;
    }
    return metrics[key];
  }

  function setNumber(el, unit, text) {
    var hang = unit === 'days' || NARROW.matches;
    var key = (hang ? 'hang|' : 'right|') + text;
    if (el.getAttribute('data-value') === key) return;
    el.setAttribute('data-value', key);
    var span = el.firstElementChild;
    if (!span) {
      el.textContent = '';
      span = document.createElement('span');
      span.className = 'ink';
      el.appendChild(span);
    }
    span.textContent = text;
    var family = getComputedStyle(el).fontFamily;
    var k = ink(family, text);
    var box = hang ? k.right - k.left : widest(family, unit);
    var shift = hang ? -k.left : box - k.right;
    el.style.width = box.toFixed(4) + 'em';
    span.style.transform = 'translateX(' + shift.toFixed(4) + 'em)';
  }

  /* Unit labels change between singular and plural ("hour"/"hours"); each
     reserves the width of its longer form so the row never moves. */
  function sizeLabels(scope) {
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    var labels = scope.querySelectorAll('.lbl');
    for (var i = 0; i < labels.length; i++) {
      var cs = getComputedStyle(labels[i]);
      measureCtx.font = cs.fontWeight + ' 100px ' + cs.fontFamily;
      var w = Math.max(
        measureCtx.measureText(labels[i].getAttribute('data-one')).width,
        measureCtx.measureText(labels[i].getAttribute('data-many')).width);
      labels[i].style.minWidth = (w / 100).toFixed(4) + 'em';
    }
  }

  /* Launch moment in the visitor's time zone; the time part (hour, minute,
     day period, zone) is joined with no-break spaces so "UTC" never ends up
     alone on a line. */
  function formatLaunch(lang, date) {
    var fmt = new Intl.DateTimeFormat(lang, {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
    });
    if (!fmt.formatToParts) return fmt.format(date);
    var out = '';
    var inTime = false;
    fmt.formatToParts(date).forEach(function (part) {
      if (part.type === 'hour') inTime = true;
      out += inTime && part.type === 'literal' ? part.value.replace(/\s/g, ' ') : part.value;
    });
    return out;
  }

  function setupCountdown() {
    var blocks = document.querySelectorAll('[data-countdown]');
    if (blocks.length === 0) return;
    var target = parseLaunch(root.getAttribute('data-launch'));
    var lang = root.getAttribute('lang') || undefined;

    for (var b = 0; b < blocks.length; b++) {
      var time = blocks[b].querySelector('[data-launch-time]');
      if (time && !isNaN(target)) {
        try {
          time.textContent = formatLaunch(lang, new Date(target));
        } catch (e) {
          time.textContent = new Date(target).toLocaleString();
        }
      }
    }

    var lastMinute = null;
    var timer = null;

    function soon() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      var wasCounting = root.getAttribute('data-state') === 'count';
      root.setAttribute('data-state', 'soon');
      if (!wasCounting) return;
      // Tell screen reader users once that the counter turned into "soon".
      for (var i = 0; i < blocks.length; i++) {
        var sr = blocks[i].querySelector('[data-count-sr]');
        if (sr) sr.textContent = sr.getAttribute('data-soon');
      }
    }

    function phrase(block, unit, v) {
      var lbl = block.querySelector('[data-unit="' + unit + '"] .lbl');
      return lbl ? v + ' ' + lbl.getAttribute(v === 1 ? 'data-one' : 'data-many') : String(v);
    }

    /* Ruler scale: days, then hours for the last three days, then minutes
       and seconds. `major` is the taller tick: a week, 6 hours, 15 minutes,
       15 seconds. */
    function scale(parts) {
      var hours = parts.days * 24 + parts.hours;
      if (parts.days >= 3) return { n: parts.days + 1, major: 7 };
      if (hours > 0) return { n: hours + 1, major: 6 };
      if (parts.minutes > 0) return { n: parts.minutes + 1, major: 15 };
      return { n: parts.seconds + 1, major: 15 };
    }

    function render() {
      var left = target - Date.now();
      if (isNaN(left) || left <= 0) {
        soon();
        return;
      }
      var total = Math.floor(left / 1000);
      var parts = {
        days: Math.floor(total / 86400),
        hours: Math.floor(total / 3600) % 24,
        minutes: Math.floor(total / 60) % 60,
        seconds: total % 60
      };
      var minuteKey = parts.days + ':' + parts.hours + ':' + parts.minutes;
      for (var i = 0; i < blocks.length; i++) {
        var block = blocks[i];
        for (var unit in parts) {
          var u = block.querySelector('[data-unit="' + unit + '"]');
          if (!u) continue;
          var v = parts[unit];
          setNumber(u.querySelector('[data-num]'), unit, unit === 'days' ? String(v) : pad(v));
          var lbl = u.querySelector('.lbl');
          var word = lbl.getAttribute(v === 1 ? 'data-one' : 'data-many');
          if (lbl.textContent !== word) lbl.textContent = word;
        }
      }
      // Only now, with every digit filled in, does the counter replace "soon".
      root.setAttribute('data-state', 'count');
      var sc = scale(parts);
      for (var k = 0; k < blocks.length; k++) {
        var ruler = blocks[k].querySelector('[data-ruler]');
        if (ruler) {
          ruler.style.setProperty('--n', String(sc.n));
          ruler.style.setProperty('--major', String(sc.major));
          ruler.toggleAttribute('data-dense', ruler.clientWidth / sc.n < 5);
        }
        // Polite, and at most once per minute.
        var sr = blocks[k].querySelector('[data-count-sr]');
        if (sr && minuteKey !== lastMinute) {
          sr.textContent = minuteKey === '0:0:0' ? sr.getAttribute('data-last') : sr.getAttribute('data-template')
            .replace('{days}', phrase(blocks[k], 'days', parts.days))
            .replace('{hours}', phrase(blocks[k], 'hours', parts.hours))
            .replace('{minutes}', phrase(blocks[k], 'minutes', parts.minutes));
        }
      }
      lastMinute = minuteKey;
      // Wake just after the next whole second of the remaining time.
      timer = setTimeout(tick, (left % 1000) + 20);
    }

    function tick() {
      try {
        render();
      } catch (e) {
        root.setAttribute('data-state', 'soon');
      }
    }

    sizeLabels(document);
    tick();
    // Re-measure once web fonts arrive: labels for any face, figures only
    // when the hero face (Instrument Serif) is among them.
    if (document.fonts && document.fonts.addEventListener) {
      document.fonts.addEventListener('loadingdone', function (ev) {
        sizeLabels(document);
        var faces = ev.fontfaces || [];
        var hero = false;
        for (var f = 0; f < faces.length; f++) {
          if (faces[f].family.replace(/["']/g, '') === 'Instrument Serif') hero = true;
        }
        if (!hero) return;
        metrics = {};
        var nums = document.querySelectorAll('[data-num]');
        for (var i = 0; i < nums.length; i++) nums[i].removeAttribute('data-value');
        if (timer !== null) clearTimeout(timer);
        tick();
      });
    }
    // Switch alignment at once when the layout changes between row and grid.
    if (NARROW.addEventListener) {
      NARROW.addEventListener('change', function () {
        if (timer !== null) clearTimeout(timer);
        tick();
      });
    }
    // Timers are throttled in background tabs; catch up when visible again.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && timer !== null) {
        clearTimeout(timer);
        tick();
      }
    });
  }

  /* ---- Contact form ------------------------------------------------- */

  function setupForm() {
    var form = document.querySelector('[data-form]');
    if (!form || !window.fetch || !window.URLSearchParams || !window.FormData) return;
    var status = form.querySelector('[data-status]');
    var button = form.querySelector('button[type="submit"]');
    var busy = false;

    // Drop ?sent=1 so a reload does not repeat the confirmation.
    if (window.history && history.replaceState && /[?&]sent=1\b/.test(location.search)) {
      var q = location.search.replace(/([?&])sent=1(&|$)/, '$1').replace(/[?&]$/, '');
      history.replaceState(null, '', location.pathname + q + location.hash);
    }

    function message(key) {
      var attr = 'data-msg-' + key.replace(/_/g, '-');
      return form.getAttribute(attr) || '';
    }

    function show(key) {
      status.setAttribute('data-flash', key);
      status.textContent = message(key);
    }

    function markInvalid() {
      var first = null;
      var fields = form.querySelectorAll('input[required], textarea[required]');
      for (var i = 0; i < fields.length; i++) {
        var ok = fields[i].checkValidity() && fields[i].value.trim() !== '';
        if (ok) fields[i].removeAttribute('aria-invalid');
        else {
          fields[i].setAttribute('aria-invalid', 'true');
          if (!first) first = fields[i];
        }
      }
      return first;
    }

    form.noValidate = true;
    form.addEventListener('input', function (e) {
      if (e.target.getAttribute('aria-invalid') === 'true' && e.target.checkValidity()) {
        e.target.removeAttribute('aria-invalid');
      }
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      var invalid = markInvalid();
      if (invalid) {
        show('error_invalid');
        invalid.focus();
        return;
      }
      busy = true;
      button.disabled = true;
      show('sending');
      var body = new URLSearchParams(new FormData(form)).toString();
      fetch(form.getAttribute('action'), {
        method: 'POST',
        headers: { 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body,
        credentials: 'same-origin'
      }).then(function (res) {
        return res.json().then(function (data) { return data; }, function () { return null; });
      }).then(function (data) {
        if (data && data.ok === true) {
          form.reset();
          show('sent');
        } else {
          var err = data && (data.error === 'invalid' || data.error === 'rate' || data.error === 'verify') ? data.error : 'network';
          show('error_' + err);
          if (err === 'invalid') markInvalid();
        }
      }, function () {
        show('error_network');
      }).then(function () {
        busy = false;
        button.disabled = false;
        if (window.turnstile && form.querySelector('.cf-turnstile')) {
          try { window.turnstile.reset(); } catch (e2) { /* widget gone */ }
        }
      });
    });
  }

  setupScheme();
  try {
    setupCountdown();
  } catch (e) {
    root.setAttribute('data-state', 'soon');
  }
  setupForm();
})();
