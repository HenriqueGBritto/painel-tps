/* Alertas do painel (sino no cabeçalho). Calculados na hora, a partir do que já está guardado:
   - planilha de navios sem nenhuma alteração há mais de 24 horas, ou lida da cópia de reserva;
   - planilha de indicadores sem descarga registrada há mais de 2 dias, ou lida da cópia de reserva;
   - descarga do mês abaixo do ritmo para cumprir o plano;
   - Compras: RMS em aberto fora do prazo (15/30 dias) e categoria acima do orçamento;
   - Equipe: turno futuro de assistente sem cobertura por motivo de férias.
   Cada pessoa só recebe os alertas das telas que tem liberadas. Testado em tests/alerts.test.mjs. */
import "../../public/metrics.js";
import "../../public/purchases-core.js";
import "../../public/shifts.js";
import "../../public/team-schedule.js";

const M = globalThis.TpsMetrics;
const P = globalThis.TpsPurchases;
const S = globalThis.TpsShifts;
const T = globalThis.TpsTeam;
const HOUR = 60 * 60 * 1000;
export const LIMITS = { operationsQuietHours: 24, dischargeQuietDays: 2, teamLookaheadDays: 30 };

const tons = value => `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(value)} t`;
const percent = value => `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(value * 100)}%`;
const brl = value => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).format(value);
const slug = value => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "outros";
const brDay = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const time = value => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
const brToday = now => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const MONTHS_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** Planilha de navios: reserva ou nenhuma alteração encontrada nas leituras das últimas 24 horas. */
export function operationsAlerts(data, now = new Date()) {
  if (!data) return [];
  if (data.origin === "fallback") return [{ id: "navios-reserva", level: "critical", area: "Planilha de navios", view: "operacional", title: "A planilha de navios não pôde ser lida", detail: "O painel está mostrando a cópia de reserva. Confira o compartilhamento da planilha no Google." }];
  const lastChange = data.changeLog?.[0]?.at;
  if (!lastChange) return [];
  const hours = (now - Date.parse(lastChange)) / HOUR;
  if (hours <= LIMITS.operationsQuietHours) return [];
  const days = Math.floor(hours / 24);
  return [{ id: "navios-parada", level: "warning", area: "Planilha de navios", view: "operacional", title: `Planilha de navios sem alteração há ${days === 1 ? "1 dia" : `${days} dias`}`, detail: `A última alteração encontrada foi na leitura de ${brDay(brToday(new Date(lastChange)))} às ${time(lastChange)}. Confira se a planilha está sendo alimentada.` }];
}

/** Planilha de indicadores: reserva, descarga parada e previsão do mês abaixo do plano. */
export function dischargeAlerts(data, now = new Date()) {
  if (!data) return [];
  if (data.origin === "fallback") return [{ id: "indicadores-reserva", level: "critical", area: "Planilha de indicadores", view: "descarga", title: "A planilha de indicadores não pôde ser lida", detail: "O painel está mostrando a cópia de reserva. Confira o compartilhamento da planilha no Google." }];
  const alerts = [];
  const days = data.dischargeDays || [];
  const today = brToday(now);
  const last = days.reduce((max, row) => row.date > max ? row.date : max, "");
  if (last && daysBetween(last, today) > LIMITS.dischargeQuietDays) {
    alerts.push({ id: "descarga-parada", level: "warning", area: "Descarga", view: "descarga", title: `Sem descarga registrada desde ${brDay(last)}`, detail: `A planilha de indicadores não tem descarga FINALIZADO há ${daysBetween(last, today)} dias. Confira se ela está sendo preenchida.` });
  }
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  const plan = (data.plans || []).find(item => item.year === year && item.month === month) || {};
  const forecast = M.monthForecast(days, { year, month, plan: plan.plan, challenge: plan.challenge });
  const target = forecast?.plan;
  if (target && !target.reached && !target.onTrack && forecast.remaining > 0) {
    alerts.push({
      id: `descarga-ritmo-${year}-${month}`, level: target.share < 0.9 ? "warning" : "info", area: "Descarga", view: "descarga",
      title: `Descarga de ${MONTHS[month - 1]} abaixo do ritmo do plano`,
      detail: `No ritmo atual (${tons(forecast.pace)}/dia), o mês fecha em ${tons(forecast.projection)}, ${percent(target.share)} do plano de ${tons(target.value)}. Para cumprir, faltam ${tons(target.missing)}: ${tons(target.neededPerDay)} por dia nos ${forecast.remaining} dias que restam.`
    });
  }
  return alerts;
}

