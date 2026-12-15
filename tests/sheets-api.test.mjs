process.env.TZ = "America/Sao_Paulo";
import assert from "node:assert/strict";
import { test } from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { readWorkbookViaApi, downloadWorkbookViaDrive, clearTokenCache } from "../netlify/lib/sheets-api.mjs";
import { loadSheet, clearSheetCache, SHEETS } from "../netlify/lib/sheets.mjs";
import { serviceAccount, googleToken, READONLY_SCOPE } from "../netlify/lib/google-auth.mjs";
import { XLSX } from "../netlify/lib/parsers.mjs";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = { client_email: "painel@teste.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) };

/** Google de mentira: token + values:batchGet devolvendo o que `answer` montar a partir dos intervalos pedidos. */
function fakeGoogle(answer, calls = [], scopes = []) {
  return async (url, options = {}) => {
    calls.push(url);
    if (url.startsWith("https://oauth2.googleapis.com/")) {
      const assertion = new URLSearchParams(options.body?.toString() || "").get("assertion") || "";
      const claims = assertion.split(".")[1];
      if (claims) scopes.push(JSON.parse(Buffer.from(claims, "base64url").toString()).scope);
      return new Response(JSON.stringify({ access_token: "tk" }));
    }
    if (url.includes("/values:batchGet")) {
      assert.equal(options.headers.Authorization, "Bearer tk");
      const params = new URL(url).searchParams;
      return new Response(JSON.stringify({ valueRanges: answer(params.getAll("ranges"), params) }));
    }
    return new Response("", { status: 404 });
  };
}

test("autenticação: leitura usa exclusivamente escopos spreadsheets.readonly e drive.readonly", async () => {
  const scopes = [];
  const token = await googleToken(account, fakeGoogle(() => [], [], scopes), Date.parse("2026-12-15T12:00:00Z"));
  assert.equal(token, "tk");
  assert.deepEqual(scopes, [READONLY_SCOPE]);
  assert.deepEqual(READONLY_SCOPE.split(" "), [
    "https://www.googleapis.com/auth/spreadsheets.readonly",
    "https://www.googleapis.com/auth/drive.readonly"
  ]);
});

test("API: só as colunas pedidas viram uma planilha densa, com datas como número de série", async () => {
  clearTokenCache();
  let seen;
  const scopes = [];
  const fetchImpl = fakeGoogle((ranges, params) => {
    seen = { ranges, dim: params.get("majorDimension"), render: params.get("valueRenderOption"), dates: params.get("dateTimeRenderOption") };
    return [{ values: [["DATA", "", 45970.5]] }, { values: [["STATUS", "x", "FINALIZADO", true]] }, {}];
  }, [], scopes);
  const wb = await readWorkbookViaApi("abc", { "Base D'X": [10, 23], Outra: [0] }, { account, fetchImpl });
  assert.deepEqual(seen, { ranges: ["'Base D''X'!K:K", "'Base D''X'!X:X", "'Outra'!A:A"], dim: "COLUMNS", render: "UNFORMATTED_VALUE", dates: "SERIAL_NUMBER" });
  assert.deepEqual(scopes, [READONLY_SCOPE]);
  const sheet = wb.Sheets["Base D'X"];
  assert.equal(sheet["!ref"], "A1:X4");
  assert.deepEqual(sheet["!data"][2][10], { t: "n", v: 45970.5 });
  assert.equal(sheet["!data"][1][10], undefined, "célula vazia não vira célula");
  assert.deepEqual(sheet["!data"][3][23], { t: "b", v: true });
  assert.equal(wb.Sheets.Outra["!ref"], "A1", "aba sem valores");
});

test("API: abas inteiras por linha; erro de compartilhamento vira mensagem clara; token reaproveitado", async () => {
  clearTokenCache();
  const calls = [];
  const fetchImpl = fakeGoogle(ranges => ranges.map(() => ({ values: [["NAVIO", "TONS"], ["SEA BRAVE", 24781.705, ""]] })), calls);
  const wb = await readWorkbookViaApi("abc", { "2026": null }, { account, fetchImpl });
  assert.equal(wb.Sheets["2026"].B2.v, 24781.705);
  assert.equal(wb.Sheets["2026"].C2, undefined);
  await readWorkbookViaApi("abc", { "2026": null }, { account, fetchImpl });
  assert.equal(calls.filter(u => u.includes("oauth2")).length, 1, "um token por hora, não um por leitura");
  const denied = async url => url.includes("oauth2") ? new Response(JSON.stringify({ access_token: "tk" })) : new Response("{}", { status: 403 });
  await assert.rejects(readWorkbookViaApi("abc", { "2026": null }, { account, fetchImpl: denied, label: "Produção" }), /Produção.*não está compartilhada com a conta de serviço.*painel@teste\.iam\.gserviceaccount\.com/);
});

test("Drive API: download autenticado de .xlsx, fallback para exportação autenticada e mensagens claras", async () => {
  clearTokenCache();
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["RMS", "PRODUTO"], ["1", "PARAFUSO"]]), "Base");
  const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));

  const calls = [];
  const scopes = [];
  const directFetch = async (url, options = {}) => {
    calls.push(url);
    if (url.startsWith("https://oauth2.googleapis.com/")) {
      const claims = (new URLSearchParams(options.body?.toString() || "").get("assertion") || "").split(".")[1];
      scopes.push(JSON.parse(Buffer.from(claims, "base64url").toString()).scope);
      return new Response(JSON.stringify({ access_token: "tk-drive" }));
    }
    assert.equal(options.headers.Authorization, "Bearer tk-drive");
    assert.match(url, /googleapis\.com\/drive\/v3\/files\/file123\?alt=media/);
    return new Response(bytes, { status: 200, headers: { "content-length": String(bytes.byteLength) } });
  };
  const downloaded = await downloadWorkbookViaDrive("file123", { account, fetchImpl: directFetch, label: "Controle de RMS" });
  assert.equal(downloaded.byteLength, bytes.byteLength);
  assert.deepEqual(scopes, [READONLY_SCOPE]);

  // Planilha nativa no Drive: alt=media retorna fileNotDownloadable e usa /export autenticado na Drive API
  const exportCalls = [];
  const nativeFetch = async (url, options = {}) => {
    exportCalls.push(url);
    if (url.includes("alt=media")) {
      return new Response(JSON.stringify({ error: { message: "Only files with binary content can be downloaded", errors: [{ reason: "fileNotDownloadable" }] } }), { status: 403 });
    }
    assert.match(url, /googleapis\.com\/drive\/v3\/files\/sheet123\/export\?/);
    assert.equal(options.headers.Authorization, "Bearer tk-drive");
    return new Response(bytes, { status: 200 });
  };
  const exported = await downloadWorkbookViaDrive("sheet123", { account, fetchImpl: nativeFetch, label: "Equipe" });
  assert.equal(exported.byteLength, bytes.byteLength);
  assert.equal(exportCalls.length, 2);

  await assert.rejects(downloadWorkbookViaDrive("sheet123", { account: null }), /Conta de serviço não configurada/);
  await assert.rejects(downloadWorkbookViaDrive("sheet123", { account, fetchImpl: async () => new Response("{}", { status: 403 }), label: "Equipe" }), /Equipe.*não está compartilhada com a conta de serviço/);
});

