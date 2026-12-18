// Pure shared models imported by browser entrypoints; all other /src files stay private.
const PUBLIC_SHARED_MODULES = new Set([
  '/src/operator-runtime/action-receipt.js',
  '/src/operator-runtime/work-item.js',
  '/src/operator-runtime/task-queue-adapter.js',
  '/src/operator-runtime/runtime-sidecar.js',
  '/src/kernel/positiveSum.js',
  '/src/analytics/freePage.js',
  '/src/names/validation.js',
  '/src/operator/app-directory.js'
]);

const PRIVATE_PREFIXES = [
  '/.github/', '/api/', '/src/', '/scripts/', '/tests/', '/ops/', '/node_modules/', '/apps/agent/'
];
const PRIVATE_ROOT_FILES = new Set([
  '/package.json', '/package-lock.json', '/vercel.json', '/AGENTS.md', '/.gitignore'
]);

export function isPrivateStaticPath(pathname) {
  const clean = String(pathname || '/');
  // OpenShow ships its local SQLite backend alongside its browser application.
  if (clean.startsWith('/show-control/open-show/')) {
    const relative = clean.slice('/show-control/open-show/'.length);
    return !/^(?:index\.html|LICENSE|DEVELOPMENT_MAP\.md|mvp\/(?:index\.html|hardware\.html|vegas\.html|src\/[a-zA-Z]+\.mjs)?|src\/engine\/cueState\.mjs)?$/.test(relative);
  }
  if (PUBLIC_SHARED_MODULES.has(clean)) return false;
  return PRIVATE_ROOT_FILES.has(clean)
    || PRIVATE_PREFIXES.some(prefix => clean === prefix.slice(0, -1) || clean.startsWith(prefix));
}

