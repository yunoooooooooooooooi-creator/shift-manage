/* バイトシフト管理アプリ - localStorage demo implementation
 * Implements core flows from design doc: auth, jobs, events, income summary, recommendations.
 * Amounts are estimates. Times handled in local browser time (intended as Asia/Tokyo use).
 */
(() => {
  'use strict';

  // ---------- Utilities ----------
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const uid = (p = 'id') => `${p}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  const pad2 = (n) => String(n).padStart(2, '0');
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const escapeHtml = (str = '') => String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const yen = (n) => `¥${Math.round(n || 0).toLocaleString('ja-JP')}`;
  const fmtDate = (d) => `${d.getFullYear()}/${d.getMonth()+1}/${d.getDate()}`;
  const fmtDow = (d) => ['日','月','火','水','木','金','土'][d.getDay()];
  const fmtDateFull = (d) => `${fmtDate(d)}(${fmtDow(d)})`;
  const fmtTime = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const fmtDateTime = (d) => `${fmtDateFull(d)} ${fmtTime(d)}`;
  const toLocalInput = (d) => `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const parseLocalInput = (v) => { const d = new Date(v); return isNaN(d) ? null : d; };
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
  const sameDay = (a,b) => a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate();
  const monthKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth()+1)}`;
  const minutesBetween = (a,b) => Math.round((b-a)/60000);
  const overlapMinutes = (aS,aE,bS,bE) => Math.max(0, (Math.min(aE,bE)-Math.max(aS,bS))/60000);
  const WEEKDAYS = ['日','月','火','水','木','金','土'];
  const COLORS = ['#4f7cff','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4','#ec4899','#64748b'];

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  function downloadText() {} // placeholder no-op

  // ---------- Storage ----------
  const DB_KEY = 'shift-app-v1';
  function loadDB() {
    try {
      const raw = localStorage.getItem(DB_KEY);
      if (!raw) return { users: [], sessions: {}, data: {} };
      const db = JSON.parse(raw);
      db.users ||= []; db.sessions ||= {}; db.data ||= {};
      return db;
    } catch { return { users: [], sessions: {}, data: {} }; }
  }
  function saveDB(db) { localStorage.setItem(DB_KEY, JSON.stringify(db)); }
  function getSessionUserId() { return localStorage.getItem('shift-app-session') || null; }
  function setSessionUserId(id) { if (id) localStorage.setItem('shift-app-session', id); else localStorage.removeItem('shift-app-session'); }

  function defaultUserData() {
    return {
      jobs: [],
      events: [],
      walls: [
        { id: uid('wall'), name: '扶養内 103万円', amount: 1030000, includeTransport: false },
        { id: uid('wall'), name: '社会保険 130万円', amount: 1300000, includeTransport: false },
      ],
      settings: {},
    };
  }

  let db = loadDB();
  let currentUser = null;
  let state = {
    view: 'home',
    calDate: startOfDay(new Date()),
    calMode: 'month',
    incomeMonth: monthKey(new Date()),
    incomeBasis: 'paid',
    selectedJobId: null,
    selectedWallId: null,
    recFrom: toDateInput(addDays(new Date(), 0)),
    recTo: toDateInput(addDays(new Date(), 30)),
    recJobId: '',
  };

  function toDateInput(d) { return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`; }
  function fromDateInput(v) { const [y,m,d]=v.split('-').map(Number); return new Date(y, m-1, d); }

  function persist() {
    if (!currentUser) return;
    db.data[currentUser.id] = currentUser.data;
    saveDB(db);
  }

  function ensureUserData() {
    if (!currentUser) return;
    db.data[currentUser.id] ||= defaultUserData();
    currentUser.data = db.data[currentUser.id];
    currentUser.data.jobs ||= []; currentUser.data.events ||= []; currentUser.data.walls ||= [];
  }

  // ---------- Auth ----------
  async function hashPassword(pw) {
    // Demo hash using SubtleCrypto when available; not a production auth system.
    if (crypto?.subtle?.digest) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('shift-demo::' + pw));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
    }
    let h = 0; for (let i=0;i<pw.length;i++) h = ((h<<5)-h) + pw.charCodeAt(i) | 0; return 'fallback_' + h;
  }

  function showAuth() {
    $('#auth-view').classList.remove('hidden');
    $('#main-view').classList.add('hidden');
  }
  function showMain() {
    $('#auth-view').classList.add('hidden');
    $('#main-view').classList.remove('hidden');
    $('#sidebar-user').textContent = currentUser.email;
    $('#settings-email').textContent = currentUser.email;
    renderAll();
  }

  async function login(email, password) {
    const user = db.users.find(u => u.email.toLowerCase() === email.toLowerCase());
    if (!user) throw new Error('メールアドレスまたはパスワードが違います');
    const hash = await hashPassword(password);
    if (user.passwordHash !== hash) throw new Error('メールアドレスまたはパスワードが違います');
    currentUser = { id: user.id, email: user.email, data: db.data[user.id] || defaultUserData() };
    ensureUserData();
    setSessionUserId(user.id);
    showMain();
  }

  async function signup(email, password) {
    if (db.users.some(u => u.email.toLowerCase() === email.toLowerCase())) throw new Error('このメールアドレスは既に登録されています');
    const hash = await hashPassword(password);
    const user = { id: uid('usr'), email, passwordHash: hash, createdAt: new Date().toISOString() };
    db.users.push(user);
    db.data[user.id] = defaultUserData();
    saveDB(db);
    currentUser = { id: user.id, email: user.email, data: db.data[user.id] };
    setSessionUserId(user.id);
    showMain();
  }

  function logout() {
    currentUser = null;
    setSessionUserId(null);
    showAuth();
  }

  function tryRestoreSession() {
    const id = getSessionUserId();
    if (!id) return false;
    const user = db.users.find(u => u.id === id);
    if (!user) return false;
    currentUser = { id: user.id, email: user.email, data: db.data[user.id] || defaultUserData() };
    ensureUserData();
    return true;
  }

  // ---------- Domain: payday / payroll ----------
  function getJob(id) { return currentUser.data.jobs.find(j => j.id === id); }
  function getWall(id) { return currentUser.data.walls.find(w => w.id === id); }
  function getEvent(id) { return currentUser.data.events.find(e => e.id === id); }

  function closingDateFor(workDate, closingDay) {
    // closingDay: 1-28 or 'last'
    const y = workDate.getFullYear();
    const m = workDate.getMonth();
    const d = workDate.getDate();
    const lastOfMonth = new Date(y, m + 1, 0).getDate();
    const closeThisMonthDay = closingDay === 'last' ? lastOfMonth : Math.min(Number(closingDay), lastOfMonth);
    let closeY = y, closeM = m;
    if (d > closeThisMonthDay) { const nm = new Date(y, m + 1, 1); closeY = nm.getFullYear(); closeM = nm.getMonth(); }
    const last = new Date(closeY, closeM + 1, 0).getDate();
    const cd = closingDay === 'last' ? last : Math.min(Number(closingDay), last);
    return new Date(closeY, closeM, cd);
  }

  function payDateFor(workDate, job) {
    const close = closingDateFor(workDate, job.closingDay);
    const offset = Number(job.payMonthOffset || 0);
    const payMonth = new Date(close.getFullYear(), close.getMonth() + offset, 1);
    const last = new Date(payMonth.getFullYear(), payMonth.getMonth() + 1, 0).getDate();
    const day = job.payDay === 'last' ? last : Math.min(Number(job.payDay), last);
    return new Date(payMonth.getFullYear(), payMonth.getMonth(), day);
  }

  function parseHM(hm) { if (!hm) return null; const [h,m]=hm.split(':').map(Number); return h*60+m; }
  function minutesOfDay(d) { return d.getHours()*60 + d.getMinutes(); }

  function nightMinutes(start, end, job) {
    // returns overlap with night window; window may cross midnight.
    const ns = parseHM(job.nightStart ?? '22:00');
    const ne = parseHM(job.nightEnd ?? '05:00');
    let total = 0;
    for (let t = new Date(start); t < end; t = new Date(t.getTime() + 60000)) { // minute scan is simple/robust for demo
      const m = minutesOfDay(t);
      const inNight = ns < ne ? (m >= ns && m < ne) : (m >= ns || m < ne);
      if (inNight) total++;
    }
    // The loop counts minutes by stepping; easier to use interval logic. Replace with faster calc.
    return total;
  }

  function nightMinutesFast(start, end, job) {
    const ns = parseHM(job.nightStart ?? '22:00');
    const ne = parseHM(job.nightEnd ?? '05:00');
    let total = 0;
    let cur = new Date(start);
    while (cur < end) {
      const day0 = startOfDay(cur);
      const windows = [];
      if (ns === ne) { /* no night */ }
      else if (ns < ne) {
        windows.push([new Date(day0.getFullYear(),day0.getMonth(),day0.getDate(),0,ns), new Date(day0.getFullYear(),day0.getMonth(),day0.getDate(),0,ne)]);
      } else {
        windows.push([new Date(day0.getFullYear(),day0.getMonth(),day0.getDate(),0,ns), addDays(day0,1)]);
        windows.push([day0, new Date(day0.getFullYear(),day0.getMonth(),day0.getDate(),0,ne)]);
      }
      for (const [ws,we] of windows) total += overlapMinutes(start,end,ws,we);
      cur = addDays(day0,1);
      if (cur > end) break;
    }
    // above double-counts across day iteration for non-crossing windows; fix by iterating days covering interval once.
    return total;
  }

  function nightMinutesForInterval(start, end, job) {
    const ns = parseHM(job.nightStart ?? '22:00');
    const ne = parseHM(job.nightEnd ?? '05:00');
    if (ns === ne) return 0;
    let total = 0;
    let day = startOfDay(start);
    const lastDay = startOfDay(addDays(end, -1));
    for (let d = new Date(day); d <= lastDay; d = addDays(d, 1)) {
      const d0 = startOfDay(d);
      if (ns < ne) {
        const ws = new Date(d0.getFullYear(),d0.getMonth(),d0.getDate(), Math.floor(ns/60), ns%60);
        const we = new Date(d0.getFullYear(),d0.getMonth(),d0.getDate(), Math.floor(ne/60), ne%60);
        total += overlapMinutes(start, end, ws, we);
      } else {
        const ws1 = new Date(d0.getFullYear(),d0.getMonth(),d0.getDate(), Math.floor(ns/60), ns%60);
        const we1 = addDays(d0, 1);
        const ws2 = d0;
        const we2 = new Date(d0.getFullYear(),d0.getMonth(),d0.getDate(), Math.floor(ne/60), ne%60);
        total += overlapMinutes(start, end, ws1, we1);
        total += overlapMinutes(start, end, ws2, we2);
      }
    }
    // but for intervals spanning many days, windows can be recounted; simpler: iterate minute buckets by day windows from min day-1 to max day. Do robust way.
    return total;
  }

  function calcNightMinutes(start, end, job) {
    const ns = parseHM(job.nightStart ?? '22:00');
    const ne = parseHM(job.nightEnd ?? '05:00');
    if (ns === ne) return 0;
    // Build windows over full range.
    let total = 0;
    let day = startOfDay(addDays(start, -1));
    const endDay = startOfDay(addDays(end, 1));
    for (let d = new Date(day); d <= endDay; d = addDays(d,1)) {
      const base = startOfDay(d);
      const segs = [];
      if (ns < ne) {
        segs.push([new Date(base.getFullYear(),base.getMonth(),base.getDate(),Math.floor(ns/60),ns%60), new Date(base.getFullYear(),base.getMonth(),base.getDate(),Math.floor(ne/60),ne%60)]);
      } else {
        segs.push([new Date(base.getFullYear(),base.getMonth(),base.getDate(),Math.floor(ns/60),ns%60), addDays(base,1)]);
        // early morning segment belongs to this base day start; avoid double count by only adding when ns>ne? second is [base, base+ne)
        segs.push([base, new Date(base.getFullYear(),base.getMonth(),base.getDate(),Math.floor(ne/60),ne%60)]);
      }
      for (const [s,e] of segs) total += overlapMinutes(start,end,s,e);
    }
    // Deduplicate: when ns>ne, early morning [d, d+ne) is added again as part of previous day's [d+ns,d+1)?? no, previous day adds [d-?] wait. For ns>ne: day d adds [d+ns, d+1) and [d,d+ne). day d+1 adds [d+1+ns,d+2) and [d+1,d+1+ne). No overlap. OK.
    // But we iterated from start-1 to end+1 so each calendar-day window is included once. Correct.
    // For ns<ne, each day adds same-day window once. Correct.
    return total;
  }

  function defaultBreakMinutes(grossMinutes, job) {
    if (job.breakRule === 'none') return 0;
    if (job.breakRule === 'custom') return clamp(Number(job.customBreakMinutes||0), 0, grossMinutes);
    // law: 6h>45, 8h>60
    if (grossMinutes > 8*60) return 60;
    if (grossMinutes > 6*60) return 45;
    return 0;
  }

  function calcShiftPay(event, job, options = {}) {
    const start = new Date(event.startAt);
    const end = new Date(event.endAt);
    const gross = Math.max(0, minutesBetween(start, end));
    const breakMin = event.actualBreakMinutes !== '' && event.actualBreakMinutes != null
      ? clamp(Number(event.actualBreakMinutes), 0, gross)
      : defaultBreakMinutes(gross, job);
    const work = Math.max(0, gross - breakMin);
    // Break assumed from non-night time first: reduce night overlap by break minutes up to non-night portion.
    const rawNight = calcNightMinutes(start, end, job);
    const nonNight = Math.max(0, gross - rawNight);
    const breakFromNonNight = Math.min(breakMin, nonNight);
    const breakFromNight = breakMin - breakFromNonNight;
    const night = Math.max(0, rawNight - breakFromNight);
    const otThreshold = Number(job.overtimeThresholdMinutes || 480);
    const ot = Math.max(0, work - otThreshold);
    const wage = Number(job.hourlyWage || 0);
    const nightMult = Number(job.nightMultiplier || 1.25);
    const otMult = Number(job.overtimeMultiplier || 1.25);
    const basePay = wage * work / 60;
    const nightPay = wage * night / 60 * (nightMult - 1);
    const otPay = wage * ot / 60 * (otMult - 1);
    let transportPay = 0;
    if (job.transportType === 'per_shift') transportPay = Number(job.transportAmount || 0);
    if (job.transportType === 'monthly' && options.firstInPayMonth) transportPay = Number(job.transportAmount || 0);
    const total = Math.floor(basePay + nightPay + otPay + transportPay);
    const payDate = payDateFor(start, job);
    return { total, basePay: Math.floor(basePay), nightPay: Math.floor(nightPay), otPay: Math.floor(otPay), transportPay: Math.floor(transportPay), workMinutes: work, breakMinutes: breakMin, nightMinutes: night, otMinutes: ot, payDate };
  }

  function getShiftEvents() {
    return currentUser.data.events.filter(e => e.kind === 'shift' && getJob(e.jobId)).sort((a,b)=>new Date(a.startAt)-new Date(b.startAt));
  }

  // Recent shift patterns used to auto-fill new entries. Distinct job/time/break combos only.
  function shiftHistory(limit = 20) {
    const shifts = currentUser.data.events
      .filter(e => e.kind === 'shift' && getJob(e.jobId))
      .sort((a,b) => new Date(b.startAt) - new Date(a.startAt));
    const seen = new Set();
    const out = [];
    for (const e of shifts) {
      const s = new Date(e.startAt), en = new Date(e.endAt);
      const key = [e.jobId, fmtTime(s), fmtTime(en), e.actualBreakMinutes ?? ''].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(e);
      if (out.length >= limit) break;
    }
    return out;
  }

  function pickShiftTemplate(date) {
    const history = shiftHistory(60);
    return history.find(e => new Date(e.startAt).getDay() === date.getDay()) || history[0] || null;
  }

  function fillShiftHistorySelect(selectedId = '') {
    const sel = $('#event-history');
    if (!sel) return;
    const history = shiftHistory(20);
    sel.innerHTML = history.length
      ? '<option value="">過去の入力から選択…</option>' + history.map(e => {
          const job = getJob(e.jobId);
          const s = new Date(e.startAt), en = new Date(e.endAt);
          const br = e.actualBreakMinutes == null ? '' : ` / 休憩${e.actualBreakMinutes}分`;
          return `<option value="${e.id}">${escapeHtml(job.storeName)} ${fmtTime(s)}-${fmtTime(en)}${br}</option>`;
        }).join('')
      : '<option value="">履歴がまだありません</option>';
    sel.disabled = !history.length;
    sel.value = history.some(e => e.id === selectedId) ? selectedId : '';
  }

  // Keep the selected calendar day, but copy the shift's start time, duration, job and break.
  function applyShiftTemplate(tpl, baseDate) {
    if (!tpl) return;
    const f = $('#event-form');
    const s0 = new Date(tpl.startAt), e0 = new Date(tpl.endAt);
    const base = baseDate ? new Date(baseDate) : new Date();
    const start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), s0.getHours(), s0.getMinutes(), 0, 0);
    const end = new Date(start.getTime() + Math.max(0, minutesBetween(s0, e0)) * 60000);
    f.kind.value = 'shift';
    f.jobId.value = tpl.jobId;
    f.startAt.value = toLocalInput(start);
    f.endAt.value = toLocalInput(end);
    f.actualBreakMinutes.value = tpl.actualBreakMinutes ?? '';
    syncEventFormKind();
    updateEventPreview();
    const hist = $('#event-history');
    if (hist) hist.value = [...hist.options].some(o => o.value === tpl.id) ? tpl.id : '';
  }

  function computeMonthlyTransportFlags(events) {
    // For monthly transport, count once per job per pay-month.
    const seen = new Set();
    const flags = {};
    for (const e of events) {
      const job = getJob(e.jobId); if (!job) continue;
      const pay = calcShiftPay(e, job);
      const key = `${job.id}|${pay.payDate.getFullYear()}-${pay.payDate.getMonth()}`;
      if (job.transportType === 'monthly' && !seen.has(key)) { flags[e.id] = true; seen.add(key); }
      else flags[e.id] = false;
    }
    return flags;
  }

  function enrichShift(event) {
    const job = getJob(event.jobId);
    if (!job) return null;
    return { event, job, pay: calcShiftPay(event, job) };
  }

  function allShiftEnriched() {
    const shifts = getShiftEvents();
    const monthlyFlags = computeMonthlyTransportFlags(shifts);
    return shifts.map(e => {
      const job = getJob(e.jobId);
      const pay = calcShiftPay(e, job, { firstInPayMonth: monthlyFlags[e.id] });
      return { event: e, job, pay };
    });
  }

  // ---------- Aggregation ----------
  function isInPaidMonth(payDate, monthStr) {
    const [y,m] = monthStr.split('-').map(Number);
    return payDate.getFullYear()===y && (payDate.getMonth()+1)===m;
  }
  function isInWorkedMonth(startAt, monthStr) {
    const d = new Date(startAt); const [y,m]=monthStr.split('-').map(Number);
    return d.getFullYear()===y && (d.getMonth()+1)===m;
  }

  function incomeSummary(monthStr, basis) {
    const items = allShiftEnriched();
    const inMonth = items.filter(x => basis === 'paid' ? isInPaidMonth(x.pay.payDate, monthStr) : isInWorkedMonth(x.event.startAt, monthStr));
    const total = inMonth.reduce((s,x)=>s+x.pay.total,0);
    const byJob = {};
    for (const x of inMonth) {
      byJob[x.job.id] ||= { job: x.job, total: 0, minutes: 0, count: 0 };
      byJob[x.job.id].total += x.pay.total;
      byJob[x.job.id].minutes += x.pay.workMinutes;
      byJob[x.job.id].count += 1;
    }
    // annual cumulative by pay year of selected month
    const [y] = monthStr.split('-').map(Number);
    const yearItems = items.filter(x => x.pay.payDate.getFullYear() === y);
    const today = startOfDay(new Date());
    const confirmed = yearItems.filter(x => startOfDay(x.pay.payDate) <= today).reduce((s,x)=>s+x.pay.total,0);
    const projected = yearItems.reduce((s,x)=>s+x.pay.total,0);
    return { monthStr, basis, total, byJob: Object.values(byJob).sort((a,b)=>b.total-a.total), confirmed, projected, year: y, items: inMonth };
  }

  function wallProgress(wall, year) {
    const items = allShiftEnriched().filter(x => x.pay.payDate.getFullYear() === year);
    const projected = items.reduce((s,x)=> s + x.pay.basePay + x.pay.nightPay + x.pay.otPay + (wall.includeTransport ? x.pay.transportPay : 0), 0);
    // Note: total already floored includes transport; for wall with includeTransport false, exclude transport.
    // Better compute from components.
    const remaining = wall.amount - projected;
    const ratio = wall.amount > 0 ? projected / wall.amount : 0;
    return { wall, projected, remaining, ratio };
  }

  // ---------- Recommendations ----------
  function businessHoursFor(job, date) {
    const month = date.getMonth() + 1;
    const weekday = date.getDay(); // 0 Sun
    const rows = job.businessHours || [];
    const row = rows.find(r => Number(r.month)===month && Number(r.weekday)===weekday);
    if (!row || row.isClosed) return null;
    // open/close as "HH:MM" or "HH:MM" possibly >24:00 represented as "26:00"
    const [oh,om] = row.openTime.split(':').map(Number);
    const [ch,cm] = row.closeTime.split(':').map(Number);
    const open = new Date(date.getFullYear(), date.getMonth(), date.getDate(), oh, om);
    let close = new Date(date.getFullYear(), date.getMonth(), date.getDate(), ch, cm);
    if (ch >= 24) close = new Date(date.getFullYear(), date.getMonth(), date.getDate(), ch-24, cm, 0); // normalize >=24 to next day
    // Support close on next day if close <= open or ch>=24
    if (close <= open) close = addDays(close, 1);
    return { open, close };
  }

  function getEventsOnDate(date) {
    const dayStart = startOfDay(date);
    const dayEnd = addDays(dayStart, 1);
    return currentUser.data.events.filter(e => {
      const s = new Date(e.startAt), en = new Date(e.endAt);
      return s < dayEnd && en > dayStart;
    });
  }

  function subtractIntervals(baseStart, baseEnd, blocks) {
    let free = [{ start: baseStart, end: baseEnd }];
    const sorted = blocks.map(b => ({start:new Date(b.startAt), end:new Date(b.endAt)})).sort((a,b)=>a.start-b.start);
    for (const b of sorted) {
      const next = [];
      for (const f of free) {
        if (b.end <= f.start || b.start >= f.end) { next.push(f); continue; }
        if (b.start > f.start) next.push({ start: f.start, end: b.start });
        if (b.end < f.end) next.push({ start: b.end, end: f.end });
      }
      free = next;
    }
    return free.filter(f => f.end > f.start);
  }

  function generateRecommendations(fromDate, toDate, jobIdFilter='') {
    const jobs = currentUser.data.jobs.filter(j => !jobIdFilter || j.id === jobIdFilter);
    const now = new Date();
    const results = [];
    const maxDays = 62;
    let dayCount = 0;
    for (let d = startOfDay(fromDate); d <= startOfDay(toDate) && dayCount < maxDays; d = addDays(d,1), dayCount++) {
      const blocks = getEventsOnDate(d);
      for (const job of jobs) {
        const hours = businessHoursFor(job, d);
        if (!hours) continue;
        const freeIntervals = subtractIntervals(hours.open, hours.close, blocks);
        for (const f of freeIntervals) {
          // apply buffer on sides touching existing events, not at business boundary as per doc example
          let s = new Date(f.start);
          let e = new Date(f.end);
          const buffer = Number(job.bufferMinutes || 0);
          const half = Math.floor(buffer / 2);
          const touchesStartEvent = blocks.some(b => new Date(b.endAt).getTime() === f.start.getTime());
          const touchesEndEvent = blocks.some(b => new Date(b.startAt).getTime() === f.end.getTime());
          const touchesOpen = f.start.getTime() === hours.open.getTime();
          const touchesClose = f.end.getTime() === hours.close.getTime();
          if (touchesStartEvent) s = new Date(s.getTime() + half*60000);
          if (touchesEndEvent) e = new Date(e.getTime() - half*60000);
          // no buffer at business edges; if touchesOpen/touchesClose do nothing
          const minMin = Number(job.minShiftMinutes || 180);
          if (minutesBetween(s,e) < minMin) continue;
          if (e <= now) continue;
          if (s < now) s = new Date(Math.ceil(now.getTime()/300000)*300000); // round up to 5 min
          if (minutesBetween(s,e) < minMin) continue;
          const candidate = {
            job,
            start: s,
            end: new Date(s.getTime() + minMin*60000), // minimum shift suggestion
            maxEnd: e,
            minMinutes: minMin,
          };
          const tempEvent = { startAt: candidate.start.toISOString(), endAt: candidate.end.toISOString(), actualBreakMinutes: null, jobId: job.id, kind:'shift' };
          const pay = calcShiftPay(tempEvent, job);
          // wall impact for pay year
          const year = pay.payDate.getFullYear();
          const wallImpacts = currentUser.data.walls.map(w => {
            const prog = wallProgress(w, year);
            const add = pay.basePay + pay.nightPay + pay.otPay + (w.includeTransport ? pay.transportPay : 0);
            return { wall: w, before: prog.projected, after: prog.projected + add, amount: w.amount };
          });
          const exceeds = wallImpacts.some(wi => wi.after > wi.amount);
          candidate.pay = pay;
          candidate.exceeds = exceeds;
          candidate.wallImpacts = wallImpacts;
          results.push(candidate);
        }
      }
    }
    results.sort((a,b) => {
      if (a.exceeds !== b.exceeds) return a.exceeds ? 1 : -1;
      const hw = Number(b.job.hourlyWage) - Number(a.job.hourlyWage);
      if (hw !== 0) return hw;
      return a.start - b.start;
    });
    return results.slice(0, 10);
  }

  // ---------- UI helpers ----------
  function setView(view) {
    state.view = view;
    $$('.view').forEach(v => v.classList.add('hidden'));
    $(`#view-${view}`).classList.remove('hidden');
    $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    const titles = {
      home: ['ホーム', '今月の状況を確認できます'],
      calendar: ['カレンダー', 'シフトと予定をまとめて管理'],
      income: ['収入サマリー', '支払日ベースで年収の壁を確認'],
      recommend: ['シフト推薦', '入れられるシフト候補を計算'],
      jobs: ['バイトマスタ', '店舗情報・給与ルール・営業時間を設定'],
      settings: ['設定', '年収の壁とアカウント設定'],
    };
    $('#view-title').textContent = titles[view][0];
    $('#view-subtitle').textContent = titles[view][1];
    $('.sidebar').classList.remove('open');
    renderView(view);
  }

  function renderAll() {
    fillJobSelects();
    renderView(state.view);
  }
  function renderView(view) {
    if (!currentUser) return;
    if (view === 'home') renderHome();
    if (view === 'calendar') renderCalendar();
    if (view === 'income') renderIncome();
    if (view === 'recommend') renderRecommendations();
    if (view === 'jobs') renderJobs();
    if (view === 'settings') renderSettings();
  }

  function statCard(label, value, meta='', cls='') {
    return `<div class="stat-card"><div class="stat-label">${escapeHtml(label)}</div><div class="stat-value ${cls}">${value}</div>${meta?`<div class="stat-meta">${escapeHtml(meta)}</div>`:''}</div>`;
  }

  function wallItemHTML(prog) {
    const pct = Math.max(0, prog.ratio * 100);
    const barPct = Math.min(100, pct);
    const over = prog.remaining < 0;
    const warn = !over && prog.ratio >= 0.9;
    const cls = over ? 'danger' : warn ? 'warn' : '';
    const status = over ? `<span class="badge danger">超過 ${yen(Math.abs(prog.remaining))}</span>` : warn ? `<span class="badge warn">残りわずか</span>` : `<span class="badge good">範囲内</span>`;
    return `<div class="wall-item">
      <div class="wall-head"><div class="wall-name">${escapeHtml(prog.wall.name)}</div><div class="wall-nums">${yen(prog.projected)} / ${yen(prog.wall.amount)}</div></div>
      <div class="progress"><div class="progress-bar ${cls}" style="width:${barPct}%"></div></div>
      <div class="wall-foot"><span>${over ? '超過額' : '残額'}: <strong class="${over?'danger-text':''}">${yen(Math.abs(prog.remaining))}</strong></span><span>${status}</span></div>
    </div>`;
  }

  // ---------- Home ----------
  function renderHome() {
    const now = new Date();
    const summary = incomeSummary(monthKey(now), 'paid');
    const year = now.getFullYear();
    const walls = currentUser.data.walls.map(w => wallProgress(w, year));
    const upcoming = allShiftEnriched().filter(x => new Date(x.event.endAt) >= now).slice(0, 5);
    const recs = generateRecommendations(now, addDays(now, 14), '').slice(0, 3);
    const monthTotal = summary.total;
    const projectedYear = summary.projected;
    const mainWall = walls[0];
    $('#home-stats').innerHTML = [
      statCard('今月の見込み収入（支払月）', yen(monthTotal), `${summary.byJob.length}件のバイト内訳`),
      statCard('今年の見込み累計', yen(projectedYear), `${year}年の支払日ベース`),
      statCard(mainWall ? `${mainWall.wall.name}まで` : '年収の壁', mainWall ? (mainWall.remaining >= 0 ? yen(mainWall.remaining) : `-${yen(Math.abs(mainWall.remaining))}`) : '未設定', mainWall ? (mainWall.remaining >= 0 ? '残額（見込み）' : '超過（見込み）') : '設定画面で追加', mainWall ? (mainWall.remaining < 0 ? 'danger' : mainWall.ratio >= 0.9 ? 'warn' : 'good') : ''),
      statCard('登録シフト', `${upcoming.length}件`, 'これからの予定'),
    ].join('');
    $('#home-walls').innerHTML = walls.length ? walls.map(wallItemHTML).join('') : '<div class="empty">年収の壁が未設定です。設定画面で追加してください。</div>';
    $('#home-upcoming').innerHTML = upcoming.length ? upcoming.map(x => `
      <div class="list-item clickable" data-edit-event="${x.event.id}">
        <span class="dot" style="background:${escapeHtml(x.job.color||'#4f7cff')}"></span>
        <div class="list-main">
          <div class="list-title">${escapeHtml(x.job.storeName)}</div>
          <div class="list-meta">${fmtDateTime(new Date(x.event.startAt))} - ${fmtTime(new Date(x.event.endAt))}</div>
        </div>
        <div class="list-right">${yen(x.pay.total)}<div class="list-meta">概算</div></div>
      </div>`).join('') : '<div class="empty">今後のシフトはありません。</div>';
    $('#home-recommendations').innerHTML = recs.length ? recs.map(recCardHTML).join('') : '<div class="empty">推薦候補がありません。バイトマスタの営業時間を設定すると候補が表示されます。</div>';
    bindCommonClicks($('#view-home'));
  }

  function recCardHTML(r) {
    const exceeds = r.exceeds;
    return `<div class="rec-card">
      <div class="rec-main">
        <div class="rec-top">
          <span class="dot" style="background:${escapeHtml(r.job.color||'#4f7cff')}"></span>
          <span class="rec-job">${escapeHtml(r.job.storeName)}</span>
          ${exceeds ? '<span class="badge danger">壁超過の可能性</span>' : '<span class="badge good">壁内</span>'}
        </div>
        <div class="rec-time">${fmtDateFull(r.start)} ${fmtTime(r.start)} - ${fmtTime(r.end)}</div>
        <div class="rec-meta">
          <span>最低勤務 ${Math.round(r.minMinutes/60*10)/10}時間</span>
          <span>最大 ${Math.round(minutesBetween(r.start,r.maxEnd)/60*10)/10}時間まで延長可</span>
          <span>支払日 ${fmtDate(r.pay.payDate)}</span>
        </div>
      </div>
      <div class="rec-side">
        <div class="rec-pay">${yen(r.pay.total)} <small>概算</small></div>
        <button class="btn primary small" data-add-rec='${escapeHtml(JSON.stringify({jobId:r.job.id,start:r.start.toISOString(),end:r.end.toISOString()}))}'>この候補で登録</button>
      </div>
    </div>`;
  }

  // ---------- Calendar ----------
  function renderCalendar() {
    renderCalendarLegend();
    $('#cal-title').textContent = state.calMode === 'month'
      ? `${state.calDate.getFullYear()}年 ${state.calDate.getMonth()+1}月`
      : `${fmtDate(getWeekStart(state.calDate))} - ${fmtDate(addDays(getWeekStart(state.calDate),6))}`;
    $$('#cal-mode .seg').forEach(b => b.classList.toggle('active', b.dataset.mode === state.calMode));
    if (state.calMode === 'month') renderMonthCalendar(); else renderWeekCalendar();
  }

  function renderCalendarLegend() {
    const jobs = currentUser.data.jobs;
    const items = jobs.map(j => `<span class="legend-item"><span class="dot" style="background:${escapeHtml(j.color||'#4f7cff')}"></span>${escapeHtml(j.storeName)}</span>`).join('');
    $('#calendar-legend').innerHTML = items + '<span class="legend-item"><span class="dot" style="background:#94a3b8"></span>通常予定</span>';
  }

  function getWeekStart(d) { const x = startOfDay(d); x.setDate(x.getDate()-x.getDay()); return x; }

  function eventsForDay(day) {
    const ds = startOfDay(day), de = addDays(ds,1);
    return currentUser.data.events.filter(e => {
      const s = new Date(e.startAt), en = new Date(e.endAt);
      return s < de && en > ds;
    }).sort((a,b)=>new Date(a.startAt)-new Date(b.startAt));
  }

  function eventLabel(e) {
    if (e.kind === 'shift') { const j = getJob(e.jobId); return j ? j.storeName : 'シフト'; }
    return e.title || '予定';
  }
  function eventColor(e) {
    if (e.kind === 'shift') { const j = getJob(e.jobId); return j?.color || '#4f7cff'; }
    return '#94a3b8';
  }

  function renderMonthCalendar() {
    const first = new Date(state.calDate.getFullYear(), state.calDate.getMonth(), 1);
    const start = getWeekStart(first);
    const today = startOfDay(new Date());
    let html = '<table class="cal-grid"><thead><tr>' + WEEKDAYS.map(d=>`<th>${d}</th>`).join('') + '</tr></thead><tbody>';
    for (let week=0; week<6; week++) {
      html += '<tr>';
      for (let dow=0; dow<7; dow++) {
        const day = addDays(start, week*7+dow);
        const outside = day.getMonth() !== state.calDate.getMonth();
        const evs = eventsForDay(day);
        const show = evs.slice(0,3);
        html += `<td class="cal-cell ${outside?'outside':''} ${sameDay(day,today)?'today':''}" data-cal-date="${toDateInput(day)}">
          <div class="cal-daynum"><span>${day.getDate()}</span></div>
          <div class="cal-events">
            ${show.map(e => `<div class="cal-event ${e.kind==='shift'?'shift':'other'}" data-edit-event="${e.id}" style="background:${e.kind==='shift'?hexToSoft(eventColor(e)):''};border-left-color:${e.kind==='shift'?escapeHtml(eventColor(e)):''}">${fmtTime(new Date(e.startAt))} ${escapeHtml(eventLabel(e))}</div>`).join('')}
            ${evs.length>3?`<div class="cal-more">+${evs.length-3}件</div>`:''}
          </div>
        </td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table>';
    $('#calendar-container').innerHTML = html;
    bindCalendarClicks();
  }

  function renderWeekCalendar() {
    const start = getWeekStart(state.calDate);
    const today = startOfDay(new Date());
    let html = '<table class="cal-grid week-grid"><thead><tr>';
    for (let i=0;i<7;i++){ const d=addDays(start,i); html += `<th class="${sameDay(d,today)?'today':''}">${WEEKDAYS[i]}<br><span style="font-weight:600;color:${sameDay(d,today)?'var(--primary)':'#50657b'}">${d.getMonth()+1}/${d.getDate()}</span></th>`; }
    html += '</tr></thead><tbody><tr>';
    for (let i=0;i<7;i++) {
      const d = addDays(start,i);
      const evs = eventsForDay(d);
      html += `<td class="cal-cell ${sameDay(d,today)?'today':''}" data-cal-date="${toDateInput(d)}"><div class="week-slots">
        ${evs.map(e => `<div class="week-event" data-edit-event="${e.id}" style="background:${e.kind==='shift'?hexToSoft(eventColor(e)):'#eef2f7'};border-left:4px solid ${escapeHtml(eventColor(e))}">
          <div class="time">${fmtTime(new Date(e.startAt))} - ${fmtTime(new Date(e.endAt))}</div>
          <div class="title">${escapeHtml(eventLabel(e))}</div>
        </div>`).join('') || '<div class="muted small-text" style="padding:12px;text-align:center;">予定なし</div>'}
      </div></td>`;
    }
    html += '</tr></tbody></table>';
    $('#calendar-container').innerHTML = html;
    bindCalendarClicks();
  }

  function hexToSoft(hex) {
    // blend with white
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex||'#4f7cff');
    if (!m) return '#eef4ff';
    const r=parseInt(m[1],16),g=parseInt(m[2],16),b=parseInt(m[3],16);
    const mix = (c)=>Math.round(c*0.18 + 255*0.82);
    return `rgb(${mix(r)},${mix(g)},${mix(b)})`;
  }

  function bindCalendarClicks() {
    $$('#calendar-container [data-cal-date]').forEach(td => {
      td.addEventListener('click', (e) => {
        const edit = e.target.closest('[data-edit-event]');
        if (edit) { e.stopPropagation(); openEventModal(getEvent(edit.dataset.editEvent)); return; }
        const date = fromDateInput(td.dataset.calDate);
        const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 10, 0);
        const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 13, 0);
        openEventModal({ kind: 'shift', startAt: start.toISOString(), endAt: end.toISOString() });
      });
    });
  }

  // ---------- Income ----------
  function renderIncome() {
    $('#income-month').value = state.incomeMonth;
    $$('#income-basis .seg').forEach(b => b.classList.toggle('active', b.dataset.basis === state.incomeBasis));
    const s = incomeSummary(state.incomeMonth, state.incomeBasis);
    const walls = currentUser.data.walls.map(w => wallProgress(w, s.year));
    $('#income-stats').innerHTML = [
      statCard(state.incomeBasis === 'paid' ? '支払月の合計' : '稼働月の合計', yen(s.total), `${s.items.length}件のシフト`),
      statCard('年間累計（確定）', yen(s.confirmed), `${s.year}年 支払日ベース`),
      statCard('年間累計（見込み）', yen(s.projected), '登録済み将来シフトを含む'),
      statCard('壁の状態', walls.some(w=>w.remaining<0)?'超過あり':walls.some(w=>w.ratio>=0.9)?'注意':'範囲内', walls.length?`${walls.length}件の壁を設定中`:'壁未設定', walls.some(w=>w.remaining<0)?'danger':walls.some(w=>w.ratio>=0.9)?'warn':'good'),
    ].join('');
    $('#income-breakdown').innerHTML = s.byJob.length ? s.byJob.map(b => `
      <div class="list-item">
        <span class="dot" style="background:${escapeHtml(b.job.color||'#4f7cff')}"></span>
        <div class="list-main">
          <div class="list-title">${escapeHtml(b.job.storeName)}</div>
          <div class="list-meta">${b.count}件 / ${Math.round(b.minutes/60*10)/10}時間</div>
        </div>
        <div class="list-right">${yen(b.total)}</div>
      </div>`).join('') : '<div class="empty">この月のデータはありません。</div>';
    $('#income-walls').innerHTML = walls.length ? walls.map(wallItemHTML).join('') : '<div class="empty">年収の壁が未設定です。</div>';
  }

  // ---------- Recommendations view ----------
  function renderRecommendations() {
    $('#rec-from').value = state.recFrom;
    $('#rec-to').value = state.recTo;
    $('#rec-job').value = state.recJobId;
    const from = fromDateInput(state.recFrom);
    const to = fromDateInput(state.recTo);
    if (to < from) { $('#recommendations').innerHTML = '<div class="empty">終了日は開始日以降にしてください。</div>'; return; }
    const recs = generateRecommendations(from, to, state.recJobId);
    $('#recommendations').innerHTML = recs.length ? recs.map(recCardHTML).join('') : '<div class="empty">条件に合う候補がありません。バイトの営業時間・最低勤務時間・余白を確認してください。</div>';
    bindCommonClicks($('#view-recommend'));
  }

  // ---------- Jobs ----------
  function defaultBusinessHours() {
    const rows = [];
    for (let m=1; m<=12; m++) {
      for (let wd=0; wd<7; wd++) {
        rows.push({ month:m, weekday:wd, openTime:'10:00', closeTime:'22:00', isClosed: wd===0 }); // Sun closed by default
      }
    }
    return rows;
  }

  function renderJobs() {
    const jobs = currentUser.data.jobs;
    $('#jobs-list').innerHTML = jobs.length ? jobs.map(j => `
      <div class="list-item clickable ${state.selectedJobId===j.id?'selected':''}" data-select-job="${j.id}">
        <span class="dot" style="background:${escapeHtml(j.color||'#4f7cff')}"></span>
        <div class="list-main">
          <div class="list-title">${escapeHtml(j.storeName)}</div>
          <div class="list-meta">${escapeHtml(j.genre||'ジャンル未設定')} / 時給 ${yen(j.hourlyWage)}</div>
        </div>
        <div class="list-right"><span class="badge">${escapeHtml(payRuleLabel(j))}</span></div>
      </div>`).join('') : '<div class="empty">バイトがまだ登録されていません。右側フォームから追加してください。</div>';
    bindCommonClicks($('#view-jobs'));
    if (state.selectedJobId && !getJob(state.selectedJobId)) state.selectedJobId = null;
    if (!state.selectedJobId && jobs[0]) state.selectedJobId = jobs[0].id;
    fillJobForm(state.selectedJobId ? getJob(state.selectedJobId) : null);
  }

  function payRuleLabel(j) { return `${j.closingDay==='last'?'末':j.closingDay+'日'}締め/${j.payMonthOffset==0?'当月':j.payMonthOffset==1?'翌月':'翌々月'}${j.payDay==='last'?'末':j.payDay+'日'}払`; }

  function fillJobSelectOptions() {
    const cd = $('#job-closing-day'); const pd = $('#job-pay-day');
    cd.innerHTML = Array.from({length:28},(_,i)=>`<option value="${i+1}">${i+1}日</option>`).join('') + '<option value="last">末日</option>';
    pd.innerHTML = Array.from({length:28},(_,i)=>`<option value="${i+1}">${i+1}日</option>`).join('') + '<option value="last">末日</option>';
    const hm = $('#hours-month');
    hm.innerHTML = Array.from({length:12},(_,i)=>`<option value="${i+1}">${i+1}月</option>`).join('');
  }

  let hoursDraft = []; // rows for selected job/month editing
  let hoursMonth = new Date().getMonth()+1;

  function fillJobForm(job) {
    const f = $('#job-form');
    $('#job-form-title').textContent = job ? 'バイトを編集' : 'バイトを登録';
    $('#job-delete-btn').classList.toggle('hidden', !job);
    f.reset();
    f.id.value = job?.id || '';
    f.storeName.value = job?.storeName || '';
    f.genre.value = job?.genre || '';
    f.hourlyWage.value = job?.hourlyWage ?? 1200;
    f.color.value = job?.color || COLORS[currentUser.data.jobs.length % COLORS.length];
    f.closingDay.value = job?.closingDay ?? 'last';
    f.payDay.value = job?.payDay ?? 25;
    f.payMonthOffset.value = String(job?.payMonthOffset ?? 1);
    f.minShiftMinutes.value = job?.minShiftMinutes ?? 180;
    f.bufferMinutes.value = job?.bufferMinutes ?? 60;
    f.breakRule.value = job?.breakRule || 'law';
    f.customBreakMinutes.value = job?.customBreakMinutes ?? 0;
    f.nightStart.value = job?.nightStart || '22:00';
    f.nightEnd.value = job?.nightEnd || '05:00';
    f.nightMultiplier.value = job?.nightMultiplier ?? 1.25;
    f.overtimeThresholdMinutes.value = job?.overtimeThresholdMinutes ?? 480;
    f.overtimeMultiplier.value = job?.overtimeMultiplier ?? 1.25;
    f.transportType.value = job?.transportType || 'none';
    f.transportAmount.value = job?.transportAmount ?? 0;
    hoursDraft = JSON.parse(JSON.stringify(job?.businessHours || defaultBusinessHours()));
    hoursMonth = new Date().getMonth()+1;
    $('#hours-month').value = String(hoursMonth);
    renderHoursTable();
    $('#job-form-error').textContent = '';
  }

  function renderHoursTable() {
    const rows = WEEKDAYS.map((name, wd) => {
      const r = hoursDraft.find(x => Number(x.month)===Number(hoursMonth) && Number(x.weekday)===wd) || {month:hoursMonth,weekday:wd,openTime:'10:00',closeTime:'22:00',isClosed:true};
      return `<tr>
        <td>${name}</td>
        <td><input type="checkbox" data-hours-wd="${wd}" data-hours-field="isClosed" ${r.isClosed?'':'checked'}></td>
        <td><input type="time" data-hours-wd="${wd}" data-hours-field="openTime" value="${r.openTime}" ${r.isClosed?'disabled':''}></td>
        <td><input type="text" data-hours-wd="${wd}" data-hours-field="closeTime" value="${r.closeTime}" placeholder="22:00/26:00" ${r.isClosed?'disabled':''}></td>
      </tr>`;
    }).join('');
    $('#hours-table').innerHTML = `<table class="hours-grid"><thead><tr><th>曜日</th><th>営業</th><th>開始</th><th>終了</th></tr></thead><tbody>${rows}</tbody></table>`;
    $$('#hours-table [data-hours-wd]').forEach(inp => {
      inp.addEventListener('change', () => {
        const wd = Number(inp.dataset.hoursWd);
        const field = inp.dataset.hoursField;
        let row = hoursDraft.find(x => Number(x.month)===Number(hoursMonth) && Number(x.weekday)===wd);
        if (!row) { row = {month:Number(hoursMonth),weekday:wd,openTime:'10:00',closeTime:'22:00',isClosed:true}; hoursDraft.push(row); }
        if (field === 'isClosed') { row.isClosed = !inp.checked; }
        else row[field] = inp.value;
        renderHoursTable();
      });
    });
  }

  function collectJobForm() {
    const f = $('#job-form');
    const storeName = f.storeName.value.trim();
    const hourlyWage = Number(f.hourlyWage.value);
    if (!storeName) throw new Error('店舗名を入力してください');
    if (!(hourlyWage > 0)) throw new Error('時給は0より大きい値を入力してください');
    const closingDayRaw = f.closingDay.value;
    const payDayRaw = f.payDay.value;
    const job = {
      id: f.id.value || uid('job'),
      storeName,
      genre: f.genre.value.trim(),
      hourlyWage,
      color: f.color.value || '#4f7cff',
      closingDay: closingDayRaw === 'last' ? 'last' : Number(closingDayRaw),
      payDay: payDayRaw === 'last' ? 'last' : Number(payDayRaw),
      payMonthOffset: Number(f.payMonthOffset.value),
      minShiftMinutes: Math.max(30, Number(f.minShiftMinutes.value || 180)),
      bufferMinutes: Math.max(0, Number(f.bufferMinutes.value || 0)),
      breakRule: f.breakRule.value,
      customBreakMinutes: Math.max(0, Number(f.customBreakMinutes.value || 0)),
      nightStart: f.nightStart.value || '22:00',
      nightEnd: f.nightEnd.value || '05:00',
      nightMultiplier: Math.max(1, Number(f.nightMultiplier.value || 1.25)),
      overtimeThresholdMinutes: Math.max(0, Number(f.overtimeThresholdMinutes.value || 480)),
      overtimeMultiplier: Math.max(1, Number(f.overtimeMultiplier.value || 1.25)),
      transportType: f.transportType.value,
      transportAmount: Math.max(0, Number(f.transportAmount.value || 0)),
      businessHours: JSON.parse(JSON.stringify(hoursDraft)),
    };
    // validate hours
    for (const r of job.businessHours) {
      if (r.isClosed) continue;
      if (!/^\d{2}:\d{2}$/.test(r.openTime)) throw new Error('営業時間の開始時刻が不正です');
      if (!/^\d{2}:\d{2}$/.test(r.closeTime)) throw new Error('営業時間の終了時刻が不正です');
      const [oh,om]=r.openTime.split(':').map(Number);
      const [ch,cm]=r.closeTime.split(':').map(Number);
      if (oh>23||om>59||cm>59||ch<0) throw new Error('営業時間の形式が不正です');
      const openMin=oh*60+om, closeMin=ch*60+cm;
      if (closeMin === openMin) throw new Error('営業時間の開始と終了が同じ曜日があります');
    }
    return job;
  }

  function saveJob(job) {
    const idx = currentUser.data.jobs.findIndex(j => j.id === job.id);
    if (idx >= 0) currentUser.data.jobs[idx] = job; else currentUser.data.jobs.push(job);
    state.selectedJobId = job.id;
    persist();
    fillJobSelects();
    renderJobs();
    toast('バイトを保存しました');
  }

  function deleteJob(id) {
    const job = getJob(id); if (!job) return;
    if (!confirm(`「${job.storeName}」を削除しますか？関連するシフトも削除されます。`)) return;
    currentUser.data.jobs = currentUser.data.jobs.filter(j => j.id !== id);
    currentUser.data.events = currentUser.data.events.filter(e => e.jobId !== id);
    if (state.selectedJobId === id) state.selectedJobId = null;
    persist();
    fillJobSelects();
    renderJobs();
    toast('バイトを削除しました');
  }

  // ---------- Walls / settings ----------
  function renderSettings() {
    const walls = currentUser.data.walls;
    $('#walls-list').innerHTML = walls.length ? walls.map(w => `
      <div class="list-item clickable ${state.selectedWallId===w.id?'selected':''}" data-select-wall="${w.id}">
        <div class="list-main">
          <div class="list-title">${escapeHtml(w.name)}</div>
          <div class="list-meta">${w.includeTransport?'交通費を含める':'交通費を含めない'}</div>
        </div>
        <div class="list-right">${yen(w.amount)}</div>
      </div>`).join('') : '<div class="empty">年収の壁がありません。</div>';
    bindCommonClicks($('#view-settings'));
    if (state.selectedWallId && !getWall(state.selectedWallId)) state.selectedWallId = null;
    if (!state.selectedWallId && walls[0]) state.selectedWallId = walls[0].id;
    fillWallForm(state.selectedWallId ? getWall(state.selectedWallId) : null);
  }

  function fillWallForm(w) {
    const f = $('#wall-form');
    f.id.value = w?.id || '';
    f.name.value = w?.name || '';
    f.amount.value = w?.amount ?? '';
    f.includeTransport.checked = !!w?.includeTransport;
    $('#wall-delete-btn').classList.toggle('hidden', !w);
    $('#wall-form-error').textContent = '';
  }

  function saveWall(w) {
    const idx = currentUser.data.walls.findIndex(x => x.id === w.id);
    if (idx >= 0) currentUser.data.walls[idx] = w; else currentUser.data.walls.push(w);
    state.selectedWallId = w.id;
    persist();
    renderSettings();
    renderHome();
    toast('年収の壁を保存しました');
  }

  // ---------- Events modal ----------
  function openEventModal(ev = null, options = {}) {
    const isNew = !ev?.id;
    $('#event-modal-title').textContent = isNew ? '予定を追加' : '予定を編集';
    const f = $('#event-form');
    f.reset();
    f.id.value = ev?.id || '';
    f.kind.value = ev?.kind || 'shift';
    f.jobId.value = ev?.jobId || (currentUser.data.jobs[0]?.id || '');
    f.title.value = ev?.title || '';
    const start = ev?.startAt ? new Date(ev.startAt) : new Date();
    const end = ev?.endAt ? new Date(ev.endAt) : new Date(start.getTime()+3*3600000);
    f.startAt.value = toLocalInput(start);
    f.endAt.value = toLocalInput(end);
    f.actualBreakMinutes.value = ev?.actualBreakMinutes ?? '';
    f.note.value = ev?.note || '';
    $('#event-delete-btn').classList.toggle('hidden', isNew);
    $('#event-form-error').textContent = '';
    syncEventFormKind();
    fillShiftHistorySelect(ev?.id || '');
    // New shift: keep the selected calendar day, fill job/time/break from history.
    if (isNew && f.kind.value === 'shift' && options.autoFill !== false) {
      const tpl = pickShiftTemplate(start);
      if (tpl) {
        let base = start;
        if (!ev?.startAt) {
          // Quick-add has no chosen day. If the history time already passed today, use tomorrow.
          const t0 = new Date(tpl.startAt);
          const candidate = new Date(start.getFullYear(), start.getMonth(), start.getDate(), t0.getHours(), t0.getMinutes());
          if (candidate < new Date()) base = addDays(startOfDay(start), 1);
        }
        applyShiftTemplate(tpl, base);
      }
    }
    updateEventPreview();
    $('#event-modal').classList.remove('hidden');
  }

  function closeEventModal() { $('#event-modal').classList.add('hidden'); }

  function syncEventFormKind() {
    const kind = $('#event-kind').value;
    $('#event-job-field').classList.toggle('hidden', kind !== 'shift');
    $('#event-history-field').classList.toggle('hidden', kind !== 'shift');
    $('#event-title-field').classList.toggle('hidden', kind !== 'other');
    $('#event-break-field').classList.toggle('hidden', kind !== 'shift');
    $('#event-pay-preview').classList.toggle('hidden', kind !== 'shift');
  }

  function updateEventPreview() {
    const f = $('#event-form');
    if (f.kind.value !== 'shift') { $('#event-pay-preview').innerHTML=''; return; }
    const job = getJob(f.jobId.value);
    const start = parseLocalInput(f.startAt.value);
    const end = parseLocalInput(f.endAt.value);
    if (!job || !start || !end || end <= start) { $('#event-pay-preview').innerHTML = '<div class="muted small-text">開始・終了とバイトを入力すると給与見込みを表示します。</div>'; return; }
    const ev = { startAt:start.toISOString(), endAt:end.toISOString(), actualBreakMinutes: f.actualBreakMinutes.value === '' ? null : Number(f.actualBreakMinutes.value), jobId: job.id, kind:'shift' };
    const pay = calcShiftPay(ev, job);
    const overlap = findOverlap({ ...ev, id: f.id.value || null });
    $('#event-pay-preview').innerHTML = `
      <div class="pay-preview-grid">
        <div><div class="k">見込み給与</div><div class="v total">${yen(pay.total)}</div></div>
        <div><div class="k">実労働</div><div class="v">${Math.round(pay.workMinutes/60*10)/10}時間</div></div>
        <div><div class="k">深夜/残業</div><div class="v">${pay.nightMinutes}分 / ${pay.otMinutes}分</div></div>
        <div><div class="k">支払日</div><div class="v">${fmtDate(pay.payDate)}</div></div>
      </div>
      ${overlap ? `<div style="margin-top:10px;color:var(--warning);font-size:.85rem;font-weight:600;">既存予定と重複しています（登録は可能です）。</div>`:''}
      <div style="margin-top:8px;font-size:.78rem;color:var(--muted);">表示額は概算です。円未満はシフト単位で切り捨てます。</div>`;
  }

  function findOverlap(ev) {
    const s = new Date(ev.startAt), e = new Date(ev.endAt);
    return currentUser.data.events.some(x => x.id !== ev.id && new Date(x.startAt) < e && new Date(x.endAt) > s);
  }

  function saveEventFromForm() {
    const f = $('#event-form');
    const kind = f.kind.value;
    const start = parseLocalInput(f.startAt.value);
    const end = parseLocalInput(f.endAt.value);
    if (!start || !end) throw new Error('開始・終了日時を入力してください');
    if (end <= start) throw new Error('終了日時は開始日時より後にしてください');
    const ev = {
      id: f.id.value || uid('evt'),
      kind,
      title: kind === 'other' ? (f.title.value.trim() || '予定') : '',
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      jobId: kind === 'shift' ? f.jobId.value : null,
      actualBreakMinutes: kind === 'shift' && f.actualBreakMinutes.value !== '' ? Number(f.actualBreakMinutes.value) : null,
      note: f.note.value.trim(),
    };
    if (kind === 'shift') {
      if (!ev.jobId || !getJob(ev.jobId)) throw new Error('バイトを選択してください');
      const gross = minutesBetween(start, end);
      if (ev.actualBreakMinutes != null && (ev.actualBreakMinutes < 0 || ev.actualBreakMinutes >= gross)) throw new Error('休憩時間は勤務時間未満にしてください');
    }
    const idx = currentUser.data.events.findIndex(x => x.id === ev.id);
    if (idx >= 0) currentUser.data.events[idx] = ev; else currentUser.data.events.push(ev);
    persist();
    closeEventModal();
    renderAll();
    toast('予定を保存しました');
  }

  function deleteEvent(id) {
    const ev = getEvent(id); if (!ev) return;
    if (!confirm('この予定を削除しますか？')) return;
    currentUser.data.events = currentUser.data.events.filter(e => e.id !== id);
    persist();
    closeEventModal();
    renderAll();
    toast('予定を削除しました');
  }

  // ---------- Selects / common ----------
  function fillJobSelects() {
    const jobs = currentUser.data.jobs;
    const eventJob = $('#event-job');
    eventJob.innerHTML = jobs.length ? jobs.map(j => `<option value="${j.id}">${escapeHtml(j.storeName)}</option>`).join('') : '<option value="">先にバイトを登録してください</option>';
    const recJob = $('#rec-job');
    const cur = recJob.value;
    recJob.innerHTML = '<option value="">すべて</option>' + jobs.map(j => `<option value="${j.id}">${escapeHtml(j.storeName)}</option>`).join('');
    recJob.value = cur;
  }

  function bindCommonClicks(root=document) {
    $$('[data-goto]', root).forEach(b => b.onclick = () => setView(b.dataset.goto));
    $$('[data-edit-event]', root).forEach(el => el.onclick = (e) => { e.stopPropagation(); openEventModal(getEvent(el.dataset.editEvent)); });
    $$('[data-select-job]', root).forEach(el => el.onclick = () => { state.selectedJobId = el.dataset.selectJob; renderJobs(); });
    $$('[data-select-wall]', root).forEach(el => el.onclick = () => { state.selectedWallId = el.dataset.selectWall; renderSettings(); });
    $$('[data-add-rec]', root).forEach(btn => btn.onclick = () => {
      const d = JSON.parse(btn.dataset.addRec);
      openEventModal({ kind:'shift', jobId:d.jobId, startAt:d.start, endAt:d.end, actualBreakMinutes:null }, { autoFill: false });
    });
  }

  // ---------- Event wiring ----------
  function wire() {
    // auth tabs
    $$('.auth-tab').forEach(tab => tab.addEventListener('click', () => {
      $$('.auth-tab').forEach(t=>t.classList.remove('active'));
      tab.classList.add('active');
      const isLogin = tab.dataset.authTab === 'login';
      $('#login-form').classList.toggle('hidden', !isLogin);
      $('#signup-form').classList.toggle('hidden', isLogin);
    }));
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault(); $('#login-error').textContent='';
      const fd = new FormData(e.target);
      try { await login(fd.get('email').trim(), fd.get('password')); }
      catch(err) { $('#login-error').textContent = err.message; }
    });
    $('#signup-form').addEventListener('submit', async (e) => {
      e.preventDefault(); $('#signup-error').textContent='';
      const fd = new FormData(e.target);
      const pw = fd.get('password');
      if (pw !== fd.get('confirm')) { $('#signup-error').textContent = 'パスワードが一致しません'; return; }
      if (String(pw).length < 8) { $('#signup-error').textContent = 'パスワードは8文字以上にしてください'; return; }
      try { await signup(fd.get('email').trim(), pw); }
      catch(err) { $('#signup-error').textContent = err.message; }
    });
    $('#logout-btn').addEventListener('click', logout);

    // nav
    $$('.nav-item').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
    $('#mobile-nav-toggle').addEventListener('click', () => $('.sidebar').classList.toggle('open'));
    document.addEventListener('click', (e) => {
      const sb = $('.sidebar'); const toggle = $('#mobile-nav-toggle');
      if (window.innerWidth <= 860 && sb.classList.contains('open') && !sb.contains(e.target) && !toggle.contains(e.target)) sb.classList.remove('open');
    });

    $('#quick-add-btn').addEventListener('click', () => openEventModal());

    // calendar
    $('#cal-prev').addEventListener('click', () => { state.calDate = state.calMode==='month' ? addMonths(state.calDate,-1) : addDays(state.calDate,-7); renderCalendar(); });
    $('#cal-next').addEventListener('click', () => { state.calDate = state.calMode==='month' ? addMonths(state.calDate,1) : addDays(state.calDate,7); renderCalendar(); });
    $('#cal-today').addEventListener('click', () => { state.calDate = startOfDay(new Date()); renderCalendar(); });
    $$('#cal-mode .seg').forEach(b => b.addEventListener('click', () => { state.calMode = b.dataset.mode; renderCalendar(); }));

    // income
    $('#income-month').addEventListener('change', e => { state.incomeMonth = e.target.value; renderIncome(); });
    $$('#income-basis .seg').forEach(b => b.addEventListener('click', () => { state.incomeBasis = b.dataset.basis; renderIncome(); }));

    // recommendations
    $('#rec-run').addEventListener('click', () => {
      state.recFrom = $('#rec-from').value; state.recTo = $('#rec-to').value; state.recJobId = $('#rec-job').value; renderRecommendations();
    });

    // jobs
    fillJobSelectOptions();
    $('#hours-month').addEventListener('change', e => { hoursMonth = Number(e.target.value); renderHoursTable(); });
    $('#hours-copy-prev').addEventListener('click', () => {
      const prev = hoursMonth === 1 ? 12 : hoursMonth - 1;
      for (let wd=0; wd<7; wd++) {
        const src = hoursDraft.find(r => Number(r.month)===prev && Number(r.weekday)===wd);
        let dst = hoursDraft.find(r => Number(r.month)===Number(hoursMonth) && Number(r.weekday)===wd);
        if (!dst) { dst = {month:Number(hoursMonth),weekday:wd,openTime:'10:00',closeTime:'22:00',isClosed:true}; hoursDraft.push(dst); }
        if (src) { dst.openTime=src.openTime; dst.closeTime=src.closeTime; dst.isClosed=src.isClosed; }
      }
      renderHoursTable(); toast('前月の営業時間をコピーしました');
    });
    $('#job-form').addEventListener('submit', (e) => {
      e.preventDefault(); $('#job-form-error').textContent='';
      try { saveJob(collectJobForm()); } catch(err) { $('#job-form-error').textContent = err.message; }
    });
    $('#job-new-btn').addEventListener('click', () => { state.selectedJobId = null; fillJobForm(null); });
    $('#job-reset-btn').addEventListener('click', () => { state.selectedJobId = null; fillJobForm(null); });
    $('#job-delete-btn').addEventListener('click', () => { const id = $('#job-form').id.value; if (id) deleteJob(id); });

    // settings walls
    $('#wall-add-btn').addEventListener('click', () => { state.selectedWallId = null; fillWallForm(null); });
    $('#wall-form').addEventListener('submit', (e) => {
      e.preventDefault(); $('#wall-form-error').textContent='';
      const f = e.target;
      const name = f.name.value.trim(); const amount = Number(f.amount.value);
      if (!name) { $('#wall-form-error').textContent = '名称を入力してください'; return; }
      if (!(amount > 0)) { $('#wall-form-error').textContent = '金額は0より大きい値を入力してください'; return; }
      saveWall({ id: f.id.value || uid('wall'), name, amount: Math.floor(amount), includeTransport: f.includeTransport.checked });
    });
    $('#wall-delete-btn').addEventListener('click', () => {
      const id = $('#wall-form').id.value; const w = getWall(id); if (!w) return;
      if (!confirm(`「${w.name}」を削除しますか？`)) return;
      currentUser.data.walls = currentUser.data.walls.filter(x => x.id !== id);
      state.selectedWallId = null; persist(); renderSettings(); renderHome(); toast('年収の壁を削除しました');
    });

    // event modal
    $$('[data-close-modal]').forEach(el => el.addEventListener('click', closeEventModal));
    $('#event-kind').addEventListener('change', () => { syncEventFormKind(); updateEventPreview(); });
    $('#event-history').addEventListener('change', (e) => {
      const tpl = getEvent(e.target.value);
      if (!tpl) return;
      const base = parseLocalInput($('#event-form').startAt.value) || new Date();
      applyShiftTemplate(tpl, base);
    });
    ['change','input'].forEach(evt => $('#event-form').addEventListener(evt, (e) => { if (['startAt','endAt','actualBreakMinutes','jobId','kind'].includes(e.target.name)) updateEventPreview(); }));
    $('#event-form').addEventListener('submit', (e) => { e.preventDefault(); $('#event-form-error').textContent=''; try { saveEventFromForm(); } catch(err){ $('#event-form-error').textContent = err.message; } });
    $('#event-delete-btn').addEventListener('click', () => { const id = $('#event-form').id.value; if (id) deleteEvent(id); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeEventModal(); });
  }

  // ---------- Init ----------
  function init() {
    wire();
    if (tryRestoreSession()) showMain();
    else showAuth();
  }

  // expose for debug
  window.__shiftApp = { get db(){return db;}, get currentUser(){return currentUser;} };
  document.addEventListener('DOMContentLoaded', init);
})();
