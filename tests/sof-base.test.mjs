process.env.TZ = "America/Sao_Paulo";
import assert from "node:assert/strict";
import { test } from "node:test";
import { XLSX } from "../netlify/lib/parsers.mjs";
import { parseBaseSofWorkbook, applyBaseSofTons, SOF_BASE_TAB } from "../netlify/lib/sof-base.mjs";
import * as sof from "../netlify/lib/sof.mjs";
import "../public/sof-core.js";

const S = globalThis.TpsSof;
const serial = iso => {
  const [dPart, tPart] = iso.split(" ");
  const [y, m, d] = dPart.split("-").map(Number);
  const base = (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
  if (!tPart) return base;
  const [hh, mm] = tPart.split(":").map(Number);
  return base + (hh * 60 + mm) / 1440;
};
const frac = (hh, mm = 0) => (hh * 60 + mm) / 1440;

const sparseFromRows = (rows, name = SOF_BASE_TAB) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  return wb;
};

const denseFromRows = (rows, name = SOF_BASE_TAB) => {
  const data = rows.map(r => r.map(v => {
    if (v === null || v === undefined || v === "") return undefined;
    if (typeof v === "number") return { t: "n", v };
    if (typeof v === "boolean") return { t: "b", v };
    return { t: "s", v: String(v) };
  }));
  const maxCol = Math.max(0, ...rows.map(r => r.length - 1));
  return {
    SheetNames: [name],
    Sheets: {
      [name]: {
        "!ref": XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, rows.length - 1), c: maxCol } }),
        "!data": data
      }
    }
  };
};

function makeRows() {
  const makeRow = () => Array(60).fill(null);
  const header0 = makeRow();
  const header1 = makeRow();

  // Linha 2: navio de 2024 (deve ser ignorado pelo corte >= 2025)
  const r2024 = makeRow();
  r2024[1] = "NAVIO ANTIGO 2024"; r2024[2] = "GUSA"; r2024[5] = serial("2024-12-20 08:00"); r2024[6] = serial("2024-12-21 10:00");
  r2024[12] = 5000; r2024[36] = "EXPORTAÇÃO";

  // Linha 3: navio de 2025 + ocorrência no mesmo dia + madrugada seguinte
  const r2025 = makeRow();
  r2025[1] = "RUKAI BENEFIT"; r2025[2] = "TARUGO DE AÇO"; r2025[3] = serial("2025-05-09 22:00"); r2025[4] = serial("2025-05-12 06:00");
  r2025[5] = serial("2025-05-10 08:00"); r2025[6] = serial("2025-05-11 20:00");
  r2025[9] = 1780; r2025[12] = 1779.26; r2025[36] = "EXPORTAÇÃO";
  r2025[39] = serial("2025-05-10"); r2025[42] = frac(8, 0); r2025[43] = frac(10, 30);
  r2025[44] = "1st"; r2025[45] = "1"; r2025[47] = "Loading steel billets."; r2025[48] = "Cargo"; r2025[49] = 120; r2025[50] = 500;
  r2025[52] = "RUKAI BENEFIT"; r2025[53] = "PÁTIO 9"; r2025[55] = 2000; r2025[59] = serial("2025-05-10 08:00");

  // Linha 4: ocorrência de chuva para o mesmo navio de 2025 atravessando a meia-noite (23:00 -> 01:00)
  const r2025Occ2 = makeRow();
  r2025Occ2[39] = serial("2025-05-10"); r2025Occ2[42] = frac(23, 0); r2025Occ2[43] = frac(1, 0);
  r2025Occ2[44] = "-"; r2025Occ2[45] = "-"; r2025Occ2[47] = "Not worked due to Not worked due to rain."; r2025Occ2[48] = "Rain";
  r2025Occ2[52] = "RUKAI BENEFIT"; r2025Occ2[59] = serial("2025-05-10 08:00");

  // Linha 5: navio de 2026 com nome parecido nas ocorrências + ocorrência com data texto BR
  const r2026 = makeRow();
  r2026[1] = "BBC MONT BLANC"; r2026[2] = "AMARRA"; r2026[3] = serial("2026-03-14 10:00"); r2026[4] = serial("2026-03-16 14:00");
  r2026[5] = serial("2026-03-14 12:00"); r2026[6] = serial("2026-03-16 12:00");
  r2026[12] = 28000; r2026[36] = "IMPORTAÇÃO";
  r2026[39] = "14/03/2026"; r2026[42] = frac(12, 0); r2026[43] = frac(18, 0);
  r2026[44] = "2nd"; r2026[45] = "2"; r2026[47] = "Discharging..general cargo."; r2026[48] = "Cargo"; r2026[49] = 40; r2026[50] = 350;
  r2026[52] = "BBC MONT BLANC 2026"; r2026[53] = "BERÇO 1"; r2026[55] = 1500; r2026[59] = serial("2026-03-14 12:00");

  return [header0, header1, r2024, r2025, r2025Occ2, r2026];
}

