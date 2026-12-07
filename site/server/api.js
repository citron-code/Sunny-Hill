/* The site's server: everything under /api/. It runs in the Cloudflare Worker
   (server/worker.js) and, for the tests, under tools/dev.mjs with the same code.

   env.DB               the D1 database (schema.sql)
   env.TEACHER_PASSWORD the teacher's password (a Cloudflare secret)
   env.PEPPER           a long random secret mixed into every PIN's hash (a Cloudflare secret; never change it)
   env.TEST_OLD_SITE    only in the tests: the stand-in for the old address

   Students log in with a username and a 4-digit PIN. A PIN this short is only safe with the
   pepper (the database alone cannot be used to find a PIN) and with the lock after wrong tries:
   5 wrong: 15 minutes, 10 wrong: an hour, from 15 on: a day each (the teacher can unlock). */

import { GAMES, gameById, ownsKey, summaryOf } from '../shared/games.js';
import { canonUser, boardName, surnameInitial, sectionOf, shownName } from '../shared/names.js';
import { CONFIG } from '../shared/config.js';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const STUDENT_DAYS = 365, TEACHER_DAYS = 30;
const MAX_BODY = 1900000, MAX_VALUE = 1500000, KEEP_BACKUPS = 12;
const enc = new TextEncoder();

const ROUTES = [
  ['GET', /^\/api\/health$/, health],
  ['POST', /^\/api\/login$/, login],
  ['POST', /^\/api\/logout$/, logout],
  ['GET', /^\/api\/me$/, me],
  ['GET', /^\/api\/save\/([a-z0-9-]+)$/, getSave],
  ['POST', /^\/api\/save\/([a-z0-9-]+)$/, putSave],
  ['POST', /^\/api\/backup\/([a-z0-9-]+)$/, putBackup],
  ['POST', /^\/api\/move\/start$/, moveStart],
  ['GET', /^\/api\/wordcup\/board$/, wcBoard],
  ['POST', /^\/api\/wordcup\/board$/, wcSubmit],
  ['GET', /^\/api\/board\/sunny-hill$/, shBoard],
  ['GET', /^\/api\/teacher\/school$/, tSchool],
  ['POST', /^\/api\/teacher\/login$/, tLogin],
  ['GET', /^\/api\/teacher\/me$/, tMe],
  ['POST', /^\/api\/teacher\/logout$/, tLogout],
  ['GET', /^\/api\/teacher\/students$/, tList],
  ['POST', /^\/api\/teacher\/students$/, tCreate],
  ['POST', /^\/api\/teacher\/pin$/, tPin],
  ['POST', /^\/api\/teacher\/unlock$/, tUnlock],
  ['POST', /^\/api\/teacher\/class$/, tClass],
  ['POST', /^\/api\/teacher\/delete$/, tDelete],
  ['GET', /^\/api\/teacher\/backups$/, tBackups],
  ['POST', /^\/api\/teacher\/restore$/, tRestore],
];

export async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  try {
    // the old address sends an old save here (another site: the one place with CORS)
    if (path === '/api/move/finish') {
      if (request.method === 'OPTIONS') return cors(request, env, new Response(null, { status: 204 }));
      if (request.method === 'POST') return cors(request, env, await moveFinish(request, env));
    }
    // everything else only from the site's own pages
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const o = request.headers.get('Origin');
      if (o && o !== url.origin) return json({ error: 'origin' }, 403);
    }
    for (const [method, re, fn] of ROUTES) {
      const m = path.match(re);
      if (m && method === request.method) return await fn(request, env, m, url);
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    if (e instanceof Response) return e;
    return json({ error: 'server', detail: String((e && e.message) || e).slice(0, 300) }, 500);
  }
}

/* ------------------------------------------------------------------ helpers */

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

async function body(req) {
  const t = await req.text();
  if (t.length > MAX_BODY) throw json({ error: 'too big' }, 413);
  try {
    const b = JSON.parse(t || '{}');
    return b && typeof b === 'object' ? b : {};
  } catch (e) {
    throw json({ error: 'bad json' }, 400);
  }
}

