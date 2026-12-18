// As planilhas registram horários de Brasília sem fuso; a leitura precisa usar o mesmo fuso do navegador.
process.env.TZ = "America/Sao_Paulo";
import { firestore } from "../lib/firebase.mjs";
import { loadDataset } from "../lib/dataset.mjs";
import { sourceFiles, loadSheet } from "../lib/sheets.mjs";
import { loadForServing, requestRefresh, readSnapshot, readLastError, isSnapshotStale, FREQUENT_KINDS } from "../lib/snapshots.mjs";
import { toIsoDay, defaultRoadDateRange } from "../lib/geport.mjs";
import { authorize, denied, ACTIONS } from "../lib/access.mjs";
import { alertsFor } from "../lib/alerts.mjs";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (value, status = 200, extra = {}) => new Response(JSON.stringify(value), { status, headers: { ...headers, ...extra, "Content-Type": "application/json; charset=utf-8" } });

let datasetReader = kind => loadDataset(firestore(), kind);
/** Só para testes: troca a leitura de reserva do Firestore. */
export function useFallbackReader(reader) {
  datasetReader = reader || (kind => loadDataset(firestore(), kind));
}

function operationMonth(value) {
  if (typeof value !== "string") return null;
  const match = /^(20\d\d)-(0[1-9]|1[0-2])/.exec(value);
  if (!match) return null;
  if (!/[zZ]$/.test(value)) return { year: Number(match[1]), month: Number(match[2]) };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).formatToParts(date);
  return { year: Number(parts.find(part => part.type === "year")?.value), month: Number(parts.find(part => part.type === "month")?.value) };
}

export function normalizeOperations(data) {
  const activeIds = new Set((data.activeRecords || []).map(row => row.id));
  const stillBerthed = (data.records || []).filter(row => !row.berthEnd && row.berthStart);
  data.activeRecords ||= [];
  data.activeRecords.push(...stillBerthed.filter(row => !activeIds.has(row.id)).map(row => ({
    id: row.id, vessel: row.vessel, year: new Date(row.berthStart).getFullYear(), month: new Date(row.berthStart).getMonth() + 1,
    berthStart: row.berthStart, operationStart: row.operationStart, berth: row.berth, operation: row.operation,
    cargo: row.cargo, partialTons: row.tons
  })));
  data.records = (data.records || []).filter(row => row.berthEnd || !row.berthStart);
  for (const row of [...data.records, ...data.activeRecords]) {
    const period = operationMonth(row.operationStart || row.berthStart);
    if (period) Object.assign(row, period);
  }
  const byVessel = new Map();
  for (const row of data.records) {
    const key = String(row.vessel || "").trim().toUpperCase();
    if (!byVessel.has(key)) byVessel.set(key, []);
    byVessel.get(key).push(row);
  }
  for (const row of [...(data.gusaRecords || []), ...(data.gusaActiveRecords || [])]) {
    if (!row.operationStart) {
      const candidates = byVessel.get(String(row.vessel || "").trim().toUpperCase()) || [];
      const departure = Date.parse(row.departure || "");
      const matched = candidates.filter(item => item.operationStart).sort((a, b) =>
        Math.abs(Date.parse(a.berthEnd || a.operationEnd) - departure) - Math.abs(Date.parse(b.berthEnd || b.operationEnd) - departure))[0];
      if (matched) row.operationStart = matched.operationStart;
    }
    const period = operationMonth(row.operationStart || row.berthStart);
    if (period) Object.assign(row, period);
  }
  return data;
}

/* Data do último registro de cada base: mostra se a planilha está sendo alimentada.
   Navios: atracação ou início de operação mais recente (datas futuras, provável digitação, são ignoradas).
   Descarga: último dia com descarga FINALIZADO. */
export function operationsLastRecord(data, now = Date.now()) {
  let latest = null;
  for (const row of [...(data.records || []), ...(data.activeRecords || [])]) {
    for (const value of [row.berthStart, row.operationStart]) {
      const time = Date.parse(value || "");
      if (Number.isFinite(time) && time <= now + 86400000 && (latest === null || time > latest)) latest = time;
    }
  }
  return latest === null ? null : new Date(latest).toISOString();
}

