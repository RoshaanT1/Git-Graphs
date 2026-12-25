// Pure functions over the API's answers. No DOM in here, so it can be unit tested.
// `committers` maps a lower-case repo name to { people: [[login, id, commits], ...] }.

export const TOP = 15; // people shown per project
export const DRAWN = 60; // projects drawn on the graph; the list shows all of them

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
export const committersOf = (committers, repo) => committers[repo.toLowerCase()];

/**
 * The user themself, or a helper account named after them, such as "antfubot".
 * Short usernames are exempt: "talbot" is more likely a person than tal's bot.
 */
const isSelf = (login, user) => same(login, user) || (user.length >= 5 && same(login, `${user}bot`));

/** The user's place in a project's committer list, from 1, or 0 if absent. */
export const placeOf = (login, list) => (list?.people.findIndex(([l]) => same(l, login)) ?? -1) + 1;

/** The user's commits: the repo's own count when known, else the contribution calendar's. */
export function commitsBy(login, project, list) {
  const place = placeOf(login, list);
  return place ? list.people[place - 1][2] : project.commits;
}

/** Projects where sharing the repo plausibly means working together. */
const workedOn = (profile, p, list) => {
  if (!list?.people.length) return false;
  const place = placeOf(profile.login, list);
  return p.own ? place > 0 || p.commits > 0 : place > 0 && place <= TOP;
};

/**
 * Some repos carry another repo's history without being marked as forks: mirrors,
 * translations, hard forks. Counting both would credit everyone twice. Several people
 * having nearly the same large commit counts in both only happens with shared history.
 * For a small team, the same repo name and the very same counts say so too.
 */
function sharesHistory(a, b, login, sameName) {
  const counts = new Map(b.people.map(([l, , n]) => [l, n]));
  let exact = 0, close = 0;
  for (const [l, , n] of a.people) {
    const m = counts.get(l);
    if (!m || same(l, login) || Math.min(n, m) < 20) continue;
    const gap = Math.abs(n - m) / Math.max(n, m);
    if (gap <= 0.01) exact++;
    if (gap <= 0.15 && Math.min(n, m) >= 30) close++;
  }
  const twin = sameName && a.people.length > 1 && a.people.length === b.people.length
    && a.people.every(([l, , n]) => counts.get(l) === n) && a.people.reduce((s, p) => s + p[2], 0) >= 10;
  return twin || exact >= 3 || close >= 4;
}

/** Maps each copied repo to the better known repo it shares history with. */
export function findCopies(profile, committers) {
  const copies = new Map(), kept = [];
  const read = profile.projects.filter((p) => workedOn(profile, p, committersOf(committers, p.repo))).sort((a, b) => b.stars - a.stars || b.own - a.own);
  for (const p of read) {
    const source = kept.find((k) => sharesHistory(committersOf(committers, p.repo), committersOf(committers, k.repo), profile.login, same(p.repo.split('/')[1], k.repo.split('/')[1])));
    if (source) copies.set(p.repo, source.repo); else kept.push(p);
  }
  return copies;
}

/** The projects whose committers are ranked. */
export function countedProjects(profile, committers) {
  const copies = findCopies(profile, committers);
  return profile.projects.filter((p) => !copies.has(p.repo) && workedOn(profile, p, committersOf(committers, p.repo)));
}

/** Everyone else who committed to those projects, most commits first. */
export function rankPeople(profile, committers) {
  const people = new Map();
  for (const p of countedProjects(profile, committers)) {
    for (const [login, id, commits] of committersOf(committers, p.repo).people) {
      if (isSelf(login, profile.login)) continue;
      if (!people.has(id)) people.set(id, { login, id, commits: 0, shared: [] });
      const person = people.get(id);
      person.commits += commits;
      person.shared.push({ repo: p.repo, own: p.own, commits });
    }
  }
  for (const p of people.values()) p.shared.sort((a, b) => b.commits - a.commits);
  return [...people.values()].sort((a, b) => b.commits - a.commits || a.login.localeCompare(b.login));
}

/**
 * Points for each kind of tie, out of 100. Working together counts most.
 *   Commits: up to 45, on a scale where 10 commits is about 15, 100 about 30 and 1,000 the full 45
 *   Shared repos: 5 each, up to 15
 *   Follows: 10 for each direction
 *   Stars: 5 for each of their repos the user starred, up to 10
 *   Forks: 5 for each of the user's repos they forked, up to 10
 */
export function scoreOf({ commits, shared, theyFollow, userFollows, starred, forked }) {
  const code = commits ? Math.round(45 * Math.min(1, Math.log10(1 + commits) / 3) + 5 * Math.min(3, shared.length)) : 0;
  const follows = 10 * (Number(theyFollow === true) + Number(userFollows === true));
  const stars = 5 * Math.min(2, starred.length), forks = 5 * Math.min(2, forked.length);
  return { code, follows, stars, forks, total: code + follows + stars + forks };
}

/** The key under which a single follow check is stored. */
export const followKey = (by, user) => `${by} ${user}`.toLowerCase();

/**
 * Everyone tied to the user in any way, strongest first. `theyFollow` and `userFollows`
 * are true, false, or null when GitHub's list was too long to read and nobody checked.
 */
export function connections(profile, committers, social, checked = {}, forks = null) {
  const all = new Map();
  const get = (login, id) => {
    const key = login.toLowerCase();
    if (!all.has(key)) all.set(key, { login, id, commits: 0, shared: [], starred: [], forked: [] });
    return all.get(key);
  };
  for (const p of rankPeople(profile, committers)) Object.assign(get(p.login, p.id), p);
  const lists = { theyFollow: social?.followers, userFollows: social?.following };
  for (const [side, list] of Object.entries(lists)) {
    for (const [login, id] of list?.people ?? []) get(login, id)[side] = true;
  }
  for (const [repo, login, id] of social?.stars.repos ?? []) get(login, id).starred.push(repo);
  for (const [repo, login, id] of forks?.forks ?? []) if (!get(login, id).forked.includes(repo)) get(login, id).forked.push(repo);
  for (const p of all.values()) {
    p.theyFollow ??= checked[followKey(p.login, profile.login)] ?? (lists.theyFollow?.all ? false : null);
    p.userFollows ??= checked[followKey(profile.login, p.login)] ?? (lists.userFollows?.all ? false : null);
  }
  return [...all.values()].filter((p) => !isSelf(p.login, profile.login)).map((p) => ({ ...p, score: scoreOf(p) }))
    .sort((a, b) => b.score.total - a.score.total || b.commits - a.commits || a.login.localeCompare(b.login));
}
