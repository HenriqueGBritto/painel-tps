import assert from "node:assert/strict";
import { test } from "node:test";
import { splitText, validateDischarge, validateOperations, saveDataset, loadDataset } from "../netlify/lib/dataset.mjs";

test("divide e recompõe dados UTF-8 sem ultrapassar o limite", () => {
  const source = "Navio 🚢 São Paulo · ".repeat(500);
  const chunks = splitText(source, 451);
  assert.ok(chunks.length > 10);
  assert.equal(chunks.join(""), source);
  assert.ok(chunks.every(chunk => Buffer.byteLength(chunk, "utf8") <= 451));
});

test("rejeita estruturas sem as abas essenciais e aceita gusaSource dinâmico", () => {
  assert.equal(validateOperations({ source: "navios.xlsm", records: [] }), false);
  assert.equal(validateDischarge({ source: "indicadores.xlsx", dischargeDays: [] }), false);
  const base = {
    source: "dados_navios.xlsx",
    records: [{ vessel: "NAVIO A", year: 2027, tons: 10000 }],
    activeRecords: [], gusaRecords: [], gusaActiveRecords: [], lineupRecords: []
  };
  assert.equal(validateOperations({ ...base, gusaSource: "BASE_GUSA_2026" }), true);
  assert.equal(validateOperations({ ...base, gusaSource: "BASE_GUSA_2027" }), true);
  assert.equal(validateOperations({ ...base, gusaSource: null }), true);
  assert.equal(validateOperations({ ...base, gusaSource: "OUTRA_ABA" }), false);
});

test("grava os blocos antes de publicar a referência e lê a versão ativa", async () => {
  const documents = new Map();
  const db = {
    collection(name) {
      return { doc(id) {
        const key = `${name}/${id}`;
        return {
          async set(value) { documents.set(key, value); },
          async get() { return { exists: documents.has(key), data: () => documents.get(key) }; },
          collection(child) {
            return { doc(chunkId) {
              const chunkKey = `${key}/${child}/${chunkId}`;
              return {
                async set(value) { documents.set(chunkKey, value); },
                async get() { return { exists: documents.has(chunkKey), data: () => documents.get(chunkKey) }; }
              };
            } };
          }
        };
      } };
    }
  };
  const data = { source: "navios.xlsm", records: Array.from({ length: 20000 }, (_, i) => ({ vessel: `Navio ${i} 🚢`, tons: i })) };
  const result = await saveDataset(db, "operations", data);
  assert.ok(result.chunkCount > 1);
  assert.deepEqual(await loadDataset(db, "operations"), data);

  const teamData = { generatedAt: "2026-12-15T10:00:00.000Z", people: [{ id: "1", name: "Roger" }], absences: [], trainings: [] };
  await saveDataset(db, "team", teamData);
  assert.deepEqual(await loadDataset(db, "team"), teamData);

  const purchasesData = { generatedAt: "2026-12-15T10:00:00.000Z", records: [{ rms: "101", total: 500 }], budget: { byType: {} } };
  await saveDataset(db, "purchases", purchasesData);
  assert.deepEqual(await loadDataset(db, "purchases"), purchasesData);

  const roadData = { generatedAt: "2026-12-18T10:00:00.000Z", origin: "geport-api", totalRecords: 1, records: [{ id: "1", plate: "ABC1D23", cargo: "Minério" }] };
  await saveDataset(db, "road", roadData);
  assert.deepEqual(await loadDataset(db, "road"), roadData);

  const sofData = { source: "Base SOF", generatedAt: "2026-12-18T10:00:00.000Z", vessels: [{ id: "base-001", vessel: "NAVIO 2025", events: [] }], dictionary: {} };
  await saveDataset(db, "sof", sofData);
  assert.deepEqual(await loadDataset(db, "sof"), sofData);
});
