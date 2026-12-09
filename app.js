/* TaskForce — dagelijkse takenlijst
 * Data in Supabase, afgeschermd met een geheime sleutel per lijst (zie supabase/beveiliging.sql).
 * De app praat alleen met de tf_-functies; de tabellen zelf zijn niet bereikbaar.
 */
(function () {
  'use strict';

  var SUPA_URL = 'https://hphaceypwvenbgjalmgh.supabase.co';
  // Publieke sleutel van het project. Geeft op zichzelf geen toegang tot taken.
  var SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhwaGFjZXlwd3ZlbmJnamFsbWdoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzE5NjA4MzMsImV4cCI6MjA4NzUzNjgzM30.iV3o5zTdW2LosnjlKNozwplm1-B9XfmFimVDgNtO9wY';

  var DAY_NAMES = ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'];
  var DAY_SHORT = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
  var MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
  var KEY_RE = /^[0-9a-f]{64}$/;

  /* ---------- helpers ---------- */
  var LS = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // Datums in lokale tijd (niet UTC), zodat "vandaag" ook na middernacht klopt
  function fmtKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function parseKey(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2], 12); }
  function todayKey() { return fmtKey(new Date()); }
  function addDays(k, n) { var d = parseKey(k); d.setDate(d.getDate() + n); return fmtKey(d); }

  /* ---------- toestand ---------- */
  var listKey = LS.get('tf-key');
  if (listKey && !KEY_RE.test(listKey)) listKey = null;
  var tasks = {};          // dag → [{id, text, done, created_at}]
  var current = todayKey();
  var pending = 0;         // lopende schrijfacties: dan niet overschrijven met een herlaadronde

  try { var cached = JSON.parse(LS.get('tf-cache') || 'null'); if (cached && listKey) tasks = cached; } catch (e) {}

  /* ---------- database (alleen via functies) ---------- */
  function rpc(fn, args) {
    return fetch(SUPA_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + SUPA_KEY },
      body: JSON.stringify(args || {}),
      cache: 'no-store'
    }).then(function (r) {
      return r.text().then(function (txt) {
        var data = null; try { data = txt ? JSON.parse(txt) : null; } catch (e) {}
        if (!r.ok) {
          var err = new Error((data && data.message) || ('HTTP ' + r.status));
          err.status = r.status; err.code = data && data.code; throw err;
        }
        return data;
      });
    });
  }
  function isKeyError(e) { return e && (e.code === '42501' || /Ongeldige sleutel/.test(e.message)); }

  function loadAll() {
    if (!listKey) return Promise.resolve();
    if (!pending) setStatus('loading');
    return rpc('tf_get_tasks', { k: listKey }).then(function (rows) {
      if (pending) return; // er wordt net iets opgeslagen; volgende ronde haalt het op
      var next = {};
      (rows || []).forEach(function (r) { (next[r.day] || (next[r.day] = [])).push({ id: r.id, text: r.text, done: r.done, created_at: r.created_at }); });
      tasks = next;
      LS.set('tf-cache', JSON.stringify(tasks));
      setStatus('ok');
      if (!isEditing()) render();
    }).catch(function (e) {
      if (isKeyError(e)) return lostAccess();
      setStatus(navigator.onLine ? 'error' : 'offline');
    });
  }
  // Schrijfactie: eerst meteen in beeld, bij een fout terugdraaien en melden
  function write(fn, args, undo, what) {
    pending++; setStatus('saving');
    return rpc(fn, args).then(function (res) {
      pending--; if (!pending) setStatus('ok');
      return res;
    }).catch(function (e) {
      pending--;
      if (isKeyError(e)) { lostAccess(); throw e; }
      if (undo) undo();
      render();
      setStatus(navigator.onLine ? 'error' : 'offline');
      toast((what || 'Opslaan mislukt') + (navigator.onLine ? '. Probeer het opnieuw.' : ': geen verbinding.'));
      throw e;
    });
  }
  function lostAccess() {
    listKey = null; LS.set('tf-key', null); LS.set('tf-cache', null); tasks = {};
    showWelcome('Deze link werkt niet meer. Vraag om de nieuwe link, of begin een nieuwe lijst.');
  }

  /* ---------- status ---------- */
  function setStatus(s) {
    var el = $('sync-status');
    var map = {
      loading: ['', '⟳', 'Laden…'], saving: ['', '⟳', 'Opslaan…'], ok: ['ok', '●', 'Gesynchroniseerd'],
      error: ['err', '⚠', 'Niet opgeslagen'], offline: ['err', '⚠', 'Geen verbinding']
    }[s] || ['', '', ''];
    el.className = 'sync ' + map[0]; el.title = map[2];
    el.innerHTML = map[1] + ' <span class="txt">' + map[2] + '</span>';
  }

  /* ---------- weergave ---------- */
  function isEditing() { var a = document.activeElement; return !!(a && a.isContentEditable); }
  function list() { return tasks[current] || []; }

  function renderStrip() {
    var d = parseKey(current), mon = new Date(d); mon.setDate(d.getDate() - (d.getDay() + 6) % 7);
    var t = todayKey(), h = '';
    for (var i = 0; i < 7; i++) {
      var x = new Date(mon); x.setDate(mon.getDate() + i); var k = fmtKey(x);
      var hasOpen = (tasks[k] || []).some(function (z) { return !z.done; });
      h += '<div class="week-day ' + (k === current ? 'active ' : '') + (k === t ? 'is-today ' : '') + (hasOpen ? 'has-tasks' : '') + '" data-day="' + k + '" role="button" tabindex="0">' +
        '<span class="wd-label">' + DAY_SHORT[x.getDay()] + '</span><span class="wd-num">' + x.getDate() + '</span><span class="wd-dot"></span></div>';
    }
    $('week-strip').innerHTML = h;
  }
  function renderHeader() {
    var d = parseKey(current), t = todayKey();
    var label = current === t ? 'Vandaag' : current === addDays(t, 1) ? 'Morgen' : current === addDays(t, -1) ? 'Gisteren' : DAY_NAMES[d.getDay()];
    $('date-day').textContent = label;
    $('date-sub').textContent = d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
    $('today-link').style.display = current === t ? 'none' : 'inline-block';
  }
  function renderSummary() {
    var l = list(), done = l.filter(function (t) { return t.done; }).length, open = l.length - done;
    if (!l.length) { $('summary').innerHTML = ''; return; }
    $('summary').innerHTML = '<span class="summary-text">' + (open > 0 ? '<strong>' + open + '</strong> open' : '🎉 Alles klaar') + (done > 0 ? ' &middot; ' + done + ' voltooid' : '') + '</span>' +
      (done > 0 ? '<button class="clear-btn" data-act="clear">Verwijder voltooide</button>' : '');
  }
  function renderTasks() {
    var items = list();
    if (!items.length) { $('task-list').innerHTML = '<div class="empty"><span class="empty-icon">✌️</span><span>Geen taken voor deze dag</span></div>'; return; }
    $('task-list').innerHTML = items.map(function (t) {
      var id = esc(t.id);
      return '<div class="task-item ' + (t.done ? 'done' : '') + '" data-id="' + id + '">' +
        '<div class="check ' + (t.done ? 'checked' : '') + '" data-act="toggle" role="checkbox" tabindex="0" aria-checked="' + t.done + '" aria-label="Afvinken">' + (t.done ? '✓' : '') + '</div>' +
        '<span class="task-text" contenteditable="true" spellcheck="false" data-act="text">' + esc(t.text) + '</span>' +
        '<button class="del-btn" data-act="del" aria-label="Verwijderen">✕</button></div>';
    }).join('');
  }
  function render() { renderStrip(); renderHeader(); renderSummary(); renderTasks(); }

  /* ---------- navigatie ---------- */
  function go(k) { current = k; render(); }
  $('prev').onclick = function () { go(addDays(current, -1)); };
  $('next').onclick = function () { go(addDays(current, 1)); };
  $('today-link').onclick = function () { go(todayKey()); };
  $('week-strip').addEventListener('click', function (e) { var b = e.target.closest('[data-day]'); if (b) go(b.dataset.day); });
  $('week-strip').addEventListener('keydown', function (e) { var b = e.target.closest('[data-day]'); if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(b.dataset.day); } });

  /* ---------- acties ---------- */
  function find(id) { return list().filter(function (t) { return t.id === id; })[0]; }

  $('add-input').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || e.isComposing || !listKey) return;
    var text = this.value.trim(); if (!text) return;
    this.value = '';
    var day = current, temp = { id: 'tmp-' + Date.now(), text: text, done: false };
    (tasks[day] || (tasks[day] = [])).push(temp); render();
    write('tf_add_task', { k: listKey, p_day: day, p_text: text }, function () {
      tasks[day] = (tasks[day] || []).filter(function (t) { return t !== temp; });
    }, 'Taak niet opgeslagen').then(function (rows) {
      var r = rows && rows[0]; if (r) { temp.id = r.id; temp.created_at = r.created_at; }
      LS.set('tf-cache', JSON.stringify(tasks));
      if (!isEditing()) render();
    }).catch(function () {});
  });

  $('task-list').addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]'); if (!el) return;
    var row = el.closest('[data-id]'); if (!row) return;
    var t = find(row.dataset.id); if (!t || /^tmp-/.test(t.id)) return;
    if (el.dataset.act === 'toggle') toggle(t);
    if (el.dataset.act === 'del') remove([t]);
  });
  $('task-list').addEventListener('keydown', function (e) {
    var el = e.target;
    if (el.dataset.act === 'toggle' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); var t = find(el.closest('[data-id]').dataset.id); if (t) toggle(t); }
    if (el.dataset.act === 'text' && e.key === 'Enter') { e.preventDefault(); el.blur(); }
  });
  $('task-list').addEventListener('focusout', function (e) {
    if (e.target.dataset.act !== 'text') return;
    var t = find(e.target.closest('[data-id]').dataset.id); if (!t) return;
    var v = e.target.textContent.replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!v || /^tmp-/.test(t.id)) { e.target.textContent = t.text; return; }
    if (v === t.text) return;
    var old = t.text; t.text = v;
    write('tf_update_task', { k: listKey, p_id: t.id, p_text: v }, function () { t.text = old; }, 'Wijziging niet opgeslagen').catch(function () {});
  });
  $('summary').addEventListener('click', function (e) {
    if (e.target.closest('[data-act=clear]')) remove(list().filter(function (t) { return t.done && !/^tmp-/.test(t.id); }));
  });

  function toggle(t) {
    t.done = !t.done; render();
    write('tf_update_task', { k: listKey, p_id: t.id, p_done: t.done }, function () { t.done = !t.done; }, 'Afvinken niet opgeslagen').catch(function () {});
  }
  function remove(items) {
    if (!items.length) return;
    var day = current, before = (tasks[day] || []).slice();
    tasks[day] = before.filter(function (t) { return items.indexOf(t) < 0; }); render();
    write('tf_delete_tasks', { k: listKey, p_ids: items.map(function (t) { return t.id; }) }, function () { tasks[day] = before; }, 'Verwijderen mislukt').catch(function () {});
  }

  /* ---------- delen ---------- */
  function shareUrl() { return location.origin + location.pathname + '#key=' + listKey; }
  function toast(text) {
    var el = $('toast'); el.textContent = text; el.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(function () { el.classList.remove('show'); }, 4000);
  }
  function openShare(msg) {
    $('sheet-root').innerHTML = '<div class="backdrop" data-s="close"><div class="sheet" role="dialog" aria-label="Lijst delen">' +
      '<div class="sheet-head"><h2>Lijst delen</h2><button class="icon-btn" data-s="close" aria-label="Sluiten">✕</button></div>' +
      '<div class="card"><p>Met deze link open je deze lijst op een ander toestel, of deel je hem met iemand anders. Iedereen met de link kan de lijst zien en aanpassen.</p>' +
      '<div class="link-box">' + esc(shareUrl()) + '</div>' +
      '<div class="btn-row"><button class="btn" data-s="share">' + (navigator.share ? 'Link delen' : 'Link kopiëren') + '</button></div></div>' +
      '<div class="card"><p><b>Nieuwe link maken</b><br>De huidige link werkt daarna niet meer, ook niet op andere toestellen die hem gebruiken. Handig als de link bij de verkeerde persoon terecht is gekomen.</p>' +
      '<div class="btn-row"><button class="btn ghost" data-s="rotate">Nieuwe link maken</button></div></div>' +
      (msg ? '<p class="hint">' + esc(msg) + '</p>' : '') + '</div></div>';
  }
  $('share-btn').onclick = function () { openShare(); };
  $('sheet-root').addEventListener('click', function (e) {
    var b = e.target.closest('[data-s]'); if (!b) return;
    var s = b.dataset.s;
    if (s === 'close') { if (e.target === b || b.tagName === 'BUTTON') $('sheet-root').innerHTML = ''; return; }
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
      }).catch(function (err) { if (isKeyError(err)) { $('sheet-root').innerHTML = ''; return lostAccess(); } openShare('Dat lukte niet. Probeer het opnieuw.'); });
    }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') $('sheet-root').innerHTML = ''; });

  /* ---------- welkom ---------- */
  function showWelcome(note) {
    $('main').hidden = true; $('share-btn').hidden = true; $('sync-status').innerHTML = '';
    $('welcome').hidden = false;
    $('welcome').innerHTML = '<h1>Welkom bij TaskForce</h1>' +
      '<p>Heb je een link naar je lijst? Plak hem hieronder. Dat werkt ook in de app op je beginscherm.</p>' +
      '<div class="btn-row"><input class="paste-in" id="paste-link" placeholder="https://…#key=…" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="btn" id="use-link">Openen</button></div>' +
      '<p>Nog geen lijst? Begin hier een nieuwe. Daarna kun je hem met een link delen.</p>' +
      '<button class="btn ghost" id="new-list">Nieuwe lijst maken</button>' +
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
    if (k !== listKey) { tasks = {}; LS.set('tf-cache', null); }
    listKey = k; LS.set('tf-key', k);
    $('welcome').hidden = true; $('main').hidden = false; $('share-btn').hidden = false;
    render(); loadAll();
  }

  /* ---------- start ---------- */
  function readHash() {
    var m = /^#key=([0-9a-f]{64})$/.exec(location.hash);
    if (!m) return null;
    try { history.replaceState(null, '', location.pathname); } catch (e) {}   // sleutel niet in de geschiedenis laten staan
    return m[1];
  }
  var fromLink = readHash();
  if (fromLink) useKey(fromLink);
  else if (listKey) useKey(listKey);
  else showWelcome();

  window.addEventListener('hashchange', function () { var k = readHash(); if (k) useKey(k); });
  // Verversen: bij terugkeren naar de app en elke 20 seconden zolang hij zichtbaar is
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') loadAll(); });
  setInterval(function () { if (document.visibilityState === 'visible' && !isEditing()) loadAll(); }, 20000);
  window.addEventListener('online', loadAll);

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('service-worker.js').catch(function () {});
})();
