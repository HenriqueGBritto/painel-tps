/* Leitura e processamento das planilhas de Produção ("outras" e "potassio") no servidor.
   Em produção usa a Google Sheets API com a conta de serviço; sem ela ou se falhar, usa downloadWorkbook (.xlsx).
   O resultado já processado é guardado no Netlify Blobs (snapshots.mjs, kind = "production"). */
import { XLSX } from "./parsers.mjs";
import { serviceAccount } from "./google-auth.mjs";
import { googleToken } from "./google-auth.mjs";

export const PRODUCTION_WORKBOOKS = {
  outras: "1KDStqZVY5vBG4LwByytYa2QSyNcjg9KQJXlV1rN43PU",
  potassio: "12itSxDBxOiB9c-IsgN9lA0Xcyls0DgsLQ6cFeGugJ30"
};

const PRODUCTION_MIN_YEAR = 2026;
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const productionDay = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });

function isProductionDate(value) {
  return Object.prototype.toString.call(value) === "[object Date]" && !Number.isNaN(value.getTime());
}

function productionDateParts(date) {
  if (!isProductionDate(date)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "numeric", day: "numeric"
  }).formatToParts(date).map(part => [part.type, Number(part.value)]));
  return Number.isInteger(parts.year) && Number.isInteger(parts.month) && Number.isInteger(parts.day)
    ? { year: parts.year, month: parts.month, day: parts.day } : null;
}

function isSupportedProductionStart(start) {
  const parts = productionDateParts(start);
  return Boolean(parts && parts.year >= PRODUCTION_MIN_YEAR);
}

function productionResolveYear(month, baseYear, baseMonth) {
  if (!baseYear) return null;
  if (!baseMonth) return baseYear;
  if (baseMonth - month >= 6) return baseYear + 1;
  if (month - baseMonth >= 6) return baseYear - 1;
  return baseYear;
}

