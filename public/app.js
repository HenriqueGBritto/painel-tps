const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const MONTHS_FULL = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

const state = { records: [], activeRecords: [], years: new Set(), months: new Set(), chartPoints: [], gusaRecords: [], gusaActiveRecords: [], gusaYear: null, lineupRecords: [], lineupDisplayRecords: [], lineupWarning: "", tideDays: null, tidePeaks: [], tideYears: [], tideAttemptedYears: new Set(), tideAvailableYears: null, menu: "inicio", indicator: "operacional", lineupView: "planejamento", teamView: "resumo", gusaMonths: new Set(), activeDrawer: null, dataUpdatedAt: null, ready: false, dataLoaded: false, access: {} };
const fmtInt = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const fmtOne = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtTwo = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
const fmtDateTime = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

const $ = (id) => document.getElementById(id);
const parseDate = (value) => value ? new Date(value) : null;
let xlsxLoadPromise = null;
window.ensureXlsxLoaded = function ensureXlsxLoaded() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (xlsxLoadPromise) return xlsxLoadPromise;
  xlsxLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/xlsx.full.min.js";
    script.async = true;
    script.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error("Biblioteca Excel indisponível."));
    script.onerror = () => {
      xlsxLoadPromise = null;
      reject(new Error("Não foi possível carregar o leitor/exportador de Excel. Verifique sua conexão."));
    };
    document.head.appendChild(script);
  });
  return xlsxLoadPromise;
};

function selected(records = state.records) {
  return records.filter(r => (!state.years.size || state.years.has(r.year)) && (!state.months.size || state.months.has(r.month)));
}

function setupFilters() {
  const years = [...new Set(state.records.map(r => r.year))].sort();
  $("yearFilters").innerHTML = years.map(y => `<label class="filter-option"><input type="checkbox" value="${y}" aria-label="${y}"><span>${y}</span></label>`).join("");
  $("monthFilters").innerHTML = MONTHS_FULL.map((m, i) => `<label class="filter-option"><input type="checkbox" value="${i + 1}" aria-label="${m}"><span>${m}</span></label>`).join("");
  bindFilterGroup("yearFilters", state.years);
  bindFilterGroup("monthFilters", state.months);
  $("clearFilters").addEventListener("click", () => { state.years.clear(); state.months.clear(); document.querySelectorAll(".filter-option input").forEach(c => c.checked=false); updateFilterSummaries(); render(); syncUrl({ replace: true }); });
  document.addEventListener("click", event => document.querySelectorAll(".multi-select[open]").forEach(d => { if(!d.contains(event.target)) d.removeAttribute("open"); }));
}

function bindFilterGroup(id, selection) {
  $(id).addEventListener("change", (event) => {
    const input = event.target.closest("input"); if (!input) return;
    const value = Number(input.value);
    input.checked ? selection.add(value) : selection.delete(value);
    updateFilterSummaries(); render(); syncUrl({ replace: true });
  });
}

function updateFilterSummaries(){
  $("yearSummary").textContent=state.years.size?[...state.years].sort().join(", "):"Todos os anos";
  $("monthSummary").textContent=state.months.size===0?"Todos os meses":state.months.size===1?MONTHS_FULL[[...state.months][0]-1]:`${state.months.size} meses selecionados`;
}

/* Cálculos dos KPIs em metrics.js (testados em tests/metrics.test.mjs). */
function occupancy(records, periodRecords = records) {
  return TpsMetrics.occupancy(records, state.years, state.months, periodRecords);
}

const KPI_FIELDS = [["vessels", "kpiVesselsDelta"], ["tons", "kpiTonsDelta"], ["productivity", "kpiProductivityDelta"], ["occupancy", "kpiOccupancyDelta"]];

/* Variação contra o período anterior equivalente. Positivo em grafite, negativo em vermelho. */
function renderKpiDeltas(current) {
  const period = TpsMetrics.previousPeriod(state.years, state.months, new Date());
  const previous = period ? TpsMetrics.previousKpis(state.records, period) : null;
  KPI_FIELDS.forEach(([field, id]) => {
    const node = $(id);
    if (!node) return;
    // Em período em andamento a ocupação usa a capacidade do mês inteiro; a comparação ficaria distorcida.
    const change = period && !(field === "occupancy" && period.inProgress) ? TpsMetrics.kpiVariation(field, current, previous) : null;
    node.hidden = !change;
    if (!change) { node.textContent = ""; delete node.dataset.direction; return; }
    const arrow = change.direction === "up" ? "▲" : change.direction === "down" ? "▼" : "=";
    node.dataset.direction = change.direction;
    node.textContent = `${arrow} ${fmtOne.format(Math.abs(change.pct))}% vs. ${period.label}`;
    node.setAttribute("aria-label", `${change.direction === "up" ? "Alta" : change.direction === "down" ? "Queda" : "Estável"} de ${fmtOne.format(Math.abs(change.pct))}% em relação a ${period.label}`);
  });
}

function render() {
  const data = selected();
  $("chartTooltip").style.opacity = 0;
  const kpi = TpsMetrics.kpis(state.records, state.years, state.months);
  $("kpiVessels").textContent = fmtInt.format(kpi.vessels);
  $("kpiTons").textContent = fmtTwo.format(kpi.tons) + " t";
  $("kpiProductivity").textContent = fmtTwo.format(kpi.productivity) + " t/dia";
  $("kpiOccupancy").textContent = fmtOne.format(kpi.occupancy) + "%";
  renderKpiDeltas(kpi);
  const activeCount = activeSelection().length;
  $("kpiVesselsNote").textContent = `${fmtInt.format(activeCount)} ${activeCount===1?"navio em atendimento":"navios em atendimento"}`;
  $("selectionSummary").textContent = selectionText(data.length);
  renderChart(data); renderCargoChart(data); renderBreakdowns(data); renderActiveOverview(); renderOccupancyBreakdown(data);
}

function renderOccupancyBreakdown(records){
  const berths=[...new Set(records.map(r=>r.berth))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
  $("occupancyBreakdown").innerHTML=berths.length?berths.map(berth=>{
    const value=occupancy(records.filter(r=>r.berth===berth),records);
    return `<div class="occupancy-row"><div><strong>${escapeHtml(berth)}</strong><span>${fmtOne.format(value)}%</span></div><div class="occupancy-track"><i style="width:${Math.max(0,Math.min(100,value))}%"></i></div></div>`;
  }).join(""):'<div class="empty">Nenhum berço nos filtros selecionados.</div>';
}

function activeSelection(){return state.activeRecords.filter(r=>(!state.years.size||state.years.has(r.year))&&(!state.months.size||state.months.has(r.month)))}

function berthOccupation(startValue){
  const start=parseDate(startValue);
  if(!start||Number.isNaN(start.getTime()))return "tempo não disponível";
  return formatDuration(Date.now()-start.getTime());
}

function formatDuration(milliseconds){
  const minutes=Math.max(0,Math.floor(milliseconds/60000));
  const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60),remaining=minutes%60;
  return `${days?`${days} ${days===1?"dia":"dias"} e `:""}${hours} h ${String(remaining).padStart(2,"0")} min`;
}

function completedBerthOccupation(record){
  const start=parseDate(record.berthStart),end=parseDate(record.berthEnd);
  return start&&end&&end>=start?formatDuration(end-start):"tempo não disponível";
}

function renderActiveOverview(){
  const rows=activeSelection();
  $("activeOverview").hidden=!rows.length;
  $("activeOverviewList").innerHTML=rows.map((r,index)=>`<button type="button" class="active-item active-item-button" data-active-overview="${index}" aria-label="Ver detalhes da operação do navio ${escapeHtml(r.vessel)}"><div><strong>${escapeHtml(r.vessel)}</strong><span>${escapeHtml(r.operation)} · ${escapeHtml(r.berth)}</span><span>Atracação: ${r.berthStart?fmtDateTime.format(parseDate(r.berthStart)):"data não informada"}</span><span>Ocupação de berço: ${berthOccupation(r.berthStart)}</span></div><div class="active-weight"><strong>${fmtTwo.format(r.partialTons)} t</strong><span>volume parcial</span></div></button>`).join("");
}

function selectionText(count) {
  const years = state.years.size ? [...state.years].sort().join(", ") : "todos os anos";
  const months = state.months.size ? [...state.months].sort((a,b)=>a-b).map(m => MONTHS_FULL[m-1].toLowerCase()).join(", ") : "todos os meses";
  return `${fmtInt.format(count)} operações em ${years} • ${months}`;
}

function monthlyData(records) {
  const keys = [...new Set(records.map(r => `${r.year}-${String(r.month).padStart(2,"0")}`))].sort();
  return keys.map(key => { const [year,month] = key.split("-").map(Number); const rows = records.filter(r => r.year === year && r.month === month); return { key, year, month, label: `${MONTHS[month-1]}/${String(year).slice(-2)}`, rows, tons: rows.reduce((s,r)=>s+r.tons,0), vessels: rows.length }; });
}

/* Evolução mensal em dois painéis alinhados pelo mesmo eixo de meses:
   volume (t) em cima, em vermelho, e navios embaixo, em grafite. Cada painel tem o seu eixo Y. */
function renderChart(records) {
  const canvas = $("monthlyChart"), wrap = canvas.parentElement, scroller = wrap.parentElement, ratio = window.devicePixelRatio || 1;
  const points = monthlyData(records); state.chartPoints = [];
  $("monthlyDataRows").innerHTML = points.map(p => `<tr><td>${MONTHS_FULL[p.month-1]} ${p.year}</td><td>${fmtTwo.format(p.tons)}</td><td>${p.vessels}</td></tr>`).join("") || '<tr><td colspan="3">Sem dados no período.</td></tr>';
  const peak = [...points].sort((a,b) => b.tons-a.tons)[0];
  $("monthlyInsight").textContent = peak ? `Leitura: maior volume em ${MONTHS_FULL[peak.month-1]} de ${peak.year}, com ${fmtTwo.format(peak.tons)} t e ${peak.vessels} navios. Volume e quantidade de navios usam o mês de início da operação.` : "Leitura: não há operações concluídas para os filtros selecionados.";
  wrap.style.width = `${Math.max(scroller.clientWidth, points.length * 58 + 96)}px`;
  const width = wrap.clientWidth, height = wrap.clientHeight; canvas.width = width * ratio; canvas.height = height * ratio;
  const ctx = canvas.getContext("2d"); ctx.scale(ratio, ratio); ctx.clearRect(0,0,width,height);
  if (!points.length) { ctx.fillStyle="#8A8C91"; ctx.font="700 15px DIN, Arial Narrow, Arial, sans-serif"; ctx.textAlign="center"; ctx.fillText("Nenhum dado para os filtros selecionados", width/2, height/2); return; }
  const pad = { left:68, right:28, top:28, bottom:62 }, gapBetween = 44;
  const plotH = height - pad.top - pad.bottom - gapBetween;
  const panels = [
    { key:"tons", title:"Volume (t)", color:"#DA202C", top:pad.top, h:Math.round(plotH*.62),
      max:Math.ceil(Math.max(...points.map(p=>p.tons))*1.18/50000)*50000 || 1,
      label:v => v>=1000?`${fmtOne.format(v/1000)} mil`:fmtInt.format(v) },
    { key:"vessels", title:"Navios", color:"#2F2F2F", h:0,
      max:Math.max(4, Math.ceil(Math.max(...points.map(p=>p.vessels))*1.25/2)*2),
      label:v => fmtInt.format(v) }
  ];
  panels[1].top = panels[0].top + panels[0].h + gapBetween; panels[1].h = plotH - panels[0].h;
  const cw = width - pad.left - pad.right, slot = cw / points.length, barW = Math.min(26, slot * .56);
  const xOf = i => pad.left + slot * i + slot / 2;
  ctx.textBaseline = "middle";
  panels.forEach(panel => {
    const base = panel.top + panel.h, ticks = panel.key === "vessels" ? 2 : 4;
    ctx.fillStyle = "#2F2F2F"; ctx.font = "700 12px DIN, Arial Narrow, Arial, sans-serif"; ctx.textAlign = "left";
    ctx.fillText(panel.title.toUpperCase(), pad.left, panel.top - 16);
    ctx.font = "12px Poppins, Helvetica, Arial, sans-serif";
    for (let i = 0; i <= ticks; i++) {
      const y = panel.top + panel.h * i / ticks;
      ctx.strokeStyle = "#EAEAEA"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(width - pad.right, y); ctx.stroke();
      ctx.fillStyle = "#636363"; ctx.textAlign = "right"; ctx.fillText(fmtInt.format(panel.max * (1 - i / ticks)), pad.left - 10, y);
    }
    points.forEach((p, i) => {
      const value = p[panel.key], bh = panel.h * value / panel.max, x = xOf(i), y = base - bh;
      ctx.fillStyle = panel.color; roundRect(ctx, x - barW / 2, y, barW, bh, 3); ctx.fill();
      if (value > 0) { ctx.fillStyle = "#2F2F2F"; ctx.font = "700 11px DIN, Arial Narrow, Arial, sans-serif"; ctx.textAlign = "center"; ctx.fillText(panel.label(value), x, y - 9); }
      state.chartPoints.push({ x: x - slot / 2 + 2, y: panel.top, w: slot - 4, h: panel.h, point: p });
    });
    ctx.strokeStyle = "#B0B0B0"; ctx.beginPath(); ctx.moveTo(pad.left, base + .5); ctx.lineTo(width - pad.right, base + .5); ctx.stroke();
  });
  const baseline = panels[1].top + panels[1].h;
  ctx.font = "12px Poppins, Helvetica, Arial, sans-serif"; ctx.fillStyle = "#636363"; ctx.textAlign = "center";
  points.forEach((p, i) => ctx.fillText(MONTHS[p.month - 1], xOf(i), baseline + 17));
  let groupStart = 0;
  for (let i = 1; i <= points.length; i++) {
    if (i === points.length || points[i].year !== points[groupStart].year) {
      const firstX = pad.left + slot * groupStart, lastX = pad.left + slot * i;
      ctx.strokeStyle = "#D5D5D5"; ctx.beginPath(); ctx.moveTo(firstX + 4, baseline + 36); ctx.lineTo(lastX - 4, baseline + 36); ctx.stroke();
      ctx.fillStyle = "#2F2F2F"; ctx.font = "700 12px DIN, Arial Narrow, Arial, sans-serif"; ctx.fillText(String(points[groupStart].year), (firstX + lastX) / 2, baseline + 50);
      ctx.font = "12px Poppins, Helvetica, Arial, sans-serif";
      if (i < points.length) panels.forEach(panel => { ctx.strokeStyle = "#D5D5D5"; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(lastX, panel.top); ctx.lineTo(lastX, panel.top + panel.h); ctx.stroke(); ctx.setLineDash([]); });
      groupStart = i;
    }
  }
}

function roundRect(ctx,x,y,w,h,r){if(!(w>0&&h>0)){ctx.beginPath();return}r=Math.max(0,Math.min(r,w/2,h/2));ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath()}

