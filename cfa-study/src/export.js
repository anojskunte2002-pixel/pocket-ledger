// Notion export: four CSV files that Notion turns into databases (tables) on import.
// "Study log" gets a Date column, so in Notion you can show it as a Calendar.
// Nothing is sent anywhere: the files are handed to the iPad's Share sheet (Save to Files, or straight to Notion).

const KIND = { para: 'Paragraph', example: 'Example', check: 'Knowledge check', exhibit: 'Exhibit', question: 'Practice question', case: 'Case', summary: 'Summary' };
const cell = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (head, rows) => [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// data: { subjects: [{id,title,tree}], progress: [{subjectId,itemId,doneAt}], days: [...], videos: [...], meta: [{key,value}] }
export function exportForNotion(data) {
  const done = new Map(data.progress.map((p) => [`${p.subjectId}/${p.itemId}`, p.doneAt]));
  const meta = new Map(data.meta.map((m) => [m.key, m.value]));
  const files = [];

  // 1. Checklist: one row per paragraph / example / question…
  const check = [];
  const modules = [];
  const ticksByDay = new Map();     // date → count
  const modulesByDay = new Map();   // date → Set of "LM n"
  for (const s of data.subjects) {
    for (const m of s.tree.modules) {
      let total = 0, ticked = 0;
      for (const sec of m.sections) for (const node of [sec, ...sec.subsections]) for (const it of node.items) {
        const at = done.get(`${s.id}/${it.id}`);
        total++; if (at) ticked++;
        if (at) {
          const d = localDay(at);
          ticksByDay.set(d, (ticksByDay.get(d) || 0) + 1);
          if (!modulesByDay.has(d)) modulesByDay.set(d, new Set());
          modulesByDay.get(d).add(`${s.title} LM${m.num}`);
        }
        check.push([`${it.label} · LM${m.num} ${node.title}`.slice(0, 120), s.title, `LM ${m.num} · ${m.title}`, sec.title, node === sec ? '' : node.title,
          KIND[it.kind] || it.kind, it.page + 1, at ? 'Yes' : 'No', at ? localDay(at) : '', (it.preview || '').slice(0, 60)]);
      }
      const vids = data.videos.filter((v) => v.subject === s.title && v.moduleId === m.id);
      const c = m.counts || {};
      modules.push([`LM ${m.num} · ${m.title}`, s.title, c.para || 0, c.example || 0, c.check || 0, c.exhibit || 0, c.question || 0, total, ticked,
        total ? Math.round(ticked / total * 100) : 0, vids.reduce((n, v) => n + (+v.minutes || 0), 0), meta.get(`onenote:${s.id}/${m.id}`) || '']);
    }
  }
  files.push({ name: 'Checklist.csv', text: csv(['Item', 'Subject', 'Module', 'Section', 'Sub-section', 'Type', 'Page', 'Done', 'Done on', 'Starts with'], check) });
  files.push({ name: 'Modules.csv', text: csv(['Module', 'Subject', 'Paragraphs', 'Examples', 'Knowledge checks', 'Exhibits', 'Practice questions', 'Items', 'Items done', '% done', 'Video minutes', 'OneNote page'], modules) });

  // 2. Study log: one row per day you studied — this is the one to show as a Calendar in Notion
  const dayRec = new Map(data.days.map((d) => [d.date, d]));
  const vidsByDay = new Map();
  for (const v of data.videos) { if (!vidsByDay.has(v.date)) vidsByDay.set(v.date, []); vidsByDay.get(v.date).push(v); }
  const dates = [...new Set([...dayRec.keys(), ...vidsByDay.keys(), ...ticksByDay.keys()])].sort();
  const log = [];
  for (const date of dates) {
    const r = dayRec.get(date) || {}, vids = vidsByDay.get(date) || [];
    const reading = r.readingMin != null && r.readingMin !== '' ? +r.readingMin : Math.round((r.readingSec || 0) / 60);
    const video = vids.reduce((n, v) => n + (+v.minutes || 0), 0), practice = +r.practiceMin || 0;
    const total = reading + video + practice, ticks = ticksByDay.get(date) || 0;
    if (!total && !ticks && !r.note && !r.qAttempted) continue;
    const qa = +r.qAttempted || 0, qc = +r.qCorrect || 0;
    log.push([date, date, WEEKDAY[new Date(`${date}T12:00:00`).getDay()], reading, video, practice, total, +(total / 60).toFixed(2), ticks, qa || '', qa ? qc : '', qa ? Math.round(qc / qa * 100) : '',
      [...(modulesByDay.get(date) || [])].join(', '), vids.map((v) => `${v.lesson || v.topic || ''} (${v.minutes}m)`).join('; '), r.note || '']);
  }
  files.unshift({ name: 'Study log.csv', text: csv(['Day', 'Date', 'Weekday', 'Reading min', 'Video min', 'Practice min', 'Total min', 'Total hours', 'Items ticked',
    'Questions attempted', 'Questions correct', 'Accuracy %', 'Modules covered', 'Videos', 'Note'], log) });

  // 3. Videos: one row per Ashwin Bajaj lesson logged
  files.push({ name: 'Videos.csv', text: csv(['Lesson', 'Date', 'Subject', 'Module or topic', 'Minutes'],
    [...data.videos].sort((a, b) => (a.date < b.date ? -1 : 1)).map((v) => {
      const s = data.subjects.find((x) => x.title === v.subject);
      const m = s?.tree.modules.find((x) => x.id === v.moduleId);
      return [v.lesson || v.topic || 'Video', v.date, v.subject, m ? `LM ${m.num} · ${m.title}` : (v.topic || ''), +v.minutes || 0];
    })) });
  return files;
}
