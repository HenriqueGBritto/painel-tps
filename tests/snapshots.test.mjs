import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import { useStore, useBackup, readSnapshot, readLastError, refreshKinds, requestRefresh, loadForServing, isSnapshotStale, MIN_REFRESH_MS, MAX_AGE_MS } from "../netlify/lib/snapshots.mjs";

let saved;
let backedUp;
beforeEach(() => {
  saved = new Map();
  backedUp = [];
  useStore({ get: async key => saved.has(key) ? structuredClone(saved.get(key)) : null, setJSON: async (key, value) => { saved.set(key, structuredClone(value)); } });
  useBackup(async (kind, snapshot) => { backedUp.push({ kind, generatedAt: snapshot.generatedAt }); });
});

const loaderAt = (iso, calls = []) => async kind => { calls.push(kind); return { kind, generatedAt: iso }; };

test("primeiro acesso sem cópia lê a planilha e guarda (incluindo cópia de reserva)", async () => {
  const calls = [];
  const data = await loadForServing("discharge", { loader: loaderAt("2026-10-13T12:00:00Z", calls), now: () => Date.parse("2026-10-13T12:00:00Z") });
  assert.equal(data.kind, "discharge");
  assert.deepEqual(calls, ["discharge"]);
  assert.equal((await readSnapshot("discharge")).generatedAt, "2026-10-13T12:00:00Z");
  assert.deepEqual(backedUp, [{ kind: "discharge", generatedAt: "2026-10-13T12:00:00Z" }]);
});

test("com cópia recente, o acesso não lê o Google", async () => {
  saved.set("snapshot-operations", { generatedAt: "2026-10-13T06:00:00Z", records: [1] });
  const calls = [];
  const data = await loadForServing("operations", { loader: loaderAt("x", calls), now: () => Date.parse("2026-10-13T11:59:00Z") });
  assert.deepEqual(data.records, [1]);
  assert.equal(calls.length, 0);
});

test("cópia antiga demais é relida; se a leitura falhar, a antiga volta marcada como fallback e registra o erro", async () => {
  saved.set("snapshot-operations", { generatedAt: "2026-10-12T00:00:00Z", records: [1] });
  const now = () => Date.parse("2026-10-12T00:00:00Z") + MAX_AGE_MS + 1;
  const failing = async () => { throw new Error("Google fora"); };
  const served = await loadForServing("operations", { loader: failing, now });
  assert.deepEqual(served.records, [1]);
  assert.equal(served.origin, "fallback");
  assert.equal(served.fallbackReason, "Google fora");
  assert.equal((await readLastError("operations")).message, "Google fora");
  assert.equal(backedUp.length, 0, "falha não dispara gravação de reserva");
  await assert.rejects(loadForServing("discharge", { loader: failing, now }), /Google fora/, "sem cópia nenhuma, o erro sobe para a reserva da API");
});

test("botão: com as duas cópias lidas há menos de 5 minutos, devolve a cópia existente", async () => {
  const base = Date.parse("2026-10-13T12:00:00Z");
  saved.set("snapshot-operations", { generatedAt: "2026-10-13T12:00:00Z" });
  saved.set("snapshot-discharge", { generatedAt: "2026-10-13T11:59:00Z" });
  const calls = [];
  const result = await requestRefresh({ loader: loaderAt("novo", calls), now: () => base + 2 * 60000 });
  assert.equal(result.status, "recent");
  assert.equal(result.retryInMs, MIN_REFRESH_MS - 3 * 60000, "conta a partir da cópia mais antiga");
  assert.equal(calls.length, 0);
});

test("botão: base sem cópia (leitura anterior falhou) não fica bloqueada pela outra", async () => {
  const now = Date.parse("2026-10-13T12:02:00Z");
  saved.set("snapshot-discharge", { generatedAt: "2026-10-13T12:00:00Z" });
  const calls = [];
  const result = await requestRefresh({ loader: loaderAt("2026-10-13T12:02:00Z", calls), now: () => now });
  assert.equal(result.status, "refreshed");
  assert.ok(calls.includes("operations"));
});

test("botão: depois do intervalo relê as duas planilhas e guarda", async () => {
  saved.set("snapshot-operations", { generatedAt: "2026-10-13T06:00:00Z" });
  const calls = [];
  const result = await requestRefresh({ loader: loaderAt("2026-10-13T12:10:00Z", calls), now: () => Date.parse("2026-10-13T12:10:00Z") });
  assert.equal(result.status, "refreshed");
  assert.deepEqual(calls.sort(), ["discharge", "operations"]);
  assert.equal((await readSnapshot("operations")).generatedAt, "2026-10-13T12:10:00Z");
});

