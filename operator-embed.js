// operator-embed.js — shared Operator companion embed (issue #4154, slice 1).
//
// Mounts the existing home Operator panel as a floating companion on a
// non-home page: a toggle button opens the panel in place (it never
// navigates away), the panel markup reuses the exact home IDs that
// /home-operator.js queries, and that module is then imported so the
// conversation runs through the same account-scoped operator/sync.js
// store as on the home page. Pages that already carry the panel markup
// (the home page) are left untouched.
(() => {
  if (document.getElementById('homeOperatorForm')) return;
  if (document.getElementById('operatorEmbedToggle')) return;

  const style = document.createElement('style');
  style.dataset.operatorEmbed = 'true';
  style.textContent = `
    .operator-embed-toggle {
      position: fixed;
      z-index: 40;
      right: max(14px, env(safe-area-inset-right));
      bottom: max(14px, env(safe-area-inset-bottom));
      min-height: 48px;
      padding: 10px 16px;
      border: 1px solid rgba(88, 166, 255, 0.55);
      border-radius: 999px;
      background: linear-gradient(180deg, #13253b, #101923);
      box-shadow: 0 12px 35px rgba(0, 0, 0, 0.35);
      color: #79c0ff;
      font: inherit;
      font-weight: 850;
      letter-spacing: 0.02em;
      cursor: pointer;
    }
    .operator-embed-toggle:hover,
    .operator-embed-toggle:focus-visible { border-color: #79c0ff; outline: none; }
    .operator-embed-panel {
      position: fixed;
      z-index: 40;
      right: max(14px, env(safe-area-inset-right));
      bottom: calc(max(14px, env(safe-area-inset-bottom)) + 60px);
      width: min(92vw, 26rem);
      max-height: min(70dvh, 34rem);
      display: flex;
      flex-direction: column;
    }
    .operator-embed-panel[hidden] { display: none; }
    .operator-link.operator-bar {
      width: 100%;
      min-height: 64px;
      padding: 8px 9px 8px 16px;
      display: flex;
      align-items: center;
      gap: 10px;
      border: 1px solid rgba(88, 166, 255, 0.55);
      border-radius: 17px;
      background: linear-gradient(180deg, #13253b, #101923);
      box-shadow: 0 12px 35px rgba(0, 0, 0, 0.22);
    }
    .operator-bar:focus-within {
      border-color: #79c0ff;
      outline: 2px solid rgba(88, 166, 255, 0.2);
      outline-offset: 3px;
    }
    .operator-bar__label {
      flex: 0 0 auto;
      color: #79c0ff;
      font-size: 0.84rem;
      font-weight: 850;
      letter-spacing: 0.02em;
    }
    .operator-bar input {
      flex: 1;
      min-width: 0;
      border: 0;
      outline: 0;
      background: transparent;
      color: #f0f6fc;
      font-size: clamp(1rem, 3.8vw, 1.12rem);
    }
    .operator-bar input::placeholder { color: #9da7b3; opacity: 1; }
    .operator-bar button {
      width: 46px;
      height: 46px;
      flex: 0 0 auto;
      border: 0;
      border-radius: 12px;
      background: #1f6feb;
      color: #fff;
      font-size: 1.25rem;
      font-weight: 900;
      cursor: pointer;
    }
    .operator-bar button:hover,
    .operator-bar button:focus-visible { background: #388bfd; outline: none; }
    .operator-bar button:disabled { opacity: 0.55; cursor: progress; }
    .operator-status {
      min-height: 1.2em;
      margin: 8px 4px 0;
      color: #6e7681;
      font-size: 0.78rem;
      line-height: 1.2;
    }
    .operator-status:empty { visibility: hidden; }
    .operator-result {
      min-height: 0;
      margin: 0 0 10px;
      padding: 15px 16px;
      border: 1px solid #30363d;
      border-radius: 15px;
      background: rgba(22, 27, 34, 0.92);
      box-shadow: 0 12px 34px rgba(0, 0, 0, 0.18);
      overflow: hidden auto;
      overflow-anchor: none;
      overscroll-behavior: contain;
      scrollbar-gutter: stable;
    }
    .operator-result[hidden] { display: none; }
    .operator-result__head {
      position: sticky;
      top: -15px;
      z-index: 2;
      margin: -15px -16px 0;
      padding: 13px 16px 10px;
      display: flex;
      align-items: center;
      gap: 12px;
      background: rgba(22, 27, 34, 0.96);
      border-bottom: 1px solid rgba(48, 54, 61, 0.66);
    }
    .operator-result__head strong { margin-right: auto; color: #79c0ff; }
    .operator-result__head a { color: #8b949e; font-size: 0.78rem; text-decoration: none; }
    .operator-result__head a:hover { color: #c9d1d9; }
    #homeOperatorReply {
      min-height: 1.45em;
      margin: 13px 0 0;
      overflow-wrap: anywhere;
      color: #d7dee7;
      font-size: clamp(0.98rem, 2.8vw, 1.05rem);
      line-height: 1.62;
    }
    #homeOperatorReply > :first-child { margin-top: 0; }
    #homeOperatorReply > :last-child { margin-bottom: 0; }
    #homeOperatorReply p,
    #homeOperatorReply ul,
    #homeOperatorReply ol,
    #homeOperatorReply blockquote,
    #homeOperatorReply pre { margin: 0.72em 0; }
    #homeOperatorReply ul,
    #homeOperatorReply ol { padding-left: 1.4rem; }
    #homeOperatorReply blockquote {
      padding-left: 0.9rem;
      border-left: 3px solid #30363d;
      color: #cbd5df;
    }
    #homeOperatorReply code {
      padding: 0.12em 0.3em;
      border-radius: 6px;
      background: #0d1117;
      font: 0.92em ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    #homeOperatorReply pre {
      max-width: 100%;
      padding: 0.8rem;
      overflow: auto;
      border: 1px solid #30363d;
      border-radius: 10px;
      background: #0d1117;
    }
    #homeOperatorReply pre code { padding: 0; background: transparent; }
    #homeOperatorReply a { color: #79c0ff; }
    #homeOperatorReply h1,
    #homeOperatorReply h2,
    #homeOperatorReply h3 { margin: 0.9em 0 0.45em; line-height: 1.25; }
    #homeOperatorReply h1 { font-size: 1.3em; text-align: left; letter-spacing: 0; }
    #homeOperatorReply h2 { font-size: 1.18em; }
    #homeOperatorReply h3 { font-size: 1.08em; }
    .operator-follow-ups {
      margin-top: 14px;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
    .operator-follow-ups:empty { display: none; }
    .operator-follow-up {
      width: 100%;
      min-height: 44px;
      padding: 10px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      border: 1px solid rgba(88, 166, 255, 0.24);
      border-radius: 12px;
      background: rgba(13, 17, 23, 0.78);
      color: #c9d1d9;
      font: inherit;
      line-height: 1.35;
      text-align: left;
      white-space: normal;
      overflow-wrap: anywhere;
      cursor: pointer;
    }
    .operator-follow-up::after {
      content: '→';
      flex: 0 0 auto;
      color: #79c0ff;
      font-weight: 800;
      opacity: 0.72;
    }
    .operator-follow-up:hover,
    .operator-follow-up:focus-visible {
      border-color: #58a6ff;
      background: #161b22;
      outline: none;
    }
    .operator-result__action {
      min-height: 38px;
      margin-top: 12px;
      padding: 8px 11px;
      display: inline-flex;
      align-items: center;
      border: 1px solid #30363d;
      border-radius: 999px;
      background: #0d1117;
      color: #79c0ff;
      font-weight: 750;
      text-decoration: none;
      cursor: pointer;
    }
    .operator-result__action:hover,
    .operator-result__action:focus-visible { border-color: #58a6ff; outline: none; }
    .operator-result__action[hidden] { display: none; }
  `;
  document.head.appendChild(style);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.id = 'operatorEmbedToggle';
  toggle.className = 'operator-embed-toggle';
  toggle.textContent = 'Operator';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'operatorEmbedPanel');

  const panel = document.createElement('div');
  panel.id = 'operatorEmbedPanel';
  panel.className = 'operator-embed-panel';
  panel.hidden = true;
  // Same markup and IDs as the home page panel, which /home-operator.js
  // queries at module top level; it must exist before the import below.
  panel.innerHTML = `
    <section class="operator-result" id="homeOperatorResult" aria-live="polite" hidden>
      <div class="operator-result__head">
        <strong>Operator</strong>
        <a id="homeOperatorFullInline" href="/operator/">Open full Operator</a>
      </div>
      <div id="homeOperatorReply" class="operator-markdown"></div>
      <div class="operator-follow-ups" id="homeOperatorFollowUps" aria-label="Suggested next steps"></div>
      <a class="operator-result__action" id="homeOperatorAction" href="/" hidden>Open workspace →</a>
    </section>
    <form class="operator-link operator-bar" id="homeOperatorForm" aria-label="Ask or navigate with Operator">
      <span class="operator-bar__label" aria-hidden="true">Operator</span>
      <input id="homeOperatorInput" name="prompt" type="text" autocomplete="off" placeholder="Ask, or say where you want to go…" aria-label="Ask Operator a question or tell it where you want to go">
      <button id="homeOperatorSubmit" type="submit" aria-label="Send to Operator">→</button>
    </form>
    <p class="operator-status" id="homeOperatorStatus" aria-live="polite"></p>
  `;

  document.body.append(panel, toggle);

  let modulePromise = null;
  const loadOperator = () => {
    if (!modulePromise) {
      modulePromise = import('/home-operator.js');
    }
    return modulePromise;
  };

  toggle.addEventListener('click', () => {
    const opening = panel.hidden;
    panel.hidden = !opening;
    toggle.setAttribute('aria-expanded', String(opening));
    if (opening) {
      loadOperator().catch(() => {
        const status = document.getElementById('homeOperatorStatus');
        if (status) status.textContent = 'Operator could not load here. Try the full Operator page.';
      });
      document.getElementById('homeOperatorInput')?.focus();
    }
  });
})();
