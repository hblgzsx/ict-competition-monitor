import {number,valid} from './model.mjs';

export const HOUR_MS = 3600000;

export const submissionName = row => row.submitter?.trim() || '';

// The archive already consolidates repeated observations by operator, team and submission ID.
export function submissionCounts(rows, byPerson, now = Date.now()) {
  const day = 24 * HOUR_MS;
  const midnight = Math.floor((now + 8 * HOUR_MS) / day) * day - 8 * HOUR_MS;
  const groups = new Map();
  for (const row of rows) {
    const person = submissionName(row);
    const key = byPerson ? JSON.stringify([row.id, person]) : row.id;
    let entry = groups.get(key);
    if (!entry) {
      entry = {id:row.id, name:row.name, person:byPerson ? person : null,
        count:0, today:0, passed:0, latest:null, operators:new Set(), members:new Set()};
      groups.set(key, entry);
    }
    entry.count++;
    if (person && !byPerson) entry.members.add(person);
    if (row.operatorId) entry.operators.add(row.operatorId);
    if (/^pass$/i.test(row.status)) entry.passed++;
    const at = Date.parse(row.submittedAt);
    if (at >= midnight && at <= now) entry.today++;
    if (Number.isFinite(at) && (entry.latest === null || at > entry.latest)) {
      entry.latest = at;
      entry.name = row.name;
    }
  }
  return [...groups.values()].sort((a,b) => b.count - a.count || (b.latest ?? 0) - (a.latest ?? 0));
}

export function teamCaseGaps(operators, teamId) {
  const gaps = [];
  for (const operator of operators) {
    const team = operator.rows.find(row => row.id === teamId);
    if (!team) continue;
    for (const point of operator.cases) {
      if (point.hidden || point.unavailable || !valid(point.tbest)) continue;
      const elapsed = team.times?.[point.index - 1];
      if (valid(elapsed) && elapsed - point.tbest > 1e-8) {
        gaps.push({operator, point, elapsed, ratio:elapsed / point.tbest});
      }
    }
  }
  return gaps.sort((a,b) => b.ratio - a.ratio);
}

export function topScores(rows, ownId, limit = 6) {
  const scored = rows.filter(row => number(row.score));
  const leaders = scored.slice(0,limit);
  const own = ownId && scored.find(row => row.id === ownId);
  if (own && !leaders.some(row => row.id === ownId)) leaders.push(own);
  return leaders;
}

export function submissionActivity(rows, now) {
  const lastHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const hours = Array.from({length:24},(_,index) => ({
    start:lastHour - (23 - index) * HOUR_MS, rows:[],
  }));
  for (const row of rows) {
    const submittedAt = Date.parse(row.submittedAt);
    if (!number(submittedAt) || submittedAt > now || submittedAt < hours[0].start) continue;
    const index = Math.floor((submittedAt - hours[0].start) / HOUR_MS);
    hours[index].rows.push(row);
  }
  return hours;
}

export function activeTeams(rows) {
  const counts = new Map();
  for (const row of rows) {
    const entry = counts.get(row.id);
    if (entry) entry.count++;
    else counts.set(row.id,{id:row.id,name:row.name,count:1});
  }
  return [...counts.values()].sort((a,b) => b.count - a.count || a.name.localeCompare(b.name,'zh-CN'));
}
