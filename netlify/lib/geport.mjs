/* Leitura autenticada (OAuth2) das frentes rodoviárias no Geport no servidor.
   Credenciais e URL de login ficam exclusivamente em variáveis de ambiente do Netlify:
   GEPORT_LOGIN_URL, GEPORT_CLIENT_ID, GEPORT_CLIENT_SECRET, GEPORT_USER, GEPORT_PASS.
   Nunca expõe tokens ou segredos ao navegador. */

export const GEPORT_ROAD_ENDPOINT = "https://api.geport.triunfologistica.com.br/frentes/rodoviarias";
const REQUIRED_ENV = ["GEPORT_LOGIN_URL", "GEPORT_CLIENT_ID", "GEPORT_CLIENT_SECRET", "GEPORT_USER", "GEPORT_PASS"];
const DEFAULT_LIMIT = 100;
const MAX_PAGES = 50;
const BATCH_SIZE = 3;
const DEFAULT_TOKEN_TTL_MS = 50 * 60 * 1000;
const TZ = "America/Sao_Paulo";

const brDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

export const isIsoDay = value => /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value || "");

function shiftIsoDay(isoDay, deltaDays) {
  const [y, m, d] = isoDay.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/** Janela padrão da aba Rodoviária no fuso de Brasília: ontem até hoje + 2 dias (YYYY-MM-DD). */
export function defaultRoadDateRange(nowMs = Date.now()) {
  const today = brDayFmt.format(new Date(nowMs));
  return {
    start: shiftIsoDay(today, -1),
    end: shiftIsoDay(today, 2)
  };
}

export function formatGeportDate(isoDay, format = "iso") {
  if (!isIsoDay(isoDay)) return "";
  if (format === "br") {
    const [yyyy, mm, dd] = isoDay.split("-");
    return `${dd}/${mm}/${yyyy}`;
  }
  return isoDay;
}

const tokenCache = new Map();
const tokenInFlight = new Map();
let preferredDateFormat = null;

export function clearGeportTokenCache() {
  tokenCache.clear();
  tokenInFlight.clear();
}

export function clearGeportDateFormatCache() {
  preferredDateFormat = null;
}

export function geportCredentials(env = process.env) {
  const missing = REQUIRED_ENV.filter(name => !String(env?.[name] || "").trim());
  if (missing.length) {
    throw new Error(`Integração Geport não configurada: defina ${missing.join(", ")} no Netlify.`);
  }
  const loginUrl = String(env.GEPORT_LOGIN_URL).trim();
  const roadUrl = String(env.GEPORT_ROAD_URL || GEPORT_ROAD_ENDPOINT).trim() || GEPORT_ROAD_ENDPOINT;
  return {
    loginUrl,
    roadUrl,
    clientId: String(env.GEPORT_CLIENT_ID).trim(),
    clientSecret: String(env.GEPORT_CLIENT_SECRET).trim(),
    username: String(env.GEPORT_USER).trim(),
    password: String(env.GEPORT_PASS).trim()
  };
}

function tokenTtlMs(expiresIn) {
  const seconds = Number(expiresIn);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_TOKEN_TTL_MS;
  const ms = seconds > 60 ? (seconds - 60) * 1000 : Math.max(1000, Math.floor((seconds * 1000) / 2));
  return Math.min(60 * 60 * 1000, ms);
}

/** Obtém access_token OAuth2 no Geport e reutiliza em memória até expirar. */
export async function geportToken(env = process.env, { fetcher = fetch, now = Date.now, force = false, timeout = 15000 } = {}) {
  const creds = geportCredentials(env);
  const key = `${creds.loginUrl}|${creds.clientId}|${creds.username}`;
  const current = now();
  const cached = tokenCache.get(key);
  if (!force && cached && cached.expiresAt > current) return cached.token;
  if (!force && tokenInFlight.has(key)) return tokenInFlight.get(key);

  const loginPromise = (async () => {
    const response = await fetcher(creds.loginUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client: "triunfo-logistica",
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        grant_type: "password",
        redirect_uri: "www.triunfologistica.com.br",
        username: creds.username,
        password: creds.password
      }),
      signal: AbortSignal.timeout(timeout)
    });

    const body = await response.json?.().catch(() => ({})) || {};
    if (!response.ok || !body?.access_token) {
      const detail = body?.error_description || body?.message || body?.error || "";
      throw new Error(`Geport OAuth2: falha ao autenticar (HTTP ${response.status}${detail ? ` — ${detail}` : ""}).`);
    }

    const token = String(body.access_token);
    tokenCache.set(key, { token, expiresAt: now() + tokenTtlMs(body.expires_in) });
    return token;
  })();

  tokenInFlight.set(key, loginPromise);
  try {
    return await loginPromise;
  } finally {
    if (tokenInFlight.get(key) === loginPromise) tokenInFlight.delete(key);
  }
}

