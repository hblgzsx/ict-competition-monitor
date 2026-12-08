import {number} from './model.mjs';

export function compareRanking(rows, baseline) {
  const changes = new Map();
  if (!baseline) return changes;

  for (const row of rows) {
    const old = Object.hasOwn(baseline,row.id) ? baseline[row.id] : null;
    if (!old) {
      changes.set(row.id,{newEntry:true});
      continue;
    }
    const [rank,score] = old;
    const rankDelta = number(rank)&&number(row.rank) ? rank - row.rank : null;
    const scoreDelta = number(score)&&number(row.score) ? Number((row.score - score).toFixed(2)) : null;
    changes.set(row.id,{rankDelta,scoreDelta,newEntry:false});
  }
  return changes;
}

export function meetsChangeFilter(change, filter) {
  if (filter === 'all') return true;
  if (!change) return false;
  switch (filter) {
    case 'changed': return Boolean(change.newEntry || change.rankDelta || change.scoreDelta);
    case 'up': return change.rankDelta > 0;
    case 'down': return change.rankDelta < 0;
    case 'gain': return change.scoreDelta > 0;
    case 'loss': return change.scoreDelta < 0;
    case 'new': return change.newEntry;
    default: return false;
  }
}

export function rankingTarget(rows, own, targetRank) {
  const target = rows.find(row=>row.rank === targetRank);
  if (!own || !target || !number(own.rank)) return {target};
  return {
    target,
    ranks:Math.max(0,own.rank - targetRank),
    points:number(target.score)&&number(own.score) ? Math.max(0,target.score - own.score) : null,
    reached:own.rank <= targetRank,
  };
}

export function rivalCircle(rows, ownId, savedIds, neighbors = 3) {
  const ownIndex = rows.findIndex(row=>row.id === ownId);
  const around = ownIndex < 0 ? [] :
    rows.slice(Math.max(0,ownIndex-neighbors),ownIndex+neighbors+1).filter(row=>row.id!==ownId);
  const byId = new Map(rows.map(row=>[row.id,row]));
  const known = new Set([ownId,...around.map(row=>row.id)]);
  return [
    ...around,...savedIds.filter(id=>!known.has(id)).map(id=>byId.get(id)??{id,rank:null,score:null}),
  ];
}

export function rankBand(rank, count) {
  if (!number(rank) || rank < 1 || count < 1) return '';
  const ratio = rank / count;
  return ratio <= 0.1 ? 'top' : ratio <= 0.25 ? 'upper' : ratio <= 0.5 ? 'mid' : 'lower';
}
