import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearGeportTokenCache,
  defaultRoadDateRange,
  formatGeportDate,
  toIsoDay,
  GEPORT_CONTRACT_CODE,
  GEPORT_DEFAULT_SITUACAO,
  geportCredentials,
  geportToken,
  normalizeDateIso,
  normalizeRoadRecord,
  loadRoadDataset
} from "../netlify/lib/geport.mjs";

const ENV = {
  GEPORT_LOGIN_URL: "https://geport.example/oauth/token",
  GEPORT_ROAD_URL: "https://geport.example/frentes/rodoviarias",
  GEPORT_CLIENT_ID: "cid-123",
  GEPORT_CLIENT_SECRET: "sec-super-secret",
  GEPORT_USER: "operacao@triunfo",
  GEPORT_PASS: "senha-super-secreta"
};

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  async json() { return body; }
});

test("geportToken envia payload OAuth2 exato, reutiliza cache e renova ao expirar", async () => {
  clearGeportTokenCache();
  let loginCalls = 0;
  let capturedPayload = null;
  let clock = 1_700_000_000_000;

  const fetcher = async (url, options) => {
    assert.equal(url, ENV.GEPORT_LOGIN_URL);
    assert.equal(options.method, "POST");
    loginCalls++;
    capturedPayload = JSON.parse(options.body);
    return jsonResponse({ access_token: `tok-${loginCalls}`, expires_in: 120 });
  };

  const t1 = await geportToken(ENV, { fetcher, now: () => clock });
  const t2 = await geportToken(ENV, { fetcher, now: () => clock + 30_000 });
  assert.equal(t1, "tok-1");
  assert.equal(t2, "tok-1");
  assert.equal(loginCalls, 1);
  assert.deepEqual(capturedPayload, {
    client: "triunfo-logistica",
    client_id: ENV.GEPORT_CLIENT_ID,
    client_secret: ENV.GEPORT_CLIENT_SECRET,
    grant_type: "password",
    redirect_uri: "www.triunfologistica.com.br",
    username: ENV.GEPORT_USER,
    password: ENV.GEPORT_PASS
  });

  // expires_in=120 -> ttl=(120-60)*1000=60000ms; após 65s deve renovar
  clock += 65_000;
  const t3 = await geportToken(ENV, { fetcher, now: () => clock });
  assert.equal(t3, "tok-2");
  assert.equal(loginCalls, 2);
});

test("loadRoadDataset pagina completamente com limite=100 e refaz login em HTTP 401", async () => {
  clearGeportTokenCache();
  let tokensIssued = 0;
  const requestedUrls = [];

  const fetcher = async (url, options) => {
    if (url === ENV.GEPORT_LOGIN_URL) {
      tokensIssued++;
      return jsonResponse({ access_token: `tok-${tokensIssued}`, expires_in: 3600 });
    }
    requestedUrls.push({ url, auth: options.headers.Authorization });
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get("limite"), "100");
    const page = parsed.searchParams.get("pagina");

    if (page === "2" && options.headers.Authorization === "Bearer tok-1") {
      return jsonResponse({ message: "Token expirado" }, 401);
    }
    if (page === "1") {
      return jsonResponse({
        total_paginas: 2,
        data: [
          {
            id: 101,
            codigo: "ROD-101",
            cavalo: { placa: "abc1d23" },
            tipo_material: { descricao: "Minério de Ferro" },
            tipo_operacao: { descricao: "Recebimento" },
            situacao: { descricao: "Agendado" },
            eta: "2026-12-18 14:00"
          }
        ]
      });
    }
    return jsonResponse({
      total_paginas: 2,
      data: [
        {
          id: 102,
          codigo: "ROD-102",
          cavalo: "def2e34",
          carga: "Gusa",
          tipo_operacao: "Expedição",
          situacao: "Concluído",
          data_inicio: "18/12/2026 08:30"
        },
        // Duplicado intencional para validar deduplicação
        {
          id: 101,
          codigo: "ROD-101",
          cavalo: { placa: "ABC1D23" },
          tipo_material: { descricao: "Minério de Ferro" },
          eta: "2026-12-18 14:00"
        }
      ]
    });
  };

  const result = await loadRoadDataset({ env: ENV, fetcher, now: () => 1_700_000_000_000 });
  assert.equal(tokensIssued, 2);
  assert.equal(result.origin, "geport-api");
  assert.equal(result.pagesFetched, 2);
  assert.equal(result.truncated, false);
  assert.equal(result.totalRecords, 2);
  assert.equal(result.records[0].plate, "ABC1D23");
  assert.equal(result.records[1].plate, "DEF2E34");
  assert.ok(requestedUrls.some(call => call.url.includes("pagina=2") && call.auth === "Bearer tok-2"));
});

