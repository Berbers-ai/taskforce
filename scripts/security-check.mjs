// Live veiligheidscheck: test de echte database van buitenaf, met alleen de openbare sleutel uit app.js.
// Precies wat een buitenstaander kan. Faalt (exit 1) bij elk lek, zodat GitHub je een mail stuurt.
// Draait wekelijks via .github/workflows/security.yml. Verandert niets aan je gegevens.
import fs from 'node:fs';
import crypto from 'node:crypto';

const app = fs.readFileSync('app.js', 'utf8');
const URL_ = process.env.SUPA_URL_TEST || /var SUPA_URL = '([^']+)'/.exec(app)[1];
const KEY = process.env.SUPA_KEY_TEST || /var SUPA_KEY = '([^']+)'/.exec(app)[1];
const APP_FUNCS = ['tf_create_list', 'tf_get_tasks', 'tf_add_task', 'tf_update_task', 'tf_delete_tasks', 'tf_rotate_key', 'tf_move_task', 'tf_changed'];

const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });

async function req(method, path, body) {
  const r = await fetch(`${URL_}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

// 0. De openbare sleutel moet echt de publieke (anon) sleutel zijn
if (KEY.startsWith('eyJ')) {
  const role = JSON.parse(Buffer.from(KEY.split('.')[1], 'base64url').toString()).role;
  check('Sleutel in de app is de publieke sleutel', role === 'anon', `rol: ${role}`);
} else {
  check('Sleutel in de app is de publieke sleutel', KEY.startsWith('sb_publishable_'), KEY.slice(0, 15) + '…');
}

// 1. Overzicht van wat de buitenwereld ziet (OpenAPI). Mag alleen de 6 app-functies tonen, geen tabellen.
const root = await req('GET', '');
if (root.status === 200 && root.json && root.json.paths) {
  const paths = Object.keys(root.json.paths).filter((p) => p !== '/');
  const tables = paths.filter((p) => !p.startsWith('/rpc/'));
  const funcs = paths.filter((p) => p.startsWith('/rpc/')).map((p) => p.slice(5));
  const extra = funcs.filter((f) => !APP_FUNCS.includes(f));
  check('Geen tabellen zichtbaar voor buitenstaanders', tables.length === 0, tables.join(', '));
  check('Alleen de app-functies zichtbaar', extra.length === 0, extra.length ? 'extra: ' + extra.join(', ') : `${funcs.length} functies`);
} else {
  check('Overzicht niet openbaar (prima)', true, `status ${root.status}`);
}

// 2. Tabellen rechtstreeks lezen: moet geweigerd worden
for (const t of ['tasks', 'tf_tasks', 'tf_lists']) {
  const r = await req('GET', `${t}?select=*&limit=1`);
  const leaked = r.status === 200 && Array.isArray(r.json) && r.json.length > 0;
  check(`Tabel ${t} niet leesbaar`, r.status !== 200 && !leaked, `status ${r.status}`);
}

// 3. Rechtstreeks schrijven in de oude tabel: moet geweigerd worden
{
  const r = await req('POST', 'tasks', { date: '2000-01-01', text: 'veiligheidscheck' });
  check('Oude tabel niet beschrijfbaar', r.status >= 400, `status ${r.status}`);
}

// 4. App-functie met een willekeurige sleutel: moet "Ongeldige sleutel" geven (en de functie moet werken)
{
  const k = crypto.randomBytes(32).toString('hex');
  const r = await req('POST', 'rpc/tf_get_tasks', { k });
  check('Willekeurige sleutel wordt geweigerd', r.status >= 400 && /Ongeldige sleutel/.test(r.text), `status ${r.status}`);
}

// 5. Interne functies: niet aan te roepen
for (const [f, body] of [['tf_list', { k: '0'.repeat(64) }], ['tf_new_key', {}], ['tf_hash', { k: 'x' }], ['tf_migrate_old', {}], ['tf_touch', { lid: '00000000-0000-0000-0000-000000000000' }]]) {
  const r = await req('POST', `rpc/${f}`, body);
  check(`Interne functie ${f} afgeschermd`, r.status >= 400 && !/[0-9a-f]{64}/.test(r.text), `status ${r.status}`);
}

// Rapport
let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? 'OK    ' : 'LET OP'}  ${r.name}${r.detail ? '  (' + r.detail + ')' : ''}`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Veiligheidscheck TaskForce\n\n| | Controle | Details |\n|---|---|---|\n` +
    results.map((r) => `| ${r.ok ? '✅' : '❌'} | ${r.name} | ${r.detail || ''} |`).join('\n') + '\n');
}
console.log(failed ? `\n${failed} probleem/problemen gevonden.` : '\nAlles in orde.');
process.exit(failed ? 1 : 0);
