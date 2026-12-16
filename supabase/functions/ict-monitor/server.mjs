import { collectOperator, collectTotal } from "../../../cloudflare/sampler.mjs";
import { mapConcurrent } from "../../../lib/concurrency.mjs";
import { stableOperator } from "../../../lib/collect-resilience.mjs";
import { applyBoardChanges, compactRow } from "../../../lib/supabase-snapshot.mjs";
import operators from "../../../data/operators.json" with { type: "json" };

const parts = ["total", ...operators.map(({id}) => id)];
// Fetch operators first and total right after so total aligns closely with fresh operator snapshots.
const sampleOrder = [...operators.map(({id}) => id), "total"];
const deadline = Date.parse("2027-03-04T16:05:00Z");
const routes = new Map([
  ["/api/total-trend", "total-trend"],
  ["/api/status", "status"], ["/api/latest", "latest"],
  ["/api/archive", "archive"], ["/api/history", "history"], ["/api/rank-baseline", "rank-baseline"],
]);
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "no-store",
};
const reply = (value, status) => Response.json(value, { headers, status });
const rankOrder = (a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity);

function fullSnapshot(packet) {
  const {parts: lookup, boards, times, delta, ...status} = packet;
  const rows = (part) => Object.values(part.rows).sort(rankOrder);
  return {
    ...status,
    boardTimes: times,
    schemaVersion: 1,
    contest: lookup.total.metadata.contest,
    total: rows(lookup.total),
    operators: operators.map(({id}) => ({
      ...lookup[id].metadata, capturedAt: times[id], rows: rows(lookup[id]),
    })),
  };
}

function publicResponse(value, request) {
  const body = JSON.stringify(value);
  if (body.length < 16384 || !request.headers.get("Accept-Encoding")?.includes("gzip")) {
    return new Response(body, { headers: {...headers, "Content-Type": "application/json"} });
  }
  const compressed = new Blob([body]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(compressed, {headers: {
    ...headers, "Content-Type": "application/json", "Content-Encoding": "gzip", Vary: "Accept-Encoding",
  }});
}

function historyResponse(packet, first, load, request) {
  const encoder = new TextEncoder();
  let page = first;
  let comma = "";
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify(packet).slice(0,-1) + ',"submissions":{'));
    },
    async pull(controller) {
      try {
        if (!page) page = await load();
        const members = JSON.stringify(page.submissions).slice(1,-1);
        if (members) {
          controller.enqueue(encoder.encode(comma + members));
          comma = ",";
        }
        if (!page.cursor) {
          controller.enqueue(encoder.encode("}}"));
          controller.close();
        }
        page = null;
      } catch (error) {
        controller.error(error);
      }
    },
  });
  const responseHeaders = {...headers, "Content-Type": "application/json", Vary: "Accept-Encoding"};
  if (!request.headers.get("Accept-Encoding")?.includes("gzip")) return new Response(stream,{headers:responseHeaders});
  return new Response(stream.pipeThrough(new CompressionStream("gzip")),{
    headers:{...responseHeaders,"Content-Encoding":"gzip"},
  });
}

function createWriteQueue() {
  let tail = Promise.resolve();
  return (task) => {
    const next = tail.then(task, task);
    tail = next.catch(() => {});
    return next;
  };
}

