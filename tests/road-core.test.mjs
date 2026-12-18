import assert from "node:assert/strict";
import { test } from "node:test";
import "../public/road-core.js";

const { TpsRoad } = globalThis;

const SAMPLE = [
  {
    id: "1",
    code: "R-10",
    plate: "ABC-1D23",
    trailer: "TRL-9901",
    cargo: "Minério de Ferro",
    operation: "Recebimento",
    status: "Em Operação",
    carrier: "Logística Norte",
    origin: "MG",
    destination: "TPS",
    eta: "2026-12-18T17:00:00.000Z",
    startAt: "2026-12-18T12:00:00.000Z",
    referenceAt: "2026-12-18T17:00:00.000Z",
    referenceDay: "2026-12-18"
  },
  {
    id: "2",
    code: "R-20",
    plate: "XYZ-9K88",
    trailer: "CAR-4411",
    cargo: "Gusa",
    operation: "Expedição",
    status: "Agendado",
    carrier: "Expresso Sul",
    origin: "TPS",
    destination: "RJ",
    eta: "2026-12-19T13:00:00.000Z",
    startAt: "2026-12-19T10:00:00.000Z",
    referenceAt: "2026-12-19T13:00:00.000Z",
    referenceDay: "2026-12-19"
  },
  {
    id: "3",
    code: "R-30",
    plate: "DEF2E34",
    trailer: "",
    cargo: "Minério de Ferro",
    operation: "Recebimento",
    status: "Concluído",
    carrier: "Logística Norte",
    origin: "ES",
    destination: "TPS",
    eta: null,
    startAt: null,
    referenceAt: null,
    referenceDay: null
  }
];

test("filterRecords combina filtros de carga, placa com/sem hifen, operacao, situacao e periodo", () => {
  assert.equal(TpsRoad.filterRecords(SAMPLE, { cargo: "Minério de Ferro" }).length, 2);
  assert.equal(TpsRoad.filterRecords(SAMPLE, { plate: "abc1d23" })[0].id, "1");
  assert.equal(TpsRoad.filterRecords(SAMPLE, { plate: "trl9901" })[0].id, "1");
  assert.equal(TpsRoad.filterRecords(SAMPLE, { plate: "R-20" })[0].id, "2");
  assert.equal(TpsRoad.filterRecords(SAMPLE, { operation: "Expedição", status: "Agendado" })[0].id, "2");
  assert.equal(TpsRoad.filterRecords(SAMPLE, { start: "2026-12-18", end: "2026-12-18" }).length, 1);
  assert.equal(TpsRoad.filterRecords(SAMPLE, { start: "2026-12-19" }).length, 1);
  assert.equal(TpsRoad.filterRecords(SAMPLE, { end: "2026-12-18" }).length, 1);
  assert.equal(TpsRoad.filterRecords(SAMPLE, { search: "minerio norte" }).length, 0);
  assert.equal(TpsRoad.filterRecords(SAMPLE, { search: "minerio" }).length, 2);
  assert.equal(TpsRoad.filterRecords(SAMPLE, { search: "xyz9k" })[0].id, "2");
});

test("sortRecords ordena por ETA, inicio, placa, carga e situacao mantendo nulos no fim", () => {
  assert.deepEqual(TpsRoad.sortRecords(SAMPLE, "eta-asc").map(r => r.id), ["1", "2", "3"]);
  assert.deepEqual(TpsRoad.sortRecords(SAMPLE, "eta-desc").map(r => r.id), ["2", "1", "3"]);
  assert.deepEqual(TpsRoad.sortRecords(SAMPLE, "start-desc").map(r => r.id), ["2", "1", "3"]);
  assert.deepEqual(TpsRoad.sortRecords(SAMPLE, "plate-asc").map(r => r.id), ["1", "3", "2"]);
  assert.deepEqual(TpsRoad.sortRecords(SAMPLE, "cargo-asc").map(r => r.id), ["2", "1", "3"]);
  assert.deepEqual(TpsRoad.sortRecords(SAMPLE, "status-asc").map(r => r.id), ["2", "3", "1"]);
});

test("summarize e statusTone consolidam contagens e tons BrandBook corretamente", () => {
  const summary = TpsRoad.summarize(SAMPLE);
  assert.equal(summary.total, 3);
  assert.equal(summary.uniquePlates, 3);
  assert.equal(summary.uniqueCargos, 2);
  assert.deepEqual(summary.byOperation, [
    { label: "Recebimento", count: 2 },
    { label: "Expedição", count: 1 }
  ]);
  assert.equal(summary.byStatus.length, 3);
  assert.deepEqual(summary.distinct.cargos, ["Gusa", "Minério de Ferro"]);

  assert.equal(TpsRoad.statusTone("Concluído"), "ok");
  assert.equal(TpsRoad.statusTone("Em Operação"), "accent");
  assert.equal(TpsRoad.statusTone("Agendado"), "warn");
  assert.equal(TpsRoad.statusTone("Não informado"), "neutral");
});

test("defaultDateRange calcula ontem ate hoje + 2 dias no fuso de Sao Paulo", () => {
  const fixedNow = new Date("2026-12-18T14:00:00Z"); // 11:00 em São Paulo (18/12)
  assert.deepEqual(TpsRoad.defaultDateRange(fixedNow), {
    start: "2026-12-17",
    end: "2026-12-20"
  });

  // Virada de mês/horário UTC (2026-12-01T01:30Z = 2026-11-30 22:30 BRT)
  const lateUtc = new Date("2026-12-01T01:30:00Z");
  assert.deepEqual(TpsRoad.defaultDateRange(lateUtc), {
    start: "2026-11-29",
    end: "2026-12-02"
  });
});