export function dischargeLastRecord(data) {
  return (data.dischargeDays || []).reduce((max, row) => typeof row.date === "string" && row.date > (max || "") ? row.date : max, null);
}

const withLastRecord = (kind, data) => ({ ...data, files: sourceFiles(kind), lastRecordAt: kind === "operations" ? operationsLastRecord(data) : dischargeLastRecord(data) });

/* Se o Google estiver fora do ar ou faltar permissão, o painel entrega a última base salva no Firestore com aviso. */
async function fallbackDataset(kind, error) {
  let data = null;
  try { data = await datasetReader(kind); } catch { /* Firestore opcional */ }
  if (!data) return null;
  return { ...data, origin: "fallback", fallbackReason: error.message };
}

/* Leitura só do que já está guardado (Netlify Blobs ou Firestore) para não disparar requisições no /api/alertas. */
async function readCachedForAlerts(kind) {
  let snapshot = await readSnapshot(kind);
  let fromFirestore = false;
  if (!snapshot) {
    try { snapshot = await datasetReader(kind); fromFirestore = Boolean(snapshot); } catch { snapshot = null; }
  }
  if (!snapshot) return null;
  const lastError = await readLastError(kind).catch(() => null);
  if (lastError && Date.parse(lastError.at || 0) >= Date.parse(snapshot.generatedAt || 0) && (fromFirestore || isSnapshotStale(kind, snapshot))) {
    return { ...snapshot, origin: "fallback", fallbackReason: lastError.message };
  }
  return snapshot;
}

/* Aba Equipe: dados da planilha da equipe (somente leitura), com reserva no Firestore se o Google falhar. */
async function teamData(request) {
  const access = await authorize(request, ACTIONS.readTeam);
  if (!access.allowed) return denied(access, headers);
  try {
    return json({ ...(await loadForServing("team")), files: sourceFiles("team") });
  } catch (error) {
    console.error("Falha ao ler a planilha da equipe no Google:", error);
    const cached = await fallbackDataset("team", error);
    if (cached) return json({ ...cached, files: sourceFiles("team") });
    return json({ error: `Não foi possível ler a planilha da equipe: ${error.message}` }, 502);
  }
}

