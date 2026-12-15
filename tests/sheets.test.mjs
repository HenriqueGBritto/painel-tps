import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { XLSX } from "../netlify/lib/parsers.mjs";
import { clearTokenCache } from "../netlify/lib/google-auth.mjs";
import { loadProductionDataset } from "../netlify/lib/production.mjs";
import { sheetId, sourceId, lineupId, sourceFiles, parseSheet, loadSheet, clearSheetCache } from "../netlify/lib/sheets.mjs";
import { useStore, useBackup, clearMemoryStore } from "../netlify/lib/snapshots.mjs";
import handler, { useFallbackReader } from "../netlify/functions/api.mjs";
import { sessionCookie } from "./auth-helper.mjs";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const ID_LINEUP = "1ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SERVICE_ACCOUNT = JSON.stringify({
  client_email: "tps-reader@painel-test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" })
});
const toBytes = workbook => new Uint8Array(XLSX.write(workbook, { type: "array", bookType: "xlsx" }));
const fakeResponse = (body, status = 200) => ({ ok: status < 400, status, headers: new Map([["content-length", String(body.byteLength ?? body.length)]]), arrayBuffer: async () => body });
const jsonResponse = (body, status = 200) => ({
  ok: status < 400,
  status,
  headers: new Map([["content-type", "application/json"]]),
  json: async () => body,
  text: async () => JSON.stringify(body),
  arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body))
});
const toSerial = date => (date.getTime() - date.getTimezoneOffset() * 60000) / 86400000 + 25569;
function sheetRowsForApi(workbook, tabName) {
  const sheet = workbook?.Sheets?.[tabName];
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null }).map(row =>
    row.map(cell => (cell instanceof Date ? toSerial(cell) : cell))
  );
}
function googleApiFetcher(workbooksById, calls = []) {
  return async (url, init = {}) => {
    calls.push(url);
    if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
      return jsonResponse({ access_token: "fake-token", expires_in: 3600 });
    }
    const sheetsMatch = String(url).match(/sheets\.googleapis\.com\/v4\/spreadsheets\/([^/?]+)/);
    if (sheetsMatch) {
      const target = workbooksById[sheetsMatch[1]];
      if (typeof target === "function") return target(url, init);
      if (typeof target === "number") return jsonResponse({ error: { code: target, message: `HTTP ${target}` } }, target);
      if (!target) return jsonResponse({ error: { code: 404, message: "notFound" } }, 404);
      if (String(url).includes("/values:batchGet")) {
        const parsedUrl = new URL(url);
        const major = parsedUrl.searchParams.get("majorDimension");
        const ranges = parsedUrl.searchParams.getAll("ranges");
        const valueRanges = ranges.map(range => {
          const [rawTabPart, colPart] = range.split("!");
          const rawTab = rawTabPart.replace(/^'|'$/g, "").replace(/''/g, "'");
          const rows = sheetRowsForApi(target, rawTab);
          if (major === "COLUMNS" && colPart) {
            const colIdx = XLSX.utils.decode_col(colPart.split(":")[0]);
            return { range, values: [rows.map(r => r[colIdx] ?? null)] };
          }
          return { range, values: rows };
        });
        return jsonResponse({ valueRanges });
      }
      return jsonResponse({
        properties: { title: sheetsMatch[1] },
        sheets: target.SheetNames.map((title, i) => ({ properties: { title, sheetId: i + 1 } }))
      });
    }
    const driveMatch = String(url).match(/googleapis\.com\/drive\/v3\/files\/([^/?]+)/);
    if (driveMatch) {
      if (String(url).includes("fields=modifiedTime")) return jsonResponse({ modifiedTime: "2026-12-15T10:00:00.000Z" });
      const target = workbooksById[driveMatch[1]];
      if (typeof target === "number") return jsonResponse({ error: { code: target, message: `HTTP ${target}` } }, target);
      return fakeResponse(toBytes(target));
    }
    throw new Error(`URL inesperada no teste: ${url}`);
  };
}

