import assert from "node:assert/strict";
import { test } from "node:test";
import { operationsAlerts, dischargeAlerts, purchasesAlerts, teamAlerts, alertsFor } from "../netlify/lib/alerts.mjs";

const br = text => new Date(`${text}:00-03:00`);
const ids = list => list.map(alert => alert.id);

test("planilha de navios: reserva é crítico; sem alteração há mais de 24 h é atenção", () => {
  const now = br("2026-10-22T12:00");
  assert.equal(operationsAlerts({ origin: "fallback" }, now)[0].level, "critical");
  assert.deepEqual(operationsAlerts({ changeLog: [{ at: br("2026-10-22T06:00").toISOString() }] }, now), [], "mudou há 6 h");
  const quiet = operationsAlerts({ changeLog: [{ at: br("2026-10-20T06:00").toISOString() }] }, now);
  assert.deepEqual([quiet[0].id, quiet[0].title], ["navios-parada", "Planilha de navios sem alteração há 2 dias"]);
  assert.match(quiet[0].detail, /20\/10 às 06:00/);
  assert.deepEqual(operationsAlerts({ changeLog: [] }, now), [], "sem histórico ainda, não acusa");
});

test("descarga: parada há mais de 2 dias e previsão do mês abaixo do plano", () => {
  const days = Array.from({ length: 18 }, (_, i) => ({ date: `2026-10-${String(i + 1).padStart(2, "0")}`, tons: 6000 }));
  const data = { dischargeDays: days, plans: [{ year: 2026, month: 10, plan: 230000 }] };
  const alerts = dischargeAlerts(data, br("2026-10-22T10:00"));
  assert.deepEqual(ids(alerts), ["descarga-parada", "descarga-ritmo-2026-10"]);
  assert.equal(alerts[0].title, "Sem descarga registrada desde 18/10");
  // 108.000 t em 18 dias = 6.000 t/dia → 186.000 t no mês = 81% do plano.
  assert.match(alerts[1].detail, /6\.000 t\/dia.*186\.000 t, 81% do plano de 230\.000 t/);
  assert.equal(alerts[1].level, "warning");
  assert.deepEqual(ids(dischargeAlerts({ ...data, plans: [{ year: 2026, month: 10, plan: 150000 }] }, br("2026-10-19T10:00"))), [], "no ritmo e descarga em dia");
  assert.equal(dischargeAlerts({ origin: "fallback" })[0].level, "critical");
});

test("compras: reserva é crítico; RMS fora do prazo (15/30 d) e categoria acima do orçamento", () => {
  const now = br("2026-10-20T12:00");
  const fallback = purchasesAlerts({ origin: "fallback" }, now);
  assert.deepEqual([fallback[0].id, fallback[0].level, fallback[0].view], ["compras-reserva", "critical", "compras"]);

  const data = {
    records: [
      { line: 2, rms: "1001", product: "PARAFUSO", opened: "2026-10-01", closed: null, status: "EM ABERTO", purchaseType: "DIRETA", total: 2000, type: "MANUTENÇÃO" }, // 19 d > 15 d (atrasada)
      { line: 3, rms: "1002", product: "CABO DE AÇO", opened: "2026-09-10", closed: null, status: "EM ABERTO", purchaseType: "COTADA", total: 10000, type: "MANUTENÇÃO" }, // 40 d > 30 d (atrasada)
      { line: 4, rms: "1003", product: "ÓLEO", opened: "2026-10-10", closed: null, status: "EM ABERTO", purchaseType: "DIRETA", total: 500, type: "MANUTENÇÃO" }, // 10 d <= 15 d (no prazo)
      { line: 5, rms: "1004", product: "GRAXA", opened: "2026-09-25", closed: null, status: "EM ABERTO", purchaseType: "COTADA", total: 1000, type: "OPERACIONAL" }, // 25 d <= 30 d (no prazo)
      { line: 6, rms: "1005", product: "CANCELADA", opened: "2026-01-01", closed: null, status: "CANCELADO", purchaseType: "DIRETA", total: 99999, type: "MANUTENÇÃO" },
      { line: 7, rms: "1006", product: "FINALIZADA", opened: "2026-10-01", closed: "2026-10-15", status: "FINALIZADO", purchaseType: "COTADA", total: 15000, type: "MANUTENÇÃO" }
    ],
    budget: {
      byType: {
        // Até outubro (10 meses): 2.000/mês = 20.000 de orçamento; realizado = 2000+10000+500+15000 = 27.500 (acima)
        "MANUTENÇÃO": Array(12).fill(2000),
        // Orçamento = 50.000; realizado = 1.000 (dentro)
        "OPERACIONAL": Array(12).fill(5000),
        // Categoria que não aparece nas RMS deve ficar de fora (mesmo critério da tela)
        "REBOCADORES": Array(12).fill(0)
      }
    }
  };
  const alerts = purchasesAlerts(data, now);
  assert.deepEqual(ids(alerts), ["compras-rms-atrasadas", "compras-orcamento-2026-manutencao"]);
  assert.equal(alerts[0].title, "2 RMS em aberto fora do prazo");
  assert.match(alerts[0].detail, /12\.000.*RMS 1002 \(40 d \/ prazo 30 d\); RMS 1001 \(19 d \/ prazo 15 d\)/);
  assert.equal(alerts[1].title, "Categoria acima do orçamento: MANUTENÇÃO");
  assert.match(alerts[1].detail, /jan–out\/2026.*27\.500.*138%.*20\.000.*7\.500 acima/);
  assert.deepEqual(purchasesAlerts({ records: [data.records[2]], budget: data.budget }, now), [], "dentro do prazo e do orçamento");
});

