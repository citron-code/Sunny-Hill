/* The server's short test: node tools/test-api.mjs
   Accounts, PIN locks, saves and conflicts, backups, old saves from the old address, the teacher's tools. */
import { startDev } from './dev.mjs';
import { gameById, lockOf, summaryOf } from '../shared/games.js';
import { boardName, surnameInitial } from '../shared/names.js';

const s = await startDev({ port: 8797, oldPort: 8798 });
let failed = 0, passed = 0;
const check = (ok, what, extra) => { if (ok) passed++; else { failed++; console.log('  ✗ ' + what, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } };

function client(origin = s.site) {
  const jar = {};
  return async function call(method, path, body, headers = {}) {
    const ck = Object.entries(jar).filter(([, c]) => path.startsWith(c.path)).map(([k, c]) => k + '=' + c.v).join('; ');
    const r = await fetch(s.site + path, {
      method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(ck ? { Cookie: ck } : {}), Origin: origin, ...headers },
      body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    for (const c of r.headers.getSetCookie()) {
      const [nv, ...attrs] = c.split(/;\s*/), [k, v] = nv.split('=');
      const path = (attrs.find((a) => /^path=/i.test(a)) || 'Path=/').slice(5);
      if (/max-age=0/i.test(c)) delete jar[k]; else jar[k] = { v, path };
    }
    let data = {};
    try { data = await r.json(); } catch (e) { /* none */ }
    return { status: r.status, data, headers: r.headers };
  };
}

const T = client(), A = client(), A2 = client(), B = client();
const SH = 'sunny-hill';
const st = (o) => JSON.stringify(Object.assign({ v: 1, created: true, started: true, name: 'Ali', stars: 0 }, o));

// ---- health and the teacher
let r = await T('GET', '/api/health');
check(r.data.ok === true, 'health ok', r.data);
r = await T('POST', '/api/teacher/login', { password: 'yanlis' });
check(r.status === 401, 'teacher: wrong password', r);
r = await T('POST', '/api/teacher/login', { password: 'ogretmen-test' });
check(r.status === 200, 'teacher: login', r);
r = await A('GET', '/api/teacher/students');
check(r.status === 401, 'a student cannot see the teacher list', r.status);

// ---- accounts
r = await T('POST', '/api/teacher/students', { cls: '2-A', usernames: ['alik', 'Ayşe D', 'ALİK', '!!!'] });
const made = r.data.created || [];
check(made.length === 4 && made[0].username === 'alik' && made[1].username === 'aysed' && made[2].username === 'alik2' && made[3].error === 'name', 'usernames: plain, unique', made);
check(made.slice(0, 3).every((x) => /^\d{4}$/.test(x.pin)), 'PINs: 4 digits', made);
const ali = made[0], ayse = made[1];
r = await T('GET', '/api/teacher/students');
check(r.data.students && r.data.students.length === 3 && r.data.students.every((x) => x.cls === '2-A'), 'teacher list', r.data);
const aliId = r.data.students.find((x) => x.username === 'alik').id, ayseId = r.data.students.find((x) => x.username === 'aysed').id;

// ---- logging in
r = await A('POST', '/api/login', { username: 'Ali K', pin: ali.pin === '0000' ? '1111' : '0000' });
check(r.status === 401 && r.data.error === 'wrong', 'student: wrong PIN', r);
r = await A('POST', '/api/login', { username: 'nobody', pin: '1234' });
check(r.status === 401, 'student: no such name', r);
for (let i = 0; i < 4; i++) r = await A('POST', '/api/login', { username: 'alik', pin: String((Number(ali.pin) + 1 + i) % 10000).padStart(4, '0') });
check(r.status === 429 && r.data.minutes === 15, 'student: locked after 5 wrong', r);
r = await A('POST', '/api/login', { username: 'alik', pin: ali.pin });
check(r.status === 429, 'student: still locked with the right PIN', r);
r = await T('POST', '/api/teacher/unlock', { id: aliId });
r = await A('POST', '/api/login', { username: ' ALİ.K ', pin: ali.pin });
check(r.status === 200 && r.data.user.username === 'alik', 'student: login (forgiving name)', r);
r = await A('GET', '/api/me');
check(r.status === 200 && r.data.user.username === 'alik' && r.data.user.cls === '2-A', 'me', r);
r = await A2('POST', '/api/login', { username: 'alik', pin: ali.pin });
check(r.status === 200, 'second device login', r);

// ---- saves
r = await A('GET', '/api/save/' + SH);
check(r.data.rev === 0 && Object.keys(r.data.keys).length === 0, 'empty save', r.data);
r = await A('POST', '/api/save/' + SH, { base: 0, set: { 'sunnyHill.save.v1': st({ stars: 2 }) }, played_at: Date.now(), summary: 'Bölüm 1 · 2 yıldız' });
check(r.data.rev === 1, 'first save', r);
r = await A('GET', '/api/me');
check(r.status === 200 && Array.isArray(r.data.days) && r.data.days[0] === r.data.today, 'a save marks today as a day played', r.data);
r = await A('POST', '/api/save/' + SH, { base: 1, set: { 'pq.unit2.save': '{}' } });
check(r.status === 400, 'another game\'s key is refused', r);
r = await A('POST', '/api/save/no-such-game', { base: 0, set: {} });
check(r.status === 404, 'unknown game', r.status);
r = await A('POST', '/api/save/' + SH, { base: 1, set: { 'sunnyHill.save.v1.album': '{"a":"x"}' } });
check(r.data.rev === 2, 'second key', r);
r = await A2('GET', '/api/save/' + SH);
check(r.data.rev === 2 && JSON.parse(r.data.keys['sunnyHill.save.v1']).stars === 2 && r.data.keys['sunnyHill.save.v1.album'] === '{"a":"x"}', 'other device sees it', r.data);
r = await A2('POST', '/api/save/' + SH, { base: 2, del: ['sunnyHill.save.v1.album'], set: { 'sunnyHill.save.v1': st({ stars: 4 }) }, played_at: Date.now() });
check(r.data.rev === 3, 'device 2 plays on', r);
r = await A('POST', '/api/save/' + SH, { base: 2, set: { 'sunnyHill.save.v1': st({ stars: 3 }) }, played_at: Date.now() });
check(r.status === 409 && r.data.rev === 3, 'device 1 behind: conflict', r);
r = await A('POST', '/api/save/' + SH, { base: 2, full: true, force: true, set: { 'sunnyHill.save.v1': st({ stars: 5 }) }, played_at: Date.now(), summary: 'Bölüm 1 · 5 yıldız' });
check(r.data.rev === 4, 'device 1 wins with force', r);
r = await A2('GET', '/api/save/' + SH);
check(JSON.parse(r.data.keys['sunnyHill.save.v1']).stars === 5 && !r.data.keys['sunnyHill.save.v1.album'], 'force replaced the whole save', r.data);
r = await T('GET', `/api/teacher/backups?id=${aliId}&game=${SH}`);
const conflictBk = (r.data.backups || []).find((x) => x.reason === 'conflict');
check(!!conflictBk && /4 stars/.test(conflictBk.summary), 'the losing copy is a backup', r.data);
r = await A('POST', '/api/backup/' + SH, { keys: { 'sunnyHill.save.v1': st({ stars: 1 }) }, played_at: 1 });
check(r.data.ok === true, 'device copy kept as backup', r);
r = await A('POST', '/api/save/' + SH, { base: 4, del: ['sunnyHill.save.v1'], backup: true, played_at: Date.now() });
check(r.data.rev === 5, 'new game: the main save is removed', r);
r = await T('GET', `/api/teacher/backups?id=${aliId}&game=${SH}`);
check(r.data.backups.some((x) => x.reason === 'new-game' && /5 stars/.test(x.summary)), 'new game: the old save is kept as a backup first', r.data);
r = await A('POST', '/api/save/' + SH, { base: 5, set: { 'sunnyHill.save.v1': st({ stars: 5 }) }, played_at: Date.now(), summary: 'Bölüm 1 · 5 yıldız' });
check(r.data.rev === 6, 'saving again after the new game', r);

// ---- the teacher's list shows progress
r = await T('GET', '/api/teacher/students');
const aliRow = r.data.students.find((x) => x.id === aliId);
check(aliRow.games[SH] && aliRow.games[SH].summary === 'Bölüm 1 · 5 yıldız' && aliRow.games[SH].bytes > 10, 'summary in the list', aliRow);

// ---- restore a backup
r = await T('POST', '/api/teacher/restore', { backup_id: conflictBk.id });
check(r.data.ok && r.data.rev === 7, 'restore', r);
r = await A('GET', '/api/save/' + SH);
check(JSON.parse(r.data.keys['sunnyHill.save.v1']).stars === 4, 'restored copy is the save now', r.data);

// ---- old saves from the old address
const OLD = s.old;
r = await B('POST', '/api/login', { username: 'ayseD', pin: ayse.pin });
check(r.status === 200, 'Ayşe logs in', r);
r = await B('POST', '/api/move/start', { game: SH });
const code = r.data.code;
check(typeof code === 'string' && code.length > 16, 'move code', r);
const move = (origin, b) => fetch(s.site + '/api/move/finish', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8', Origin: origin }, body: JSON.stringify(b) });
let mr = await move('https://evil.example', { code, game: SH, keys: { 'sunnyHill.save.v1': st({ stars: 7 }) } });
check(mr.status === 403, 'move: other sites refused', mr.status);
mr = await move(OLD, { code: 'wrong', game: SH, keys: { 'sunnyHill.save.v1': st({ stars: 7 }) } });
check(mr.status === 403, 'move: wrong code refused', mr.status);
mr = await move(OLD, { code, game: SH, keys: { 'sunnyHill.save.v1': st({ stars: 7, name: 'Ayşe' }), 'sunnyHill.save.v1.album': '{}' } });
let md = await mr.json();
check(mr.status === 200 && md.applied === true && mr.headers.get('access-control-allow-origin') === OLD, 'move: applied, with CORS', md);
mr = await move(OLD, { code, game: SH, keys: {} });
check(mr.status === 403, 'move: a code works once', mr.status);
r = await B('GET', '/api/save/' + SH);
check(r.data.rev === 1 && JSON.parse(r.data.keys['sunnyHill.save.v1']).stars === 7, 'moved save is there', r.data);
r = await B('POST', '/api/move/start', { game: SH });
mr = await move(OLD, { code: r.data.code, game: SH, keys: { 'sunnyHill.save.v1': st({ stars: 1 }) } });
md = await mr.json();
check(md.applied === false, 'move: an account with a save keeps it (old one -> backup)', md);
r = await B('GET', '/api/save/' + SH);
check(JSON.parse(r.data.keys['sunnyHill.save.v1']).stars === 7, 'save unchanged', r.data);

// ---- cross-site posts are refused
r = await A('POST', '/api/save/' + SH, { base: 7, set: {} }, { Origin: 'https://evil.example' });
check(r.status === 403, 'other sites cannot save', r.status);

// ---- new PIN: old one and old logins stop
r = await T('POST', '/api/teacher/pin', { id: aliId });
const pin2 = r.data.pin;
check(/^\d{4}$/.test(pin2) && r.data.username === 'alik', 'new PIN', r);
r = await A('GET', '/api/me');
check(r.status === 401, 'old login ended', r.status);
r = await A('POST', '/api/login', { username: 'alik', pin: pin2 });
check(r.status === 200, 'new PIN works', r);

// ---- a locked game's moment (Word Cup opens on Friday 2026-12-04 at 12:00 in Turkey) and its summary line
const WC = gameById('word-cup'), at = (t) => Date.parse(t);
check(WC && WC.keys.includes('wordcup.career'), 'word-cup is in the list');
check(lockOf(WC, at('2026-12-02T20:00:00+03:00')).days === 2 && lockOf(WC, at('2026-12-02T20:00:00+03:00')).weekday === 'FRIDAY' && lockOf(WC, at('2026-12-02T20:00:00+03:00')).at === '12:00', 'lock: 2 days, FRIDAY, at 12:00', lockOf(WC, at('2026-12-02T20:00:00+03:00')));
check(lockOf(WC, at('2026-12-03T23:59:59+03:00')).locked === true && lockOf(WC, at('2026-12-03T23:59:59+03:00')).days === 1, 'lock: still locked one second before');
check(lockOf(WC, at('2026-12-04T11:59:59+03:00')).locked === true && lockOf(WC, at('2026-12-04T11:59:59+03:00')).days === 0, 'lock: still locked one second before noon');
check(lockOf(WC, at('2026-12-04T12:00:00+03:00')).locked === false && lockOf(WC, at('2027-01-01T00:00:00Z')).locked === false, 'lock: open from Friday 12:00');
check(lockOf(gameById('sunny-hill')).locked === false, 'a game with no "opens" is never locked');
const career = (o) => JSON.stringify(Object.assign({ version: 2, team: 'lions', points: 0, seasons: 2, score: 840 }, o));
check(summaryOf(WC, { 'wordcup.career': career() }) === 'Gold League · Season 3 · Score 840', 'word-cup summary', summaryOf(WC, { 'wordcup.career': career() }));
check(summaryOf(WC, { 'wordcup.career': career({ team: 'muddy', seasons: 0, score: 0 }) }) === 'Village League · Season 1 · Score 0', 'word-cup summary: a new career');
check(summaryOf(WC, {}) === '' && summaryOf(WC, { 'wordcup.career': '{oops' }) === '', 'word-cup summary: no save, broken save');
check(boardName('caglas2') === 'Cagla' && boardName('alik') === 'Ali' && surnameInitial('alik') === 'K.', 'board names: first name only');

// ---- Word Cup's class board (ready, not used by the game yet)
r = await T('POST', '/api/teacher/login', { password: 'ogretmen-test' });
r = await T('GET', '/api/teacher/me');
check(r.status === 200 && r.data.ok === true, 'teacher/me: the teacher');
r = await A2('GET', '/api/teacher/me');
check(r.status === 401, 'teacher/me: a student is not the teacher', r.status);
r = await A2('GET', '/api/wordcup/board');
check(r.status === 401 || r.status === 200, 'board: asked');
r = await client()('GET', '/api/wordcup/board');
check(r.status === 401, 'board: no login, no board', r.status);
r = await A('POST', '/api/login', { username: 'alik', pin: pin2 });
r = await B('POST', '/api/login', { username: 'aysed', pin: ayse.pin });
const Cc = client();
r = await Cc('POST', '/api/login', { username: 'alik2', pin: made[2].pin });
r = await A('GET', '/api/wordcup/board');
check(r.status === 200 && r.data.cls === '2-A' && r.data.students.length === 0, 'board: empty at first', r.data);
r = await A('POST', '/api/wordcup/board', { score: 'x' });
check(r.status === 400, 'board: a score must be a number', r);
r = await A('POST', '/api/wordcup/board', { score: 120.7, look: { skin: 'tan', hair: 'black', style: 'spiky', gender: 'boy', number: 7, evil: '<b>', extra: { a: 1 } } });
check(r.status === 200, 'board: save a score', r);
r = await B('POST', '/api/wordcup/board', { score: 300, look: { skin: 'deep', hair: 'ginger', style: 'long', gender: 'girl', number: 99 } });
r = await Cc('POST', '/api/wordcup/board', { score: 50, look: { skin: 'X Y!', number: 1000 } });
r = await A('POST', '/api/wordcup/board', { score: 120, look: { skin: 'tan', hair: 'black', style: 'spiky', gender: 'boy', number: 7 } });
r = await B('GET', '/api/wordcup/board');
const mine = r.data.students.find((x) => x.score === 120);
check(r.data.students.length === 2 && r.data.students[0].score === 120 && mine && mine.name === 'Ali K.' && JSON.stringify(Object.keys(mine.look).sort()) === '["gender","hair","number","skin","style"]' && mine.look.number === 7,
  'board: the others, best first, a look of five fields, twins told apart', r.data);
check(!JSON.stringify(r.data).includes('alik') && !JSON.stringify(r.data).includes('aysed') && r.data.students.every((x) => !('username' in x) && !('id' in x)), 'board: no usernames or ids go out');
r = await A('GET', '/api/wordcup/board');
check(r.data.students.length === 2 && r.data.students[0].name === 'Ayse' && r.data.students[0].score === 300 && r.data.students[1].name === 'Ali K.' && r.data.students[1].score === 50 && r.data.students[1].look.skin === 'tan' && r.data.students[1].look.number === 10,
  'board: the caller is not in their own list; a bad look becomes the usual one', r.data);
const wrote = s.env.DB.sqlite.prepare('SELECT updated_at FROM wordcup_board WHERE student_id = ?').get(aliId);
await new Promise((ok) => setTimeout(ok, 15));
await A('POST', '/api/wordcup/board', { score: 120, look: { skin: 'tan', hair: 'black', style: 'spiky', gender: 'boy', number: 7 } });
check(s.env.DB.sqlite.prepare('SELECT updated_at FROM wordcup_board WHERE student_id = ?').get(aliId).updated_at === wrote.updated_at, 'board: an unchanged score is not written again');
r = await T('POST', '/api/teacher/students', { cls: '', usernames: ['Nora Z'] });
const nz = r.data.created[0], NZ = client();
await NZ('POST', '/api/login', { username: 'noraz', pin: nz.pin });
await NZ('POST', '/api/wordcup/board', { score: 5 });
r = await NZ('GET', '/api/wordcup/board');
check(r.status === 200 && r.data.students.length === 0 && r.data.cls === '', 'board: a child with no class sees no board', r.data);

// ---- class move, delete
r = await T('POST', '/api/teacher/class', { id: ayseId, cls: '2-B' });
r = await T('GET', '/api/teacher/students');
check(r.data.students.find((x) => x.id === ayseId).cls === '2-B', 'class changed', r.data);
r = await A('GET', '/api/wordcup/board');
check(r.data.students.every((x) => x.name !== 'Ayse'), 'board: a class change takes effect at once', r.data);
r = await T('POST', '/api/teacher/delete', { id: ayseId });
r = await B('GET', '/api/me');
check(r.status === 401, 'deleted account is gone', r.status);
const left = s.env.DB.sqlite.prepare('SELECT (SELECT COUNT(*) FROM save_keys WHERE student_id = ?) + (SELECT COUNT(*) FROM backups WHERE student_id = ?) AS n').get(ayseId, ayseId);
check(left.n === 0, 'its saves and backups are gone', left);
check(s.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM wordcup_board WHERE student_id = ?').get(ayseId).n === 0, 'its board row is gone too');

// ---- the teacher logs out
r = await T('POST', '/api/teacher/logout', {});
r = await T('GET', '/api/teacher/students');
check(r.status === 401, 'teacher logout', r.status);

// ---- tries sent at the same moment are counted one by one
const db = s.env.DB.sqlite, count = (L, status) => L.filter((x) => x.status === status).length;
await T('POST', '/api/teacher/login', { password: 'ogretmen-test' });
r = await T('POST', '/api/teacher/students', { cls: 'X', usernames: ['deneme'] });
const dn = r.data.created[0];
const wrongPins = Array.from({ length: 61 }, (_, i) => String(i).padStart(4, '0')).filter((p) => p !== dn.pin).slice(0, 60);
const tryPin = (pin) => client()('POST', '/api/login', { username: 'deneme', pin });
let many = await Promise.all(wrongPins.map(tryPin));
check(count(many, 401) === 4 && count(many, 429) === 56, 'student: many tries at once, only 5 are looked at', [count(many, 401), count(many, 429)]);
db.prepare('UPDATE students SET fails = 9, locked_until = 0 WHERE username = ?').run('deneme');
r = await tryPin(wrongPins[0]);
check(r.status === 429 && r.data.minutes === 60, 'student: an hour after 10 wrong', r.data);
db.prepare('UPDATE students SET fails = 14, locked_until = 0 WHERE username = ?').run('deneme');
r = await tryPin(wrongPins[0]);
check(r.status === 429 && r.data.minutes === 1440, 'student: a day after 15 wrong', r.data);
db.prepare('UPDATE students SET fails = 4, locked_until = 0 WHERE username = ?').run('deneme');
r = await tryPin(dn.pin);
check(r.status === 200 && db.prepare('SELECT fails, locked_until FROM students WHERE username = ?').get('deneme').fails === 0, 'student: the right PIN on the 5th try still works and clears the count', r.data);

const tryPass = (password) => client()('POST', '/api/teacher/login', { password });
many = await Promise.all(Array.from({ length: 40 }, (_, i) => tryPass('yanlis' + i)));
check(count(many, 401) === 9 && count(many, 429) === 31, 'teacher: many tries at once, only 10 are looked at', [count(many, 401), count(many, 429)]);
r = await tryPass('ogretmen-test');
check(r.status === 429 && r.data.minutes === 10, 'teacher: still locked with the right password', r.data);
db.prepare("UPDATE kv SET v = json_set(v, '$.until', 1) WHERE k = 'teacher_fails'").run();
const T2 = client();
r = await T2('POST', '/api/teacher/login', { password: 'ogretmen-test' });
check(r.status === 200, 'teacher: open again when the lock has passed', r.data);

// ---- a new teacher password ends the older teacher logins
s.env.TEACHER_PASSWORD = 'yeni-ogretmen-sifresi';
r = await T2('GET', '/api/teacher/students');
check(r.status === 401, 'teacher: a login made with the old password has ended', r.status);
r = await T2('POST', '/api/teacher/login', { password: 'yeni-ogretmen-sifresi' });
r = await T2('GET', '/api/teacher/students');
check(r.status === 200, 'teacher: the new password works', r.status);

// ---- Sunny Hill's boards: read out of the cloud saves, behind the login
r = await T2('POST', '/api/teacher/students', { cls: '2-A', usernames: ['caglas', 'omerk', 'caglat', 'bozukb'] });
const kids = r.data.created;
r = await T2('POST', '/api/teacher/students', { cls: 'TEST', usernames: ['denek'] });
kids.push(r.data.created[0]);
const K = [];
for (const k of kids) { const c = client(); await c('POST', '/api/login', { username: k.username, pin: k.pin }); K.push(c); }
const shSave = (c, o) => c('POST', '/api/save/' + SH, { base: 0, played_at: Date.now(), set: { 'sunnyHill.save.v1': typeof o === 'string' ? o :
  JSON.stringify(Object.assign({ v: 1, pid: 'gizli-kimlik', look: { skin: 2, style: 'bob', evil: '<b>' }, wear: { hat: true, crown: true }, unlocked: ['hat'] }, o)) } });
await shSave(K[0], { bname: 'Çağla', isle: { pr: { rounds: 3, right: 20, wrong: 4 } }, school: { stage: 'pass', tt: { plays: 2, r: 15, q: 20 } } });
await shSave(K[1], { bname: 'Kaka', isle: { pr: { rounds: 7 } } });
await shSave(K[2], { name: 'Çağla Test', school: { stage: 'pass' } });
await shSave(K[3], '{bozuk');
await shSave(K[4], { bname: 'Denek', isle: { pr: { rounds: 9 } } });
r = await K[0]('GET', '/api/board/' + SH);
const E = r.data.entries || [];
check(r.status === 200 && r.data.all === true && E.map((x) => x.name).join() === 'Omer,Çağla T.', 'sunny board: the others, most rounds first; own name only; twins told apart; no class A-D, not listed', r.data);
check(E[0].cls === 'A' && E[0].rounds === 7 && E[1].look.school === 1 && E[0].wear.join() === 'hat' && JSON.stringify(Object.keys(E[0].look).sort()) === '["skin","style"]', 'sunny board: only the fields the game draws', E);
r = await K[1]('GET', '/api/board/' + SH);
const mineRow = r.data.entries.find((x) => x.name === 'Çağla S.');
check(!!mineRow && mineRow.look.ttp === 2 && !('ttr' in mineRow.look) && !('ttq' in mineRow.look), 'sunny board: games are shown, right answers are not', r.data);
check(!/caglas|omerk|caglat|gizli-kimlik|<b>|Kaka|username/.test(JSON.stringify(r.data)), 'sunny board: no usernames, ids or typed other names go out', r.data);
r = await client()('GET', '/api/board/' + SH);
check(r.status === 401, 'sunny board: no login, no board', r.status);
r = await K[0]('GET', '/api/teacher/school');
check(r.status === 401, 'school list: not for a student', r.status);
r = await T2('GET', '/api/teacher/school');
const cs = (r.data.students || []).find((x) => x.username === 'caglas');
check(r.status === 200 && r.data.students.length === 2 && cs && cs.plays === 2 && cs.right === 15 && cs.asked === 20 && cs.cls === '2-A', 'school list: who passed, games and answers, for the teacher', r.data);

s.close();
console.log(failed ? `API: ${failed} sorun, ${passed} geçti` : `API: hepsi geçti (${passed})`);
process.exit(failed ? 1 : 0);