function operationsWorkbook() {
  const wb = XLSX.utils.book_new();
  const d = (y, m, day, h = 0) => new Date(y, m - 1, day, h);
  const yearSheet = rows => XLSX.utils.aoa_to_sheet([["NAVIO"], ...rows], { cellDates: true });
  XLSX.utils.book_append_sheet(wb, yearSheet([["NAVIO 2024", null, d(2024, 3, 1, 8), d(2024, 3, 4, 10), d(2024, 3, 1, 9), d(2024, 3, 4, 9), "B1", "DESCARGA", "CLIENTE", "GUSA", null, null, null, 30000000, 30000, 9500]]), "2024");
  XLSX.utils.book_append_sheet(wb, yearSheet([["NAVIO 2025", null, null, d(2025, 1, 1, 0), d(2025, 1, 3, 12), d(2025, 1, 1, 1), d(2025, 1, 3, 11), "B2", "EMBARQUE", "CLIENTE 2", null, "POTÁSSIO", null, null, null, 40000000, 40000, 0]]), "2025");
  XLSX.utils.book_append_sheet(wb, yearSheet([
    ["NAVIO 2026", null, null, d(2026, 9, 30, 23), d(2026, 10, 2, 6), d(2026, 9, 30, 23), d(2026, 10, 2, 5), "B1", "DESCARGA", "CLIENTE", null, "GUSA", null, null, null, 0, 25000, 0],
    ["ATRACADO", null, null, d(2026, 10, 10, 7), null, d(2026, 10, 10, 8), null, "B2", "DESCARGA", "CLIENTE", null, "GUSA", null, null, null, 0, 1200, 0]
  ]), "2026");
  XLSX.utils.book_append_sheet(wb, yearSheet([["NAVIO 2026", null, null, d(2026, 9, 30, 23), d(2026, 10, 2, 6), d(2026, 9, 30, 23), null, null, null, null, null, null, null, null, null, 24000, 1000, 25000, 24900, 24800]]), "BASE_GUSA_2026");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["NAVIO", "X", "OPERAÇÃO", "CARGA", "PESO", "CLIENTE", "BERÇO", "AGENTE", "%", "INÍCIO", "FIM"], ["FUTURO", null, "DESCARGA", "GUSA", 30000, "CLIENTE", "B1", "AG", 0, d(2026, 11, 1, 6), d(2026, 11, 4, 18)]], { cellDates: true }), "LINEUP");
  return wb;
}

function dischargeWorkbook() {
  const wb = XLSX.utils.book_new();
  const row = new Array(66).fill(null);
  const r1 = [...row]; r1[18] = new Date(2026, 9, 5); r1[10] = 812.4; r1[23] = "FINALIZADO"; r1[22] = 12; r1[15] = "NAVIO 2026";
  r1[33] = new Date(2026, 9, 5); r1[37] = "P01"; r1[38] = "CHUVA"; r1[39] = "TRIUNFO"; r1[36] = 0.0625; r1[60] = 2026; r1[61] = 10; r1[63] = 90000; r1[64] = 85000; r1[65] = 40000;
  const r2 = [...row]; r2[10] = 300; r2[23] = "EM DESCARGA";
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["T"], ["H"], r1, r2], { cellDates: true }), "Base Descarga");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["T"], ["H"], ["NAVIO 2026", new Date(2026, 9, 1), null, null, "3", 25000, 24900, 24800, null, "CLIENTE", "TRADER", "OK"]], { cellDates: true }), "Base Pesagens");
  return wb;
}

/* Executa os leitores que antes rodavam no navegador, para provar que o servidor gera os mesmos dados. */
function legacyParsers() {
  const context = { XLSX, document: { getElementById: () => null }, window: {}, Intl, Date, Math, Number, String, Map, Set, Array, Object, Error };
  vm.createContext(context);
  vm.runInContext(readFileSync(new URL("./fixtures/legacy-import.js", import.meta.url), "utf8"), context);
  vm.runInContext(readFileSync(new URL("./fixtures/legacy-discharge.js", import.meta.url), "utf8"), context);
  return { operations: context.parseOperationsWorkbook, discharge: context.window.dischargePanel.parseWorkbook };
}