test("equipe: turno futuro de assistente sem cobertura por férias (deduplicado por afastamento)", () => {
  const now = br("2026-10-14T12:00");
  assert.equal(teamAlerts({ origin: "fallback" }, now)[0].level, "critical");

  // 15 e 16/10 = equipes A (D) + C (N); 17 e 18/10 = B (D) + D (N).
  const people = [
    { id: "a1", name: "Roger Silva", role: "Assistente de Operações", team: "A", status: "Ativo" },
    { id: "b1", name: "Hélio Souza", role: "Assistente de Operações", team: "B", status: "Ativo" },
    { id: "c1", name: "Andrés Lima", role: "Assistente de Operações", team: "C", status: "Ativo" },
    { id: "c2", name: "Colega C", role: "Assistente de Operações", team: "C", status: "Ativo" },
    { id: "d1", name: "Matheus Dias", role: "Assistente de Operações", team: "D", status: "Ativo" },
    { id: "op1", name: "Operador X", role: "Operador", team: "A", status: "Ativo" },
    { id: "inss", name: "Assistente INSS", role: "Assistente", team: "B", status: "Afastado (INSS)" }
  ];
  const absences = [
    // Roger (Equipe A) de férias 15–16/10 sem cobertura → 1 alerta agrupando os 2 turnos
    { person: { id: "a1", name: "Roger Silva" }, motive: "Férias", start: "2026-10-15", end: "2026-10-16", cover: null, coverStatus: "sem cobertura" },
    // Hélio (Equipe B) com cobertura que também sai de férias no dia 17 (a1 já volta dia 17? Não: a1 estava livre dia 17! Mas colocamos b1 coberto por d1 que também está fora 17-18)
    { person: { id: "b1", name: "Hélio Souza" }, motive: "Férias", start: "2026-10-17", end: "2026-10-18", cover: { id: "d1", name: "Matheus Dias" }, coverStatus: "com cobertura" },
    { person: { id: "d1", name: "Matheus Dias" }, motive: "Férias", start: "2026-10-17", end: "2026-10-18", cover: { id: "a1", name: "Roger Silva" }, coverStatus: "com cobertura" },
    // Andrés (Equipe C) de férias sem cobertura, mas Colega C (assistente na mesma equipe C) trabalha normal → turno NÃO fica sem assistente
    { person: { id: "c1", name: "Andrés Lima" }, motive: "Férias", start: "2026-10-15", end: "2026-10-16", cover: null, coverStatus: "sem cobertura" },
    // Operador não-assistente sem cobertura → não gera este alerta
    { person: { id: "op1", name: "Operador X" }, motive: "Férias", start: "2026-10-15", end: "2026-10-20", cover: null, coverStatus: "sem cobertura" },
    // Férias passadas → ignoradas
    { person: { id: "a1", name: "Roger Silva" }, motive: "Férias", start: "2026-09-01", end: "2026-09-10", cover: null, coverStatus: "sem cobertura" }
  ];

  const alerts = teamAlerts({ people, absences }, now);
  assert.deepEqual(ids(alerts), [
    "equipe-assistente-sem-cobertura-a1-2026-10-15",
    "equipe-assistente-sem-cobertura-b1-2026-10-17"
  ]);
  assert.equal(alerts[0].view, "equipe-ferias");
  assert.equal(alerts[0].title, "Turno futuro sem assistente: Roger Silva (Equipe A)");
  assert.match(alerts[0].detail, /Férias de 15\/10 a 16\/10 \(sem cobertura definida\) deixam 2 turnos diurnos.*15\/10/);
  assert.match(alerts[1].detail, /cobertura \(Matheus Dias\) também está fora/);
});

test("cada pessoa recebe só os alertas das telas dela; uma fonte com erro não derruba as outras nem duplica", async () => {
  const now = br("2026-10-22T12:00");
  const sources = {
    now,
    readOperations: async () => ({ origin: "fallback" }),
    readDischarge: async () => { throw new Error("Blobs fora do ar"); },
    readPurchases: async () => ({
      records: [{ line: 2, rms: "1", opened: "2026-09-01", status: "EM ABERTO", purchaseType: "DIRETA", total: 100, type: "GERAL" }],
      budget: { byType: {} }
    }),
    readTeam: async () => ({ origin: "fallback" })
  };
  const quiet = console.error; console.error = () => {};
  try {
    assert.deepEqual(ids(await alertsFor({ permissions: ["lineup"] }, sources)), ["navios-reserva"]);
    assert.deepEqual(ids(await alertsFor({ permissions: ["indicadores"] }, sources)), ["navios-reserva"]);
    assert.deepEqual(ids(await alertsFor({ permissions: ["compras"] }, sources)), ["compras-rms-atrasadas"]);
    assert.deepEqual(ids(await alertsFor({ permissions: ["producao", "equipe"] }, sources)), ["equipe-reserva"]);
    assert.deepEqual(await alertsFor({ permissions: ["producao"] }, sources), []);
    assert.deepEqual(ids(await alertsFor({ permissions: ["lineup", "compras", "equipe"] }, sources)), ["navios-reserva", "equipe-reserva", "compras-rms-atrasadas"]);
    assert.deepEqual(ids(await alertsFor({ permissions: ["compras"] }, {
      now,
      readPurchases: async () => ({ origin: "fallback" })
    })), ["compras-reserva"]);
  } finally { console.error = quiet; }
});
