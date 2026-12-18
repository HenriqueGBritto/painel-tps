/* Leitura autenticada das planilhas no Google Drive / Google Planilhas com conta de serviço (somente leitura).
   Os IDs são configurados no Netlify pelas variáveis de ambiente:
   TPS_SHEET_OPERATIONS, TPS_SHEET_DISCHARGE, TPS_SHEET_LINEUP (opcional),
   TPS_SHEET_PRODUCAO_OUTRAS, TPS_SHEET_PRODUCAO_POTASSIO, TPS_SHEET_TEAM e TPS_SHEET_PURCHASES. */
import { XLSX, parseOperationsWorkbook, parseDischargeWorkbook, isOperationsSheet } from "./parsers.mjs";
import { parseTeamWorkbook, TEAM_TABS } from "./team-parsers.mjs";
import { readColumns } from "./fast-xlsx.mjs";
import { parsePurchasesWorkbook } from "./purchases.mjs";
import { sheetId, readWorkbookViaApi, downloadWorkbookViaDrive } from "./sheets-api.mjs";
import { serviceAccount } from "./google-auth.mjs";
import { loadProductionDataset } from "./production.mjs";
import { loadRoadDataset, GEPORT_DEFAULT_SITUACAO } from "./geport.mjs";
import { SOF_BASE_TAB, SOF_BASE_COLUMNS, parseBaseSofWorkbook } from "./sof-base.mjs";

export { sheetId };

const CACHE_MS = 2 * 60 * 1000;

export const SHEETS = {
  operations: {
    env: "TPS_SHEET_OPERATIONS",
    label: "dados_navios_dinamico_triunfo",
    fileName: "dados_navios_dinamico_triunfo",
    editUrl: true,
    api: true,
    matchTab: isOperationsSheet,
    readOptions: { cellDates: false },
    // A aba LINEUP fica na planilha de produção "outras" (reaproveita TPS_SHEET_PRODUCAO_OUTRAS ou TPS_SHEET_LINEUP).
    lineup: {
      env: "TPS_SHEET_LINEUP",
      fallbackEnv: "TPS_SHEET_PRODUCAO_OUTRAS",
      fileName: "Planilha de produção \"outras\" (aba LINEUP)",
      tab: "LINEUP"
    }
  },
  discharge: {
    env: "TPS_SHEET_DISCHARGE",
    label: "Base - Indicadores Operacionais TPS",
    fileName: "Base - Indicadores Operacionais TPS",
    editUrl: true,
    api: true,
    tabs: ["Base Descarga", "Base Pesagens"],
    // Colunas lidas pelo parseDischargeWorkbook (0 = A). Se o leitor passar a usar outra coluna, inclua aqui.
    columns: {
      "Base Descarga": [10, 15, 18, 22, 23, 33, 36, 37, 38, 39, 60, 61, 63, 64, 65],
      "Base Pesagens": [0, 1, 4, 5, 6, 7, 9, 10, 11]
    },
    readOptions: { dense: true, cellDates: true }
  },
  sof: {
    env: "TPS_SHEET_DISCHARGE",
    label: "Base - Indicadores Operacionais TPS",
    fileName: "Base - Indicadores Operacionais TPS",
    editUrl: true,
    api: true,
    tabs: [SOF_BASE_TAB],
    columns: { [SOF_BASE_TAB]: SOF_BASE_COLUMNS },
    readOptions: { dense: true, cellDates: false }
  },
  // Equipe TPS (.xlsx no Drive). Lida 1 vez por dia ou pelo botão.
  team: {
    env: "TPS_SHEET_TEAM",
    label: "Equipe TPS",
    fileName: "Planilha da equipe TPS",
    tabs: Object.values(TEAM_TABS),
    readOptions: { cellDates: false },
    editUrl: true
  },
  // Compras: Controle de RMS (.xlsx no Drive). Lê todas as abas: a base e o orçamento são achados pelo cabeçalho.
  purchases: {
    env: "TPS_SHEET_PURCHASES",
    label: "Controle de RMS",
    fileName: "Controle de RMS",
    readOptions: { cellDates: false },
    editUrl: true
  }
};

export function sourceId(kind, env = process.env) {
  const config = SHEETS[kind];
  if (!config) throw new Error("Base desconhecida.");
  return sheetId(env[config.env]) || null;
}

