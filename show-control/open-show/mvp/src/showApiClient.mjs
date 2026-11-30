import { buildHealthEndpoint, buildShowsEndpoint, normalizeApiBase } from "./apiUx.mjs";

export function resolveDefaultApiBase(runtime = globalThis) {
  if (typeof runtime !== "undefined" && typeof runtime.OPENSHOW_API_BASE === "string") {
    return runtime.OPENSHOW_API_BASE;
  }
  if (
    typeof runtime !== "undefined" &&
    runtime.location &&
    typeof runtime.location.origin === "string" &&
    runtime.location.origin.startsWith("http")
  ) {
    if (runtime.location.pathname?.startsWith("/show-control/open-show/")) return "http://localhost:4173";
    return runtime.location.origin;
  }
  return "http://localhost:4173";
}

function defaultApiBase() {
  return resolveDefaultApiBase();
}

export function formatFetchFailure(action, error, endpointBase = buildShowsEndpoint(defaultApiBase())) {
  if (error?.name === "TypeError" || error?.message === "Failed to fetch") {
    return `${action} failed: cannot reach API at ${endpointBase}`;
  }
  return `${action} failed: ${error.message ?? error}`;
}

export async function saveShowToApi(showfile, options = {}) {
  const endpoint = buildShowsEndpoint(options.apiBase ?? defaultApiBase());
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(showfile)
  });

  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error ?? "Failed to save show");
  }
  return body.show;
}

export async function loadShowFromApi(showId, options = {}) {
  const endpointBase = buildShowsEndpoint(options.apiBase ?? defaultApiBase());
  const response = await fetch(`${endpointBase}/${encodeURIComponent(showId)}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error ?? "Failed to load show");
  }
  return body.show;
}

export async function listShowsFromApi(options = {}) {
  const endpoint = buildShowsEndpoint(options.apiBase ?? defaultApiBase());
  const response = await fetch(endpoint);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error ?? "Failed to list shows");
  }
  return Array.isArray(body.shows) ? body.shows : [];
}

export async function deleteShowFromApi(showId, options = {}) {
  const endpointBase = buildShowsEndpoint(options.apiBase ?? defaultApiBase());
  const response = await fetch(`${endpointBase}/${encodeURIComponent(showId)}`, {
    method: "DELETE"
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error ?? "Failed to delete show");
  }
  return body;
}

export async function uploadAssetToApi(assetPayload, options = {}) {
  const apiBase = normalizeApiBase(options.apiBase ?? defaultApiBase());
  const response = await fetch(`${apiBase}/api/assets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(assetPayload)
  });

  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error ?? "Failed to upload asset");
  }

  return body.asset;
}

export async function listAssetsFromApi(options = {}) {
  const apiBase = normalizeApiBase(options.apiBase ?? defaultApiBase());
  const response = await fetch(`${apiBase}/api/assets`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error ?? "Failed to list assets");
  }

  return Array.isArray(body.assets) ? body.assets : [];
}

export async function pingApiHealth(options = {}) {
  const endpoint = buildHealthEndpoint(options.apiBase ?? defaultApiBase());
  const response = await fetch(endpoint);
  if (!response.ok) {
    throw new Error(`API health check failed (${response.status})`);
  }
  const body = await response.json();
  if (body.status !== "ok") {
    throw new Error("API health check returned unexpected response");
  }
  return {
    status: "ok",
    apiBase: normalizeApiBase(options.apiBase ?? defaultApiBase()),
    storageMode: body.storageMode
  };
}
