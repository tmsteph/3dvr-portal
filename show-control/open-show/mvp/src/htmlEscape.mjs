// Escape a value for safe interpolation into an HTML string.
//
// Cue names, metadata, outputs, transitions, and safety notes come from
// showfiles a user imports, so they are untrusted input: interpolating them
// into innerHTML raw lets a crafted showfile run script on the Portal origin.
// Route every such value through escapeHtml before it reaches HTML.
export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
