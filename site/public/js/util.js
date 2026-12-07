// Small helpers for the site's pages.
export const $ = (id) => document.getElementById(id);

export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function ago(t, lang) {          // 'en' on the children's pages (English); Turkish on the teacher's
  if (!t) return '';
  const d = Date.now() - t, m = 60000, h = 60 * m, day = 24 * h;
  if (lang === 'en') {
    if (d < 2 * m) return 'just now';
    if (d < h) return Math.round(d / m) + ' min ago';
    if (d < day) { const n = Math.round(d / h); return n + (n === 1 ? ' hour ago' : ' hours ago'); }
    if (d < 2 * day) return 'yesterday';
    if (d < 7 * day) return Math.floor(d / day) + ' days ago';
    return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }
  if (d < 2 * m) return 'az önce';
  if (d < h) return Math.round(d / m) + ' dk önce';
  if (d < day) return Math.round(d / h) + ' saat önce';
  if (d < 2 * day) return 'dün';
  if (d < 7 * day) return Math.floor(d / day) + ' gün önce';
  return new Date(t).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
}

export function registerSW() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
}

/* A game that has not opened yet (games.js: opens; lockOf says when): dresses a 16:9 screen that already holds the game's picture
   (.scr on the front page, .cover on the child's page and on /oyna) with the chains, the padlock and "OPENS FRIDAY" (site.css: .locked). */
export function lockWords(L) {
  const d = L.days;
  return { head: 'OPENS ' + L.weekday, sub: 'at ' + L.at + ' · ' + (d <= 0 ? 'today' : d === 1 ? 'tomorrow' : 'in ' + d + ' days') };
}
export function lockDress(el, L) {
  const w = lockWords(L);
  el.classList.add('locked');
  el.insertAdjacentHTML('beforeend', '<i class="chains" aria-hidden="true"></i><i class="padlock" aria-hidden="true"></i><p class="when"><b></b><small></small></p>');
  el.querySelector('.when b').textContent = w.head;
  el.querySelector('.when small').textContent = w.sub;
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', 'Locked. Opens ' + w.head.charAt(6) + w.head.slice(7).toLowerCase() + ', ' + w.sub + '.');
  return el;
}
/* "NEW SEASON IN 3d 21:04:09" under a game window's head, ticking until the moment (games.js: newSeason), then gone. */
export function seasonCountdown(card, g, note) {
  const t = g.newSeason ? Date.parse(g.newSeason) : 0;
  if (!t || Date.now() >= t) return;
  const el = document.createElement('div');
  el.className = 'soon';
  el.innerHTML = '<b>NEW SEASON IN</b><span class="clock" aria-hidden="true"></span><small></small>';
  el.querySelector('small').textContent = note || '';
  const clock = el.querySelector('.clock'), two = (n) => String(n).padStart(2, '0');
  const tick = () => {
    const s = Math.floor((t - Date.now()) / 1000);
    if (s <= 0) { el.remove(); return false; }
    const d = Math.floor(s / 86400);
    clock.textContent = (d ? d + 'd ' : '') + two(Math.floor(s / 3600) % 24) + ':' + two(Math.floor(s / 60) % 60) + ':' + two(s % 60);
    el.setAttribute('aria-label', 'New season in ' + (d ? d + (d === 1 ? ' day' : ' days') : 'a few hours'));
    return true;
  };
  tick();
  card.querySelector('.gwin-head').after(el);
  const timer = setInterval(() => { if (!el.isConnected || !tick()) clearInterval(timer); }, 1000);
}

// the page that shows a lock reloads itself when the moment comes (a day or two ahead: far below setTimeout's limit)
export function reloadAtOpening(L) {
  const ms = L.opens - Date.now() + 1500;
  if (ms > 0 && ms < 2000000000) setTimeout(() => location.reload(), ms);
}
