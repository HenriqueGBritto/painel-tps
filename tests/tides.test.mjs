import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const appSource = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const startMarker = "/* ---------- Tábua de maré ---------- */";
const endMarker = "/* ---------- Fim tábua de maré ---------- */";
const startIdx = appSource.indexOf(startMarker);
const endIdx = appSource.indexOf(endMarker);
assert.ok(startIdx >= 0 && endIdx > startIdx, "Bloco da tábua de maré não encontrado em public/app.js");

const tideBlock = appSource.slice(startIdx, endIdx + endMarker.length);
const lineupHelper = appSource.match(/function lineupDateInput\(date\)\{[^\n]+\}/)?.[0];
assert.ok(lineupHelper, "lineupDateInput não encontrado em public/app.js");

function createTideHarness(files) {
  const nodes = {
    tideDate: { value: "", min: "", max: "", listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } },
    tideSubtitle: { textContent: "" },
    tideStatus: { textContent: "" },
    tideDays: { innerHTML: "" }
  };
  const requested = [];
  const context = vm.createContext({
    state: { tideDays: null, tidePeaks: [], tideYears: [], tideAttemptedYears: new Set(), tideAvailableYears: null },
    fmtTwo: new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    fmtDateTime: new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }),
    $: id => nodes[id] || null,
    window: {},
    Intl, Date, Math, Number, String, Set, Map, Array, Object, Promise, RegExp,
    fetch: async url => {
      requested.push(url);
      if (files[url]) return { ok: true, json: async () => files[url] };
      return { ok: false, status: 404 };
    }
  });
  vm.runInContext(`${lineupHelper}\n${tideBlock}`, context);
  return { context, nodes, requested };
}

test("tábua de maré carrega 2026 sem quebrar quando 2027 ainda não existe e exibe fallback claro", async () => {
  const { context, nodes, requested } = createTideHarness({
    "/tides-2026.json": {
      year: 2026,
      days: {
        "2026-12-31": [{ time: "04:00", height: 1.2 }, { time: "10:00", height: 0.3 }, { time: "16:30", height: 1.3 }, { time: "22:00", height: 0.2 }]
      }
    }
  });
  await context.setupTides();
  assert.ok(requested.includes("/tides-2026.json"));
  assert.deepEqual(Array.from(context.state.tideYears), [2026]);
  assert.equal(nodes.tideDate.min, "2026-12-31");
  assert.equal(nodes.tideDate.max, "2026-12-31");
  assert.match(nodes.tideSubtitle.textContent, /\(2026\)/);

  assert.equal(context.tideDetail(new Date("2026-12-31T12:00:00-03:00")), "31/12/2026, 16:30 · 1,30 m");
  assert.equal(context.tideDetail(new Date("2026-12-31T23:30:00-03:00")), "Sem preamar futura na tábua disponível (até 2026)");
  assert.equal(context.tideDetail(new Date("2027-01-02T10:00:00-03:00")), "Sem preamar futura (tábua de 2027 indisponível)");
});

test("tábua de maré usa tides-index.json e não requisita tides-2027.json quando indisponível", async () => {
  const { context, nodes, requested } = createTideHarness({
    "/tides-index.json": { years: [2026] },
    "/tides-2026.json": {
      year: 2026,
      days: {
        "2026-12-31": [{ time: "04:00", height: 1.2 }, { time: "10:00", height: 0.3 }]
      }
    }
  });
  await context.setupTides();
  assert.ok(requested.includes("/tides-index.json"));
  assert.ok(requested.includes("/tides-2026.json"));
  assert.ok(!requested.includes("/tides-2027.json"), "não deve disparar 404 para 2027");
  nodes.tideDate.value = "2027-01-01";
  await context.renderTides();
  assert.ok(!requested.includes("/tides-2027.json"), "mudar data para 2027 não requisita arquivo ausente");
  assert.match(nodes.tideStatus.textContent, /Tábua disponível para 2026/);
});

test("tábua de maré combina 2026 e 2027 na virada de ano para preamar futura e calendário", async () => {
  const { context, nodes } = createTideHarness({
    "/tides-2026.json": {
      year: 2026,
      days: {
        "2026-12-30": [{ time: "03:00", height: 1.1 }, { time: "09:00", height: 0.2 }],
        "2026-12-31": [{ time: "04:00", height: 1.2 }, { time: "10:00", height: 0.3 }, { time: "16:30", height: 1.3 }, { time: "22:30", height: 0.1 }]
      }
    },
    "/tides-2027.json": {
      year: 2027,
      days: {
        "2027-01-01": [{ time: "04:45", height: 1.35 }, { time: "11:00", height: 0.25 }],
        "2027-01-02": [{ time: "05:30", height: 1.4 }, { time: "12:00", height: 0.2 }]
      }
    }
  });
  await context.setupTides();
  assert.deepEqual(Array.from(context.state.tideYears), [2026, 2027]);
  assert.equal(nodes.tideDate.min, "2026-12-30");
  assert.equal(nodes.tideDate.max, "2027-01-02");
  assert.match(nodes.tideSubtitle.textContent, /\(2026–2027\)/);

  const etaCrossYear = new Date("2026-12-31T23:30:00-03:00");
  assert.equal(context.tideDetail(etaCrossYear), "01/01/2027, 04:45 · 1,35 m");

  nodes.tideDate.value = "2026-12-30";
  await context.renderTides();
  assert.match(nodes.tideStatus.textContent, /^4 dias de previsões/);
  assert.match(nodes.tideDays.innerHTML, /04:45/);
  assert.match(nodes.tideDays.innerHTML, /05:30/);
});