function pickText(value, preferredKeys = ["descricao", "nome", "titulo", "placa", "codigo", "razao_social", "nome_fantasia", "local", "cidade", "sigla", "label", "name"]) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    return value.map(entry => pickText(entry, preferredKeys)).filter(Boolean).join(", ");
  }
  if (typeof value === "object") {
    for (const key of preferredKeys) {
      if (value[key] !== undefined && value[key] !== null) {
        const text = pickText(value[key], preferredKeys);
        if (text) return text;
      }
    }
  }
  return "";
}

function pickFirstText(candidates, preferredKeys) {
  for (const candidate of candidates) {
    const text = pickText(candidate, preferredKeys);
    if (text) return text;
  }
  return "";
}

function pickNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const clean = trimmed.includes(",")
      ? trimmed.replace(/\./g, "").replace(",", ".")
      : /^-?\d{1,3}(\.\d{3})+$/.test(trimmed)
        ? trimmed.replace(/\./g, "")
        : trimmed;
    const num = Number(clean);
    if (Number.isFinite(num)) return num;
  }
  if (value && typeof value === "object") {
    return pickNumber(value.valor ?? value.quantidade ?? value.peso ?? value.total);
  }
  return null;
}

function normalizePlateText(value) {
  const text = pickText(value, ["placa", "codigo", "nome", "descricao"]).toUpperCase();
  return text.replace(/\s+/g, "");
}

export function normalizeDateIso(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : NaN;
    if (Number.isFinite(ms)) {
      const date = new Date(ms);
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }
    return null;
  }
  const text = String(value).trim();
  if (!text) return null;

  // DD/MM/YYYY[ HH:MM[:SS]]
  const brMatch = text.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (brMatch) {
    const [, dd, mm, yyyy, hh = "00", min = "00", ss = "00"] = brMatch;
    const date = new Date(`${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}-03:00`);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  // YYYY-MM-DD (sem hora) -> meio-dia local -03:00 para não mudar o dia no fuso
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(`${text}T12:00:00-03:00`);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  // YYYY-MM-DD HH:MM[:SS] (sem timezone) -> assume horário de Brasília (-03:00)
  const sqlMatch = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
  if (sqlMatch) {
    const timePart = sqlMatch[2].length === 5 ? `${sqlMatch[2]}:00` : sqlMatch[2];
    const date = new Date(`${sqlMatch[1]}T${timePart}-03:00`);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function brIsoDay(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : brDayFmt.format(date);
}

/** Normaliza um item bruto retornado pelo endpoint /frentes/rodoviarias do Geport. */
export function normalizeRoadRecord(item = {}, index = 0) {
  const code = pickFirstText([item.codigo, item.code, item.numero, item.agendamento, item.id], ["codigo", "numero", "id"]);
  const plate = normalizePlateText(pickFirstText([item.cavalo, item.placa, item.placa_cavalo, item.veiculo], ["placa", "codigo", "nome", "descricao"]));
  const trailer = normalizePlateText(pickFirstText([item.carreta, item.placa_carreta, item.reboque], ["placa", "codigo", "nome", "descricao"]));
  const cargo = pickFirstText([item.tipo_material, item.material, item.carga, item.produto, item.mercadoria]) || "Não informado";
  const operation = pickFirstText([item.tipo_operacao, item.operacao, item.tipoOperacao]) || "Não informado";
  const status = pickFirstText([item.situacao, item.status, item.estado]) || "Não informado";
  const carrier = pickFirstText([item.transportadora, item.empresa_transporte], ["nome", "razao_social", "nome_fantasia", "descricao", "sigla"]);
  const driver = pickText(item.motorista, ["nome", "name", "descricao"]);
  const client = pickFirstText([item.cliente, item.tomador], ["nome", "razao_social", "nome_fantasia", "descricao"]);
  const origin = pickFirstText([item.origem, item.local_origem]);
  const destination = pickFirstText([item.destino, item.local_destino]);
  const weight = pickNumber(item.peso ?? item.peso_previsto ?? item.peso_liquido ?? item.toneladas ?? item.quantidade);

  const eta = normalizeDateIso(item.eta ?? item.previsao_chegada ?? item.data_eta ?? item.dt_eta ?? item.data_prevista ?? item.data_agendamento ?? item.data);
  const etb = normalizeDateIso(item.etb ?? item.previsao_atracacao ?? item.data_etb);
  const startAt = normalizeDateIso(item.data_inicio ?? item.dt_inicio ?? item.inicio ?? item.inicio_operacao ?? item.previsao_inicio);
  const endAt = normalizeDateIso(item.data_termino ?? item.dt_termino ?? item.termino ?? item.fim ?? item.data_fim);
  const referenceAt = eta || etb || startAt || endAt || null;
  const referenceDay = brIsoDay(referenceAt);
  const rawId = item.id ?? item.codigo ?? item.code;
  const id = rawId !== undefined && rawId !== null && String(rawId).trim()
    ? String(rawId).trim()
    : `road-${index + 1}-${plate || code || "item"}`;

  return {
    id,
    code,
    plate,
    trailer,
    cargo,
    operation,
    status,
    carrier,
    driver,
    client,
    origin,
    destination,
    weight,
    eta,
    etb,
    startAt,
    endAt,
    referenceAt,
    referenceDay
  };
}

function extractRows(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body?.data?.data)) return body.data.data;
  if (Array.isArray(body?.items)) return body.items;
  if (Array.isArray(body?.resultados)) return body.resultados;
  if (Array.isArray(body?.registros)) return body.registros;
  return [];
}

