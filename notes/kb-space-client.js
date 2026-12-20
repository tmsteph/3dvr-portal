// KB space client — Goal 51, slice 1, stage 5
// The browser-side half of the KB-notes bridge, kept free of DOM code so
// its request/render logic is testable in node. The portal Notes page
// will load this file and hand renderKbNote's line list to its DOM code;
// files on disk stay the source of truth, this only talks to the bridge.
//
// Bridge base: on the self-host path the page is served next to the
// bridge, so default to the loopback bridge address; overridable via
// window.KB_NOTES_BASE or the `base` argument (tests, local dev).
export const DEFAULT_KB_BASE = 'http://127.0.0.1:8791';

export function createKbClient(base = DEFAULT_KB_BASE, fetchFn = globalThis.fetch) {
  if (typeof fetchFn !== 'function') throw new Error('fetch unavailable');
  const root = String(base).replace(/\/+$/, '');
  async function call(path, options) {
    const res = await fetchFn(root + path, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `kb bridge ${res.status}`);
    return data;
  }
  return {
    list: () => call('/kb-notes'),
    read: (slug) => call(`/kb-notes/${encodeURIComponent(slug)}`),
    toggle: (slug, index) => call(`/kb-notes/${encodeURIComponent(slug)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ toggle: index }),
    }),
    capture: (text) => call('/kb-notes/capture', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    }),
  };
}

// Pure render model: one parsed note -> the lines the page shows, in
// order: title, body lines, then checkboxes with their bridge index
// (the index PATCH /kb-notes/<slug> expects).
export function renderKbNote(note) {
  const lines = [{ kind: 'title', text: note.title }];
  if (note.body) {
    for (const text of note.body.split('\n')) lines.push({ kind: 'body', text });
  }
  note.checkboxes.forEach((cb, index) => {
    lines.push({ kind: 'checkbox', index, checked: !!cb.checked, text: cb.label });
  });
  return lines;
}

// CLI smoke check: `node kb-space-client.js [base]` lists the notes the
// client sees and prints the first note's render lines as JSON.
if (typeof process !== 'undefined' && import.meta.url === `file://${process.argv[1]}`) {
  const client = createKbClient(process.argv[2] || DEFAULT_KB_BASE);
  const notes = await client.list();
  console.log(JSON.stringify({
    count: notes.length,
    slugs: notes.map(n => n.slug),
    firstRender: notes.length ? renderKbNote(notes[0]) : [],
  }, null, 2));
}