/** Compras (Controle de RMS): reserva, RMS em aberto fora do prazo (15/30 dias) e categoria acima do orçamento. */
export function purchasesAlerts(data, now = new Date()) {
  if (!data) return [];
  if (data.origin === "fallback") {
    return [{
      id: "compras-reserva", level: "critical", area: "Compras", view: "compras",
      title: "A planilha de Compras não pôde ser lida",
      detail: "O painel está mostrando dados em cache. Confira a permissão da conta de serviço no Controle de RMS."
    }];
  }
  const alerts = [];
  const records = P.prepare(data.records || []);
  const today = brToday(now);
  const year = Number(today.slice(0, 4));

  const late = P.openList(records, today).filter(r => r.late);
  if (late.length) {
    const total = late.reduce((sum, r) => sum + (r.amount || 0), 0);
    const sample = late.slice(0, 3)
      .map(r => `${r.rms ? `RMS ${r.rms}` : (r.product || "Sem RMS")} (${r.daysOpen} d / prazo ${r.deadline} d)`)
      .join("; ");
    alerts.push({
      id: "compras-rms-atrasadas",
      level: "warning",
      area: "Compras",
      view: "compras",
      title: late.length === 1 ? "1 RMS em aberto fora do prazo" : `${late.length} RMS em aberto fora do prazo`,
      detail: `Somam ${brl(total)}. Mais antigas: ${sample}.`
    });
  }

  const yearRows = P.filterRecords(records, { year });
  const months = P.budgetMonths(records, year, null);
  const inRms = new Set(records.map(r => r.type));
  if (months.length && data.budget?.byType) {
    const seenTypes = new Set();
    const over = P.budgetCompare(yearRows, data.budget.byType, months)
      .filter(c => inRms.has(c.type) && c.budget > 0 && c.value > c.budget)
      .sort((a, b) => (b.value - b.budget) - (a.value - a.budget));
    const periodLabel = months.length === 1
      ? `${MONTHS_SHORT[months[0] - 1]}/${year}`
      : `${MONTHS_SHORT[months[0] - 1]}–${MONTHS_SHORT[months.at(-1) - 1]}/${year}`;
    for (const c of over) {
      const key = slug(c.type);
      if (seenTypes.has(key)) continue;
      seenTypes.add(key);
      alerts.push({
        id: `compras-orcamento-${year}-${key}`,
        level: "warning",
        area: "Compras",
        view: "compras",
        title: `Categoria acima do orçamento: ${c.type}`,
        detail: `Acumulado de ${periodLabel} em ${brl(c.value)}, ${percent(c.share)} do orçado (${brl(c.budget)}) — ${brl(c.value - c.budget)} acima.`
      });
    }
  }
  return alerts;
}