test("parseBaseSofWorkbook lê planilha densa e esparsa para 2025 e 2026 ignorando 2024", () => {
  const rows = makeRows();
  const operationsRecords = [
    { vessel: "MV BBC MONT BLANC", berthStart: "2026-03-14T13:00:00.000Z", operationStart: "2026-03-14T15:00:00.000Z", tons: 4200 }
  ];

  for (const wb of [denseFromRows(rows), sparseFromRows(rows)]) {
    const result = parseBaseSofWorkbook(wb, { operationsRecords, confirmed: {} });
    assert.equal(result.origin, "google-sheets");
    assert.equal(result.vessels.length, 2, "2024 fica fora; 2025 e 2026 entram");
    const [v2025, v2026] = result.vessels;
    assert.deepEqual([v2025.id, v2025.vessel, v2025.cargo, v2025.place], ["base-001", "RUKAI BENEFIT", "TARUGO", "PÁTIO 9"]);
    assert.equal(S.vesselMonth(v2025).year, 2025);
    assert.equal(v2025.events.length, 2);
    assert.equal(v2025.events[1].minutes, 120, "23:00 -> 01:00 atravessando meia-noite");
    assert.equal(v2025.events[1].description, "Not worked due to rain.");

    assert.deepEqual([v2026.id, v2026.vessel, v2026.cargo, v2026.place], ["base-002", "BBC MONT BLANC", "AMARRAS", "BERÇO 1"]);
    assert.equal(S.vesselMonth(v2026).year, 2026);
    assert.equal(v2026.events.length, 1);
    // Navio gusa/28000 t discorda de 4200 t da planilha de navios -> aplica fix-base-sof-tons
    assert.equal(v2026.tons, 4200);
    assert.equal(v2026.tonsBase, 28000);
    assert.ok(Object.keys(result.dictionary).length >= 2);
  }
});

test("applyBaseSofTons respeita sof-pesos-conferidos acima da planilha de navios", () => {
  const fixed = applyBaseSofTons(
    [{ id: "base-013", vessel: "INDUSTRIAL HOBART", operationStart: "2025-01-30T03:00:00.000Z", tons: 9000, events: [] }],
    [{ vessel: "INDUSTRIAL HOBART", operationStart: "2025-01-30T03:00:00.000Z", tons: 500 }],
    { confirmed: { "base-013": { tons: 473.067 } }, vesselRenames: {} }
  );
  assert.equal(fixed[0].tons, 473.067);
  assert.equal(fixed[0].tonsSource, "conferência da operação");
});

test("ensureSeed carrega histórico de 2025 e 2026 via loader e recorre ao Firestore quando Google falha", async () => {
  try {
    let calls = 0;
    sof.useSeed(null);
    sof.useSeedLoader(async () => {
      calls++;
      return {
        source: "Base SOF (Google Planilhas)",
        vessels: [
          {
            id: "base-001", source: "base", vessel: "NAVIO 2025", cargo: "TARUGO", operation: "EXPORTAÇÃO", tons: 1000,
            operationStart: "2025-04-10T05:00:00.000Z", operationEnd: "2025-04-11T05:00:00.000Z",
            events: [{ date: "2025-04-10", from: 480, minutes: 60, description: "Not worked due to rain." }]
          },
          {
            id: "base-002", source: "base", vessel: "NAVIO 2026", cargo: "GUSA", operation: "EXPORTAÇÃO", tons: 20000,
            operationStart: "2026-06-10T05:00:00.000Z", operationEnd: "2026-06-12T05:00:00.000Z",
            events: [{ date: "2026-06-10", from: 600, minutes: 120, description: "Loading pig iron in bulk." }]
          }
        ],
        dictionary: { rain: { counts: { Rain: 1 }, text: "Rain." } }
      };
    });

    const first = await sof.ensureSeed();
    const second = await sof.ensureSeed();
    assert.equal(calls, 1, "cache em memória reaproveitado");
    assert.equal(first.vessels.length, 2);
    assert.equal(second.vessels.length, 2);
    assert.equal(sof.lastSeedError(), "");

    // Simula falha primária com backup do Firestore disponível
    sof.useSeedLoader(
      async () => { throw new Error("Google Sheets 503"); },
      async () => ({
        source: "Base SOF (Firestore)",
        vessels: [
          { id: "base-001", source: "base", vessel: "NAVIO BACKUP 2025", cargo: "SAL", operation: "IMPORTAÇÃO", tons: 500, operationStart: "2025-02-01T05:00:00.000Z", operationEnd: "2025-02-02T05:00:00.000Z", events: [] }
        ],
        dictionary: {}
      })
    );
    const cached = await sof.ensureSeed();
    assert.equal(cached.vessels.length, 1);
    assert.equal(cached.vessels[0].vessel, "NAVIO BACKUP 2025");
    assert.match(sof.lastSeedError(), /cache.*Google Sheets 503/i);
  } finally {
    sof.useSeed(null);
    sof.useSeedLoader(null);
  }
});