export function serveMonitor({projectUrl, serviceKey, cronSecret, standbyToken, fetcher = fetch}) {
  let statusCache = null;
  let snapshotCache = null;
  let snapshotPromise = null;

  function invalidateCaches() {
    statusCache = null;
  }

  async function rpc(name, args) {
    const auth = {apikey: serviceKey, "Content-Type": "application/json"};
    if (!serviceKey.startsWith("sb_secret_")) auth.Authorization = "Bearer " + serviceKey;
    const response = await fetcher(projectUrl + "/rest/v1/rpc/ict_monitor_" + name, {
      method: "POST",
      headers: auth,
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      const details = await response.json().catch(() => ({}));
      const message = typeof details.message === "string" ? details.message.slice(0,180) : "";
      console.error(JSON.stringify({kind:"ict-database-error", method:name, status:response.status, code:details.code, message}));
      const error = Error("数据库请求 " + name + " HTTP " + response.status);
      error.status = response.status;
      error.diagnostic = {code:details.code, message};
      throw error;
    }
    return response.json();
  }

  async function readStatusCached() {
    const now = Date.now();
    if (statusCache && now - statusCache.at < 5000) return statusCache.value;
    const packet = await rpc("read", {p_since: null, p_mode: "status"});
    if (packet.boards === parts.length) statusCache = {at: now, value: packet};
    return packet;
  }

  async function loadFullSnapshot() {
    const status = await readStatusCached();
    if (status.boards !== parts.length) return {initializing: true};
    if (snapshotCache?.revision === status.revision) {
      return applyBoardChanges(snapshotCache, {...status, parts: {}});
    }
    if (snapshotPromise) return snapshotPromise;
    snapshotPromise = (async () => {
      if (snapshotCache?.revision) {
        const delta = await rpc("read", {p_since: snapshotCache.revision, p_mode: "latest"});
        if (delta.boards !== parts.length) return {initializing: true};
        if (delta.delta) {
          snapshotCache = applyBoardChanges(snapshotCache, delta);
          statusCache = {at: Date.now(), value: {...status, ...delta, parts: undefined}};
          return snapshotCache;
        }
        snapshotCache = fullSnapshot(delta);
        return snapshotCache;
      }
      // Assemble cold snapshot in small per-board reads so Postgres never builds a 7MB+ single JSONB datum.
      const boardPackets = await mapConcurrent(parts, 3, (id) =>
        rpc("read", {p_since: null, p_mode: "latest", p_board: id}),
      );
      const latestMeta = boardPackets.at(-1);
      if (latestMeta.boards !== parts.length) return {initializing: true};
      const combined = {
        ...latestMeta,
        delta: false,
        parts: Object.fromEntries(parts.map((id, i) => [id, boardPackets[i].parts?.[id]])),
      };
      if (parts.some((id) => !combined.parts[id])) {
        throw Error("分榜装配不完整");
      }
      snapshotCache = fullSnapshot(combined);
      return snapshotCache;
    })().finally(() => {
      snapshotPromise = null;
    });
    return snapshotPromise;
  }

  async function ingestWithRetry(args, signal) {
    try {
      return await rpc("ingest", args);
    } catch (error) {
      if (signal?.aborted || (error.status && error.status < 500)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (signal?.aborted) throw error;
      return rpc("ingest", args);
    }
  }

  async function acceptStandby(request) {
    if (Date.now() > deadline) return reply({stopped:true});
    const state = await rpc("standby_state", {});
    if (request.method === "GET" || !state.needed) return reply(state);
    const input = request.body.pipeThrough(new DecompressionStream("gzip"));
    const snapshot = await new Response(input).json();
    const {total, contest, capturedAt} = snapshot;
    const boards = [{id:"total", capturedAt, rows:total, metadata:{contest}}];
    for (const operator of operators) {
      const board = snapshot.operators?.find(item => item.id === operator.id);
      if (!board?.cases?.length || board.collectionError) return reply({error:"Incomplete operator"},400);
      boards.push({id:operator.id, capturedAt:board.capturedAt, rows:board.rows,
        metadata:{...operator, cases:board.cases}});
    }
    for (const board of boards) {
      const age = Date.now() - Date.parse(board.capturedAt);
      const rows = board.rows;
      if (!Number.isFinite(age) || age < -30000 || age > 180000 ||
          !Array.isArray(rows) || !rows.length || rows.some(row => !row.id) ||
          new Set(rows.map(row => row.id)).size !== rows.length) {
        return reply({error:"Invalid or expired board",id:board.id},400);
      }
    }
    const token = crypto.randomUUID();
    if (!await rpc("lease", {p_token:token,p_acquire:true})) return reply({busy:true},409);
    try {
      let saved = 0;
      for (const board of boards) {
        try {
          if (await ingestWithRetry({p_token:token, p_id:board.id, p_at:board.capturedAt,
            p_metadata:{...board.metadata,standby:"github"},
            p_rows:board.id === "total" ? board.rows : board.rows.map(compactRow),
            p_error:null})) {
            saved++;
          }
        } catch (error) {
          console.error(board.id, error.message);
        }
      }
      invalidateCaches();
      return reply({saved});
    } finally {
      await rpc("lease", {p_token:token,p_acquire:false});
    }
  }

  async function sample() {
    if (Date.now() > deadline) return reply({stopped: "contest-ended"});
    const state = await rpc("standby_state", {});
    let probe;
    if (state.allFailed || state.active) {
      // Probe before taking the writer lease, so a stalled upstream cannot block the relay.
      try {
        probe = await collectTotal({fetcher:(url,options) => fetcher(url,{
          ...options,signal:AbortSignal.timeout(10000),
        })});
      } catch (error) {
        return reply({standby:true,reason:error.message});
      }
    }
    const token = crypto.randomUUID();
    if (!await rpc("lease", {p_token: token, p_acquire: true})) return reply({skipped: "previous-cycle-running"});
    const cutoff = AbortSignal.timeout(50000);
    const sourceFetch = (url, options) => fetcher(url, {...options, signal: AbortSignal.any([cutoff, options.signal])});
    const startedAt = new Date().toISOString();
    const enqueueWrite = createWriteQueue();
    try {
      const results = await mapConcurrent(sampleOrder, 1, async (id, index) => {
        if (index > 0 && !cutoff.aborted) await new Promise((resolve) => setTimeout(resolve, 150));
        const meta = operators.find(operator => operator.id === id);
        const parameters = {p_id: id, p_token: token};
        try {
          if (id === "total") {
            const {capturedAt, contest, total} = probe ?? await stableOperator(
              {id: "total"},
              () => collectTotal({fetcher: sourceFetch}),
              null,
              {attempts: 2, delayMs: 250, signal: cutoff},
            );
            if (new Set(total.map(row => row.id)).size !== total.length || total.some(row => !row.id)) {
              throw Error("总榜队伍标识异常");
            }
            const rows = total.map(({id,name,score,rank,passCount,attemptCount,submissionCount}) => ({
              id,name,score,rank,passCount,attemptCount,submissionCount,
            }));
            const saved = await enqueueWrite(() => ingestWithRetry(
              {...parameters, p_at: capturedAt, p_metadata: {contest}, p_rows: rows, p_error: null},
              cutoff,
            ));
            return {id, ok: saved, rows: rows.length};
          }
          const {rows, capturedAt, ...metadata} = await stableOperator(
            meta,
            (item) => collectOperator(item, {fetcher: sourceFetch, pageConcurrency: 3}),
            null,
            {attempts: 3, delayMs: 300, signal: cutoff},
          );
          const saved = await enqueueWrite(() => ingestWithRetry(
            {...parameters, p_at: capturedAt, p_metadata: metadata, p_rows: rows.map(compactRow), p_error: null},
            cutoff,
          ));
          return {id, ok: saved, rows: rows.length};
        } catch (error) {
          const message = String(error.message).slice(0,300);
          try {
            await enqueueWrite(() => rpc("ingest", {
              ...parameters, p_at: startedAt, p_metadata: null, p_rows: [],
              p_error: {at: new Date().toISOString(), message},
            }));
          } catch (writeError) {
            console.error(writeError.message);
          }
          return {id, ok: false, error: message, diagnostic: error.diagnostic};
        }
      });
      invalidateCaches();
      console.info(JSON.stringify({kind: "ict-supabase-sample", startedAt, results}));
      return reply({startedAt, results}, results.every(result => result.ok) ? 200 : 503);
    } finally {
      try { await rpc("lease", {p_token: token, p_acquire: false}); }
      catch (error) { console.error(error.message); }
    }
  }

  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/(?:functions\/v1\/)?ict-monitor(?=\/|$)/, "");
    if (request.method === "OPTIONS") return new Response(null, {headers});
    if (path === "/internal/standby" && ["POST","GET"].includes(request.method)) {
      if (!standbyToken || request.headers.get("Authorization") !== "Bearer " + standbyToken) {
        return reply({error:"Unauthorized"},401);
      }
      try { return await acceptStandby(request); }
      catch (error) { return reply({error:error.message},503); }
    }
    if (path === "/internal/sample" && request.method === "POST") {
      if (!cronSecret || request.headers.get("Authorization") !== "Bearer " + cronSecret) return reply({error: "Unauthorized"}, 401);
      try { return await sample(); }
      catch (error) { return reply({error: error.message}, 503); }
    }
    if (request.method !== "GET" || !routes.has(path)) return reply({error: "Not found"}, 404);
    try {
      const mode = routes.get(path);
      if (mode === "total-trend") {
        const teams = url.searchParams.getAll("team");
        const target = Number(url.searchParams.get("target"));
        const since = url.searchParams.get("since");
        if (!teams.length || teams.length > 5 || teams.some(id => !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) ||
            !Number.isInteger(target) || target < 1 || target > 100000 ||
            (since !== null && !Number.isFinite(Date.parse(since)))) {
          return reply({error:"Invalid total trend parameters"},400);
        }
        const samples = await rpc("total_trend", {
          p_teams:teams, p_target:target, p_since:since,
        });
        return publicResponse({samples},request);
      }
      if (mode === "rank-baseline") {
        const board = url.searchParams.get("board"), period = url.searchParams.get("period");
        const at = Date.parse(url.searchParams.get("at"));
        if (!parts.includes(board) || !["previous", "hour", "yesterday"].includes(period) || !Number.isFinite(at)) {
          return reply({error: "Invalid board comparison"}, 400);
        }
        const baseline = await rpc("rank_baseline", {p_board:board,p_at:new Date(at).toISOString(),p_period:period});
        return publicResponse(baseline,request);
      }
      if (mode === "status") {
        const packet = await readStatusCached();
        if (packet.boards !== parts.length) return reply({error: "榜单初始化中"}, 503);
        return publicResponse(packet, request);
      }
      const since = mode === "latest" || mode === "history" ? url.searchParams.get("since") : null;
      if (mode === "latest" && !since) {
        const snapshot = await loadFullSnapshot();
        if (snapshot.initializing) return reply({error: "榜单初始化中"}, 503);
        return publicResponse(snapshot, request);
      }
      if (mode === "archive") {
        const [snapshot, historyMeta] = await Promise.all([
          loadFullSnapshot(),
          rpc("read", {p_since: null, p_mode: "history"}),
        ]);
        if (snapshot.initializing || historyMeta.boards !== parts.length) return reply({error: "榜单初始化中"}, 503);
        let cursor = "";
        const load = async () => {
          const page = await rpc("history_page", {p_since: null, p_after: cursor});
          cursor = page.cursor;
          return page;
        };
        const first = await load();
        return historyResponse({...snapshot, events: historyMeta.events}, first, load, request);
      }
      const packet = await rpc("read", {p_since: since, p_mode: mode});
      if (packet.boards !== parts.length) return reply({error: "榜单初始化中"}, 503);
      if (mode === "history") {
        if (since && since === packet.historyRevision) {
          return publicResponse({...packet, submissions: {}}, request);
        }
        let cursor = "";
        const load = async () => {
          const page = await rpc("history_page", {p_since:since,p_after:cursor});
          cursor = page.cursor;
          return page;
        };
        const first = await load();
        return historyResponse(packet, first, load, request);
      }
      if (mode === "latest" && !packet.delta) {
        return publicResponse(fullSnapshot(packet), request);
      }
      return publicResponse(packet, request);
    } catch (error) {
      return reply({error: error.message}, 503);
    }
  };
}
