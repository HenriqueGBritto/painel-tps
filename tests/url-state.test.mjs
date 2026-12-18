import test from "node:test";
import assert from "node:assert/strict";
import "../public/url-state.js";

const { TpsUrlState } = globalThis;

const emptyBase = {
  view: "inicio",
  years: [],
  months: [],
  start: null,
  end: null,
  vessel: "",
  lineupStart: null,
  lineupDays: null,
  category: "",
  supplier: "",
  cargo: "",
  plate: "",
  operation: "",
  roadStatus: "",
  roadSort: "eta-asc"
};

test("inicializacao sem parametros volta para a visao padrao inicio limpa", () => {
  assert.deepEqual(TpsUrlState.parse(""), emptyBase);
  assert.equal(TpsUrlState.serialize(TpsUrlState.parse("")), "");
  assert.deepEqual(TpsUrlState.parse("?aba=inicio"), emptyBase);
  assert.equal(TpsUrlState.serialize({ view: "operacional" }), "?aba=operacional");
});

test("preserva compatibilidade com links antigos de Indicadores e Descarga", () => {
  const parsed = TpsUrlState.parse("?aba=ocupacao&ano=2026,2025,2026&mes=4,1");
  assert.deepEqual(parsed, { ...emptyBase, view: "ocupacao", years: [2025, 2026], months: [1, 4] });
  assert.equal(TpsUrlState.serialize(parsed), "?aba=ocupacao&ano=2025,2026&mes=1,4");

  const legacyIndicators = TpsUrlState.parse("?ano=2026&mes=4");
  assert.deepEqual(legacyIndicators, { ...emptyBase, view: "operacional", years: [2026], months: [4] });
  assert.equal(TpsUrlState.serialize(legacyIndicators), "?aba=operacional&ano=2026&mes=4");

  const discharge = TpsUrlState.parse("?aba=descarga&de=2026-04-01&ate=2026-04-07");
  assert.deepEqual(discharge, { ...emptyBase, view: "descarga", start: "2026-04-01", end: "2026-04-07" });
  assert.equal(TpsUrlState.serialize(discharge), "?aba=descarga&de=2026-04-01&ate=2026-04-07");
});

test("suporta filtro de navio selecionado na aba Producao", () => {
  const parsed = TpsUrlState.parse("?aba=producao&navio=MV%20Exemplo%20I");
  assert.deepEqual(parsed, { ...emptyBase, view: "producao", vessel: "MV Exemplo I" });
  assert.equal(TpsUrlState.serialize(parsed), "?aba=producao&navio=MV+Exemplo+I");
  assert.equal(TpsUrlState.serialize({ view: "producao", vessel: "" }), "?aba=producao");
  assert.equal(TpsUrlState.parse("?aba=operacional&navio=MV%20Exemplo").vessel, "");
});

test("suporta data e janela de dias no Lineup omitindo padrao de 10 dias", () => {
  const parsed = TpsUrlState.parse("?aba=lineup&de=2026-12-20&dias=15");
  assert.deepEqual(parsed, { ...emptyBase, view: "lineup", lineupStart: "2026-12-20", lineupDays: 15 });
  assert.equal(TpsUrlState.serialize(parsed), "?aba=lineup&de=2026-12-20&dias=15");

  const alias = TpsUrlState.parse("?aba=lineup&inicio=2026-12-21&dias=10");
  assert.deepEqual(alias, { ...emptyBase, view: "lineup", lineupStart: "2026-12-21", lineupDays: 10 });
  assert.equal(TpsUrlState.serialize(alias), "?aba=lineup&de=2026-12-21");
  assert.equal(TpsUrlState.serialize({ view: "lineup", lineupStart: null, lineupDays: 10 }), "?aba=lineup");
});

test("suporta filtros de ano, mes, categoria e fornecedor em Compras", () => {
  const parsed = TpsUrlState.parse("?aba=compras&ano=2025&mes=3&categoria=Manuten%C3%A7%C3%A3o&fornecedor=MSE");
  assert.deepEqual(parsed, {
    ...emptyBase,
    view: "compras",
    years: [2025],
    months: [3],
    category: "Manutenção",
    supplier: "MSE"
  });
  assert.equal(
    TpsUrlState.serialize(parsed),
    "?aba=compras&ano=2025&mes=3&categoria=Manuten%C3%A7%C3%A3o&fornecedor=MSE"
  );
  assert.equal(TpsUrlState.serialize({ view: "compras", years: [], months: [], category: "", supplier: "" }), "?aba=compras");
});

test("suporta filtros e ordenacao da aba Rodoviaria omitindo valores padrao", () => {
  const query = "?aba=rodoviaria&carga=Min%C3%A9rio&placa=ABC1D23&operacao=Recebimento&situacao=Agendado&de=2026-12-18&ate=2026-12-20&ordem=plate-asc";
  const parsed = TpsUrlState.parse(query);
  assert.deepEqual(parsed, {
    ...emptyBase,
    view: "rodoviaria",
    cargo: "Minério",
    plate: "ABC1D23",
    operation: "Recebimento",
    roadStatus: "Agendado",
    start: "2026-12-18",
    end: "2026-12-20",
    roadSort: "plate-asc"
  });
  assert.equal(TpsUrlState.serialize(parsed), query);

  const singleDate = TpsUrlState.parse("?aba=rodoviaria&de=2026-12-18&ordem=eta-asc");
  assert.equal(singleDate.start, "2026-12-18");
  assert.equal(singleDate.end, null);
  assert.equal(TpsUrlState.serialize(singleDate), "?aba=rodoviaria&de=2026-12-18");

  const invalidRoad = TpsUrlState.parse("?aba=rodoviaria&de=2026-12-25&ate=2026-12-10&ordem=invalida");
  assert.equal(invalidRoad.start, null);
  assert.equal(invalidRoad.end, null);
  assert.equal(invalidRoad.roadSort, "eta-asc");
  assert.equal(TpsUrlState.serialize(invalidRoad), "?aba=rodoviaria");
});

test("ignora valores invalidos e filtros fora da respectiva aba", () => {
  assert.deepEqual(
    TpsUrlState.parse("?aba=invalida&ano=abc,1999,2026&mes=0,13,5&de=2026-04-10&ate=2026-04-01&navio=X&categoria=Y&fornecedor=Z&placa=ABC1D23"),
    { ...emptyBase, years: [2026], months: [5] }
  );
  assert.deepEqual(
    TpsUrlState.parse("?aba=lineup&de=data-ruim&dias=999"),
    { ...emptyBase, view: "lineup", lineupStart: null, lineupDays: null }
  );
  assert.equal(
    TpsUrlState.serialize({ view: "equipe", years: [2026], months: [4], vessel: "MV", category: "A", supplier: "B", lineupStart: "2026-12-20", lineupDays: 20, plate: "ABC1D23", cargo: "Minério" }),
    "?aba=equipe"
  );
});

test("links antigos de Atividades e Requisicoes redirecionam para a visao padrao", () => {
  for (const legacy of ["atividades", "acompanhamento", "configuracao", "requisicoes"]) {
    const parsed = TpsUrlState.parse(`?aba=${legacy}`);
    assert.deepEqual(parsed, emptyBase);
    assert.equal(TpsUrlState.serialize(parsed), "");
  }
});
