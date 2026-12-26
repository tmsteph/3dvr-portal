// Uses only the existing signed hosted client. No send, approve, or CRM-write action.
export function mountProspectPanel({ document, client, newKey = () => crypto.randomUUID() }) {
  const get = id => document.querySelector('#prospect-' + id);
  const form = get('form');
  const id = get('task-id');
  const status = get('status');
  const result = get('result');
  const controls = ['name', 'need', 'source', 'task-id', 'submit', 'check', 'preview', 'cancel'].map(get);
  let busy = false;
  let pending = null;
  function show(message, data) {
    status.textContent = message;
    result.textContent = data === undefined ? '' : JSON.stringify(data, null, 2);
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    controls.forEach(control => { control.disabled = true; });
    show('Signing request…');
    try { await action(); }
    catch (error) {
      show(error.message === 'not_found'
        ? 'Task or preview unavailable to this signed-in account.'
        : 'Request not confirmed: ' + error.message);
    } finally {
      busy = false;
      controls.forEach(control => { control.disabled = false; });
    }
  }
  function taskId() {
    const value = id.value.trim();
    if (!/^[a-f0-9-]{36}$/.test(value)) throw new Error('Enter the task ID.');
    return value;
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    return run(async () => {
      const name = get('name').value.trim();
      const need = get('need').value.trim();
      const source = get('source').value.trim();
      if (!name || name.length > 100 || !need || need.length > 250 || source.length > 300 ||
          [name, need, source].some(value => /[\u0000-\u001f\u007f]/.test(value))) throw new Error('Enter a valid public prospect snapshot.');
      const url = new URL(source);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Enter a public HTTPS source without credentials.');
      const snapshot = JSON.stringify({ name, need, source });
      // An uncertain submit can be retried in this page with the same key.
      if (!pending || pending.snapshot !== snapshot) pending = { snapshot, key: newKey() };
      id.value = '';
      const task = await client.submitProspect(snapshot, pending.key);
      if (!/^[a-f0-9-]{36}$/.test(task.id || '')) throw new Error('Missing confirmed task ID.');
      id.value = task.id;
      show('Review task: ' + task.status, task);
    });
  });
  get('check').addEventListener('click', () => run(async () => {
    const task = await client.status(taskId());
    show('Review task: ' + task.status, task.result ?? task);
  }));
  get('preview').addEventListener('click', () => run(async () => {
    const preview = await client.previewProspect(taskId());
    show('Read-only preview: ' + preview.status + ' — no approval or CRM write', preview);
  }));
  get('cancel').addEventListener('click', () => run(async () => {
    const task = await client.cancel(taskId());
    show('Task: ' + task.status, task);
  }));
}