function renderBreakdowns(records){const operations=group(records,"operation"),berths=group(records,"berth");renderBars("operationBreakdown",operations,4);renderBars("berthBreakdown",berths,5);[["operationInsight",operations,"operação"],["berthInsight",berths,"berço"]].forEach(([id,items,label])=>{const total=items.reduce((sum,item)=>sum+item.value,0),top=items[0];$(id).textContent=top?`Leitura: ${top.label} concentra ${formatCargoPercent(top.value/total)}% do volume por ${label} no filtro atual.`:"Leitura: sem volume no período selecionado."})}
function group(records,key){const map=new Map();records.forEach(r=>map.set(r[key],(map.get(r[key])||0)+r.tons));return [...map].map(([label,value])=>({label,value})).sort((a,b)=>b.value-a.value)}
function renderBars(id,items,limit){const rows=items.slice(0,limit),max=rows[0]?.value||1;$(id).innerHTML=rows.length?rows.map(x=>`<div class="bar-row"><span class="bar-label" title="${escapeHtml(x.label)}">${escapeHtml(x.label)}</span><div class="bar-track"><div class="bar-fill" style="width:${x.value/max*100}%"></div></div><span class="bar-value">${fmtTwo.format(x.value)} t</span></div>`).join(""):`<div class="empty">Sem dados.</div>`}
/* Ranking de barras horizontais: todas as cargas, com toneladas e percentual no rótulo.
   A maior carga em vermelho cheio; as demais em vermelho claro, para o destaque ficar evidente. */
function renderCargoChart(records){
  const {total,items}=TpsMetrics.cargoRanking(records);
  if(!total){$("cargoChart").innerHTML='<div class="empty">Sem volume para os filtros selecionados.</div>';$("cargoInsight").textContent="Leitura: sem volume no período selecionado.";return}
  const max=items[0].tons;
  const rows=items.map((item,index)=>`<li class="cargo-rank-row${index===0?" is-top":""}"><span class="cargo-rank-label" title="${escapeHtml(item.label)}">${escapeHtml(item.label)}</span><span class="cargo-rank-track" aria-hidden="true"><i style="width:${Math.max(.6,item.tons/max*100)}%"></i></span><span class="cargo-rank-value"><b>${formatCargoPercent(item.share)}%</b> ${fmtTwo.format(item.tons)} t</span></li>`).join("");
  $("cargoChart").innerHTML=`<p class="cargo-rank-total"><strong>${fmtTwo.format(total)} t</strong> em ${items.length} ${items.length===1?"carga":"cargas"}</p><ol class="cargo-rank" aria-label="Participação por carga, da maior para a menor">${rows}</ol>`;
  $("cargoInsight").textContent=`Leitura: ${items[0].label} lidera a composição, com ${formatCargoPercent(items[0].share)}% do volume filtrado.`;
}
function formatCargoPercent(share){const percent=share*100;return new Intl.NumberFormat("pt-BR",{minimumFractionDigits:percent<.01?3:2,maximumFractionDigits:percent<.01?3:2}).format(percent)}
function escapeHtml(value){return String(value).replace(/[&<>'"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[c]))}

function handleChartMove(event){const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;const hit=state.chartPoints.find(p=>x>=p.x&&x<=p.x+p.w&&y>=p.y-24&&y<=p.y+p.h);const tip=$("chartTooltip");if(!hit){tip.style.opacity=0;event.currentTarget.style.cursor="default";return}event.currentTarget.style.cursor="pointer";tip.innerHTML=`<strong>${MONTHS_FULL[hit.point.month-1]} ${hit.point.year}</strong><br>${fmtTwo.format(hit.point.tons)} t · ${hit.point.vessels} ${hit.point.vessels===1?"navio":"navios"}`;tip.style.left=`${hit.x+hit.w/2}px`;tip.style.top=`${Math.max(40,hit.y)}px`;tip.style.opacity=1}
function handleChartClick(event){const rect=event.currentTarget.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;const hit=state.chartPoints.find(p=>x>=p.x&&x<=p.x+p.w&&y>=p.y-24&&y<=p.y+p.h+10);if(hit)openDrawer(hit.point)}

function showDrawer(title,summary,content){
  state.activeDrawer=null;
  $("drawerTitle").textContent=title;
  $("drawerSummary").innerHTML=summary;
  $("vesselList").innerHTML=content;
  $("vesselDrawer").classList.add("open");$("drawerBackdrop").classList.add("open");$("vesselDrawer").setAttribute("aria-hidden","false");document.body.style.overflow="hidden";
  $("vesselDrawer").scrollTop=0;$("closeDrawer").focus();
}
function drawerStat(label,value){return `<div class="drawer-stat"><span>${label}</span><strong>${value}</strong></div>`}
function openDrawer(point){const summary=drawerStat("Navios atendidos",point.vessels)+drawerStat("Volume total",`${fmtTwo.format(point.tons)} t`);const content=[...point.rows].sort((a,b)=>new Date(a.operationStart||a.berthStart)-new Date(b.operationStart||b.berthStart)).map(r=>`<article class="vessel-item"><div class="vessel-top"><strong>${escapeHtml(r.vessel)}</strong><span class="vessel-ton">${fmtTwo.format(r.tons)} t</span></div><div class="vessel-meta"><span>${escapeHtml(r.operation)}</span><span>${escapeHtml(r.cargo)}</span><span>${escapeHtml(r.berth)}</span><span>Início: ${r.operationStart||r.berthStart?fmtDate.format(parseDate(r.operationStart||r.berthStart)):"data não informada"}</span></div></article>`).join("");showDrawer(`${MONTHS_FULL[point.month-1]} de ${point.year}`,summary,content)}

function matchingActiveRecord(record,rows){return rows.find(row=>row.year===record.year&&row.vessel.trim().toLocaleUpperCase("pt-BR")===record.vessel.trim().toLocaleUpperCase("pt-BR"))||null}
function vesselKey(value){return String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]/gi,"").toUpperCase()}
function matchingLineupRecord(vessel){const key=vesselKey(vessel);if(!key||key==="TBN")return null;const matches=state.lineupRecords.filter(row=>vesselKey(row.vessel)===key);return matches.length===1?matches[0]:null}
function operationDetailRow(label,value){return `<div class="operation-detail-row"><span>${label}</span><strong>${value}</strong></div>`}
function operationalTimestamp(value){
  if(typeof value!=="string"||!value)return null;
  const explicitZone=/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const date=new Date(explicitZone?value:`${value}-03:00`);
  return Number.isNaN(date.getTime())?null:date;
}
function lastCompletedPeriod(importedAt){
  const imported=parseDate(importedAt);
  if(!imported||Number.isNaN(imported.getTime()))return null;
  const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"}).formatToParts(imported).map(part=>[part.type,part.value]));
  const hour=Number(parts.hour);
  const closingHour=hour>=19?19:hour>=13?13:hour>=7?7:hour>=1?1:19;
  const day=new Date(Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day)-(hour<1?1:0)));
  const date=`${day.getUTCFullYear()}-${String(day.getUTCMonth()+1).padStart(2,"0")}-${String(day.getUTCDate()).padStart(2,"0")}`;
  return new Date(`${date}T${String(closingHour).padStart(2,"0")}:00:00-03:00`);
}
function activeForecast(overview,gusa,lineup){
  const produced=gusa?(Number.isFinite(gusa.berthDraftTons)?gusa.berthDraftTons:Number.isFinite(gusa.draftTons)&&Number.isFinite(gusa.offshoreDraftTons)?Math.max(0,gusa.draftTons-gusa.offshoreDraftTons):null):(Number.isFinite(overview?.partialTons)?overview.partialTons:null);
  const planned=Number.isFinite(lineup?.plannedBerthTons)&&lineup.plannedBerthTons>0?lineup.plannedBerthTons:Number.isFinite(lineup?.plannedTons)&&lineup.plannedTons>0?lineup.plannedTons:null;
  const started=operationalTimestamp(overview?.operationStart||gusa?.operationStart);
  const periodEnd=lastCompletedPeriod(state.dataUpdatedAt);
  const elapsed=started&&periodEnd&&periodEnd>started?(periodEnd-started)/86400000:null;
  const rate=produced!==null&&elapsed>0?produced/elapsed:null;
  const remaining=planned!==null&&produced!==null?Math.max(0,planned-produced):null;
  const etaDate=remaining>0&&rate>0?new Date(periodEnd.getTime()+remaining/rate*86400000):null;
  return {produced,planned,started,periodEnd,elapsed,rate,remaining,etaDate};
}
function activeOperationDetails(overview,gusa){
  const vessel=gusa?.vessel||overview?.vessel||"Navio em operação";
  const lineup=matchingLineupRecord(vessel);
  const berthStart=overview?.berthStart||gusa?.berthStart;
  const {produced,planned,started,periodEnd,elapsed,rate,remaining,etaDate}=activeForecast(overview,gusa,lineup);
  const now=Date.now();
  const eta=remaining===0?"Peso previsto atracado atingido":etaDate?fmtDateTime.format(etaDate):"Indisponível";
  const tideReference=etaDate||(remaining===0?new Date():null);
  const summary=drawerStat("Berço ocupado",berthOccupation(berthStart))+drawerStat("Prancha até último período",rate>0?`${fmtTwo.format(rate)} t/dia`:"—");
  const lastUpdate=state.dataUpdatedAt&&parseDate(state.dataUpdatedAt)?fmtDateTime.format(parseDate(state.dataUpdatedAt)):"não informada";
  const identification=overview?operationDetailRow("Operação",escapeHtml(overview.operation))+operationDetailRow("Carga",escapeHtml(overview.cargo))+operationDetailRow("Berço",escapeHtml(overview.berth)):"";
  const components=gusa?operationDetailRow("Peso atracado",Number.isFinite(gusa.berthDraftTons)?`${fmtTwo.format(gusa.berthDraftTons)} t`:"Não informado")+operationDetailRow("Peso ao largo",Number.isFinite(gusa.offshoreDraftTons)?`${fmtTwo.format(gusa.offshoreDraftTons)} t`:"Não informado"):"";
  const content=`<div class="operation-detail">${identification}${operationDetailRow("Atracação",berthStart?fmtDateTime.format(parseDate(berthStart)):"Não informada")}${operationDetailRow("Início da operação",started?fmtDateTime.format(started):"Não informado")}${operationDetailRow("Tempo em operação até agora",started&&now>=started.getTime()?formatDuration(now-started.getTime()):"Não disponível")}${operationDetailRow("Último período considerado",periodEnd?fmtDateTime.format(periodEnd):"Não disponível")}${operationDetailRow("Tempo até o último período",elapsed!==null?formatDuration(periodEnd-started):"Não disponível")}${components}${operationDetailRow("Peso produzido atracado",produced!==null?`${fmtTwo.format(produced)} t`:"Não disponível")}${operationDetailRow("Peso previsto atracado · LINEUP",planned!==null?`${fmtTwo.format(planned)} t`:"Não informado")}${operationDetailRow("Peso previsto ao largo · LINEUP",Number.isFinite(lineup?.plannedOffshoreTons)?`${fmtTwo.format(lineup.plannedOffshoreTons)} t`:"Não informado")}${operationDetailRow("Saldo atracado até o previsto",remaining!==null?`${fmtTwo.format(remaining)} t`:"Não disponível")}${operationDetailRow("Previsão de término atracado",eta)}${operationDetailRow("Próxima preamar para desatracação",tideDetail(tideReference))}</div><p class="operation-detail-note">Prancha = peso produzido atracado informado na importação ÷ tempo do início da operação até o último fechamento anterior à importação (01h, 07h, 13h ou 19h). A previsão parte desse fechamento e projeta apenas o saldo até o peso previsto atracado na LINEUP. A preamar indicada é a primeira após o término estimado (ou após agora, se o peso já foi atingido), na estação Ilha Fiscal. Confirme as condições de navegação antes de desatracar. Planilha importada em ${lastUpdate}.</p>`;
  return {title:vessel,summary,content};
}
function openActiveOperation(overview,gusa){
  const detail=activeOperationDetails(overview,gusa);
  showDrawer(detail.title,detail.summary,detail.content);
  state.activeDrawer={overview,gusa};
}
function refreshActiveOperationDetail(){
  if(!state.activeDrawer||!$("vesselDrawer").classList.contains("open"))return;
  const detail=activeOperationDetails(state.activeDrawer.overview,state.activeDrawer.gusa);
  $("drawerSummary").innerHTML=detail.summary;
  $("vesselList").innerHTML=detail.content;
}
function setupActiveOperationDetails(){
  $("activeOverviewList").addEventListener("click",event=>{const button=event.target.closest("[data-active-overview]");if(!button)return;const overview=activeSelection()[Number(button.dataset.activeOverview)];if(overview)openActiveOperation(overview,matchingActiveRecord(overview,state.gusaActiveRecords))});
}

function detailItem(record,kind,active=false){
  const occupation=active?berthOccupation(record.berthStart):completedBerthOccupation(record);
  const tons=active?record.partialTons:record.tons;
  const value=kind==="volume"?`${fmtTwo.format(tons)} t`:occupation;
  const label=kind==="volume"?(active?"volume parcial":"volume movimentado"):(active?"ocupação até agora":"ocupação de berço");
  const dates=active?`Atracação: ${record.berthStart?fmtDateTime.format(parseDate(record.berthStart)):"não informada"}`:`Atracação: ${record.berthStart?fmtDateTime.format(parseDate(record.berthStart)):"não informada"} · Desatracação: ${record.berthEnd?fmtDateTime.format(parseDate(record.berthEnd)):"não informada"}`;
  return `<article class="vessel-item detail-item"><div class="vessel-top"><strong>${escapeHtml(record.vessel)}</strong><span class="detail-status ${active?"in-progress":""}">${active?"Em atendimento":"Atendido"}</span></div><div class="detail-main"><strong>${value}</strong><span>${label}</span></div><div class="vessel-meta"><span>${escapeHtml(record.berth)}</span><span>${dates}</span>${kind==="vessels"?`<span>Ocupação: ${occupation}</span>`:""}</div></article>`;
}

function openCardDetails(kind){
  const completed=[...selected()].sort((a,b)=>new Date(b.berthStart)-new Date(a.berthStart));
  const active=[...activeSelection()].sort((a,b)=>new Date(b.berthStart)-new Date(a.berthStart));
  const sections=[];
  if(active.length)sections.push(`<h3 class="drawer-section-title">Em atendimento · ${active.length}</h3>`+active.map(r=>detailItem(r,kind,true)).join(""));
  if(completed.length)sections.push(`<h3 class="drawer-section-title">Atendidos · ${completed.length}</h3>`+completed.map(r=>detailItem(r,kind)).join(""));
  const content=sections.join("")||'<div class="empty">Nenhum navio nos filtros selecionados.</div>';
  let title,summary;
  if(kind==="vessels"){
    title="Navios atendidos e em atendimento";
    summary=drawerStat("Atendidos",fmtInt.format(completed.length))+drawerStat("Em atendimento",fmtInt.format(active.length));
  }else if(kind==="volume"){
    title="Volume por navio";
    summary=drawerStat("Volume concluído",`${fmtTwo.format(completed.reduce((sum,r)=>sum+r.tons,0))} t`)+drawerStat("Volume parcial",`${fmtTwo.format(active.reduce((sum,r)=>sum+r.partialTons,0))} t`);
  }else{
    title="Ocupação de berço por navio";
    summary=drawerStat("Atendidos",fmtInt.format(completed.length))+drawerStat("Em atendimento",fmtInt.format(active.length));
  }
  showDrawer(title,summary,content);
}
function setupCardDetails(){document.querySelectorAll(".kpi-action").forEach(card=>{const open=()=>openCardDetails(card.dataset.detail);card.addEventListener("click",open);card.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();open()}})})}
function closeDrawer(){state.activeDrawer=null;$("vesselDrawer").classList.remove("open");$("drawerBackdrop").classList.remove("open");$("vesselDrawer").setAttribute("aria-hidden","true");document.body.style.overflow=""}