test("loadRoadDataset faz paginacao sequencial quando Geport omite total_paginas e total nulo", async () => {
  clearGeportTokenCache();
  const seenPages = [];
  const fetcher = async url => {
    if (url === ENV.GEPORT_LOGIN_URL) return jsonResponse({ access_token: "tok-seq", expires_in: 3600 });
    const page = Number(new URL(url).searchParams.get("pagina"));
    seenPages.push(page);
    if (page === 1) {
      return jsonResponse({
        total: null,
        data: [
          { id: 1, cavalo: "AAA1111", carga: "Coque" },
          { id: 2, cavalo: "BBB2222", carga: "Carvão" }
        ]
      });
    }
    return jsonResponse({
      total: null,
      data: [{ id: 3, cavalo: "CCC3333", carga: "Dolomita" }]
    });
  };

  const result = await loadRoadDataset({ env: ENV, fetcher, limit: 2 });
  assert.deepEqual(seenPages, [1, 2]);
  assert.equal(result.pagesFetched, 2);
  assert.equal(result.truncated, false);
  assert.equal(result.records.length, 3);
});

test("normalizeRoadRecord trata objetos aninhados, strings, datas e pickNumber", () => {
  const row = normalizeRoadRecord({
    id: 55,
    codigo: "AG-55",
    cavalo: { placa: "qwe-4r56" },
    carreta: { placa: "zxc 9a01" },
    tipo_material: { descricao: "Bauxita" },
    tipo_operacao: { descricao: "Descarga" },
    situacao: { descricao: "Em Operação" },
    transportadora: { nome: "Trans Triunfo" },
    origem: { local: "Vitória" },
    destino: "Terminal TPS",
    peso: "25.50",
    eta: "2026-12-18 14:30",
    data_inicio: "18/12/2026 09:15"
  });

  assert.equal(row.plate, "QWE-4R56");
  assert.equal(row.trailer, "ZXC9A01");
  assert.equal(row.cargo, "Bauxita");
  assert.equal(row.operation, "Descarga");
  assert.equal(row.status, "Em Operação");
  assert.equal(row.carrier, "Trans Triunfo");
  assert.equal(row.origin, "Vitória");
  assert.equal(row.destination, "Terminal TPS");
  assert.equal(row.weight, 25.5);
  assert.equal(row.referenceDay, "2026-12-18");
  assert.equal(normalizeDateIso("2026-12-18 14:30"), "2026-12-18T17:30:00.000Z");

  assert.equal(normalizeRoadRecord({ peso: "1.234,56" }).weight, 1234.56);
  assert.equal(normalizeRoadRecord({ peso: "1.250" }).weight, 1250);
  assert.equal(normalizeRoadRecord({ peso: "120.75" }).weight, 120.75);
});

test("geportCredentials falha com erro claro quando variaveis faltam sem expor segredos", () => {
  assert.throws(
    () => geportCredentials({ GEPORT_LOGIN_URL: ENV.GEPORT_LOGIN_URL, GEPORT_CLIENT_SECRET: "segredo-privado" }),
    error => {
      assert.match(error.message, /GEPORT_CLIENT_ID/);
      assert.match(error.message, /GEPORT_USER/);
      assert.match(error.message, /GEPORT_PASS/);
      assert.ok(!error.message.includes("segredo-privado"));
      return true;
    }
  );
});