test("loadSheet: exige conta de serviço e variável de ambiente e não usa exportação pública", async () => {
  const saved = { account: process.env.FIREBASE_SERVICE_ACCOUNT_JSON, id: process.env.TPS_SHEET_DISCHARGE };
  try {
    assert.equal(SHEETS.discharge.api, true);
    assert.equal(serviceAccount({}), null);
    assert.equal(serviceAccount({ FIREBASE_SERVICE_ACCOUNT_JSON: "{quebrado" }), null);

    delete process.env.TPS_SHEET_DISCHARGE;
    clearSheetCache();
    await assert.rejects(loadSheet("discharge", { force: true }), /TPS_SHEET_DISCHARGE/);

    process.env.TPS_SHEET_DISCHARGE = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    clearSheetCache();
    await assert.rejects(loadSheet("discharge", { force: true }), /Conta de serviço não configurada/);

    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify(account);
    clearSheetCache(); clearTokenCache();
    const calls = [];
    const descarga = ranges => ranges.map(range => {
      const col = range.split("!")[1].split(":")[0];
      const values = { K: ["TONS", "", 120], S: ["DATA", "", 45970.5], W: ["VAGÕES", "", 2], X: ["STATUS", "", "FINALIZADO"] }[col];
      return values ? { values: [values] } : {};
    });
    const data = await loadSheet("discharge", { fetcher: fakeGoogle(descarga, calls), force: true });
    assert.equal(data.dischargeDays.length, 1);
    assert.equal(data.dischargeDays[0].tons, 120);
    assert.ok(calls.every(u => !u.includes("/export") && !u.includes("drive.usercontent")), "nunca usa link público");

    clearSheetCache(); clearTokenCache();
    const broken = async url => url.includes("oauth2") ? new Response(JSON.stringify({ access_token: "tk" })) : new Response("{}", { status: 500 });
    await assert.rejects(loadSheet("discharge", { fetcher: broken, force: true }), /Google Planilhas \(API\): HTTP 500/);
  } finally {
    if (saved.account === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON; else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = saved.account;
    if (saved.id === undefined) delete process.env.TPS_SHEET_DISCHARGE; else process.env.TPS_SHEET_DISCHARGE = saved.id;
    clearSheetCache(); clearTokenCache();
  }
});

test("API: predicado de abas descobre títulos existentes e ignora abas futuras ausentes", async () => {
  clearTokenCache();
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push(url);
    if (url.startsWith("https://oauth2.googleapis.com/")) return new Response(JSON.stringify({ access_token: "tk" }));
    if (url.includes("fields=sheets.properties.title")) {
      assert.equal(options.headers.Authorization, "Bearer tk");
      return new Response(JSON.stringify({
        sheets: [
          { properties: { title: "2026" } },
          { properties: { title: "2027" } },
          { properties: { title: "BASE_GUSA_2026" } },
          { properties: { title: "RESUMO" } }
        ]
      }));
    }
    if (url.includes("/values:batchGet")) {
      const ranges = new URL(url).searchParams.getAll("ranges");
      assert.deepEqual(ranges, ["'2026'", "'2027'", "'BASE_GUSA_2026'"]);
      return new Response(JSON.stringify({
        valueRanges: ranges.map(() => ({ values: [["NAVIO"], ["TESTE"]] }))
      }));
    }
    return new Response("", { status: 404 });
  };
  const wb = await readWorkbookViaApi("abc", name => /^\d{4}$/.test(name) || /^BASE_GUSA_\d{4}$/.test(name), { account, fetchImpl });
  assert.deepEqual(wb.SheetNames, ["2026", "2027", "BASE_GUSA_2026"]);
  assert.equal(wb.Sheets["2027"].A2.v, "TESTE");
  assert.equal(wb.Sheets.RESUMO, undefined);
  assert.ok(calls.some(u => u.includes("fields=sheets.properties.title")));
});
