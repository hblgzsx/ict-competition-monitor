const sorted = rows => [...rows].sort((a,b)=>(a.rank??Infinity)-(b.rank??Infinity));

function trimTrailing(list, sentinel) {
  if (!Array.isArray(list)) return list;
  let end = list.length;
  while (end > 0 && list[end - 1] === sentinel) end--;
  return end === list.length ? list : list.slice(0, end);
}

export function compactRow(row) {
  if (!row || (!Array.isArray(row.times) && !Array.isArray(row.statuses))) return row;
  const times = trimTrailing(row.times, null);
  const statuses = trimTrailing(row.statuses, 'Hidden');
  if (times === row.times && statuses === row.statuses) return row;
  return {...row, times, statuses};
}

function updateRows(rows, patch) {
  if (!Object.keys(patch).length) return rows;
  const byId = new Map(rows.map(row => [row.id,row]));
  for (const [id, row] of Object.entries(patch)) {
    if (row === null) byId.delete(id);
    else byId.set(id,row);
  }
  return sorted(byId.values());
}

export function applyBoardChanges(previous, packet) {
  const {parts, times, capturedAt, revision, historyRevision, collection} = packet;
  const total = parts.total;
  return {
    ...previous, capturedAt, revision, historyRevision, collection, boardTimes:times,
    contest: total?.metadata.contest ?? previous.contest,
    total: total ? updateRows(previous.total,total.rows) : previous.total,
    operators: previous.operators.map(operator => {
      const update = parts[operator.id];
      return {
        ...operator, ...update?.metadata,
        capturedAt: times[operator.id] ?? operator.capturedAt,
        rows: update ? updateRows(operator.rows,update.rows) : operator.rows,
      };
    }),
  };
}

export function applyHistoryChanges(previous, packet) {
  if (!packet.delta || !previous) return packet;
  const events = new Map((previous.events ?? []).map(event => [eventKey(event),event]));
  for (const event of packet.events ?? []) events.set(eventKey(event),event);
  return {
    ...packet,
    startedAt: packet.startedAt ?? previous.startedAt,
    submissions: {...(previous.submissions ?? {}), ...(packet.submissions ?? {})},
    events: [...events.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)),
  };
}

const eventKey = event => JSON.stringify([event.operatorId,event.caseId,Date.parse(event.at)]);
