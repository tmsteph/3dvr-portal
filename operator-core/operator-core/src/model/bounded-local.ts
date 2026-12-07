import { request } from "node:http";

export function localPort(base: string): number {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(base);
  const port = match ? Number(match[1]) : 0;
  if (port < 1024 || port > 65535) {
    throw new Error("local-only requires canonical loopback and unprivileged port");
  }
  return port;
}

/** This bounds the client connection, not the Ollama server's own egress or model loading. */
export function boundedLocalChat(
  base: string, model: string, prompt: string, timeoutMs = 15000
): Promise<string> {
  const port = localPort(base);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*(?::[a-zA-Z0-9_.-]+)?$/.test(model) || /cloud/i.test(model)) {
    throw new Error("local-only requires a local model name");
  }
  const body = JSON.stringify({
    model, stream: false, keep_alive: 0,
    format: { type: "array", items: { type: "object" } },
    options: { num_predict: 256, num_ctx: 2048 },
    messages: [{ role: "user", content: prompt }],
  });
  if (Buffer.byteLength(body) > 65536) {
    return Promise.reject(new Error("local-only request too large"));
  }
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port, path: "/api/chat", method: "POST", agent: false,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error("local-only HTTP failure"));
        res.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("error", () => reject(new Error("local-only response interrupted")));
      res.on("aborted", () => reject(new Error("local-only response interrupted")));
      res.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > 65536) {
          reject(new Error("local-only response too large"));
          res.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (data.model !== model || data.done !== true ||
              typeof data.message?.content !== "string" || !data.message.content ||
              !Number.isInteger(data.eval_count) || data.eval_count < 0 ||
              data.eval_count > 256 || data.done_reason !== "stop") {
            throw new Error("incomplete result");
          }
          resolve(data.message.content);
        } catch {
          reject(new Error("local-only invalid or truncated response"));
        }
      });
    });
    const timer = setTimeout(() => {
      reject(new Error("local-only timeout"));
      req.destroy();
    }, timeoutMs);
    req.on("error", reject);
    req.on("close", () => clearTimeout(timer));
    req.end(body);
  });
}