function resolveVisiblePanel(){
  if(state.menu==="inicio")return "inicio";
  if(state.menu==="indicadores")return ["descarga","pesagem"].includes(state.indicator)?state.indicator:"sof";
  if(state.menu==="acessos")return "acessos";
  if(state.menu==="compras")return "compras";
  if(state.menu==="rodoviaria")return "rodoviaria";
  if(state.menu==="producao")return "producao";
  if(state.menu==="equipe")return "equipe";
  if(state.menu==="lineup")return state.lineupView==="mares"?"mares":"lineup";
  return "inicio";
}
function activateNavigation(){
  const indicatorMenu=state.menu==="indicadores";
  $("indicatorNav").hidden=!indicatorMenu;$("lineupNav").hidden=state.menu!=="lineup";$("teamNav").hidden=state.menu!=="equipe";
  document.querySelectorAll(".side-link").forEach(button=>{const active=button.dataset.menu===state.menu;button.classList.toggle("active",active);active?button.setAttribute("aria-current","page"):button.removeAttribute("aria-current")});
  // Grupo do menu (Operação, RH) que contém a tela aberta: título destacado (os grupos começam fechados).
  document.querySelectorAll(".side-group").forEach(group=>group.classList.toggle("has-active",Boolean(group.querySelector(".side-link.active"))));
  document.querySelectorAll("[data-indicator]").forEach(button=>{const active=button.dataset.indicator===state.indicator;button.classList.toggle("active",active);active?button.setAttribute("aria-current","page"):button.removeAttribute("aria-current")});
  document.querySelectorAll("[data-lineup]").forEach(button=>{const active=button.dataset.lineup===state.lineupView;button.classList.toggle("active",active);active?button.setAttribute("aria-current","page"):button.removeAttribute("aria-current")});
  document.querySelectorAll("[data-team]").forEach(button=>{const active=button.dataset.team===state.teamView;button.classList.toggle("active",active);active?button.setAttribute("aria-current","page"):button.removeAttribute("aria-current")});
  const visible=resolveVisiblePanel();
  document.querySelectorAll(".tab-panel").forEach(panel=>panel.classList.toggle("active",panel.id===visible));
  document.body.dataset.indicator=state.indicator;
  $("generalTitle").querySelector("h2").textContent=state.indicator==="ocupacao"?"Ocupação de berço":"Operacional";
  // Operacional e Ocupação usam a Base SOF (sof.js); "Navios em andamento" continua vindo da planilha de navios.
  if(visible==="sof"){window.sofPanel?.show(state.indicator);if(state.dataLoaded)renderActiveOverview()}
  if(visible==="lineup"&&state.dataLoaded)renderLineup();
  if(visible==="mares")renderTides();
  if(visible==="producao")window.productionPanel?.load();
  if(visible==="descarga"||visible==="pesagem")window.dischargePanel?.load();
  window.teamPanel?.show(state.menu==="equipe"?state.teamView:null);
  window.accessPanel?.show(state.menu==="acessos");
  window.purchasesPanel?.show(state.menu==="compras");
  window.roadPanel?.show(state.menu==="rodoviaria");
  renderHomeView();
  renderDataSeal();
  syncUrl();
}
function setupNavigation(){
  const sidebar=$("sidebar"), menuButton=$("mobileMenuButton");
  const hoverEnabled=window.matchMedia("(hover: hover) and (pointer: fine)");
  let pinned=false, hovered=false, closeTimer;
  const syncMenu=()=>{
    const open=pinned||hovered;
    sidebar.classList.toggle("open",open);
    sidebar.inert=!open;
    sidebar.setAttribute("aria-hidden",String(!open));
    document.body.classList.toggle("menu-open",open);
    menuButton.setAttribute("aria-expanded",String(open));
    menuButton.setAttribute("aria-label",open?"Fechar menu lateral":"Abrir menu lateral");
    menuButton.title=open?"Fechar menu":"Abrir menu";
  };
  const closeMenu=()=>{clearTimeout(closeTimer);pinned=false;hovered=false;syncMenu()};
  document.querySelector(".side-nav").addEventListener("click",event=>{const toggle=event.target.closest(".side-group-toggle");if(toggle){setSideGroupOpen(toggle.closest(".side-group"),toggle.getAttribute("aria-expanded")!=="true");return}const button=event.target.closest("[data-menu]");if(!button)return;const menu=button.dataset.menu;if(menu!=="inicio"&&!canView(menu==="indicadores"?state.indicator:menu))return;state.menu=menu;activateNavigation();closeMenu();menuButton.focus({preventScroll:true})});
  $("indicatorNav").addEventListener("click",event=>{const button=event.target.closest("[data-indicator]");if(!button)return;state.indicator=button.dataset.indicator;activateNavigation()});
  $("lineupNav").addEventListener("click",event=>{const button=event.target.closest("[data-lineup]");if(!button)return;state.lineupView=button.dataset.lineup;activateNavigation()});
  $("teamNav").addEventListener("click",event=>{const button=event.target.closest("[data-team]");if(!button)return;state.teamView=button.dataset.team;activateNavigation()});
  menuButton.addEventListener("mouseenter",()=>{if(!hoverEnabled.matches)return;clearTimeout(closeTimer);hovered=true;syncMenu()});
  menuButton.addEventListener("mouseleave",()=>{if(!hoverEnabled.matches)return;closeTimer=setTimeout(()=>{if(!sidebar.matches(":hover")){hovered=false;syncMenu()}},350)});
  sidebar.addEventListener("mouseenter",()=>{if(!hoverEnabled.matches)return;clearTimeout(closeTimer);hovered=true;syncMenu()});
  sidebar.addEventListener("mouseleave",()=>{if(!hoverEnabled.matches)return;hovered=false;syncMenu()});
  menuButton.addEventListener("click",()=>{clearTimeout(closeTimer);pinned=!pinned;hovered=false;syncMenu()});
  document.addEventListener("click",event=>{if((pinned||hovered)&&!sidebar.contains(event.target)&&!menuButton.contains(event.target))closeMenu()});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&(pinned||hovered)){closeMenu();menuButton.focus({preventScroll:true})}});
  syncMenu();
  activateNavigation();
}

function setupGusa(){
  const available=gusaAvailableMonths();
  $("gusaMonthFilters").innerHTML=available.map(m=>`<label class="filter-option"><input type="checkbox" value="${m}" aria-label="${MONTHS_FULL[m-1]}"><span>${MONTHS_FULL[m-1]}</span></label>`).join("");
  $("gusaMonthFilters").addEventListener("change",event=>{
    const input=event.target.closest("input");if(!input)return;
    const month=Number(input.value);input.checked?state.gusaMonths.add(month):state.gusaMonths.delete(month);
    $("gusaMonthSummary").textContent=state.gusaMonths.size===0?"Todos os meses":state.gusaMonths.size===1?MONTHS_FULL[[...state.gusaMonths][0]-1]:`${state.gusaMonths.size} meses selecionados`;
    renderGusa();
  });
  renderGusa();
}

function gusaAvailableMonths(){return [...new Set([...state.gusaRecords,...state.gusaActiveRecords].map(r=>r.month))].sort((a,b)=>a-b)}
function gusaSelection(){return state.gusaRecords.filter(r=>!state.gusaMonths.size||state.gusaMonths.has(r.month))}
function gusaActiveSelection(){return state.gusaActiveRecords.filter(r=>!state.gusaMonths.size||state.gusaMonths.has(r.month))}
function signedTons(value){return `${value>0?"+":""}${fmtOne.format(value)} t`}
function signedPct(value){return `${value>0?"+":""}${fmtTwo.format(value*100)}%`}

function renderGusa(){
  const rows=gusaSelection();
  const activeRows=gusaActiveSelection();
  const sum=key=>rows.reduce((total,row)=>total+(Number.isFinite(row[key])?row[key]:0),0);
  const draft=sum("draftTons"),scale=sum("scaleTons"),invoice=sum("invoiceTons");
  const availableMonths=gusaAvailableMonths();
  const gusaYear=state.gusaYear||new Date().getFullYear();
  const fullPeriod=availableMonths.length?`${MONTHS_FULL[availableMonths[0]-1].toLowerCase()} a ${MONTHS_FULL[availableMonths.at(-1)-1].toLowerCase()} de ${gusaYear}`:String(gusaYear);
  $("gusaSummary").textContent=`${rows.length} ${rows.length===1?"navio concluído":"navios concluídos"} · ${activeRows.length} em andamento · ${state.gusaMonths.size?[...state.gusaMonths].sort((a,b)=>a-b).map(m=>MONTHS_FULL[m-1].toLowerCase()).join(", "):fullPeriod}`;
  const knownActive=activeRows.filter(r=>Number.isFinite(r.draftTons));
  const missingActive=activeRows.length-knownActive.length;
  const moved=draft+knownActive.reduce((total,row)=>total+row.draftTons,0);
  $("gusaMoved").textContent=rows.length||knownActive.length?`${fmtTwo.format(moved)} t`:"—";
  $("gusaMovedNote").textContent=missingActive?`${missingActive} ${missingActive===1?"navio em andamento sem peso arqueado":"navios em andamento sem peso arqueado"} · importe a planilha atualizada`:`${fmtTwo.format(draft)} t concluídas + ${fmtTwo.format(moved-draft)} t em andamento · peso total arqueado`;
  $("gusaDraft").textContent=`${fmtOne.format(draft)} t`;
  $("gusaScale").textContent=`${fmtOne.format(scale)} t`;
  $("gusaDraftScale").textContent=signedTons(draft-scale);
  $("gusaDraftScalePct").textContent=scale?`${signedPct((draft-scale)/scale)} sobre a balança`:"diferença entre os totais";
  $("gusaDraftInvoice").textContent=signedTons(draft-invoice);
  $("gusaDraftInvoicePct").textContent=invoice?`${signedPct((draft-invoice)/invoice)} sobre a NF`:"diferença sobre a NF";
  $("gusaScaleInvoice").textContent=signedTons(scale-invoice);
  $("gusaScaleInvoicePct").textContent=invoice?`${signedPct((scale-invoice)/invoice)} sobre a NF`:"diferença sobre a NF";
  renderGusaMonthly(rows);renderGusaDeviations(rows);renderActiveGusa();
}

function renderActiveGusa(){
  const rows=gusaActiveSelection();
  $("activeGusa").hidden=!rows.length;
  $("activeGusaList").innerHTML=rows.map((r,index)=>`<button type="button" class="active-item active-item-button" data-active-gusa="${index}" aria-label="Ver detalhes da operação do navio ${escapeHtml(r.vessel)}"><div><strong>${escapeHtml(r.vessel)}</strong><span>Desde ${r.berthStart?fmtDate.format(parseDate(r.berthStart)):"data não informada"} · NF ${r.invoiceTons===null?"pendente":fmtTwo.format(r.invoiceTons)+" t"}</span><span>${Number.isFinite(r.berthDraftTons)||Number.isFinite(r.offshoreDraftTons)?`Atracado ${fmtTwo.format(r.berthDraftTons||0)} t + ao largo ${fmtTwo.format(r.offshoreDraftTons||0)} t`:""}</span></div><div class="active-weight"><strong>${Number.isFinite(r.draftTons)?fmtTwo.format(r.draftTons)+" t":"—"}</strong><span>${Number.isFinite(r.draftTons)?"peso total arqueado · parcial":"peso arqueado indisponível"}</span></div></button>`).join("");
}

function renderGusaMonthly(rows){
  const months=[...new Set(rows.map(r=>r.month))].sort((a,b)=>a-b);
  if(!months.length){$("gusaMonthlyChart").innerHTML='<div class="empty">Sem navios concluídos nos meses selecionados.</div>';return}
  const data=months.map(month=>{const vessels=rows.filter(r=>r.month===month);return{month,count:vessels.length,draft:vessels.reduce((s,r)=>s+r.draftTons,0),scale:vessels.reduce((s,r)=>s+r.scaleTons,0),invoice:vessels.reduce((s,r)=>s+r.invoiceTons,0)}});
  const max=Math.max(...data.flatMap(d=>[d.draft,d.scale,d.invoice]))*1.08;
  $("gusaMonthlyChart").innerHTML=data.map(d=>`<div class="gusa-month"><div class="gusa-month-bars"><div class="gusa-bar draft" style="height:${d.draft/max*100}%" title="${MONTHS_FULL[d.month-1]}: arqueado ${fmtOne.format(d.draft)} t"></div><div class="gusa-bar scale" style="height:${d.scale/max*100}%" title="${MONTHS_FULL[d.month-1]}: balança ${fmtOne.format(d.scale)} t"></div><div class="gusa-bar invoice" style="height:${d.invoice/max*100}%" title="${MONTHS_FULL[d.month-1]}: NF ${fmtOne.format(d.invoice)} t"></div></div><strong>${MONTHS[d.month-1]}</strong><span>${d.count} ${d.count===1?"navio":"navios"}</span><div class="gusa-month-values" aria-label="Pesos em toneladas"><span title="Arqueado: ${fmtTwo.format(d.draft)} t"><i class="draft"></i>${fmtOne.format(d.draft/1000)} mil</span><span title="Balança: ${fmtTwo.format(d.scale)} t"><i class="scale"></i>${fmtOne.format(d.scale/1000)} mil</span><span title="Nota fiscal: ${fmtTwo.format(d.invoice)} t"><i class="invoice"></i>${fmtOne.format(d.invoice/1000)} mil</span></div></div>`).join("");
}

function renderGusaDeviations(rows){
  if(!rows.length){$("gusaDeviationChart").innerHTML='<div class="empty">Sem navios concluídos nos meses selecionados.</div>';return}
  const data=rows.filter(r=>r.invoiceTons>0).sort((a,b)=>new Date(a.departure)-new Date(b.departure));
  const maxDeviation=Math.max(.01,...data.flatMap(r=>[Math.abs((r.draftTons-r.invoiceTons)/r.invoiceTons),Math.abs((r.scaleTons-r.invoiceTons)/r.invoiceTons)]));
  const bound=Math.ceil(maxDeviation/.0025)*.0025;
  const threshold=.005/bound*50;
  const bar=(value,kind)=>{const width=Math.min(50,Math.abs(value)/bound*50);const left=value>=0?50:50-width;return `<div class="deviation-bar ${kind} ${Math.abs(value)>.005?"outside":""}" style="left:${left}%;width:${width}%"></div>`};
  const axis=`<div class="deviation-axis"><span style="left:0">−${fmtOne.format(bound*100)}%</span><span style="left:${50-threshold}%">−0,5%</span><span style="left:50%">0</span><span style="left:${50+threshold}%">+0,5%</span><span style="left:100%">+${fmtOne.format(bound*100)}%</span></div>`;
  $("gusaDeviationChart").innerHTML=`<div class="deviation-axis-row"><div></div>${axis}<div></div></div>`+data.map(r=>{
    const draft=(r.draftTons-r.invoiceTons)/r.invoiceTons,scale=(r.scaleTons-r.invoiceTons)/r.invoiceTons;
    const plot=(value,kind)=>`<div class="deviation-track" style="--band-left:${50-threshold}%;--band-width:${threshold*2}%">${bar(value,kind)}</div>`;
    return `<div class="deviation-row"><div class="deviation-vessel"><strong>${escapeHtml(r.vessel)}</strong><span title="Início da operação">${fmtDate.format(parseDate(r.operationStart || r.departure))}</span></div><div class="deviation-plots">${plot(draft,"draft")}${plot(scale,"scale")}</div><div class="deviation-values"><span class="${Math.abs(draft)>.005?"outside":""}">${signedPct(draft)}</span><span class="${Math.abs(scale)>.005?"outside":""}">${signedPct(scale)}</span></div></div>`;
  }).join("");
}