const strip = ({ source, generatedAt, sourceModifiedAt, origin, sheetUrl, ...rest }) => rest;

test("aceita link de planilha, de arquivo do Drive ou ID puro", () => {
  assert.equal(sheetId(`https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing`), ID);
  assert.equal(sheetId(`https://drive.google.com/file/d/${ID}/view?usp=drive_link`), ID);
  assert.equal(sheetId(`https://drive.google.com/open?id=${ID}`), ID);
  assert.equal(sheetId(ID), ID);
  assert.equal(sheetId("https://drive.google.com/drive/folders/curto"), null);
  assert.equal(sourceId("operations", { TPS_SHEET_OPERATIONS: `https://docs.google.com/spreadsheets/d/${ID}/edit` }), ID);
});

test("servidor lê a planilha de navios exatamente como a importação manual", () => {
  const wb = operationsWorkbook();
  const server = parseSheet("operations", toBytes(wb));
  const legacy = legacyParsers().operations(XLSX.read(toBytes(wb), { type: "array", cellDates: false }), "x.xlsm");
  assert.deepEqual(strip(server), strip(JSON.parse(JSON.stringify(legacy))));
  assert.equal(server.records.length, 3);
  assert.equal(server.activeRecords.length, 1);
  assert.equal(server.records.find(r => r.vessel === "NAVIO 2026").operationStart, "2026-10-01T02:00:00.000Z", "23h de Brasília");
});

test("LINEUP vem da planilha de produção, com a coluna LOA e o mesmo resultado", async () => {
  const d = (y, m, day, h = 0) => new Date(y, m - 1, day, h);
  const navios = operationsWorkbook();
  const reference = parseSheet("operations", toBytes(navios));
  delete navios.Sheets.LINEUP; navios.SheetNames = navios.SheetNames.filter(name => name !== "LINEUP");
  const producao = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(producao, XLSX.utils.aoa_to_sheet([["X"]]), "MV QUALQUER");
  XLSX.utils.book_append_sheet(producao, XLSX.utils.aoa_to_sheet([
    ["NAVIO", "LOA (m)", "GEPORT", "OPERAÇÃO", "TIPO DE CARGA", "PESO PREVISTO ATRACADO(t)", "PESO PREVISTO AO LARGO(t)", "CLIENTE", "LOCAL ATRACAÇÃO / BERÇO", "AGENTE", "PROGRESSO", "ATRACAÇÃO PREVISTA", "DESATRACAÇÃO PREVISTA"],
    ["FUTURO", 180, 54417, "DESCARGA", "GUSA", 30000, 5000, "CLIENTE", "B1", "AG", 0, d(2026, 11, 1, 6), d(2026, 11, 4, 18)]
  ], { cellDates: true }), "LINEUP");
  const data = parseSheet("operations", toBytes(navios), new Date(), { lineupBytes: toBytes(producao) });
  assert.deepEqual(data.records, reference.records);
  assert.deepEqual(data.lineupRecords, [{ id: "lineup-1", vessel: "FUTURO", geport: "54417", operation: "DESCARGA", cargo: "GUSA",
    plannedBerthTons: 30000, plannedOffshoreTons: 5000, client: "CLIENTE", berth: "B1", agent: "AG", progress: 0,
    plannedBerthStart: reference.lineupRecords[0].plannedBerthStart, plannedBerthEnd: reference.lineupRecords[0].plannedBerthEnd }]);
  assert.throws(() => parseSheet("operations", toBytes(navios), new Date(), { lineupBytes: toBytes(navios) }), /LINEUP ausente na planilha de produção/);
  assert.throws(() => parseSheet("operations", toBytes(navios)), /Abas obrigatórias ausentes: LINEUP/);

  clearSheetCache();
  clearTokenCache();
  try {
    const urls = [];
    const env = {
      TPS_SHEET_OPERATIONS: ID,
      TPS_SHEET_PRODUCAO_OUTRAS: ID_LINEUP,
      FIREBASE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT
    };
    const fetcher = googleApiFetcher({ [ID]: navios, [ID_LINEUP]: producao }, urls);
    const loaded = await loadSheet("operations", { fetcher, force: true, env });
    assert.equal(loaded.lineupRecords[0].vessel, "FUTURO");
    assert.equal(loaded.lineupWarning, undefined);
    assert.ok(urls.some(url => url.includes(`sheets.googleapis.com/v4/spreadsheets/${ID_LINEUP}`)));
    assert.ok(urls.every(url => !url.includes("export?format=xlsx")));

    clearSheetCache();
    const degraded = await loadSheet("operations", {
      fetcher: googleApiFetcher({ [ID]: navios, [ID_LINEUP]: 403 }),
      force: true,
      env
    });
    assert.ok(degraded.records.length > 0, "navios continuam funcionando mesmo sem permissão no LINEUP");
    assert.deepEqual(degraded.lineupRecords, []);
    assert.match(degraded.lineupWarning, /tps-reader@painel-test\.iam\.gserviceaccount\.com/);

    assert.equal(lineupId({ TPS_SHEET_PRODUCAO_OUTRAS: ID }), ID);
    assert.equal(lineupId({ TPS_SHEET_LINEUP: `https://docs.google.com/spreadsheets/d/${ID_LINEUP}/edit`, TPS_SHEET_PRODUCAO_OUTRAS: ID }), ID_LINEUP);
    assert.equal(lineupId({}), null);
  } finally {
    clearSheetCache();
    clearTokenCache();
  }
});

