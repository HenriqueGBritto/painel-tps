/* Leitura dinâmica da aba "Base SOF" da planilha de indicadores (2025, 2026+) + aplicação das regras
   de correção de tonelagem (scripts/fix-base-sof-tons.mjs e scripts/sof-pesos-conferidos.json).
   Mantida separada de sof.mjs para evitar dependência circular com snapshots.mjs e sheets.mjs. */
import { XLSX } from "./parsers.mjs";
import standards from "./sof-standards.json" with { type: "json" };
import confirmedTons from "../../scripts/sof-pesos-conferidos.json" with { type: "json" };
import "../../public/sof-core.js";

const Sof = globalThis.TpsSof;
const DAY = 86400000;
const GUSA_SIZE = 15000;

export const SOF_BASE_TAB = "Base SOF";
// Colunas usadas de "Base SOF" (0 = A): B, C, D, E, F, G, J, M, AK, AN, AQ, AR, AS, AT, AV, AW, AX, AY, BA, BB, BD, BH.
export const SOF_BASE_COLUMNS = [1, 2, 3, 4, 5, 6, 9, 12, 36, 39, 42, 43, 44, 45, 47, 48, 49, 50, 52, 53, 55, 59];

const CARGO_ALIASES = {
  AMARRA: "AMARRAS",
  "TARUGO DE AÇO": "TARUGO",
  "SAL A GRANEL": "SAL",
  "CARGA GERAL/ CONT.": "CARGA GERAL / CONTAINER",
  "CARGA GERAL / CONT.": "CARGA GERAL / CONTAINER",
  DORMENTE: "DORMENTES"
};

const text = value => String(value ?? "").replace(/\s+/g, " ").trim();
const blank = value => !text(value) || text(value) === "-";
const cargoName = value => {
  const name = text(value).toUpperCase();
  return CARGO_ALIASES[name] || name;
};

function sheetCell(sheet, row, col) {
  const cell = sheet?.["!data"]?.[row]?.[col] || sheet?.[XLSX.utils.encode_cell({ r: row, c: col })];
  return cell?.v ?? null;
}

