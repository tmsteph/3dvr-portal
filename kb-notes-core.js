// KB Notes bridge — core (Goal 51, slice 1, stages 1+3+4)
// Lists and reads ONLY ~/workspace/knowledge-base/notes/*.md.
// Files stay the source of truth. Stage 3 adds one write: flipping a
// checkbox in place (toggleCheckbox). Stage 4 adds quick capture:
// appendCapture appends one checkbox line to inbox.md (creating it
// with a title if missing). No other writes.
// Parse rule (per spec 2026-12-15): filename = slug, first `#` line = title,
// `- [ ]` / `- [x]` lines = checkboxes.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const NOTES_DIR = process.env.KB_NOTES_DIR
  || path.resolve(process.env.HOME, 'workspace/knowledge-base/notes');

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

export function parseNote(slug, text) {
  let title = slug;
  const checkboxes = [];
  const bodyLines = [];
  for (const line of String(text).split(/\r?\n/)) {
    const h = line.match(/^#\s+(.*)$/);
    if (h && title === slug) { title = h[1].trim(); continue; }
    const cb = line.match(/^\s*-\s+\[( |x|X)\]\s+(.*)$/);
    if (cb) { checkboxes.push({ checked: cb[1].toLowerCase() === 'x', label: cb[2].trim() }); continue; }
    bodyLines.push(line);
  }
  return { slug, title, checkboxes, body: bodyLines.join('\n').trim() };
}

export async function listNotes(dir = NOTES_DIR) {
  const entries = await readdir(dir, { withFileTypes: true });
  const slugs = entries
    .filter(e => e.isFile() && e.name.endsWith('.md'))
    .map(e => e.name.slice(0, -3))
    .filter(s => SLUG_RE.test(s))
    .sort();
  const notes = [];
  for (const slug of slugs) notes.push(parseNote(slug, await readFile(path.join(dir, slug + '.md'), 'utf8')));
  return notes;
}

export async function readNote(slug, dir = NOTES_DIR) {
  if (!SLUG_RE.test(String(slug))) throw new Error('invalid slug');
  // slug regex excludes dots/slashes, so this join cannot escape dir.
  return parseNote(slug, await readFile(path.join(dir, slug + '.md'), 'utf8'));
}

const CB_LINE_RE = /^(\s*-\s+\[)( |x|X)(\]\s+.*)$/;

// Pure text transform: flip checkbox number `index` (0-based, in file order).
// Throws 'checkbox index out of range' when there is no such checkbox.
export function toggleCheckboxInText(text, index) {
  if (!Number.isInteger(index) || index < 0) throw new Error('checkbox index out of range');
  let seen = -1;
  const lines = String(text).split('\n').map(line => {
    const m = line.match(CB_LINE_RE);
    if (!m) return line;
    seen += 1;
    if (seen !== index) return line;
    return m[1] + (m[2] === ' ' ? 'x' : ' ') + m[3];
  });
  if (seen < index) throw new Error('checkbox index out of range');
  return lines.join('\n');
}

// Flip one checkbox in the note file on disk; returns the re-parsed note.
export async function toggleCheckbox(slug, index, dir = NOTES_DIR) {
  if (!SLUG_RE.test(String(slug))) throw new Error('invalid slug');
  const file = path.join(dir, slug + '.md');
  const next = toggleCheckboxInText(await readFile(file, 'utf8'), index);
  await writeFile(file, next, 'utf8');
  return parseNote(slug, next);
}

// Pure text transform for quick capture: append one unchecked checkbox
// line carrying `text`. Rejects empty, multi-line, or over-long text.
export function appendCaptureToText(text, capture) {
  const line = String(capture ?? '').trim();
  if (!line) throw new Error('capture text required');
  if (/[\r\n]/.test(line)) throw new Error('capture must be a single line');
  if (line.length > 500) throw new Error('capture too long');
  const base = String(text ?? '');
  const sep = base === '' ? '' : (base.endsWith('\n') ? '' : '\n');
  return base + sep + `- [ ] ${line}\n`;
}

// Quick capture: append one checkbox line to inbox.md in the notes dir,
// creating the file (title `# Inbox`) when it does not exist yet.
// Returns the re-parsed inbox note.
export async function appendCapture(capture, dir = NOTES_DIR) {
  const file = path.join(dir, 'inbox.md');
  let current = '';
  try { current = await readFile(file, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    current = '# Inbox\n';
  }
  const next = appendCaptureToText(current, capture);
  await writeFile(file, next, 'utf8');
  return parseNote('inbox', next);
}

// CLI: `node kb-notes.js list` | `node kb-notes.js read <slug>` |
//      `node kb-notes.js toggle <slug> <index>` |
//      `node kb-notes.js capture <text>` -> JSON on stdout
if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, arg, arg2] = process.argv.slice(2);
  const out = cmd === 'read' ? await readNote(arg)
    : cmd === 'toggle' ? await toggleCheckbox(arg, Number(arg2))
    : cmd === 'capture' ? await appendCapture(arg)
    : await listNotes();
  console.log(JSON.stringify(out, null, 2));
}