function parseProductionCsv(csv) {
  const rows = []; let row = [], cell = "", quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (char === '"') {
      if (quoted && csv[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && csv[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function productionTons(value) {
  const text = String(value || "").split("/").at(-1).trim().replace(/\s/g, "");
  if (!text || /#(DIV|NUM|VALUE|REF)!/i.test(text)) return null;
  const comma = text.lastIndexOf(","), dot = text.lastIndexOf(".");
  let normalized;
  if (comma >= 0 && dot >= 0) normalized = comma > dot ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  else if (comma >= 0) normalized = text.replace(",", ".");
  else normalized = /^-?\d{1,3}(\.\d{3})+$/.test(text) ? text.replace(/\./g, "") : text;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

function productionPlanTons(value) {
  const text = String(value ?? "").trim();
  return /^-?\d{1,3}(,\d{3})+$/.test(text) ? Number(text.replace(/,/g, "")) : productionTons(value);
}

function productionStart(rows, heading) {
  const label = rows.slice(0, heading).flat().find(cell => /INÍCIO\s*:?\s*\d{1,2}\/\d{1,2}\/\d{4}/i.test(cell || ""));
  const match = label?.match(/INÍCIO\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/i);
  return match ? new Date(`${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}T${(match[4] || "00").padStart(2, "0")}:${match[5] || "00"}:00-03:00`) : null;
}

function productionPeriodEnd(dateLabel, period, reference, startMonth = null) {
  const months = { jan: 1, fev: 2, feb: 2, mar: 3, abr: 4, apr: 4, mai: 5, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, set: 9, sep: 9, out: 10, oct: 10, nov: 11, dez: 12, dec: 12 };
  const date = dateLabel.match(/^(\d{1,2})\/([a-zç]{3})\.?$/i);
  const hours = period.match(/^(\d{2}):00\s*(?:às|à)\s*(\d{2}):00/i);
  const parts = isProductionDate(reference) ? productionDateParts(reference) : Number.isInteger(reference) ? { year: reference, month: startMonth } : null;
  if (!date || !hours || !months[date[2].toLowerCase()] || !parts?.year) return null;
  const month = months[date[2].toLowerCase()];
  const year = productionResolveYear(month, parts.year, parts.month);
  const rollover = Number(hours[2]) <= Number(hours[1]) ? 1 : 0;
  return new Date(Date.UTC(year, month - 1, Number(date[1]) + rollover, Number(hours[2]) + 3));
}

function productionClockMinutes(value) {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function parseProductionStops(rows, reference = new Date().getFullYear()) {
  const headerIndex = rows.findIndex(row => /^Data$/i.test(row[0]?.trim() || "") && /^Início$/i.test(row[1]?.trim() || "") && /^Término$/i.test(row[2]?.trim() || "") && row.some(cell => /Descriç/i.test(cell || "")));
  if (headerIndex < 0) return [];
  const descriptionIndex = rows[headerIndex].findIndex(cell => /Descriç/i.test(cell || ""));
  const months = { jan: 0, fev: 1, feb: 1, mar: 2, abr: 3, apr: 3, mai: 4, may: 4, jun: 5, jul: 6, ago: 7, aug: 7, set: 8, sep: 8, out: 9, oct: 9, nov: 10, dez: 11, dec: 11 };
  const dateFormat = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", timeZone: "UTC" });
  const refParts = isProductionDate(reference) ? productionDateParts(reference) : null;
  const baseYear = refParts?.year || (Number.isInteger(reference) ? reference : new Date().getFullYear());
  const baseMonth = refParts?.month ?? null;
  const stops = []; let currentDate = null, previousStart = null, currentYear = baseYear, previousMonth = null;
  for (const row of rows.slice(headerIndex + 1)) {
    const dateMatch = String(row[0] || "").trim().match(/^(\d{1,2})\/([a-zç]{3})\.?$/i);
    if (dateMatch && months[dateMatch[2].toLowerCase()] !== undefined) {
      const monthIndex = months[dateMatch[2].toLowerCase()], month = monthIndex + 1;
      currentYear = baseMonth !== null
        ? productionResolveYear(month, baseYear, baseMonth)
        : (previousMonth !== null && previousMonth - month >= 6 ? currentYear + 1 : currentYear);
      previousMonth = month;
      currentDate = new Date(Date.UTC(currentYear, monthIndex, Number(dateMatch[1])));
      previousStart = null;
    }
    const start = productionClockMinutes(row[1]);
    const end = productionClockMinutes(row[2]);
    const description = String(row[descriptionIndex] || "").trim();
    if (start === null || end === null || !description || !currentDate) continue;
    if (!dateMatch && previousStart !== null && start < previousStart) {
      currentDate = new Date(currentDate.getTime() + 86400000);
      currentYear = currentDate.getUTCFullYear();
      previousMonth = currentDate.getUTCMonth() + 1;
    }
    previousStart = start;
    const duration = (end - start + 1440) % 1440;
    if (!duration) continue;
    const startAt = new Date(currentDate.getTime() + (start + 180) * 60000);
    stops.push({
      date: dateFormat.format(currentDate), start: String(row[1]).slice(0, 5), end: String(row[2]).slice(0, 5),
      location: String(row[3] || "").trim(), description, duration, startAt, endAt: new Date(startAt.getTime() + duration * 60000)
    });
  }
  return stops;
}

function parseProductionStage(rows, heading, start, stage) {
  const totalColumn = rows[heading].findIndex(cell => /TOTAL P\/ TURNO/i.test(cell));
  const crewColumn = rows[heading].findIndex(cell => /Ternos p\/ Turno/i.test(cell));
  const holdColumns = rows[heading].flatMap((cell, index) => {
    const match = String(cell || "").match(/^Porão\s+(\d+)$/i);
    return match ? [{ number: Number(match[1]), index }] : [];
  });
  const shifts = [], periods = []; let currentDate = "", summaryRow = null;
  for (const row of rows.slice(heading + 1)) {
    const first = row[0]?.trim() || "";
    if (/^TOTAL (?:DESEMBARCADO|EMBARCADO) POR PORÃO/i.test(first)) { summaryRow = row; break; }
    if (/^NAVIO FUNDEADO/i.test(first)) break;
    if (/^\d{1,2}\/[a-zç]{3}\.?$/i.test(first)) currentDate = first;
    const period = row[2]?.trim() || "";
    if (!currentDate || !/^\d{2}:00\s*(?:às|à)\s*\d{2}:00/i.test(period)) continue;
    const end = productionPeriodEnd(currentDate, period, start);
    if (!end) continue;
    const from = new Date(end.getTime() - 6 * 3600000);
    const tons = productionTons(row[totalColumn]);
    const entry = {
      date: productionDay.format(from), period, stage, tons: tons || 0, from, end,
      crewCount: crewColumn < 0 ? null : productionTons(row[crewColumn]),
      byHold: Object.fromEntries(holdColumns.map(hold => [hold.number, productionTons(row[hold.index]) || 0]))
    };
    periods.push(entry);
    if (tons !== null && tons > 0) shifts.push(entry);
  }
  const calculated = shifts.reduce((sum, shift) => sum + shift.tons, 0);
  const produced = productionTons(summaryRow?.[totalColumn]) ?? calculated;
  const holds = holdColumns.map(({ number, index }) => ({
    number, index,
    planned: productionTons(rows[heading + 1]?.[index]),
    produced: productionTons(summaryRow?.[index]) ?? 0
  }));
  return { shifts, periods, calculated, produced, holds, summaryRow };
}

export function parseProductionSheet(csv, expectedVessel, now = Date.now()) {
  const rows = Array.isArray(csv) ? csv : parseProductionCsv(csv);
  const sheetVessel = rows[2]?.[0]?.trim();
  if (sheetVessel && sheetVessel.toLocaleUpperCase("pt-BR") !== expectedVessel.toLocaleUpperCase("pt-BR")) {
    throw new Error(`A aba recebida não corresponde a ${expectedVessel}.`);
  }
  const heading = rows.findIndex(row => row[0]?.trim() === "Data" && row.some(cell => /TOTAL P\/ TURNO/i.test(cell)));
  if (heading < 0) throw new Error("Não encontrei a tabela de produção nesta aba.");
  const quantityRow = rows.find(row => /^CARGA:/i.test(row[0]?.trim() || ""));
  const berthPlanned = productionTons(quantityRow?.[4]);
  const cargo = quantityRow?.[0]?.replace(/^CARGA:\s*/i, "").trim() || "Carga não informada";
  const start = productionStart(rows, heading);
  const berth = parseProductionStage(rows, heading, start, "Atracado");
  const offshoreMarker = rows.findIndex((row, index) => index > heading && /^NAVIO FUNDEADO/i.test(row[0]?.trim() || ""));
  const offshoreHeading = offshoreMarker < 0 ? -1 : rows.findIndex((row, index) => index > offshoreMarker && row[0]?.trim() === "Data" && row.some(cell => /TOTAL P\/ TURNO/i.test(cell)));
  const offshore = offshoreHeading < 0 ? null : parseProductionStage(rows, offshoreHeading, start, "Fundeado");
  const hasOffshore = !!(offshore && offshore.produced > 0);
  const combinedPlanRow = hasOffshore ? rows.find((row, index) => index > offshoreHeading && /^PLANO DE CARGA POR PORÃO/i.test(row[0]?.trim() || "")) : null;
  const holds = berth.holds.map(hold => ({
    number: hold.number,
    planned: productionPlanTons(combinedPlanRow?.[hold.index]) ?? hold.planned,
    produced: hold.produced + (hasOffshore ? offshore.holds.find(item => item.number === hold.number)?.produced || 0 : 0)
  }));
  const combinedPlanned = combinedPlanRow ? holds.reduce((sum, hold) => sum + (hold.planned || 0), 0) : null;
  const planned = combinedPlanned > 0 ? combinedPlanned : berthPlanned;
  const shifts = [...berth.shifts, ...(hasOffshore ? offshore.shifts : [])].sort((a, b) => (a.end?.getTime() || 0) - (b.end?.getTime() || 0));
  const periods = [...berth.periods, ...(hasOffshore ? offshore.periods : [])].sort((a, b) => a.from - b.from);
  const calculated = berth.calculated + (hasOffshore ? offshore.calculated : 0);
  const produced = berth.produced + (hasOffshore ? offshore.produced : 0);
  const lastShift = shifts.at(-1) || null;
  const stops = parseProductionStops(rows, start || new Date(now).getFullYear());
  const latestStopEnd = Math.max(0, ...stops.filter(stop => stop.endAt.getTime() <= now).map(stop => stop.endAt.getTime()));
  const lastCompletedPeriod = periods.filter(period => period.end.getTime() <= latestStopEnd).at(-1);
  const asOfEnd = lastShift?.end && (!lastCompletedPeriod || lastShift.end >= lastCompletedPeriod.end) ? lastShift.end : lastCompletedPeriod?.end || null;
  const elapsedDays = start && asOfEnd && asOfEnd > start ? (asOfEnd - start) / 86400000 : null;
  const dailyRate = elapsedDays > 0 ? produced / elapsedDays : null;
  const remaining = planned === null ? null : Math.max(0, planned - produced);
  const eta = dailyRate > 0 && remaining !== null ? new Date(asOfEnd.getTime() + remaining / dailyRate * 86400000) : null;
  return {
    vessel: expectedVessel, cargo, planned, produced, calculated, holds, shifts, periods, stops,
    start, lastShift, asOfEnd, elapsedDays, dailyRate, eta,
    berthProduced: berth.produced, offshoreProduced: hasOffshore ? offshore.produced : 0
  };
}

async function readProductionViaApi(id, { account, fetchImpl, now, timeout = 25000 }) {
  const authHeader = `Bearer ${await googleToken(account, fetchImpl, now)}`;
  const metaResponse = await fetchImpl(`${SHEETS_API}/${id}?fields=sheets.properties(sheetId,title)`, {
    headers: { Authorization: authHeader }, signal: AbortSignal.timeout(timeout)
  });
  const metaBody = await metaResponse.json().catch(() => ({}));
  if (!metaResponse.ok) throw new Error(`API ${metaResponse.status}`);
  const sheets = (metaBody.sheets || [])
    .map(item => item?.properties)
    .filter(prop => prop?.title && !/^LINEUP$/i.test(prop.title));
  if (!sheets.length) return { sheets: [], rowsByTitle: {} };
  const params = new URLSearchParams({ majorDimension: "ROWS", valueRenderOption: "FORMATTED_VALUE" });
  sheets.forEach(s => params.append("ranges", `'${s.title.replace(/'/g, "''")}'`));
  const valuesResponse = await fetchImpl(`${SHEETS_API}/${id}/values:batchGet?${params}`, {
    headers: { Authorization: authHeader }, signal: AbortSignal.timeout(timeout)
  });
  const valuesBody = await valuesResponse.json().catch(() => ({}));
  if (!valuesResponse.ok) throw new Error(`API ${valuesResponse.status}`);
  const valueRanges = valuesBody.valueRanges || [];
  const rowsByTitle = {};
  sheets.forEach((s, index) => {
    rowsByTitle[s.title] = (valueRanges[index]?.values || []).map(row => row.map(cell => cell === null || cell === undefined ? "" : String(cell)));
  });
  return { sheets, rowsByTitle };
}

export async function loadProductionDataset({ fetcher = fetch, downloadWorkbook, now = Date.now } = {}) {
  const current = now();
  const account = serviceAccount();
  const data = {}, sourceUrls = {}, errors = {};
  const results = await Promise.all(Object.entries(PRODUCTION_WORKBOOKS).map(async ([sourceKind, id]) => {
    let sheetsMeta = null, rowsByTitle = null;
    if (account) {
      try {
        const apiResult = await readProductionViaApi(id, { account, fetchImpl: fetcher, now: current });
        sheetsMeta = apiResult.sheets;
        rowsByTitle = apiResult.rowsByTitle;
      } catch (error) {
        console.log(`API de Produção falhou para ${sourceKind} (${error.message}); tentando .xlsx.`);
      }
    }
    if (!rowsByTitle) {
      const bytes = await downloadWorkbook(id, fetcher, ["sheets", "drive"]);
      const workbook = XLSX.read(bytes, { type: "array" });
      sheetsMeta = workbook.SheetNames
        .filter(name => !/^LINEUP$/i.test(name))
        .map(title => ({ title, sheetId: workbook.Sheets[title]?.["!id"] }));
      rowsByTitle = Object.fromEntries(sheetsMeta.map(s => [
        s.title,
        parseProductionCsv(XLSX.utils.sheet_to_csv(workbook.Sheets[s.title], { raw: false }))
      ]));
    }
    const localData = {}, localUrls = {}, localErrors = {};
    for (const { title: sheetName, sheetId: gid } of sheetsMeta) {
      const rows = rowsByTitle[sheetName] || [];
      const start = productionStart(rows, Math.min(rows.length, 12));
      if (!isSupportedProductionStart(start)) continue;
      const key = `${sourceKind}:${sheetName}`;
      try {
        const vessel = rows[2]?.[0]?.trim() || sheetName.trim();
        localData[key] = { ...parseProductionSheet(rows, vessel, current), sourceKind, sheetName };
        localUrls[key] = `https://docs.google.com/spreadsheets/d/${id}/edit${gid === undefined ? "" : `?gid=${gid}`}`;
      } catch (error) {
        localErrors[key] = `${sheetName}: ${error.message}`;
      }
    }
    return { sourceKind, data: localData, urls: localUrls, errors: localErrors };
  }).map(promise => promise.catch(error => ({ error }))));

  Object.entries(PRODUCTION_WORKBOOKS).forEach(([sourceKind], index) => {
    const result = results[index];
    if (result.error) {
      errors[sourceKind] = `Não foi possível consultar a planilha de ${sourceKind === "potassio" ? "potássio" : "outras cargas"}.`;
      return;
    }
    Object.assign(data, result.data);
    Object.assign(sourceUrls, result.urls);
    Object.assign(errors, result.errors);
  });

  return {
    generatedAt: new Date(current).toISOString(),
    origin: account ? "google-sheets-api" : "google-sheets",
    data,
    sourceUrls,
    errors
  };
}