test("loadRoadDataset envia Contrato-Codigo: 1, situacao_codigo=todos e datas DD/MM/YYYY", async () => {
  clearGeportTokenCache();
  const capturedRequests = [];
  const fixedNow = Date.parse("2026-12-18T14:00:00Z"); // 11:00 BRT -> 17/12/2026 a 20/12/2026
  assert.equal(GEPORT_CONTRACT_CODE, "1");
  assert.equal(GEPORT_DEFAULT_SITUACAO, "todos");
  assert.deepEqual(defaultRoadDateRange(fixedNow), { start: "2026-12-17", end: "2026-12-20" });
  assert.equal(formatGeportDate("2026-12-17"), "17/12/2026");
  assert.equal(toIsoDay("2026-12-17"), "2026-12-17");
  assert.equal(toIsoDay("17/12/2026"), "2026-12-17");
  assert.equal(toIsoDay("18-12-2026"), null);
  assert.equal(toIsoDay(""), null);

  const logs = [];
  const origLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  try {
    const fetcher = async (url, options = {}) => {
      if (url === ENV.GEPORT_LOGIN_URL) return jsonResponse({ access_token: "tok-default", expires_in: 3600 });
      const parsed = new URL(url);
      capturedRequests.push({
        contratoCodigo: options.headers?.["Contrato-Codigo"],
        situacao: parsed.searchParams.get("situacao_codigo"),
        inicio: parsed.searchParams.get("data_inicio"),
        termino: parsed.searchParams.get("data_termino")
      });
      return jsonResponse({
        total_resultados: 1,
        total_paginas: 1,
        data: [{ id: 77, codigo: "ROD-77", cavalo: { placa: "ABC1D23" }, tipo_material: { descricao: "Minério" }, eta: "18/12/2026 10:00" }]
      });
    };

    const defRes = await loadRoadDataset({ env: ENV, fetcher, now: () => fixedNow });
    assert.deepEqual(capturedRequests[0], {
      contratoCodigo: "1",
      situacao: "todos",
      inicio: "17/12/2026",
      termino: "20/12/2026"
    });
    assert.equal(defRes.contractCode, "1");
    assert.equal(defRes.situacaoCodigo, "todos");
    assert.equal(defRes.dateFormat, "br");
    assert.deepEqual(defRes.dateRange, { start: "2026-12-17", end: "2026-12-20" });
    assert.equal(defRes.totalResults, 1);
    assert.ok(logs.some(line => line.includes("17/12/2026..20/12/2026") && line.includes("contrato=1") && line.includes("situacao_codigo=todos") && line.includes("total_resultados=1")));

    // Datas customizadas em YYYY-MM-DD (input[type="date"] do painel) convertidas para DD/MM/YYYY
    const customIsoRes = await loadRoadDataset({
      env: ENV,
      fetcher,
      startDate: "2026-12-10",
      endDate: "2026-12-12",
      now: () => fixedNow
    });
    assert.deepEqual(capturedRequests[1], {
      contratoCodigo: "1",
      situacao: "todos",
      inicio: "10/12/2026",
      termino: "12/12/2026"
    });
    assert.deepEqual(customIsoRes.dateRange, { start: "2026-12-10", end: "2026-12-12" });

    // Datas já informadas em DD/MM/YYYY também são aceitas e preservadas
    const customBrRes = await loadRoadDataset({
      env: ENV,
      fetcher,
      startDate: "05/12/2026",
      endDate: "07/12/2026",
      now: () => fixedNow
    });
    assert.deepEqual(capturedRequests[2], {
      contratoCodigo: "1",
      situacao: "todos",
      inicio: "05/12/2026",
      termino: "07/12/2026"
    });
    assert.deepEqual(customBrRes.dateRange, { start: "2026-12-05", end: "2026-12-07" });
  } finally {
    console.log = origLog;
  }
});