test("servidor lê a base de descarga exatamente como a importação manual", () => {
  const wb = dischargeWorkbook();
  const server = parseSheet("discharge", toBytes(wb));
  const legacy = legacyParsers().discharge(XLSX.read(toBytes(wb), { type: "array", dense: true, cellDates: true }), "x.xlsx", Date.now());
  assert.deepEqual(strip(server), strip(JSON.parse(JSON.stringify(legacy))));
  assert.deepEqual(server.dischargeDays, [{ date: "2026-10-05", tons: 812.4, wagons: 12, records: 1 }]);
  assert.equal(server.occurrences[0].minutes, 90);
});

test("exige conta de serviço e variável de ambiente para ler planilhas", async () => {
  clearSheetCache();
  clearTokenCache();
  try {
    await assert.rejects(
      loadSheet("discharge", { fetcher: googleApiFetcher({}), force: true, env: { TPS_SHEET_DISCHARGE: ID } }),
      /FIREBASE_SERVICE_ACCOUNT_JSON/
    );
    await assert.rejects(
      loadSheet("discharge", { fetcher: googleApiFetcher({}), force: true, env: { FIREBASE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT } }),
      /TPS_SHEET_DISCHARGE/
    );
  } finally {
    clearSheetCache();
    clearTokenCache();
  }
});

test("explica erro de permissão 403 com o e-mail da conta de serviço", async () => {
  clearSheetCache();
  clearTokenCache();
  try {
    const env = { TPS_SHEET_DISCHARGE: ID, FIREBASE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT };
    await assert.rejects(
      loadSheet("discharge", { fetcher: googleApiFetcher({ [ID]: 403 }), force: true, env }),
      /tps-reader@painel-test\.iam\.gserviceaccount\.com/
    );
  } finally {
    clearSheetCache();
    clearTokenCache();
  }
});

