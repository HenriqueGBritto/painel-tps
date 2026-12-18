/* Aba Rodoviária: programação e frentes rodoviárias integradas ao Geport (/api/rodoviaria).
   Regras puras de filtro, ordenação e resumo em public/road-core.js (window.TpsRoad). */
(() => {
  const R = window.TpsRoad;
  const $ = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const intFmt = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
  const decFmt = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const dateTimeFmt = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
  const formatDt = iso => {
    if (!iso) return "—";
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? "—" : dateTimeFmt.format(parsed).replace(",", "");
  };

  const defaultRange = () => R.defaultDateRange?.() || { start: "", end: "" };
  const initialRange = defaultRange();
  const isCustomDateRange = (start = state.filter.start, end = state.filter.end) => {
    const def = defaultRange();
    return (start || def.start) !== def.start || (end || def.end) !== def.end;
  };
  const brDay = isoDay => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay || "");
    return match ? `${match[3]}/${match[2]}/${match[1]}` : (isoDay || "");
  };

  const state = {
    data: null,
    loading: null,
    loadingRange: null,
    reqToken: null,
    loadedRange: null,
    ready: false,
    filter: {
      cargo: "",
      plate: "",
      operation: "",
      status: "",
      start: initialRange.start,
      end: initialRange.end,
      sort: "eta-asc"
    }
  };

  function setupOptions() {
    const records = state.data?.records || [];
    const { distinct } = R.summarize(records);
    const fillSelect = (id, values, allLabel, current) => {
      const el = $(id);
      if (!el) return;
      const all = values.includes(current) || !current ? values : [current, ...values];
      el.innerHTML = `<option value="">${escapeHtml(allLabel)}</option>${all.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("")}`;
      el.value = current || "";
    };
    fillSelect("roadCargo", distinct.cargos, "Todas as cargas", state.filter.cargo);
    fillSelect("roadOperation", distinct.operations, "Todas as operações", state.filter.operation);
    fillSelect("roadStatusFilter", distinct.statuses, "Todas as situações", state.filter.status);
    const list = $("roadPlateList");
    if (list) list.innerHTML = distinct.plates.map(p => `<option value="${escapeHtml(p)}"></option>`).join("");
  }

  function syncFilterInputs() {
    if (!state.ready) return;
    if ($("roadCargo")) $("roadCargo").value = state.filter.cargo || "";
    if ($("roadPlate")) $("roadPlate").value = state.filter.plate || "";
    if ($("roadOperation")) $("roadOperation").value = state.filter.operation || "";
    if ($("roadStatusFilter")) $("roadStatusFilter").value = state.filter.status || "";
    if ($("roadStart")) $("roadStart").value = state.filter.start || "";
    if ($("roadEnd")) $("roadEnd").value = state.filter.end || "";
    if ($("roadSort")) $("roadSort").value = state.filter.sort || "eta-asc";
  }

  function renderSummaryList(containerId, items, total, activeValue, kind) {
    const box = $(containerId);
    if (!box) return;
    if (!items.length) {
      box.innerHTML = '<div class="base-empty">Nenhum registro para resumir.</div>';
      return;
    }
    const max = items[0].count || 1;
    const isOp = kind === "operation";
    box.innerHTML = items.map(item => {
      const active = R.normalizeText(item.label) === R.normalizeText(activeValue);
      const pct = Math.max(4, Math.round((item.count / max) * 100));
      const share = total ? Math.round((item.count / total) * 100) : 0;
      return `<button type="button" class="road-summary-row${isOp ? " is-op" : ""}${active ? " is-active" : ""}" data-road-summary="${kind}" data-value="${escapeHtml(item.label)}" aria-pressed="${String(active)}">
        <span class="road-summary-label" title="${escapeHtml(item.label)}">${escapeHtml(item.label)}</span>
        <span class="road-summary-track" aria-hidden="true"><i style="width:${pct}%"></i></span>
        <span class="road-summary-count">${intFmt.format(item.count)} <small>(${share}%)</small></span>
      </button>`;
    }).join("");
  }

  function render() {
    if (!state.data) return;
    const allRecords = state.data.records || [];
    const serverFilteredSameRange = state.data.origin !== "fallback"
      && state.data.dateRange?.start === state.filter.start
      && state.data.dateRange?.end === state.filter.end;
    const filterInput = serverFilteredSameRange
      ? { ...state.filter, start: "", end: "" }
      : state.filter;
    const filtered = R.sortRecords(R.filterRecords(allRecords, filterInput), state.filter.sort);
    const allSummary = R.summarize(allRecords);
    const filteredSummary = R.summarize(filtered);

    const banner = $("roadCacheBanner");
    if (banner) {
      const isFallback = state.data.origin === "fallback";
      banner.hidden = !isFallback;
      if (isFallback) {
        const reason = state.data.fallbackReason ? ` (${escapeHtml(state.data.fallbackReason)})` : "";
        banner.innerHTML = `<strong>Dados em cache:</strong> não foi possível atualizar direto do Geport agora${reason}. Exibindo o último snapshot salvo de ${escapeHtml(formatDt(state.data.generatedAt))}.`;
      }
    }

    const topStatus = filteredSummary.byStatus[0];
    const topOp = filteredSummary.byOperation[0];
    $("roadKpis").innerHTML = [
      `<article><span>AGENDAMENTOS</span><strong>${intFmt.format(filteredSummary.total)}</strong><small>${filteredSummary.total === allSummary.total ? "na programação ativa" : `de ${intFmt.format(allSummary.total)} no total`}</small></article>`,
      `<article><span>PLACAS / CAVALOS</span><strong>${intFmt.format(filteredSummary.uniquePlates)}</strong><small>${intFmt.format(filteredSummary.uniqueCargos)} ${filteredSummary.uniqueCargos === 1 ? "material" : "materiais"}</small></article>`,
      `<article><span>PRINCIPAL SITUAÇÃO</span><strong>${escapeHtml(topStatus ? topStatus.label : "—")}</strong><small>${topStatus ? `${intFmt.format(topStatus.count)} agendamentos` : "sem registros"}</small></article>`,
      `<article class="road-kpi-highlight"><span>OPERAÇÃO LÍDER</span><strong>${escapeHtml(topOp ? topOp.label : "—")}</strong><small>${topOp ? `${intFmt.format(topOp.count)} agendamentos` : "sem registros"}</small></article>`
    ].join("");

    renderSummaryList("roadStatusSummary", allSummary.byStatus, allSummary.total, state.filter.status, "status");
    renderSummaryList("roadOperationSummary", allSummary.byOperation, allSummary.total, state.filter.operation, "operation");

    const countEl = $("roadListCount");
    if (countEl) {
      countEl.textContent = filtered.length === allRecords.length
        ? `${intFmt.format(filtered.length)} registros`
        : `${intFmt.format(filtered.length)} de ${intFmt.format(allRecords.length)} registros`;
    }

    document.querySelectorAll("[data-road-sort]").forEach(btn => {
      const target = btn.dataset.roadSort;
      const active = state.filter.sort === target || (target === "eta" && state.filter.sort.startsWith("eta-"));
      btn.classList.toggle("is-sorted", active);
    });

    const tbody = $("roadTableBody");
    const cardsBox = $("roadCards");
    if (!filtered.length) {
      if (tbody) tbody.innerHTML = '<tr><td colspan="7"><div class="base-empty">Nenhum agendamento encontrado para os filtros selecionados.</div></td></tr>';
      if (cardsBox) cardsBox.innerHTML = '<div class="base-empty">Nenhum agendamento encontrado para os filtros selecionados.</div>';
      return;
    }

    if (tbody) {
      tbody.innerHTML = filtered.map(item => {
        const tone = R.statusTone(item.status);
        const plateHtml = `<span class="road-plate-code">${escapeHtml(item.plate || "Sem placa")}</span>${item.trailer ? `<small>Carreta: ${escapeHtml(item.trailer)}</small>` : ""}${item.code && item.code !== item.id ? `<small>Cód. ${escapeHtml(item.code)}</small>` : ""}`;
        const routeParts = [item.origin, item.destination].filter(Boolean);
        const extraLine = [item.carrier, routeParts.join(" → ")].filter(Boolean).join(" · ");
        const weightText = Number.isFinite(item.weight) ? `<small>Peso: ${decFmt.format(item.weight)}</small>` : "";
        return `<tr>
          <td>${plateHtml}</td>
          <td><strong>${escapeHtml(item.cargo)}</strong>${extraLine ? `<small>${escapeHtml(extraLine)}</small>` : ""}${weightText}</td>
          <td>${escapeHtml(item.operation)}${item.client ? `<small>${escapeHtml(item.client)}</small>` : ""}</td>
          <td><span class="road-status-badge is-${tone}">${escapeHtml(item.status)}</span></td>
          <td>${escapeHtml(formatDt(item.eta || item.etb))}</td>
          <td>${escapeHtml(formatDt(item.startAt))}</td>
          <td>${escapeHtml(formatDt(item.endAt))}</td>
        </tr>`;
      }).join("");
    }

    if (cardsBox) {
      cardsBox.innerHTML = filtered.map(item => {
        const tone = R.statusTone(item.status);
        const subtitle = [item.code ? `Cód. ${item.code}` : "", item.trailer ? `Carreta ${item.trailer}` : "", item.carrier].filter(Boolean).join(" · ");
        return `<article class="road-card">
          <div class="road-card-top">
            <span class="road-card-plate">${escapeHtml(item.plate || "Sem placa")}</span>
            <span class="road-status-badge is-${tone}">${escapeHtml(item.status)}</span>
          </div>
          ${subtitle ? `<div class="road-card-sub">${escapeHtml(subtitle)}</div>` : ""}
          <div class="road-card-meta">
            <div><span>Carga</span><strong>${escapeHtml(item.cargo)}</strong></div>
            <div><span>Operação</span><strong>${escapeHtml(item.operation)}</strong></div>
            <div><span>ETA / Prev.</span><strong>${escapeHtml(formatDt(item.eta || item.etb))}</strong></div>
            <div><span>Início / Término</span><strong>${escapeHtml(formatDt(item.startAt))}${item.endAt ? ` → ${escapeHtml(formatDt(item.endAt))}` : ""}</strong></div>
          </div>
        </article>`;
      }).join("");
    }
  }

  function ensureSetup() {
    if (state.ready) return;
    state.ready = true;
    syncFilterInputs();
    const apply = updater => () => {
      updater();
      render();
      window.syncUrl?.({ replace: true });
    };
    const runDateQuery = ({ force = false } = {}) => {
      const def = defaultRange();
      const start = ($("roadStart")?.value || "").trim() || def.start;
      const end = ($("roadEnd")?.value || "").trim() || def.end;
      state.filter.start = start;
      state.filter.end = end;
      if ($("roadStart") && !$("roadStart").value) $("roadStart").value = start;
      if ($("roadEnd") && !$("roadEnd").value) $("roadEnd").value = end;
      window.syncUrl?.({ replace: true });
      if (start > end) {
        const statusEl = $("roadStatus");
        if (statusEl) {
          statusEl.classList.add("is-error");
          statusEl.textContent = "A data inicial não pode ser maior que a data final.";
        }
        render();
        return;
      }
      const rangeChanged = state.loadedRange?.start !== start || state.loadedRange?.end !== end;
      if (force || rangeChanged) load(force, { start, end, refreshApi: force });
      else render();
    };
    $("roadCargo")?.addEventListener("change", apply(() => { state.filter.cargo = $("roadCargo").value; }));
    $("roadOperation")?.addEventListener("change", apply(() => { state.filter.operation = $("roadOperation").value; }));
    $("roadStatusFilter")?.addEventListener("change", apply(() => { state.filter.status = $("roadStatusFilter").value; }));
    $("roadPlate")?.addEventListener("input", apply(() => { state.filter.plate = $("roadPlate").value; }));
    $("roadPlate")?.addEventListener("keydown", event => {
      if (event.key === "Escape" && event.target.value) {
        event.target.value = "";
        state.filter.plate = "";
        render();
        window.syncUrl?.({ replace: true });
      }
    });
    $("roadStart")?.addEventListener("change", () => runDateQuery({ force: false }));
    $("roadEnd")?.addEventListener("change", () => runDateQuery({ force: false }));
    $("roadApply")?.addEventListener("click", () => runDateQuery({ force: true }));
    $("roadSort")?.addEventListener("change", apply(() => { state.filter.sort = $("roadSort").value; }));
    $("roadClear")?.addEventListener("click", () => {
      const def = defaultRange();
      const rangeDiffers = state.loadedRange?.start !== def.start || state.loadedRange?.end !== def.end;
      state.filter = { cargo: "", plate: "", operation: "", status: "", start: def.start, end: def.end, sort: "eta-asc" };
      syncFilterInputs();
      window.syncUrl?.({ replace: true });
      if (rangeDiffers) load(false, { start: def.start, end: def.end });
      else render();
    });

    const onSummaryClick = event => {
      const btn = event.target.closest("[data-road-summary]");
      if (!btn) return;
      const kind = btn.dataset.roadSummary;
      const value = btn.dataset.value || "";
      if (kind === "status") state.filter.status = R.normalizeText(state.filter.status) === R.normalizeText(value) ? "" : value;
      if (kind === "operation") state.filter.operation = R.normalizeText(state.filter.operation) === R.normalizeText(value) ? "" : value;
      syncFilterInputs();
      render();
      window.syncUrl?.({ replace: true });
    };
    $("roadStatusSummary")?.addEventListener("click", onSummaryClick);
    $("roadOperationSummary")?.addEventListener("click", onSummaryClick);

    document.querySelector(".road-table thead")?.addEventListener("click", event => {
      const btn = event.target.closest("[data-road-sort]");
      if (!btn) return;
      const key = btn.dataset.roadSort;
      if (key === "eta") state.filter.sort = state.filter.sort === "eta-asc" ? "eta-desc" : "eta-asc";
      else state.filter.sort = key;
      syncFilterInputs();
      render();
      window.syncUrl?.({ replace: true });
    });
  }

  async function load(force = false, { start, end, refreshApi = false } = {}) {
    ensureSetup();
    const def = defaultRange();
    const reqStart = start || state.filter.start || def.start;
    const reqEnd = end || state.filter.end || def.end;
    if (reqStart > reqEnd) {
      const statusEl = $("roadStatus");
      if (statusEl) {
        statusEl.classList.add("is-error");
        statusEl.textContent = "A data inicial não pode ser maior que a data final.";
      }
      return null;
    }
    const sameLoaded = state.loadedRange?.start === reqStart && state.loadedRange?.end === reqEnd;
    if (state.data && sameLoaded && !force) return state.data;
    if (state.loading) {
      const sameLoading = state.loadingRange?.start === reqStart && state.loadingRange?.end === reqEnd;
      if (sameLoading && !force) return state.loading;
    }
    const params = new URLSearchParams({
      data_inicio: reqStart,
      data_termino: reqEnd
    });
    if (force && (refreshApi || reqStart !== def.start || reqEnd !== def.end)) {
      params.set("force", "1");
    }
    const statusEl = $("roadStatus");
    if (statusEl) {
      statusEl.classList.remove("is-error");
      statusEl.textContent = `Consultando programação rodoviária no Geport (${brDay(reqStart)} a ${brDay(reqEnd)})…`;
    }
    state.loadingRange = { start: reqStart, end: reqEnd };
    const reqToken = {};
    state.reqToken = reqToken;
    const promise = fetch(`/api/rodoviaria?${params.toString()}`, force ? { cache: "no-store" } : undefined).then(async response => {
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Não foi possível consultar a programação rodoviária.");
      if (state.reqToken !== reqToken) return body;
      state.data = body;
      state.loadedRange = body.dateRange || { start: reqStart, end: reqEnd };
      state.loading = null;
      setupOptions();
      syncFilterInputs();
      window.onRoadReady?.();
      if (statusEl) {
        statusEl.classList.remove("is-error");
        const shownRange = body.dateRange || { start: reqStart, end: reqEnd };
        statusEl.textContent = `Leitura ${body.origin === "fallback" ? "em cache" : "Geport"} de ${formatDt(body.generatedAt)} · Período ${brDay(shownRange.start)} a ${brDay(shownRange.end)} · ${intFmt.format(body.records?.length || 0)} agendamentos.`;
      }
      render();
      window.syncUrl?.({ replace: true });
      window.renderDataSeal?.();
      window.refreshExecutiveSummary?.();
      return state.data;
    }).catch(error => {
      if (state.reqToken !== reqToken) return null;
      if (statusEl) {
        statusEl.classList.add("is-error");
        statusEl.textContent = error.message;
      }
      window.renderDataSeal?.();
      return null;
    }).finally(() => {
      if (state.reqToken === reqToken) state.loading = null;
    });
    state.loading = promise;
    return promise;
  }

  window.roadPanel = {
    show(active) {
      if (!active) return;
      ensureSetup();
      load();
    },
    load: (force = false, opts = {}) => load(force, opts),
    reload: () => load(true, { refreshApi: false }),
    isLoaded: () => Boolean(state.data),
    isLoading: () => Boolean(state.loading),
    isCustomRange: () => isCustomDateRange(),
    getData: () => state.data,
    getFilter: () => ({ ...state.filter }),
    setFilter(next = {}) {
      const wasReady = state.ready;
      const def = defaultRange();
      Object.assign(state.filter, {
        ...(next.cargo !== undefined ? { cargo: String(next.cargo || "") } : {}),
        ...(next.plate !== undefined ? { plate: String(next.plate || "") } : {}),
        ...(next.operation !== undefined ? { operation: String(next.operation || "") } : {}),
        ...(next.status !== undefined ? { status: String(next.status || "") } : {}),
        ...(next.start !== undefined ? { start: String(next.start || def.start) } : {}),
        ...(next.end !== undefined ? { end: String(next.end || def.end) } : {}),
        ...(next.sort !== undefined && R.SORT_KEYS.includes(next.sort) ? { sort: next.sort } : {})
      });
      if (wasReady) syncFilterInputs();
      if (state.data) {
        setupOptions();
        syncFilterInputs();
        const rangeDiffers = state.loadedRange?.start !== state.filter.start || state.loadedRange?.end !== state.filter.end;
        if (rangeDiffers) load(false, { start: state.filter.start, end: state.filter.end });
        else render();
      }
    },
    getMeta: () => state.data
      ? { origin: state.data.origin, fallbackReason: state.data.fallbackReason, generatedAt: state.data.generatedAt, changeLog: state.data.changeLog || [], files: [] }
      : null
  };
})();
