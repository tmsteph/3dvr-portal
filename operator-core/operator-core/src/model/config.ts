import { boundedLocalChat, localPort } from "./bounded-local";
import { ModelRouter } from "./router";
import { ModelProvider } from "./types";
import { FakeProvider, OllamaProvider, OpenAiCompatibleProvider, OpenAiResponsesProvider } from "./providers";

// Router configuration comes from server-side environment only. Nothing here
// is safe to run in a browser: OPERATOR_MODEL_API_KEY must exist solely in the
// server process env (in production: delivered via the OpenBao-backed secrets
// broker on OVH, never committed, never logged).
//
//   OPERATOR_MODEL_PROVIDER   "api" (default) | "responses" | "ollama" | "fake"
//                             "api" posts /chat/completions; "responses"
//                             posts /responses (for keys scoped to the
//                             Responses API only)
//   OPERATOR_MODEL_NAME       model name for the primary provider (required
//                             for api/ollama)
//   OPERATOR_MODEL_BASE_URL   api default https://api.openai.com/v1,
//                             ollama default http://127.0.0.1:11434
//   OPERATOR_MODEL_API_KEY    api provider key (server-side only)
//   OPERATOR_MODEL_FALLBACK   optional second provider kind, configured with
//                             OPERATOR_MODEL_FALLBACK_NAME / _BASE_URL /
//                             _API_KEY (a fallback without its own _API_KEY
//                             reuses OPERATOR_MODEL_API_KEY)
//   OPERATOR_MODEL_LOCAL_ONLY  "1" requires loopback Ollama, no fallback
//   OPERATOR_MODEL_FAKE_RESPONSE  raw output for the "fake" provider

type Env = Record<string, string | undefined>;

function buildProvider(kind: string, env: Env, prefix: string): ModelProvider {
  const name = env[`${prefix}NAME`];
  const baseUrl = env[`${prefix}BASE_URL`];
  switch (kind) {
    case "fake":
      return new FakeProvider("fake", env["OPERATOR_MODEL_FAKE_RESPONSE"] ?? "[]");
    case "ollama":
      if (!name) throw new Error(`${prefix}NAME is required for the ollama provider`);
      return new OllamaProvider({ model: name, baseUrl });
    case "api":
      if (!name) throw new Error(`${prefix}NAME is required for the api provider`);
      return new OpenAiCompatibleProvider({
        model: name,
        baseUrl: baseUrl ?? "https://api.openai.com/v1",
        apiKey: env[`${prefix}API_KEY`] ?? env["OPERATOR_MODEL_API_KEY"],
      });
    case "responses":
      if (!name) throw new Error(`${prefix}NAME is required for the responses provider`);
      return new OpenAiResponsesProvider({
        model: name,
        baseUrl: baseUrl ?? "https://api.openai.com/v1",
        apiKey: env[`${prefix}API_KEY`] ?? env["OPERATOR_MODEL_API_KEY"],
      });
    default:
      throw new Error(`unknown model provider kind: ${kind}`);
  }
}

export function routerFromEnv(env: Env = process.env): ModelRouter {
  const primaryKind = env["OPERATOR_MODEL_PROVIDER"] ?? "api";
  const localOnly = env["OPERATOR_MODEL_LOCAL_ONLY"];
  if (localOnly !== undefined && localOnly !== "0" && localOnly !== "1") {
    throw new Error("local-only flag must be 0 or 1");
  }
  if (localOnly === "1") {
    const base = env["OPERATOR_MODEL_BASE_URL"] ?? "http://127.0.0.1:11434";
    const model = env["OPERATOR_MODEL_NAME"];
    if (primaryKind !== "ollama" || env["OPERATOR_MODEL_FALLBACK"] || !model) {
      throw new Error("local-only requires Ollama and no fallback");
    }
    localPort(base);
    return new ModelRouter([{
      id: "ollama:" + model,
      complete: (_context, prompt) => boundedLocalChat(base, model, prompt),
    }]);
  }
  const providers = [buildProvider(primaryKind, env, "OPERATOR_MODEL_")];
  const fallbackKind = env["OPERATOR_MODEL_FALLBACK"];
  if (fallbackKind) {
    providers.push(buildProvider(fallbackKind, env, "OPERATOR_MODEL_FALLBACK_"));
  }
  return new ModelRouter(providers);
}
