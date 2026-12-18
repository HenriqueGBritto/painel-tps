/* Lógica pura da aba Rodoviária (filtros combináveis, ordenação, resumo e classificação de status).
   Expõe window.TpsRoad (e globalThis.TpsRoad nos testes). Testada em tests/road-core.test.mjs. */
(function (root) {
  const SORT_KEYS = ["eta-asc", "eta-desc", "start-desc", "plate-asc", "cargo-asc", "status-asc"];

  function normalizeText(value) {
    return String(value ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizePlate(value) {
    return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  function isDate(value) {
    return /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value || "");
  }

  const SAO_PAULO_PARTS = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });

  function saoPauloToday(now = new Date()) {
    const date = now instanceof Date ? now : new Date(now);
    const parts = SAO_PAULO_PARTS.formatToParts(date);
    const map = {};
    for (const part of parts) map[part.type] = part.value;
    return `${map.year}-${map.month}-${map.day}`;
  }

  function shiftIsoDay(isoDay, deltaDays) {
    const [year, month, day] = String(isoDay).split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day + deltaDays)).toISOString().slice(0, 10);
  }

  function defaultDateRange(now = new Date()) {
    const today = saoPauloToday(now);
    return {
      start: shiftIsoDay(today, -1),
      end: shiftIsoDay(today, 2)
    };
  }

  function statusTone(status) {
    const key = normalizeText(status);
    if (!key || key === "nao informado") return "neutral";
    if (/conclu|finaliz|encerr|entregue|liberad|autoriz|faturad/.test(key)) return "ok";
    if (/operac|andamento|execuc|carreg|descarreg|patio|triagem|atras|canc|bloque|rejeit|imped/.test(key)) return "accent";
    if (/agend|aguard|previs|program|fila|pendent|transito|viagem|confirm/.test(key)) return "warn";
    return "neutral";
  }

  function filterRecords(records = [], filter = {}) {
    const cargoKey = normalizeText(filter.cargo);
    const opKey = normalizeText(filter.operation);
    const statusKey = normalizeText(filter.status);
    const plateQuery = normalizePlate(filter.plate);
    const start = isDate(filter.start) ? filter.start : null;
    const end = isDate(filter.end) ? filter.end : null;
    const searchKey = normalizeText(filter.search);
    const searchPlate = normalizePlate(filter.search);

    return (records || []).filter(item => {
      if (cargoKey && normalizeText(item.cargo) !== cargoKey) return false;
      if (opKey && normalizeText(item.operation) !== opKey) return false;
      if (statusKey && normalizeText(item.status) !== statusKey) return false;
      if (plateQuery) {
        const matchPlate = normalizePlate(item.plate).includes(plateQuery)
          || normalizePlate(item.trailer).includes(plateQuery)
          || normalizePlate(item.code).includes(plateQuery);
        if (!matchPlate) return false;
      }
      if (start || end) {
        const day = item.referenceDay;
        if (!day) return false;
        if (start && day < start) return false;
        if (end && day > end) return false;
      }
      if (searchKey) {
        const hay = normalizeText([
          item.code, item.plate, item.trailer, item.cargo, item.operation, item.status,
          item.carrier, item.driver, item.client, item.origin, item.destination
        ].filter(Boolean).join(" "));
        const plateHit = searchPlate.length >= 2 && (
          normalizePlate(item.plate).includes(searchPlate) || normalizePlate(item.trailer).includes(searchPlate)
        );
        if (!hay.includes(searchKey) && !plateHit) return false;
      }
      return true;
    });
  }

  const timeMs = value => {
    const ms = value ? Date.parse(value) : NaN;
    return Number.isFinite(ms) ? ms : null;
  };

  function sortRecords(records = [], sortKey = "eta-asc") {
    const key = SORT_KEYS.includes(sortKey) ? sortKey : "eta-asc";
    const tie = (a, b) => String(a.plate || a.code || "").localeCompare(String(b.plate || b.code || ""), "pt-BR");

    return [...(records || [])].sort((a, b) => {
      if (key === "eta-asc" || key === "eta-desc") {
        const ta = timeMs(a.eta || a.referenceAt);
        const tb = timeMs(b.eta || b.referenceAt);
        if (ta === null && tb === null) return tie(a, b);
        if (ta === null) return 1;
        if (tb === null) return -1;
        return (key === "eta-asc" ? ta - tb : tb - ta) || tie(a, b);
      }
      if (key === "start-desc") {
        const ta = timeMs(a.startAt || a.etb || a.referenceAt);
        const tb = timeMs(b.startAt || b.etb || b.referenceAt);
        if (ta === null && tb === null) return tie(a, b);
        if (ta === null) return 1;
        if (tb === null) return -1;
        return (tb - ta) || tie(a, b);
      }
      if (key === "plate-asc") return String(a.plate || "ZZZ").localeCompare(String(b.plate || "ZZZ"), "pt-BR") || tie(a, b);
      if (key === "cargo-asc") return String(a.cargo || "").localeCompare(String(b.cargo || ""), "pt-BR") || tie(a, b);
      if (key === "status-asc") return String(a.status || "").localeCompare(String(b.status || ""), "pt-BR") || tie(a, b);
      return tie(a, b);
    });
  }

  function groupCounts(records, getter) {
    const map = new Map();
    for (const item of records) {
      const label = String(getter(item) || "Não informado").trim() || "Não informado";
      map.set(label, (map.get(label) || 0) + 1);
    }
    return [...map.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "pt-BR"));
  }

  function summarize(records = []) {
    const list = records || [];
    const plates = new Set();
    const cargos = new Set();
    const operations = new Set();
    const statuses = new Set();
    for (const item of list) {
      if (item.plate) plates.add(item.plate);
      if (item.cargo) cargos.add(item.cargo);
      if (item.operation) operations.add(item.operation);
      if (item.status) statuses.add(item.status);
    }
    const sortPt = values => [...values].sort((a, b) => a.localeCompare(b, "pt-BR"));
    return {
      total: list.length,
      uniquePlates: plates.size,
      uniqueCargos: cargos.size,
      byStatus: groupCounts(list, item => item.status),
      byOperation: groupCounts(list, item => item.operation),
      byCargo: groupCounts(list, item => item.cargo),
      distinct: {
        cargos: sortPt(cargos),
        operations: sortPt(operations),
        statuses: sortPt(statuses),
        plates: sortPt(plates)
      }
    };
  }

  root.TpsRoad = { SORT_KEYS, normalizeText, normalizePlate, statusTone, defaultDateRange, filterRecords, sortRecords, summarize };
})(typeof window !== "undefined" ? window : globalThis);