test("guarda a leitura por alguns minutos para não consultar o Google a cada acesso", async () => {
  clearSheetCache();
  clearTokenCache();
  const savedEnv = { ...process.env };
  process.env.TPS_SHEET_DISCHARGE = ID;
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = SERVICE_ACCOUNT;
  try {
    const calls = [];
    let clock = 1_000_000;
    const baseFetcher = googleApiFetcher({ [ID]: dischargeWorkbook() });
    const options = {
      fetcher: async (url, init) => {
        if (!String(url).startsWith("https://oauth2.googleapis.com/token")) calls.push(url);
        return baseFetcher(url, init);
      },
      now: () => clock
    };
    await loadSheet("discharge", options);
    const afterFirst = calls.length;
    assert.ok(afterFirst >= 1);
    await loadSheet("discharge", options);
    assert.equal(calls.length, afterFirst, "segunda leitura dentro de 2 min usa cache em memória");
    clock += 3 * 60 * 1000;
    await loadSheet("discharge", options);
    assert.ok(calls.length > afterFirst, "após expirar 2 min consulta a API novamente");
  } finally {
    delete process.env.TPS_SHEET_DISCHARGE;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    Object.assign(process.env, savedEnv);
    clearSheetCache();
    clearTokenCache();
  }
});

test("produção lê planilhas autenticadas e isola erro de permissão entre planilhas", async () => {
  clearTokenCache();
  const prodWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(prodWb, XLSX.utils.aoa_to_sheet([
    ["TITULO"],
    ["SUBTITULO"],
    ["MV TESTE"],
    ["INÍCIO: 10/10/2026 07:00"],
    ["Data", "Turno", "TOTAL P/ TURNO", "Porão 1"],
    ["10/10/2026", "07x19", 500, 500]
  ]), "MV TESTE");
  try {
    const partial = await loadProductionDataset({
      fetcher: googleApiFetcher({ [ID]: prodWb, [ID_LINEUP]: 403 }),
      env: {
        TPS_SHEET_PRODUCAO_OUTRAS: ID,
        TPS_SHEET_PRODUCAO_POTASSIO: ID_LINEUP,
        FIREBASE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT
      }
    });
    assert.ok(Object.keys(partial.data).length >= 1, "mantém navios da planilha acessível");
    assert.match(partial.errors.potassio, /tps-reader@painel-test\.iam\.gserviceaccount\.com/, "registra aviso claro da planilha sem acesso");

    await assert.rejects(
      loadProductionDataset({
        fetcher: googleApiFetcher({ [ID]: 403, [ID_LINEUP]: 403 }),
        env: {
          TPS_SHEET_PRODUCAO_OUTRAS: ID,
          TPS_SHEET_PRODUCAO_POTASSIO: ID_LINEUP,
          FIREBASE_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT
        }
      }),
      /tps-reader@painel-test\.iam\.gserviceaccount\.com/
    );
  } finally {
    clearTokenCache();
  }
});