/** Planilha de onde vem a aba LINEUP. Se TPS_SHEET_LINEUP não existir, usa TPS_SHEET_PRODUCAO_OUTRAS. */
export function lineupId(env = process.env) {
  const config = SHEETS.operations.lineup;
  return sheetId(env[config.env]) || sheetId(env[config.fallbackEnv]) || null;
}

export function sheetUrl(kind, env = process.env) {
  const id = sourceId(kind, env);
  if (!id) return null;
  return SHEETS[kind].editUrl ? `https://docs.google.com/spreadsheets/d/${id}/edit` : `https://drive.google.com/file/d/${id}/view`;
}

/**
 * Arquivos lidos para cada base, com nome e link (quando configurado no ambiente).
 */
export function sourceFiles(kind, env = process.env) {
  const files = [{ name: SHEETS[kind].fileName, url: sheetUrl(kind, env) }];
  if (kind === "operations") {
    const extra = lineupId(env);
    if (extra) {
      files.push({
        name: SHEETS.operations.lineup.fileName,
        url: `https://docs.google.com/spreadsheets/d/${extra}/edit`
      });
    }
  }
  return files;
}

/* Junta a aba LINEUP externa ao workbook principal de navios. Aceita workbook já lido pela API ou bytes .xlsx. */
function attachLineup(workbook, { lineupBytes = null, lineupWorkbook = null } = {}) {
  if (!lineupBytes && !lineupWorkbook) return workbook;
  const { tab } = SHEETS.operations.lineup;
  const source = lineupWorkbook || XLSX.read(lineupBytes, { type: "array", sheets: [tab], cellText: false, cellHTML: false, cellFormula: false, cellDates: false });
  if (!source.Sheets?.[tab]) throw new Error(`Aba ${tab} ausente na planilha de produção.`);
  workbook.Sheets[tab] = source.Sheets[tab];
  return workbook;
}

export function parseSheet(kind, bytes, fetchedAt = new Date(), { lineupBytes = null, lineupWorkbook = null, allowMissingLineup = false, operationsRecords = [] } = {}) {
  const config = SHEETS[kind];
  // Só os valores interessam: pular texto formatado, HTML e fórmulas deixa a leitura bem mais rápida.
  let workbook;
  if (config.columns) {
    workbook = readColumns(bytes, config.columns, { cellDates: false });
  } else {
    let sheets = config.tabs;
    if (typeof config.matchTab === "function") {
      const { SheetNames } = XLSX.read(bytes, { type: "array", bookSheets: true });
      sheets = SheetNames.filter(name => config.matchTab(name) || (!lineupBytes && !lineupWorkbook && config.lineup && name === config.lineup.tab));
    } else if (sheets && !lineupBytes && !lineupWorkbook && config.lineup) {
      sheets = [...sheets, config.lineup.tab];
    }
    workbook = Array.isArray(sheets) && !sheets.length
      ? { SheetNames: [], Sheets: {} }
      : XLSX.read(bytes, { type: "array", sheets, cellText: false, cellHTML: false, cellFormula: false, ...config.readOptions });
  }
  return parseWorkbook(kind, workbook, fetchedAt, { lineupBytes, lineupWorkbook, allowMissingLineup, operationsRecords });
}

/** Planilha já aberta (da API ou do .xlsx autenticado no Drive) → dados do painel. */
export function parseWorkbook(kind, workbook, fetchedAt = new Date(), { lineupBytes = null, lineupWorkbook = null, allowMissingLineup = false, operationsRecords = [] } = {}) {
  const config = SHEETS[kind];
  const source = `${config.label} (Google Planilhas)`;
  const data = kind === "purchases"
    ? parsePurchasesWorkbook(workbook, source)
    : kind === "team"
      ? parseTeamWorkbook(workbook, source)
      : kind === "sof"
        ? parseBaseSofWorkbook(workbook, { operationsRecords, fetchedAt })
        : kind === "operations"
          ? parseOperationsWorkbook(attachLineup(workbook, { lineupBytes, lineupWorkbook }), source, { allowMissingLineup })
          : parseDischargeWorkbook(workbook, source, fetchedAt.getTime());
  if (kind === "discharge" && !data.dischargeDays.length) throw new Error("Nenhuma descarga concluída foi encontrada na planilha.");
  data.generatedAt = fetchedAt.toISOString();
  data.origin = "google-sheets";
  data.sheetUrl = sheetUrl(kind);
  return data;
}

