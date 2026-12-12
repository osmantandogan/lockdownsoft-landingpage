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

  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function digits(el, text) {
    if (el.getAttribute('data-value') === text) return;
    el.setAttribute('data-value', text);
    var cells = el.children;
    if (cells.length !== text.length) {
      el.textContent = '';
      for (var i = 0; i < text.length; i++) {
        var c = document.createElement('span');
        c.className = 'dg';
        el.appendChild(c);
      }
      cells = el.children;
    }
    for (var j = 0; j < text.length; j++) {
      if (cells[j].textContent !== text[j]) cells[j].textContent = text[j];
    }
  }

  function setupCountdown() {
    var blocks = document.querySelectorAll('[data-countdown]');
    if (blocks.length === 0) return;
    var target = Date.parse(root.getAttribute('data-launch') || '');
    var lang = root.getAttribute('lang') || undefined;

    for (var b = 0; b < blocks.length; b++) {
      var time = blocks[b].querySelector('[data-launch-time]');
      if (time && !isNaN(target)) {
        try {
          time.textContent = new Intl.DateTimeFormat(lang, {
            weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
            hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
          }).format(new Date(target));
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

    function render() {
      var left = target - Date.now();
      if (isNaN(left) || left <= 0) {
        soon();
        return;
      }
      root.setAttribute('data-state', 'count');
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
          digits(u.querySelector('[data-num]'), unit === 'days' ? String(v) : pad(v));
          var lbl = u.querySelector('.lbl');
          var word = lbl.getAttribute(v === 1 ? 'data-one' : 'data-many');
          if (lbl.textContent !== word) lbl.textContent = word;
        }
        var ruler = block.querySelector('[data-ruler]');
        if (ruler) {
          var n = Math.max(1, parts.days + 1);
          ruler.style.setProperty('--n', String(n));
          ruler.toggleAttribute('data-dense', ruler.clientWidth / n < 5);
        }
        // Polite, and at most once per minute.
        var sr = block.querySelector('[data-count-sr]');
        if (sr && minuteKey !== lastMinute) {
          sr.textContent = sr.getAttribute('data-template')
            .replace('{days}', parts.days)
            .replace('{hours}', parts.hours)
            .replace('{minutes}', parts.minutes);
        }
        if (!block.hasAttribute('data-ready')) block.setAttribute('data-ready', '');
      }
      lastMinute = minuteKey;
      // Wake just after the next whole second of the remaining time.
      timer = setTimeout(render, (left % 1000) + 20);
    }

    render();
    // Timers are throttled in background tabs; catch up when visible again.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && timer !== null) {
        clearTimeout(timer);
        render();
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
  setupCountdown();
  setupForm();
})();