test("botão: leitura em andamento bloqueia uma segunda", async () => {
  const now = Date.parse("2026-10-13T12:00:00Z");
  saved.set("refresh-lock", { at: new Date(now - 10000).toISOString() });
  assert.equal((await requestRefresh({ loader: loaderAt("x"), now: () => now })).status, "running");
  saved.set("refresh-lock", { at: new Date(now - 120000).toISOString() });
  assert.equal((await requestRefresh({ loader: loaderAt("x"), now: () => now })).status, "refreshed", "trava velha (função caiu) é ignorada");
  assert.equal(saved.get("refresh-lock").at, new Date(0).toISOString(), "trava liberada no fim");
});

test("leitura nova guarda o que mudou desde a cópia anterior", async () => {
  saved.set("snapshot-discharge", { generatedAt: "2026-10-13T06:00:00Z", dischargeDays: [{ date: "2026-10-12", tons: 100, wagons: 1 }] });
  const loader = async kind => ({ generatedAt: "2026-10-13T12:00:00Z", dischargeDays: kind === "discharge" ? [{ date: "2026-10-12", tons: 100, wagons: 1 }, { date: "2026-10-13", tons: 50, wagons: 1 }] : [] });
  await refreshKinds(["discharge"], { loader });
  const [entry] = (await readSnapshot("discharge")).changeLog;
  assert.deepEqual([entry.at, entry.since, entry.sections[0].title], ["2026-10-13T12:00:00Z", "2026-10-13T06:00:00Z", "Descarga por dia"]);
});

test("falha numa planilha não apaga a cópia anterior dela", async () => {
  saved.set("snapshot-discharge", { generatedAt: "2026-10-12T00:00:00Z", dischargeDays: [1] });
  const loader = async kind => { if (kind === "discharge") throw new Error("timeout"); return { generatedAt: "novo" }; };
  const results = await refreshKinds(undefined, { loader });
  assert.deepEqual(results.discharge, { ok: false, error: "timeout" });
  assert.equal(results.operations.ok, true);
  assert.deepEqual((await readSnapshot("discharge")).dischargeDays, [1]);
});

test("equipe: botão da aba Equipe relê só a planilha da equipe; navios e indicadores ficam como estão", async () => {
  const now = Date.parse("2026-10-15T12:00:00Z");
  saved.set("snapshot-operations", { generatedAt: "2026-10-15T11:58:00Z" });
  const calls = [];
  const result = await requestRefresh({ kinds: ["team"], loader: loaderAt("2026-10-15T12:00:00Z", calls), now: () => now });
  assert.equal(result.status, "refreshed");
  assert.deepEqual(calls, ["team"]);
});

test("equipe: a cópia vale por um dia (a rotina relê 1 vez por dia)", async () => {
  saved.set("snapshot-team", { generatedAt: "2026-10-15T06:00:00Z", people: [1] });
  const calls = [];
  await loadForServing("team", { loader: loaderAt("x", calls), now: () => Date.parse("2026-10-16T05:00:00Z") });
  assert.equal(calls.length, 0, "23 horas depois ainda vale");
  await loadForServing("team", { loader: loaderAt("2026-10-16T13:00:00Z", calls), now: () => Date.parse("2026-10-16T13:00:00Z") });
  assert.deepEqual(calls, ["team"], "31 horas depois relê");
});

test("rotina agendada: equipe e Base SOF só na rodada das 06h UTC; Controle de RMS, Produção e Rodoviária em todas", async () => {
  const { kindsForHour } = await import("../netlify/functions/refresh-scheduled.mjs");
  assert.deepEqual(kindsForHour(6), ["operations", "discharge", "team", "purchases", "production", "road", "sof"]);
  assert.deepEqual(kindsForHour(12), ["operations", "discharge", "purchases", "production", "road"]);
});

test("rodoviaria e sof: validades de 15 minutos, troca de janela D-1..D+2 e 30 horas no snapshot em cache", async () => {
  const { defaultRoadDateRange } = await import("../netlify/lib/geport.mjs");
  const base = Date.parse("2026-12-18T12:00:00Z");
  const expectedRange = defaultRoadDateRange(base);
  const roadSnap = {
    generatedAt: "2026-12-18T12:00:00Z",
    dateRange: expectedRange,
    dateFormat: "br",
    situacaoCodigo: "todos",
    contractCode: "1"
  };
  const sofSnap = { generatedAt: "2026-12-18T12:00:00Z" };
  assert.equal(isSnapshotStale("road", roadSnap, base + 14 * 60 * 1000), false);
  assert.equal(isSnapshotStale("road", roadSnap, base + 15 * 60 * 1000), true);
  assert.equal(isSnapshotStale("road", { generatedAt: "2026-12-18T12:00:00Z" }, base + 1000), true, "snapshot sem dateRange deve atualizar");
  assert.equal(isSnapshotStale("road", { generatedAt: "2026-12-18T12:00:00Z", dateRange: { start: "2026-12-01", end: "2026-12-04" }, dateFormat: "br", situacaoCodigo: "todos", contractCode: "1" }, base + 1000), true, "snapshot de outro período deve atualizar");
  assert.equal(isSnapshotStale("road", { ...roadSnap, dateFormat: "iso" }, base + 1000), true, "snapshot antigo com formato ISO deve atualizar");
  assert.equal(isSnapshotStale("road", { ...roadSnap, situacaoCodigo: "" }, base + 1000), true, "snapshot antigo sem situacaoCodigo=todos deve atualizar");
  assert.equal(isSnapshotStale("road", { ...roadSnap, contractCode: undefined }, base + 1000), true, "snapshot antigo sem Contrato-Codigo deve atualizar");
  assert.equal(isSnapshotStale("sof", sofSnap, base + 29 * 60 * 60 * 1000), false);
  assert.equal(isSnapshotStale("sof", sofSnap, base + 30 * 60 * 60 * 1000), true);
});