test("sem acesso ao Google, a API devolve backup do Firestore com aviso e retorna 502 sem backup", async () => {
  const saved = { ...process.env };
  const realFetch = globalThis.fetch;
  process.env.TPS_SHEET_OPERATIONS = ID;
  process.env.TPS_SHEET_DISCHARGE = ID;
  process.env.TPS_SHEET_TEAM = ID;
  process.env.TPS_SHEET_PURCHASES = ID;
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = SERVICE_ACCOUNT;
  globalThis.fetch = async () => { throw new Error("rede indisponível no teste"); };
  clearSheetCache();
  clearTokenCache();
  clearMemoryStore();
  useStore(null);
  useBackup(async () => {});
  const opsData = parseSheet("operations", toBytes(operationsWorkbook()));
  const discData = parseSheet("discharge", toBytes(dischargeWorkbook()));
  const backups = {
    operations: opsData,
    discharge: discData,
    team: { generatedAt: "2026-12-15T10:00:00.000Z", lastRecordAt: "2026-12-15", collaborators: [{ name: "Ana", role: "Assistente", group: "assistentes", shift: "A" }], absences: [] },
    purchases: { generatedAt: "2026-12-15T10:00:00.000Z", lastRecordAt: "2026-12-15", records: [{ rms: "100", status: "aberto", requestDate: "2026-10-01", modality: "direta", category: "Manutenção", value: 1000 }], budget: [] }
  };
  useFallbackReader(async kind => backups[kind] || null);
  try {
    const { cookie } = await sessionCookie({ permissions: ["lineup", "indicadores", "equipe", "compras"] });
    assert.equal((await handler(new Request("https://painel.test/api/data"))).status, 401, "sem login não entrega dados");
    assert.equal((await handler(new Request("https://painel.test/api/import", { method: "POST" }))).status, 404, "importação manual removida");
    assert.equal((await handler(new Request("https://painel.test/api/production-workbook", { headers: { cookie } }))).status, 404, "rota de exportação antiga removida");

    for (const [path, check] of [
      ["/api/data", body => assert.ok(body.records.length > 0)],
      ["/api/discharge", body => assert.ok(body.dischargeDays.length > 0)],
      ["/api/equipe", body => assert.equal(body.collaborators.length, 1)],
      ["/api/compras", body => assert.equal(body.records.length, 1)]
    ]) {
      const response = await handler(new Request(`https://painel.test${path}`, { headers: { cookie } }));
      const body = await response.json();
      assert.equal(response.status, 200, `${path} deve responder 200 com backup`);
      assert.equal(body.origin, "fallback", `${path} deve sinalizar origin fallback`);
      assert.match(body.fallbackReason, /rede indisponível no teste/, `${path} deve explicar motivo`);
      check(body);
    }

    useFallbackReader(async () => null);
    clearMemoryStore();
    for (const path of ["/api/data", "/api/discharge", "/api/equipe", "/api/compras"]) {
      const response = await handler(new Request(`https://painel.test${path}`, { headers: { cookie } }));
      assert.equal(response.status, 502, `${path} sem backup nem rede deve devolver 502`);
    }
  } finally {
    useFallbackReader(null);
    useStore(null);
    useBackup(undefined);
    clearMemoryStore();
    clearSheetCache();
    clearTokenCache();
    globalThis.fetch = realFetch;
    for (const k of ["TPS_SHEET_OPERATIONS", "TPS_SHEET_DISCHARGE", "TPS_SHEET_TEAM", "TPS_SHEET_PURCHASES", "FIREBASE_SERVICE_ACCOUNT_JSON"]) {
      if (!(k in saved)) delete process.env[k];
    }
    Object.assign(process.env, saved);
  }
});

test("/api/alertas lê somente cache sem fazer requisições ao Google", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => { throw new Error(`não deve chamar rede: ${url}`); };
  clearMemoryStore();
  useStore(null);
  useBackup(async () => {});
  const cached = {
    operations: { generatedAt: "2026-12-15T10:00:00.000Z", records: [], lineupRecords: [] },
    discharge: { generatedAt: "2026-12-15T10:00:00.000Z", records: [], weighings: [] },
    team: { generatedAt: "2026-12-15T10:00:00.000Z", collaborators: [], absences: [] },
    purchases: { generatedAt: "2026-12-15T10:00:00.000Z", records: [{ rms: "999", status: "EM ABERTO", requestDate: "2026-01-10", modality: "DIRETA", category: "TI" }], budget: [] }
  };
  useFallbackReader(async kind => cached[kind] || null);
  try {
    const { cookie } = await sessionCookie({ permissions: ["lineup", "indicadores", "equipe", "compras"] });
    const response = await handler(new Request("https://painel.test/api/alertas", { headers: { cookie } }));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.ok(Array.isArray(body.alerts));
  } finally {
    useFallbackReader(null);
    useStore(null);
    useBackup(undefined);
    clearMemoryStore();
    globalThis.fetch = realFetch;
  }
});

