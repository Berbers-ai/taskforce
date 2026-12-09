/* TaskForce — dagelijkse takenlijst
 * Data in Supabase, afgeschermd met een geheime sleutel per lijst (zie supabase/beveiliging.sql).
 * De app praat alleen met de tf_-functies; de tabellen zelf zijn niet bereikbaar.
 * Wijzigingen gaan via een wachtrij, zodat ook zonder internet niets verloren gaat.
 */
(function () {
  'use strict';

  var SUPA_URL = 'https://hphaceypwvenbgjalmgh.supabase.co';
  // Publieke sleutel van het project. Geeft op zichzelf geen toegang tot taken.
  var SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhwaGFjZXlwd3ZlbmJnamFsbWdoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzE5NjA4MzMsImV4cCI6MjA4NzUzNjgzM30.iV3o5zTdW2LosnjlKNozwplm1-B9XfmFimVDgNtO9wY';

  var DAY_NAMES = ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'];
  var DAY_SHORT = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
  var MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
  var MON_SHORT = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  var KEY_RE = /^[0-9a-f]{64}$/;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var UNDO_MS = 5000;

  /* ---------- helpers ---------- */
  var LS = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} },
    json: function (k, d) { try { var v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch (e) { return d; } }
  };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmtKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function parseKey(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2], 12); }
  function todayKey() { return fmtKey(new Date()); }
  function addDays(k, n) { var d = parseKey(k); d.setDate(d.getDate() + n); return fmtKey(d); }
  function shortDay(k) {
    var t = todayKey();
    if (k === t) return 'vandaag';
    if (k === addDays(t, -1)) return 'gisteren';
    if (k === addDays(t, 1)) return 'morgen';
    var d = parseKey(k); return DAY_SHORT[d.getDay()] + ' ' + d.getDate() + ' ' + MON_SHORT[d.getMonth()];
  }
  // Nieuwe taken krijgen meteen een vaste id; zo geeft opnieuw versturen (na offline) nooit een dubbele taak
  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function isTmp(id) { return /^tmp-/.test(id); }

  /* ---------- toestand ---------- */
  var listKey = LS.get('tf-key'); if (listKey && !KEY_RE.test(listKey)) listKey = null;
  var tasks = [];                                    // [{id, day, text, done, created_at}]
  var queue = LS.json('tf-queue', []);               // wachtende wijzigingen
  var idMap = LS.json('tf-idmap', {});               // tijdelijke id → echte id
  var hidden = {};                                   // id → true: verwijderd, wacht op "ongedaan maken"
  var current = todayKey();
  var lastChanged = null, serverHasChanged = true, serverHasMove = true, serverHasClientId = true;
  var lastAdded = null, editingId = null, swiping = false;

  (function loadCache() {
    var c = LS.json('tf-cache', null);
    if (listKey && Array.isArray(c)) tasks = c;
  })();
  function saveLocal() {
    LS.set('tf-cache', JSON.stringify(tasks)); LS.set('tf-queue', JSON.stringify(queue)); LS.set('tf-idmap', JSON.stringify(idMap));
  }
  function find(id) { return tasks.filter(function (t) { return t.id === id; })[0]; }

  /* ---------- database (alleen via functies) ---------- */
  function rpc(fn, args) {
    return fetch(SUPA_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + SUPA_KEY },
      body: JSON.stringify(args || {}), cache: 'no-store'
    }).then(function (r) {
      return r.text().then(function (txt) {
        var data = null; try { data = txt ? JSON.parse(txt) : null; } catch (e) {}
        if (!r.ok) { var err = new Error((data && data.message) || ('HTTP ' + r.status)); err.status = r.status; err.code = data && data.code; throw err; }
        return data;
      });
    });
  }
  function isKeyError(e) { return e && (e.code === '42501' || /Ongeldige sleutel/.test(e.message || '')); }
  function isNetError(e) { return !e || !e.status || e.status >= 500 || e.status === 408 || e.status === 429; }
  function isMissingFn(e) { return e && (e.code === 'PGRST202' || e.status === 404); }

  /* ---------- wachtrij ---------- */
  var flushing = false, retryTimer = null;
  function enqueue(op) { queue.push(op); saveLocal(); flush(); }
  function real(id) { return idMap[id] || id; }

  function runOp(op) {
    if (op.op === 'add') {
      var args = { k: listKey, p_day: op.day, p_text: op.text };
      if (serverHasClientId && !isTmp(op.tmp)) args.p_id = op.tmp;
      return rpc('tf_add_task', args).catch(function (e) {
        // Oudere database zonder p_id: dan zonder eigen id
        if (args.p_id && isMissingFn(e)) { serverHasClientId = false; delete args.p_id; return rpc('tf_add_task', args); }
        throw e;
      }).then(function (rows) {
        var r = rows && rows[0]; if (!r) return;   // bestond al (eerder verstuurd): niets te doen
        if (r.id !== op.tmp) {
          idMap[op.tmp] = r.id;
          var t = find(op.tmp); if (t) t.id = r.id;
          if (editingId === op.tmp) editingId = r.id;
          if (hidden[op.tmp]) hidden[r.id] = true;
        }
        var t2 = find(r.id); if (t2) t2.created_at = r.created_at;
      });
    }
    var id = op.id ? real(op.id) : null;
    if (id && isTmp(id)) return Promise.resolve();   // taak is nooit aangemaakt: wijziging vervalt
    if (op.op === 'update') return rpc('tf_update_task', { k: listKey, p_id: id, p_text: op.text == null ? null : op.text, p_done: op.done == null ? null : op.done });
    if (op.op === 'delete') {
      var ids = op.ids.map(real).filter(function (x) { return !isTmp(x); });
      return ids.length ? rpc('tf_delete_tasks', { k: listKey, p_ids: ids }) : Promise.resolve();
    }
    if (op.op === 'move') {
      if (!serverHasMove) return moveFallback(op, id);
      return rpc('tf_move_task', { k: listKey, p_id: id, p_day: op.day, p_done: op.done == null ? null : op.done }).catch(function (e) {
        if (isMissingFn(e)) { serverHasMove = false; return moveFallback(op, id); }
        throw e;
      });
    }
    return Promise.resolve();
  }
  // Voor een database zonder tf_move_task: opnieuw aanmaken op de nieuwe dag en het origineel verwijderen
  function moveFallback(op, id) {
    var t = find(id) || find(op.id); var text = t ? t.text : op.text;
    return rpc('tf_add_task', { k: listKey, p_day: op.day, p_text: text }).then(function (rows) {
      var r = rows[0]; idMap[id] = r.id; if (op.id) idMap[op.id] = r.id; if (t) { t.id = r.id; t.created_at = r.created_at; }
      return op.done ? rpc('tf_update_task', { k: listKey, p_id: r.id, p_done: true }) : null;
    }).then(function () { return rpc('tf_delete_tasks', { k: listKey, p_ids: [id] }); });
  }

  function flush() {
    if (flushing || !listKey) return;
    if (!queue.length) { setStatus('ok'); return; }
    flushing = true; setStatus('saving');
    (function next() {
      if (!queue.length) {
        flushing = false; saveLocal(); setStatus('ok');
        if (serverHasChanged) rpc('tf_changed', { k: listKey }).then(function (c) { lastChanged = c; }).catch(function () {});
        if (!editingId && !swiping) render();
        return;
      }
      runOp(queue[0]).then(function () {
        queue.shift(); saveLocal(); next();
      }).catch(function (e) {
        if (isKeyError(e)) { flushing = false; return lostAccess(); }
        if (isNetError(e)) {
          flushing = false; setStatus(navigator.onLine ? 'error' : 'offline');
          clearTimeout(retryTimer); retryTimer = setTimeout(flush, 10000);
          return;
        }
        // Door de database geweigerd (bijv. ongeldige invoer): overslaan en melden
        queue.shift(); saveLocal(); toast('Een wijziging kon niet worden opgeslagen en is overgeslagen.'); next();
      });
    })();
  }

  /* ---------- ophalen ---------- */
  function loadAll() {
    if (!listKey) return Promise.resolve();
    if (queue.length || flushing) { flush(); return Promise.resolve(); }
    if (!lastChanged) setStatus('loading');
    return rpc('tf_get_tasks', { k: listKey }).then(function (rows) {
      if (queue.length || flushing) return;
      tasks = (rows || []).map(function (r) { return { id: r.id, day: r.day, text: r.text, done: r.done, created_at: r.created_at }; });
      saveLocal(); setStatus('ok');
      if (!editingId && !swiping) render();
      if (serverHasChanged) return rpc('tf_changed', { k: listKey }).then(function (c) { lastChanged = c; }).catch(function (e) { if (isMissingFn(e)) serverHasChanged = false; });
    }).catch(function (e) {
      if (isKeyError(e)) return lostAccess();
      setStatus(navigator.onLine ? 'error' : 'offline');
    });
  }
  // Licht verversen: alleen vragen óf er iets veranderd is, en dan pas alles ophalen
  var pollCount = 0;
  function poll() {
    if (!listKey || document.visibilityState !== 'visible' || editingId || swiping) return;
    if (queue.length) return flush();
    if (!serverHasChanged) { if (++pollCount % 4 === 0) loadAll(); return; }   // oude database: elke 20 s alles
    rpc('tf_changed', { k: listKey }).then(function (c) {
      if (c !== lastChanged) loadAll();
    }).catch(function (e) {
      if (isMissingFn(e)) { serverHasChanged = false; return loadAll(); }
      if (isKeyError(e)) return lostAccess();
      setStatus(navigator.onLine ? 'error' : 'offline');
    });
  }
  function lostAccess() {
    listKey = null; queue = []; idMap = {}; tasks = [];
    LS.set('tf-key', null); LS.set('tf-cache', null); LS.set('tf-queue', null); LS.set('tf-idmap', null);
    showWelcome('Deze link werkt niet meer. Vraag om de nieuwe link, of begin een nieuwe lijst.');
  }

  /* ---------- status ---------- */
  function setStatus(s) {
    var el = $('sync-status'); if (!el) return;
    var waiting = queue.length ? ' (' + queue.length + ' wachten)' : '';
    var map = {
      loading: ['', '⟳', 'Laden…'], saving: ['', '⟳', 'Opslaan…'], ok: ['ok', '●', 'Gesynchroniseerd'],
      error: ['err', '⚠', 'Niet opgeslagen' + waiting], offline: ['err', '⚠', 'Offline' + waiting]
    }[s] || ['', '', ''];
    el.className = 'sync ' + map[0]; el.title = map[2];
    el.innerHTML = '<span>' + map[1] + '</span><span class="txt">' + esc(map[2]) + '</span>';
  }

  /* ---------- weergave ---------- */
  function shown(t) { return !hidden[t.id]; }
  function byCreated(a, b) { return String(a.created_at || '~').localeCompare(String(b.created_at || '~')); }
  // Taken voor de gekozen dag; op "vandaag" komen open taken van eerdere dagen erbij (doorgeschoven)
  function listFor(k) {
    var own = tasks.filter(function (t) { return t.day === k && shown(t); });
    var carried = k === todayKey() ? tasks.filter(function (t) { return t.day < k && !t.done && shown(t); }) : [];
    carried.sort(function (a, b) { return a.day < b.day ? -1 : a.day > b.day ? 1 : byCreated(a, b); });
    return {
      carried: carried,
      open: own.filter(function (t) { return !t.done; }).sort(byCreated),
      done: own.filter(function (t) { return t.done; }).sort(byCreated)
    };
  }
  function isCarried(t) { return current === todayKey() && t.day < current && !t.done; }

  function renderStrip() {
    var d = parseKey(current), mon = new Date(d); mon.setDate(d.getDate() - (d.getDay() + 6) % 7);
    var t = todayKey(), h = '';
    for (var i = 0; i < 7; i++) {
      var x = new Date(mon); x.setDate(mon.getDate() + i); var k = fmtKey(x);
      var hasOpen = tasks.some(function (z) { return z.day === k && !z.done && shown(z); });
      h += '<div class="week-day ' + (k === current ? 'active ' : '') + (k === t ? 'is-today ' : '') + (hasOpen ? 'has-tasks' : '') + '" data-day="' + k + '" role="button" tabindex="0" aria-label="' + DAY_NAMES[x.getDay()] + ' ' + x.getDate() + ' ' + MONTHS[x.getMonth()] + '">' +
        '<span class="wd-label">' + DAY_SHORT[x.getDay()] + '</span><span class="wd-num">' + x.getDate() + '</span><span class="wd-dot"></span></div>';
    }
    $('week-strip').innerHTML = h;
  }
  function renderHeader() {
    var d = parseKey(current), t = todayKey();
    var label = current === t ? 'Vandaag' : current === addDays(t, 1) ? 'Morgen' : current === addDays(t, -1) ? 'Gisteren' : DAY_NAMES[d.getDay()];
    $('date-day').textContent = label;
    $('date-sub').textContent = (label !== DAY_NAMES[d.getDay()] ? DAY_NAMES[d.getDay()].toLowerCase() + ' ' : '') + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
    $('today-link').hidden = current === t;
    $('date-input').value = current;
  }
  function renderSummary() {
    var l = listFor(current), open = l.carried.length + l.open.length, done = l.done.length;
    if (!open && !done) { $('summary').innerHTML = ''; return; }
    $('summary').innerHTML = '<span class="summary-text">' + (open ? '<strong>' + open + '</strong> open' : '🎉 Alles klaar') + (done ? ' &middot; ' + done + ' voltooid' : '') + '</span>' +
      (done ? '<button class="clear-btn" data-act="clear">Verwijder voltooide</button>' : '');
  }
  function rowHtml(t, carried) {
    var id = esc(t.id), editing = editingId === t.id;
    return '<div class="task-wrap"><div class="swipe-bg" aria-hidden="true">Verwijderen</div>' +
      '<div class="task-item' + (t.done ? ' done' : '') + (t.id === lastAdded ? ' new' : '') + (editing ? ' editing' : '') + '" data-id="' + id + '">' +
      '<button class="check' + (t.done ? ' checked' : '') + '" role="checkbox" aria-checked="' + !!t.done + '" aria-label="' + (t.done ? 'Niet klaar' : 'Afvinken') + '">' +
      '<span class="ring">' + (t.done ? '<svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 6.5l2.5 2.5L10 3.5" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '') + '</span></button>' +
      '<div class="task-main"><span class="task-text"' + (editing ? ' contenteditable="true" spellcheck="true"' : '') + '>' + esc(t.text) + '</span>' +
      (carried ? '<span class="from">Van ' + esc(shortDay(t.day)) + '</span>' : '') + '</div>' +
      '<button class="more" data-act="menu" aria-label="Opties voor deze taak">⋯</button></div></div>';
  }
  function renderTasks() {
    var l = listFor(current);
    if (!l.carried.length && !l.open.length && !l.done.length) {
      $('task-list').innerHTML = '<div class="empty"><span class="empty-icon">✌️</span><span>Geen taken voor deze dag</span></div>';
    } else {
      $('task-list').innerHTML =
        l.carried.map(function (t) { return rowHtml(t, true); }).join('') +
        l.open.map(function (t) { return rowHtml(t, false); }).join('') +
        l.done.map(function (t) { return rowHtml(t, false); }).join('');
    }
    lastAdded = null;
    if (editingId) {
      var el = document.querySelector('.task-item.editing .task-text');
      if (el) { el.focus(); var r = document.createRange(); r.selectNodeContents(el); r.collapse(false); var s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    }
  }
  function render() { renderStrip(); renderHeader(); renderSummary(); renderTasks(); }

  /* ---------- navigatie ---------- */
  function go(k) { if (!DATE_RE.test(k)) return; current = k; editingId = null; render(); }
  $('prev').onclick = function () { go(addDays(current, -1)); };
  $('next').onclick = function () { go(addDays(current, 1)); };
  $('today-link').onclick = function () { go(todayKey()); };
  $('week-strip').addEventListener('click', function (e) { var b = e.target.closest('[data-day]'); if (b) go(b.dataset.day); });
  $('week-strip').addEventListener('keydown', function (e) { var b = e.target.closest('[data-day]'); if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(b.dataset.day); } });
  // Datum kiezen door op de datum te tikken
  $('date-pick').onclick = function () {
    var inp = $('date-input'); inp.value = current;
    try { if (inp.showPicker) { inp.showPicker(); return; } } catch (e) {}
    inp.style.pointerEvents = 'auto'; inp.focus(); inp.click(); inp.style.pointerEvents = '';
  };
  $('date-input').addEventListener('change', function () { if (this.value) go(this.value); });
  // Vegen over de weekbalk: vorige/volgende week
  (function () {
    var x0 = null, y0 = null, el = $('week-strip');
    el.addEventListener('touchstart', function (e) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (x0 == null) return;
      var dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        el.classList.add(dx < 0 ? 'swipe-l' : 'swipe-r'); go(addDays(current, dx < 0 ? 7 : -7));
        setTimeout(function () { el.classList.remove('swipe-l', 'swipe-r'); }, 250);
      }
    }, { passive: true });
  })();

  /* ---------- acties ---------- */
  $('add-input').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || e.isComposing || !listKey) return;
    var text = this.value.replace(/\s+/g, ' ').trim().slice(0, 500); if (!text) return;
    this.value = '';
    var t = { id: newId(), day: current, text: text, done: false, created_at: new Date().toISOString() };
    tasks.push(t); lastAdded = t.id; render();
    enqueue({ op: 'add', tmp: t.id, day: t.day, text: t.text });
  });

  function toggle(t) {
    if (isCarried(t)) {
      // Doorgeschoven taak afvinken: hij hoort nu bij vandaag
      t.day = todayKey(); t.done = true; render();
      enqueue({ op: 'move', id: t.id, day: t.day, done: true, text: t.text });
      return;
    }
    t.done = !t.done; render();
    enqueue({ op: 'update', id: t.id, done: t.done });
  }
  function moveTo(t, day) {
    if (!DATE_RE.test(day) || day === t.day) return;
    var from = t.day, wasDone = t.done;
    t.day = day; if (day >= todayKey()) t.done = false;
    render();
    enqueue({ op: 'move', id: t.id, day: day, done: t.done, text: t.text });
    toast('Verplaatst naar ' + shortDay(day), function () {
      t.day = from; t.done = wasDone; render();
      enqueue({ op: 'move', id: t.id, day: from, done: wasDone, text: t.text });
    });
  }
  // Verwijderen met "ongedaan maken": pas na een paar seconden echt weg
  var pendingDel = null;
  function removeWithUndo(list, label) {
    if (!list.length) return;
    commitDelete();
    var ids = list.map(function (t) { return t.id; });
    ids.forEach(function (id) { hidden[id] = true; });
    var mine = { ids: ids };
    mine.timer = setTimeout(commitDelete, UNDO_MS);
    pendingDel = mine;
    render();
    toast(label || (list.length === 1 ? 'Taak verwijderd' : list.length + ' taken verwijderd'), function () {
      if (pendingDel !== mine) return;
      clearTimeout(mine.timer); pendingDel = null;
      ids.forEach(function (id) { delete hidden[id]; delete hidden[real(id)]; });
      render();
    }, UNDO_MS);
  }
  function commitDelete() {
    if (!pendingDel) return;
    var ids = pendingDel.ids; clearTimeout(pendingDel.timer); pendingDel = null;
    var gone = ids.map(real);
    tasks = tasks.filter(function (t) { return gone.indexOf(t.id) < 0 && ids.indexOf(t.id) < 0; });
    ids.forEach(function (id) { delete hidden[id]; delete hidden[real(id)]; });
    enqueue({ op: 'delete', ids: ids });
  }

  function startEdit(t) { editingId = t.id; render(); }
  function finishEdit(el, cancel) {
    var t = find(editingId); editingId = null;
    if (t) {
      var v = el.textContent.replace(/\s+/g, ' ').trim().slice(0, 500);
      if (!cancel && v && v !== t.text) { t.text = v; enqueue({ op: 'update', id: t.id, text: v }); }
    }
    render();
  }

  /* ---------- aanraken: tikken, lang drukken, vegen ---------- */
  (function () {
    var list = $('task-list'), start = null, pressTimer = null, suppressClick = false;
    list.addEventListener('pointerdown', function (e) {
      var item = e.target.closest('.task-item'); if (!item || item.classList.contains('editing') || e.button > 0) return;
      start = { x: e.clientX, y: e.clientY, item: item, dx: 0, moved: false, id: item.dataset.id };
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function () {
        if (start && !start.moved) {
          suppressClick = true; var t = find(start.id); start = null;
          if (t) { if (navigator.vibrate) navigator.vibrate(10); openMenu(t); }
        }
      }, 550);
    });
    list.addEventListener('pointermove', function (e) {
      if (!start) return;
      var dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!start.moved && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) { start.moved = true; clearTimeout(pressTimer); }
      if (start.moved && !swiping && dx < -12 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        swiping = true; try { start.item.setPointerCapture(e.pointerId); } catch (x) {}
        start.item.style.transition = 'none';
      }
      if (swiping) {
        start.dx = Math.min(0, dx);
        start.item.style.transform = 'translateX(' + start.dx + 'px)';
        var bg = start.item.parentNode.querySelector('.swipe-bg'); if (bg) bg.style.opacity = Math.min(1, -start.dx / 90);
      }
    });
    function end() {
      clearTimeout(pressTimer);
      if (!start) return;
      var s = start; start = null;
      if (!swiping) return;
      swiping = false; suppressClick = true;
      s.item.style.transition = '';
      if (s.dx < -90) {
        s.item.style.transform = 'translateX(-110%)';
        var t = find(s.id); setTimeout(function () { if (t) removeWithUndo([t]); }, 160);
      } else {
        s.item.style.transform = '';
        var bg = s.item.parentNode.querySelector('.swipe-bg'); if (bg) bg.style.opacity = 0;
      }
    }
    list.addEventListener('pointerup', end);
    list.addEventListener('pointercancel', end);
    list.addEventListener('contextmenu', function (e) { if (e.target.closest('.task-item:not(.editing)')) e.preventDefault(); });

    // Tik op een taak = afvinken. Het ⋯-knopje (of lang drukken) opent het menu.
    list.addEventListener('click', function (e) {
      if (suppressClick) { suppressClick = false; return; }
      var item = e.target.closest('.task-item'); if (!item || item.classList.contains('editing')) return;
      var t = find(item.dataset.id); if (!t) return;
      if (e.target.closest('[data-act=menu]')) { openMenu(t); return; }
      toggle(t);
    });
    list.addEventListener('keydown', function (e) {
      var el = e.target;
      if (el.classList.contains('task-text') && el.isContentEditable) {
        if (e.key === 'Enter') { e.preventDefault(); finishEdit(el); }
        if (e.key === 'Escape') { e.preventDefault(); finishEdit(el, true); }
      }
    });
    list.addEventListener('focusout', function (e) {
      if (e.target.classList.contains('task-text') && e.target.isContentEditable && editingId) finishEdit(e.target);
    });
  })();

  $('summary').addEventListener('click', function (e) {
    if (e.target.closest('[data-act=clear]')) removeWithUndo(listFor(current).done);
  });

  /* ---------- menu per taak ---------- */
  function openMenu(t) {
    var today = todayKey(), tomorrow = addDays(today, 1);
    $('sheet-root').innerHTML = '<div class="backdrop" data-s="close"><div class="sheet" role="dialog" aria-label="Opties">' +
      '<div class="sheet-head"><h2>' + esc(t.text) + '</h2><button class="icon-btn" data-s="close" aria-label="Sluiten">✕</button></div>' +
      '<div class="menu">' +
      '<button data-m="edit"><span class="ic">✎</span>Tekst wijzigen</button>' +
      (t.day !== today ? '<button data-m="today"><span class="ic">↩</span>Naar vandaag</button>' : '') +
      (t.day !== tomorrow ? '<button data-m="tomorrow"><span class="ic">→</span>Naar morgen</button>' : '') +
      '<div class="date-row"><button data-m="date" tabindex="-1"><span class="ic">▦</span>Andere dag…</button><input type="date" id="menu-date" aria-label="Andere dag" value="' + esc(t.day) + '"></div>' +
      '<button data-m="delete" class="danger"><span class="ic">✕</span>Verwijderen</button>' +
      '</div></div></div>';
    $('sheet-root').onclick = function (e) {
      var b = e.target.closest('[data-m],[data-s]'); if (!b) return;
      if (b.dataset.s === 'close') { if (e.target === b || b.tagName === 'BUTTON') closeSheet(); return; }
      var m = b.dataset.m; if (!m || m === 'date') return;
      closeSheet();
      if (m === 'edit') startEdit(t);
      if (m === 'today') moveTo(t, today);
      if (m === 'tomorrow') moveTo(t, tomorrow);
      if (m === 'delete') removeWithUndo([t]);
    };
    $('menu-date').addEventListener('change', function () { var v = this.value; closeSheet(); if (DATE_RE.test(v)) moveTo(t, v); });
  }
  function closeSheet() { $('sheet-root').innerHTML = ''; $('sheet-root').onclick = null; }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('sheet-root').innerHTML) closeSheet(); });

  /* ---------- melding onderin ---------- */
  var toastTimer = null;
  function toast(text, undo, ms) {
    var el = $('toast');
    el.innerHTML = '<span>' + esc(text) + '</span>' + (undo ? '<button class="toast-undo">Ongedaan maken</button>' : '');
    el.classList.add('show');
    var btn = el.querySelector('button');
    if (btn) btn.onclick = function () { el.classList.remove('show'); undo(); };
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 4000);
  }

  /* ---------- delen ---------- */
  // De deellink gaat naar de installatiepagina; die onthoudt de lijst en helpt bij installeren
  function shareUrl() { return location.origin + location.pathname.replace(/[^/]*$/, '') + 'install.html#key=' + listKey; }
  function isStandalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
  function openShare(msg) {
    $('sheet-root').innerHTML = '<div class="backdrop" data-s="close"><div class="sheet" role="dialog" aria-label="Lijst delen">' +
      '<div class="sheet-head"><h2>Lijst delen</h2><button class="icon-btn" data-s="close" aria-label="Sluiten">✕</button></div>' +
      '<div class="card"><p>Met deze link open je deze lijst op een ander toestel, of deel je hem met iemand anders. Iedereen met de link kan de lijst zien en aanpassen.</p>' +
      '<div class="link-box">' + esc(shareUrl()) + '</div>' +
      '<div class="btn-row"><button class="btn" data-s="share">' + (navigator.share ? 'Link delen' : 'Link kopiëren') + '</button></div>' +
      '<p class="hint">Wie de link opent, krijgt een knop om TaskForce als app te installeren.</p></div>' +
      (isStandalone() ? '' : '<div class="card"><p><b>Als app op dit toestel</b><br>Zet TaskForce op je beginscherm, dan opent hij als een gewone app.</p><div class="btn-row"><a class="btn ghost" href="install.html" style="text-align:center;text-decoration:none">App installeren</a></div></div>') +
      '<div class="card"><p><b>Nieuwe link maken</b><br>De huidige link werkt daarna niet meer, ook niet op andere toestellen die hem gebruiken. Handig als de link bij de verkeerde persoon terecht is gekomen.</p>' +
      '<div class="btn-row"><button class="btn ghost" data-s="rotate">Nieuwe link maken</button></div></div>' +
      (msg ? '<p class="hint">' + esc(msg) + '</p>' : '') + '</div></div>';
    $('sheet-root').onclick = function (e) {
      var b = e.target.closest('[data-s]'); if (!b) return;
      var s = b.dataset.s;
      if (s === 'close') { if (e.target === b || b.tagName === 'BUTTON') closeSheet(); return; }
      if (s === 'share') {
        if (navigator.share) navigator.share({ title: 'TaskForce', url: shareUrl() }).catch(function () {});
        else if (navigator.clipboard) navigator.clipboard.writeText(shareUrl()).then(function () { toast('Link gekopieerd'); }, function () {});
      }
      if (s === 'rotate') {
        if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Zeker? Tik nogmaals'; return; }
        b.disabled = true;
        rpc('tf_rotate_key', { k: listKey }).then(function (nk) {
          if (!KEY_RE.test(nk)) throw new Error();
          listKey = nk; LS.set('tf-key', nk); openShare('Nieuwe link gemaakt. Stuur hem opnieuw naar je andere toestellen.');
        }).catch(function (err) { if (isKeyError(err)) { closeSheet(); return lostAccess(); } openShare('Dat lukte niet. Probeer het opnieuw.'); });
      }
    };
  }
  $('share-btn').onclick = function () { openShare(); };

  /* ---------- welkom ---------- */
  function showWelcome(note) {
    $('main').hidden = true; $('share-btn').hidden = true; $('sync-status').innerHTML = '';
    $('welcome').hidden = false;
    $('welcome').innerHTML = '<h1>Welkom bij TaskForce</h1>' +
      '<p>Heb je een link naar je lijst? Plak hem hieronder. Dat werkt ook in de app op je beginscherm.</p>' +
      '<div class="btn-row"><input class="paste-in" id="paste-link" placeholder="https://…#key=…" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="btn" id="use-link">Openen</button></div>' +
      '<p>Nog geen lijst? Begin hier een nieuwe. Daarna kun je hem met een link delen.</p>' +
      '<button class="btn ghost" id="new-list">Nieuwe lijst maken</button>' +
      (isStandalone() ? '' : '<p class="hint" style="text-align:center"><a href="install.html" style="color:var(--a)">TaskForce als app installeren</a></p>') +
      (note ? '<p class="note">' + esc(note) + '</p>' : '');
  }
  function keyFromText(t) { var m = /#key=([0-9a-f]{64})/.exec(t || '') || /^\s*([0-9a-f]{64})\s*$/.exec(t || ''); return m ? m[1] : null; }
  function tryPasted() {
    var k = keyFromText($('paste-link').value);
    if (!k) { showWelcome('Dat is geen geldige link. Hij bevat #key= gevolgd door 64 tekens.'); return; }
    useKey(k);
  }
  $('welcome').addEventListener('keydown', function (e) { if (e.target.id === 'paste-link' && e.key === 'Enter') tryPasted(); });
  $('welcome').addEventListener('input', function (e) { if (e.target.id === 'paste-link' && keyFromText(e.target.value)) tryPasted(); });
  $('welcome').addEventListener('click', function (e) {
    if (e.target.id === 'use-link') { tryPasted(); return; }
    if (e.target.id !== 'new-list') return;
    e.target.disabled = true;
    rpc('tf_create_list').then(function (k) {
      if (!KEY_RE.test(k)) throw new Error();
      useKey(k); toast('Je lijst is klaar. Met de deelknop open je hem ook op andere toestellen.');
    }).catch(function (err) { showWelcome((err && err.message && !/^HTTP/.test(err.message) ? err.message : 'Dat lukte niet') + '. Probeer het opnieuw.'); });
  });
  function useKey(k) {
    if (k !== listKey) { tasks = []; queue = []; idMap = {}; lastChanged = null; }
    listKey = k; LS.set('tf-key', k); saveLocal();
    $('welcome').hidden = true; $('main').hidden = false; $('share-btn').hidden = false;
    render(); loadAll();
  }

  /* ---------- start ---------- */
  function readHash() {
    var m = /^#key=([0-9a-f]{64})$/.exec(location.hash);
    if (!m) return null;
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
    return m[1];
  }
  var fromLink = readHash();
  if (fromLink) useKey(fromLink);
  else if (listKey) useKey(listKey);
  else showWelcome();

  window.addEventListener('hashchange', function () { var k = readHash(); if (k) useKey(k); });
  var lastDay = todayKey();
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { commitDelete(); return; }
    if (todayKey() !== lastDay) { if (current === lastDay) current = todayKey(); lastDay = todayKey(); render(); }
    poll();
  });
  window.addEventListener('pagehide', commitDelete);
  window.addEventListener('online', function () { flush(); poll(); });
  setInterval(poll, 5000);

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(function () {});
})();
