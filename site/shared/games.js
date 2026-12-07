/* The games on the site. One list for everyone: the pages, the little bridge inside each game,
   the server and tasi.html (the page on the old address that brings old saves over).

   A child's save for a game is made of the browser-storage keys listed in `keys`
   (or every key starting with `prefix`). The games themselves are not changed: they keep
   saving where they always did, and the site copies those keys to the cloud and back.

   No imports here and nothing outside this file: build.mjs also turns it into a plain script. */

export const GAMES = [
  {
    id: 'sunny-hill',
    title: 'Sunny Hill',
    tagline: 'Explore the village, speak English!',
    about: "Explore the village and talk to its people in English; sail on to the pirate ship, the Parrot King's island and the school trip.",
    tags: ['3D adventure', 'Units 1–3'],
    cover: '/img/sunny-hill.jpg',
    shots: ['/img/sh-village.jpg', '/img/sh-ship.jpg', '/img/sh-sea.jpg'],          // (the front page's moving preview of the game)
    accent: '#5cb83a',
    keys: ['sunnyHill.save.v1', 'sunnyHill.save.v1.album'],
    main: ['sunnyHill.save.v1'],   // removed only by "New Game": the cloud keeps a backup first
    classParam: 'sinif',          // the game takes the class from ?sinif=A for its boards
    board: true,                  // its class boards come from the site, behind the login (server/api.js shBoard)
    needs3d: true,
    levels: 8,                    // how many levels the game has now (the child's page shows Level n of 8). A new level in the game: raise this
                                  // and add its line to summary() below, then publish the site and run yayinla.mjs
    summary(get) {                // a short line for the teacher's list and the games page
      const s = parse(get('sunnyHill.save.v1'));
      if (!s) return '';
      let lv = 1;
      if (s.lab && s.lab.stage && s.lab.stage !== 'meet') lv = 2;
      if (s.ship && s.ship.stage) lv = 3;
      if (s.sea && s.sea.stage) lv = 4;
      if (s.isle && s.isle.stage) lv = 5;
      if (s.school && s.school.stage) lv = 6;
      if (s.school && s.school.trip && s.school.trip.st) lv = 7;          // (the game makes trip = { st: '' } for everyone)
      if (s.school && s.school.trip && s.school.trip.wk >= 2) lv = 8;          // unit 3, week 2: the Green Islands' south (trip.wk = 2)
      return 'Level ' + lv + ' · ' + stars(s.stars);
    },
  },
  {
    id: 'pocket-quest',
    title: 'Pocket Quest',
    tagline: "Save the things that fell into Grabbo's pocket!",
    about: "Get Bluebird School's things back from Grabbo: run, jump and finish English quests.",
    tags: ['Platformer', 'Units 2–3'],
    cover: '/img/pq-school.jpg',
    shots: ['/img/pq-play.jpg', '/img/pq-school.jpg'],
    accent: '#3f7fd6',
    prefix: 'pq.',
    main: ['pq.unit2.save', 'pq.unit3.save'],
    // A new season on the way: its windows count down to this moment (Turkey's time), then the countdown is simply gone.
    // It opens nothing: the game and the site still have to be published by then. Remove it once the season is out.
    newSeason: '2026-12-11T12:00:00+03:00',
    summary(get) {
      const s2 = parse(get('pq.unit3.save')), s1 = parse(get('pq.unit2.save')), s = s2 || s1;
      if (!s) {          // a finished season takes its save away: the results keep its stars in pq.best (l1, l2)
        const best = parse(get('pq.best'));
        return best && best.l2 ? 'Season 2 finished' : best && best.l1 ? 'Season 1 finished' : '';
      }
      const of = Array.isArray(s.zones) && s.zones.length ? '/' + s.zones.length : '';          // (the save lists every zone of its season)
      return 'Season ' + (s2 ? 2 : 1) + (typeof s.zone === 'number' ? ' · Zone ' + (s.zone + 1) + of : '') + ' · ' + stars(s.stars);
    },
  },
  {
    id: 'word-cup',
    title: 'Word Cup',
    tagline: 'Score goals, learn words!',
    about: 'Start in a village team and play your way up to the Gold League: answer word questions, score goals and win cups.',
    tags: ['Football career', 'Cambridge Primary Path'],
    cover: '/img/word-cup.png',
    shots: ['/img/word-cup.png'],
    accent: '#d99a14',            // gold (the game's own colours are gold and night blue)
    keys: ['wordcup.career', 'wordcup.qstats', 'wordcup.settings', 'wordcup.mute'],
    main: ['wordcup.career'],     // "New career" removes it: the cloud keeps a backup first
    noOld: true,                  // new on this site: it never lived at the old address, so no "old save" question
    // Locked until this moment (Turkey's time). Until then the front page and the child's page show a chained card, /oyna and the
    // game's own page show the lock, and nothing opens by itself on Friday: after the moment the lock is simply gone. A client-side
    // date check (lockOf below): good enough for children, and the teacher opens it early (see site/README.md, "Locked games").
    opens: '2026-12-04T12:00:00+03:00',          // Friday noon, Turkey's time (the owner's choice, 2026-12-02)
    // The game has five leagues (its teams.json: 1 = Gold ... 5 = Village). stages = their names, lowest first: the child's page draws one
    // meter step per league. A new league or season in the game: raise stages / update league below, then publish the site (see README).
    stages: ['Village', 'Town', 'City', 'Silver', 'Gold'],
    levels: 5,
    summary(get) {                // e.g. "Gold League · Season 3 · Score 840" (the career's seasons = seasons finished, so this one is +1)
      const c = parse(get('wordcup.career'));
      if (!c || typeof c.team !== 'string') return '';
      const lg = WORD_CUP_LEAGUE[c.team] || 5;          // (an unknown team: the lowest league)
      return this.stages[5 - lg] + ' League · Season ' + ((c.seasons | 0) + 1) + ' · Score ' + (c.score | 0);
    },
  },
];