function lineupDateInput(date){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`}
function lineupShortDate(date){return `${String(date.getDate()).padStart(2,"0")}/${String(date.getMonth()+1).padStart(2,"0")}`}
function openLineupDetail(display){
  if(!display?.row)return;
  const row=display.row;
  const plannedBerth=Number.isFinite(row.plannedBerthTons)?row.plannedBerthTons:row.plannedTons;
  const overviewMatches=state.activeRecords.filter(item=>vesselKey(item.vessel)===vesselKey(row.vessel));
  const gusaMatches=state.gusaActiveRecords.filter(item=>vesselKey(item.vessel)===vesselKey(row.vessel));
  const overview=overviewMatches.length===1?overviewMatches[0]:null,gusa=gusaMatches.length===1?gusaMatches[0]:null;
  const forecast=overview||gusa?activeForecast(overview,gusa,row):null;
  const plannedEnd=parseDate(row.plannedBerthEnd);
  const now=new Date();
  const tideReference=forecast?.etaDate&&forecast.etaDate>now?forecast.etaDate:display.active?now:plannedEnd;
  const tideBasis=forecast?.etaDate&&forecast.etaDate>now?"Término atracado estimado":display.active?"Ainda atracado · agora":"Desatracação prevista na LINEUP";
  const summary=drawerStat("Berço",escapeHtml(row.berth))+drawerStat("Peso previsto atracado",Number.isFinite(plannedBerth)?`${fmtTwo.format(plannedBerth)} t`:"—");
  const content=`<div class="operation-detail">${operationDetailRow("Situação",display.active?"Atracado · sem desatracação registrada":"Planejado")}${display.active?operationDetailRow("Atracação real",fmtDateTime.format(display.start)):""}${operationDetailRow("Operação",escapeHtml(row.operation))}${operationDetailRow("Carga",escapeHtml(row.cargo))}${operationDetailRow("Cliente",escapeHtml(row.client))}${operationDetailRow("Peso previsto atracado",Number.isFinite(plannedBerth)?`${fmtTwo.format(plannedBerth)} t`:"Não informado")}${operationDetailRow("Peso previsto ao largo",Number.isFinite(row.plannedOffshoreTons)?`${fmtTwo.format(row.plannedOffshoreTons)} t`:"Não informado")}${operationDetailRow("Atracação prevista",row.plannedBerthStart?fmtDateTime.format(parseDate(row.plannedBerthStart)):"Não informada")}${operationDetailRow("Desatracação prevista",plannedEnd?fmtDateTime.format(plannedEnd):"Não informada")}${forecast?.etaDate?operationDetailRow("Término atracado estimado",fmtDateTime.format(forecast.etaDate)):""}${operationDetailRow("Referência para a maré",tideBasis)}${operationDetailRow("Próxima preamar para desatracação",tideDetail(tideReference))}</div><p class="operation-detail-note">A faixa de navio atracado vai da atracação real até agora enquanto não houver desatracação registrada. A preamar é prevista para a estação Ilha Fiscal; a altura não confirma, sozinha, uma janela segura de navegação.</p>`;
  showDrawer(row.vessel,summary,content);
}
function setupLineup(){
  if(!$("lineupStart").value)$("lineupStart").value=lineupDateInput(new Date());
  $("lineupStart").addEventListener("change",()=>{renderLineup();syncUrl({replace:true})});
  $("lineupDays").addEventListener("change",()=>{renderLineup();syncUrl({replace:true})});
  $("lineupGantt").addEventListener("click",event=>{
    const button=event.target.closest("[data-lineup-id]");if(!button)return;
    const display=state.lineupDisplayRecords.find(item=>item.row.id===button.dataset.lineupId);if(!display)return;
    openLineupDetail(display);
  });
  renderLineup();
}
function lineupDisplayRows(now=new Date()){
  const active=state.activeRecords.filter(record=>record.berthStart&&!record.berthEnd&&parseDate(record.berthStart));
  const used=new Set();
  const planned=state.lineupRecords.map(row=>{
    const matches=active.filter(record=>vesselKey(record.vessel)!=="TBN"&&vesselKey(record.vessel)===vesselKey(row.vessel));
    const current=matches.length===1&&matchingLineupRecord(matches[0].vessel)===row?matches[0]:null;
    if(current)used.add(current.id);
    return {row,active:!!current,berth:current?.berth||row.berth,start:current?parseDate(current.berthStart):parseDate(row.plannedBerthStart),end:current?now:parseDate(row.plannedBerthEnd)};
  });
  return planned.concat(active.filter(record=>!used.has(record.id)).map(record=>({
    row:{id:`active-${record.id}`,vessel:record.vessel,berth:record.berth,operation:record.operation,cargo:record.cargo,client:"Não informado",plannedBerthTons:null,plannedOffshoreTons:null,plannedBerthStart:null,plannedBerthEnd:null},
    active:true,berth:record.berth,start:parseDate(record.berthStart),end:now
  })));
}
function renderLineup(){
  const startValue=$("lineupStart").value;
  const start=startValue?new Date(`${startValue}T00:00:00`):new Date();start.setHours(0,0,0,0);
  const days=Number($("lineupDays").value)||10;
  const end=new Date(start);end.setDate(end.getDate()+days);
  const span=end-start;
  const scheduled=lineupDisplayRows().filter(item=>item.start&&item.end&&item.end>item.start&&item.start<end&&item.end>start);
  state.lineupDisplayRecords=scheduled;
  const berths=[...new Set(scheduled.map(item=>item.berth))].sort((a,b)=>a.localeCompare(b,"pt-BR"));
  $("lineupSummary").textContent=`${scheduled.length} ${scheduled.length===1?"navio":"navios"} · ${berths.length} ${berths.length===1?"berço":"berços"} · ${fmtDate.format(start)} a ${fmtDate.format(new Date(end-1))}`;
  if(!scheduled.length){$("lineupGantt").innerHTML=state.lineupWarning?`<div class="empty">${escapeHtml(state.lineupWarning)}</div>`:'<div class="empty">Nenhum navio com janela planejada neste período. Ajuste a data ou o número de dias.</div>';return}
  const warningBanner=state.lineupWarning?`<p class="chart-insight">${escapeHtml(state.lineupWarning)}</p>`:"";
  const minWidth=Math.max(580,days*58);
  const ticks=Array.from({length:days},(_,i)=>{const day=new Date(start);day.setDate(day.getDate()+i);return `<span class="lineup-day" style="left:${i/days*100}%;width:${100/days}%" title="${fmtDate.format(day)}">${lineupShortDate(day)}</span>`}).join("");
  const now=Date.now(),todayLine=now>=start&&now<end?`<div class="lineup-today" style="left:${(now-start)/span*100}%" title="Agora"></div>`:"";
  const rows=berths.map(berth=>{
    const vessels=scheduled.filter(item=>item.berth===berth).sort((a,b)=>a.start-b.start);
    const laneEnds=[];
    const bars=vessels.map(item=>{
      const r=item.row,a=item.start.getTime(),b=item.end.getTime();
      const labelPixels=Math.ceil(r.vessel.length*7.4+(r.geport?String(r.geport).length*6.5+24:0)+18);
      const actualPixels=(b-a)/span*minWidth;
      const endOfDay=new Date(item.end);endOfDay.setHours(24,0,0,0);
      const displayEnd=actualPixels<labelPixels?Math.min(end.getTime(),Math.max(b,endOfDay.getTime(),a+labelPixels/minWidth*span)):b;
      let lane=laneEnds.findIndex(value=>value<=a);if(lane<0)lane=laneEnds.length;laneEnds[lane]=displayEnd;
      const left=Math.max(0,(a-start)/span*100),right=Math.min(100,(displayEnd-start)/span*100),width=Math.max(0,right-left);
      const title=item.active?`${r.vessel}${r.geport?` - ${r.geport}`:""} · atracado desde ${fmtDateTime.format(item.start)} · ainda no berço`:`${r.vessel}${r.geport?` - ${r.geport}`:""} · previsto de ${fmtDateTime.format(item.start)} até ${fmtDateTime.format(item.end)}`;
      return `<button type="button" class="lineup-bar ${item.active?"is-active":""} ${displayEnd>b?"has-label-extension":""}" data-lineup-id="${escapeHtml(r.id)}" style="left:${left}%;width:${width}%;top:${lane*42+8}px;--scheduled-width:${Math.min(100,(b-a)/(displayEnd-a)*100)}%" title="${escapeHtml(title)}"><span class="lineup-bar-heading"><strong>${escapeHtml(r.vessel)}</strong>${r.geport?`<span class="lineup-geport">- ${escapeHtml(r.geport)}</span>`:""}</span><span class="lineup-bar-cargo">${escapeHtml(r.cargo)}</span></button>`;
    }).join("");
    return `<div class="lineup-row"><div class="lineup-berth">${escapeHtml(berth)}</div><div class="lineup-track" style="height:${Math.max(54,laneEnds.length*42+12)}px;--day-width:${100/days}%">${todayLine}${bars}</div></div>`;
  }).join("");
  $("lineupGantt").style.minWidth=`${minWidth+170}px`;
  $("lineupGantt").innerHTML=`${warningBanner}<div class="lineup-axis"><div class="lineup-axis-label">BERÇO</div><div class="lineup-axis-days">${ticks}${todayLine}</div></div>${rows}`;
}

/* ---------- Tábua de maré ---------- */
function buildTidePeaks(days){
  const events=Object.entries(days||{}).flatMap(([day,items])=>(items||[]).map(item=>({date:new Date(`${day}T${item.time}:00-03:00`),height:Number(item.height)}))).filter(event=>!Number.isNaN(event.date.getTime())&&Number.isFinite(event.height)).sort((a,b)=>a.date-b.date);
  return events.filter((event,index)=>event.height>(events[index-1]?.height??-Infinity)&&event.height>=(events[index+1]?.height??-Infinity));
}
function nextHighTide(reference){
  if(Object.prototype.toString.call(reference)!=="[object Date]"||Number.isNaN(reference.getTime()))return null;
  const notBefore=Math.max(reference.getTime(),Date.now());
  return state.tidePeaks.find(event=>event.date.getTime()>=notBefore)||null;
}
function tideDetail(reference){
  if(!state.tideDays)return "Tábua de maré indisponível";
  if(!reference)return "Aguardando previsão de término";
  const peak=nextHighTide(reference);
  if(peak)return `${fmtDateTime.format(peak.date)} · ${fmtTwo.format(peak.height)} m`;
  const targetYear=Number(new Intl.DateTimeFormat("en-US",{timeZone:"America/Sao_Paulo",year:"numeric"}).format(new Date(Math.max(reference.getTime(),Date.now()))));
  if(state.tideYears.length&&!state.tideYears.includes(targetYear))return `Sem preamar futura (tábua de ${targetYear} indisponível)`;
  return state.tideYears.length?`Sem preamar futura na tábua disponível (até ${state.tideYears.at(-1)})`:"Sem preamar futura na tábua disponível";
}
window.dashboardTideDetail=tideDetail;
function tideCandidateYears(referenceDate=new Date()){
  return [...new Set([2026,referenceDate.getFullYear()-1,referenceDate.getFullYear(),referenceDate.getFullYear()+1].filter(year=>year>=2026))].sort((a,b)=>a-b);
}
async function loadTideIndex(){
  try{
    const response=await fetch("/tides-index.json");
    if(!response?.ok)return null;
    const payload=await response.json();
    const years=(payload?.years||[]).filter(year=>Number.isInteger(year)&&year>=2026).sort((a,b)=>a-b);
    state.tideAvailableYears=new Set(years);
    return years;
  }catch{return null}
}
async function loadTideYear(year){
  if(!Number.isInteger(year)||year<2026||state.tideAttemptedYears.has(year))return false;
  if(state.tideAvailableYears&&!state.tideAvailableYears.has(year))return false;
  state.tideAttemptedYears.add(year);
  try{
    const response=await fetch(`/tides-${year}.json`);
    if(!response.ok)return false;
    const payload=await response.json();
    if(!payload?.days||typeof payload.days!=="object")return false;
    state.tideDays={...(state.tideDays||{}),...payload.days};
    return true;
  }catch{return false}
}
function syncTideBounds(){
  const dates=Object.keys(state.tideDays||{}).filter(key=>/^\d{4}-\d{2}-\d{2}$/.test(key)).sort();
  if(!dates.length){state.tideDays=null;state.tidePeaks=[];state.tideYears=[];return null}
  state.tidePeaks=buildTidePeaks(state.tideDays);
  state.tideYears=[...new Set(dates.map(date=>Number(date.slice(0,4))))].sort((a,b)=>a-b);
  const minDate=dates[0],maxDate=dates.at(-1);
  const input=$("tideDate");
  if(input){input.min=minDate;input.max=maxDate}
  const subtitle=$("tideSubtitle");
  if(subtitle){
    const span=state.tideYears.length>1?`${state.tideYears[0]}–${state.tideYears.at(-1)}`:String(state.tideYears[0]);
    subtitle.textContent=`Previsões de horários e alturas publicadas pela Marinha (${span}).`;
  }
  return {minDate,maxDate};
}
async function setupTides(){
  $("tideDate")?.addEventListener("change",renderTides);
  const today=new Date();
  const indexed=await loadTideIndex();
  const years=indexed?.length?indexed:tideCandidateYears(today);
  await Promise.all(years.map(loadTideYear));
  const bounds=syncTideBounds();
  if(!bounds){$("tideStatus").textContent="Não foi possível carregar a tábua de maré.";$("tideDays").innerHTML="";return}
  const todayKey=lineupDateInput(today);
  if($("tideDate"))$("tideDate").value=state.tideDays[todayKey]?todayKey:(todayKey<bounds.minDate?bounds.minDate:bounds.maxDate);
  await renderTides();
}
async function renderTides(){
  if(!state.tideDays)return;
  const chosen=$("tideDate")?.value;
  if(/^\d{4}-\d{2}-\d{2}$/.test(chosen)&&!state.tideDays[chosen]){
    const year=Number(chosen.slice(0,4));
    if(await loadTideYear(year))syncTideBounds();
  }
  if(!/^\d{4}-\d{2}-\d{2}$/.test(chosen)||!state.tideDays[chosen]){
    const yearsText=state.tideYears.length>1?`${state.tideYears[0]} a ${state.tideYears.at(-1)}`:String(state.tideYears[0]||"");
    $("tideStatus").textContent=yearsText?`Escolha uma data válida. Tábua disponível para ${yearsText}.`:"Escolha uma data válida.";
    $("tideDays").innerHTML="";
    return;
  }
  const start=new Date(`${chosen}T12:00:00`);
  const available=[];
  for(let i=0;i<5;i++){const date=new Date(start);date.setDate(date.getDate()+i);const key=lineupDateInput(date);if(state.tideDays[key])available.push({date,events:state.tideDays[key],key})}
  $("tideStatus").textContent=`${available.length} ${available.length===1?"dia":"dias"} de previsões · Ilha Fiscal · UTC−3`;
  $("tideDays").innerHTML=available.map(({date,events,key})=>{
    const today=key===lineupDateInput(new Date());
    const highest=Math.max(...events.map(event=>event.height));
    return `<article class="tide-day ${today?"today":""}"><div class="tide-day-heading"><div><strong>${new Intl.DateTimeFormat("pt-BR",{weekday:"long",day:"2-digit",month:"long"}).format(date)}</strong><span>${today?"Hoje":"Previsão"}</span></div></div><div class="tide-events">${events.map(event=>{const peak=event.height===highest;return `<div class="tide-event ${peak?"highest":""}"><div><time>${event.time}</time>${peak?'<span class="tide-peak-label">Maior altura do dia</span>':""}</div><strong>${fmtTwo.format(event.height)} m</strong></div>`}).join("")}</div></article>`;
  }).join("");
}
/* ---------- Fim tábua de maré ---------- */

function registerWebMCP(){
  const context=document.modelContext;
  if(!context?.registerTool)return;
  try{
    const recordYears=state.records.map(r=>r.year).filter(Number.isInteger);
    const minYear=Math.min(2024,...recordYears);
    const maxYear=Math.max(new Date().getFullYear()+1,...recordYears);
    const webMcpYears=Array.from({length:maxYear-minYear+1},(_,index)=>minYear+index);
    context.registerTool({
      name:"set_dashboard_filters",
      title:"Filtrar painel operacional",
      description:"Seleciona anos e meses no painel e atualiza todos os indicadores e gráficos visíveis.",
      inputSchema:{
        type:"object",
        properties:{
          years:{type:"array",items:{type:"integer",enum:webMcpYears}},
          months:{type:"array",items:{type:"integer",minimum:1,maximum:12}}
        },
        required:["years","months"],
        additionalProperties:false
      },
      annotations:{readOnlyHint:true,untrustedContentHint:false},
      execute(input){
        if(!Array.isArray(input.years)||!Array.isArray(input.months)||input.months.some(m=>!Number.isInteger(m)||m<1||m>12))throw new Error("Filtros inválidos");
        state.years=new Set(input.years); state.months=new Set(input.months);
        document.querySelectorAll("#yearFilters input").forEach(c=>c.checked=state.years.has(Number(c.value)));
        document.querySelectorAll("#monthFilters input").forEach(c=>c.checked=state.months.has(Number(c.value)));
        updateFilterSummaries();
        render();
        return {years:[...state.years],months:[...state.months],records:selected().length};
      }
    });
  }catch(error){console.warn("WebMCP indisponível",error)}
}

/* ---------- Visão na URL (aba, ano, mês e intervalo) ---------- */
const urlState={applying:false,pending:null};
function currentView(){
  if(state.menu==="inicio")return "inicio";
  if(state.menu==="acessos")return "acessos";
  if(state.menu==="compras")return "compras";
  if(state.menu==="rodoviaria")return "rodoviaria";
  if(state.menu==="producao")return "producao";
  if(state.menu==="equipe")return state.teamView==="resumo"?"equipe":`equipe-${state.teamView}`;
  if(state.menu==="lineup")return state.lineupView==="mares"?"mares":"lineup";
  return state.indicator;
}
function currentUrlView(){
  const view=currentView();
  if(view==="descarga"){const range=window.dischargePanel?.getRange()||{};return {view,start:range.start,end:range.end}}
  if(view==="pesagem"){const w=window.dischargePanel?.getWeighing()||{};return {view,years:w.year?[w.year]:[],months:w.month?[w.month]:[]}}
  if(view==="producao"){const vessel=window.productionPanel?.getSelected?.()||"";return {view,vessel}}
  if(view==="lineup"){
    const start=$("lineupStart")?.value||null;
    const today=lineupDateInput(new Date());
    const days=Number($("lineupDays")?.value)||TpsUrlState.DEFAULT_LINEUP_DAYS||10;
    return {view,lineupStart:start&&start!==today?start:null,lineupDays:days};
  }
  if(view==="compras"){
    const f=window.purchasesPanel?.getFilter?.()||{};
    return {view,years:f.year?[f.year]:[],months:f.months||[],category:f.category||"",supplier:f.supplier||""};
  }
  if(view==="rodoviaria"){
    const f=window.roadPanel?.getFilter?.()||{};
    const def=window.TpsRoad?.defaultDateRange?.()||{start:"",end:""};
    const customRange=(f.start&&f.start!==def.start)||(f.end&&f.end!==def.end);
    return {view,cargo:f.cargo||"",plate:f.plate||"",operation:f.operation||"",roadStatus:f.status||"",start:customRange?(f.start||null):null,end:customRange?(f.end||null):null,roadSort:f.sort||TpsUrlState.DEFAULT_ROAD_SORT};
  }
  return {view,years:[...state.years],months:[...state.months]};
}
/* Grava a visão atual na URL. Mudanças de filtro usam replaceState para não poluir o histórico. */
function syncUrl({replace=false}={}){
  if(urlState.applying||!state.ready)return;
  const view=currentView();
  if((view==="descarga"||view==="pesagem")&&window.dischargePanel?.isLoading?.())return;
  if(view==="producao"&&window.productionPanel?.isLoading?.())return;
  if(view==="compras"&&window.purchasesPanel?.isLoading?.())return;
  if(view==="rodoviaria"&&urlState.pending?.view==="rodoviaria"&&window.roadPanel?.isLoading?.())return;
  const query=TpsUrlState.serialize(currentUrlView());
  if(query===location.search)return;
  const next=`${location.pathname}${query}${location.hash}`;
  if(replace)history.replaceState(null,"",next);
  else history.pushState(null,"",next);
}
window.syncUrl=syncUrl;
/* Aplica a visão da URL: na abertura da página e ao usar voltar/avançar. */
function applyUrl(search){
  const params=new URLSearchParams(search||"");
  const rawAba=params.get("aba");
  const fellBack=Boolean(rawAba&&!TpsUrlState.VIEWS.includes(rawAba));
  const target=TpsUrlState.parse(search);
  urlState.applying=true;
  try{
    if(target.view==="inicio")state.menu="inicio";
    else if(target.view==="acessos")state.menu="acessos";
    else if(target.view==="compras")state.menu="compras";
    else if(target.view==="rodoviaria")state.menu="rodoviaria";
    else if(target.view==="producao")state.menu="producao";
    else if(target.view==="equipe"||target.view.startsWith("equipe-")){state.menu="equipe";state.teamView=target.view==="equipe"?"resumo":target.view.slice(7)}
    else if(target.view==="lineup"||target.view==="mares"){state.menu="lineup";state.lineupView=target.view==="mares"?"mares":"planejamento"}
    else{state.menu="indicadores";state.indicator=target.view}
    if(target.view==="operacional"||target.view==="ocupacao"){
      const known=new Set(state.records.map(r=>r.year));
      state.years.clear();target.years.filter(y=>known.has(y)).forEach(y=>state.years.add(y));
      state.months.clear();target.months.forEach(m=>state.months.add(m));
      document.querySelectorAll("#yearFilters input").forEach(input=>input.checked=state.years.has(Number(input.value)));
      document.querySelectorAll("#monthFilters input").forEach(input=>input.checked=state.months.has(Number(input.value)));
      updateFilterSummaries();
    }
    if(target.view==="lineup"){
      if($("lineupStart")) $("lineupStart").value=target.lineupStart||lineupDateInput(new Date());
      const daysSelect=$("lineupDays");
      const targetDays=String(target.lineupDays||TpsUrlState.DEFAULT_LINEUP_DAYS||10);
      if(daysSelect&&[...daysSelect.options].some(opt=>opt.value===targetDays))daysSelect.value=targetDays;
    }
    if(target.view==="rodoviaria"){
      const def=window.TpsRoad?.defaultDateRange?.()||{start:"",end:""};
      window.roadPanel?.setFilter?.({
        cargo:target.cargo||"",
        plate:target.plate||"",
        operation:target.operation||"",
        status:target.roadStatus||"",
        start:target.start||def.start,
        end:target.end||def.end,
        sort:target.roadSort||TpsUrlState.DEFAULT_ROAD_SORT
      });
    }
    urlState.pending=target;
    allowedView();
    activateNavigation();
    if(target.view==="ocupacao"&&state.dataLoaded)render();
    if(target.view==="lineup"&&state.dataLoaded)renderLineup();
    window.onDischargeReady();
    window.onProductionReady();
    window.onPurchasesReady();
    window.onRoadReady();
  }finally{urlState.applying=false}
  if(fellBack||currentView()!==target.view)syncUrl({replace:true});
}
/* Filtros de Descarga e Pesagem só podem ser aplicados depois que a planilha de indicadores carrega. */
window.onDischargeReady=()=>{
  const target=urlState.pending;
  if(!window.dischargePanel||window.dischargePanel.isLoading())return;
  if(!target||!["descarga","pesagem"].includes(target.view)){if(!urlState.applying)syncUrl({replace:true});return}
  urlState.pending=null;
  const wasApplying=urlState.applying;urlState.applying=true;
  try{
    if(target.view==="descarga")window.dischargePanel.setRange(target.start,target.end);
    if(target.view==="pesagem")window.dischargePanel.setWeighing(target.years[0],target.months[0]);
  }finally{urlState.applying=wasApplying}
};
window.onProductionReady=()=>{
  const target=urlState.pending;
  if(!window.productionPanel||!window.productionPanel.isLoaded?.()||window.productionPanel.isLoading?.())return;
  if(!target||target.view!=="producao")return;
  urlState.pending=null;
  const wasApplying=urlState.applying;urlState.applying=true;
  try{
    if(target.vessel)window.productionPanel.setSelected(target.vessel);
  }finally{urlState.applying=wasApplying}
  syncUrl({replace:true});
};
window.onPurchasesReady=()=>{
  const target=urlState.pending;
  if(!window.purchasesPanel||!window.purchasesPanel.isLoaded?.())return;
  if(!target||target.view!=="compras")return;
  urlState.pending=null;
  const wasApplying=urlState.applying;urlState.applying=true;
  try{
    window.purchasesPanel.setFilter({
      year:target.years[0]||undefined,
      month:target.months[0]||0,
      category:target.category||"",
      supplier:target.supplier||""
    });
  }finally{urlState.applying=wasApplying}
  syncUrl({replace:true});
};
window.onRoadReady=()=>{
  const target=urlState.pending;
  if(!window.roadPanel||!window.roadPanel.isLoaded?.())return;
  if(!target||target.view!=="rodoviaria"||currentView()!=="rodoviaria")return;
  urlState.pending=null;
  const wasApplying=urlState.applying;urlState.applying=true;
  const def=window.TpsRoad?.defaultDateRange?.()||{start:"",end:""};
  try{
    window.roadPanel.setFilter({
      cargo:target.cargo||"",
      plate:target.plate||"",
      operation:target.operation||"",
      status:target.roadStatus||"",
      start:target.start||def.start,
      end:target.end||def.end,
      sort:target.roadSort||TpsUrlState.DEFAULT_ROAD_SORT
    });
  }finally{urlState.applying=wasApplying}
  syncUrl({replace:true});
};
window.addEventListener("popstate",()=>applyUrl(location.search));

/* Botão "Atualizar dados": pede ao servidor uma nova leitura das planilhas
   e atualiza a visão ativa sem recarregar a página. */
async function reloadOperationsAndIndicators(){
  const jobs=[];
  if(state.access.operations){
    jobs.push(fetch("/api/data",{cache:"no-store"}).then(async r=>{const body=await r.json().catch(()=>({}));if(!r.ok)throw new Error(body.error||"Falha ao ler navios.");return body}).then(loadOperations));
  }
  if(state.access.discharge&&window.dischargePanel?.load){
    jobs.push(window.dischargePanel.load(true));
  }
  await Promise.allSettled(jobs);
  if(state.menu==="indicadores"&&["operacional","ocupacao"].includes(state.indicator)){
    window.sofPanel?.show?.(state.indicator);
    if(state.dataLoaded)renderActiveOverview();
  }
  if(state.menu==="lineup"&&state.dataLoaded)renderLineup();
  renderHomeView();
  renderDataSeal();
  window.alertsPanel?.check?.();
}
function setupRefresh(){
  const button=$("refreshData"),label=button.querySelector("span"),toast=$("exportStatus");
  let timer;
  const announce=(text,ms=0)=>{clearTimeout(timer);toast.textContent=text;toast.hidden=false;if(ms)timer=setTimeout(()=>{toast.hidden=true},ms)};
  button.addEventListener("click",async()=>{
    if(button.disabled)return;
    button.disabled=true;button.classList.add("is-busy");label.textContent="Lendo planilhas…";
    // Nas abas Equipe, Compras e Rodoviária, o botão relê só a fonte da aba e atualiza sem recarregar a página.
    const own={
      equipe:{base:"equipe",name:"a planilha da equipe",panel:window.teamPanel,done:"Planilha da equipe atualizada."},
      compras:{base:"compras",name:"o Controle de RMS",panel:window.purchasesPanel,done:"Controle de RMS atualizado."},
      rodoviaria:{base:"rodoviaria",name:"a programação rodoviária no Geport",panel:window.roadPanel,done:"Programação rodoviária atualizada."}
    }[state.menu];
    const team=Boolean(own);
    const readMsg=state.menu==="rodoviaria"?`Consultando ${own.name}…`:`Lendo ${own.name} no Google…`;
    announce(own?readMsg:"Lendo as planilhas de navios e de indicadores no Google. Isso leva cerca de 20 segundos.");
    try{
      if(state.menu==="rodoviaria"&&window.roadPanel?.isCustomRange?.()){
        await window.roadPanel.reload();
        renderDataSeal();
        announce(own.done,5000);
        return;
      }
      const response=await fetch(own?`/api/refresh?base=${own.base}`:"/api/refresh",{method:"POST",headers:{"Content-Type":"application/json"}});
      const result=await response.json().catch(()=>({}));
      if(result.status==="refreshed"&&team){await own.panel?.reload();renderDataSeal();announce(own.done,5000)}
      else if(result.status==="refreshed"){await reloadOperationsAndIndicators();announce("Dados atualizados.",5000)}
      else if(result.status==="partial"&&team)announce(Object.values(result.results||{})[0]?.error||`Não foi possível ler ${own.name} agora.`,7000);
      else if(result.status==="recent"){const minutes=Math.max(1,Math.ceil((result.retryInMs||0)/60000));announce(`Os dados foram lidos há menos de 5 minutos. Tente de novo em ${minutes} ${minutes===1?"minuto":"minutos"}.`,7000)}
      else if(result.status==="running")announce("Outra atualização já está em andamento. Aguarde alguns segundos e tente novamente.",7000);
      else if(result.status==="partial"){const failed=Object.entries(result.results||{}).filter(([,r])=>!r.ok).map(([kind])=>kind==="operations"?"navios":"indicadores");await reloadOperationsAndIndicators();announce(`Não foi possível ler a planilha de ${failed.join(" e ")}. A outra foi atualizada.`,7000)}
      else announce(result.error||"Não foi possível atualizar agora. Tente novamente em alguns minutos.",7000);
    }catch{announce("Sem conexão com o servidor. Tente novamente.",7000)}
    button.disabled=false;button.classList.remove("is-busy");label.textContent="Atualizar dados";
  });
}

function showDataSource(payload){
  state.dataMeta={origin:payload.origin,lastRecordAt:payload.lastRecordAt,generatedAt:payload.generatedAt,fallbackReason:payload.fallbackReason,changeLog:payload.changeLog,files:payload.files};
  renderDataSeal();
}

/* Painel aberto pelo selo: o que mudou em cada planilha nas últimas leituras.
   O histórico vem pronto do servidor (netlify/lib/changes.mjs), um registro por leitura com alteração. */
const brDateTime=value=>{const date=new Date(value);return Number.isNaN(date.getTime())?"":new Intl.DateTimeFormat("pt-BR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",timeZone:"America/Sao_Paulo"}).format(date).replace(","," às")};
function changesBaseHtml(title,meta,current){
  const tag=current?"<small>tela atual</small>":"";
  if(!meta)return `<section class="changes-base"><h3>${title}${tag}</h3><p class="changes-read">Lendo a planilha…</p></section>`;
  const files=(meta.files||[]).map(file=>`<li>${file.url?`<a href="${escapeHtml(file.url)}" target="_blank" rel="noopener">${escapeHtml(file.name)}</a>`:escapeHtml(file.name)}</li>`).join("");
  const head=`<h3>${title}${tag}</h3>${files?`<ul class="changes-files" aria-label="Arquivos lidos">${files}</ul>`:""}`;
  if(meta.origin==="fallback"){const savedAt=brDateTime(meta.generatedAt);return `<section class="changes-base">${head}<p class="changes-note">A planilha não pôde ser lida agora (${escapeHtml(meta.fallbackReason||"motivo não informado")}). O painel mostra os dados em cache${savedAt?` de ${savedAt}`:""}.</p></section>`}
  const log=Array.isArray(meta.changeLog)?meta.changeLog:[];
  const read=`<p class="changes-read">Última leitura: ${brDateTime(meta.generatedAt)}</p>`;
  if(!log.length)return `<section class="changes-base">${head}${read}<p class="changes-note">Ainda não há alterações registradas. O registro compara cada leitura com a anterior e começa a aparecer aqui a partir da próxima leitura que encontrar diferença.</p></section>`;
  const latestIsNow=log[0].at===meta.generatedAt;
  const note=latestIsNow?"":`<p class="changes-note">A última leitura não encontrou diferença em relação à anterior. Abaixo, as alterações mais recentes encontradas.</p>`;
  const entries=log.map((entry,index)=>`<details class="changes-entry"${index===0?" open":""}><summary>Leitura de ${brDateTime(entry.at)}<span>${entry.total} ${entry.total===1?"alteração":"alterações"}</span></summary>${entry.sections.map(section=>`<div class="changes-section"><h4>${escapeHtml(section.title)} (${section.count})</h4><ul>${section.items.map(item=>`<li>${escapeHtml(item)}</li>`).join("")}</ul>${section.count>section.items.length?`<p class="changes-more">e mais ${section.count-section.items.length}.</p>`:""}</div>`).join("")}</details>`).join("");
  return `<section class="changes-base">${head}${read}${note}${entries}</section>`;
}
function renderChanges(){
  const panel=$("changesPanel");if(!panel||panel.hidden)return;
  const dischargeView=state.menu==="indicadores"&&["descarga","pesagem"].includes(state.indicator);
  const bases=state.menu==="equipe"?[["Planilha da equipe",window.teamPanel?.getMeta(),true]]:state.menu==="compras"?[["Controle de RMS",window.purchasesPanel?.getMeta(),true]]:state.menu==="rodoviaria"?[["Geport Rodoviária",window.roadPanel?.getMeta(),true]]:[["Planilha de navios",state.dataMeta,!dischargeView],["Planilha de indicadores",window.dischargePanel?.getMeta(),dischargeView]];
  if(dischargeView)bases.reverse();
  $("changesBody").innerHTML=bases.map(([title,meta,current])=>changesBaseHtml(title,meta,current)).join("");
}
function setupChanges(){
  const seal=$("updatedAt"),panel=$("changesPanel"),wrap=$("dataSealWrap");
  // A planilha de indicadores só carrega ao abrir Descarga/Pesagem; o painel pede a leitura para mostrar as duas.
  const toggle=open=>{panel.hidden=!open;seal.setAttribute("aria-expanded",String(open));if(open){renderChanges();if(state.access.discharge)window.dischargePanel?.load()}};
  seal.addEventListener("click",()=>toggle(panel.hidden));
  $("changesClose").addEventListener("click",()=>{toggle(false);seal.focus()});
  document.addEventListener("click",event=>{if(!panel.hidden&&!wrap.contains(event.target))toggle(false)});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!panel.hidden){toggle(false);seal.focus()}});
}

/* Selo do cabeçalho: mostra até quando vão os dados da base da tela aberta.
   Descarga e Pesagem usam a planilha de indicadores; o resto, a de navios. Produção tem planilhas próprias. */
function renderDataSeal(){
  const seal=$("updatedAt");if(!seal)return;
  const dischargeView=state.menu==="indicadores"&&["descarga","pesagem"].includes(state.indicator);
  const wrap=$("dataSealWrap");
  $("refreshData").hidden=state.menu==="acessos"||(state.menu!=="equipe"&&state.menu!=="compras"&&state.menu!=="rodoviaria"&&!state.access.refresh);
  if(state.menu==="producao"||state.menu==="acessos"){wrap.hidden=true;$("changesPanel").hidden=true;seal.setAttribute("aria-expanded","false");return}
  wrap.hidden=false;
  renderChanges();
  if(state.menu==="compras"){
    const meta=window.purchasesPanel?.getMeta();
    if(!meta){seal.dataset.level="loading";seal.textContent="Lendo o Controle de RMS…";seal.title="";return}
    if(meta.origin==="fallback"){const savedAt=brDateTime(meta.generatedAt);seal.dataset.level="critical";seal.textContent=`Controle de RMS · dados em cache${savedAt?` (${savedAt})`:""}`;seal.title=`Não foi possível ler o Controle de RMS no Google agora (${meta.fallbackReason||"motivo não informado"}). Exibindo dados em cache.`;return}
    seal.dataset.level="ok";seal.textContent=`Controle de RMS · lido em ${brDateTime(meta.generatedAt)}`;
    seal.title="Horário em que o painel leu o Controle de RMS (a cada 6 horas ou pelo botão Atualizar dados).";
    return;
  }
  if(state.menu==="equipe"){
    const meta=window.teamPanel?.getMeta();
    if(!meta){seal.dataset.level="loading";seal.textContent="Lendo a planilha da equipe…";seal.title="";return}
    if(meta.origin==="fallback"){const savedAt=brDateTime(meta.generatedAt);seal.dataset.level="critical";seal.textContent=`Planilha da equipe · dados em cache${savedAt?` (${savedAt})`:""}`;seal.title=`Não foi possível ler a planilha da equipe no Google agora (${meta.fallbackReason||"motivo não informado"}). Exibindo dados em cache.`;return}
    seal.dataset.level="ok";seal.textContent=`Planilha da equipe · lida em ${brDateTime(meta.generatedAt)}`;
    seal.title="Horário em que o painel leu a planilha da equipe (1 vez por dia ou pelo botão Atualizar dados). Clique para ver o que mudou.";
    return;
  }
  if(state.menu==="rodoviaria"){
    const meta=window.roadPanel?.getMeta();
    if(!meta){seal.dataset.level="loading";seal.textContent="Consultando o Geport…";seal.title="";return}
    if(meta.origin==="fallback"){const savedAt=brDateTime(meta.generatedAt);seal.dataset.level="critical";seal.textContent=`Rodoviária · dados em cache${savedAt?` (${savedAt})`:""}`;seal.title=`Não foi possível consultar o Geport agora (${meta.fallbackReason||"motivo não informado"}). Exibindo dados em cache.`;return}
    seal.dataset.level="ok";seal.textContent=`Rodoviária · lida em ${brDateTime(meta.generatedAt)}`;
    seal.title="Horário da última consulta à API do Geport (cache de 15 minutos ou pelo botão Atualizar dados).";
    return;
  }
  const homeUsesDischarge=state.menu==="inicio"&&!state.access.operations&&state.access.discharge;
  if(state.menu==="inicio"&&!state.access.operations&&!state.access.discharge){
    wrap.hidden=true;$("changesPanel").hidden=true;seal.setAttribute("aria-expanded","false");return;
  }
  const meta=(dischargeView||homeUsesDischarge)?window.dischargePanel?.getMeta():state.dataMeta;
  const base=(dischargeView||homeUsesDischarge)?"planilha de indicadores":"planilha de navios";
  if(!meta){seal.dataset.level="loading";seal.textContent=(dischargeView||homeUsesDischarge)?"Lendo a planilha de indicadores…":"Lendo a planilha de navios…";seal.title="";return}
  const status=TpsMetrics.freshness(meta,new Date());
  seal.dataset.level=status.level;
  seal.textContent=status.text;
  seal.title=status.level==="critical"
    ?`Não foi possível ler a ${base} no Google agora (${meta.fallbackReason||"motivo não informado"}). Recarregue em alguns minutos.`
    :status.level==="warning"
      ?`O último registro da ${base} tem ${status.ageDays} dias. Confira se a planilha está sendo atualizada.`
      :`Último registro da ${base} e horário em que o painel leu a planilha. Clique para ver o que mudou.`;
}
window.renderDataSeal=renderDataSeal;
/* Texto "Dados até…" da base usada por uma tela, para o cabeçalho da exportação. */
window.getExportDataNote=sectionId=>{
  if(sectionId==="producao")return "";
  const meta=["descarga","pesagem"].includes(sectionId)?window.dischargePanel?.getMeta():state.dataMeta;
  return meta?TpsMetrics.freshness(meta,new Date()).text:"";
};

async function setupChangelog(){
  const badge=$("versionBadge"),modal=$("changelogModal"),body=$("changelogBody"),close=$("changelogClose");
  if(!badge||!modal||!body)return;
  const setOpen=open=>{
    modal.hidden=!open;
    document.body.style.overflow=open?"hidden":"";
    if(open)close?.focus();
  };
  close?.addEventListener("click",()=>{setOpen(false);badge.focus()});
  modal.addEventListener("click",event=>{if(event.target===modal){setOpen(false);badge.focus()}});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!modal.hidden){setOpen(false);badge.focus()}});
  try{
    const response=await fetch("/changelog.json",{cache:"no-store"});
    if(!response.ok)return;
    const payload=await response.json();
    const releases=Array.isArray(payload?.releases)?payload.releases:[];
    const current=payload?.version||releases[0]?.version;
    if(!current)return;
    badge.textContent=current;
    badge.hidden=false;
    body.innerHTML=releases.map((release,index)=>`<article class="changelog-entry${index===0?" is-latest":""}">
      <div class="changelog-entry-head"><strong>${escapeHtml(release.version)}</strong><span>${escapeHtml(release.date||"")}</span></div>
      ${release.title?`<h3>${escapeHtml(release.title)}</h3>`:""}
      <ul>${(release.notes||[]).map(note=>`<li>${escapeHtml(note)}</li>`).join("")}</ul>
    </article>`).join("")||'<p class="empty">Nenhuma nota registrada.</p>';
    badge.addEventListener("click",()=>setOpen(true));
  }catch{ /* sem changelog: mantém badge oculto */ }
}

function registerServiceWorker(){
  if(!("serviceWorker" in navigator))return;
  const isLocal=["localhost","127.0.0.1"].includes(location.hostname);
  if(location.protocol!=="https:"&&!isLocal)return;
  const hadController=Boolean(navigator.serviceWorker.controller);
  let reloaded=false;
  navigator.serviceWorker.addEventListener("controllerchange",()=>{
    if(!hadController||reloaded)return;
    reloaded=true;
    location.reload();
  });
  navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"}).catch(()=>{ /* SW opcional */ });
}

const normalizeSearch=value=>String(value??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
function setupHomeView(){
  const root=$("inicio");
  if(!root)return;
  root.addEventListener("click",async event=>{
    const lineupBtn=event.target.closest("[data-home-lineup-id]");
    if(lineupBtn){
      if(!canView("lineup"))return;
      const rows=lineupDisplayRows(new Date());
      const display=rows.find(item=>item.row.id===lineupBtn.dataset.homeLineupId);
      state.menu="lineup";state.lineupView="planejamento";
      activateNavigation();
      if(display)openLineupDetail(display);
      syncUrl({replace:false});
      return;
    }
    const navBtn=event.target.closest("[data-home-nav]");
    if(!navBtn)return;
    const target=navBtn.dataset.homeNav;
    const vessel=navBtn.dataset.homeVessel||"";
    if(!canView(target))return;
    applyUrl(vessel&&target==="producao"?`?aba=producao&navio=${encodeURIComponent(vessel)}`:`?aba=${target}`);
    syncUrl({replace:false});
    if(target==="producao"&&vessel&&window.productionPanel){
      await window.productionPanel.load();
      window.productionPanel.setSelected(vessel);
    }
  });
}
function renderHomeView(){
  const grid=$("homeGrid"),quickLinks=$("homeQuickLinks");
  if(!grid||currentView()!=="inicio")return;
  if(quickLinks){
    const links=[
      ["lineup","Lineup →"],
      ["producao","Produção →"],
      ["rodoviaria","Rodoviária →"],
      ["operacional","Indicadores →"],
      ["compras","Compras →"],
      ["equipe","Equipe →"]
    ].filter(([view])=>canView(view));
    quickLinks.innerHTML=links.map(([view,label])=>`<button type="button" class="home-quick-btn" data-home-nav="${view}">${label}</button>`).join("");
  }

  const cards=[];
  const now=new Date();
  const nowMs=now.getTime();
  const lineupRows=state.dataLoaded?lineupDisplayRows(now):[];

  if(canView("producao")||canView("lineup")){
    const prodList=window.productionPanel?.isLoaded?.()?Object.values(window.productionPanel.getData()||{}):[];
    const vesselEntries=[];
    if(state.dataLoaded&&state.activeRecords.length){
      state.activeRecords.forEach(ov=>{
        const key=vesselKey(ov.vessel);
        const prodMatch=prodList.find(item=>vesselKey(item.vessel)===key)||null;
        const gusa=matchingActiveRecord(ov,state.gusaActiveRecords);
        const lineup=matchingLineupRecord(ov.vessel);
        const lineupDisplay=lineupRows.find(item=>item.row.vessel&&vesselKey(item.row.vessel)===key)||null;
        const fc=activeForecast(ov,gusa,lineup);
        const pct=prodMatch?(prodMatch.planned>0?Math.max(0,prodMatch.produced/prodMatch.planned*100):null):(fc.planned>0&&fc.produced!==null?Math.max(0,fc.produced/fc.planned*100):null);
        const etaDate=prodMatch?prodMatch.eta:fc.etaDate;
        const etaText=prodMatch?(etaDate?fmtDateTime.format(etaDate):"ETA indisponível"):(fc.remaining===0?"Previsto atingido":etaDate?fmtDateTime.format(etaDate):"ETA em apuração");
        const tideRef=etaDate||((prodMatch?pct!==null&&pct>=100:fc.remaining===0)?now:null);
        vesselEntries.push({
          name:prodMatch?.vessel||ov.vessel,
          cargo:prodMatch?.cargo||ov.cargo||lineup?.cargo||"Carga",
          berth:ov.berth||lineup?.berth||"Berço não informado",
          pct,
          etaText,
          tideText:tideRef?tideDetail(tideRef):"Aguardando previsão",
          targetView:canView("producao")?"producao":(lineupDisplay&&canView("lineup")?"lineup-detail":(canView("lineup")?"lineup":"operacional")),
          vesselParam:prodMatch?.vessel||ov.vessel,
          lineupId:lineupDisplay?.row?.id||""
        });
      });
    }else if(!state.dataLoaded&&prodList.length&&canView("producao")){
      const recent=prodList.slice().sort((a,b)=>(b.start?.getTime()||0)-(a.start?.getTime()||0))[0];
      if(recent){
        const pct=recent.planned>0?Math.max(0,recent.produced/recent.planned*100):null;
        const etaText=recent.eta?fmtDateTime.format(recent.eta):"ETA indisponível";
        const tideRef=recent.eta||(pct!==null&&pct>=100?now:null);
        vesselEntries.push({
          name:recent.vessel,
          cargo:recent.cargo||"Carga",
          berth:"Produção",
          pct,
          etaText,
          tideText:tideRef?tideDetail(tideRef):"Aguardando previsão",
          targetView:"producao",
          vesselParam:recent.vessel,
          lineupId:""
        });
      }
    }

    let vesselsBody="";
    if(!state.dataLoaded&&state.access.operations&&!vesselEntries.length){
      vesselsBody=state.operationsError
        ?`<p class="home-empty">Não foi possível ler os navios agora (${escapeHtml(state.operationsError)}).</p>`
        :'<p class="home-empty">Lendo os navios em operação…</p>';
    }else if(!vesselEntries.length){
      vesselsBody='<p class="home-empty">Nenhum navio operando no berço neste momento.</p>';
    }else{
      vesselsBody=`<div class="home-vessels">${vesselEntries.map(entry=>{
        const attrs=entry.targetView==="lineup-detail"&&entry.lineupId
          ?`data-home-lineup-id="${escapeHtml(entry.lineupId)}"`
          :`data-home-nav="${escapeHtml(entry.targetView==="lineup-detail"?"lineup":entry.targetView)}" data-home-vessel="${escapeHtml(entry.vesselParam)}"`;
        return `<button type="button" class="home-vessel" ${attrs}>
          <div class="home-vessel-top">
            <span class="home-vessel-title"><span class="home-vessel-name">${escapeHtml(entry.name)}</span><span class="home-tag">${escapeHtml(entry.cargo)}</span></span>
            ${entry.pct!==null?`<span class="home-vessel-pct">${fmtOne.format(entry.pct)}% concluído</span>`:`<span class="home-tag">Em operação</span>`}
          </div>
          ${entry.pct!==null?`<div class="home-bar"><span style="width:${Math.min(100,entry.pct)}%"></span></div>`:""}
          <div class="home-meta-row">
            <span><strong>ETA término:</strong> ${escapeHtml(entry.etaText)}</span>
            <span><strong>Berço:</strong> ${escapeHtml(entry.berth)}</span>
            <span><strong>Próx. preamar:</strong> ${escapeHtml(entry.tideText)}</span>
          </div>
        </button>`;
      }).join("")}</div>`;
    }
    const navTarget=canView("producao")?"producao":"lineup";
    const navLabel=canView("producao")?"Produção →":"Lineup →";
    cards.push(`<section class="home-card">
      <div class="home-card-head">
        <h3>Navios operando agora</h3>
        <div class="home-card-head-actions">
          <span class="home-tag ${vesselEntries.length?"is-accent":""}">${vesselEntries.length} ${vesselEntries.length===1?"ativo":"ativos"}</span>
          <button type="button" class="home-card-link" data-home-nav="${navTarget}">${navLabel}</button>
        </div>
      </div>
      ${vesselsBody}
    </section>`);
  }

  if(canView("descarga")){
    const summary=window.dischargePanel?.getForecastSummary?.();
    let tag="Indicadores",tagClass="",body=`<div class="home-big-num">Descarga do mês</div><p class="home-sub-num">Carregamento sob demanda ao abrir a aba.</p><div class="home-meta-row"><span>Clique para abrir realizado vs. meta e ritmo diário →</span></div>`;
    if(summary){
      const {monthName,forecast}=summary;
      if(forecast){
        const goal=forecast.plan||forecast.challenge;
        const pct=goal?Math.max(0,goal.share*100):null;
        tag=goal?(goal.reached?"Meta atingida":goal.onTrack?"No ritmo":`${fmtInt.format(pct)}% da meta`):monthName;
        tagClass=goal?(goal.onTrack||goal.reached?"is-ok":"is-warn"):"";
        const barClass=goal&&(goal.onTrack||goal.reached)?"is-dark":"";
        const needed=goal?(goal.neededPerDay>0?`${fmtInt.format(goal.neededPerDay)} t/dia`:"meta no ritmo"):"—";
        body=`<div class="home-big-num">${fmtInt.format(forecast.realized)} t</div>
          <div class="home-sub-num">${goal?`Meta do mês: <strong>${fmtInt.format(goal.value)} t</strong> (${fmtOne.format(pct)}% atingido)`:`Ritmo em ${escapeHtml(monthName)}: <strong>${fmtInt.format(forecast.pace)} t/dia</strong>`}</div>
          ${pct!==null?`<div class="home-bar ${barClass}"><span style="width:${Math.min(100,pct)}%"></span></div>`:""}
          <div class="home-meta-row">
            <span><strong>Projeção:</strong> ${fmtInt.format(forecast.projection)} t</span>
            <span><strong>Necessário:</strong> ${escapeHtml(needed)}</span>
            <span>Até ${forecast.lastDate.slice(8,10)}/${forecast.lastDate.slice(5,7)} (${forecast.remaining} ${forecast.remaining===1?"dia rest.":"dias rest."})</span>
          </div>`;
      }else{
        tag=monthName;
        body=`<div class="home-big-num">Sem descarga no mês</div><p class="home-sub-num">Ainda sem registros finalizados em ${escapeHtml(monthName)}.</p><div class="home-meta-row"><span>Clique para consultar o histórico →</span></div>`;
      }
    }
    cards.push(`<button type="button" class="home-card home-card-button" data-home-nav="descarga">
      <div class="home-card-head"><h3>Ritmo do mês (Descarga)</h3><span class="home-tag ${tagClass}">${escapeHtml(tag)}</span></div>
      ${body}
    </button>`);
  }

  if(canView("equipe-servico")){
    const shiftInfo=window.teamPanel?.getShiftSummary?.()||(()=>{
      const T=window.TpsTeam;
      if(!T)return null;
      const shift=T.currentShift();
      const rotation=T.rotation(shift.date);
      return {loaded:false,shift,rotation,teamCode:rotation?(shift.kind==="D"?rotation.day:rotation.night):null,hours:shift.kind==="D"?"07h–19h":"19h–07h",assistants:[],presentCount:0,absentCount:0,coveredCount:0,uncoveredCount:0};
    })();
    let tag="Escala",body='<p class="home-empty">Clique para abrir a escala do turno.</p>';
    if(shiftInfo){
      const shiftWord=shiftInfo.shift.kind==="D"?"Turno Diurno":"Turno Noturno";
      const teamLabel=shiftInfo.teamCode?`Equipe ${shiftInfo.teamCode}`:"Escala";
      tag=shiftInfo.teamCode?teamLabel:"Turno";
      const pill=`<span class="home-shift-pill">${escapeHtml(shiftWord)} · ${escapeHtml(teamLabel)} (${escapeHtml(shiftInfo.hours||"")})</span>`;
      if(shiftInfo.loaded){
        const names=shiftInfo.assistants.map(p=>p.name);
        const absNote=shiftInfo.absentCount===0?"nenhuma":(shiftInfo.uncoveredCount?`${shiftInfo.uncoveredCount} sem cobertura`:"com cobertura");
        body=`<div class="home-shift-box">${pill}
          <div class="home-metric">Assistente${names.length>1?"s":""} escalado${names.length>1?"s":""}: <strong>${names.length?escapeHtml(names.join(", ")):"Sem assistente listado"}</strong></div>
          <div class="home-meta-row">
            <span><strong>Presentes na escala:</strong> ${fmtInt.format(shiftInfo.presentCount)} colaboradores</span>
            <span><strong>Ausências hoje:</strong> ${fmtInt.format(shiftInfo.absentCount)} (${escapeHtml(absNote)})</span>
          </div>
        </div>`;
      }else{
        body=`<div class="home-shift-box">${pill}
          <div class="home-metric">${shiftInfo.rotation?`Escala 2x2: <strong>${shiftInfo.rotation.dayOfBlock}º dia do plantão</strong>`:"Plantão em andamento"}</div>
          <div class="home-meta-row"><span>Clique para carregar os assistentes escalados e coberturas →</span></div>
        </div>`;
      }
    }
    cards.push(`<button type="button" class="home-card home-card-button" data-home-nav="equipe-servico">
      <div class="home-card-head"><h3>Plantão atual</h3><span class="home-tag">${escapeHtml(tag)}</span></div>
      ${body}
    </button>`);
  }

  if(canView("lineup")||canView("indicadores")||canView("compras")||canView("equipe")){
    const alerts=window.alertsPanel?.getAlerts?.()||[];
    const checkedAt=window.alertsPanel?.getCheckedAt?.();
    const visibleAlerts=alerts.slice(0,3);
    const alertsHtml=visibleAlerts.length
      ?`<div class="home-alerts-list">${visibleAlerts.map(alert=>`<button type="button" class="home-alert-item is-${escapeHtml(alert.level||"info")}" data-home-nav="${escapeHtml(alert.view||"operacional")}"><strong>${escapeHtml(alert.title)}</strong><span>${escapeHtml(alert.detail)}</span></button>`).join("")}</div>${alerts.length>3?`<p class="home-alerts-more">+ ${alerts.length-3} alerta(s) no sino do cabeçalho</p>`:""}`
      :`<p class="home-empty">${checkedAt?"Nenhum alerta ativo no momento.":"Conferindo alertas do painel…"}</p>`;
    const upcoming=canView("lineup")&&state.dataLoaded
      ?lineupRows.filter(item=>!item.active&&item.end&&item.end.getTime()>nowMs).sort((a,b)=>(a.start?.getTime()||0)-(b.start?.getTime()||0)).slice(0,3)
      :[];
    const nextHtml=canView("lineup")
      ?`<div class="home-lineup-next"><strong>Próximos no Lineup:</strong>${upcoming.length?`<div class="home-lineup-items">${upcoming.map(item=>`<button type="button" class="home-lineup-item" data-home-lineup-id="${escapeHtml(item.row.id)}">${escapeHtml(item.row.vessel)} · ${item.start?escapeHtml(fmtDateTime.format(item.start)):"Previsto"}${item.row.cargo?` · ${escapeHtml(item.row.cargo)}`:""}</button>`).join("")}</div>`:' <span class="home-empty">sem navios previstos na janela atual.</span>'}</div>`
      :"";
    cards.push(`<section class="home-card">
      <div class="home-card-head">
        <h3>Atenção agora</h3>
        <span class="home-tag ${alerts.length?"is-accent":""}">${alerts.length} ${alerts.length===1?"alerta":"alertas"}</span>
      </div>
      ${alertsHtml}
      ${nextHtml}
    </section>`);
  }

  grid.innerHTML=cards.join("");
}
window.refreshExecutiveSummary=renderHomeView;

function setupGlobalSearch(){
  const modal=$("globalSearchModal"),button=$("globalSearchButton"),input=$("globalSearchInput"),resultsBox=$("globalSearchResults"),statusBox=$("globalSearchStatus"),closeBtn=$("globalSearchClose");
  if(!modal||!button||!input||!resultsBox)return;
  let activeIndex=-1,flatItems=[],lastFocus=null,prefetchStarted=false;

  const isTypingTarget=target=>{
    if(!target)return false;
    const tag=target.tagName;
    return tag==="INPUT"||tag==="TEXTAREA"||tag==="SELECT"||target.isContentEditable;
  };

  const buildGroups=query=>{
    const q=normalizeSearch(query);
    const groups=[];

    const vesselSeen=new Set();
    const vesselItems=[];
    if(canView("producao")&&window.productionPanel?.isLoaded?.()){
      const prod=window.productionPanel.getData()||{};
      Object.entries(prod).sort((a,b)=>(b[1].start?.getTime()||0)-(a[1].start?.getTime()||0)).forEach(([key,item])=>{
        const name=item.vessel||key;
        const hay=normalizeSearch(`${name} ${item.cargo||""}`);
        if(!q||hay.includes(q)){
          vesselSeen.add(`prod:${vesselKey(name)}`);
          vesselItems.push({kind:"producao",key,title:name,subtitle:`${item.cargo||"Carga"} · ${fmtOne.format(item.produced||0)} t produzidas`,badge:"Produção"});
        }
      });
    }
    if(canView("lineup")&&state.dataLoaded){
      const rows=lineupDisplayRows(new Date());
      rows.forEach(display=>{
        const row=display.row;
        const hay=normalizeSearch(`${row.vessel} ${row.cargo||""} ${row.berth||""} ${row.client||""}`);
        if(!q||hay.includes(q)){
          const dedup=`lineup:${row.id}`;
          if(!vesselSeen.has(dedup)){
            vesselSeen.add(dedup);
            vesselItems.push({kind:"lineup",display,title:row.vessel,subtitle:`${row.berth||"Berço"} · ${display.active?"Atracado agora":(row.plannedBerthStart?`ETA ${fmtDate.format(parseDate(row.plannedBerthStart))}`:"Planejado")}`,badge:"Lineup"});
          }
        }
      });
    }
    if(vesselItems.length)groups.push({label:"Navios (Produção e Lineup)",items:vesselItems.slice(0,q?8:4)});

    if(canView("rodoviaria")&&window.roadPanel?.isLoaded?.()){
      const records=window.roadPanel.getData()?.records||[];
      const sortFn=window.TpsRoad?.sortRecords||(list=>list);
      const normPlate=window.TpsRoad?.normalizePlate||(v=>String(v||"").toUpperCase().replace(/[^A-Z0-9]/g,""));
      const cleanQuery=normPlate(query);
      const matches=sortFn(records,"eta-asc").filter(item=>{
        if(!q)return true;
        const hay=normalizeSearch(`${item.plate||""} ${item.trailer||""} ${item.code||""} ${item.cargo||""} ${item.operation||""} ${item.status||""} ${item.carrier||""} ${item.origin||""} ${item.destination||""}`);
        const plateMatch=cleanQuery.length>=2&&(normPlate(item.plate).includes(cleanQuery)||normPlate(item.trailer).includes(cleanQuery)||normPlate(item.code).includes(cleanQuery));
        return hay.includes(q)||plateMatch;
      }).slice(0,q?7:3);
      if(matches.length){
        groups.push({
          label:"Rodoviária (Geport)",
          items:matches.map(item=>{
            const etaDate=item.eta?new Date(item.eta):null;
            const etaText=etaDate&&!Number.isNaN(etaDate.getTime())?` · ETA ${fmtDateTime.format(etaDate)}`:"";
            return {
              kind:"rodoviaria-item",
              plate:item.plate||item.code||"",
              cargo:item.plate||item.code?"":(item.cargo||""),
              title:`${item.plate||item.code||"Sem placa"} · ${item.cargo||"Carga"}`,
              subtitle:`${item.operation||"Operação"} · ${item.status||"—"}${etaText}`,
              badge:"Rodoviária"
            };
          })
        });
      }
    }

    if(canView("compras")&&window.purchasesPanel?.isLoaded?.()){
      const records=window.purchasesPanel.getData()?.records||[];
      const purchaseItems=[];
      const suppliers=new Map();
      records.forEach(r=>{
        if(r.supplier){
          const prev=suppliers.get(r.supplier)||{supplier:r.supplier,count:0,value:0};
          prev.count++;prev.value+=r.amount||0;
          suppliers.set(r.supplier,prev);
        }
      });
      [...suppliers.values()].sort((a,b)=>b.value-a.value).filter(s=>!q||normalizeSearch(s.supplier).includes(q)).slice(0,q?4:2).forEach(s=>{
        purchaseItems.push({kind:"compras-supplier",supplier:s.supplier,title:s.supplier,subtitle:`${s.count} ${s.count===1?"RMS":"RMS"} no histórico`,badge:"Fornecedor"});
      });
      if(q){
        records.filter(r=>normalizeSearch(`${r.rms||""} ${r.product||""} ${r.supplier||""}`).includes(q)).slice(0,5).forEach(r=>{
          purchaseItems.push({kind:"compras-rms",rms:r.rms||r.product,title:`RMS ${r.rms||"—"} · ${r.product||"Item"}`,subtitle:`${r.supplier||"Sem fornecedor"} · ${r.status||""}`,badge:"RMS"});
        });
      }
      if(purchaseItems.length)groups.push({label:"RMS / Fornecedores (Compras)",items:purchaseItems});
    }

    if(canView("equipe")&&window.teamPanel?.isLoaded?.()){
      const people=window.teamPanel.getPeople()||[];
      const matches=people.filter(p=>!q||normalizeSearch(`${p.name} ${p.id} ${p.role||""} ${p.team||""}`).includes(q)).slice(0,q?7:3);
      if(matches.length){
        groups.push({
          label:"Colaboradores (Equipe)",
          items:matches.map(p=>({kind:"equipe-person",id:p.id,title:p.name,subtitle:`${p.role||"Sem função"} · Equipe ${p.team||"—"} · Mat. ${p.id}`,badge:"Equipe"}))
        });
      }
    }
    return groups;
  };

  const updateActiveItem=()=>{
    resultsBox.querySelectorAll("[data-search-index]").forEach(node=>{
      const current=Number(node.dataset.searchIndex)===activeIndex;
      node.classList.toggle("is-active",current);
      node.setAttribute("aria-selected",String(current));
      if(current)node.scrollIntoView({block:"nearest"});
    });
  };

  const renderResults=()=>{
    const loadingList=[];
    if(canView("producao")&&!window.productionPanel?.isLoaded?.())loadingList.push("Produção");
    if(canView("rodoviaria")&&!window.roadPanel?.isLoaded?.())loadingList.push("Rodoviária");
    if(canView("compras")&&!window.purchasesPanel?.isLoaded?.())loadingList.push("Compras");
    if(canView("equipe")&&!window.teamPanel?.isLoaded?.())loadingList.push("Equipe");
    if(statusBox){
      statusBox.textContent=loadingList.length?`Carregando em segundo plano: ${loadingList.join(", ")}…`:"";
    }
    const groups=buildGroups(input.value);
    flatItems=[];
    if(!groups.length){
      activeIndex=-1;
      resultsBox.innerHTML=`<div class="search-empty">${input.value.trim()?"Nenhum resultado encontrado em Navios, Rodoviária, Compras ou Equipe.":"Digite para buscar navios (Produção e Lineup), placas rodoviárias, RMS, fornecedores ou colaboradores."}</div>`;
      return;
    }
    resultsBox.innerHTML=groups.map(group=>{
      const rows=group.items.map(item=>{
        const idx=flatItems.length;
        flatItems.push(item);
        return `<button type="button" class="search-item" role="option" data-search-index="${idx}" aria-selected="false"><span class="search-item-main"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.subtitle)}</small></span><span class="search-item-badge">${escapeHtml(item.badge)}</span></button>`;
      }).join("");
      return `<div><p class="search-group-title">${escapeHtml(group.label)}</p>${rows}</div>`;
    }).join("");
    activeIndex=0;
    updateActiveItem();
  };

  const warmSearchData=()=>{
    if(prefetchStarted)return;
    prefetchStarted=true;
    const tasks=[];
    if(canView("producao")&&window.productionPanel&&!window.productionPanel.isLoaded?.())tasks.push(window.productionPanel.load());
    if(canView("rodoviaria")&&window.roadPanel&&!window.roadPanel.isLoaded?.())tasks.push(window.roadPanel.load());
    if(canView("compras")&&window.purchasesPanel&&!window.purchasesPanel.isLoaded?.())tasks.push(window.purchasesPanel.load());
    if(canView("equipe")&&window.teamPanel&&!window.teamPanel.isLoaded?.())tasks.push(window.teamPanel.load());
    tasks.forEach(promise=>Promise.resolve(promise).catch(()=>null).finally(()=>{if(!modal.hidden)renderResults()}));
  };

  const setOpen=open=>{
    modal.hidden=!open;
    document.body.style.overflow=open?"hidden":"";
    if(open){
      lastFocus=document.activeElement;
      warmSearchData();
      renderResults();
      input.focus();
      input.select();
    }else if(lastFocus&&typeof lastFocus.focus==="function"){
      lastFocus.focus({preventScroll:true});
    }
  };

  const selectResult=async item=>{
    if(!item)return;
    setOpen(false);
    if(item.kind==="producao"){
      if(!canView("producao"))return;
      state.menu="producao";
      activateNavigation();
      await window.productionPanel?.load?.();
      window.productionPanel?.setSelected?.(item.key);
      syncUrl({replace:true});
    }else if(item.kind==="lineup"){
      if(!canView("lineup"))return;
      state.menu="lineup";state.lineupView="planejamento";
      activateNavigation();
      openLineupDetail(item.display);
      syncUrl({replace:true});
    }else if(item.kind==="rodoviaria-item"){
      if(!canView("rodoviaria"))return;
      state.menu="rodoviaria";
      activateNavigation();
      await window.roadPanel?.load?.();
      window.roadPanel?.setFilter?.({cargo:item.cargo||"",plate:item.plate||"",operation:"",status:"",start:"",end:""});
      syncUrl({replace:true});
      $("roadPlate")?.focus({preventScroll:true});
    }else if(item.kind==="compras-supplier"){
      if(!canView("compras"))return;
      state.menu="compras";
      activateNavigation();
      await window.purchasesPanel?.load?.();
      window.purchasesPanel?.setFilter?.({supplier:item.supplier,search:""});
      syncUrl({replace:true});
    }else if(item.kind==="compras-rms"){
      if(!canView("compras"))return;
      state.menu="compras";
      activateNavigation();
      await window.purchasesPanel?.load?.();
      window.purchasesPanel?.setFilter?.({search:item.rms});
      syncUrl({replace:true});
      $("purchasesSearch")?.focus({preventScroll:true});
    }else if(item.kind==="equipe-person"){
      if(!canView("equipe-pessoas"))return;
      state.menu="equipe";state.teamView="pessoas";
      activateNavigation();
      await window.teamPanel?.load?.();
      window.teamPanel?.openPerson?.(item.id);
      syncUrl({replace:true});
    }
  };

  button.addEventListener("click",()=>setOpen(true));
  closeBtn?.addEventListener("click",()=>setOpen(false));
  modal.addEventListener("click",event=>{if(event.target===modal)setOpen(false)});
  input.addEventListener("input",renderResults);
  resultsBox.addEventListener("click",event=>{
    const itemNode=event.target.closest("[data-search-index]");
    if(!itemNode)return;
    selectResult(flatItems[Number(itemNode.dataset.searchIndex)]);
  });
  input.addEventListener("keydown",event=>{
    if(event.key==="ArrowDown"){
      if(!flatItems.length)return;
      event.preventDefault();
      activeIndex=(activeIndex+1)%flatItems.length;
      updateActiveItem();
    }else if(event.key==="ArrowUp"){
      if(!flatItems.length)return;
      event.preventDefault();
      activeIndex=(activeIndex-1+flatItems.length)%flatItems.length;
      updateActiveItem();
    }else if(event.key==="Enter"&&activeIndex>=0&&flatItems[activeIndex]){
      event.preventDefault();
      selectResult(flatItems[activeIndex]);
    }else if(event.key==="Escape"){
      event.preventDefault();
      setOpen(false);
    }
  });
  document.addEventListener("keydown",event=>{
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&event.key.toLowerCase()==="k"){
      if(isTypingTarget(event.target)&&modal.hidden)return;
      event.preventDefault();
      setOpen(modal.hidden);
    }else if(event.key==="Escape"&&!modal.hidden){
      event.preventDefault();
      setOpen(false);
    }
  });
}

/* Abertura: espera o login (auth.js) e mostra só as telas liberadas para a pessoa.
   A planilha de navios é lida em paralelo: Descarga, Produção, Equipe e Acessos abrem sem esperar por ela. */
async function init(){
  setupChangelog();
  registerServiceWorker();
  const {can}=await window.TpsAuth.ready;
  state.access=can;applyAccess();
  if(!TpsUrlState.VIEWS.some(canView)){showNoAccess();return}
  setupHomeView();setupGlobalSearch();
  const operations=can.operations?fetch("/api/data").then(async response=>{const body=await response.json().catch(()=>({}));if(!response.ok)return{__error:new Error(body.error||"Não foi possível carregar a base operacional.")};return{payload:body}},error=>({__error:error})):null;
  if(can.discharge)window.dischargePanel?.setup();
  urlState.applying=true;setupNavigation();
  if(can.lineup)await setupTides();
  setupRefresh();setupChanges();
  if(operations)$("lineupGantt").innerHTML='<div class="empty">Lendo a planilha de navios…</div>';
  $("monthlyChart").addEventListener("mousemove",handleChartMove);$("monthlyChart").addEventListener("mouseleave",()=>$("chartTooltip").style.opacity=0);$("monthlyChart").addEventListener("click",handleChartClick);$("closeDrawer").addEventListener("click",closeDrawer);$("drawerBackdrop").addEventListener("click",closeDrawer);document.addEventListener("keydown",e=>{if(e.key==="Escape")closeDrawer()});window.addEventListener("resize",()=>{clearTimeout(window.__resize);window.__resize=setTimeout(()=>{if(state.dataLoaded)render()},120)});
  state.ready=true;urlState.applying=false;applyUrl(location.search);
  const showOperationsError=error=>{
    state.operationsError=error?.message||"Erro de leitura";
    renderHomeView();
    const seal=$("updatedAt");if(seal){seal.dataset.level="critical";seal.textContent="Planilha de navios indisponível";seal.title=error.message;}
    const message=`<div class="empty"><strong>Não foi possível ler a planilha de navios.</strong><p>${escapeHtml(error.message)} Recarregue a página em alguns minutos.</p></div>`;
    $("lineupGantt").innerHTML=message;$("generalTitle").insertAdjacentHTML("afterend",message);
  };
  if(operations)operations.then(({payload,__error})=>{if(__error)showOperationsError(__error);else loadOperations(payload);}).catch(showOperationsError);
}
/** Planilha de navios chegou: monta filtros, lineup e indicadores e reaplica a visão da URL (anos e meses). */
function loadOperations(payload){
  state.operationsError="";
  state.records=payload.records;state.activeRecords=payload.activeRecords||[];state.gusaActiveRecords=payload.gusaActiveRecords||[];state.lineupRecords=payload.lineupRecords||[];state.lineupWarning=payload.lineupWarning||"";state.dataUpdatedAt=payload.generatedAt||null;
  const today=new Date();
  const completedGusa=(payload.gusaRecords||[]).filter(r=>parseDate(r.departure)<=today);
  const gusaYears=[...new Set([...completedGusa,...state.gusaActiveRecords].map(r=>r.year).filter(Number.isInteger))].sort((a,b)=>a-b);
  const currentYear=today.getFullYear();
  state.gusaYear=gusaYears.includes(currentYear)?currentYear:(gusaYears.at(-1)||currentYear);
  state.gusaRecords=completedGusa.filter(r=>r.year===state.gusaYear);
  showDataSource(payload);
  setupFilters();setupLineup();setupCardDetails();setupActiveOperationDetails();
  state.dataLoaded=true;
  if(["operacional","ocupacao","lineup","mares"].includes(currentView()))applyUrl(location.search);
  renderHomeView();
  renderDataSeal();
  setInterval(()=>{renderActiveOverview();refreshActiveOperationDetail();renderLineup();renderHomeView()},60000);
  registerWebMCP();
}
/** Pessoa logada sem nenhuma tela liberada. */
function showNoAccess(){
  document.querySelectorAll(".subnav,.tab-panel").forEach(node=>{node.hidden=true;node.classList.remove("active")});
  $("dataSealWrap").hidden=true;$("refreshData").hidden=true;$("exportMenu").hidden=true;$("globalSearchButton").hidden=true;
  const name=window.TpsAuth.user?.name||"";
  document.querySelector("main").insertAdjacentHTML("beforeend",`<section class="no-access"><p class="eyebrow">ACESSO</p><h2>Olá${name?`, ${escapeHtml(name)}`:""}.</h2><p>Seu login está ativo, mas ainda não tem nenhuma tela liberada. Peça ao administrador do painel para liberar as telas que você precisa usar.</p><p>Depois que ele liberar, recarregue a página.</p><div class="no-access-actions"><button type="button" class="act-button is-primary" onclick="location.reload()">Recarregar</button><button type="button" class="act-button" data-logout>Sair</button></div></section>`);
}
/** Abre uma tela pelo nome da aba (alertas e atalhos). */
window.openView=view=>{if(!canView(view))return;applyUrl(`?aba=${view}`);syncUrl()};
/* Telas de cada menu e o acesso que libera cada uma (o servidor confere de novo em cada pedido). */
const VIEW_ACCESS={inicio:["indicadores","lineup","producao","compras","equipe","rodoviaria"],operacional:"indicadores",ocupacao:"indicadores",descarga:"indicadores",pesagem:"indicadores",lineup:"lineup",mares:"lineup",producao:"producao",acessos:"admin",compras:"compras",rodoviaria:"rodoviaria"};
const canView=view=>{if(view.startsWith("equipe"))return Boolean(state.access.equipe);const need=[].concat(VIEW_ACCESS[view]||[]);return need.some(key=>state.access[key])};
/** Esconde menus, grupos e subabas sem acesso. */
function applyAccess(){
  const has=key=>Boolean(state.access[key]);
  document.querySelectorAll("[data-menu]").forEach(button=>{const menu=button.dataset.menu;button.hidden=menu==="inicio"?!canView("inicio"):menu==="acessos"?!has("admin"):!has(menu)});
  document.querySelectorAll("[data-indicator]").forEach(button=>{button.hidden=!has("indicadores")});
  document.querySelectorAll(".side-group").forEach(group=>{group.hidden=!group.querySelector(".side-link:not([hidden])")});
}
/** Se a URL pede uma tela sem acesso (ou nenhuma), abre a primeira liberada. */
function allowedView(){
  if(canView(currentView()))return;
  const first=TpsUrlState.VIEWS.find(canView);
  if(!first){state.menu=null;return}
  const target=TpsUrlState.parse(`?aba=${first}`).view;
  if(target==="inicio")state.menu="inicio";
  else if(target==="acessos")state.menu="acessos";
  else if(target==="compras")state.menu="compras";
  else if(target==="rodoviaria")state.menu="rodoviaria";
  else if(target==="producao")state.menu="producao";
  else if(target.startsWith("equipe")){state.menu="equipe";state.teamView="resumo"}
  else if(target==="lineup"||target==="mares"){state.menu="lineup";state.lineupView=target==="mares"?"mares":"planejamento"}
  else{state.menu="indicadores";state.indicator=target}
}
document.fonts?.addEventListener?.("loadingdone",()=>{if(state.dataLoaded)render()});
init().catch(error=>{document.querySelector("main").innerHTML=`<div class="empty"><strong>Não foi possível abrir o painel.</strong><p>${escapeHtml(error.message)}</p></div>`});
/* Ficha de pessoa aberta de outra subaba da Equipe: vai para Pessoas. */
window.openTeamView=view=>{state.menu="equipe";state.teamView=view;activateNavigation()};
/* Abre ou fecha um grupo do menu lateral (Operação, RH). */
function setSideGroupOpen(group,open){
  if(!group)return;
  const toggle=group.querySelector(".side-group-toggle"),items=group.querySelector(".side-group-items");
  toggle.setAttribute("aria-expanded",String(open));
  items.hidden=!open;
}