const cache = new Map();

/** Lê e interpreta a planilha via conta de serviço (somente leitura), com cache curto na memória da função. */
export async function loadSheet(kind, { fetcher = fetch, now = Date.now, force = false, timeout, env = process.env, operationsRecords = [], startDate = null, endDate = null, situacaoCodigo = GEPORT_DEFAULT_SITUACAO } = {}) {
  if (kind === "production") {
    const cached = cache.get(kind);
    if (!force && cached && now() - cached.at < CACHE_MS) return cached.data;
    const data = await loadProductionDataset({ fetcher, now, env });
    cache.set(kind, { id: "production", at: now(), data });
    return data;
  }
  if (kind === "road") {
    const situacao = String(situacaoCodigo || GEPORT_DEFAULT_SITUACAO).trim() || GEPORT_DEFAULT_SITUACAO;
    const roadKey = `road|${startDate || ""}|${endDate || ""}|${situacao}`;
    const cached = cache.get(kind);
    if (!force && cached && cached.id === roadKey && now() - cached.at < CACHE_MS) return cached.data;
    const data = await loadRoadDataset({ fetcher, now, env, startDate, endDate, situacaoCodigo: situacao, ...(timeout ? { timeout } : {}) });
    cache.set(kind, { id: roadKey, at: now(), data });
    return data;
  }
  const config = SHEETS[kind];
  if (!config) throw new Error("Base desconhecida.");
  const id = sourceId(kind, env);
  if (!id) throw new Error(`Planilha não configurada: defina ${config.env} no Netlify.`);
  const account = serviceAccount(env);
  if (!account) throw new Error("Conta de serviço não configurada (FIREBASE_SERVICE_ACCOUNT_JSON).");

  const extraId = kind === "operations" ? lineupId(env) : null;
  const key = kind === "sof" ? `${id}|${operationsRecords.length}` : `${id}|${extraId || ""}`;
  const cached = cache.get(kind);
  if (!force && cached && cached.id === key && now() - cached.at < CACHE_MS) return cached.data;

  const parseStarted = Date.now();
  let data;
  if (config.api) {
    const apiPlan = config.columns || (typeof config.matchTab === "function"
      ? name => config.matchTab(name) || (config.lineup && name === config.lineup.tab)
      : Object.fromEntries(config.tabs.map(tab => [tab, null])));
    let lineupWarning = "";
    const lineupPromise = extraId
      ? readWorkbookViaApi(extraId, { [config.lineup.tab]: null }, { account, fetchImpl: fetcher, now: now(), timeout, label: config.lineup.fileName })
          .catch(error => {
            console.warn(`Aba LINEUP indisponível (${error.message}); mantendo dados da planilha de navios.`);
            lineupWarning = error.message;
            return null;
          })
      : null;
    const [workbook, lineupWorkbook] = await Promise.all([
      readWorkbookViaApi(id, apiPlan, { account, fetchImpl: fetcher, now: now(), timeout, label: config.label }),
      lineupPromise
    ]);
    if (kind === "operations" && !extraId && !workbook.Sheets?.[config.lineup.tab]) {
      lineupWarning = `Planilha de Lineup não configurada: defina ${config.lineup.fallbackEnv} ou ${config.lineup.env} no Netlify.`;
    }
    const allowMissingLineup = kind === "operations" && (Boolean(lineupWarning) || !extraId);
    data = parseWorkbook(kind, workbook, new Date(now()), { lineupWorkbook, allowMissingLineup, operationsRecords });
    data.sheetUrl = sheetUrl(kind, env);
    if (lineupWarning) data.lineupWarning = lineupWarning;
  } else {
    const bytes = await downloadWorkbookViaDrive(id, { account, fetchImpl: fetcher, now: now(), timeout, label: config.label });
    data = parseSheet(kind, bytes, new Date(now()), { operationsRecords });
    data.sheetUrl = sheetUrl(kind, env);
  }
  console.log(`Planilha ${kind} interpretada em ${Date.now() - parseStarted} ms.`);
  cache.set(kind, { id: key, at: now(), data });
  return data;
}

export function clearSheetCache() { cache.clear(); }
