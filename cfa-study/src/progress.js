// Progress tab: exam countdown, "am I on track?", progress vs plan, weekly hours, subjects,
// study rhythm, modules needing attention, practice accuracy and reading speed.
// All of it is plain arithmetic on what you have logged in the app. No AI, no internet.

const DAY = 86400000;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export async function buildProgress(ctx) {
  const { state, db, esc, fmtMin, totalsFrom, LEVEL2_SUBJECTS, today, localDay, shiftDay } = ctx;
  const T = today();
  const exam = await db.meta('examDate');
  const revWeeks = +((await db.meta('revisionWeeks')) ?? 4);
  const days = await db.all('days');
  const videos = await db.all('videos');
  const dayRec = new Map(days.map((d) => [d.date, d]));
  const vidsBy = new Map();
  for (const v of videos) { if (!vidsBy.has(v.date)) vidsBy.set(v.date, []); vidsBy.get(v.date).push(v); }
  const totalsOn = (d) => totalsFrom(dayRec.get(d), vidsBy.get(d) || []);

  // ---- items: totals, done, ticks per day, per subject / module
  const subs = [...state.subjects.values()];
  let total = 0, done = 0;
  const ticksByDay = new Map(), ticksByHour = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const doneAt = [];
  const modules = [];
  const subjStats = new Map();
  for (const s of subs) {
    let st = 0, sd = 0;
    for (const m of s.tree.modules) {
      let mt = 0, md = 0;
      for (const sec of m.sections) for (const node of [sec, ...sec.subsections]) for (const it of node.items) {
        mt++;
        const at = state.progress.get(`${s.id}/${it.id}`);
        if (at) { md++; doneAt.push(at); }
      }
      modules.push({ sid: s.id, subject: s.title, m, total: mt, done: md, video: videos.filter((v) => v.subject === s.title && v.moduleId === m.id).reduce((n, v) => n + (+v.minutes || 0), 0) });
      st += mt; sd += md;
    }
    subjStats.set(s.title, { sid: s.id, total: st, done: sd });
    total += st; done += sd;
  }
  for (const at of doneAt) {
    const d = localDay(at); ticksByDay.set(d, (ticksByDay.get(d) || 0) + 1);
    const t = new Date(at); ticksByHour[(t.getDay() + 6) % 7][t.getHours()]++;
  }
  const left = total - done;
  const pct = total ? done / total : 0;

  // ---- time
  let allReading = 0, allMin = 0;
  const allDates = new Set([...dayRec.keys(), ...vidsBy.keys()]);
  for (const d of allDates) { const t = totalsOn(d); allReading += t.reading; allMin += t.total; }
  const last7 = Array.from({ length: 7 }, (_, i) => shiftDay(T, -i));
  const ticks7 = last7.reduce((n, d) => n + (ticksByDay.get(d) || 0), 0);
  const min7 = last7.reduce((n, d) => n + totalsOn(d).total, 0);
  const pace = ticks7 / 7;
  const minPerItem = done >= 5 && allReading > 0 ? allReading / done : null;

  // ---- deadlines and pace
  const daysBetween = (a, b) => Math.round((new Date(`${b}T12:00:00`) - new Date(`${a}T12:00:00`)) / DAY);
  const daysToExam = exam ? daysBetween(T, exam) : null;
  const deadline = exam ? shiftDay(exam, -revWeeks * 7) : null;
  let daysToDeadline = deadline ? daysBetween(T, deadline) : null;
  let target = deadline;
  if (daysToDeadline != null && daysToDeadline < 1 && daysToExam > 0) { target = exam; daysToDeadline = daysToExam; }
  const needed = target && daysToDeadline > 0 ? left / daysToDeadline : null;
  const finishDays = pace > 0 ? Math.ceil(left / pace) : null;
  const finish = finishDays != null ? shiftDay(T, finishDays) : null;
  let status;
  if (!total) status = { k: 'none', icon: '•', label: 'Import a book to start', text: 'Your plan appears once a subject is imported.' };
  else if (!left) status = { k: 'good', icon: '✓', label: 'Everything read', text: 'Now it is revision and practice time.' };
  else if (!exam) status = { k: 'none', icon: '•', label: 'Pick your exam date', text: 'Choose the date above to see the pace you need.' };
  else if (needed == null) status = { k: 'critical', icon: '!', label: 'Exam date has passed', text: 'Pick your next exam date above.' };
  else if (!pace) status = { k: 'warning', icon: '!', label: 'No reading in the last 7 days', text: `You need about ${Math.ceil(needed)} items a day from today.` };
  else {
    const r = pace / needed;
    const diff = finishDays - daysToDeadline;
    const when = diff <= 0 ? `${-diff} day${diff === -1 ? '' : 's'} early` : `${diff} day${diff === 1 ? '' : 's'} late`;
    status = r >= 1 ? { k: 'good', icon: '✓', label: 'On track', text: `At this pace you finish ${when}.` }
      : r >= 0.75 ? { k: 'warning', icon: '!', label: 'A little behind', text: `At this pace you finish ${when}. Add about ${Math.ceil(needed - pace)} items a day.` }
      : { k: 'critical', icon: '✕', label: 'Behind', text: `At this pace you finish ${when}. You need ${Math.ceil(needed)} a day, you're doing ${pace.toFixed(1)}.` };
  }

  // ---- burn-up series
  const firstTick = [...ticksByDay.keys()].sort()[0];
  const start = firstTick ? shiftDay(firstTick, -1) : shiftDay(T, -7);
  let end = target && target > T ? target : shiftDay(T, 14);
  if (finish && finish > end && daysBetween(end, finish) < 120) end = finish;
  const span = Math.max(7, daysBetween(start, end));
  const series = [];
  let cum = 0;
  for (let i = 0; i <= daysBetween(start, T); i++) { const d = shiftDay(start, i); cum += ticksByDay.get(d) || 0; series.push({ d, v: cum }); }

  // ---- weeks (Mon–Sun), last 8
  const monday = (d) => { const x = new Date(`${d}T12:00:00`); return shiftDay(d, -((x.getDay() + 6) % 7)); };
  const weeks = [];
  for (let w = 7; w >= 0; w--) {
    const ws = shiftDay(monday(T), -7 * w);
    const t = { start: ws, reading: 0, video: 0, practice: 0, total: 0, q: 0, qc: 0, ticks: 0 };
    for (let i = 0; i < 7; i++) {
      const d = shiftDay(ws, i), x = totalsOn(d), r = dayRec.get(d);
      t.reading += x.reading; t.video += x.video; t.practice += x.practice; t.total += x.total; t.ticks += ticksByDay.get(d) || 0;
      t.q += +r?.qAttempted || 0; t.qc += +r?.qCorrect || 0;
    }
    weeks.push(t);
  }
  let allQ = 0, allQc = 0;
  for (const r of days) { allQ += +r.qAttempted || 0; allQc += +r.qCorrect || 0; }

  // ---- subject time (reading seconds per subject id + video minutes per subject title)
  const readBySid = new Map();
  for (const r of days) for (const [sid, sec] of Object.entries(r.readingBySubject || {})) readBySid.set(sid, (readBySid.get(sid) || 0) + sec / 60);
  const vidBySubject = new Map();
  for (const v of videos) vidBySubject.set(v.subject, (vidBySubject.get(v.subject) || 0) + (+v.minutes || 0));

  // ---- best study slot
  let best = null;
  ticksByHour.forEach((row, wd) => row.forEach((n, h) => { if (n && (!best || n > best.n)) best = { wd, h, n }; }));

  // ======================= HTML =======================
  const fmtDate = (d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, opts);
  const count = (n, dec = 0, suffix = '') => `<span data-count="${n}" data-dec="${dec}" data-suffix="${esc(suffix)}">${(+n).toFixed(dec)}${esc(suffix)}</span>`;
  const R = 74, C = 2 * Math.PI * R;
  const hero = `
    <section class="pg-card pg-hero anim-in" style="--i:0">
      <div class="pg-ring-wrap">
        <svg viewBox="0 0 180 180" class="pg-ring" role="img" aria-label="${Math.round(pct * 100)}% of imported items done">
          <defs><linearGradient id="pgRingGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--c-read)"/><stop offset="1" stop-color="var(--c-prac)"/></linearGradient></defs>
          <circle cx="90" cy="90" r="${R}" class="pg-ring-bg"/>
          <circle cx="90" cy="90" r="${R}" class="pg-ring-fg" stroke="url(#pgRingGrad)" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-offset="${C * (1 - pct)}" transform="rotate(-90 90 90)"/>
        </svg>
        <div class="pg-ring-text"><b>${count(pct * 100, 0, '%')}</b><span>${done} of ${total} items</span></div>
      </div>
      <div class="pg-count">
        ${exam ? `<div class="pg-big">${daysToExam >= 0 ? count(daysToExam) : '—'}</div><div class="pg-big-label">days to your exam</div>
          <div class="muted small">${fmtDate(exam, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>
          ${deadline && daysBetween(T, deadline) > 0 ? `<div class="pg-sub">First reading due in <b>${daysBetween(T, deadline)} days</b> · ${fmtDate(deadline)} <span class="muted">(${revWeeks} weeks kept for revision)</span></div>` : ''}`
          : `<div class="pg-big-label">When is your exam?</div><p class="muted small">Pick the date and the app works out the pace you need.</p>`}
        <div class="pg-dates">
          <label>Exam date <input type="date" data-exam value="${esc(exam || '')}"></label>
          <label>Revision weeks <select data-rev>${[0, 2, 4, 6, 8].map((n) => `<option value="${n}" ${n === revWeeks ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        </div>
      </div>
    </section>`;

  const maxPace = Math.max(needed || 0, pace, 1);
  const track = `
    <section class="pg-card anim-in" style="--i:1">
      <h3>Am I on track?</h3>
      <div class="pg-status st-${status.k}"><span class="pg-status-icon" aria-hidden="true">${status.icon}</span><div><b>${esc(status.label)}</b><div class="small">${esc(status.text)}</div></div></div>
      <div class="pg-pace">
        <div class="pg-pace-row"><span>Needed per day</span><div class="pg-pace-bar"><i class="need" style="--w:${needed ? (needed / maxPace) * 100 : 0}%"></i></div><b>${needed ? count(needed, 1) : '—'}</b></div>
        <div class="pg-pace-row"><span>Your last 7 days</span><div class="pg-pace-bar"><i class="have" style="--w:${(pace / maxPace) * 100}%"></i></div><b>${count(pace, 1)}</b></div>
      </div>
      <div class="pg-mini-tiles">
        <div><b>${finish ? fmtDate(finish, { day: 'numeric', month: 'short' }) : '—'}</b><span>forecast finish</span></div>
        <div><b>${count(left)}</b><span>items left</span></div>
        <div><b>${fmtMin(min7 / 7)}</b><span>a day, last 7 days</span></div>
        <div><b>${needed && minPerItem ? fmtMin(needed * minPerItem) : '—'}</b><span>reading a day needed</span></div>
      </div>
      ${subs.length < LEVEL2_SUBJECTS.length ? `<p class="muted small pg-note">Based on the ${subs.length} subject${subs.length === 1 ? '' : 's'} you have imported. Import the others so the plan covers the whole syllabus.</p>` : ''}
    </section>`;

  // burn-up chart
  const W = 760, H = 260, P = { l: 44, r: 16, t: 14, b: 28 };
  const yMax = Math.max(total, 1);
  const xOf = (d) => P.l + (daysBetween(start, d) / span) * (W - P.l - P.r);
  const yOf = (v) => H - P.b - (v / yMax) * (H - P.t - P.b);
  const actualPath = series.map((p, i) => `${i ? 'L' : 'M'}${xOf(p.d).toFixed(1)},${yOf(p.v).toFixed(1)}`).join('');
  const areaPath = series.length ? `${actualPath}L${xOf(series[series.length - 1].d).toFixed(1)},${yOf(0)}L${xOf(series[0].d).toFixed(1)},${yOf(0)}Z` : '';
  const planPath = target ? `M${xOf(start)},${yOf(0)}L${xOf(target).toFixed(1)},${yOf(total).toFixed(1)}` : '';
  const projEnd = finish && daysBetween(T, finish) <= span ? finish : shiftDay(T, Math.max(0, daysBetween(T, end)));
  const projPath = pace > 0 ? `M${xOf(T).toFixed(1)},${yOf(done).toFixed(1)}L${xOf(projEnd).toFixed(1)},${yOf(Math.min(total, done + pace * daysBetween(T, projEnd))).toFixed(1)}` : '';
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * yMax));
  const xTicks = Array.from({ length: 5 }, (_, i) => shiftDay(start, Math.round((span * i) / 4)));
  const burn = `
    <section class="pg-card pg-wide anim-in" style="--i:2">
      <div class="pg-head"><h3>Items done vs your plan</h3>
        <div class="pg-legend small"><span><i class="lg-line" style="--c:var(--c-read)"></i>Done (${done})</span>${target ? '<span><i class="lg-dash" style="--c:var(--muted)"></i>Plan</span>' : ''}${projPath ? '<span><i class="lg-dash" style="--c:var(--c-read)"></i>Your pace</span>' : ''}</div></div>
      <div class="pg-chart" data-burn>
        <svg viewBox="0 0 ${W} ${H}" class="pg-svg" role="img" aria-label="Cumulative items done compared with the plan">
          <defs><linearGradient id="pgArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--c-read)" stop-opacity=".32"/><stop offset="1" stop-color="var(--c-read)" stop-opacity="0"/></linearGradient></defs>
          ${yTicks.map((v) => `<line class="pg-grid" x1="${P.l}" x2="${W - P.r}" y1="${yOf(v)}" y2="${yOf(v)}"/><text class="pg-axis" x="${P.l - 8}" y="${yOf(v) + 4}" text-anchor="end">${v}</text>`).join('')}
          ${xTicks.map((d, i) => `<text class="pg-axis" x="${xOf(d)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}">${fmtDate(d, { day: 'numeric', month: 'short' })}</text>`).join('')}
          ${target ? `<line class="pg-marker" x1="${xOf(target)}" x2="${xOf(target)}" y1="${P.t}" y2="${H - P.b}"/><text class="pg-axis pg-marker-label" x="${xOf(target) - 6}" y="${H - P.b - 8}" text-anchor="end">reading deadline ${fmtDate(target, { day: 'numeric', month: 'short' })}</text>` : ''}
          <line class="pg-today" x1="${xOf(T)}" x2="${xOf(T)}" y1="${P.t}" y2="${H - P.b}"/>
          ${planPath ? `<path class="pg-plan fade" d="${planPath}"/>` : ''}
          ${areaPath ? `<path class="pg-area fade" d="${areaPath}" fill="url(#pgArea)"/>` : ''}
          ${actualPath ? `<path class="pg-actual draw" d="${actualPath}"/>` : ''}
          ${projPath ? `<path class="pg-proj draw" d="${projPath}"/>` : ''}
          ${series.length ? `<circle class="pg-now" cx="${xOf(T)}" cy="${yOf(done)}" r="5"/>` : ''}
          <line class="pg-cross" x1="0" x2="0" y1="${P.t}" y2="${H - P.b}" hidden/>
          <circle class="pg-cross-dot" r="5" hidden/>
          <rect class="pg-hit" x="${P.l}" y="${P.t}" width="${W - P.l - P.r}" height="${H - P.t - P.b}" fill="transparent"/>
        </svg>
      </div>
      ${!doneAt.length ? '<p class="muted small">Tick a few items and this line starts climbing.</p>' : ''}
    </section>`;

  // weekly stacked bars
  const wMax = Math.max(60, ...weeks.map((w) => w.total));
  const niceMax = Math.ceil(wMax / 60) * 60;
  const BW = 760, BH = 220, BP = { l: 40, r: 8, t: 10, b: 28 };
  const slot = (BW - BP.l - BP.r) / weeks.length, bw = Math.min(46, slot * 0.6);
  const yB = (m) => (m / niceMax) * (BH - BP.t - BP.b);
  const hourTicks = Array.from({ length: 5 }, (_, i) => Math.round((niceMax / 4) * i));
  const bars = weeks.map((w, i) => {
    const x = BP.l + slot * i + (slot - bw) / 2;
    let y = BH - BP.b;
    const segs = ['reading', 'video', 'practice'].map((k) => {
      if (!w[k]) return '';
      const h = yB(w[k]); y -= h;
      const gap = 2;
      return `<rect class="pg-bar seg-${k}" x="${x.toFixed(1)}" y="${(y + gap / 2).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, h - gap).toFixed(1)}" rx="4" style="--d:${i * 60}ms"/>`;
    }).join('');
    const tip = `Week of ${fmtDate(w.start, { day: 'numeric', month: 'short' })}\nReading ${fmtMin(w.reading)} · Videos ${fmtMin(w.video)} · Practice ${fmtMin(w.practice)}\nTotal ${fmtMin(w.total)} · ${w.ticks} items ticked`;
    return `<g class="pg-bar-g" data-tip="${esc(tip)}">${segs}<rect x="${(BP.l + slot * i).toFixed(1)}" y="${BP.t}" width="${slot.toFixed(1)}" height="${BH - BP.t - BP.b}" fill="transparent"/>
      <text class="pg-axis" x="${(x + bw / 2).toFixed(1)}" y="${BH - 9}" text-anchor="middle">${fmtDate(w.start, { day: 'numeric', month: 'short' })}</text>
      ${w.total ? `<text class="pg-val" x="${(x + bw / 2).toFixed(1)}" y="${(BH - BP.b - yB(w.total) - 6).toFixed(1)}" text-anchor="middle">${Math.round(w.total / 6) / 10}h</text>` : ''}</g>`;
  }).join('');
  const sum8 = weeks.reduce((a, w) => ({ r: a.r + w.reading, v: a.v + w.video, p: a.p + w.practice }), { r: 0, v: 0, p: 0 });
  const weekly = `
    <section class="pg-card pg-wide anim-in" style="--i:3">
      <div class="pg-head"><h3>Hours each week</h3>
        <div class="pg-legend small"><span><i style="--c:var(--c-read)"></i>Reading ${fmtMin(sum8.r)}</span><span><i style="--c:var(--c-video)"></i>Videos ${fmtMin(sum8.v)}</span><span><i style="--c:var(--c-prac)"></i>Practice ${fmtMin(sum8.p)}</span></div></div>
      <div class="pg-chart"><svg viewBox="0 0 ${BW} ${BH}" class="pg-svg" role="img" aria-label="Study hours per week for the last 8 weeks">
        ${hourTicks.map((m) => `<line class="pg-grid" x1="${BP.l}" x2="${BW - BP.r}" y1="${BH - BP.b - yB(m)}" y2="${BH - BP.b - yB(m)}"/><text class="pg-axis" x="${BP.l - 6}" y="${BH - BP.b - yB(m) + 4}" text-anchor="end">${m / 60}h</text>`).join('')}
        ${bars}</svg></div>
      <details class="pg-table small"><summary>See as a table</summary><table><tr><th>Week of</th><th>Reading</th><th>Videos</th><th>Practice</th><th>Total</th><th>Items</th></tr>
        ${weeks.map((w) => `<tr><td>${fmtDate(w.start, { day: 'numeric', month: 'short' })}</td><td>${fmtMin(w.reading)}</td><td>${fmtMin(w.video)}</td><td>${fmtMin(w.practice)}</td><td>${fmtMin(w.total)}</td><td>${w.ticks}</td></tr>`).join('')}</table></details>
    </section>`;

  // subjects
  const r2 = 30, c2 = 2 * Math.PI * r2;
  const subjects = `
    <section class="pg-card pg-wide anim-in" style="--i:4">
      <div class="pg-head"><h3>All 10 subjects</h3><span class="muted small">ring = items done · time = reading + videos</span></div>
      <div class="pg-subjects">${LEVEL2_SUBJECTS.map((title, i) => {
        const s = subjStats.get(title) || [...subjStats.entries()].find(([t]) => t.toLowerCase().startsWith(title.toLowerCase().split(' ')[0]))?.[1];
        const p = s && s.total ? s.done / s.total : 0;
        const mins = (s ? readBySid.get(s.sid) || 0 : 0) + (vidBySubject.get(title) || 0);
        return `<a class="pg-subj ${s ? '' : 'off'}" href="${s ? `#/s/${s.sid}` : '#/settings'}" style="--d:${i * 70}ms">
          <svg viewBox="0 0 76 76" class="pg-subj-ring" aria-hidden="true"><circle cx="38" cy="38" r="${r2}" class="pg-ring-bg"/>
          <circle cx="38" cy="38" r="${r2}" class="pg-ring-fg sm" stroke-dasharray="${c2}" stroke-dashoffset="${c2}" data-offset="${c2 * (1 - p)}" transform="rotate(-90 38 38)"/></svg>
          <b class="pg-subj-pct">${s ? `${Math.round(p * 100)}%` : '—'}</b>
          <span class="pg-subj-name">${esc(title)}</span>
          <span class="muted small">${s ? `${s.done}/${s.total} · ${fmtMin(mins)}` : mins ? `not imported · ${fmtMin(mins)} video` : 'not imported'}</span></a>`;
      }).join('')}</div>
    </section>`;

  // rhythm heatmap (hours 5:00–24:00)
  const hours = Array.from({ length: 19 }, (_, i) => i + 5);
  const hMax = Math.max(1, ...ticksByHour.flat());
  const lvl = (n) => (n ? Math.min(4, Math.ceil((n / hMax) * 4)) : 0);
  const hourLabel = (h) => (h === 12 ? '12pm' : h === 24 || h === 0 ? '12am' : h > 12 ? `${h - 12}pm` : `${h}am`);
  const rhythm = `
    <section class="pg-card anim-in" style="--i:5">
      <h3>When you study</h3>
      <p class="muted small">${best ? `You tick the most items on <b>${['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'][best.wd]} around ${hourLabel(best.h)}</b>.` : 'Each square fills in as you tick items at that hour.'}</p>
      <div class="pg-heat" role="img" aria-label="Items ticked by weekday and hour">
        <div></div>${hours.map((h) => `<div class="pg-heat-h">${h % 3 === 2 ? hourLabel(h) : ''}</div>`).join('')}
        ${WEEKDAYS.map((wd, r) => `<div class="pg-heat-d">${wd}</div>${hours.map((h, c) => { const n = ticksByHour[r][h % 24]; return `<div class="pg-cell l${lvl(n)}" style="--d:${(r * 19 + c) * 6}ms" data-tip="${esc(`${wd} ${hourLabel(h)}: ${n} item${n === 1 ? '' : 's'} ticked`)}"></div>`; }).join('')}`).join('')}
      </div>
      <div class="pg-heat-key small muted">less <i class="pg-cell l0"></i><i class="pg-cell l1"></i><i class="pg-cell l2"></i><i class="pg-cell l3"></i><i class="pg-cell l4"></i> more</div>
    </section>`;

  // speed & practice
  const weekAcc = weeks.filter((w) => w.q);
  const accPct = allQ ? Math.round((allQc / allQ) * 100) : null;
  const speed = `
    <section class="pg-card anim-in" style="--i:6">
      <h3>Speed &amp; practice</h3>
      <div class="pg-mini-tiles">
        <div><b>${minPerItem ? `${minPerItem.toFixed(1)}m` : '—'}</b><span>reading per item</span></div>
        <div><b>${minPerItem ? fmtMin(left * minPerItem) : '—'}</b><span>reading left (estimate)</span></div>
        <div><b>${count(allMin / 60, 1, 'h')}</b><span>studied in total</span></div>
        <div><b>${accPct != null ? `${accPct}%` : '—'}</b><span>questions correct${allQ ? ` (${allQc}/${allQ})` : ''}</span></div>
      </div>
      ${weekAcc.length ? `<div class="pg-acc">${weeks.map((w, i) => { const a = w.q ? w.qc / w.q : null; return `<div class="pg-acc-col" data-tip="${esc(w.q ? `Week of ${fmtDate(w.start, { day: 'numeric', month: 'short' })}: ${w.qc}/${w.q} correct (${Math.round(a * 100)}%)` : 'No questions logged')}">
          <div class="pg-acc-bar ${a != null && a < 0.7 ? 'low' : ''}" style="--h:${a != null ? a * 100 : 0}%;--d:${i * 60}ms"></div><span>${fmtDate(w.start, { day: 'numeric', month: 'short' })}</span></div>`; }).join('')}
          <div class="pg-acc-line"><span>70%</span></div></div>
        <p class="muted small">${weekAcc.some((w) => w.qc / w.q < 0.7) ? '⚠︎ Weeks under 70% are marked: revisit those modules.' : 'Every week with practice is at or above 70%.'}</p>`
        : '<p class="muted small">Log questions attempted and correct on the Today page to see your accuracy here.</p>'}
    </section>`;

  // attention list
  const open = modules.filter((x) => x.done > 0 && x.done < x.total).sort((a, b) => a.done / a.total - b.done / b.total).slice(0, 6);
  const watchedNotRead = modules.filter((x) => x.video > 0 && x.done === 0).slice(0, 4);
  const attention = `
    <section class="pg-card pg-wide anim-in" style="--i:7">
      <h3>Modules to finish</h3>
      ${open.length || watchedNotRead.length ? `<div class="pg-attn">${[...open, ...watchedNotRead].map((x, i) => `<a class="pg-attn-row" href="#/s/${x.sid}/${x.m.id}" style="--d:${i * 80}ms">
        <span class="pg-attn-name"><b>LM${x.m.num}</b> ${esc(x.m.title)}<span class="muted small"> · ${esc(x.subject)}</span></span>
        <span class="pg-attn-bars"><span class="pg-mini"><i style="--w:${(x.done / x.total) * 100}%;--c:var(--c-read)"></i></span><span class="small">${x.done}/${x.total} read</span></span>
        <span class="pg-attn-vid small">${x.video ? `▶ ${fmtMin(x.video)} video` : '<span class="muted">no video yet</span>'}</span></a>`).join('')}</div>`
        : '<p class="muted small">Modules you start but have not finished show up here, along with any you watched on video but have not read yet.</p>'}
    </section>`;

  return { html: `<div class="pg">${hero}${track}${burn}${weekly}${subjects}${rhythm}${speed}${attention}</div>`, series, xOf, yOf, total, fmtDate };
}

// Animations + interactions after the HTML is on the page.
export function bindProgress(root, model, { db, still, rerender }) {
  const page = root.querySelector('.pg');
  if (still) page.classList.add('no-anim');
  // count-up numbers
  root.querySelectorAll('[data-count]').forEach((el) => {
    const to = +el.dataset.count, dec = +el.dataset.dec || 0, suf = el.dataset.suffix || '';
    if (still || !isFinite(to)) return;
    const t0 = performance.now(), dur = 1300;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - (1 - k) ** 3;
      el.textContent = `${(to * e).toFixed(dec)}${suf}`;
      if (k < 1) requestAnimationFrame(step);
    };
    el.textContent = `${(0).toFixed(dec)}${suf}`;
    requestAnimationFrame(step);
  });
  // rings, line drawing, bars: set the end state on the next frame so CSS transitions run
  root.querySelectorAll('.pg .draw').forEach((p) => { const L = p.getTotalLength?.() || 0; p.style.strokeDasharray = `${L}`; p.style.strokeDashoffset = still ? '0' : `${L}`; });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    page.classList.add('go');
    root.querySelectorAll('[data-offset]').forEach((c) => { c.style.strokeDashoffset = c.dataset.offset; });
    root.querySelectorAll('.pg .draw').forEach((p) => { p.style.strokeDashoffset = '0'; });
  }));
  // tooltip
  const tip = document.createElement('div'); tip.className = 'viz-tip'; tip.hidden = true; document.body.append(tip);
  const showTip = (text, x, y) => { tip.textContent = text; tip.hidden = false; const r = tip.getBoundingClientRect(); tip.style.left = `${Math.min(window.innerWidth - r.width - 8, Math.max(8, x - r.width / 2))}px`; tip.style.top = `${Math.max(8, y - r.height - 14)}px`; };
  const hideTip = () => { tip.hidden = true; };
  root.addEventListener('pointermove', (e) => { const t = e.target.closest('[data-tip]'); if (t) showTip(t.dataset.tip, e.clientX, e.clientY); else if (!e.target.closest('[data-burn]')) hideTip(); });
  root.addEventListener('pointerleave', hideTip);
  // burn-up crosshair
  const burn = root.querySelector('[data-burn]');
  if (burn && model.series.length) {
    const svg = burn.querySelector('svg'), cross = svg.querySelector('.pg-cross'), dot = svg.querySelector('.pg-cross-dot');
    const pt = svg.createSVGPoint();
    const move = (e) => {
      pt.x = e.clientX; pt.y = e.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      let best = model.series[0], bd = 1e9;
      for (const s of model.series) { const d = Math.abs(model.xOf(s.d) - p.x); if (d < bd) { bd = d; best = s; } }
      const x = model.xOf(best.d), y = model.yOf(best.v);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); dot.setAttribute('cx', x); dot.setAttribute('cy', y);
      cross.hidden = false; dot.hidden = false;
      showTip(`${model.fmtDate(best.d)}\n${best.v} of ${model.total} items done`, e.clientX, e.clientY);
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', () => { cross.hidden = true; dot.hidden = true; hideTip(); });
  }
  // exam date + revision weeks
  root.querySelector('[data-exam]')?.addEventListener('change', async (e) => { await db.meta('examDate', e.target.value || null); rerender(); });
  root.querySelector('[data-rev]')?.addEventListener('change', async (e) => { await db.meta('revisionWeeks', +e.target.value); rerender(); });
  return () => tip.remove();
}