function extractTotalResults(body) {
  const raw =
    body?.total_resultados ??
    body?.meta?.total_resultados ??
    body?.pagination?.total_resultados ??
    body?.data?.total_resultados ??
    body?.total ??
    body?.total_registros ??
    body?.meta?.total ??
    body?.pagination?.total ??
    body?.data?.total;
  const total = raw !== undefined && raw !== null && raw !== "" ? Number(raw) : NaN;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function extractTotalPages(body, limit) {
  const rawExplicit =
    body?.total_paginas ??
    body?.meta?.total_paginas ??
    body?.pagination?.total_paginas ??
    body?.data?.total_paginas ??
    body?.last_page ??
    body?.meta?.last_page ??
    body?.data?.last_page ??
    body?.totalPages;
  const explicit = rawExplicit !== undefined && rawExplicit !== null && rawExplicit !== "" ? Number(rawExplicit) : NaN;
  if (Number.isInteger(explicit) && explicit >= 1) return explicit;
  const total = extractTotalResults(body);
  const perPage = Number(body?.limite ?? body?.per_page ?? body?.meta?.per_page ?? body?.data?.per_page ?? limit) || limit;
  if (total !== null && perPage > 0) return Math.max(1, Math.ceil(total / perPage));
  return null;
}

async function fetchGeportPage(endpoint, page, limit, token, { fetcher, timeout, startDate, endDate, dateFormat = "iso", situacaoCodigo = "" }) {
  const url = new URL(endpoint);
  url.searchParams.set("limite", String(limit));
  url.searchParams.set("pagina", String(page));
  url.searchParams.set("situacao_codigo", String(situacaoCodigo ?? ""));
  if (startDate) url.searchParams.set("data_inicio", formatGeportDate(startDate, dateFormat));
  if (endDate) url.searchParams.set("data_termino", formatGeportDate(endDate, dateFormat));
  const response = await fetcher(url.toString(), {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(timeout)
  });
  const body = await response.json?.().catch(() => ({})) || {};
  return { status: response.status, ok: response.ok, body };
}

/** Lê todas as páginas de frentes rodoviárias do Geport com retry automático em 401 e detecção de formato de data. */
export async function loadRoadDataset({
  fetcher = fetch,
  now = Date.now,
  env = process.env,
  limit = DEFAULT_LIMIT,
  timeout = 20000,
  startDate = null,
  endDate = null,
  situacaoCodigo = ""
} = {}) {
  const creds = geportCredentials(env);
  const defaults = defaultRoadDateRange(now());
  let startDay = isIsoDay(startDate) ? startDate : defaults.start;
  let endDay = isIsoDay(endDate) ? endDate : defaults.end;
  if (startDay > endDay) {
    startDay = defaults.start;
    endDay = defaults.end;
  }
  const situacaoStr = String(situacaoCodigo ?? "");

  let activeToken = await geportToken(env, { fetcher, now, timeout });
  let refreshing = null;

  const refreshTokenOnce = async usedToken => {
    if (activeToken !== usedToken) return activeToken;
    if (!refreshing) {
      refreshing = (async () => {
        clearGeportTokenCache();
        activeToken = await geportToken(env, { fetcher, now, force: true, timeout });
        return activeToken;
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  };

  const requestPageResult = async (page, dateFormat) => {
    const usedToken = activeToken;
    let result = await fetchGeportPage(creds.roadUrl, page, limit, usedToken, {
      fetcher,
      timeout,
      startDate: startDay,
      endDate: endDay,
      dateFormat,
      situacaoCodigo: situacaoStr
    });
    if (result.status === 401) {
      const nextToken = await refreshTokenOnce(usedToken);
      result = await fetchGeportPage(creds.roadUrl, page, limit, nextToken, {
        fetcher,
        timeout,
        startDate: startDay,
        endDate: endDay,
        dateFormat,
        situacaoCodigo: situacaoStr
      });
    }
    return result;
  };

  let activeFormat = preferredDateFormat || "iso";
  let firstResult = await requestPageResult(1, activeFormat);
  const firstPrimaryRows = firstResult.ok ? extractRows(firstResult.body) : [];
  const shouldProbeAlt = (!firstResult.ok && (firstResult.status === 400 || firstResult.status === 422))
    || (firstResult.ok && firstPrimaryRows.length === 0 && Boolean(startDay || endDay));

  if (shouldProbeAlt) {
    const altFormat = activeFormat === "iso" ? "br" : "iso";
    const altResult = await requestPageResult(1, altFormat).catch(() => null);
    if (altResult?.ok) {
      const altRows = extractRows(altResult.body);
      if (altRows.length > 0 || !firstResult.ok) {
        activeFormat = altFormat;
        preferredDateFormat = altFormat;
        firstResult = altResult;
      }
    }
  } else if (firstResult.ok && firstPrimaryRows.length > 0) {
    preferredDateFormat = activeFormat;
  }

  if (!firstResult.ok) {
    const detail = firstResult.body?.message || firstResult.body?.error || "";
    throw new Error(`Geport Rodoviária: falha na consulta da página 1 (HTTP ${firstResult.status}${detail ? ` — ${detail}` : ""}).`);
  }

  const requestPage = async page => {
    const result = await requestPageResult(page, activeFormat);
    if (!result.ok) {
      const detail = result.body?.message || result.body?.error || "";
      throw new Error(`Geport Rodoviária: falha na consulta da página ${page} (HTTP ${result.status}${detail ? ` — ${detail}` : ""}).`);
    }
    return result.body;
  };

  const firstBody = firstResult.body;
  const firstRows = extractRows(firstBody);
  const totalResults = extractTotalResults(firstBody);
  const detectedPages = extractTotalPages(firstBody, limit);
  const allRaw = [...firstRows];

  let pagesFetched = 1;
  let truncated = false;

  if (detectedPages !== null) {
    const totalPages = Math.min(MAX_PAGES, Math.max(1, detectedPages));
    truncated = detectedPages > MAX_PAGES;
    const remainingPages = [];
    for (let page = 2; page <= totalPages; page++) remainingPages.push(page);
    for (let i = 0; i < remainingPages.length; i += BATCH_SIZE) {
      const batch = remainingPages.slice(i, i + BATCH_SIZE);
      const bodies = await Promise.all(batch.map(requestPage));
      bodies.forEach(body => allRaw.push(...extractRows(body)));
    }
    pagesFetched = totalPages;
  } else if (firstRows.length >= limit) {
    let lastCount = firstRows.length;
    for (let page = 2; page <= MAX_PAGES && lastCount >= limit; page++) {
      const body = await requestPage(page);
      const rows = extractRows(body);
      allRaw.push(...rows);
      pagesFetched = page;
      lastCount = rows.length;
    }
    truncated = pagesFetched >= MAX_PAGES && lastCount >= limit;
  }

  const seen = new Set();
  const records = [];
  allRaw.forEach((item, index) => {
    const normalized = normalizeRoadRecord(item, index);
    const dedupKey = `${normalized.id}|${normalized.code}|${normalized.plate}|${normalized.referenceAt || ""}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    records.push(normalized);
  });

  console.log(
    `Geport Rodoviária: consulta ${startDay}..${endDay} (formato=${activeFormat}, situacao_codigo="${situacaoStr}") -> total_resultados=${totalResults ?? "n/a"}, pagina1=${firstRows.length}, paginas=${pagesFetched}, registros=${records.length}`
  );
  if (records.length === 0) {
    const keys = firstBody && typeof firstBody === "object" && !Array.isArray(firstBody)
      ? Object.keys(firstBody).join(",")
      : typeof firstBody;
    console.log(`Geport Rodoviária: resposta sem registros (chaves=${keys || "vazio"})`);
  }

  return {
    source: "Geport · Frentes Rodoviárias",
    generatedAt: new Date(now()).toISOString(),
    origin: "geport-api",
    dateRange: { start: startDay, end: endDay },
    dateFormat: activeFormat,
    situacaoCodigo: situacaoStr,
    totalResults: totalResults ?? records.length,
    totalRecords: records.length,
    pagesFetched,
    truncated,
    records
  };
}
