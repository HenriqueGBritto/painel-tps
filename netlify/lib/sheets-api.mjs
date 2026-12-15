/* Leitura autenticada das planilhas no Google Planilhas e no Google Drive, com conta de serviço (escopo somente leitura).
   Cada planilha precisa estar compartilhada como Leitor com o e-mail da conta de serviço (FIREBASE_SERVICE_ACCOUNT_JSON). */
import { XLSX } from "./parsers.mjs";
import { cachedGoogleToken, clearTokenCache, READONLY_SCOPE } from "./google-auth.mjs";

const API = "https://sheets.googleapis.com/v4/spreadsheets";
const DRIVE_API = "https://www.googleapis.com/drive/v3/files";
const DEFAULT_MAX_BYTES = 40 * 1024 * 1024;
const isZip = bytes => bytes.byteLength > 100 && bytes[0] === 0x50 && bytes[1] === 0x4b;

export { clearTokenCache };

/** Aceita o ID puro ou qualquer link do Google Planilhas/Drive. */
export function sheetId(value) {
  const text = String(value || "").trim();
  const match = /\/d\/([A-Za-z0-9_-]{20,})/.exec(text) || /[?&]id=([A-Za-z0-9_-]{20,})/.exec(text) || /^([A-Za-z0-9_-]{20,})$/.exec(text);
  return match ? match[1] : null;
}

const quoted = tab => `'${tab.replace(/'/g, "''")}'`;
const cellOf = value => value === "" || value === null || value === undefined ? null
  : typeof value === "number" ? { t: "n", v: value } : typeof value === "boolean" ? { t: "b", v: value } : { t: "s", v: String(value) };

/** Aba inteira (linhas) → planilha do SheetJS. */
function sheetFromRows(rows) {
  return XLSX.utils.aoa_to_sheet((rows || []).map(row => row.map(value => value === "" ? null : value)));
}

/** Só algumas colunas → planilha "densa" ({ "!ref", "!data" }), como a de fast-xlsx.mjs. */
function sheetFromColumns(columns) {
  const data = [];
  let maxRow = 0, maxCol = 0;
  for (const [col, values] of columns) {
    (values || []).forEach((value, row) => {
      const cell = cellOf(value);
      if (!cell) return;
      (data[row] ||= [])[col] = cell;
      maxRow = Math.max(maxRow, row); maxCol = Math.max(maxCol, col);
    });
  }
  return { "!ref": XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxRow, c: maxCol } }), "!data": data };
}

export function googleApiError(response, body, { account, label = "", apiName = "Google Planilhas (API)" } = {}) {
  const email = account?.client_email || "a conta de serviço";
  const target = label ? ` (${label})` : "";
  const message = String(body?.error?.message || "");
  if (response.status === 403) {
    if (/disabled|has not been used|accessNotConfigured/i.test(message)) {
      return new Error(`${apiName}: API desativada no projeto do Google Cloud de ${email}. Ative a API no console do Google Cloud.`);
    }
    return new Error(`${apiName}: a planilha${target} não está compartilhada com a conta de serviço do painel (${email}). Compartilhe como Leitor.`);
  }
  if (response.status === 404) {
    return new Error(`${apiName}: planilha${target} não encontrada (confira o ID ou compartilhe com ${email} como Leitor).`);
  }
  return new Error(`${apiName}: ${message || `HTTP ${response.status}`}.`);
}

function requireAccount(account) {
  if (!account) throw new Error("Conta de serviço não configurada (FIREBASE_SERVICE_ACCOUNT_JSON).");
}

