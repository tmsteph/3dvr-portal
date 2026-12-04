// Pure parsing and record helpers. Nothing is persisted or transmitted.
const statuses = new Set(['offered','confirmed','worked','cancelled','unknown']);
const sourceTypes = new Set(['forwarded email','export','manual']);
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T12:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === value;
}
function clean(value, max = 120) { return String(value ?? '').trim().slice(0,max); }
function candidate(text) {
  // Only unambiguous, machine-readable dates and explicitly labelled fields.
  const input = String(text ?? '').slice(0,20000);
  const dates = [...new Set((input.match(/\b\d{4}-\d{2}-\d{2}\b/g) || []).filter(validDate))];
  const field = name => { const values = input.split(/\r?\n/).map(line => line.match(new RegExp('^[ \\t]*'+name+'[ \\t]*:[ \\t]*(.*)$','i'))?.[1]).filter(value => value !== undefined).map(value => clean(value)); return values.length === 1 ? values[0] : ''; };
  return { date: dates.length === 1 ? dates[0] : '', role: field('role'), event: field('event'), company: field('company'), hours: field('hours'), status:'unknown' };
}
function makeRecord(input) {
  const date = clean(input.date), role = clean(input.role), event = clean(input.event), company = clean(input.company);
  const status = clean(input.status), source = clean(input.source), rawHours = clean(input.hours,12);
  if (!validDate(date) || !role || !event) throw Error('Enter a valid date, role and event.');
  if (!statuses.has(status) || !sourceTypes.has(source)) throw Error('Choose a valid status and source.');
  const hours = rawHours === '' ? null : Number(rawHours);
  if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > 24)) throw Error('Hours must be between 0 and 24.');
  return { date, role, event, company, hours, status, source, verification:'owner-reviewed, not independently verified', visibility:'private' };
}
function key(r) { return JSON.stringify([r.date,r.role,r.event,r.company].map(v=>v.toLowerCase())); }
function addRecord(records, record) {
  const next = records.slice(), i = next.findIndex(r=>key(r)===key(record));
  if (i >= 0) throw Error('A matching record already exists. Remove it first if you want to correct it.');
  next.push(record); return next;
}
function exportPrivate(records) { return JSON.stringify({version:1,visibility:'private',records},null,2); }

export { validDate, candidate, makeRecord, addRecord, exportPrivate };
