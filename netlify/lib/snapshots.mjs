/* Última leitura das planilhas, guardada no Netlify Blobs e replicada no Firestore como reserva.
   - Quem abre o painel recebe essa cópia na hora, sem esperar a consulta ao Google.
   - A função agendada (refresh-scheduled.mjs) relê navios, indicadores, compras e produção a cada 6 horas e a equipe 1 vez por dia.
   - O botão "Atualizar dados" relê na hora, com intervalo mínimo entre leituras.
   Fora do Netlify (testes e servidor local) usa um armazenamento em memória. */
import { getStore } from "@netlify/blobs";
import { loadSheet } from "./sheets.mjs";
import { withChangeLog } from "./changes.mjs";
import { firestore } from "./firebase.mjs";
import { saveDataset } from "./dataset.mjs";
import { defaultRoadDateRange, GEPORT_CONTRACT_CODE, GEPORT_DEFAULT_SITUACAO } from "./geport.mjs";

/* Sempre uma leitura nova do Google (sem o cache curto em memória de sheets.mjs). */
async function freshSheet(kind) {
  if (kind === "sof") {
    const ops = (await readSnapshot("operations")) || (await loadForServing("operations").catch(() => null));
    const operationsRecords = [...(ops?.records || []), ...(ops?.activeRecords || [])];
    return loadSheet("sof", { force: true, operationsRecords });
  }
  return loadSheet(kind, { force: true });
}

export const KINDS = ["operations", "discharge", "team", "purchases", "production", "road", "sof"];
/** Bases relidas a cada 6 horas e pelo botão nas abas de indicadores; a equipe e a Base SOF têm rotina diária. */
export const FREQUENT_KINDS = ["operations", "discharge"];
/** Relidas em toda rodada agendada: as do botão mais Controle de RMS, Produção e Rodoviária. */
export const SCHEDULED_KINDS = [...FREQUENT_KINDS, "purchases", "production", "road"];
/** Cliques no botão dentro deste intervalo devolvem a cópia existente. */
export const MIN_REFRESH_MS = 5 * 60 * 1000;
/** Se a rotina agendada falhar por muito tempo, o próprio acesso relê a planilha. */
export const MAX_AGE_MS = 12 * 60 * 60 * 1000;
/** Validade da cópia por base: equipe e Base SOF são lidas 1 vez por dia; Rodoviária revalida em 15 minutos. */
const maxAgeOf = kind => (kind === "team" || kind === "sof") ? 30 * 60 * 60 * 1000 : kind === "road" ? 15 * 60 * 1000 : MAX_AGE_MS;
/** Uma leitura em andamento bloqueia outra por até este tempo. */
const LOCK_MS = 60 * 1000;

const memory = new Map();
const memoryStore = {
  async get(key) { return memory.has(key) ? structuredClone(memory.get(key)) : null; },
  async setJSON(key, value) { memory.set(key, structuredClone(value)); }
};

let override = null;
let backupOverride = undefined; // undefined = padrão; null = desabilitado; fn = mock de teste
/** Só para testes: troca o armazenamento. */
export function useStore(store) { override = store; }
/** Só para testes: troca ou desabilita a gravação da reserva no Firestore. */
export function useBackup(fn) { backupOverride = fn; }
export function clearMemoryStore() { memory.clear(); }

function store() {
  if (override) return override;
  try {
    const blobs = getStore({ name: "painel-tps", consistency: "strong" });
    return { get: key => blobs.get(key, { type: "json" }), setJSON: (key, value) => blobs.setJSON(key, value) };
  } catch {
    return memoryStore; // sem ambiente do Netlify Blobs (local/testes)
  }
}

const ageOf = (snapshot, now) => now - Date.parse(snapshot?.generatedAt || 0);
export const isSnapshotStale = (kind, snapshot, now = Date.now()) => {
  if (!snapshot || ageOf(snapshot, now) >= maxAgeOf(kind)) return true;
  if (kind === "road") {
    const expected = defaultRoadDateRange(now);
    if (
      !snapshot.dateRange ||
      snapshot.dateRange.start !== expected.start ||
      snapshot.dateRange.end !== expected.end ||
      snapshot.dateFormat !== "br" ||
      snapshot.situacaoCodigo !== GEPORT_DEFAULT_SITUACAO ||
      snapshot.contractCode !== GEPORT_CONTRACT_CODE
    ) {
      return true;
    }
  }
  return false;
};