/** plan: { aba: null (inteira) | [colunas, 0 = A] } ou predicado (aba) => boolean. */
export async function readWorkbookViaApi(id, plan, { account, fetchImpl = fetch, now = Date.now(), timeout = 25000, label = "" } = {}) {
  requireAccount(account);
  const started = Date.now();
  const authHeader = `Bearer ${await cachedGoogleToken(account, { fetchImpl, now, scope: READONLY_SCOPE })}`;
  let resolved = plan;
  if (typeof plan === "function") {
    const metaResponse = await fetchImpl(`${API}/${encodeURIComponent(id)}?fields=sheets.properties.title`, {
      headers: { Authorization: authHeader }, signal: AbortSignal.timeout(timeout)
    });
    const metaBody = await metaResponse.json?.().catch(() => ({})) || {};
    if (!metaResponse.ok) throw googleApiError(metaResponse, metaBody, { account, label });
    const matched = (metaBody.sheets || []).map(sheet => sheet?.properties?.title)
      .filter(title => typeof title === "string" && plan(title));
    if (!matched.length) throw new Error(`Google Planilhas (API): nenhuma aba esperada foi encontrada${label ? ` (${label})` : ""}.`);
    resolved = Object.fromEntries(matched.map(tab => [tab, null]));
  }
  const tabs = Object.keys(resolved);
  const byColumn = tabs.some(tab => resolved[tab]);
  const ranges = byColumn
    ? tabs.flatMap(tab => resolved[tab].map(col => ({ tab, col, range: `${quoted(tab)}!${XLSX.utils.encode_col(col)}:${XLSX.utils.encode_col(col)}` })))
    : tabs.map(tab => ({ tab, range: quoted(tab) }));
  const params = new URLSearchParams({ majorDimension: byColumn ? "COLUMNS" : "ROWS", valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "SERIAL_NUMBER" });
  ranges.forEach(r => params.append("ranges", r.range));
  const response = await fetchImpl(`${API}/${encodeURIComponent(id)}/values:batchGet?${params}`, {
    headers: { Authorization: authHeader }, signal: AbortSignal.timeout(timeout)
  });
  const body = await response.json?.().catch(() => ({})) || {};
  if (!response.ok) throw googleApiError(response, body, { account, label });
  const values = body.valueRanges || [];
  if (values.length !== ranges.length) throw new Error("Google Planilhas (API): resposta incompleta.");
  const Sheets = {};
  for (const tab of tabs) {
    const mine = ranges.map((r, i) => ({ ...r, values: values[i].values || [] })).filter(r => r.tab === tab);
    Sheets[tab] = byColumn ? sheetFromColumns(mine.map(r => [r.col, r.values[0] || []])) : sheetFromRows(mine[0].values);
  }
  console.log(`Planilha ${id} lida pela API em ${Date.now() - started} ms (${ranges.length} intervalos).`);
  return { SheetNames: tabs, Sheets };
}

/** Baixa arquivo .xlsx/.xlsm do Drive ou exporta planilha nativa via Drive API v3 autenticada (somente leitura). */
export async function downloadWorkbookViaDrive(id, { account, fetchImpl = fetch, now = Date.now(), timeout = 25000, label = "", maxBytes = DEFAULT_MAX_BYTES } = {}) {
  requireAccount(account);
  const started = Date.now();
  const authHeader = `Bearer ${await cachedGoogleToken(account, { fetchImpl, now, scope: READONLY_SCOPE })}`;
  const mediaUrl = `${DRIVE_API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  let response = await fetchImpl(mediaUrl, { headers: { Authorization: authHeader }, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) {
    const body = await response.json?.().catch(() => ({})) || {};
    const notBinary = response.status === 403 && (
      body?.error?.errors?.some(item => item.reason === "fileNotDownloadable") ||
      /Only files with binary content can be downloaded|Use Export with Google Docs/i.test(String(body?.error?.message || ""))
    );
    if (!notBinary) throw googleApiError(response, body, { account, label, apiName: "Google Drive (API)" });
    const exportUrl = `${DRIVE_API}/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}&supportsAllDrives=true`;
    response = await fetchImpl(exportUrl, { headers: { Authorization: authHeader }, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) {
      const exportBody = await response.json?.().catch(() => ({})) || {};
      throw googleApiError(response, exportBody, { account, label, apiName: "Google Drive (API)" });
    }
  }
  if (Number(response.headers?.get?.("content-length") || 0) > maxBytes) {
    throw new Error(`Planilha${label ? ` (${label})` : ""} grande demais.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) {
    throw new Error(`Planilha${label ? ` (${label})` : ""} grande demais.`);
  }
  if (!isZip(bytes)) {
    throw new Error(`O Google Drive não retornou um arquivo Excel válido${label ? ` para ${label}` : ""}.`);
  }
  console.log(`Arquivo ${id} baixado via Drive API em ${Date.now() - started} ms (${(bytes.byteLength / 1048576).toFixed(1)} MB).`);
  return bytes;
}