test("cada base informa apenas arquivos configurados via variável de ambiente", () => {
  assert.deepEqual(sourceFiles("discharge", {}), [{ name: "Base - Indicadores Operacionais TPS", url: null }]);
  assert.deepEqual(sourceFiles("operations", {}), [{ name: "dados_navios_dinamico_triunfo", url: null }]);
  const operations = sourceFiles("operations", { TPS_SHEET_OPERATIONS: ID, TPS_SHEET_PRODUCAO_OUTRAS: ID_LINEUP });
  assert.deepEqual(operations.map(file => file.name), ["dados_navios_dinamico_triunfo", "Planilha de produção \"outras\" (aba LINEUP)"]);
  assert.equal(operations[0].url, `https://docs.google.com/spreadsheets/d/${ID}/edit`);
  assert.equal(operations[1].url, `https://docs.google.com/spreadsheets/d/${ID_LINEUP}/edit`);
  const custom = sourceFiles("discharge", { TPS_SHEET_DISCHARGE: "https://drive.google.com/file/d/abcdefghijklmnopqrstuvwxyz/view" });
  assert.deepEqual(custom, [{ name: "Base - Indicadores Operacionais TPS", url: "https://docs.google.com/spreadsheets/d/abcdefghijklmnopqrstuvwxyz/edit" }]);
});

test("detecta abas anuais e BASE_GUSA_* dinamicamente (incluindo 2027 e sem quebrar se faltarem)", () => {
  const d = (y, m, day, h = 0) => new Date(y, m - 1, day, h);
  const yearSheet = rows => XLSX.utils.aoa_to_sheet([["NAVIO"], ...rows], { cellDates: true });
  const wb2027 = operationsWorkbook();
  XLSX.utils.book_append_sheet(wb2027, yearSheet([
    ["NAVIO 2027", null, null, d(2027, 1, 5, 8), d(2027, 1, 7, 18), d(2027, 1, 5, 9), d(2027, 1, 7, 17), "B1", "DESCARGA", "CLIENTE", null, "GUSA", null, null, null, 0, 28000, 0]
  ]), "2027");
  XLSX.utils.book_append_sheet(wb2027, yearSheet([
    ["NAVIO 2027", null, null, d(2027, 1, 5, 8), d(2027, 1, 7, 18), d(2027, 1, 5, 9), null, null, null, null, null, null, null, null, null, 28000, 0, 28000, 27950, 27900]
  ]), "BASE_GUSA_2027");
  XLSX.utils.book_append_sheet(wb2027, XLSX.utils.aoa_to_sheet([["IGNORADA"]]), "RESUMO");

  const parsed2027 = parseSheet("operations", toBytes(wb2027));
  assert.equal(parsed2027.records.length, 4);
  assert.ok(parsed2027.records.some(r => r.vessel === "NAVIO 2027" && r.year === 2027 && r.tons === 28000));
  assert.equal(parsed2027.gusaSource, "BASE_GUSA_2027");
  assert.equal(parsed2027.gusaRecords.length, 2);
  assert.ok(parsed2027.gusaRecords.some(r => r.vessel === "NAVIO 2027" && r.year === 2027));

  const withoutGusa = operationsWorkbook();
  delete withoutGusa.Sheets.BASE_GUSA_2026;
  withoutGusa.SheetNames = withoutGusa.SheetNames.filter(name => name !== "BASE_GUSA_2026");
  const parsedNoGusa = parseSheet("operations", toBytes(withoutGusa));
  assert.equal(parsedNoGusa.gusaSource, null);
  assert.deepEqual(parsedNoGusa.gusaRecords, []);

  const withoutAnnual = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(withoutAnnual, XLSX.utils.aoa_to_sheet([["NAVIO", "X", "OPERAÇÃO", "CARGA", "PESO", "CLIENTE", "BERÇO", "AGENTE", "%", "INÍCIO", "FIM"]]), "LINEUP");
  assert.throws(() => parseSheet("operations", toBytes(withoutAnnual)), /Abas obrigatórias ausentes: aba anual/);
});