export async function readSnapshot(kind) {
  return store().get(`snapshot-${kind}`);
}

export async function readLastError(kind) {
  return store().get(`error-${kind}`);
}

async function persistBackup(kind, snapshot) {
  if (backupOverride === null) return;
  if (typeof backupOverride === "function") {
    try { await backupOverride(kind, snapshot); }
    catch (error) { console.error(`Falha ao salvar cópia de reserva no Firestore (${kind}):`, error); }
    return;
  }
  if (override) return;
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.TPS_AUTH_MEMORY === "1" || process.env.TPS_ACTIVITIES_MEMORY === "1") return;
  try {
    await saveDataset(firestore(), kind, snapshot);
  } catch (error) {
    console.error(`Falha ao salvar cópia de reserva no Firestore (${kind}):`, error);
  }
}

/** Guarda a leitura nova com o histórico do que mudou desde a cópia anterior (changes.mjs) e replica no Firestore. */
async function saveSnapshot(kind, data, previous) {
  const snapshot = withChangeLog(kind, previous, data);
  await store().setJSON(`snapshot-${kind}`, snapshot);
  await store().setJSON(`error-${kind}`, null).catch(() => {});
  await persistBackup(kind, snapshot);
  return snapshot;
}

/** Lê as planilhas pedidas no Google e guarda o resultado. Uma falha não apaga a cópia anterior. */
export async function refreshKinds(kinds = KINDS, { loader = freshSheet, now = Date.now } = {}) {
  const results = await Promise.allSettled(kinds.map(async kind => {
    try {
      const [data, previous] = await Promise.all([loader(kind), readSnapshot(kind)]);
      return await saveSnapshot(kind, data, previous);
    } catch (error) {
      await store().setJSON(`error-${kind}`, { at: new Date(now()).toISOString(), message: error?.message || "Falha na leitura." }).catch(() => {});
      throw error;
    }
  }));
  return Object.fromEntries(kinds.map((kind, index) => [kind, results[index].status === "fulfilled"
    ? { ok: true, generatedAt: results[index].value.generatedAt }
    : { ok: false, error: results[index].reason?.message || "Falha na leitura." }]));
}

/**
 * Pedido do botão "Atualizar dados". Respeita o intervalo mínimo e uma trava contra
 * leituras simultâneas; devolve o que aconteceu para a página informar a pessoa.
 */
export async function requestRefresh({ loader = freshSheet, now = Date.now, kinds = FREQUENT_KINDS } = {}) {
  const current = now();
  const snapshots = await Promise.all(kinds.map(readSnapshot));
  // Vale a cópia mais antiga: se uma base não tem cópia (ou a leitura dela falhou), o botão pode tentar de novo.
  const oldest = Math.max(...snapshots.map(snapshot => snapshot ? ageOf(snapshot, current) : Infinity));
  if (oldest < MIN_REFRESH_MS) {
    return { status: "recent", retryInMs: MIN_REFRESH_MS - oldest, generatedAt: snapshots.map(s => s?.generatedAt).filter(Boolean).sort().at(-1) };
  }
  const lock = await store().get("refresh-lock");
  if (lock && current - Date.parse(lock.at) < LOCK_MS) return { status: "running" };
  await store().setJSON("refresh-lock", { at: new Date(current).toISOString() });
  try {
    const results = await refreshKinds(kinds, { loader, now });
    const failed = Object.values(results).some(result => !result.ok);
    return { status: failed ? "partial" : "refreshed", results };
  } finally {
    await store().setJSON("refresh-lock", { at: new Date(0).toISOString() });
  }
}

/**
 * Dados para servir ao painel: a cópia guardada; sem cópia (primeiro uso) ou com cópia
 * muito antiga, lê a planilha na hora e guarda. Se a releitura falhar, a cópia antiga volta
 * marcada como "fallback" para o painel avisar que os dados podem estar defasados.
 */
export async function loadForServing(kind, { loader = freshSheet, now = Date.now } = {}) {
  const snapshot = await readSnapshot(kind);
  if (!isSnapshotStale(kind, snapshot, now())) return snapshot;
  try {
    return await saveSnapshot(kind, await loader(kind), snapshot);
  } catch (error) {
    await store().setJSON(`error-${kind}`, { at: new Date(now()).toISOString(), message: error?.message || "Falha na leitura." }).catch(() => {});
    if (snapshot) return { ...snapshot, origin: "fallback", fallbackReason: error?.message || "Falha ao ler a planilha." };
    throw error;
  }
}
