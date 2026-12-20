// Classic atlas / read-only projection. No imports, exports, writes, clocks or randomness.
// Inserted in place of the fake-data sketch, inside a function with snapshot, round, clamp, pad, zones, kinds.
const dims = ['依恋', '亲密', '喜悦', '好奇', '社交', '责任', '思考', '压力', '疲惫'];
const DAY = 86400000;
const PROJECTION_DRIVE_ORDER = ['attachment', 'intimacy', 'joy', 'curiosity', 'social', 'duty', 'reflection', 'stress', 'fatigue'];
const CORE_KINDS = new Set(['persona', 'memory', 'diary', 'topic', 'person', 'promise']);
const EXEMPT_KINDS = new Set([...CORE_KINDS, 'knowledge', 'document']);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const textOf = value => typeof value === 'string' ? value : '';
const validInstant = value => finite(value) && Math.abs(value) <= 8.64e15;
const validDate = age => Number.isSafeInteger(age) && Math.abs(age * DAY) <= 8.64e15;

// A local calendar day, independent of the display zone. Anchor is UTC midnight for date arithmetic.
const anchorMs = validInstant(snapshot?.now) ? snapshot.now : Date.now();
const nowMs = anchorMs;
const anchorDate = new Date(anchorMs);
const anchor = Date.UTC(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate());
const ymd = age => validDate(age) ? new Date(anchor - age * DAY).toISOString().slice(0, 10).replaceAll('-', '.') : '';
const md = age => ymd(age).slice(5);
const dayNo = at => { const d = new Date(at); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };
const currentDay = dayNo(anchorMs);
const ageOf = at => Math.max(0, currentDay - dayNo(at));
const futureMs = d => Math.max(0, finite(d) ? d : 0) * DAY;
const lifeAge = (r, d) => r.at === null ? 0 : Math.max(0, (nowMs - r.at) / DAY + futureMs(d) / DAY);