function cookie(req, name) {
  const m = (req.headers.get('Cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}

function setCookie(req, name, value, maxAgeSec, path) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=${path}; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax${secure}`;
}

function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s);
}
function token(bytes) {
  return b64(crypto.getRandomValues(new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256(s) {
  return b64(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(s)))));
}
async function pinHash(env, salt, pin) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('pin1:' + salt + ':' + pin))));
}
function same(a, b) {                       // compares without telling how much matched
  a = String(a); b = String(b);
  let r = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  return r === 0;
}
function newPin() {                         // 4 digits, none of the easy ones (1111, 1234, 4321, 1212, years)
  for (;;) {
    const p = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
    if (/^(\d)\1{3}$/.test(p) || /^(\d\d)\1$/.test(p) || /^(19|20)\d\d$/.test(p)) continue;
    if ('01234567890'.includes(p) || '09876543210'.includes(p)) continue;
    return p;
  }
}
function cleanCls(v) {
  return String(v || '').replace(/[^\p{L}\p{N} .\-/]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 20);
}
function cleanKeys(g, keys) {               // only this game's keys, only strings; null when anything else is there
  if (!keys || typeof keys !== 'object') return {};
  const out = {};
  for (const k of Object.keys(keys)) {
    if (!ownsKey(g, k) || typeof keys[k] !== 'string' || keys[k].length > MAX_VALUE) return null;
    out[k] = keys[k];
  }
  return out;
}

async function newSession(env, role, studentId, days) {
  const t = token(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, role, student_id, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(t), role, studentId, Date.now() + days * DAY).run();
  return t;
}

async function student(req, env) {
  const t = cookie(req, 'sid');
  if (!t) return null;
  const r = await env.DB.prepare(
    'SELECT st.id, st.username, st.cls, s.expires_at FROM sessions s JOIN students st ON st.id = s.student_id WHERE s.token_hash = ? AND s.role = ?',
  ).bind(await sha256(t), 'student').first();
  return r && r.expires_at > Date.now() ? r : null;
}

// A teacher's login is tied to the password it was made with: after a new password (kur.mjs --sifre, or the secret
// changed on Cloudflare) every older teacher login stops working.
const teacherHash = (env, t) => sha256(t + '\n' + env.TEACHER_PASSWORD);

async function isTeacher(req, env) {
  const t = cookie(req, 'tid');
  if (!t || !env.TEACHER_PASSWORD) return false;
  const r = await env.DB.prepare('SELECT expires_at FROM sessions WHERE token_hash = ? AND role = ?').bind(await teacherHash(env, t), 'teacher').first();
  return !!r && r.expires_at > Date.now();
}

async function needStudent(req, env) {
  const st = await student(req, env);
  if (!st) throw json({ error: 'login' }, 401);
  return st;
}
async function needTeacher(req, env) {
  if (!(await isTeacher(req, env))) throw json({ error: 'login' }, 401);
}
function needGame(id) {
  const g = gameById(id);
  if (!g) throw json({ error: 'game' }, 404);
  return g;
}

/* --------------------------------------------------------------- the saves */

async function readSave(env, sid, game) {
  const meta = await env.DB.prepare('SELECT rev, played_at FROM save_meta WHERE student_id = ? AND game = ?').bind(sid, game).first();
  if (!meta) return { rev: 0, played_at: 0, keys: {} };
  const rows = await env.DB.prepare('SELECT k, v FROM save_keys WHERE student_id = ? AND game = ?').bind(sid, game).all();
  const keys = {};
  for (const r of rows.results) keys[r.k] = r.v;
  return { rev: meta.rev, played_at: meta.played_at, keys };
}

const UPSERT_KEY = 'INSERT INTO save_keys (student_id, game, k, v) VALUES (?, ?, ?, ?) ON CONFLICT (student_id, game, k) DO UPDATE SET v = excluded.v';

function metaStmt(env, sid, game, rev, played, backupAt, summary) {
  // (bytes: the size of the whole save after this change; WHERE 1 keeps SQLite's upsert parser happy)
  return env.DB.prepare(
    'INSERT INTO save_meta (student_id, game, rev, played_at, updated_at, backup_at, summary, bytes) ' +
    'SELECT ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(SUM(LENGTH(v)), 0) FROM save_keys WHERE student_id = ? AND game = ?) WHERE 1 ' +
    'ON CONFLICT (student_id, game) DO UPDATE SET rev = excluded.rev, played_at = excluded.played_at, updated_at = excluded.updated_at, ' +
    "backup_at = excluded.backup_at, bytes = excluded.bytes, summary = CASE WHEN excluded.summary <> '' THEN excluded.summary ELSE save_meta.summary END",
  ).bind(sid, game, rev, played, Date.now(), backupAt, summary || '', sid, game);
}

function replaceAll(env, sid, game, keys) {
  const S = [env.DB.prepare('DELETE FROM save_keys WHERE student_id = ? AND game = ?').bind(sid, game)];
  for (const k of Object.keys(keys)) S.push(env.DB.prepare(UPSERT_KEY).bind(sid, game, k, keys[k]));
  return S;
}

// a copy of a save into backups (the one in the cloud now, or the given keys); the last KEEP_BACKUPS stay
async function backupStmts(env, sid, game, reason, keys) {
  if (!keys) keys = (await readSave(env, sid, game)).keys;
  if (!Object.keys(keys).length) return [];
  const g = gameById(game), data = JSON.stringify(keys);
  if (data.length > MAX_BODY) return [];             // (a row in D1 holds 2 MB: saving comes first)
  return [
    env.DB.prepare('INSERT INTO backups (student_id, game, saved_at, reason, summary, data) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(sid, game, Date.now(), reason, summaryOf(g, keys), data),
    env.DB.prepare('DELETE FROM backups WHERE student_id = ? AND game = ? AND id NOT IN (SELECT id FROM backups WHERE student_id = ? AND game = ? ORDER BY id DESC LIMIT ?)')
      .bind(sid, game, sid, game, KEEP_BACKUPS),
  ];
}

/* ----------------------------------------------------------------- student */

async function health(req, env) {
  let db = false;
  try { await env.DB.prepare('SELECT COUNT(*) AS n FROM save_meta').first(); db = true; } catch (e) { /* no tables */ }
  return json({ ok: db && !!env.PEPPER && !!env.TEACHER_PASSWORD, db, pepper: !!env.PEPPER, teacher: !!env.TEACHER_PASSWORD });
}

const lockedFor = (until, now) => json({ error: 'locked', minutes: Math.max(1, Math.ceil((until - now) / MIN)) }, 429);

async function login(req, env) {
  if (!env.PEPPER) return json({ error: 'setup' }, 500);
  const b = await body(req);
  const u = canonUser(b.username), pin = String(b.pin || '').replace(/\D/g, '').slice(0, 8), now = Date.now();
  const st = u ? await env.DB.prepare('SELECT id, username, cls, pin_hash, pin_salt, fails, locked_until FROM students WHERE username = ?').bind(u).first() : null;
  if (st && st.locked_until > now) return lockedFor(st.locked_until, now);
  // The try is counted (and the lock set) BEFORE the PIN is looked at, in one statement: tries sent at the same
  // moment cannot all slip in under the same count. A right PIN puts the count back to 0 below.
  let tried = null;
  if (st) {
    tried = await env.DB.prepare(
      'UPDATE students SET fails = fails + 1, locked_until = CASE WHEN fails + 1 >= 15 THEN ? WHEN fails + 1 = 10 THEN ? WHEN fails + 1 = 5 THEN ? ELSE 0 END ' +
      'WHERE id = ? AND locked_until <= ? RETURNING locked_until',
    ).bind(now + DAY, now + HOUR, now + 15 * MIN, st.id, now).first();
    if (!tried) {          // another try locked the account a moment ago
      const l = await env.DB.prepare('SELECT locked_until FROM students WHERE id = ?').bind(st.id).first();
      return lockedFor(l ? l.locked_until : 0, now);
    }
  }
  const h = await pinHash(env, st ? st.pin_salt : 'none', pin);          // (the same work for a name that is not there)
  if (!st || !same(h, st.pin_hash)) {
    return tried && tried.locked_until > now ? lockedFor(tried.locked_until, now) : json({ error: 'wrong' }, 401);
  }
  const t = await newSession(env, 'student', st.id, STUDENT_DAYS);
  await env.DB.prepare('UPDATE students SET fails = 0, locked_until = 0, last_login = ? WHERE id = ?').bind(now, st.id).run();
  return json({ user: { username: st.username, cls: st.cls } }, 200, { 'Set-Cookie': setCookie(req, 'sid', t, STUDENT_DAYS * 86400, '/api') });
}

async function logout(req, env) {
  const t = cookie(req, 'sid');
  if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(t)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': setCookie(req, 'sid', '', 0, '/api') });
}

// a day in Turkey's date (UTC+3 all year): 'YYYY-MM-DD'
const trDay = (t) => new Date(t + 3 * HOUR).toISOString().slice(0, 10);

async function me(req, env) {
  const st = await needStudent(req, env);
  const rows = await env.DB.prepare('SELECT game, summary, played_at FROM save_meta WHERE student_id = ?').bind(st.id).all();
  const games = {};
  for (const r of rows.results) games[r.game] = { summary: r.summary, played_at: r.played_at };
  const days = await env.DB.prepare('SELECT day FROM play_days WHERE student_id = ? AND day >= ? ORDER BY day DESC')
    .bind(st.id, trDay(Date.now() - 60 * 24 * HOUR)).all();          // the last two months: enough for the days in a row
  return json({ user: { username: st.username, cls: st.cls }, games, days: days.results.map((r) => r.day), today: trDay(Date.now()) });
}

async function getSave(req, env, m, url) {
  const st = await needStudent(req, env), g = needGame(m[1]);
  if (url.searchParams.get('meta')) {                // only the version (a quick look: has another device moved on?)
    const meta = await env.DB.prepare('SELECT rev, played_at FROM save_meta WHERE student_id = ? AND game = ?').bind(st.id, g.id).first();
    return json({ rev: meta ? meta.rev : 0, played_at: meta ? meta.played_at : 0 });
  }
  return json(await readSave(env, st.id, g.id));
}

/* A change from a device: {base, set: {key: value}, del: [key], full, force, played_at, summary}.
   base is the version the device started from. When the cloud has moved on since (another device
   played), the answer is 409 and nothing changes, unless force: then the device's copy wins and
   the cloud's copy goes to the backups first. full: the device sends the whole save. */
async function putSave(req, env, m) {
  const st = await needStudent(req, env), g = needGame(m[1]), b = await body(req);
  const set = cleanKeys(g, b.set), del = Array.isArray(b.del) ? b.del.map(String) : [];
  if (set === null || del.some((k) => !ownsKey(g, k))) return json({ error: 'key' }, 400);
  const now = Date.now(), base = b.base | 0, full = !!b.full;
  const meta = await env.DB.prepare('SELECT rev, backup_at, played_at FROM save_meta WHERE student_id = ? AND game = ?').bind(st.id, g.id).first();
  const cur = meta ? meta.rev : 0;
  if (base !== cur && !b.force) return json({ conflict: true, rev: cur, played_at: meta ? meta.played_at : 0 }, 409);
  let S = [], backupAt = meta ? meta.backup_at : now;
  if (meta && (base !== cur || b.backup || now - meta.backup_at > HOUR)) {
    S = S.concat(await backupStmts(env, st.id, g.id, base !== cur ? 'conflict' : b.backup ? 'new-game' : 'hourly'));
    backupAt = now;
  }
  if (full) S = S.concat(replaceAll(env, st.id, g.id, set));
  else {
    for (const k of Object.keys(set)) S.push(env.DB.prepare(UPSERT_KEY).bind(st.id, g.id, k, set[k]));
    for (const k of del) S.push(env.DB.prepare('DELETE FROM save_keys WHERE student_id = ? AND game = ? AND k = ?').bind(st.id, g.id, k));
  }
  const played = Math.min(Number(b.played_at) || now, now + MIN);
  S.push(metaStmt(env, st.id, g.id, cur + 1, played, backupAt, String(b.summary || '').slice(0, 120)));
  S.push(env.DB.prepare('INSERT OR IGNORE INTO play_days (student_id, day) VALUES (?, ?)').bind(st.id, trDay(Math.min(played, now))));
  await env.DB.batch(S);
  return json({ rev: cur + 1 });
}

// a device's copy that lost to a newer one in the cloud: kept among the backups
async function putBackup(req, env, m) {
  const st = await needStudent(req, env), g = needGame(m[1]), b = await body(req);
  const keys = cleanKeys(g, b.keys);
  if (keys === null) return json({ error: 'key' }, 400);
  const S = await backupStmts(env, st.id, g.id, 'device', keys);
  if (S.length) await env.DB.batch(S);
  return json({ ok: true });
}

/* ------------------------------------------- Word Cup's class board (ready, not used by the game yet: README "Word Cup's class board")
   One row per student (wordcup_board). Who and which class always come from the login, never from the request. The class is read from
   students.cls at the moment of the question, so a class change by the teacher takes effect at once and no row can stay in an old class.
   A child is shown by first name only (boardName: the username without its surname letter and number), plus that letter when two children
   of the class share a first name. No real name, no username and no PIN leaves the server here. */

const BOARD_MAX = 60;
function cleanLook(l) {                      // only the five small fields the game draws a player from; anything else is dropped
  l = l && typeof l === 'object' ? l : {};
  const word = (v, d) => (/^[a-z]{1,12}$/.test(String(v)) ? String(v) : d), n = Number(l.number);
  return { skin: word(l.skin, 'tan'), hair: word(l.hair, 'darkbrown'), style: word(l.style, 'short'), gender: l.gender === 'girl' ? 'girl' : 'boy', number: n >= 1 && n <= 99 ? Math.floor(n) : 10 };
}

// the other children of the caller's class, best score first: {cls, students: [{name, score, look}]}
async function wcBoard(req, env) {
  const st = await needStudent(req, env);
  if (!st.cls) return json({ cls: '', students: [] });          // no class, no board (children with no class are not one big class)
  const rows = (await env.DB.prepare(
    'SELECT b.student_id, b.name, b.score, b.look, s.username FROM wordcup_board b JOIN students s ON s.id = b.student_id ' +
    'WHERE s.cls = ? COLLATE NOCASE ORDER BY b.score DESC, b.updated_at ASC',
  ).bind(st.cls).all()).results;
  const twin = (r) => rows.filter((x) => x.name === r.name).length > 1;
  const students = rows.filter((r) => r.student_id !== st.id).slice(0, BOARD_MAX).map((r) => {
    let look;
    try { look = cleanLook(JSON.parse(r.look)); } catch (e) { look = cleanLook(null); }
    return { name: twin(r) ? r.name + ' ' + surnameInitial(r.username) : r.name, score: r.score, look };
  });
  return json({ cls: st.cls, students });
}

// {score, look}: the caller's word score (and the look of their player); written only when something changed
async function wcSubmit(req, env) {
  const st = await needStudent(req, env), b = await body(req), score = Math.floor(Number(b.score));
  if (!Number.isFinite(score)) return json({ error: 'score' }, 400);
  await env.DB.prepare(
    'INSERT INTO wordcup_board (student_id, name, score, look, updated_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT (student_id) DO UPDATE SET name = excluded.name, score = excluded.score, look = excluded.look, updated_at = excluded.updated_at ' +
    'WHERE wordcup_board.score <> excluded.score OR wordcup_board.look <> excluded.look OR wordcup_board.name <> excluded.name',
  ).bind(st.id, boardName(st.username), Math.max(0, Math.min(1000000, score)), JSON.stringify(cleanLook(b.look)), Date.now()).run();
  return json({ ok: true });
}

/* ------------------------------------------- Sunny Hill's boards: the Parrot King's board and the school's student list
   The game sends nothing here: both are read out of the children's cloud saves. Only a logged-in child gets the board;
   a child is shown by first name and section, with no username or id. The This & That Corner's right answers are for
   the teacher alone (tSchool). */

const SH_WEAR = ['uniform', 'cape', 'glasses', 'hat', 'crown', 'captain', 'tie'];
const num = (v) => Math.max(0, Math.min(100000, Math.floor(Number(v)) || 0));
function parsed(v, empty) {
  try { const o = JSON.parse(v); return o && typeof o === 'object' ? o : empty; } catch (e) { return empty; }
}

// each Sunny Hill save's board fields (SQLite reads them out of the save; a broken save counts as empty)
async function sunnyRows(env) {
  const field = (path, as) => `json_extract(j.v, '$.${path}') AS ${as}`;
  return (await env.DB.prepare(
    'SELECT st.id, st.username, st.cls, m.updated_at, ' + [
      field('bname', 'bname'), field('name', 'pname'), field('look', 'look'), field('wear', 'wear'), field('unlocked', 'unlocked'),
      field('isle.pr.rounds', 'rounds'), field('isle.pr.right', 'goods'), field('isle.pr.wrong', 'bads'),
      field('school.stage', 'stage'), field('school.tt.plays', 'ttp'), field('school.tt.r', 'ttr'), field('school.tt.q', 'ttq'),
    ].join(', ') +
    " FROM (SELECT student_id, CASE WHEN json_valid(v) THEN v ELSE '{}' END AS v FROM save_keys WHERE game = 'sunny-hill' AND k = 'sunnyHill.save.v1') j" +
    " JOIN students st ON st.id = j.student_id LEFT JOIN save_meta m ON m.student_id = st.id AND m.game = 'sunny-hill'",
  ).all()).results;
}

function shLook(text) {          // only what the game draws a child from (its lookChoice)
  const l = parsed(text, {}), out = {};
  for (const k of ['skin', 'hair', 'outfit', 'body']) if (Number.isInteger(l[k]) && l[k] >= 0 && l[k] < 20) out[k] = l[k];
  for (const k of ['style', 'clothes']) if (typeof l[k] === 'string' && /^[a-z]{1,12}$/.test(l[k])) out[k] = l[k];
  return out;
}

// {entries: [{id, name, cls, look, wear, rounds, right, wrong, t}], all: true}: everyone but the caller (the game adds its own row)
async function shBoard(req, env) {
  const me = await needStudent(req, env);
  const rows = (await sunnyRows(env))
    .map((r) => ({ ...r, section: sectionOf(r.cls), n: num(r.rounds), passed: r.stage === 'pass' }))
    .filter((r) => r.section && (r.n || r.passed))
    .map((r) => ({ ...r, shown: shownName(r.bname || r.pname, r.username) }))
    .sort((a, b) => b.n - a.n);
  const twin = (r) => rows.some((x) => x.id !== r.id && x.section === r.section && canonUser(x.shown) === canonUser(r.shown));
  const entries = rows.filter((r) => r.id !== me.id).slice(0, 200).map((r, i) => {
    const look = shLook(r.look), wear = parsed(r.wear, {}), unlocked = parsed(r.unlocked, []);
    if (r.passed) { look.school = 1; if (num(r.ttp)) look.ttp = num(r.ttp); }
    return {
      id: 'c' + i, name: twin(r) ? r.shown + ' ' + surnameInitial(r.username) : r.shown, cls: r.section, look,
      wear: SH_WEAR.filter((id) => wear[id] && Array.isArray(unlocked) && unlocked.includes(id)),
      rounds: r.n, right: num(r.goods), wrong: num(r.bads), t: r.updated_at || 0,
    };
  });
  return json({ entries, all: true });
}

// the school's student list for the teacher: who passed the school quiz, and the This & That Corner's games and answers
async function tSchool(req, env) {
  await needTeacher(req, env);
  const students = (await sunnyRows(env)).filter((r) => r.stage === 'pass').map((r) => ({
    id: r.id, username: r.username, cls: r.cls, plays: num(r.ttp), right: num(r.ttr), asked: num(r.ttq), updated_at: r.updated_at || 0,
  }));
  return json({ students });
}

/* ------------------------------------------- old saves from the old address */

async function moveStart(req, env) {
  const st = await needStudent(req, env), b = await body(req), g = needGame(b.game);
  const code = token(18), now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM codes WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO codes (code_hash, student_id, game, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(code), st.id, g.id, now + 15 * MIN),
  ]);
  return json({ code });
}

function moveOrigins(env) {
  return env.TEST_OLD_SITE ? [CONFIG.oldSite, env.TEST_OLD_SITE] : [CONFIG.oldSite];
}

function cors(req, env, res) {
  const o = req.headers.get('Origin') || '';
  if (moveOrigins(env).includes(o)) {
    res.headers.set('Access-Control-Allow-Origin', o);
    res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.headers.set('Access-Control-Allow-Headers', 'Content-Type');
    res.headers.set('Vary', 'Origin');
  }
  return res;
}

// {code, game, keys} from tasi.html: an account with no save for this game takes it; otherwise it is kept as a backup
async function moveFinish(req, env) {
  if (!moveOrigins(env).includes(req.headers.get('Origin') || '')) return json({ error: 'origin' }, 403);
  const b = await body(req), g = needGame(b.game), code = String(b.code || '');
  const row = code ? await env.DB.prepare('SELECT student_id, game, expires_at FROM codes WHERE code_hash = ?').bind(await sha256(code)).first() : null;
  if (!row || row.game !== g.id || row.expires_at < Date.now()) return json({ error: 'code' }, 403);
  const keys = cleanKeys(g, b.keys);
  if (keys === null) return json({ error: 'key' }, 400);
  const sid = row.student_id;
  let S = [env.DB.prepare('DELETE FROM codes WHERE code_hash = ?').bind(await sha256(code))], applied = false;
  if (Object.keys(keys).length) {
    S = S.concat(await backupStmts(env, sid, g.id, 'old-site', keys));
    const meta = await env.DB.prepare('SELECT rev FROM save_meta WHERE student_id = ? AND game = ?').bind(sid, g.id).first();
    if (!meta || meta.rev === 0) {
      S = S.concat(replaceAll(env, sid, g.id, keys));
      S.push(metaStmt(env, sid, g.id, 1, Date.now(), Date.now(), summaryOf(g, keys)));
      applied = true;
    }
  }
  await env.DB.batch(S);
  return json({ ok: true, applied, empty: !Object.keys(keys).length });
}

/* ----------------------------------------------------------------- teacher */

async function tLogin(req, env) {
  if (!env.TEACHER_PASSWORD) return json({ error: 'setup' }, 500);
  const b = await body(req), now = Date.now();
  // As for the children: the try is counted first, in one statement. kv 'teacher_fails' = {n, until}: the 10th try
  // starts a 10-minute lock; while it lasts the statement changes nothing and answers no row.
  const tried = await env.DB.prepare(
    "INSERT INTO kv (k, v) VALUES ('teacher_fails', json_object('n', 1, 'until', 0)) ON CONFLICT (k) DO UPDATE SET v = " +
    "CASE WHEN json_extract(kv.v, '$.n') + 1 >= 10 THEN json_object('n', 0, 'until', ?) ELSE json_object('n', json_extract(kv.v, '$.n') + 1, 'until', 0) END " +
    "WHERE json_extract(kv.v, '$.until') <= ? RETURNING v",
  ).bind(now + 10 * MIN, now).first();
  if (!tried) {
    const row = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind('teacher_fails').first();
    return lockedFor(row ? JSON.parse(row.v).until : 0, now);
  }
  if (!same(await sha256(String(b.password || '')), await sha256(env.TEACHER_PASSWORD))) {
    const until = JSON.parse(tried.v).until;
    return until > now ? lockedFor(until, now) : json({ error: 'wrong' }, 401);
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM kv WHERE k = ?').bind('teacher_fails'),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM codes WHERE expires_at < ?').bind(now),
  ]);
  const t = token(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, role, student_id, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await teacherHash(env, t), 'teacher', 0, now + TEACHER_DAYS * DAY).run();
  return json({ ok: true }, 200, { 'Set-Cookie': setCookie(req, 'tid', t, TEACHER_DAYS * 86400, '/api/teacher') });
}

// is this browser logged in as the teacher? (a locked game opens early for it: games.js "opens", README "Locked games")
async function tMe(req, env) {
  await needTeacher(req, env);
  return json({ ok: true });
}

async function tLogout(req, env) {
  const t = cookie(req, 'tid');
  if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await teacherHash(env, t)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': setCookie(req, 'tid', '', 0, '/api/teacher') });
}

async function tList(req, env) {
  await needTeacher(req, env);
  const st = await env.DB.prepare('SELECT id, username, cls, created_at, last_login, fails, locked_until FROM students ORDER BY cls, username').all();
  const sm = await env.DB.prepare('SELECT student_id, game, summary, played_at, updated_at, bytes FROM save_meta').all();
  const by = {}, now = Date.now();
  for (const r of sm.results) (by[r.student_id] || (by[r.student_id] = {}))[r.game] = { summary: r.summary, played_at: r.played_at, updated_at: r.updated_at, bytes: r.bytes };
  return json({
    students: st.results.map((s) => ({ id: s.id, username: s.username, cls: s.cls, created_at: s.created_at, last_login: s.last_login, locked: s.locked_until > now, games: by[s.id] || {} })),
    games: GAMES.map((g) => ({ id: g.id, title: g.title })),
  });
}

// {cls, usernames: [...]}: new accounts; the answer has each PIN once (only its hash is kept)
async function tCreate(req, env) {
  await needTeacher(req, env);
  if (!env.PEPPER) return json({ error: 'setup' }, 500);
  const b = await body(req), cls = cleanCls(b.cls), list = Array.isArray(b.usernames) ? b.usernames.slice(0, 80) : [];
  const taken = new Set((await env.DB.prepare('SELECT username FROM students').all()).results.map((r) => r.username));
  const created = [], S = [], now = Date.now();
  for (const raw of list) {
    const base = canonUser(raw).slice(0, 17);
    if (!base) { created.push({ error: 'name', input: String(raw).slice(0, 40) }); continue; }
    let u = base, n = 2;
    while (taken.has(u)) u = base + n++;
    taken.add(u);
    const pin = newPin(), salt = token(12);
    S.push(env.DB.prepare('INSERT INTO students (username, cls, pin_hash, pin_salt, created_at) VALUES (?, ?, ?, ?, ?)').bind(u, cls, await pinHash(env, salt, pin), salt, now));
    created.push({ username: u, pin, cls });
  }
  if (S.length) await env.DB.batch(S);
  return json({ created });
}

// a new PIN (the old one stops working, and every device has to log in again)
async function tPin(req, env) {
  await needTeacher(req, env);
  const id = (await body(req)).id | 0;
  const st = await env.DB.prepare('SELECT username, cls FROM students WHERE id = ?').bind(id).first();
  if (!st) return json({ error: 'student' }, 404);
  const pin = newPin(), salt = token(12);
  await env.DB.batch([
    env.DB.prepare('UPDATE students SET pin_hash = ?, pin_salt = ?, fails = 0, locked_until = 0 WHERE id = ?').bind(await pinHash(env, salt, pin), salt, id),
    env.DB.prepare('DELETE FROM sessions WHERE role = ? AND student_id = ?').bind('student', id),
  ]);
  return json({ username: st.username, pin, cls: st.cls });
}

async function tUnlock(req, env) {
  await needTeacher(req, env);
  const id = (await body(req)).id | 0;
  await env.DB.prepare('UPDATE students SET fails = 0, locked_until = 0 WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

async function tClass(req, env) {
  await needTeacher(req, env);
  const b = await body(req);
  await env.DB.prepare('UPDATE students SET cls = ? WHERE id = ?').bind(cleanCls(b.cls), b.id | 0).run();
  return json({ ok: true });
}

async function tDelete(req, env) {
  await needTeacher(req, env);
  const id = (await body(req)).id | 0;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM students WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM sessions WHERE role = ? AND student_id = ?').bind('student', id),
    env.DB.prepare('DELETE FROM save_meta WHERE student_id = ?').bind(id),
    env.DB.prepare('DELETE FROM save_keys WHERE student_id = ?').bind(id),
    env.DB.prepare('DELETE FROM backups WHERE student_id = ?').bind(id),
    env.DB.prepare('DELETE FROM play_days WHERE student_id = ?').bind(id),
    env.DB.prepare('DELETE FROM codes WHERE student_id = ?').bind(id),
  ]);
  // (apart from the batch, so that deleting a student still works before "yayinla.mjs --tablolar" has made this table)
  try { await env.DB.prepare('DELETE FROM wordcup_board WHERE student_id = ?').bind(id).run(); } catch (e) { /* no table yet: nothing to delete */ }
  return json({ ok: true });
}

async function tBackups(req, env, m, url) {
  await needTeacher(req, env);
  const id = Number(url.searchParams.get('id')) | 0, g = needGame(url.searchParams.get('game'));
  const rows = await env.DB.prepare('SELECT id, saved_at, reason, summary, LENGTH(data) AS bytes FROM backups WHERE student_id = ? AND game = ? ORDER BY id DESC').bind(id, g.id).all();
  return json({ backups: rows.results });
}

// a backup becomes the save again (the save it replaces is kept as a backup first)
async function tRestore(req, env) {
  await needTeacher(req, env);
  const bid = (await body(req)).backup_id | 0;
  const bk = await env.DB.prepare('SELECT student_id, game, data FROM backups WHERE id = ?').bind(bid).first();
  if (!bk) return json({ error: 'backup' }, 404);
  const g = needGame(bk.game), keys = JSON.parse(bk.data), sid = bk.student_id;
  const meta = await env.DB.prepare('SELECT rev FROM save_meta WHERE student_id = ? AND game = ?').bind(sid, g.id).first();
  const rev = (meta ? meta.rev : 0) + 1, now = Date.now();
  let S = await backupStmts(env, sid, g.id, 'before-restore');
  S = S.concat(replaceAll(env, sid, g.id, keys));
  S.push(metaStmt(env, sid, g.id, rev, now, now, summaryOf(g, keys)));
  await env.DB.batch(S);
  return json({ ok: true, rev });
}