function numeric(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "-") return null;
    const clean = trimmed.includes(",")
      ? trimmed.replace(/\./g, "").replace(",", ".")
      : /^-?\d{1,3}(\.\d{3})+$/.test(trimmed)
        ? trimmed.replace(/\./g, "")
        : trimmed;
    const parsed = Number(clean);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseTextDateIso(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return Sof.localIso(trimmed, 0);
  const isoMatch = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(trimmed);
  if (isoMatch) {
    const [, day, time, zone] = isoMatch;
    const fullTime = time.length === 5 ? `${time}:00` : time;
    const parsed = new Date(`${day}T${fullTime}${zone || "-03:00"}`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const brMatch = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  if (brMatch) {
    const [, dd, mm, yyyy, hh = "00", min = "00"] = brMatch;
    return Sof.localIso(`${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`, Number(hh) * 60 + Number(min));
  }
  return null;
}

function dateIso(value) {
  if (typeof value === "number") return Sof.serialIso(value);
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string") return parseTextDateIso(value);
  return null;
}

function eventDate(value) {
  if (typeof value === "number") return Sof.serialDate(value);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getTime() - 3 * 3600000).toISOString().slice(0, 10);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^20\d\d-\d\d-\d\d/.test(trimmed)) return trimmed.slice(0, 10);
    const br = /^(\d{1,2})\/(\d{1,2})\/(20\d\d)/.exec(trimmed);
    if (br) return `${br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
  }
  return null;
}

function dateSerial(value) {
  const num = numeric(value);
  if (num !== null) return num;
  const iso = dateIso(value);
  if (!iso) return null;
  return (Date.parse(iso) - 3 * 3600000) / DAY + 25569;
}

const sameSerial = (a, b) => a !== null && b !== null && Math.abs(a - b) < 1e-6;

/** Navio da planilha de navios com o mesmo nome e atracação/início mais próximos (até 5 dias). */
export function matchOperation(vessel, records) {
  const key = Sof.vesselKey(vessel?.vessel);
  if (!key || !Array.isArray(records) || !records.length) return null;
  // A planilha de navios pode ainda usar o nome antigo (com operação, mês ou erro de digitação).
  if (vessel.originalName) {
    return matchOperation({ ...vessel, originalName: "" }, records)
      || matchOperation({ ...vessel, vessel: vessel.originalName, originalName: "" }, records);
  }
  const when = Date.parse(vessel.berthStart || vessel.operationStart);
  const operationWhen = Date.parse(vessel.operationStart || "");
  const start = r => {
    if (!Number.isFinite(operationWhen)) return 0;
    const at = Date.parse(r.operationStart || "");
    return Number.isFinite(at) ? Math.abs(at - operationWhen) : Infinity;
  };
  const other = r => vessel.operation && r.operation !== vessel.operation ? 1 : 0;
  const near = records.filter(r => {
    const k = Sof.vesselKey(r.vessel);
    return k && (k === key || (Math.min(k.length, key.length) >= 5 && (k.startsWith(key) || key.startsWith(k))));
  }).map(r => ({ r, gap: Math.abs(Date.parse(r.berthStart || r.operationStart || "") - when), start: start(r) }))
    .filter(x => Number.isFinite(x.gap) && x.gap < 5 * DAY)
    .sort((a, b) => (a.start - b.start) || a.gap - b.gap || other(a.r) - other(b.r));
  return near[0]?.r || null;
}

const agree = (a, b) => a > 0 && b > 0 && Math.abs(a - b) / Math.max(a, b) < 0.03;
const round3 = value => Math.round(value * 1000) / 1000;

/** Peso certo do navio: { tons, why } quando precisa trocar, null quando o da base está certo. */
export function fixedTons(base, sheet, events) {
  if (agree(base, sheet)) return null;
  const confirms = value => agree(events, value) || agree(events / 1000, value);
  if (sheet > 0 && Math.max(base || 0, sheet) < GUSA_SIZE && confirms(sheet) && !confirms(base)) {
    return { tons: sheet, why: "planilha de navios (confirmada pelas ocorrências do SOF)" };
  }
  if (Math.max(base || 0, sheet || 0) < GUSA_SIZE && sheet !== null) return null;
  if (sheet > 0 && agree(sheet * 1000, base)) return null;
  if (sheet > 0) return { tons: sheet, why: "planilha de navios" };
  if (base >= GUSA_SIZE && events > 0 && events < base / 2) return { tons: events, why: "soma das ocorrências do SOF" };
  return null;
}

export function applyBaseSofTons(vessels, operationsRecords = [], { confirmed = confirmedTons, vesselRenames = standards.vessels } = {}) {
  return vessels.map(vessel => {
    const base = vessel.tonsBase ?? vessel.tons;
    const renamedName = vesselRenames?.[vessel.vessel];
    const match = matchOperation(renamedName ? { ...vessel, vessel: renamedName, originalName: vessel.vessel } : vessel, operationsRecords);
    const eventsWeight = round3((vessel.events || []).reduce((sum, e) => sum + (e.weight || 0), 0));
    const checked = confirmed?.[vessel.id];
    const fix = checked
      ? (agree(checked.tons, base) && Math.abs(checked.tons - base) < 0.001 ? null : { tons: checked.tons, why: "conferência da operação" })
      : fixedTons(base, match ? match.tons : null, eventsWeight);
    if (!fix) return { ...vessel, tons: base };
    return { ...vessel, tons: round3(fix.tons), tonsBase: base, tonsSource: fix.why, invoiceTons: null };
  });
}

function findBaseSofSheet(workbook) {
  const names = Object.keys(workbook?.Sheets || {});
  const exact = names.find(name => name === SOF_BASE_TAB);
  if (exact) return workbook.Sheets[exact];
  const fallback = names.find(name => name.trim().toLowerCase() === SOF_BASE_TAB.toLowerCase());
  return fallback ? workbook.Sheets[fallback] : null;
}

/** Interpreta a aba "Base SOF" da planilha de indicadores (2025, 2026+) preservando IDs e dicionário. */
export function parseBaseSofWorkbook(workbook, { operationsRecords = [], confirmed = confirmedTons, vesselRenames = standards.vessels, fetchedAt = new Date() } = {}) {
  const sheet = findBaseSofSheet(workbook);
  if (!sheet) throw new Error(`Aba ${SOF_BASE_TAB} não encontrada na planilha de indicadores.`);
  const maxRow = sheet["!ref"]
    ? XLSX.utils.decode_range(sheet["!ref"]).e.r
    : (Array.isArray(sheet["!data"]) ? sheet["!data"].length - 1 : 0);

  const rawVessels = [];
  const visits = new Map();

  for (let row = 2; row <= maxRow; row++) {
    const vesselName = text(sheetCell(sheet, row, 1)); // B
    if (vesselName) {
      const operationStart = dateIso(sheetCell(sheet, row, 5)); // F
      const year = Sof.vesselMonth({ operationStart })?.year;
      if (year >= 2025 && year <= 2100) {
        rawVessels.push({
          vessel: vesselName.toUpperCase(),
          cargo: cargoName(sheetCell(sheet, row, 2)), // C
          operation: text(sheetCell(sheet, row, 36)).toUpperCase(), // AK
          berthStart: dateIso(sheetCell(sheet, row, 3)), // D
          berthEnd: dateIso(sheetCell(sheet, row, 4)), // E
          operationStart,
          operationEnd: dateIso(sheetCell(sheet, row, 6)), // G
          tons: numeric(sheetCell(sheet, row, 12)) || 0, // M
          invoiceTons: numeric(sheetCell(sheet, row, 9)) || null, // J
          startSerial: dateSerial(sheetCell(sheet, row, 5)), // F
          events: []
        });
      }
    }

    const occDateRaw = sheetCell(sheet, row, 39); // AN
    const occDescRaw = sheetCell(sheet, row, 47); // AV
    if (numeric(occDateRaw) === null && !eventDate(occDateRaw)) continue;
    if (blank(occDescRaw)) continue;
    const visitName = text(sheetCell(sheet, row, 52)); // BA
    const visitStart = dateSerial(sheetCell(sheet, row, 59)); // BH
    const visitKey = `${Sof.vesselKey(visitName)}|${visitStart ?? ""}`;
    if (!visits.has(visitKey)) visits.set(visitKey, { name: visitName, start: visitStart, rows: [] });
    visits.get(visitKey).rows.push(row);
  }

  for (const visit of visits.values()) {
    const key = Sof.vesselKey(visit.name);
    let target = rawVessels.find(v => Sof.vesselKey(v.vessel) === key && sameSerial(v.startSerial, visit.start));
    if (!target && visit.start !== null) {
      const near = rawVessels.filter(v => {
        const k = Sof.vesselKey(v.vessel);
        return v.startSerial !== null && k && (k.startsWith(key) || key.startsWith(k)) && Math.abs(v.startSerial - visit.start) < 5;
      }).sort((a, b) => Math.abs(a.startSerial - visit.start) - Math.abs(b.startSerial - visit.start));
      target = near[0];
    }
    if (!target) continue;
    for (const row of visit.rows) {
      const date = eventDate(sheetCell(sheet, row, 39)); // AN
      const from = Sof.timeMinutes(sheetCell(sheet, row, 42)); // AQ
      const to = Sof.timeMinutes(sheetCell(sheet, row, 43)); // AR
      if (!date || from === null || to === null) continue;
      target.standardRate ||= numeric(sheetCell(sheet, row, 55)) || null; // BD
      target.place ||= text(sheetCell(sheet, row, 53)); // BB
      target.events.push({
        date,
        from,
        minutes: to >= from ? to - from : to + 1440 - from,
        gang: blank(sheetCell(sheet, row, 44)) ? "" : text(sheetCell(sheet, row, 44)), // AS
        hold: blank(sheetCell(sheet, row, 45)) ? "" : text(sheetCell(sheet, row, 45)), // AT
        description: Sof.cleanDescription(sheetCell(sheet, row, 47)), // AV
        volume: numeric(sheetCell(sheet, row, 49)), // AX
        weight: numeric(sheetCell(sheet, row, 50)), // AY
        responsible: Sof.canonicalResponsible(sheetCell(sheet, row, 48)) // AW
      });
    }
  }

  const withIds = rawVessels.map(({ startSerial, ...vessel }, index) => ({
    id: `base-${String(index + 1).padStart(3, "0")}`,
    source: "base",
    ...vessel
  }));
  const vessels = applyBaseSofTons(withIds, operationsRecords, { confirmed, vesselRenames });
  const dictionary = Sof.learn(
    vessels.flatMap(v => v.events.map(e => ({ ...e, key: Sof.normalizeDescription(e.description) })))
  );

  return {
    source: "Base SOF (planilha de indicadores)",
    generatedAt: fetchedAt.toISOString(),
    origin: "google-sheets",
    vessels,
    dictionary
  };
}
