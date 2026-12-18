/* Visão do painel na URL (?aba=…&ano=…&mes=…&de=…&ate=…), para links compartilháveis.
   Funções puras, testadas em tests/url-state.test.mjs. Expõe window.TpsUrlState. */
(function (root) {
  const VIEWS = ["inicio", "operacional", "ocupacao", "descarga", "pesagem", "lineup", "mares", "producao",
    "equipe", "equipe-servico", "equipe-calendario", "equipe-pessoas", "equipe-ferias", "equipe-treinamentos", "equipe-importacao", "acessos", "compras", "rodoviaria"];
  const DEFAULT_VIEW = "inicio";
  const DEFAULT_LINEUP_DAYS = 10;
  const DEFAULT_ROAD_SORT = "eta-asc";
  const ROAD_SORTS = ["eta-asc", "eta-desc", "start-desc", "plate-asc", "cargo-asc", "status-asc"];
  const isDate = value => /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value || "");
  const list = (value, check) => [...new Set(String(value || "").split(",").map(Number).filter(check))].sort((a, b) => a - b);
  const textParam = value => {
    const clean = String(value || "").trim();
    return clean ? clean.slice(0, 120) : "";
  };

  /** Lê a query string. Valores inválidos são ignorados, nunca quebram o painel. */
  function parse(search) {
    const params = new URLSearchParams(search || "");
    const years = list(params.get("ano"), y => Number.isInteger(y) && y >= 2000 && y <= 2100);
    const months = list(params.get("mes"), m => Number.isInteger(m) && m >= 1 && m <= 12);
    const rawAba = params.get("aba");
    const view = VIEWS.includes(rawAba)
      ? rawAba
      : (!params.has("aba") && (years.length > 0 || months.length > 0) ? "operacional" : DEFAULT_VIEW);
    const rawDays = Number(params.get("dias"));
    const lineupDate = isDate(params.get("de")) ? params.get("de") : isDate(params.get("inicio")) ? params.get("inicio") : null;
    const rawOrder = params.get("ordem");
    const result = {
      view,
      years,
      months,
      start: null,
      end: null,
      vessel: view === "producao" ? textParam(params.get("navio")) : "",
      lineupStart: view === "lineup" ? lineupDate : null,
      lineupDays: view === "lineup" && Number.isInteger(rawDays) && rawDays >= 1 && rawDays <= 90 ? rawDays : null,
      category: view === "compras" ? textParam(params.get("categoria")) : "",
      supplier: view === "compras" ? textParam(params.get("fornecedor")) : "",
      cargo: view === "rodoviaria" ? textParam(params.get("carga")) : "",
      plate: view === "rodoviaria" ? textParam(params.get("placa")) : "",
      operation: view === "rodoviaria" ? textParam(params.get("operacao")) : "",
      roadStatus: view === "rodoviaria" ? textParam(params.get("situacao")) : "",
      roadSort: view === "rodoviaria" && ROAD_SORTS.includes(rawOrder) ? rawOrder : DEFAULT_ROAD_SORT
    };
    if (view === "rodoviaria") {
      const s = isDate(params.get("de")) ? params.get("de") : null;
      const e = isDate(params.get("ate")) ? params.get("ate") : null;
      if (s && e && s > e) {
        result.start = null;
        result.end = null;
      } else {
        result.start = s;
        result.end = e;
      }
    } else if (view === "descarga" && isDate(params.get("de")) && isDate(params.get("ate")) && params.get("de") <= params.get("ate")) {
      result.start = params.get("de"); result.end = params.get("ate");
    } else if (view !== "lineup" && isDate(params.get("de")) && isDate(params.get("ate")) && params.get("de") <= params.get("ate")) {
      result.start = params.get("de"); result.end = params.get("ate");
    }
    return result;
  }

  /** Monta a query string; omite o que é padrão. Filtros só entram nas abas que os usam. */
  function serialize({
    view = DEFAULT_VIEW,
    years = [],
    months = [],
    start = null,
    end = null,
    vessel = "",
    lineupStart = null,
    lineupDays = null,
    category = "",
    supplier = "",
    cargo = "",
    plate = "",
    operation = "",
    roadStatus = "",
    roadSort = DEFAULT_ROAD_SORT
  } = {}) {
    const params = new URLSearchParams();
    if (view !== DEFAULT_VIEW) params.set("aba", view);
    const usesYearMonth = ["operacional", "ocupacao", "pesagem", "compras"].includes(view);
    if (usesYearMonth && years.length) params.set("ano", [...years].sort((a, b) => a - b).join(","));
    if (usesYearMonth && months.length) params.set("mes", [...months].sort((a, b) => a - b).join(","));
    if (view === "descarga" && isDate(start) && isDate(end)) { params.set("de", start); params.set("ate", end); }
    if (view === "producao" && textParam(vessel)) params.set("navio", textParam(vessel));
    if (view === "lineup") {
      if (isDate(lineupStart)) params.set("de", lineupStart);
      if (Number.isInteger(lineupDays) && lineupDays >= 1 && lineupDays <= 90 && lineupDays !== DEFAULT_LINEUP_DAYS) {
        params.set("dias", String(lineupDays));
      }
    }
    if (view === "compras") {
      if (textParam(category)) params.set("categoria", textParam(category));
      if (textParam(supplier)) params.set("fornecedor", textParam(supplier));
    }
    if (view === "rodoviaria") {
      if (textParam(cargo)) params.set("carga", textParam(cargo));
      if (textParam(plate)) params.set("placa", textParam(plate));
      if (textParam(operation)) params.set("operacao", textParam(operation));
      if (textParam(roadStatus)) params.set("situacao", textParam(roadStatus));
      if (isDate(start) && (!isDate(end) || start <= end)) params.set("de", start);
      if (isDate(end) && (!isDate(start) || start <= end)) params.set("ate", end);
      if (ROAD_SORTS.includes(roadSort) && roadSort !== DEFAULT_ROAD_SORT) params.set("ordem", roadSort);
    }
    const text = params.toString().replace(/%2C/g, ",");
    return text ? `?${text}` : "";
  }

  root.TpsUrlState = { VIEWS, DEFAULT_VIEW, DEFAULT_LINEUP_DAYS, DEFAULT_ROAD_SORT, ROAD_SORTS, parse, serialize };
})(typeof window !== "undefined" ? window : globalThis);
