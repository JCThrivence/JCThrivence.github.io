(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const supabase = window.supabase.createClient(window.APP_CONFIG.SUPABASE_URL, window.APP_CONFIG.SUPABASE_ANON_KEY);
  let config = JSON.parse($('#defaultPricingConfig').textContent);
  config.roles = [];
  config.resources = [];
  let protectedCosts = new Map();
  let missingCostRates = new Set();
  let clients = [];
  let clientProjectCounts = new Map();
  let project = null;      // engagement-level fields + assessment
  let scenario = null;     // active scenario: name/notes/flags + resourceIds + phases
  let scenariosMeta = [];  // saved scenarios for the open project (list rows)
  let compareData = null;  // computed comparison rows, refreshed on demand
  let dirty = false;
  let currentUser = null;  // signed-in Entra ID principal (creator/last-editor tracking)
  let adminsList = [];     // admin allowlist rows {email, name, created_at}
  let isAdminUser = false; // whether currentUser's email is in adminsList
  let adminResources = []; // all resources (active + inactive), loaded when the Admin tab opens

  const VIZ = { blue: '#2844f7', green: '#327220', teal: '#0e9f94', amber: '#c98500', other: '#8f9ba5', surface: '#f7f8fa' };
  // 1099 contractors bill at a multiple of their own cost rate, not a tier's
  // dollar bill-rate band -- default a new assignment to 1.5x cost, and let
  // the rate slider move between 1.0x and 2.0x of cost instead of dollars.
  const CONTRACTOR_RATE_MULTIPLIER = { default: 1.5, min: 1.0, max: 2.0 };

  const INTAKE_DIMS = [
    { key: 'scope_ambiguity', label: 'Scope Ambiguity', hint: 'How well-defined are the deliverables and acceptance criteria?' },
    { key: 'stakeholder_complexity', label: 'Stakeholder Complexity', hint: 'Number, seniority, and alignment of decision-makers' },
    { key: 'staffing_risk', label: 'Staffing Risk', hint: 'Availability of the right people at the right time' },
    { key: 'timeline_pressure', label: 'Timeline Pressure', hint: 'How compressed or immovable is the schedule?' },
    { key: 'data_system_dependencies', label: 'Data & System Dependencies', hint: 'Reliance on client systems, data quality, or third parties' },
    { key: 'commercial_risk', label: 'Commercial Risk', hint: 'Contract terms, payment structure, penalty exposure' }
  ];

  const els = {
    appShell: $('#appShell'), projectName: $('#projectName'), targetMargin: $('#targetMargin'),
    targetRevenue: $('#targetRevenue'), projectType: $('#projectType'), fixedFeeWrap: $('#fixedFeeWrap'),
    fixedFeePrice: $('#fixedFeePrice'), projectNotes: $('#projectNotes'), scenarioNotes: $('#scenarioNotes'),
    scenarioNotesName: $('#scenarioNotesName'), assessmentNotes: $('#assessmentNotes'), intakeGrid: $('#intakeGrid'),
    intakeReadout: $('#intakeReadout'), clientCombo: $('#clientCombo'), clientComboList: $('#clientComboList'),
    projectDescription: $('#projectDescription'), createdByReadout: $('#createdByReadout'),
    lastEditedByReadout: $('#lastEditedByReadout'), mdResource: $('#mdResource'), pmResource: $('#pmResource'),
    feeAddonBody: $('#feeAddonBody'), feeAddonEmpty: $('#feeAddonEmpty'), addFeeAddonBtn: $('#addFeeAddonBtn'),
    metrics: $('#projectMetrics'), phases: $('#phasesContainer'), phaseBody: $('#phaseSummaryBody'),
    phaseFoot: $('#phaseSummaryFoot'), resourceSummaryBody: $('#resourceSummaryBody'),
    resourceSummaryFoot: $('#resourceSummaryFoot'), saveStatus: $('#saveStatus'),
    phaseDefinitionBody: $('#phaseDefinitionBody'), phaseDefinitionEmpty: $('#phaseDefinitionEmpty'),
    projectResourceBody: $('#projectResourceBody'), projectResourceEmpty: $('#projectResourceEmpty'),
    unlockOverlay: $('#unlockOverlay'),
    unlockBtn: $('#unlockBtn'), unlockMessage: $('#unlockMessage'), reportView: $('#reportView'),
    pickerOverlay: $('#projectPickerOverlay'), pickerList: $('#projectPickerList'),
    pickerMessage: $('#pickerMessage'), projectSearch: $('#projectSearch'),
    ctxProjectName: $('#ctxProjectName'), ctxClientName: $('#ctxClientName'), ctxClientSep: $('#ctxClientSep'),
    ctxTypeChip: $('#ctxTypeChip'), ctxScenarioName: $('#ctxScenarioName'), scenarioStar: $('#scenarioStar'),
    topbarKpis: $('#topbarKpis'), costRateWarning: $('#costRateWarning'),
    chartRevenueMix: $('#chartRevenueMix'), chartCostMix: $('#chartCostMix'), chartPhaseBars: $('#chartPhaseBars'),
    chartHoursByRole: $('#chartHoursByRole'), chartCompareBars: $('#chartCompareBars'),
    typeSplitTable: $('#typeSplitTable'), targetsCard: $('#targetsCard'), riskCard: $('#riskCard'),
    scenarioListWrap: $('#scenarioListWrap'), compareTable: $('#compareTable'), compareHint: $('#compareHint'),
    teamScenarioName: $('#teamScenarioName'), sideUserEmail: $('#sideUserEmail'), tooltip: $('#tooltip'),
    navAdminBtn: $('#navAdminBtn'), addTeamMemberBtn: $('#addTeamMemberBtn'),
    adminResourceBody: $('#adminResourceBody'), adminResourceEmpty: $('#adminResourceEmpty'),
    addRoleBtn: $('#addRoleBtn'), adminRoleBody: $('#adminRoleBody'), adminRoleEmpty: $('#adminRoleEmpty'),
    adminAdminsBody: $('#adminAdminsBody'), newAdminEmail: $('#newAdminEmail'), addAdminBtn: $('#addAdminBtn')
  };

  // ============================================================
  // MODEL
  // ============================================================

  function createBlankProject() {
    return {
      id: null, name: '', clientId: null, clientName: '', description: '',
      projectType: 'time_materials', targetRevenue: null, targetMargin: null, notes: '',
      createdByEmail: null, createdByName: null, createdAt: null,
      lastEditedByEmail: null, lastEditedByName: null, lastEditedAt: null,
      mdResourceId: null, pmResourceId: null,
      assessment: Object.fromEntries(INTAKE_DIMS.map(d => [d.key, null]).concat([['notes', '']]))
    };
  }
  function createBlankScenario(name = 'Base Scenario', preferred = true) {
    return { id: null, name, notes: '', isPreferred: preferred, archived: false, fixedFeePrice: null, resourceIds: [], phases: [newPhase('Discovery')], feeAddons: [] };
  }
  function newPhase(name = 'New Phase') { const phase = { id: cryptoId(), name, startDate: '', endDate: '', assignments: [] }; if (scenario) syncPhaseAssignments(phase); return phase; }
  function assignmentFor(resourceId) {
    const resource = resourceById(resourceId), role = roleById(resource?.roleId);
    const range = billingRateRange(resource, role);
    const billingRate = range?.kind === 'multiplier' ? round2(range.base * CONTRACTOR_RATE_MULTIPLIER.default) : (role?.defaultRate ?? 0);
    return { id: cryptoId(), resourceId, hoursPerWeek: 0, vacationDays: 0, billingRate };
  }
  // A 1099 with a cost rate on file bills off a multiplier of that cost
  // (1.0x-2.0x); everyone else (FTEs, and 1099s with no cost rate on file)
  // bills within their tier's dollar bill-rate band.
  function billingRateRange(resource, role) {
    const cost = protectedCosts.get(String(resource?.id));
    if (typeKey(resource) === '1099' && Number.isFinite(cost) && cost > 0) return { kind: 'multiplier', min: CONTRACTOR_RATE_MULTIPLIER.min, max: CONTRACTOR_RATE_MULTIPLIER.max, base: cost };
    if (role) return { kind: 'dollar', min: role.minimumRate, max: role.maximumRate };
    return null;
  }
  function newFeeAddon() { return { id: cryptoId(), name: '', feeType: 'pass_through', cost: 0, marginPct: 0 }; }
  function cryptoId() { if (window.crypto?.randomUUID) return window.crypto.randomUUID(); return 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36); }
  function roleById(id) { return config.roles.find(r => String(r.id) === String(id)); }
  function resourceById(id) { return config.resources.find(r => String(r.id) === String(id)); }
  function syncPhaseAssignments(phase) { phase.assignments = phase.assignments || []; const byResource = new Map(phase.assignments.map(a => [String(a.resourceId), a])); phase.assignments = (scenario?.resourceIds || []).map(resourceId => byResource.get(String(resourceId)) || assignmentFor(resourceId)); }
  function syncAllAssignments() { scenario.phases.forEach(syncPhaseAssignments); }

  // ============================================================
  // CALCULATIONS
  // ============================================================

  function businessDaysInclusive(start, end) {
    if (!start || !end) return 0; const s = new Date(start + 'T12:00:00'), e = new Date(end + 'T12:00:00');
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return 0;
    let count = 0, d = new Date(s); while (d <= e) { const day = d.getDay(); if (day !== 0 && day !== 6) count++; d.setDate(d.getDate() + 1); } return count;
  }
  function phaseWeeks(phase) { return businessDaysInclusive(phase.startDate, phase.endDate) / 5; }
  // Vacation days reduce a resource's effective planning weeks for that phase
  // only (5 business days = 1 week), not the phase's own timeline.
  function effectiveWeeks(phase, a) { return Math.max(0, phaseWeeks(phase) - Number(a.vacationDays || 0) / 5); }
  function assignmentCalc(phase, a) {
    const weeks = phaseWeeks(phase), effWeeks = effectiveWeeks(phase, a), hours = effWeeks * Number(a.hoursPerWeek || 0), revenue = hours * Number(a.billingRate || 0);
    const costRate = protectedCosts.get(String(a.resourceId)); const cost = Number.isFinite(costRate) ? hours * costRate : 0;
    const margin = revenue - cost, marginPct = revenue > 0 ? margin / revenue * 100 : null;
    return { weeks, effWeeks, hours, revenue, cost, margin, marginPct };
  }
  function phaseCalc(phase) {
    const totals = phase.assignments.map(a => assignmentCalc(phase, a)).reduce((acc, r) => ({ hours: acc.hours + r.hours, revenue: acc.revenue + r.revenue, cost: acc.cost + r.cost, margin: acc.margin + r.margin }), { hours: 0, revenue: 0, cost: 0, margin: 0 });
    return { ...totals, weeks: phaseWeeks(phase), marginPct: totals.revenue > 0 ? totals.margin / totals.revenue * 100 : null };
  }
  function totalsForPhases(phases) {
    return phases.map(phaseCalc).reduce((acc, r) => ({ hours: acc.hours + r.hours, revenue: acc.revenue + r.revenue, cost: acc.cost + r.cost, margin: acc.margin + r.margin, weeks: acc.weeks + r.weeks }), { hours: 0, revenue: 0, cost: 0, margin: 0, weeks: 0 });
  }
  function isFixedFee() { return project?.projectType === 'fixed_fee'; }
  // Three fee add-on types:
  //  - pass_through: bills at cost, no buffer (e.g. travel -- a pure reimbursed
  //    expense, never touched by a discount or markup). Multiple lines allowed.
  //  - discount / markup: a dollar amount or a percentage of the project total
  //    so far (bottom-up/contract price plus every earlier discount or markup
  //    line's effect, pass-through cost excluded) -- discount subtracts from
  //    price, markup adds to it. Multiple lines of each are allowed and apply
  //    in order, each against the running total left by the ones before it.
  // `marginPct` is the persisted, canonical value for discount/markup lines;
  // `cost` (the dollar amount) is recomputed here from marginPct and the
  // running base on every pass. Typing in the $ field instead derives
  // marginPct from it (see the fa-cost input handler in renderFeeAddons),
  // which then stays canonical until the % field is edited again.
  function feeAddonCalc(addon, base) {
    if (addon.feeType !== 'discount' && addon.feeType !== 'markup') {
      const cost = Number(addon.cost || 0);
      return { cost, revenue: cost, margin: 0 };
    }
    addon.cost = round2(Number(base || 0) * Math.max(0, Number(addon.marginPct || 0)) / 100);
    const revenue = (addon.feeType === 'discount' ? -1 : 1) * addon.cost;
    return { cost: 0, revenue, margin: revenue };
  }
  function feeAddonBaseStart(phases, fixedFeePrice) {
    const t = totalsForPhases(phases);
    return (isFixedFee() && Number(fixedFeePrice) > 0) ? Number(fixedFeePrice) : t.revenue;
  }
  function feeAddonsTotals(addons, phases, fixedFeePrice) {
    let base = feeAddonBaseStart(phases, fixedFeePrice);
    return (addons || []).reduce((acc, addon) => {
      const c = feeAddonCalc(addon, base);
      if (addon.feeType === 'discount' || addon.feeType === 'markup') base += c.revenue;
      return { cost: acc.cost + c.cost, revenue: acc.revenue + c.revenue, margin: acc.margin + c.margin };
    }, { cost: 0, revenue: 0, margin: 0 });
  }
  // Effective economics for a scenario: fixed-fee contracts price at the
  // entered contract price; everything else prices bottom-up from hours x rates.
  // Fee add-ons (travel, discounts, markups) are additional to either.
  function effectiveCalc(phases, fixedFeePrice, feeAddons = []) {
    const t = totalsForPhases(phases);
    const addonTotals = feeAddonsTotals(feeAddons, phases, fixedFeePrice);
    const bottomUp = t.revenue;
    let revenue = bottomUp, contract = false;
    if (isFixedFee() && Number(fixedFeePrice) > 0) { revenue = Number(fixedFeePrice); contract = true; }
    revenue += addonTotals.revenue;
    const cost = t.cost + addonTotals.cost;
    const margin = revenue - cost;
    return { ...t, cost, revenue, bottomUp, contract, margin, marginPct: revenue > 0 ? margin / revenue * 100 : null, avgBillRate: t.hours > 0 ? bottomUp / t.hours : 0, addonRevenue: addonTotals.revenue, addonCost: addonTotals.cost, addonMargin: addonTotals.margin };
  }
  function projectCalc() { return effectiveCalc(scenario.phases, scenario.fixedFeePrice, scenario.feeAddons); }

  function typeKey(resource) { const t = String(resource?.resourceType || '').trim().toUpperCase(); if (t === '1099' || t === 'CONTRACTOR') return '1099'; if (t === 'FTE' || t === 'EMPLOYEE') return 'FTE'; return 'Other'; }
  // FTEs cost at their tier's standardized rate (individual pay is never
  // stored). 1099 contractors are individually negotiated, so they carry
  // their own cost rate instead of the tier's.
  function resolveCostRate(resourceType, individualCostRate, tierCostRate) {
    const t = String(resourceType || '').trim().toUpperCase();
    if (t === '1099' || t === 'CONTRACTOR') {
      // Number(null) is 0 (finite), so a blank rate must be checked
      // explicitly -- otherwise a contractor with no rate on file would
      // silently cost $0 instead of showing the missing-rate warning.
      if (individualCostRate === null || individualCostRate === undefined || individualCostRate === '') return NaN;
      const v = Number(individualCostRate);
      return Number.isFinite(v) ? v : NaN;
    }
    return tierCostRate;
  }
  // Individual FTE cost rates are never shown in the app -- only used to
  // compute margin -- since FTE cost reflects the tier's standardized rate,
  // not anyone's actual pay, but is still sensitive. 1099 cost rates are
  // individually negotiated and stay visible. Tier is hidden the same way:
  // it is only ever shown in Admin, where it's needed to assign it.
  function costVisible(resource) { return typeKey(resource) === '1099'; }
  function costCellHtml(resource, cost) {
    if (!costVisible(resource)) return '<span class="margin-pill" title="FTE cost rates are not shown">—</span>';
    return Number.isFinite(cost) ? currency(cost) : '<span class="margin-pill warn">n/a</span>';
  }
  function titleFor(resource) { return resource?.title || 'No title'; }
  function typeLabel(key) { return key === 'FTE' ? 'Employees (FTE)' : key === '1099' ? 'Contractors (1099)' : 'Unclassified'; }
  function resourceTypeRank(resource) { const k = typeKey(resource); return k === 'FTE' ? 0 : k === '1099' ? 1 : 2; }
  function compareResourcesFn(a, b) { const typeDiff = resourceTypeRank(a) - resourceTypeRank(b); if (typeDiff !== 0) return typeDiff; return String(a?.name || '').localeCompare(String(b?.name || ''), undefined, { sensitivity: 'base' }); }
  function sortResourceIds(ids) { return [...ids].sort((a, b) => compareResourcesFn(resourceById(a), resourceById(b))); }
  function availableResources() { return config.resources.filter(r => !scenario.resourceIds.map(String).includes(String(r.id))).sort(compareResourcesFn); }

  // Who can be tagged as MD/PM is an explicit per-resource flag set in Admin
  // (resources.is_md_approver / is_pm), not inferred from tier or employment type.
  function mdEligibleResources() { return config.resources.filter(r => r.isMdApprover).sort(compareResourcesFn); }
  function pmEligibleResources() { return config.resources.filter(r => r.isPm).sort(compareResourcesFn); }

  function resourceSummaryRows(phases = scenario.phases, resourceIds = scenario.resourceIds) {
    return resourceIds.map(id => {
      const r = resourceById(id);
      let hours = 0, revenue = 0, cost = 0;
      phases.forEach(ph => { const a = ph.assignments.find(x => String(x.resourceId) === String(id)); if (a) { const c = assignmentCalc(ph, a); hours += c.hours; revenue += c.revenue; cost += c.cost; } });
      const margin = revenue - cost;
      return { id, resource: r?.name || 'Unknown', type: typeKey(r), title: titleFor(r), hours, revenue, cost, margin, marginPct: revenue > 0 ? margin / revenue * 100 : null };
    });
  }
  // Workforce split (FTE / 1099). Uses bottom-up revenue: a fixed-fee contract
  // price has no meaningful per-person allocation.
  function typeSplit(phases = scenario.phases, resourceIds = scenario.resourceIds) {
    const rows = resourceSummaryRows(phases, resourceIds);
    const split = new Map();
    rows.forEach(r => {
      const cur = split.get(r.type) || { type: r.type, people: 0, hours: 0, revenue: 0, cost: 0, margin: 0 };
      cur.people += 1; cur.hours += r.hours; cur.revenue += r.revenue; cur.cost += r.cost; cur.margin += r.margin;
      split.set(r.type, cur);
    });
    return ['FTE', '1099', 'Other'].filter(k => split.has(k)).map(k => { const s = split.get(k); return { ...s, marginPct: s.revenue > 0 ? s.margin / s.revenue * 100 : null }; });
  }

  function riskScore(assessment = project?.assessment) {
    if (!assessment) return null;
    const vals = INTAKE_DIMS.map(d => assessment[d.key]).filter(v => Number.isFinite(Number(v)) && v !== null).map(Number);
    if (!vals.length) return null;
    const score = vals.reduce((a, b) => a + b, 0) / vals.length;
    return { score, answered: vals.length, band: score < 2.5 ? 'Low' : score < 3.5 ? 'Moderate' : 'High' };
  }

  // ============================================================
  // FORMATTING
  // ============================================================

  function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }
  function currency(n, decimals = 0) { return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Number(n || 0)); }
  function currencyCompact(n) { const v = Number(n || 0); if (Math.abs(v) >= 1e6) return '$' + (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'; if (Math.abs(v) >= 1e3) return '$' + (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'K'; return currency(v); }
  function number(n, digits = 1) { return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(Number(n || 0)); }
  function pct(n) { return n == null ? '—' : `${number(n, 1)}%`; }
  function formatDate(v) { if (!v) return 'Date not set'; const d = new Date(v + 'T12:00:00'); return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
  function formatStamp(v) { if (!v) return ''; return new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
  function escapeHtml(v) { return String(v ?? '').replace(/[&<>'"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch])); }
  function escapeAttr(v) { return escapeHtml(v); }
  function effectiveTargetMargin() { return project.targetMargin ?? config.marginTargets?.target ?? 50; }
  function marginClass(v) { if (v == null) return 'pending'; const target = Number(effectiveTargetMargin()); if (v >= target) return 'good'; if (v >= Math.max(0, target - 10)) return 'warn'; return 'bad'; }
  const TYPE_LABELS = { time_materials: 'Time & Materials', fixed_fee: 'Fixed Fee', milestone: 'Milestone-Based' };

  // ============================================================
  // TOOLTIP + SIMPLE MODALS
  // ============================================================

  function showTooltip(html, x, y) { const t = els.tooltip; t.innerHTML = html; t.hidden = false; const pad = 14; const w = t.offsetWidth, h = t.offsetHeight; let left = x + pad, top = y + pad; if (left + w > innerWidth - 8) left = x - w - pad; if (top + h > innerHeight - 8) top = y - h - pad; t.style.left = left + 'px'; t.style.top = top + 'px'; }
  function hideTooltip() { els.tooltip.hidden = true; }

  function textPrompt({ title, sub = '', placeholder = '', value = '', confirmLabel = 'OK' }) {
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-backdrop';
      overlay.innerHTML = `<div class="modal-card"><div class="section-heading"><div><h2>${escapeHtml(title)}</h2>${sub ? `<p class="card-sub">${escapeHtml(sub)}</p>` : ''}</div></div><input id="tpInput" type="text" placeholder="${escapeAttr(placeholder)}" value="${escapeAttr(value)}" /><div class="modal-actions"><button class="btn secondary" id="tpCancel">Cancel</button><button class="btn primary" id="tpOk">${escapeHtml(confirmLabel)}</button></div></div>`;
      document.body.appendChild(overlay);
      const input = $('#tpInput', overlay); input.focus(); input.select();
      const done = v => { overlay.remove(); resolve(v); };
      $('#tpCancel', overlay).addEventListener('click', () => done(null));
      $('#tpOk', overlay).addEventListener('click', () => done(input.value.trim() || null));
      input.addEventListener('keydown', e => { if (e.key === 'Enter') done(input.value.trim() || null); if (e.key === 'Escape') done(null); });
      overlay.addEventListener('click', e => { if (e.target === overlay) done(null); });
    });
  }

  // ============================================================
  // CHARTS (inline SVG, brand palette, light surface)
  // ============================================================

  function renderDonut(el, slices, { centerLabel = '', centerValue = '', format = currencyCompact } = {}) {
    const data = slices.filter(s => s.value > 0);
    if (!data.length) { el.innerHTML = '<div class="viz-empty">No data yet — allocate hours to see this chart.</div>'; return; }
    const total = data.reduce((a, s) => a + s.value, 0);
    const R = 56, r = 36, C = 70;
    let angle = -Math.PI / 2;
    const paths = data.map(s => {
      const frac = s.value / total, sweep = frac * Math.PI * 2;
      const a0 = angle, a1 = angle + sweep; angle = a1;
      if (data.length === 1) return `<circle cx="${C}" cy="${C}" r="${(R + r) / 2}" fill="none" stroke="${s.color}" stroke-width="${R - r}" data-i="0"/>`;
      const large = sweep > Math.PI ? 1 : 0;
      const p = (rad, a) => `${C + rad * Math.cos(a)},${C + rad * Math.sin(a)}`;
      return `<path d="M${p(R, a0)} A${R},${R} 0 ${large} 1 ${p(R, a1)} L${p(r, a1)} A${r},${r} 0 ${large} 0 ${p(r, a0)} Z" fill="${s.color}" stroke="#f7f8fa" stroke-width="2" data-i="${data.indexOf(s)}"/>`;
    }).join('');
    el.innerHTML = `<div class="viz-surface"><svg viewBox="0 0 140 140" style="width:100%;max-width:190px;display:block;margin:0 auto" role="img" aria-label="${escapeAttr(centerLabel)}">${paths}<text x="${C}" y="${C - 3}" text-anchor="middle" style="font-size:13px;font-weight:700;fill:#1c2430">${escapeHtml(centerValue || format(total))}</text><text x="${C}" y="${C + 12}" text-anchor="middle" style="font-size:7.5px;fill:#6b7884;letter-spacing:.05em">${escapeHtml(centerLabel.toUpperCase())}</text></svg></div>
      <div class="viz-legend">${data.map(s => `<span class="lg"><i class="swatch" style="background:${s.color}"></i>${escapeHtml(s.label)} <b>${format(s.value)}</b> (${number(s.value / total * 100, 0)}%)</span>`).join('')}</div>`;
    $$('path[data-i],circle[data-i]', el).forEach(node => {
      node.addEventListener('mousemove', e => { const s = data[Number(node.dataset.i)]; showTooltip(`${escapeHtml(s.label)}<br><b>${format(s.value)}</b> · ${number(s.value / total * 100, 1)}%`, e.clientX, e.clientY); });
      node.addEventListener('mouseleave', hideTooltip);
    });
  }

  function renderGroupedBars(el, { groups, series, format = currencyCompact, height = 240 }) {
    if (!groups.length || groups.every(g => g.values.every(v => !v))) { el.innerHTML = '<div class="viz-empty">No data yet — define phases and allocate hours to see this chart.</div>'; return; }
    const W = Math.max(560, groups.length * series.length * 34 + 120), H = height;
    const padL = 58, padR = 14, padT = 14, padB = 34;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const allVals = groups.flatMap(g => g.values);
    let max = Math.max(...allVals, 0), min = Math.min(...allVals, 0);
    if (max === 0 && min === 0) max = 1;
    const span = max - min || 1;
    const niceStep = (() => { const raw = span / 4, mag = Math.pow(10, Math.floor(Math.log10(raw))); const norm = raw / mag; return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag; })();
    max = Math.ceil(max / niceStep) * niceStep; min = Math.floor(min / niceStep) * niceStep;
    const y = v => padT + (max - v) / (max - min) * plotH;
    const groupW = plotW / groups.length;
    const barW = Math.min(26, (groupW - 14) / series.length - 4);
    let grid = '';
    for (let v = min; v <= max + 1e-9; v += niceStep) {
      grid += `<line x1="${padL}" y1="${y(v)}" x2="${W - padR}" y2="${y(v)}" stroke="${v === 0 ? '#c3c9cf' : '#e9ecee'}" stroke-width="1"/><text x="${padL - 7}" y="${y(v) + 3}" text-anchor="end" style="font-size:9px;fill:#6b7884">${format(v)}</text>`;
    }
    let bars = '', labels = '';
    const hover = [];
    groups.forEach((g, gi) => {
      const gx = padL + gi * groupW + groupW / 2;
      const totalBars = series.length * barW + (series.length - 1) * 4;
      g.values.forEach((v, si) => {
        const x = gx - totalBars / 2 + si * (barW + 4);
        const y0 = y(0), y1 = y(v);
        const top = Math.min(y0, y1), hgt = Math.max(2, Math.abs(y0 - y1));
        const rxTop = v >= 0 ? 4 : 0, rxBot = v < 0 ? 4 : 0;
        bars += `<path d="M${x},${top + rxTop} q0,-${rxTop} ${rxTop},-${rxTop} h${barW - rxTop * 2} q${rxTop},0 ${rxTop},${rxTop} v${hgt - rxTop - rxBot} q0,${rxBot} -${rxBot},${rxBot} h-${barW - rxBot * 2} q-${rxBot},0 -${rxBot},-${rxBot} Z" fill="${series[si].color}" stroke="#f7f8fa" stroke-width="1.5" data-g="${gi}" data-s="${si}"/>`;
        hover.push({ gi, si, v });
      });
      labels += `<text x="${gx}" y="${H - padB + 16}" text-anchor="middle" style="font-size:10px;fill:#4b545c">${escapeHtml(String(g.label).length > 14 ? String(g.label).slice(0, 13) + '…' : g.label)}</text>`;
    });
    el.innerHTML = `<div class="viz-surface" style="overflow-x:auto"><svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:${Math.min(W, 560)}px;display:block">${grid}${bars}${labels}</svg></div>
      <div class="viz-legend">${series.map(s => `<span class="lg"><i class="swatch" style="background:${s.color}"></i>${escapeHtml(s.name)}</span>`).join('')}</div>`;
    $$('path[data-g]', el).forEach(node => {
      node.addEventListener('mousemove', e => { const g = groups[Number(node.dataset.g)], s = series[Number(node.dataset.s)]; showTooltip(`${escapeHtml(g.label)} — ${escapeHtml(s.name)}<br><b>${format(g.values[Number(node.dataset.s)])}</b>`, e.clientX, e.clientY); });
      node.addEventListener('mouseleave', hideTooltip);
    });
  }

  // ============================================================
  // RENDERING
  // ============================================================

  function render() {
    syncAllAssignments();
    els.projectName.value = project.name || '';
    els.clientCombo.value = project.clientName || '';
    els.projectType.value = project.projectType || 'time_materials';
    els.projectDescription.value = project.description || '';
    els.targetMargin.value = project.targetMargin ?? '';
    els.targetRevenue.value = project.targetRevenue ?? '';
    els.projectNotes.value = project.notes || '';
    els.scenarioNotes.value = scenario.notes || '';
    els.scenarioNotesName.textContent = scenario.name;
    els.teamScenarioName.textContent = scenario.name;
    els.fixedFeeWrap.hidden = !isFixedFee();
    els.fixedFeePrice.value = scenario.fixedFeePrice ?? '';
    renderContext();
    renderOwnership();
    renderIntake();
    renderPhaseDefinitions();
    renderProjectResources();
    renderPhaseAllocations();
    renderFeeAddons();
    renderFinancialViews();
    renderScenarioList();
  }

  // ---------- ownership (creator / editor / MD / PM) ----------
  function fillResourceSelect(selectEl, resources, selectedId, placeholder) {
    const current = selectedId != null ? String(selectedId) : '';
    selectEl.innerHTML = `<option value="">${escapeHtml(placeholder)}</option>` + resources.map(r => `<option value="${escapeAttr(r.id)}">${escapeHtml(r.name)} — ${escapeHtml(titleFor(r))}</option>`).join('');
    selectEl.value = current;
    if (selectEl.value !== current) selectEl.value = '';
  }
  function renderOwnership() {
    els.createdByReadout.textContent = project.createdByName || project.createdByEmail || (project.id ? 'Unknown' : 'You, on save');
    els.lastEditedByReadout.textContent = project.lastEditedByName || project.lastEditedByEmail
      ? `${project.lastEditedByName || project.lastEditedByEmail}${project.lastEditedAt ? ' · ' + formatStamp(project.lastEditedAt) : ''}`
      : (project.id ? 'Unknown' : 'You, on save');
    fillResourceSelect(els.mdResource, mdEligibleResources(), project.mdResourceId, '— Select MD —');
    fillResourceSelect(els.pmResource, pmEligibleResources(), project.pmResourceId, '— Select PM —');
  }

  // ---------- fee add-ons ----------
  function renderFeeAddons() {
    const addons = scenario.feeAddons || [];
    els.feeAddonEmpty.hidden = addons.length > 0;
    els.feeAddonBody.innerHTML = '';
    let runningBase = feeAddonBaseStart(scenario.phases, scenario.fixedFeePrice);
    addons.forEach(addon => {
      const node = $('#feeAddonRowTemplate').content.cloneNode(true), row = $('.fee-addon-row', node);
      row.dataset.addonId = addon.id;
      const nameInput = $('.fa-name', row), typeSelect = $('.fa-type', row), costInput = $('.fa-cost', row), marginInput = $('.fa-margin', row);
      nameInput.value = addon.name || '';
      typeSelect.value = addon.feeType || 'pass_through';
      const isAdjustment = addon.feeType === 'discount' || addon.feeType === 'markup';
      const baseAtRow = runningBase;
      // Keeps addon.cost in sync with the persisted addon.marginPct against
      // this row's base -- see the comment on feeAddonCalc above.
      const calc = feeAddonCalc(addon, baseAtRow);
      costInput.value = Number(addon.cost || 0);
      marginInput.value = Number(addon.marginPct || 0);
      marginInput.disabled = addon.feeType === 'pass_through';
      costInput.title = isAdjustment ? `Dollar amount of this ${addon.feeType} — typing here updates the % field` : '';
      marginInput.title = isAdjustment ? `${addon.feeType === 'discount' ? 'Discount' : 'Markup'} as a % of the project total so far (excludes pass-through) — typing here updates the $ field` : '';
      const paintTotals = c => {
        $('.fa-revenue', row).textContent = currency(isAdjustment ? baseAtRow + c.revenue : c.revenue);
        if (isAdjustment) $('.fa-revenue', row).title = 'Project total so far, including this line';
        else $('.fa-revenue', row).removeAttribute('title');
        $('.fa-margin-dollar', row).textContent = currency(c.margin);
      };
      paintTotals(calc);
      nameInput.addEventListener('input', e => { addon.name = e.target.value; changed(); });
      typeSelect.addEventListener('change', e => {
        addon.feeType = e.target.value;
        changed(); renderFeeAddonsPreservingFocus(); recalcOnly();
      });
      costInput.addEventListener('input', e => {
        addon.cost = Number(e.target.value || 0);
        if (isAdjustment) {
          addon.marginPct = baseAtRow > 0 ? round2(addon.cost / baseAtRow * 100) : 0;
          changed(); renderFeeAddonsPreservingFocus(); recalcOnly();
        } else {
          changed(); paintTotals(feeAddonCalc(addon, baseAtRow)); recalcOnly();
        }
      });
      marginInput.addEventListener('input', e => {
        addon.marginPct = Number(e.target.value || 0);
        changed(); renderFeeAddonsPreservingFocus(); recalcOnly();
      });
      $('.fa-remove', row).addEventListener('click', () => { scenario.feeAddons = scenario.feeAddons.filter(a => a.id !== addon.id); changed(); render(); });
      els.feeAddonBody.appendChild(node);
      if (isAdjustment) runningBase += calc.revenue;
    });
  }
  // Editing a discount/markup line can shift the running base for every line
  // after it, so those edits re-render the whole table -- this keeps focus
  // (and cursor position) on whichever input the user was typing in instead
  // of losing it on every keystroke.
  function renderFeeAddonsPreservingFocus() {
    const active = document.activeElement;
    let restore = null;
    if (active && els.feeAddonBody.contains(active)) {
      const row = active.closest('.fee-addon-row');
      const cls = ['fa-name', 'fa-type', 'fa-cost', 'fa-margin'].find(c => active.classList.contains(c));
      if (row && cls) restore = { addonId: row.dataset.addonId, cls, selStart: active.selectionStart, selEnd: active.selectionEnd };
    }
    renderFeeAddons();
    if (restore) {
      const row = $(`.fee-addon-row[data-addon-id="${CSS.escape(restore.addonId)}"]`, els.feeAddonBody);
      const el = row && $(`.${restore.cls}`, row);
      if (el) {
        el.focus();
        if (typeof restore.selStart === 'number' && el.setSelectionRange) { try { el.setSelectionRange(restore.selStart, restore.selEnd); } catch { /* not a text-selectable input */ } }
      }
    }
  }
  // Light path for keystroke-level updates: numbers only, no input rebuilding.
  function recalcOnly() {
    renderFinancialViews();
    scenario.phases.forEach(phase => {
      const card = $(`.phase-card[data-phase-id="${CSS.escape(phase.id)}"]`); if (!card) return;
      const pc = phaseCalc(phase);
      $('.phase-total', card).textContent = `${number(pc.hours)} hrs · ${currency(pc.revenue)} revenue · ${pct(pc.marginPct)} gross margin`;
    });
  }
  function renderFinancialViews() { renderTopbar(); renderMetrics(); renderCostWarning(); renderPhaseSummary(); renderResourceSummary(); renderTypeSplit(); renderTargetsCard(); renderRiskCard(); renderCharts(); }

  function renderContext() {
    els.ctxProjectName.textContent = project.name || 'Untitled Project';
    els.ctxClientName.textContent = project.clientName || '';
    els.ctxClientSep.hidden = !project.clientName;
    els.ctxTypeChip.textContent = TYPE_LABELS[project.projectType] || '';
    els.ctxTypeChip.hidden = !project.projectType;
    els.ctxScenarioName.textContent = scenario.name;
    els.scenarioStar.hidden = !scenario.isPreferred;
  }

  function renderTopbar() {
    const t = projectCalc();
    const targetChip = (() => {
      if (project.targetMargin == null) return '';
      const cls = t.marginPct == null ? 'neutral' : marginClass(t.marginPct);
      const delta = t.marginPct == null ? '—' : `${t.marginPct >= project.targetMargin ? '+' : ''}${number(t.marginPct - project.targetMargin, 1)}pt`;
      return `<div class="tk"><span>vs Target</span><strong class="${cls}">${delta}</strong></div>`;
    })();
    els.topbarKpis.innerHTML = `
      <div class="tk"><span>${t.contract ? 'Contract Price' : 'Revenue'}</span><strong>${currencyCompact(t.revenue)}</strong></div>
      <div class="tk"><span>Cost</span><strong>${currencyCompact(t.cost)}</strong></div>
      <div class="tk"><span>Project Margin</span><strong>${currencyCompact(t.margin)}</strong></div>
      <div class="tk"><span>Project Margin %</span><strong class="${marginClass(t.marginPct)}">${pct(t.marginPct)}</strong></div>
      ${targetChip}`;
  }

  function metric(label, value, sub, cls = '') { return `<div class="metric-card ${cls}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(sub)}</small></div>`; }
  function renderMetrics() {
    const t = projectCalc();
    const revLabel = t.contract ? 'Contract Price' : 'Client Price';
    const revSub = t.contract ? `Bottom-up build: ${currency(t.bottomUp)}` : 'Total project revenue';
    els.metrics.innerHTML = [
      metric('Phases', String(scenario.phases.length), 'In active scenario'),
      metric('Team', String(scenario.resourceIds.length), 'Resources staffed'),
      metric('Hours', number(t.hours), 'Planned resource hours'),
      metric(revLabel, currency(t.revenue), revSub, 'brand'),
      metric('Project Margin', pct(t.marginPct), `${currency(t.margin)} project margin`, marginClass(t.marginPct)),
      metric('Avg. Bill Rate', currency(t.avgBillRate), 'Weighted by planned hours')
    ].join('');
  }

  function renderCostWarning() {
    const affected = scenario.resourceIds.filter(id => missingCostRates.has(String(id))).map(id => resourceById(id)?.name || 'Unknown');
    els.costRateWarning.hidden = !affected.length;
    if (affected.length) els.costRateWarning.textContent = `Margin figures are overstated: no cost rate on file for ${affected.join(', ')}. These resources are being costed at $0.`;
  }

  function renderPhaseSummary() {
    els.phaseBody.innerHTML = '';
    let totWeeks = 0;
    scenario.phases.forEach(phase => {
      const c = phaseCalc(phase); totWeeks += c.weeks;
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(phase.name || 'Unnamed Phase')}</td><td>${number(c.weeks, 2)}</td><td>${number(c.hours)}</td><td>${currency(c.revenue)}</td><td>${currency(c.cost)}</td><td>${currency(c.margin)}</td><td><span class="margin-pill ${marginClass(c.marginPct)}">${pct(c.marginPct)}</span></td>`;
      els.phaseBody.appendChild(tr);
    });
    const t = totalsForPhases(scenario.phases);
    els.phaseFoot.innerHTML = `<tr><td>Total</td><td>${number(totWeeks, 2)}</td><td>${number(t.hours)}</td><td>${currency(t.revenue)}</td><td>${currency(t.cost)}</td><td>${currency(t.margin)}</td><td>${pct(t.revenue > 0 ? t.margin / t.revenue * 100 : null)}</td></tr>`;
  }

  function renderResourceSummary() {
    const rows = resourceSummaryRows();
    els.resourceSummaryBody.innerHTML = rows.map(r => {
      const marginPctCell = `<span class="margin-pill ${marginClass(r.marginPct)}">${pct(r.marginPct)}</span>`;
      const costCell = costVisible(resourceById(r.id)) ? currency(r.cost) : '<span class="margin-pill" title="FTE cost rates are not shown">—</span>';
      return `<tr><td><strong>${escapeHtml(r.resource)}</strong></td><td>${typeBadge(r.type)}</td><td>${escapeHtml(r.title)}</td><td>${number(r.hours)}</td><td>${currency(r.revenue)}</td><td>${costCell}</td><td>${currency(r.margin)}</td><td>${marginPctCell}</td></tr>`;
    }).join('');
    const tot = rows.reduce((a, r) => ({ hours: a.hours + r.hours, revenue: a.revenue + r.revenue, cost: a.cost + r.cost, margin: a.margin + r.margin }), { hours: 0, revenue: 0, cost: 0, margin: 0 });
    els.resourceSummaryFoot.innerHTML = rows.length ? `<tr><td>Total</td><td></td><td></td><td>${number(tot.hours)}</td><td>${currency(tot.revenue)}</td><td>${currency(tot.cost)}</td><td>${currency(tot.margin)}</td><td>${pct(tot.revenue > 0 ? tot.margin / tot.revenue * 100 : null)}</td></tr>` : '';
  }

  function typeBadge(key) { const cls = key === 'FTE' ? 'fte' : key === '1099' ? 'c1099' : 'unknown'; return `<span class="type-badge ${cls}">${escapeHtml(key === 'Other' ? '—' : key)}</span>`; }

  function renderTypeSplit() {
    const split = typeSplit();
    const tbody = $('tbody', els.typeSplitTable);
    if (!split.length) { tbody.innerHTML = '<tr><td colspan="7" class="allocation-empty">Add team members to see the FTE vs 1099 breakdown.</td></tr>'; return; }
    tbody.innerHTML = split.map(s => `<tr><td>${typeBadge(s.type)} ${escapeHtml(typeLabel(s.type))}</td><td>${s.people}</td><td>${number(s.hours)}</td><td>${currency(s.revenue)}</td><td>${currency(s.cost)}</td><td>${currency(s.margin)}</td><td><span class="margin-pill ${marginClass(s.marginPct)}">${pct(s.marginPct)}</span></td></tr>`).join('');
  }

  function renderTargetsCard() {
    const t = projectCalc();
    const rows = [];
    if (project.targetRevenue != null) {
      const diff = t.revenue - project.targetRevenue;
      const cls = t.revenue >= project.targetRevenue ? 'good' : (t.revenue >= project.targetRevenue * 0.9 ? 'warn' : 'bad');
      rows.push(`<div class="target-row"><span class="t-label">Target Revenue</span><span class="t-val">${currency(project.targetRevenue)}</span><span class="delta-chip ${cls}">${diff >= 0 ? '+' : '−'}${currencyCompact(Math.abs(diff))}</span></div>`);
    }
    if (project.targetMargin != null) {
      const cls = t.marginPct == null ? 'neutral' : marginClass(t.marginPct);
      const delta = t.marginPct == null ? '—' : `${t.marginPct >= project.targetMargin ? '+' : ''}${number(t.marginPct - project.targetMargin, 1)}pt`;
      rows.push(`<div class="target-row"><span class="t-label">Target Margin</span><span class="t-val">${number(project.targetMargin, 1)}%</span><span class="delta-chip ${cls}">${delta}</span></div>`);
    }
    if (isFixedFee()) {
      rows.push(`<div class="target-row"><span class="t-label">Bottom-up Build</span><span class="t-val">${currency(t.bottomUp)}</span>${t.contract ? `<span class="delta-chip ${t.revenue >= t.bottomUp ? 'good' : 'warn'}">${t.revenue >= t.bottomUp ? '+' : '−'}${currencyCompact(Math.abs(t.revenue - t.bottomUp))} vs price</span>` : '<span class="delta-chip neutral">No contract price</span>'}</div>`);
    }
    els.targetsCard.innerHTML = `<h3>Targets</h3>${rows.length ? rows.join('') : '<div class="viz-empty">No targets set. Add a target revenue or margin in Project Setup to track against them here.</div>'}`;
  }

  function renderRiskCard() {
    const rs = riskScore();
    const dims = INTAKE_DIMS.map(d => {
      const v = project.assessment?.[d.key];
      const dots = [1, 2, 3, 4, 5].map(i => `<i class="${v != null && i <= v ? `on l${v}` : ''}"></i>`).join('');
      return `<div class="risk-dim"><span>${escapeHtml(d.label)}</span><span class="risk-dots">${dots}</span></div>`;
    }).join('');
    const head = rs
      ? `<div class="risk-band"><span class="risk-score">${number(rs.score, 1)}</span><span class="risk-chip ${rs.band.toLowerCase()}">${rs.band} Complexity</span></div>`
      : `<div class="risk-band"><span class="risk-chip none">Not Assessed</span></div>`;
    els.riskCard.innerHTML = `<h3>Complexity &amp; Risk</h3>${head}<div class="risk-dims">${dims}</div><div class="risk-link"><a href="#" id="riskGoIntake">${rs ? 'Update the intake →' : 'Complete the intake →'}</a></div>`;
    $('#riskGoIntake', els.riskCard).addEventListener('click', e => { e.preventDefault(); showView('setup'); $('#intakeGrid').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
  }

  function renderCharts() {
    const split = typeSplit();
    const mixSlice = key => split.filter(s => s[key] > 0).map(s => ({ label: typeLabel(s.type), value: s[key], color: s.type === 'FTE' ? VIZ.blue : s.type === '1099' ? VIZ.green : VIZ.other }));
    renderDonut(els.chartRevenueMix, mixSlice('revenue'), { centerLabel: 'Revenue' });
    renderDonut(els.chartCostMix, mixSlice('cost'), { centerLabel: 'Cost' });
    renderGroupedBars(els.chartPhaseBars, {
      groups: scenario.phases.map(ph => { const c = phaseCalc(ph); return { label: ph.name || 'Unnamed', values: [c.revenue, c.cost, c.margin] }; }),
      series: [{ name: 'Revenue', color: VIZ.blue }, { name: 'Cost', color: VIZ.teal }, { name: 'Gross Margin', color: VIZ.green }]
    });
    // hours by title — top 3 titles + Other (validated 3-slot cap for all-pairs)
    const byRole = new Map();
    resourceSummaryRows().forEach(r => byRole.set(r.title, (byRole.get(r.title) || 0) + r.hours));
    const roleRows = [...byRole.entries()].filter(([, h]) => h > 0).sort((a, b) => b[1] - a[1]);
    const top = roleRows.slice(0, 3), rest = roleRows.slice(3);
    const roleSlices = top.map(([label, value], i) => ({ label, value, color: [VIZ.blue, VIZ.green, VIZ.teal][i] }));
    if (rest.length) roleSlices.push({ label: 'Other', value: rest.reduce((a, [, h]) => a + h, 0), color: VIZ.other });
    renderDonut(els.chartHoursByRole, roleSlices, { centerLabel: 'Hours', format: v => number(v, 0) });
  }

  // ---------- intake ----------
  function renderIntake() {
    els.intakeGrid.innerHTML = INTAKE_DIMS.map(d => {
      const v = project.assessment?.[d.key];
      return `<div class="intake-item" data-key="${d.key}"><div class="q">${escapeHtml(d.label)}<small>${escapeHtml(d.hint)}</small></div><div class="seg">${[1, 2, 3, 4, 5].map(i => `<button type="button" class="${v === i ? 'on' : ''}" data-v="${i}">${i}</button>`).join('')}</div></div>`;
    }).join('');
    els.assessmentNotes.value = project.assessment?.notes || '';
    $$('.intake-item .seg button', els.intakeGrid).forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.closest('.intake-item').dataset.key, v = Number(btn.dataset.v);
        project.assessment[key] = project.assessment[key] === v ? null : v;
        changed(); renderIntake(); renderRiskCard();
      });
    });
    renderIntakeReadout();
  }
  function renderIntakeReadout() {
    const rs = riskScore();
    els.intakeReadout.innerHTML = `<div class="rr-label">Composite Score</div><div class="rr-line">${rs ? `<span class="risk-score">${number(rs.score, 1)}</span><span class="risk-chip ${rs.band.toLowerCase()}">${rs.band}</span>` : '<span class="risk-chip none">Not assessed</span>'}</div>${rs && rs.answered < INTAKE_DIMS.length ? `<div class="rr-label" style="margin-top:7px">${rs.answered} of ${INTAKE_DIMS.length} answered</div>` : ''}`;
  }

  // ---------- phase + team + allocations ----------
  function renderPhaseDefinitions() {
    els.phaseDefinitionBody.innerHTML = '';
    els.phaseDefinitionEmpty.hidden = scenario.phases.length > 0;
    scenario.phases.forEach((phase, index) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><input class="phase-name" type="text" value="${escapeAttr(phase.name)}" placeholder="Phase name" /></td><td><input class="phase-start" type="date" value="${escapeAttr(phase.startDate)}" /></td><td><input class="phase-end" type="date" value="${escapeAttr(phase.endDate)}" /></td><td><strong class="definition-weeks">${number(phaseWeeks(phase), 2)}</strong></td><td class="no-print"><button class="icon-btn remove-definition-phase" title="Remove phase">×</button></td>`;
      $('.phase-name', tr).addEventListener('input', e => { phase.name = e.target.value; changed(); renderPhaseAllocations(); renderFinancialViews(); });
      $('.phase-start', tr).addEventListener('change', e => { phase.startDate = e.target.value; changed(); render(); });
      $('.phase-end', tr).addEventListener('change', e => { phase.endDate = e.target.value; changed(); render(); });
      $('.remove-definition-phase', tr).addEventListener('click', () => { if (!confirm(`Remove phase "${phase.name || 'Unnamed'}" and its allocations?`)) return; scenario.phases.splice(index, 1); changed(); render(); });
      els.phaseDefinitionBody.appendChild(tr);
    });
  }

  function resourceDetailHtml(resource) {
    const role = roleById(resource?.roleId);
    const cost = protectedCosts.get(String(resource?.id));
    const hasCost = Number.isFinite(cost);
    const marginAtDefault = role && hasCost && role.defaultRate > 0 ? (role.defaultRate - cost) / role.defaultRate * 100 : null;
    const costRow = costVisible(resource) ? `<div class="rp-row"><span>Cost rate</span><b>${hasCost ? currency(cost) + '/hr' : 'Not on file'}</b></div>` : '';
    const marginRow = `<div class="rp-row"><span>Margin @ default</span><b>${pct(marginAtDefault)}</b></div>`;
    // A 1099 with a cost rate on file bills off a multiplier of that cost, not
    // the tier's dollar band -- show both the multiplier policy and the
    // dollar figures it resolves to for this person.
    const range = billingRateRange(resource, role);
    const defaultRow = range?.kind === 'multiplier'
      ? `<div class="rp-row"><span>Default bill rate</span><b>${CONTRACTOR_RATE_MULTIPLIER.default.toFixed(1)}x cost = ${currency(round2(range.base * CONTRACTOR_RATE_MULTIPLIER.default))}/hr</b></div>`
      : `<div class="rp-row"><span>Default bill rate</span><b>${role ? currency(role.defaultRate) + '/hr' : '—'}</b></div>`;
    const rangeRow = range?.kind === 'multiplier'
      ? `<div class="rp-row"><span>Standard range</span><b>${range.min.toFixed(1)}x–${range.max.toFixed(1)}x cost (${currency(round2(range.base * range.min))}–${currency(round2(range.base * range.max))})</b></div>`
      : `<div class="rp-row"><span>Standard range</span><b>${role ? `${currency(role.minimumRate)}–${currency(role.maximumRate)}` : '—'}</b></div>`;
    return `<h4>${escapeHtml(resource?.name || 'Unknown')}</h4><div class="rp-role">${escapeHtml(titleFor(resource))} ${typeBadge(typeKey(resource))}</div>
      ${defaultRow}
      ${rangeRow}
      ${costRow}
      ${marginRow}
      <div class="rp-soon">Capacity &amp; skills profiles coming soon</div>`;
  }
  function showResourcePopover(resource, anchorEvent) {
    $$('.res-pop').forEach(p => p.remove());
    const pop = document.createElement('div');
    pop.className = 'res-pop no-print';
    pop.innerHTML = resourceDetailHtml(resource);
    document.body.appendChild(pop);
    const x = Math.min(anchorEvent.clientX, innerWidth - pop.offsetWidth - 12);
    const y = Math.min(anchorEvent.clientY + 10, innerHeight - pop.offsetHeight - 12);
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
    const dismiss = e => { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('mousedown', dismiss); } };
    setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
  }

  function renderProjectResources() {
    els.projectResourceBody.innerHTML = '';
    els.projectResourceEmpty.hidden = scenario.resourceIds.length > 0;
    sortResourceIds(scenario.resourceIds).forEach(resourceId => {
      const resource = resourceById(resourceId); if (!resource) return;
      const role = roleById(resource.roleId);
      const cost = protectedCosts.get(String(resourceId));
      const hasCost = Number.isFinite(cost);
      const range = billingRateRange(resource, role);
      const isMultiplier = range?.kind === 'multiplier';
      const marginAtDefault = isMultiplier ? (1 - 1 / CONTRACTOR_RATE_MULTIPLIER.default) * 100 : (role && hasCost && role.defaultRate > 0 ? (role.defaultRate - cost) / role.defaultRate * 100 : null);
      const costCell = costCellHtml(resource, cost);
      const marginCell = `<span class="margin-pill ${marginClass(marginAtDefault)}">${pct(marginAtDefault)}</span>`;
      const rangeCell = isMultiplier ? `${range.min.toFixed(1)}x–${range.max.toFixed(1)}x cost (${currency(round2(range.base * range.min))}–${currency(round2(range.base * range.max))})` : (role ? `${currency(role.minimumRate)}–${currency(role.maximumRate)}` : '—');
      const defaultCell = isMultiplier ? `${CONTRACTOR_RATE_MULTIPLIER.default.toFixed(1)}x cost (${currency(round2(range.base * CONTRACTOR_RATE_MULTIPLIER.default))})` : (role ? currency(role.defaultRate) : '—');
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><button class="link-btn res-info" type="button">${escapeHtml(resource.name)}</button></td><td>${typeBadge(typeKey(resource))}</td><td>${escapeHtml(titleFor(resource))}</td><td>${rangeCell}</td><td>${defaultCell}</td><td>${costCell}</td><td>${marginCell}</td><td class="no-print"><button class="icon-btn remove-project-resource" title="Remove resource from scenario">×</button></td>`;
      $('.res-info', tr).addEventListener('click', e => showResourcePopover(resource, e));
      $('.remove-project-resource', tr).addEventListener('click', () => { scenario.resourceIds = scenario.resourceIds.filter(id => String(id) !== String(resourceId)); syncAllAssignments(); changed(); render(); });
      els.projectResourceBody.appendChild(tr);
    });
  }

  function addProjectResource() {
    const available = availableResources();
    if (!available.length) { alert('All available resources are already on the scenario.'); return; }
    const overlay = document.createElement('div');
    overlay.className = 'modal-backdrop';
    overlay.innerHTML = `<div class="modal-card"><div class="section-heading"><div><h2>Add Resource</h2><p class="card-sub">Added to every phase of <strong>${escapeHtml(scenario.name)}</strong> at 0 hrs/week.</p></div><button class="icon-btn" id="cancelResource" title="Close">×</button></div>
      <input id="resourceSearch" type="text" placeholder="Search by name, role, or type…" autocomplete="off" />
      <div class="res-pick-list" id="resPickList"></div></div>`;
    document.body.appendChild(overlay);
    const list = $('#resPickList', overlay), search = $('#resourceSearch', overlay);
    const draw = q => {
      const ql = q.trim().toLowerCase();
      const matches = available.filter(r => !ql || r.name.toLowerCase().includes(ql) || (r.title || '').toLowerCase().includes(ql) || typeKey(r).toLowerCase().includes(ql));
      list.innerHTML = matches.length ? '' : '<div class="combo-empty">No matching resources.</div>';
      matches.forEach(r => {
        const role = roleById(r.roleId);
        const cost = protectedCosts.get(String(r.id));
        const costText = costVisible(r) ? (Number.isFinite(cost) ? currency(cost) + '/hr' : 'n/a') : null;
        const range = billingRateRange(r, role);
        const billText = range?.kind === 'multiplier' ? `${CONTRACTOR_RATE_MULTIPLIER.default.toFixed(1)}x cost (${currency(round2(range.base * CONTRACTOR_RATE_MULTIPLIER.default))}/hr)` : (role ? currency(role.defaultRate) + '/hr' : '—');
        const btn = document.createElement('button');
        btn.className = 'res-pick';
        btn.innerHTML = `<span class="rp-name">${escapeHtml(r.name)}</span><span>${typeBadge(typeKey(r))}</span><span class="rp-sub">${escapeHtml(titleFor(r))} · bill ${billText}${costText ? ' · cost ' + costText : ''}</span>`;
        btn.addEventListener('click', () => { scenario.resourceIds.push(String(r.id)); scenario.resourceIds = sortResourceIds(scenario.resourceIds); syncAllAssignments(); changed(); overlay.remove(); render(); });
        list.appendChild(btn);
      });
    };
    draw(''); search.focus();
    search.addEventListener('input', e => draw(e.target.value));
    $('#cancelResource', overlay).addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  }

  function renderPhaseAllocations() {
    els.phases.innerHTML = '';
    if (!scenario.phases.length) { els.phases.innerHTML = '<div class="empty-state">Define at least one project phase first.</div>'; return; }
    scenario.phases.forEach(phase => {
      const node = $('#phaseAllocationTemplate').content.cloneNode(true), card = $('.phase-card', node);
      card.dataset.phaseId = phase.id;
      $('.allocation-phase-name', card).textContent = phase.name || 'Unnamed Phase';
      $('.allocation-phase-dates', card).textContent = `${formatDate(phase.startDate)} – ${formatDate(phase.endDate)}`;
      $('.phase-weeks', card).textContent = number(phaseWeeks(phase), 2);
      const tbody = $('.resource-body', card);
      if (!scenario.resourceIds.length) {
        const tr = document.createElement('tr');
        tr.innerHTML = '<td colspan="8" class="allocation-empty">Add resources on the Team view. They will automatically appear here.</td>';
        tbody.appendChild(tr);
      } else {
        phase.assignments.forEach(a => { const rowNode = $('#resourceAllocationTemplate').content.cloneNode(true); populateAllocationRow($('.resource-row', rowNode), phase, a); tbody.appendChild(rowNode); });
      }
      const pc = phaseCalc(phase);
      $('.phase-total', card).textContent = `${number(pc.hours)} hrs · ${currency(pc.revenue)} revenue · ${pct(pc.marginPct)} gross margin`;
      const invalidDates = phase.startDate && phase.endDate && new Date(phase.endDate) < new Date(phase.startDate);
      $('.phase-warning', card).textContent = invalidDates ? 'End date must be on or after start date.' : '';
      els.phases.appendChild(node);
    });
  }

  function populateAllocationRow(row, phase, a) {
    const resource = resourceById(a.resourceId), role = roleById(resource?.roleId);
    $('.resource-name', row).textContent = resource?.name || 'Unknown resource';
    $('.resource-name', row).addEventListener('click', e => showResourcePopover(resource, e));
    $('.role-name', row).textContent = titleFor(resource);
    const hoursInput = $('.hours-week', row), vacationInput = $('.vacation-days', row), rateInput = $('.billing-rate', row), slider = $('.rate-slider', row);
    hoursInput.value = Number(a.hoursPerWeek || 0);
    vacationInput.value = Number(a.vacationDays || 0);
    rateInput.value = Number(a.billingRate || 0);
    const range = billingRateRange(resource, role);
    if (range?.kind === 'multiplier') { slider.min = range.min; slider.max = range.max; slider.step = 0.01; slider.disabled = false; $('.rate-min', row).textContent = `${range.min.toFixed(1)}x`; $('.rate-max', row).textContent = `${range.max.toFixed(1)}x`; }
    else if (range) { slider.min = range.min; slider.max = range.max; slider.step = 1; slider.disabled = false; $('.rate-min', row).textContent = currency(range.min); $('.rate-max', row).textContent = currency(range.max); }
    else { slider.disabled = true; $('.rate-min', row).textContent = '—'; $('.rate-max', row).textContent = '—'; }
    updateAllocationRow(row, phase, a);
    hoursInput.addEventListener('input', e => { a.hoursPerWeek = Number(e.target.value || 0); changed(); updateAllocationRow(row, phase, a); recalcOnly(); });
    vacationInput.addEventListener('input', e => { a.vacationDays = Number(e.target.value || 0); changed(); updateAllocationRow(row, phase, a); recalcOnly(); });
    rateInput.addEventListener('input', e => { a.billingRate = Number(e.target.value || 0); changed(); updateAllocationRow(row, phase, a); recalcOnly(); });
    slider.addEventListener('input', e => {
      const r = billingRateRange(resource, role);
      a.billingRate = r?.kind === 'multiplier' ? round2(r.base * Number(e.target.value)) : Number(e.target.value);
      rateInput.value = a.billingRate; changed(); updateAllocationRow(row, phase, a); recalcOnly();
    });
  }

  function updateAllocationRow(row, phase, a) {
    const resource = resourceById(a.resourceId), role = roleById(resource?.roleId), calc = assignmentCalc(phase, a);
    $('.row-hours', row).textContent = number(calc.hours);
    $('.row-revenue', row).textContent = currency(calc.revenue);
    const pill = $('.margin-pill', row);
    pill.textContent = pct(calc.marginPct); pill.className = `margin-pill ${marginClass(calc.marginPct)}`; pill.removeAttribute('title');
    const msg = $('.rate-message', row), sliderStatus = $('.slider-status', row), slider = $('.rate-slider', row);
    msg.className = 'rate-message'; sliderStatus.className = 'slider-status';
    const range = billingRateRange(resource, role);
    if (!range) { msg.textContent = ''; sliderStatus.textContent = ''; return; }
    const rate = Number(a.billingRate || 0);
    if (range.kind === 'multiplier') {
      // 1099 billing rate is a multiplier of their own cost rate -- show both
      // the multiplier and the dollar cost it resolves to.
      const multiplier = range.base > 0 ? rate / range.base : 0;
      const clamped = Math.min(range.max, Math.max(range.min, multiplier));
      slider.value = clamped;
      const outOfRange = multiplier < range.min || multiplier > range.max;
      slider.classList.toggle('out-of-range', outOfRange);
      if (multiplier < range.min) { msg.textContent = `Below ${range.min.toFixed(1)}x minimum (cost ${currency(range.base)}/hr)`; msg.classList.add('low'); sliderStatus.textContent = `↓ below ${range.min.toFixed(1)}x`; sliderStatus.classList.add('low'); }
      else if (multiplier > range.max) { msg.textContent = `Above ${range.max.toFixed(1)}x maximum (cost ${currency(range.base)}/hr)`; msg.classList.add('high'); sliderStatus.textContent = `↑ above ${range.max.toFixed(1)}x`; sliderStatus.classList.add('high'); }
      else { msg.textContent = `Within range (cost ${currency(range.base)}/hr)`; msg.classList.add('ok'); sliderStatus.textContent = `${multiplier.toFixed(2)}x selected`; sliderStatus.classList.add('ok'); }
    } else {
      const clamped = Math.min(range.max, Math.max(range.min, rate));
      slider.value = clamped;
      slider.classList.toggle('out-of-range', rate < range.min || rate > range.max);
      if (rate < range.min) { msg.textContent = `Below minimum by ${currency(range.min - rate)}`; msg.classList.add('low'); sliderStatus.textContent = `↓ ${currency(rate)} is below range`; sliderStatus.classList.add('low'); }
      else if (rate > range.max) { msg.textContent = `Above maximum by ${currency(rate - range.max)}`; msg.classList.add('high'); sliderStatus.textContent = `↑ ${currency(rate)} is above range`; sliderStatus.classList.add('high'); }
      else { msg.textContent = 'Within range'; msg.classList.add('ok'); sliderStatus.textContent = `${currency(rate)} selected`; sliderStatus.classList.add('ok'); }
    }
  }

  function changed() { dirty = true; els.saveStatus.textContent = 'Unsaved changes'; els.saveStatus.classList.add('dirty'); }
  function markSaved(text = 'Saved') { dirty = false; els.saveStatus.textContent = text; els.saveStatus.classList.remove('dirty'); }

  // ============================================================
  // SCENARIOS
  // ============================================================

  function scenarioMetaFor(id) { return scenariosMeta.find(s => String(s.id) === String(id)); }

  function renderScenarioList() {
    const wrap = els.scenarioListWrap;
    const cards = [];
    const rows = [...scenariosMeta];
    // The active scenario may be unsaved (no id yet) — surface it in the list too.
    if (!scenario.id) rows.unshift({ id: null, name: scenario.name, notes: scenario.notes, is_preferred: scenario.isPreferred, archived: false, updated_at: null, unsaved: true });
    rows.sort((a, b) => (a.archived === b.archived) ? 0 : a.archived ? 1 : -1);
    rows.forEach(meta => {
      const isActive = (meta.id == null && !scenario.id) || String(meta.id) === String(scenario.id);
      const cmp = compareData?.rows?.find(r => String(r.id) === String(meta.id));
      const kpis = cmp
        ? `<div class="sc-kpis"><div class="sc-kpi"><span>${cmp.contract ? 'Price' : 'Revenue'}</span><b>${currencyCompact(cmp.revenue)}</b></div><div class="sc-kpi"><span>Project Margin</span><b>${currencyCompact(cmp.margin)}</b></div><div class="sc-kpi"><span>Project Margin %</span><b>${pct(cmp.marginPct)}</b></div></div>`
        : (meta.unsaved ? '<div class="sc-kpis"><div class="sc-kpi"><span>Status</span><b>Not saved yet</b></div></div>' : '');
      const badges = [
        isActive ? '<span class="sc-badge active">ACTIVE</span>' : '',
        meta.is_preferred ? '<span class="sc-badge preferred">★ PREFERRED</span>' : '',
        meta.archived ? '<span class="sc-badge">ARCHIVED</span>' : '',
        meta.updated_at ? `<span class="sc-badge">Updated ${formatStamp(meta.updated_at)}</span>` : ''
      ].filter(Boolean).join('');
      const div = document.createElement('div');
      div.className = `scenario-card${isActive ? ' active-scenario' : ''}${meta.archived ? ' archived' : ''}`;
      div.innerHTML = `<div class="sc-head"><h4>${escapeHtml(meta.name)}</h4></div>
        <div class="sc-badges">${badges}</div>${kpis}
        <div class="sc-notes">${escapeHtml((isActive ? scenario.notes : meta.notes) || 'No scenario notes.')}</div>
        <div class="sc-actions">
          <button class="btn small sc-preferred-btn ${meta.is_preferred ? 'is-preferred secondary' : 'primary'}" ${meta.is_preferred ? 'disabled' : ''} title="${meta.id ? '' : 'Save the scenario before setting it as preferred'}" ${meta.id ? '' : 'disabled'}>${meta.is_preferred ? '★ Preferred Scenario' : 'Set to Preferred'}</button>
          ${isActive ? '' : `<button class="btn secondary small sc-open">Open</button>`}
          <button class="btn secondary small sc-rename">Rename</button>
          ${meta.id && !isActive ? `<button class="btn ${meta.archived ? 'secondary' : 'danger'} small sc-archive">${meta.archived ? 'Unarchive' : 'Archive'}</button>` : ''}
        </div>`;
      $('.sc-preferred-btn', div)?.addEventListener('click', () => setPreferredScenario(meta.id));
      $('.sc-open', div)?.addEventListener('click', () => switchScenario(meta.id));
      $('.sc-rename', div)?.addEventListener('click', async () => {
        const name = await textPrompt({ title: 'Rename Scenario', value: meta.name, confirmLabel: 'Rename' });
        if (!name) return;
        if (isActive) { scenario.name = name; changed(); }
        if (meta.id) { await supabase.from('scenarios').update({ name, updated_at: new Date().toISOString() }).eq('id', meta.id); const m = scenarioMetaFor(meta.id); if (m) m.name = name; }
        render();
      });
      $('.sc-archive', div)?.addEventListener('click', async () => {
        const next = !meta.archived;
        if (next && meta.is_preferred) { alert('The preferred scenario cannot be archived. Set another scenario as preferred first.'); return; }
        await supabase.from('scenarios').update({ archived: next, updated_at: new Date().toISOString() }).eq('id', meta.id);
        const m = scenarioMetaFor(meta.id); if (m) m.archived = next;
        renderScenarioList();
      });
      cards.push(div);
    });
    wrap.innerHTML = '';
    if (!cards.length) wrap.innerHTML = '<div class="empty-state">No scenarios yet. Save the project to create the first one.</div>';
    cards.forEach(c => wrap.appendChild(c));
    renderCompare();
  }

  async function setPreferredScenario(id) {
    if (!id) return;
    if (!project.id) { alert('Save the project first.'); return; }
    try {
      await supabase.from('scenarios').update({ is_preferred: false }).eq('project_id', project.id).eq('is_preferred', true);
      const { error } = await supabase.from('scenarios').update({ is_preferred: true, updated_at: new Date().toISOString() }).eq('id', id);
      if (error) throw error;
      scenariosMeta.forEach(m => { m.is_preferred = String(m.id) === String(id); });
      scenario.isPreferred = String(scenario.id) === String(id);
      renderContext(); renderScenarioList();
    } catch (err) { console.error(err); alert(`Could not set preferred scenario: ${err.message}`); }
  }

  function confirmDiscardIfDirty() { return !dirty || confirm('You have unsaved changes on the active scenario. Discard them?'); }

  async function switchScenario(id) {
    if (!id || String(id) === String(scenario.id)) return;
    if (!confirmDiscardIfDirty()) return;
    try {
      await loadScenarioFromDb(id);
      markSaved('Loaded');
      render();
    } catch (err) { console.error(err); alert(`Could not load scenario: ${err.message}`); }
  }

  async function newScenario(clone) {
    if (!confirmDiscardIfDirty()) return;
    const name = await textPrompt({ title: clone ? 'Clone Scenario' : 'New Blank Scenario', sub: clone ? `Copies team, phases, and allocations from "${scenario.name}".` : 'Starts with an empty team and a single Discovery phase.', placeholder: 'e.g., FTE-Heavy Mix', confirmLabel: 'Create' });
    if (!name) return;
    if (clone) {
      scenario = {
        id: null, name, notes: scenario.notes, isPreferred: false, archived: false,
        fixedFeePrice: scenario.fixedFeePrice,
        resourceIds: [...scenario.resourceIds],
        phases: scenario.phases.map(ph => ({ id: cryptoId(), name: ph.name, startDate: ph.startDate, endDate: ph.endDate, assignments: ph.assignments.map(a => ({ id: cryptoId(), resourceId: a.resourceId, hoursPerWeek: a.hoursPerWeek, vacationDays: a.vacationDays, billingRate: a.billingRate })) })),
        feeAddons: (scenario.feeAddons || []).map(a => ({ id: cryptoId(), name: a.name, feeType: a.feeType, cost: a.cost, marginPct: a.marginPct }))
      };
    } else {
      scenario = createBlankScenario(name, false);
    }
    changed();
    render();
    showView('allocations');
  }

  // ---------- comparison ----------
  async function refreshCompareData() {
    if (!project.id) { compareData = null; renderCompare(); return; }
    try {
      const { data: scens, error } = await supabase.from('scenarios').select('*').eq('project_id', project.id).order('created_at');
      if (error) throw error;
      scenariosMeta = scens.map(s => ({ id: s.id, name: s.name, notes: s.notes, is_preferred: s.is_preferred, archived: s.archived, updated_at: s.updated_at, fixed_fee_price: s.fixed_fee_price }));
      const active = scens.filter(s => !s.archived);
      const ids = active.map(s => s.id);
      let phases = [], assignments = [], addons = [];
      if (ids.length) {
        const { data: phRows, error: phErr } = await supabase.from('phases').select('*').in('scenario_id', ids).order('sort_order');
        if (phErr) throw phErr;
        phases = phRows;
        const phaseIds = phases.map(p => p.id);
        if (phaseIds.length) {
          const { data: aRows, error: aErr } = await supabase.from('assignments').select('*').in('phase_id', phaseIds);
          if (aErr) throw aErr;
          assignments = aRows;
        }
        const { data: faRows, error: faErr } = await supabase.from('scenario_fee_addons').select('*').in('scenario_id', ids);
        if (faErr) throw faErr;
        addons = faRows;
      }
      compareData = {
        rows: active.map(s => {
          const sPhases = phases.filter(p => p.scenario_id === s.id).map(p => ({
            id: p.id, name: p.name, startDate: p.start_date || '', endDate: p.end_date || '',
            assignments: assignments.filter(a => a.phase_id === p.id).map(a => ({ resourceId: String(a.resource_id), hoursPerWeek: Number(a.hours_per_week || 0), vacationDays: Number(a.vacation_days || 0), billingRate: Number(a.billing_rate || 0) }))
          }));
          const sAddons = addons.filter(a => a.scenario_id === s.id).map(a => ({ id: a.id, name: a.name, feeType: a.fee_type, cost: Number(a.cost || 0), marginPct: Number(a.margin_pct || 0) }));
          const resourceIds = [...new Set(sPhases.flatMap(p => p.assignments.map(a => a.resourceId)))];
          const t = effectiveCalc(sPhases, s.fixed_fee_price, sAddons);
          const split = typeSplit(sPhases, resourceIds);
          const fte = split.find(x => x.type === 'FTE'), c99 = split.find(x => x.type === '1099');
          return { id: s.id, name: s.name, preferred: s.is_preferred, notes: s.notes, ...t, fteHours: fte?.hours || 0, c99Hours: c99?.hours || 0, fteCount: fte?.people || 0, c99Count: c99?.people || 0, people: resourceIds.length };
        })
      };
    } catch (err) { console.error(err); compareData = null; }
    renderScenarioList();
  }

  function renderCompare() {
    const table = els.compareTable, chartEl = els.chartCompareBars;
    const rows = compareData?.rows || [];
    if (rows.length < 2) {
      $('thead', table).innerHTML = ''; $('tbody', table).innerHTML = '';
      chartEl.innerHTML = '';
      els.compareHint.textContent = rows.length === 0 ? 'Save the project to enable comparison.' : 'Save at least two scenarios to compare them side by side.';
      return;
    }
    els.compareHint.textContent = 'Comparison uses each scenario’s last saved state. Save the active scenario to refresh its numbers.';
    const bestMargin = Math.max(...rows.map(r => r.marginPct ?? -Infinity));
    $('thead', table).innerHTML = `<tr><th>Metric</th>${rows.map(r => `<th class="${r.preferred ? 'pref-col' : ''}">${r.preferred ? '★ ' : ''}${escapeHtml(r.name)}</th>`).join('')}</tr>`;
    const line = (label, fn, cls = () => '') => `<tr><td>${label}</td>${rows.map(r => `<td class="${[r.preferred ? 'pref-col' : '', cls(r)].join(' ')}">${fn(r)}</td>`).join('')}</tr>`;
    const targetRows = [];
    if (project.targetRevenue != null) targetRows.push(line(`Vs target revenue (${currencyCompact(project.targetRevenue)})`, r => { const d = r.revenue - project.targetRevenue; return `${d >= 0 ? '+' : '−'}${currencyCompact(Math.abs(d))}`; }, r => r.revenue >= project.targetRevenue ? 'best' : ''));
    if (project.targetMargin != null) targetRows.push(line(`Vs target margin (${number(project.targetMargin, 1)}%)`, r => r.marginPct == null ? '—' : `${r.marginPct >= project.targetMargin ? '+' : ''}${number(r.marginPct - project.targetMargin, 1)}pt`, r => (r.marginPct ?? -1) >= project.targetMargin ? 'best' : ''));
    $('tbody', table).innerHTML = [
      line('Team size', r => `${r.people} <small style="color:var(--grey-400)">(${r.fteCount} FTE / ${r.c99Count} 1099)</small>`),
      line('Hours', r => number(r.hours, 0)),
      line('FTE vs 1099 hours', r => r.hours > 0 ? `${number(r.fteHours / r.hours * 100, 0)}% / ${number(r.c99Hours / r.hours * 100, 0)}%` : '—'),
      line(rows.some(r => r.contract) ? 'Revenue / Price' : 'Revenue', r => currency(r.revenue)),
      line('Cost', r => currency(r.cost)),
      line('Project Margin $', r => currency(r.margin)),
      line('Project Margin %', r => `<span class="margin-pill ${marginClass(r.marginPct)}">${pct(r.marginPct)}</span>`, r => (r.marginPct ?? -Infinity) === bestMargin ? 'best' : ''),
      ...targetRows
    ].join('');
    renderGroupedBars(chartEl, {
      groups: rows.map(r => ({ label: (r.preferred ? '★ ' : '') + r.name, values: [r.revenue, r.cost, r.margin] })),
      series: [{ name: 'Revenue', color: VIZ.blue }, { name: 'Cost', color: VIZ.teal }, { name: 'Project Margin', color: VIZ.green }]
    });
  }

  function openScenarioSwitcher() {
    const active = scenariosMeta.filter(s => !s.archived);
    if (!active.length && scenario.id == null) { showView('scenarios'); return; }
    const overlay = document.createElement('div');
    overlay.className = 'modal-backdrop';
    overlay.innerHTML = `<div class="modal-card"><div class="section-heading"><div><div class="eyebrow dark">SCENARIOS</div><h2>Switch Scenario</h2></div><button class="icon-btn" id="swClose" title="Close">×</button></div><div class="project-picker-list" id="swList"></div><div class="modal-actions"><button class="btn secondary" id="swManage">Manage Scenarios</button></div></div>`;
    document.body.appendChild(overlay);
    const list = $('#swList', overlay);
    active.forEach(meta => {
      const isActive = String(meta.id) === String(scenario.id);
      const btn = document.createElement('button');
      btn.className = 'picker-item';
      btn.innerHTML = `<span><span class="pi-name">${meta.is_preferred ? '★ ' : ''}${escapeHtml(meta.name)}${isActive ? ' (active)' : ''}</span><span class="pi-meta">${escapeHtml(meta.notes || '')}</span></span><span class="pi-date">${formatStamp(meta.updated_at)}</span>`;
      btn.addEventListener('click', async () => { overlay.remove(); await switchScenario(meta.id); });
      list.appendChild(btn);
    });
    $('#swClose', overlay).addEventListener('click', () => overlay.remove());
    $('#swManage', overlay).addEventListener('click', () => { overlay.remove(); showView('scenarios'); });
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  }

  // ============================================================
  // REPORT
  // ============================================================

  function renderReport() {
    const t = projectCalc(), generated = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
    const rs = riskScore();
    const phaseRows = scenario.phases.map(ph => { const c = phaseCalc(ph); return `<tr><td>${escapeHtml(ph.name)}</td><td>${escapeHtml(formatDate(ph.startDate))}</td><td>${escapeHtml(formatDate(ph.endDate))}</td><td class="num">${number(c.weeks, 2)}</td><td class="num">${number(c.hours)}</td><td class="num">${currency(c.revenue)}</td><td class="num">${currency(c.cost)}</td><td class="num">${currency(c.margin)}</td><td class="num">${pct(c.marginPct)}</td></tr>`; }).join('');
    const tw = totalsForPhases(scenario.phases);
    const resourceRows = resourceSummaryRows().map(r => {
      const costCell = costVisible(resourceById(r.id)) ? currency(r.cost) : '—';
      return `<tr><td>${escapeHtml(r.resource)}</td><td>${escapeHtml(r.type === 'Other' ? '—' : r.type)}</td><td>${escapeHtml(r.title)}</td><td class="num">${number(r.hours)}</td><td class="num">${currency(r.revenue)}</td><td class="num">${costCell}</td><td class="num">${currency(r.margin)}</td><td class="num">${pct(r.marginPct)}</td></tr>`;
    }).join('');
    const splitRows = typeSplit().map(s => `<tr><td>${escapeHtml(typeLabel(s.type))}</td><td class="num">${s.people}</td><td class="num">${number(s.hours)}</td><td class="num">${currency(s.revenue)}</td><td class="num">${currency(s.cost)}</td><td class="num">${currency(s.margin)}</td><td class="num">${pct(s.marginPct)}</td></tr>`).join('');
    const detail = scenario.phases.map(ph => `<div class="report-phase"><h3>${escapeHtml(ph.name || 'Unnamed Phase')}</h3><div class="report-sub">${escapeHtml(formatDate(ph.startDate))} - ${escapeHtml(formatDate(ph.endDate))} · ${number(phaseWeeks(ph), 2)} planning weeks</div><table><thead><tr><th>Resource</th><th>Title</th><th class="num">Hours/Wk</th><th class="num">Bill Rate</th><th class="num">Total Hours</th><th class="num">Revenue</th><th class="num">Gross Margin</th><th class="num">Gross Margin %</th></tr></thead><tbody>${ph.assignments.map(a => { const r = resourceById(a.resourceId), c = assignmentCalc(ph, a); return `<tr><td>${escapeHtml(r?.name || 'Unknown')}</td><td>${escapeHtml(titleFor(r))}</td><td class="num">${number(a.hoursPerWeek)}</td><td class="num">${currency(a.billingRate)}</td><td class="num">${number(c.hours)}</td><td class="num">${currency(c.revenue)}</td><td class="num">${currency(c.margin)}</td><td class="num">${pct(c.marginPct)}</td></tr>`; }).join('')}</tbody></table></div>`).join('');
    const targetBits = [];
    if (project.targetRevenue != null) targetBits.push(`Target revenue ${currency(project.targetRevenue)}`);
    if (project.targetMargin != null) targetBits.push(`Target margin ${number(project.targetMargin, 1)}%`);
    const notesBlock = (project.notes || scenario.notes || project.assessment?.notes)
      ? `<div class="report-two-col">${project.notes ? `<div><h2>Project Notes</h2><div class="report-notes">${escapeHtml(project.notes)}</div></div>` : ''}${scenario.notes ? `<div><h2>Scenario Notes</h2><div class="report-notes">${escapeHtml(scenario.notes)}</div></div>` : ''}</div>` : '';
    const mdName = mdEligibleResources().find(r => String(r.id) === String(project.mdResourceId))?.name;
    const pmName = pmEligibleResources().find(r => String(r.id) === String(project.pmResourceId))?.name;
    const ownerBits = [
      project.createdByName || project.createdByEmail ? `Created by ${project.createdByName || project.createdByEmail}` : '',
      mdName ? `MD: ${mdName}` : '', pmName ? `PM: ${pmName}` : ''
    ].filter(Boolean).join(' &middot; ');
    let reportAddonBase = feeAddonBaseStart(scenario.phases, scenario.fixedFeePrice);
    let markupTotal = 0, discountTotal = 0, passThroughTotal = 0;
    const addonRows = (scenario.feeAddons || []).map(a => {
      const isAdjustment = a.feeType === 'discount' || a.feeType === 'markup';
      const baseAtRow = reportAddonBase;
      const c = feeAddonCalc(a, baseAtRow);
      if (isAdjustment) reportAddonBase += c.revenue;
      if (a.feeType === 'markup') markupTotal += c.revenue; else if (a.feeType === 'discount') discountTotal += c.revenue; else passThroughTotal += c.cost;
      if (!(a.name || '').trim()) return '';
      const typeText = a.feeType === 'discount' ? `Discount (${number(a.marginPct, 1)}%)` : a.feeType === 'markup' ? `Markup (${number(a.marginPct, 1)}%)` : 'Pass-Through';
      return `<tr><td>${escapeHtml(a.name)}</td><td>${typeText}</td><td class="num">${currency(c.cost)}</td><td class="num">${currency(c.revenue)}</td><td class="num">${currency(c.margin)}</td></tr>`;
    }).filter(Boolean).join('');
    const addonsBlock = addonRows ? `<h2>Additional Fee Add-Ons</h2><table><thead><tr><th>Item</th><th>Type</th><th class="num">Cost</th><th class="num">Client Price</th><th class="num">Price Adjustment</th></tr></thead><tbody>${addonRows}</tbody></table>` : '';
    // Bridge from labor-only Gross Margin (the phase/resource tables) to the
    // headline Project Margin, which also carries the fixed-fee price and the
    // fee add-ons. Pass-through lines add equal revenue and cost, so they move
    // Project Margin % but not Project Margin $.
    const bridgeLine = (label, amount, marginPct) => `<tr><td>${label}</td><td class="num">${currency(amount)}</td><td class="num">${marginPct === undefined ? '' : pct(marginPct)}</td></tr>`;
    const bridgeRows = [
      bridgeLine('Gross Margin (revenue minus labor cost)', tw.margin, tw.revenue > 0 ? tw.margin / tw.revenue * 100 : null),
      t.contract ? bridgeLine('Fixed-fee price adjustment (contract price minus bottom-up build)', t.revenue - t.addonRevenue - t.bottomUp) : '',
      markupTotal ? bridgeLine('Markups', markupTotal) : '',
      discountTotal ? bridgeLine('Discounts', discountTotal) : ''
    ].join('');
    const bridgeBlock = `<h2>Gross Margin to Project Margin</h2>
      <table><thead><tr><th>Line</th><th class="num">Amount</th><th class="num">Margin %</th></tr></thead><tbody>${bridgeRows}</tbody><tfoot><tr><th>Project Margin</th><th class="num">${currency(t.margin)}</th><th class="num">${pct(t.marginPct)}</th></tr></tfoot></table>
      <p class="report-note">Gross Margin is revenue minus labor cost. The phase, workforce, resource and allocation tables use it. Project Margin is the total client price minus all costs, including fee add-ons.${passThroughTotal ? ` Pass-through costs (${currency(passThroughTotal)}) bill at cost. They do not change Project Margin $, but they lower Project Margin %.` : ''}</p>`;
    els.reportView.innerHTML = `
      <div class="report-topbar"></div>
      <div class="report-header">
        <div>
          <div class="report-brand"><img src="thrivence-mark.png" alt="" aria-hidden="true"><div class="report-brand-words"><div class="report-brand-name">THRIVENCE</div><div class="report-brand-sub">CONSULTING</div></div></div>
          <div class="report-kicker">INTERNAL PRICING REPORT</div>
          <h1>${escapeHtml(project.name || 'Untitled Project')}</h1>
          <p class="report-client">${escapeHtml(project.clientName || 'Client not specified')}</p>
          ${project.description ? `<p class="report-description">${escapeHtml(project.description)}</p>` : ''}
        </div>
        <div class="report-meta">
          <strong>Scenario: ${escapeHtml(scenario.name)}${scenario.isPreferred ? ' ★' : ''}</strong>
          <span>Generated ${escapeHtml(generated)}</span>
          ${ownerBits ? `<span>${ownerBits}</span>` : ''}
          <div class="report-chips"><span class="report-chip">${escapeHtml(TYPE_LABELS[project.projectType] || '')}</span>${rs ? `<span class="report-chip">Complexity ${number(rs.score, 1)} · ${rs.band}</span>` : ''}${targetBits.map(b => `<span class="report-chip">${escapeHtml(b)}</span>`).join('')}</div>
        </div>
      </div>
      <div class="report-metrics">
        <div><span>Hours</span><strong>${number(t.hours)}</strong></div>
        <div><span>${t.contract ? 'Contract Price' : 'Client Price'}</span><strong>${currency(t.revenue)}</strong></div>
        <div><span>Cost</span><strong>${currency(t.cost)}</strong></div>
        <div><span>Project Margin</span><strong>${currency(t.margin)}</strong></div>
        <div><span>Project Margin %</span><strong>${pct(t.marginPct)}</strong></div>
        <div><span>Avg. Bill Rate</span><strong>${currency(t.avgBillRate)}</strong></div>
      </div>
      ${bridgeBlock}
      <h2>Phase Summary</h2>
      <table><thead><tr><th>Phase</th><th>Start</th><th>End</th><th class="num">Weeks</th><th class="num">Hours</th><th class="num">Revenue</th><th class="num">Cost</th><th class="num">Gross Margin</th><th class="num">Gross Margin %</th></tr></thead><tbody>${phaseRows}</tbody><tfoot><tr><th>Total</th><th></th><th></th><th class="num">${number(tw.weeks, 2)}</th><th class="num">${number(tw.hours)}</th><th class="num">${currency(tw.revenue)}</th><th class="num">${currency(tw.cost)}</th><th class="num">${currency(tw.margin)}</th><th class="num">${pct(tw.revenue > 0 ? tw.margin / tw.revenue * 100 : null)}</th></tr></tfoot></table>
      <h2>Workforce Economics — FTE vs 1099</h2>
      <table><thead><tr><th>Workforce</th><th class="num">People</th><th class="num">Hours</th><th class="num">Revenue</th><th class="num">Cost</th><th class="num">Gross Margin</th><th class="num">Gross Margin %</th></tr></thead><tbody>${splitRows}</tbody></table>
      <h2>Resource Summary</h2>
      <table><thead><tr><th>Resource</th><th>Type</th><th>Title</th><th class="num">Hours</th><th class="num">Revenue</th><th class="num">Cost</th><th class="num">Gross Margin</th><th class="num">Gross Margin %</th></tr></thead><tbody>${resourceRows}</tbody></table>
      ${addonsBlock}
      ${notesBlock}
      <h2>Detailed Phase Allocations</h2>${detail}
      <div class="report-footer">Thrivence Consulting &middot; Confidential internal pricing information</div>`;
  }
  function exportReport() { renderReport(); setTimeout(() => window.print(), 50); }
  window.addEventListener('beforeprint', () => { if (project && scenario) renderReport(); });

  // ============================================================
  // SUPABASE PERSISTENCE
  // ============================================================

  async function loadResourcesAndRoles() {
    const { data: roles, error: rolesErr } = await supabase.from('roles').select('*').order('sort_order');
    if (rolesErr) throw rolesErr;
    config.roles = roles.map(r => ({ id: r.id, name: r.name, costRate: Number(r.cost_rate), minimumRate: Number(r.minimum_rate), maximumRate: Number(r.maximum_rate), defaultRate: Number(r.default_rate), sortOrder: Number(r.sort_order || 0) }));
    const { data: resources, error: resErr } = await supabase.from('resources').select('*').eq('active', true);
    if (resErr) throw resErr;
    config.resources = resources.map(r => ({ id: String(r.id), name: r.name, title: r.title || '', roleId: r.role_id, resourceType: r.resource_type || '', costRate: r.cost_rate, isMdApprover: !!r.is_md_approver, isPm: !!r.is_pm })).sort(compareResourcesFn);
    // FTEs cost at their tier's rate (no individual pay/cost is ever stored
    // for them). 1099 contractors cost at their own negotiated rate instead.
    // A missing rate either way would compute as a 0 cost and report a 100%
    // margin instead of an error, so track these to warn rather than quietly
    // overstating profitability.
    protectedCosts = new Map(resources.map(r => [String(r.id), resolveCostRate(r.resource_type, r.cost_rate, roleById(r.role_id)?.costRate)]));
    missingCostRates = new Set(resources.filter(r => !Number.isFinite(resolveCostRate(r.resource_type, r.cost_rate, roleById(r.role_id)?.costRate))).map(r => String(r.id)));
  }

  async function loadClients() {
    const { data, error } = await supabase.from('clients').select('id,name').order('name');
    if (error) throw error;
    clients = data;
    const { data: pc } = await supabase.from('projects').select('client_id');
    clientProjectCounts = new Map();
    (pc || []).forEach(row => { if (row.client_id) clientProjectCounts.set(String(row.client_id), (clientProjectCounts.get(String(row.client_id)) || 0) + 1); });
  }

  async function listSavedProjects() {
    const { data, error } = await supabase.from('projects').select('id,name,client,project_type,updated_at,client_id,clients(name),scenarios(count)').order('updated_at', { ascending: false });
    if (error) throw error;
    return data.map(p => ({ ...p, clientName: p.clients?.name || p.client || '', scenarioCount: p.scenarios?.[0]?.count ?? 0 }));
  }

  async function loadProjectFromDb(projectId) {
    const { data: proj, error: projErr } = await supabase.from('projects').select('*, clients(name)').eq('id', projectId).single();
    if (projErr) throw projErr;
    const { data: assess } = await supabase.from('complexity_assessments').select('*').eq('project_id', projectId).maybeSingle();
    const assessment = Object.fromEntries(INTAKE_DIMS.map(d => [d.key, assess?.[d.key] ?? null]).concat([['notes', assess?.notes || '']]));
    project = {
      id: proj.id, name: proj.name || '', clientId: proj.client_id, clientName: proj.clients?.name || proj.client || '',
      description: proj.description || '',
      projectType: proj.project_type || 'time_materials',
      targetRevenue: proj.target_revenue != null ? Number(proj.target_revenue) : null,
      targetMargin: proj.target_margin != null ? Number(proj.target_margin) : null,
      notes: proj.notes || '',
      createdByEmail: proj.created_by_email || null, createdByName: proj.created_by_name || null, createdAt: proj.created_at || null,
      lastEditedByEmail: proj.last_edited_by_email || null, lastEditedByName: proj.last_edited_by_name || null, lastEditedAt: proj.last_edited_at || null,
      mdResourceId: proj.md_resource_id || null, pmResourceId: proj.pm_resource_id || null,
      assessment
    };
    const { data: scens, error: scErr } = await supabase.from('scenarios').select('*').eq('project_id', projectId).order('created_at');
    if (scErr) throw scErr;
    scenariosMeta = scens.map(s => ({ id: s.id, name: s.name, notes: s.notes, is_preferred: s.is_preferred, archived: s.archived, updated_at: s.updated_at, fixed_fee_price: s.fixed_fee_price }));
    const pick = scens.find(s => s.is_preferred && !s.archived) || scens.find(s => !s.archived) || scens[0];
    if (pick) await loadScenarioFromDb(pick.id);
    else scenario = createBlankScenario();
    compareData = null;
    refreshCompareData();
    markSaved('Loaded');
    render();
  }

  async function loadScenarioFromDb(scenarioId) {
    const { data: s, error: sErr } = await supabase.from('scenarios').select('*').eq('id', scenarioId).single();
    if (sErr) throw sErr;
    const { data: phases, error: phaseErr } = await supabase.from('phases').select('*').eq('scenario_id', scenarioId).order('sort_order');
    if (phaseErr) throw phaseErr;
    const { data: teamRows, error: teamErr } = await supabase.from('scenario_resources').select('resource_id').eq('scenario_id', scenarioId);
    if (teamErr) throw teamErr;
    const phaseIds = phases.map(p => p.id);
    let assignments = [];
    if (phaseIds.length) {
      const { data: aRows, error: aErr } = await supabase.from('assignments').select('*').in('phase_id', phaseIds);
      if (aErr) throw aErr;
      assignments = aRows;
    }
    const { data: addonRows, error: addonErr } = await supabase.from('scenario_fee_addons').select('*').eq('scenario_id', scenarioId).order('sort_order');
    if (addonErr) throw addonErr;
    let resourceIds = teamRows.map(r => String(r.resource_id));
    if (!resourceIds.length) resourceIds = [...new Set(assignments.map(a => String(a.resource_id)))];
    scenario = {
      id: s.id, name: s.name, notes: s.notes || '', isPreferred: s.is_preferred, archived: s.archived,
      fixedFeePrice: s.fixed_fee_price != null ? Number(s.fixed_fee_price) : null,
      resourceIds: sortResourceIds(resourceIds),
      phases: phases.map(ph => ({
        id: ph.id, name: ph.name, startDate: ph.start_date || '', endDate: ph.end_date || '',
        assignments: assignments.filter(a => a.phase_id === ph.id).map(a => ({ id: a.id, resourceId: String(a.resource_id), hoursPerWeek: Number(a.hours_per_week || 0), vacationDays: Number(a.vacation_days || 0), billingRate: Number(a.billing_rate || 0) }))
      })),
      feeAddons: addonRows.map(a => ({ id: a.id, name: a.name || '', feeType: a.fee_type || 'pass_through', cost: Number(a.cost || 0), marginPct: Number(a.margin_pct || 0) }))
    };
    syncAllAssignments();
  }

  async function ensureClient() {
    // Resolve the typed client text to a clients row, creating it if new.
    const typed = (project.clientName || '').trim();
    if (!typed) { project.clientId = null; return; }
    const existing = clients.find(c => c.name.toLowerCase() === typed.toLowerCase());
    if (existing) { project.clientId = existing.id; project.clientName = existing.name; return; }
    const { data, error } = await supabase.from('clients').insert({ name: typed }).select().single();
    if (error) throw error;
    clients.push(data); clients.sort((a, b) => a.name.localeCompare(b.name));
    project.clientId = data.id;
  }

  async function saveProjectToDb() {
    els.saveStatus.textContent = 'Saving…';
    try {
      await ensureClient();
      let projectId = project.id;
      const nowIso = new Date().toISOString();
      const editorEmail = currentUser?.userDetails || null, editorName = principalDisplayName(currentUser) || null;
      const payload = {
        name: project.name, client: project.clientName, client_id: project.clientId,
        description: project.description, project_type: project.projectType, target_revenue: project.targetRevenue,
        target_margin: project.targetMargin, notes: project.notes,
        md_resource_id: project.mdResourceId || null, pm_resource_id: project.pmResourceId || null,
        last_edited_by_email: editorEmail, last_edited_by_name: editorName, last_edited_at: nowIso,
        updated_at: nowIso
      };
      if (!projectId) {
        const { data, error } = await supabase.from('projects').insert({ ...payload, created_by_email: editorEmail, created_by_name: editorName }).select().single();
        if (error) throw error;
        projectId = data.id; project.id = projectId;
        project.createdByEmail = editorEmail; project.createdByName = editorName; project.createdAt = data.created_at;
      } else {
        const { error } = await supabase.from('projects').update(payload).eq('id', projectId);
        if (error) throw error;
      }
      project.lastEditedByEmail = editorEmail; project.lastEditedByName = editorName; project.lastEditedAt = nowIso;

      // Complexity assessment (one row per project).
      const assessPayload = { project_id: projectId, notes: project.assessment.notes || '', updated_at: new Date().toISOString() };
      INTAKE_DIMS.forEach(d => { assessPayload[d.key] = project.assessment[d.key]; });
      const { error: assessErr } = await supabase.from('complexity_assessments').upsert(assessPayload);
      if (assessErr) throw assessErr;

      // Active scenario.
      let scenarioId = scenario.id;
      const hasOtherScenarios = scenariosMeta.some(m => m.id && String(m.id) !== String(scenarioId));
      if (!hasOtherScenarios && !scenarioId) scenario.isPreferred = true;
      const scenPayload = {
        project_id: projectId, name: scenario.name, notes: scenario.notes,
        archived: scenario.archived, fixed_fee_price: scenario.fixedFeePrice,
        updated_at: new Date().toISOString()
      };
      if (!scenarioId) {
        const { data, error } = await supabase.from('scenarios').insert({ ...scenPayload, is_preferred: scenario.isPreferred }).select().single();
        if (error) throw error;
        scenarioId = data.id; scenario.id = scenarioId;
      } else {
        const { error } = await supabase.from('scenarios').update(scenPayload).eq('id', scenarioId);
        if (error) throw error;
      }

      // Scenario roster.
      await supabase.from('scenario_resources').delete().eq('scenario_id', scenarioId);
      if (scenario.resourceIds.length) {
        const { error } = await supabase.from('scenario_resources').insert(scenario.resourceIds.map(rid => ({ scenario_id: scenarioId, resource_id: rid })));
        if (error) throw error;
      }
      // Legacy mirror: keep project_resources in step with the preferred
      // scenario so anything still reading the v1 shape sees sane data.
      if (scenario.isPreferred) {
        await supabase.from('project_resources').delete().eq('project_id', projectId);
        if (scenario.resourceIds.length) await supabase.from('project_resources').insert(scenario.resourceIds.map(rid => ({ project_id: projectId, resource_id: rid })));
      }

      // Replace this scenario's phases/assignments wholesale on each save.
      // Simple and correct for a small team; if two people save the same
      // scenario at once, last save wins (known limitation, NF-05).
      const { data: oldPhases } = await supabase.from('phases').select('id').eq('scenario_id', scenarioId);
      if (oldPhases?.length) {
        await supabase.from('assignments').delete().in('phase_id', oldPhases.map(p => p.id));
        await supabase.from('phases').delete().eq('scenario_id', scenarioId);
      }
      for (let i = 0; i < scenario.phases.length; i++) {
        const phase = scenario.phases[i];
        const { data: newPhaseRow, error: phaseErr } = await supabase.from('phases').insert({
          project_id: projectId, scenario_id: scenarioId, name: phase.name,
          start_date: phase.startDate || null, end_date: phase.endDate || null, sort_order: i
        }).select().single();
        if (phaseErr) throw phaseErr;
        phase.id = newPhaseRow.id;
        if (phase.assignments.length) {
          const { error: aErr } = await supabase.from('assignments').insert(phase.assignments.map(a => ({
            phase_id: newPhaseRow.id, resource_id: a.resourceId, hours_per_week: a.hoursPerWeek, vacation_days: a.vacationDays || 0, billing_rate: a.billingRate
          })));
          if (aErr) throw aErr;
        }
      }

      // Fee add-ons: replace this scenario's set wholesale, same pattern as phases.
      await supabase.from('scenario_fee_addons').delete().eq('scenario_id', scenarioId);
      const validAddons = (scenario.feeAddons || []).filter(a => (a.name || '').trim());
      if (validAddons.length) {
        const { error: faErr } = await supabase.from('scenario_fee_addons').insert(validAddons.map((a, i) => ({
          scenario_id: scenarioId, name: a.name, fee_type: a.feeType, cost: a.cost || 0, margin_pct: a.marginPct || 0, sort_order: i
        })));
        if (faErr) throw faErr;
      }

      await refreshCompareData();
      // Phase IDs were just replaced with database UUIDs; re-render so the DOM
      // data-phase-id attributes match and recalcOnly() keeps working.
      render();
      markSaved('Saved');
    } catch (err) {
      console.error(err);
      els.saveStatus.textContent = 'Save failed';
      alert(`Could not save project: ${err.message}`);
    }
  }

  // ============================================================
  // PROJECT PICKER
  // ============================================================

  let pickerRows = [];
  async function openProjectPicker() {
    els.pickerMessage.textContent = 'Loading…';
    els.pickerList.innerHTML = '';
    els.projectSearch.value = '';
    els.pickerOverlay.classList.remove('hidden');
    try {
      pickerRows = await listSavedProjects();
      els.pickerMessage.textContent = '';
      drawPickerList('');
      els.projectSearch.focus();
    } catch (err) {
      console.error(err);
      els.pickerMessage.textContent = 'Could not load projects.';
    }
  }
  function drawPickerList(q) {
    const ql = q.trim().toLowerCase();
    const rows = pickerRows.filter(r => !ql || (r.name || '').toLowerCase().includes(ql) || (r.clientName || '').toLowerCase().includes(ql));
    els.pickerList.innerHTML = rows.length ? '' : '<div class="empty-state">No matching projects.</div>';
    rows.forEach(row => {
      const btn = document.createElement('button');
      btn.className = 'picker-item';
      btn.innerHTML = `<span><span class="pi-name">${escapeHtml(row.name || 'Untitled')}</span><span class="pi-meta">${escapeHtml(row.clientName || 'No client')} · ${escapeHtml(TYPE_LABELS[row.project_type] || '')} · ${row.scenarioCount} scenario${row.scenarioCount === 1 ? '' : 's'}</span></span><span class="pi-date">${formatStamp(row.updated_at)}</span>`;
      btn.addEventListener('click', async () => {
        if (!confirmDiscardIfDirty()) return;
        els.pickerOverlay.classList.add('hidden');
        try { await loadProjectFromDb(row.id); } catch (err) { console.error(err); alert(`Could not load project: ${err.message}`); }
      });
      els.pickerList.appendChild(btn);
    });
  }

  // ============================================================
  // CLIENT COMBOBOX
  // ============================================================

  function drawClientList(q) {
    const ql = q.trim().toLowerCase();
    const matches = clients.filter(c => !ql || c.name.toLowerCase().includes(ql));
    const exact = clients.some(c => c.name.toLowerCase() === ql);
    let html = matches.slice(0, 8).map(c => { const n = clientProjectCounts.get(String(c.id)) || 0; return `<button type="button" class="combo-item" data-id="${escapeAttr(c.id)}"><span>${escapeHtml(c.name)}</span><span class="combo-meta">${n} project${n === 1 ? '' : 's'}</span></button>`; }).join('');
    if (!matches.length && !ql) html = '<div class="combo-empty">No clients yet — type a name to add one.</div>';
    if (ql && !exact) html += `<button type="button" class="combo-item add-new" data-add="${escapeAttr(q.trim())}">+ Add “${escapeHtml(q.trim())}” as a new client</button>`;
    els.clientComboList.innerHTML = html;
    els.clientComboList.hidden = !html;
    $$('.combo-item', els.clientComboList).forEach(item => {
      item.addEventListener('mousedown', e => {
        e.preventDefault();
        if (item.dataset.add != null) { project.clientName = item.dataset.add; project.clientId = null; }
        else { const c = clients.find(x => String(x.id) === item.dataset.id); project.clientId = c.id; project.clientName = c.name; }
        els.clientCombo.value = project.clientName;
        els.clientComboList.hidden = true;
        changed(); renderContext();
      });
    });
  }

  // ============================================================
  // ADMIN (team members, rate bands, admin allowlist)
  // ============================================================
  // Client-side gate only: the app authenticates to Supabase as `anon`, and
  // RLS grants `anon` full access to every table (see sql/05_open_rls_to_anon.sql
  // and the README's "Access model"). Hiding the tab and checking isAdminUser
  // before each mutation keeps a non-admin from stumbling into these actions
  // through the UI; it is not a database-level security boundary.

  async function loadAdmins() {
    const { data, error } = await supabase.from('admins').select('*').order('created_at');
    if (error) throw error;
    adminsList = data;
  }
  function computeIsAdmin() {
    const email = String(currentUser?.userDetails || '').toLowerCase();
    isAdminUser = !!email && adminsList.some(a => String(a.email || '').toLowerCase() === email);
    els.navAdminBtn.hidden = !isAdminUser;
  }

  async function refreshAdminView() {
    if (!isAdminUser) return;
    try {
      const { data, error } = await supabase.from('resources').select('*').order('name');
      if (error) throw error;
      adminResources = data;
    } catch (err) { console.error(err); alert(`Could not load team members: ${err.message}`); }
    renderAdminResources();
    renderAdminRoles();
    renderAdminAdmins();
  }

  // Refresh the shared roles/resources cache (active-only, used by the rest of
  // the app) and the Admin lists, then re-render so rate sliders, popovers, etc.
  // reflect the change immediately.
  async function afterResourceOrRoleChange() {
    try { await loadResourcesAndRoles(); } catch (err) { console.error(err); }
    await refreshAdminView();
    render();
  }

  function renderAdminResources() {
    const sorted = [...adminResources].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
    els.adminResourceEmpty.hidden = sorted.length > 0;
    els.adminResourceBody.innerHTML = '';
    sorted.forEach(r => {
      const role = roleById(r.role_id);
      const cost = resolveCostRate(r.resource_type, r.cost_rate, role?.costRate);
      const asResource = { resourceType: r.resource_type };
      const costCell = costCellHtml(asResource, cost);
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><strong>${escapeHtml(r.name)}</strong></td><td>${typeBadge(typeKey(asResource))}</td><td>${escapeHtml(r.title || '—')}</td><td>${costCell}</td><td><span class="status-badge ${r.active ? 'active' : 'inactive'}">${r.active ? 'Active' : 'Inactive'}</span></td><td>${r.is_md_approver ? '<span class="status-badge active">MD</span>' : ''}</td><td>${r.is_pm ? '<span class="status-badge active">PM</span>' : ''}</td><td class="no-print"></td>`;
      const actionsTd = tr.lastElementChild;
      const editBtn = document.createElement('button'); editBtn.className = 'btn secondary small'; editBtn.textContent = 'Edit'; editBtn.style.marginRight = '6px';
      editBtn.addEventListener('click', () => openResourceModal(r));
      const toggleBtn = document.createElement('button'); toggleBtn.className = `btn ${r.active ? 'danger' : 'secondary'} small`; toggleBtn.textContent = r.active ? 'Deactivate' : 'Reactivate';
      toggleBtn.addEventListener('click', () => toggleResourceActive(r));
      actionsTd.appendChild(editBtn); actionsTd.appendChild(toggleBtn);
      els.adminResourceBody.appendChild(tr);
    });
  }

  function openResourceModal(resource) {
    if (!isAdminUser) return;
    const isNew = !resource;
    const overlay = document.createElement('div');
    overlay.className = 'modal-backdrop';
    overlay.innerHTML = `<div class="modal-card">
      <div class="section-heading"><div><h2>${isNew ? 'Add Team Member' : 'Edit Team Member'}</h2></div><button class="icon-btn" id="rmClose" title="Close">×</button></div>
      <div class="admin-form-grid">
        <label><span>Name</span><input id="rmName" type="text" value="${escapeAttr(resource?.name || '')}" placeholder="e.g., Jane Doe" /></label>
        <label><span>Title</span><input id="rmTitle" type="text" value="${escapeAttr(resource?.title || '')}" placeholder="e.g., Senior Consultant" /></label>
        <label><span>Type</span><select id="rmType"><option value="FTE">FTE (Employee)</option><option value="1099">1099 (Contractor)</option></select></label>
        <label><span>Tier</span><select id="rmRole"><option value="">— No tier —</option>${config.roles.map(r => `<option value="${escapeAttr(r.id)}">${escapeHtml(r.name)}</option>`).join('')}</select></label>
      </div>
      <p class="card-sub" style="margin-top:8px">Title is shown throughout the app. Tier is only ever shown here in Admin — it drives cost and bill-rate math but is not otherwise displayed.</p>
      <div id="rmCostWrap" class="admin-form-grid" style="margin-top:14px">
        <label><span>Cost Rate ($/hr)</span><div class="rate-entry"><span>$</span><input id="rmCost" type="number" min="0" step="1" value="${resource?.cost_rate ?? ''}" placeholder="This contractor's cost rate" /></div></label>
      </div>
      <p id="rmCostNote" class="card-sub" style="margin-top:8px">Cost rate is set by tier, not per person — edit it under Tiers &amp; Rate Bands below.</p>
      <label class="admin-form-check" style="margin-top:14px"><input id="rmActive" type="checkbox" ${resource?.active !== false ? 'checked' : ''} /><span style="margin:0">Active (selectable when adding team members to a scenario)</span></label>
      <label class="admin-form-check"><input id="rmMdApprover" type="checkbox" ${resource?.is_md_approver ? 'checked' : ''} /><span style="margin:0">MD Approver (shows up in the Managing Director dropdown)</span></label>
      <label class="admin-form-check"><input id="rmIsPm" type="checkbox" ${resource?.is_pm ? 'checked' : ''} /><span style="margin:0">PM (shows up in the Project Manager dropdown)</span></label>
      <div class="modal-actions"><button class="btn secondary" id="rmCancel">Cancel</button><button class="btn primary" id="rmSave">${isNew ? 'Add' : 'Save'}</button></div>
    </div>`;
    document.body.appendChild(overlay);
    $('#rmType', overlay).value = resource?.resource_type === '1099' ? '1099' : 'FTE';
    $('#rmRole', overlay).value = resource?.role_id != null ? String(resource.role_id) : '';
    const syncCostVisibility = () => {
      const is1099 = $('#rmType', overlay).value === '1099';
      $('#rmCostWrap', overlay).style.display = is1099 ? '' : 'none';
      $('#rmCostNote', overlay).style.display = is1099 ? 'none' : '';
    };
    syncCostVisibility();
    $('#rmType', overlay).addEventListener('change', syncCostVisibility);
    const close = () => overlay.remove();
    $('#rmClose', overlay).addEventListener('click', close);
    $('#rmCancel', overlay).addEventListener('click', close);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    $('#rmSave', overlay).addEventListener('click', async () => {
      const name = $('#rmName', overlay).value.trim();
      if (!name) { alert('Name is required.'); return; }
      const type = $('#rmType', overlay).value;
      const costVal = $('#rmCost', overlay).value;
      if (type === '1099' && costVal === '' && !confirm('No cost rate entered for this 1099 contractor — margin will show as overstated until one is added. Save anyway?')) return;
      const payload = {
        name, title: $('#rmTitle', overlay).value.trim() || null, resource_type: type,
        role_id: $('#rmRole', overlay).value || null,
        cost_rate: type === '1099' ? (costVal === '' ? null : Number(costVal)) : null,
        active: $('#rmActive', overlay).checked,
        is_md_approver: $('#rmMdApprover', overlay).checked,
        is_pm: $('#rmIsPm', overlay).checked
      };
      try {
        if (isNew) { const { error } = await supabase.from('resources').insert(payload); if (error) throw error; }
        else { const { error } = await supabase.from('resources').update(payload).eq('id', resource.id); if (error) throw error; }
        close();
        await afterResourceOrRoleChange();
      } catch (err) { console.error(err); alert(`Could not save team member: ${err.message}`); }
    });
  }

  async function toggleResourceActive(resource) {
    if (!isAdminUser) return;
    const next = !resource.active;
    if (!next && !confirm(`Deactivate ${resource.name}? They will no longer be selectable for new scenarios.`)) return;
    try {
      const { error } = await supabase.from('resources').update({ active: next }).eq('id', resource.id);
      if (error) throw error;
      await afterResourceOrRoleChange();
    } catch (err) { console.error(err); alert(`Could not update team member: ${err.message}`); }
  }

  function renderAdminRoles() {
    const roles = [...config.roles].sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0));
    els.adminRoleEmpty.hidden = roles.length > 0;
    els.adminRoleBody.innerHTML = '';
    roles.forEach(role => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><strong>${escapeHtml(role.name)}</strong></td><td>${Number.isFinite(role.costRate) ? currency(role.costRate) : '<span class="margin-pill warn">n/a</span>'}</td><td>${currency(role.minimumRate)}</td><td>${currency(role.defaultRate)}</td><td>${currency(role.maximumRate)}</td><td>${escapeHtml(String(role.sortOrder ?? 0))}</td><td class="no-print"></td>`;
      const actionsTd = tr.lastElementChild;
      const editBtn = document.createElement('button'); editBtn.className = 'btn secondary small'; editBtn.textContent = 'Edit'; editBtn.style.marginRight = '6px';
      editBtn.addEventListener('click', () => openRoleModal(role));
      const delBtn = document.createElement('button'); delBtn.className = 'btn danger small'; delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => deleteRole(role));
      actionsTd.appendChild(editBtn); actionsTd.appendChild(delBtn);
      els.adminRoleBody.appendChild(tr);
    });
  }

  function openRoleModal(role) {
    if (!isAdminUser) return;
    const isNew = !role;
    const overlay = document.createElement('div');
    overlay.className = 'modal-backdrop';
    overlay.innerHTML = `<div class="modal-card">
      <div class="section-heading"><div><h2>${isNew ? 'Add Tier' : 'Edit Tier'}</h2></div><button class="icon-btn" id="rlClose" title="Close">×</button></div>
      <p class="card-sub">The cost rate is the standardized, blended cost for this tier — used instead of any individual's actual pay so true compensation never appears in the app.</p>
      <div class="admin-form-grid">
        <label style="grid-column:1/-1"><span>Tier Name</span><input id="rlName" type="text" value="${escapeAttr(role?.name || '')}" placeholder="e.g., Senior Consultant (SC 2)" /></label>
        <label><span>Cost Rate</span><div class="rate-entry"><span>$</span><input id="rlCost" type="number" min="0" step="1" value="${role?.costRate ?? 0}" /></div></label>
        <label><span>Minimum Bill Rate</span><div class="rate-entry"><span>$</span><input id="rlMin" type="number" min="0" step="1" value="${role?.minimumRate ?? 0}" /></div></label>
        <label><span>Target Bill Rate</span><div class="rate-entry"><span>$</span><input id="rlDefault" type="number" min="0" step="1" value="${role?.defaultRate ?? 0}" /></div></label>
        <label><span>Maximum Bill Rate</span><div class="rate-entry"><span>$</span><input id="rlMax" type="number" min="0" step="1" value="${role?.maximumRate ?? 0}" /></div></label>
        <label><span>Sort Order</span><input id="rlSort" type="number" step="1" value="${role?.sortOrder ?? 0}" /></label>
      </div>
      <div class="modal-actions"><button class="btn secondary" id="rlCancel">Cancel</button><button class="btn primary" id="rlSave">${isNew ? 'Add' : 'Save'}</button></div>
    </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    $('#rlClose', overlay).addEventListener('click', close);
    $('#rlCancel', overlay).addEventListener('click', close);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    $('#rlSave', overlay).addEventListener('click', async () => {
      const name = $('#rlName', overlay).value.trim();
      if (!name) { alert('Tier name is required.'); return; }
      const cost = Number($('#rlCost', overlay).value || 0);
      const min = Number($('#rlMin', overlay).value || 0), def = Number($('#rlDefault', overlay).value || 0), max = Number($('#rlMax', overlay).value || 0);
      if (min > max) { alert('Minimum bill rate cannot exceed maximum bill rate.'); return; }
      const payload = { name, cost_rate: cost, minimum_rate: min, default_rate: def, maximum_rate: max, sort_order: Number($('#rlSort', overlay).value || 0) };
      try {
        if (isNew) {
          const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || `tier-${Date.now()}`;
          const { error } = await supabase.from('roles').insert({ id, ...payload }); if (error) throw error;
        }
        else { const { error } = await supabase.from('roles').update(payload).eq('id', role.id); if (error) throw error; }
        close();
        await afterResourceOrRoleChange();
      } catch (err) { console.error(err); alert(`Could not save role: ${err.message}`); }
    });
  }

  async function deleteRole(role) {
    if (!isAdminUser) return;
    if (!confirm(`Delete tier "${role.name}"? This can't be undone. Team members using this tier should be reassigned first.`)) return;
    try {
      const { error } = await supabase.from('roles').delete().eq('id', role.id);
      if (error) throw error;
      await afterResourceOrRoleChange();
    } catch (err) { console.error(err); alert(`Could not delete role: ${err.message}. It may still be assigned to a team member.`); }
  }

  function renderAdminAdmins() {
    els.adminAdminsBody.innerHTML = adminsList.map(a => `<tr><td>${escapeHtml(a.email)}</td><td>${escapeHtml(formatStamp(a.created_at))}</td><td class="no-print"><button class="icon-btn remove-admin" data-email="${escapeAttr(a.email)}" title="Remove admin">×</button></td></tr>`).join('');
    $$('.remove-admin', els.adminAdminsBody).forEach(btn => btn.addEventListener('click', () => removeAdmin(btn.dataset.email)));
  }

  async function addAdminEmail() {
    if (!isAdminUser) return;
    const raw = els.newAdminEmail.value.trim().toLowerCase();
    if (!raw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) { alert('Enter a valid email address.'); return; }
    try {
      const { error } = await supabase.from('admins').insert({ email: raw });
      if (error) throw error;
      els.newAdminEmail.value = '';
      await loadAdmins(); computeIsAdmin(); renderAdminAdmins();
    } catch (err) { console.error(err); alert(`Could not add admin: ${err.message}`); }
  }

  async function removeAdmin(email) {
    if (!isAdminUser) return;
    if (adminsList.length <= 1) { alert('At least one admin must remain.'); return; }
    if (!confirm(`Remove admin access for ${email}?`)) return;
    try {
      const { error } = await supabase.from('admins').delete().eq('email', email);
      if (error) throw error;
      await loadAdmins(); computeIsAdmin(); renderAdminAdmins();
      if (!isAdminUser) showView('overview');
    } catch (err) { console.error(err); alert(`Could not remove admin: ${err.message}`); }
  }

  // ============================================================
  // VIEWS + AUTH + WIRING
  // ============================================================

  function showView(name) {
    if (name === 'admin' && !isAdminUser) name = 'overview';
    $$('.view').forEach(v => { v.hidden = v.dataset.view !== name; });
    $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === name));
    if (name === 'scenarios') refreshCompareData();
    if (name === 'admin') refreshAdminView();
  }

  function principalDisplayName(principal) {
    if (!principal) return '';
    const nameClaim = (principal.claims || []).find(c => c.typ === 'name' || c.typ === 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name');
    return nameClaim?.val || principal.userDetails || '';
  }

  async function enterApp(principal) {
    currentUser = principal || null;
    els.sideUserEmail.textContent = principal?.userDetails || '';
    await loadResourcesAndRoles();
    await loadClients();
    try { await loadAdmins(); } catch (err) { console.error('Failed to load admin list', err); adminsList = []; }
    computeIsAdmin();
    project = createBlankProject();
    scenario = createBlankScenario();
    scenariosMeta = [];
    compareData = null;
    els.unlockOverlay.classList.add('hidden');
    els.appShell.hidden = false;
    markSaved('New project');
    render();
    showView('overview');
  }

  async function fetchAuthUser() {
    try {
      const res = await fetch('/.auth/me');
      const payload = await res.json();
      return payload?.clientPrincipal || null;
    } catch (err) {
      console.error('Failed to fetch /.auth/me', err);
      return null;
    }
  }

  async function tryRestoreSession() {
    const principal = await fetchAuthUser();
    if (principal) await enterApp(principal);
    else window.location.href = '/login';
  }

  function newProject() {
    if (!confirmDiscardIfDirty()) return;
    project = createBlankProject();
    scenario = createBlankScenario();
    scenariosMeta = [];
    compareData = null;
    markSaved('New project');
    render();
    showView('setup');
    els.projectName.focus();
  }

  // nav
  $$('.nav-item').forEach(btn => btn.addEventListener('click', () => showView(btn.dataset.view)));

  // toolbar
  $('#newProjectBtn').addEventListener('click', newProject);
  $('#saveProjectBtn').addEventListener('click', saveProjectToDb);
  $('#loadProjectBtn').addEventListener('click', openProjectPicker);
  $('#printBtn').addEventListener('click', exportReport);
  $('#pickerCancelBtn').addEventListener('click', () => els.pickerOverlay.classList.add('hidden'));
  $('#pickerNewProjectBtn').addEventListener('click', () => { els.pickerOverlay.classList.add('hidden'); newProject(); });
  els.pickerOverlay.addEventListener('click', e => { if (e.target === els.pickerOverlay) els.pickerOverlay.classList.add('hidden'); });
  els.projectSearch.addEventListener('input', e => drawPickerList(e.target.value));
  $('#scenarioSwitcherBtn').addEventListener('click', openScenarioSwitcher);
  $('#signOutBtn').addEventListener('click', () => { if (!confirmDiscardIfDirty()) return; window.location.href = '/.auth/logout?post_logout_redirect_uri=/'; });

  // setup fields
  els.projectName.addEventListener('input', e => { project.name = e.target.value; changed(); renderContext(); });
  els.clientCombo.addEventListener('input', e => { project.clientName = e.target.value; project.clientId = null; changed(); renderContext(); drawClientList(e.target.value); });
  els.clientCombo.addEventListener('focus', e => drawClientList(e.target.value));
  els.clientCombo.addEventListener('blur', () => setTimeout(() => { els.clientComboList.hidden = true; }, 150));
  els.projectType.addEventListener('change', e => { project.projectType = e.target.value; els.fixedFeeWrap.hidden = !isFixedFee(); changed(); renderContext(); renderFinancialViews(); });
  els.fixedFeePrice.addEventListener('input', e => { scenario.fixedFeePrice = e.target.value === '' ? null : Number(e.target.value); changed(); renderFinancialViews(); });
  els.targetRevenue.addEventListener('input', e => { project.targetRevenue = e.target.value === '' ? null : Number(e.target.value); changed(); renderFinancialViews(); });
  els.targetMargin.addEventListener('input', e => { project.targetMargin = e.target.value === '' ? null : Number(e.target.value); changed(); recalcOnly(); });
  els.projectNotes.addEventListener('input', e => { project.notes = e.target.value; changed(); });
  els.scenarioNotes.addEventListener('input', e => { scenario.notes = e.target.value; changed(); });
  els.assessmentNotes.addEventListener('input', e => { project.assessment.notes = e.target.value; changed(); });
  els.projectDescription.addEventListener('input', e => { project.description = e.target.value; changed(); });
  els.mdResource.addEventListener('change', e => { project.mdResourceId = e.target.value || null; changed(); });
  els.pmResource.addEventListener('change', e => { project.pmResourceId = e.target.value || null; changed(); });
  els.addFeeAddonBtn.addEventListener('click', () => { scenario.feeAddons.push(newFeeAddon()); changed(); renderFeeAddons(); recalcOnly(); });

  // team + phases
  $('#addPhaseBtn').addEventListener('click', () => { scenario.phases.push(newPhase(`Phase ${scenario.phases.length + 1}`)); changed(); render(); });
  $('#addProjectResourceBtn').addEventListener('click', addProjectResource);

  // scenarios
  $('#newScenarioBtn').addEventListener('click', () => newScenario(false));
  $('#cloneScenarioBtn').addEventListener('click', () => newScenario(true));

  // admin
  els.addTeamMemberBtn.addEventListener('click', () => openResourceModal(null));
  els.addRoleBtn.addEventListener('click', () => openRoleModal(null));
  els.addAdminBtn.addEventListener('click', addAdminEmail);
  els.newAdminEmail.addEventListener('keydown', e => { if (e.key === 'Enter') addAdminEmail(); });

  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  tryRestoreSession();
})();
