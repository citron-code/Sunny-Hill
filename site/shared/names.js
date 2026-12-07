/* Usernames: the child's first name and the first letter of the surname, in plain letters
   ("Çağla Şen" -> "caglas"). Typing is forgiving: "Çağla Ş", "cagla s" and "CaglaS" are all "caglas". */

export function canonUser(s) {
  return String(s || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 20);
}

export function suggestUser(fullName) {
  const w = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '';
  const first = canonUser(w[0]);
  const last = w.length > 1 ? canonUser(w[w.length - 1]) : '';
  return (first + last.slice(0, 1)).slice(0, 18);
}

/* How a child is shown on a class board: the first name only. The site keeps no real names, only usernames (first name + the first
   letter of the surname, maybe a number: "caglas", "caglas2"), so the shown name is the username without the number and the surname
   letter, capitalised: "caglas2" -> "Cagla". (An account made from a first name alone would lose its last letter: create accounts from
   the full name.) Turkish letters are already gone from usernames: "Cagla", not "Çağla". */
function stem(username) {
  const u = String(username || '').replace(/\d+$/, '');
  return u.length >= 3 ? u.slice(0, -1) : u;
}
export function boardName(username) {
  const s = stem(username).slice(0, 12);
  return s.charAt(0).toUpperCase() + s.slice(1);
}
// "2-A" -> "A": the section Sunny Hill's boards use (A to D); '' for any other class
export function sectionOf(cls) {
  return (String(cls || '').toLocaleUpperCase('tr-TR').match(/(?:^|[^A-ZÇĞİÖŞÜ])([ABCD])(?![A-ZÇĞİÖŞÜ])/) || [])[1] || '';
}

// The name a child is shown by on Sunny Hill's boards: the one typed in the game when it is their own first name
// (so "Çağla" keeps its letters), else the account's. A child cannot show anyone another or a rude name.
export function shownName(typed, username) {
  const first = boardName(username);
  const t = String(typed || '').replace(/[^\p{L} .'-]/gu, '').trim().split(/\s+/)[0].slice(0, 12);
  return t && canonUser(t) === canonUser(first) ? t : first;
}

// the surname's letter ("caglas" -> "S."), to tell two children of one class with the same first name apart
export function surnameInitial(username) {
  const u = String(username || '').replace(/\d+$/, '');
  return u.length >= 3 ? u.slice(-1).toUpperCase() + '.' : '';
}