// Calendar dates are local; only lifespan uses elapsed time. A missing clock must not
// make a record look like a new one or give it an invented 1970 timestamp.
const records = [], byId = new Map(), bySource = new Map();
const usedIds = new Set();
const sourceIds = new Set();
const usedCodes = new Set();
const rows = snapshot?.ok === true && Array.isArray(snapshot.rows) ? snapshot.rows : [];
function stableId(sourceId) {
  // FNV-1a with avalanche mixing; the record's source id, not its arrival order, seeds the id.
  let h = 2166136261;
  for (let i = 0; i < sourceId.length; i++) { h ^= sourceId.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) || 1;
}
for (const row of rows) {
  if (!row || typeof row !== 'object') continue;
  const sourceId = String(row.id ?? '');
  if (!sourceId || sourceIds.has(sourceId)) continue;
  sourceIds.add(sourceId);
  let id = stableId(sourceId);
  while (usedIds.has(id)) id = id % 4294967295 + 1;
  usedIds.add(id);
  let codeNo = records.length + 1;
  while (usedCodes.has(codeNo)) codeNo++;
  const code = 'M' + pad(codeNo, 3);
  usedCodes.add(code);
  const kind = textOf(row.kind), zone = textOf(row.zone);
  const anchorValue = finite(row.anchorAt) ? row.anchorAt : NaN;
  const sourceAt = finite(anchorValue) && anchorValue > 0 && Number.isFinite(new Date(anchorValue).getTime()) ? anchorValue : null;
  const created = validInstant(row.createdAt) && row.createdAt > 0 ? row.createdAt : sourceAt;
  const age = created === null ? 100000001 : ageOf(created);
  const date = created === null ? null : new Date(created);
  const minute = date ? date.getHours() * 60 + date.getMinutes() : 0;
  const forgotten = !CORE_KINDS.has(kind) && zone === 'dust';
  const core = CORE_KINDS.has(kind);
  const exempt = EXEMPT_KINDS.has(kind);
  const readable = clamp(Math.trunc(Number(row.level)), 0, 4) || 0;
  let type = 1;
  if (kind === 'person') type = 3;
  else if (['document', 'knowledge', 'memory', 'diary', 'note'].includes(kind)) type = 2;
  else if (kind === 'promise') type = 4;
  const r = {
    id, code, sourceId, kind, at: sourceAt, age, elapsedMs: sourceAt === null ? 0 : nowMs - sourceAt,
    date: date ? ymd(age) : '日期未记录', time: date ? pad(Math.floor(minute / 60)) + ':' + pad(minute % 60) : '—',
    minute, createdAt: created, anchorAt: sourceAt, project: '', title: textOf(row.title) || textOf(row.text).slice(0, 24) || '（无标题）',
    body: textOf(row.text), tags: Array.isArray(row.keywords) ? row.keywords.filter(value => typeof value === 'string') : [],
    topic: sourceId, type, zone: 2, pinned: false, pin: Boolean(row.pin), core, exempt, forgotten,
    level: readable, mood: null, rawLevel: readable, rawZone: zone,
  };
  records.push(r); byId.set(id, r); bySource.set(sourceId, r);
}
const rec = id => { const key = typeof id === 'number' ? id : (typeof id === 'string' && /^[0-9]+$/.test(id) ? Number(id) : NaN); return Number.isInteger(key) && key > 0 ? byId.get(key) : undefined; };
const newest = (a, b) => a.age - b.age || b.minute - a.minute || b.id - a.id;
const lifeProtected = r => r.core || r.exempt;
const bandOf = (r, d) => {
  if (r.exempt) return 0;
  if (r.forgotten) return 3;
  const age = lifeAge(r, d);
  return age >= 130 ? 3 : age < 30 ? 1 : 2;
};
const rate = (r, d) => {
  if (r.forgotten) return 0;
  if (r.exempt || r.core) return 100;
  const x = lifeAge(r, d);
  if (x <= 30) return clamp(100 - 50 * x / 30, 0, 100);
  return clamp(50 * (1 - (x - 30) / 100), 0, 100);
};
const level = (r, d) => {
  if (r.exempt || r.core) return '原文';
  if (r.forgotten) return '残影';
  const x = lifeAge(r, d);
  return x < 30 ? '原文' : x < 80 ? '摘要' : x < 130 ? '关键词' : '残影';
};
// Keep the legacy numeric region indexes, but never put a protected record into archive/dissipating.
// Old recent zone is three natural days: today, yesterday, day before yesterday (0..2).
for (const r of records) {
  if (r.kind === 'person') r.zone = 5;
  else if (r.kind === 'promise') r.zone = 4;
  else if (['memory', 'diary', 'note'].includes(r.kind)) r.zone = 6;
  else if (!lifeProtected(r) && r.age < 3 && bandOf(r, 0) === 1) r.zone = 3;
  else r.zone = [2, 2, 1, 0][bandOf(r, 0)];
  r.pinned = bandOf(r, 0) === 0;
}

// Daily mood contains means of real, complete samples only. Missing/invalid days never enter the Map.
const moodDays = new Map();
const moodSums = new Map();
if (snapshot?.ok === true && Array.isArray(snapshot.samples)) {
  for (const sample of snapshot.samples) {
    if (!sample || !finite(sample.at) || !sample.drives || typeof sample.drives !== 'object') continue;
    const values = PROJECTION_DRIVE_ORDER.map(key => sample.drives[key]);
    if (!values.every(value => finite(value) && value >= 0 && value <= 100)) continue;
    const age = currentDay - dayNo(sample.at);
    if (!Number.isSafeInteger(age)) continue;
    let sum = moodSums.get(age);
    if (!sum) { sum = { values: new Array(dims.length).fill(0), count: 0 }; moodSums.set(age, sum); }
    for (let i = 0; i < dims.length; i++) sum.values[i] += values[i];
    sum.count++;
  }
}
for (const [age, sum] of moodSums) moodDays.set(age, sum.values.map(value => value / sum.count));