export default async function handler(request) {
  const url = new URL(request.url);
  const path = url.pathname;
  // Todas as rotas exigem login (ponto único: netlify/lib/access.mjs).
  if (request.method === "GET" && (path === "/api/data" || path === "/api/discharge")) {
    const kind = path === "/api/data" ? "operations" : "discharge";
    const access = await authorize(request, kind === "operations" ? ACTIONS.readOperations : ACTIONS.readDischarge);
    if (!access.allowed) return denied(access, headers);
    const finish = data => withLastRecord(kind, kind === "operations" ? normalizeOperations(data) : data);
    try {
      return json(finish(await loadForServing(kind)));
    } catch (error) {
      console.error(`Falha ao ler a planilha (${kind}) no Google:`, error);
      const cached = await fallbackDataset(kind, error);
      if (cached) return json(finish(cached));
      return json({ error: `Não foi possível ler a planilha (${kind}): ${error.message}` }, 502);
    }
  }
  if (request.method === "POST" && path === "/api/refresh") {
    // Aceita só pedidos vindos da própria página.
    const origin = request.headers.get("origin");
    const allowedHosts = [url.host, request.headers.get("host"), request.headers.get("x-forwarded-host")].filter(Boolean);
    if (origin && !allowedHosts.includes(new URL(origin).host)) return json({ error: "Origem não permitida." }, 403);
    try {
      // ?base=equipe relê só a planilha da equipe, ?base=compras só o Controle de RMS, ?base=producao só Produção e ?base=rodoviaria só Geport Rodoviária.
      const base = url.searchParams.get("base");
      const own = {
        equipe: { kind: "team", action: ACTIONS.refreshTeam },
        compras: { kind: "purchases", action: ACTIONS.readPurchases },
        producao: { kind: "production", action: ACTIONS.readProduction },
        rodoviaria: { kind: "road", action: ACTIONS.readRoad },
        sof: { kind: "sof", action: ACTIONS.readSof }
      }[base];
      const access = await authorize(request, own ? own.action : ACTIONS.refreshData);
      if (!access.allowed) return denied(access, headers);
      const result = await requestRefresh({ kinds: own ? [own.kind] : FREQUENT_KINDS });
      const status = result.status === "refreshed" || result.status === "recent" ? 200 : result.status === "running" ? 409 : 502;
      return json(result, status);
    } catch (error) {
      console.error("Falha ao atualizar as bases:", error);
      return json({ status: "error", error: "Não foi possível atualizar as bases agora." }, 502);
    }
  }
  if (request.method === "GET" && path === "/api/equipe") return teamData(request);
  if (request.method === "GET" && path === "/api/rodoviaria") {
    const access = await authorize(request, ACTIONS.readRoad);
    if (!access.allowed) return denied(access, headers);
    const defaults = defaultRoadDateRange();
    const rawStart = (url.searchParams.get("data_inicio") || url.searchParams.get("de") || "").trim();
    const rawEnd = (url.searchParams.get("data_termino") || url.searchParams.get("ate") || "").trim();
    const startDate = rawStart ? toIsoDay(rawStart) : defaults.start;
    const endDate = rawEnd ? toIsoDay(rawEnd) : defaults.end;
    if (!startDate || !endDate) {
      return json({ error: "Parâmetro de data inválido (use DD/MM/YYYY ou YYYY-MM-DD)." }, 400);
    }
    if (startDate > endDate) {
      return json({ error: "A data inicial não pode ser maior que a data final." }, 400);
    }
    const customRange = startDate !== defaults.start || endDate !== defaults.end;
    const force = url.searchParams.get("force") === "1";
    try {
      if (!customRange && !force) return json(await loadForServing("road"));
      return json(await loadSheet("road", { force, startDate, endDate }));
    } catch (error) {
      console.error("Falha ao consultar a frente rodoviária no Geport:", error);
      const cached = await fallbackDataset("road", error);
      if (cached) return json(cached);
      return json({ error: `Não foi possível consultar a programação rodoviária: ${error.message}` }, 502);
    }
  }
  if (request.method === "GET" && path === "/api/producao") {
    const access = await authorize(request, ACTIONS.readProduction);
    if (!access.allowed) return denied(access, headers);
    try {
      return json(await loadForServing("production"));
    } catch (error) {
      console.error("Falha ao ler as planilhas de produção:", error);
      return json({ error: `Não foi possível consultar a produção agora: ${error.message}` }, 502);
    }
  }
  if (request.method === "GET" && path === "/api/compras") {
    const access = await authorize(request, ACTIONS.readPurchases);
    if (!access.allowed) return denied(access, headers);
    try {
      return json({ ...(await loadForServing("purchases")), files: sourceFiles("purchases") });
    } catch (error) {
      console.error("Falha ao ler o Controle de RMS no Google:", error);
      const cached = await fallbackDataset("purchases", error);
      if (cached) return json({ ...cached, files: sourceFiles("purchases") });
      return json({ error: `Não foi possível ler o Controle de RMS: ${error.message}` }, 502);
    }
  }
  if (request.method === "GET" && path === "/api/alertas") {
    const access = await authorize(request, ACTIONS.readAlerts);
    if (!access.allowed) return denied(access, headers);
    const alerts = await alertsFor(access.user, {
      readOperations: () => readCachedForAlerts("operations"),
      readDischarge: () => readCachedForAlerts("discharge"),
      readPurchases: () => readCachedForAlerts("purchases"),
      readTeam: () => readCachedForAlerts("team")
    });
    return json({ alerts, checkedAt: new Date().toISOString() });
  }
  return json({ error: "Rota não encontrada." }, 404);
}

export const config = { path: ["/api/data", "/api/discharge", "/api/producao", "/api/rodoviaria", "/api/refresh", "/api/equipe", "/api/alertas", "/api/compras"] };