test("API /api/equipe: entrega a cópia guardada da planilha da equipe com o link do arquivo", async () => {
  const { default: handler } = await import("../netlify/functions/api.mjs");
  saved.set("snapshot-team", { generatedAt: new Date().toISOString(), origin: "google-sheets", people: [{ id: "1", name: "Ana" }], absences: [], trainings: [], report: [] });
  const { sessionCookie } = await import("./auth-helper.mjs");
  const { cookie } = await sessionCookie({ permissions: ["equipe"] });
  assert.equal((await handler(new Request("https://painel.test/api/equipe", { headers: { cookie: (await sessionCookie({ permissions: ["indicadores"] })).cookie } }))).status, 403, "sem o acesso Equipe");
  const response = await handler(new Request("https://painel.test/api/equipe", { headers: { cookie } }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.people, [{ id: "1", name: "Ana" }]);
  assert.equal(body.files[0].name, "Planilha da equipe TPS");
});

test("API /api/rodoviaria: exige permissao, valida datas (YYYY-MM-DD e DD/MM/YYYY) e usa fallback Firestore quando Geport falha", async () => {
  const { default: handler, useFallbackReader } = await import("../netlify/functions/api.mjs");
  const { sessionCookie } = await import("./auth-helper.mjs");
  const deniedCookie = (await sessionCookie({ permissions: ["indicadores"] })).cookie;
  assert.equal((await handler(new Request("https://painel.test/api/rodoviaria", { headers: { cookie: deniedCookie } }))).status, 403);

  const { cookie } = await sessionCookie({ permissions: ["rodoviaria"] });
  const invalidDateRes = await handler(new Request("https://painel.test/api/rodoviaria?data_inicio=18-12-2026", { headers: { cookie } }));
  assert.equal(invalidDateRes.status, 400);
  const invertedRangeRes = await handler(new Request("https://painel.test/api/rodoviaria?data_inicio=2026-12-22&data_termino=2026-12-18", { headers: { cookie } }));
  assert.equal(invertedRangeRes.status, 400);

  const prevLoginUrl = process.env.GEPORT_LOGIN_URL;
  process.env.GEPORT_LOGIN_URL = "";
  try {
    useFallbackReader(async kind => kind === "road"
      ? { generatedAt: "2026-12-18T11:30:00Z", source: "Geport · Frentes Rodoviárias", records: [{ id: "99", plate: "AAA0A00", cargo: "Minério" }] }
      : null);
    const fallbackRes = await handler(new Request("https://painel.test/api/rodoviaria?data_inicio=2026-12-17&data_termino=2026-12-20", { headers: { cookie } }));
    assert.equal(fallbackRes.status, 200);
    const fallbackBody = await fallbackRes.json();
    assert.equal(fallbackBody.origin, "fallback");
    assert.match(fallbackBody.fallbackReason, /GEPORT_LOGIN_URL/);
    assert.equal(fallbackBody.records[0].plate, "AAA0A00");

    const brFallbackRes = await handler(new Request("https://painel.test/api/rodoviaria?data_inicio=17/12/2026&data_termino=20/12/2026", { headers: { cookie } }));
    assert.equal(brFallbackRes.status, 200);

    useFallbackReader(async () => null);
    const errRes = await handler(new Request("https://painel.test/api/rodoviaria", { headers: { cookie } }));
    assert.equal(errRes.status, 502);
  } finally {
    useFallbackReader(null);
    if (prevLoginUrl === undefined) delete process.env.GEPORT_LOGIN_URL;
    else process.env.GEPORT_LOGIN_URL = prevLoginUrl;
  }
});

test("refreshKinds salva cópia de reserva para equipe e compras após leitura bem-sucedida", async () => {
  const results = await refreshKinds(["team", "purchases"], {
    loader: async kind => ({ kind, generatedAt: "2026-12-15T12:00:00Z", records: [] })
  });
  assert.equal(results.team.ok, true);
  assert.equal(results.purchases.ok, true);
  assert.deepEqual(backedUp, [
    { kind: "team", generatedAt: "2026-12-15T12:00:00Z" },
    { kind: "purchases", generatedAt: "2026-12-15T12:00:00Z" }
  ]);
});