/** Equipe: reserva ou turno futuro de assistente sem cobertura por motivo de férias. */
export function teamAlerts(data, now = new Date()) {
  if (!data) return [];
  if (data.origin === "fallback") {
    return [{
      id: "equipe-reserva", level: "critical", area: "Equipe", view: "equipe",
      title: "A planilha da equipe não pôde ser lida",
      detail: "O painel está mostrando dados em cache. Confira a permissão da conta de serviço na planilha da equipe."
    }];
  }
  const people = data.people || [];
  const absences = data.absences || [];
  const byId = new Map(people.map(person => [person.id, person]));
  const byTeam = new Map();
  for (const person of people) {
    if (!/assist/i.test(person.role || "")) continue;
    const group = T.GROUPS[person.team];
    if (!group || group.kind === "none") continue;
    if (person.status === "Afastado (INSS)") continue;
    if (!byTeam.has(person.team)) byTeam.set(person.team, []);
    byTeam.get(person.team).push(person);
  }

  const today = T.currentShift(now).date;
  const uncovered = new Map();
  for (let offset = 0; offset <= LIMITS.teamLookaheadDays; offset++) {
    const date = S.addDays(today, offset);
    for (const [team, members] of byTeam) {
      if (!T.groupWorks(team, date).works) continue;
      const shiftKind = T.GROUPS[team].shift || "D";
      if (!(S.bounds(S.makeId(date, shiftKind)).end > now)) continue;
      if (members.some(member => !T.absenceOf(member, date, absences))) continue;
      for (const person of members) {
        const abs = T.absenceOf(person, date, absences);
        if (!abs || !/f[eé]rias/i.test(abs.motive || "")) continue;
        const coverPerson = abs.cover && !abs.cover.external ? byId.get(abs.cover.id) : null;
        const coverAlsoAbsent = Boolean(coverPerson && T.absenceOf(coverPerson, date, absences));
        const missingCover = abs.coverStatus !== "com cobertura" || coverAlsoAbsent;
        if (!missingCover) continue;
        const key = `${person.id}|${abs.start || date}|${abs.end || date}`;
        const item = uncovered.get(key) || { person, team, shiftKind, abs, coverAlsoAbsent, dates: [] };
        item.dates.push(date);
        uncovered.set(key, item);
      }
    }
  }

  return [...uncovered.values()]
    .sort((a, b) => a.dates[0].localeCompare(b.dates[0]) || a.person.name.localeCompare(b.person.name, "pt-BR"))
    .map(({ person, team, shiftKind, abs, coverAlsoAbsent, dates }) => {
      const reason = coverAlsoAbsent
        ? `cobertura (${abs.cover.name}) também está fora`
        : abs.coverStatus === "sem cobertura" ? "sem cobertura definida" : "cobertura não informada";
      const period = abs.start && abs.end ? `Férias de ${brDay(abs.start)} a ${brDay(abs.end)}` : "Férias";
      const shiftWord = shiftKind === "N"
        ? (dates.length === 1 ? "1 turno noturno" : `${dates.length} turnos noturnos`)
        : (dates.length === 1 ? "1 turno diurno" : `${dates.length} turnos diurnos`);
      return {
        id: `equipe-assistente-sem-cobertura-${person.id}-${abs.start || dates[0]}`,
        level: "warning",
        area: "Equipe",
        view: "equipe-ferias",
        title: `Turno futuro sem assistente: ${person.name} (Equipe ${team})`,
        detail: `${period} (${reason}) deixam ${shiftWord} sem assistente, começando em ${brDay(dates[0])}.`
      };
    });
}

const ORDER = { critical: 0, warning: 1, info: 2 };

/**
 * Alertas de uma pessoa, conforme os acessos dela. `sources` permite trocar as leituras nos testes.
 * Uma fonte que falha não derruba as outras.
 */
export async function alertsFor(user, { now = new Date(), readOperations, readDischarge, readPurchases, readTeam } = {}) {
  const has = key => user.permissions.includes(key);
  const jobs = [];
  if ((has("indicadores") || has("lineup")) && readOperations) jobs.push(readOperations().then(data => operationsAlerts(data, now)));
  if (has("indicadores") && readDischarge) jobs.push(readDischarge().then(data => dischargeAlerts(data, now)));
  if (has("compras") && readPurchases) jobs.push(readPurchases().then(data => purchasesAlerts(data, now)));
  if (has("equipe") && readTeam) jobs.push(readTeam().then(data => teamAlerts(data, now)));
  const results = await Promise.allSettled(jobs);
  results.filter(result => result.status === "rejected").forEach(result => console.error("Falha ao calcular alertas:", result.reason));
  const seenIds = new Set();
  return results
    .flatMap(result => result.status === "fulfilled" ? result.value : [])
    .filter(alert => alert && !seenIds.has(alert.id) && (seenIds.add(alert.id), true))
    .sort((a, b) => ORDER[a.level] - ORDER[b.level]);
}