// team id -> league (1 = Gold ... 5 = Village), copied from Word Cup's data/teams.json: the save keeps only the team. build.mjs checks every id is in the game.
export const WORD_CUP_LEAGUE = {
  lions: 1, eagles: 1, canaries: 1, storm: 1, croc: 1,
  shark: 2, wolf: 2, owl: 2, rhino: 2, fox: 2,
  penguin: 3, hedgehog: 3, bee: 3, ladybug: 3, bear: 3,
  sunny: 4, bluebird: 4, rocket: 4, cloud: 4, orange: 4,
  muddy: 5, village: 5, banana: 5, frog: 5, turtle: 5,
};

export function gameById(id) {
  for (const g of GAMES) if (g.id === id) return g;
  return null;
}

/* Is a game still locked? { locked: false } or { locked: true, opens: ms, days: calendar days left in Turkey, weekday: 'FRIDAY' }.
   now is a parameter so that Friday can be tested; callers pass nothing. UTC+3 all year, so no local-time maths. */
export function lockOf(g, now) {
  const t = g && g.opens ? Date.parse(g.opens) : 0;
  if (now == null) now = Date.now();
  if (!t || now >= t) return { locked: false };
  const H3 = 3 * 3600000, day = (x) => Math.floor((x + H3) / 86400000);
  return { locked: true, opens: t, at: new Date(t + H3).toISOString().slice(11, 16), days: day(t) - day(now), weekday: ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][new Date(t + H3).getUTCDay()] };
}

export function ownsKey(g, k) {
  k = String(k);
  return g.keys ? g.keys.indexOf(k) >= 0 : !!g.prefix && k.indexOf(g.prefix) === 0;
}

// keys: an object {key: value}, or a function key -> value
function stars(n) { n = n | 0; return n + (n === 1 ? ' star' : ' stars'); }

export function summaryOf(g, keys) {
  try {
    const get = typeof keys === 'function' ? keys : (k) => (keys && keys[k] != null ? keys[k] : null);
    return String((g.summary && g.summary(get)) || '').slice(0, 120);
  } catch (e) {
    return '';
  }
}

function parse(s) {
  try { return s ? JSON.parse(s) : null; } catch (e) { return null; }
}
