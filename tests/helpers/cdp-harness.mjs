import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../..");

export const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".gif": "image/gif",
};

const CHROME_PATHS = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

export function findChromeBinary({ required = true } = {}) {
  const list = [process.env.CHROME_BIN, ...CHROME_PATHS].filter(Boolean);
  const bin = list.find((candidate) => fs.existsSync(candidate)) ?? null;
  if (!bin && required) {
    throw new Error(
      "Could not find a Chrome/Chromium binary. Set CHROME_BIN to its path.",
    );
  }
  return bin;
}

export function startStaticServer(rootDir = REPO_ROOT, { onRequest } = {}) {
  const root = path.resolve(rootDir);
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        if (
          onRequest &&
          ((await onRequest(req, res, url)) || res.writableEnded)
        )
          return;
        const safePath = path.resolve(
          root,
          "." + decodeURIComponent(url.pathname),
        );
        if (!safePath.startsWith(root + path.sep) && safePath !== root) {
          return void res.writeHead(403).end("Forbidden");
        }
        const content = await fs.promises.readFile(safePath);
        const ext = path.extname(safePath).toLowerCase();
        const type = MIME_TYPES[ext] || "application/octet-stream";
        res
          .writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" })
          .end(content);
      } catch {
        if (!res.headersSent) res.writeHead(404).end("Not Found");
      }
    });
    const close = () =>
      new Promise((done) => {
        if (!server.listening) return done();
        server.closeAllConnections?.();
        server.close(() => done());
      });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve({ server, baseUrl, close });
    });
  });
}

const CHROME_FLAGS =
  "--headless --no-sandbox --disable-gpu --disable-dev-shm-usage --no-first-run --no-default-browser-check --remote-debugging-port=0".split(
    " ",
  );

export async function launchHeadlessChrome({
  chromeBin = findChromeBinary(),
  windowSize = "1280,800",
  prefix = "cdp-harness-",
} = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const args = [
    ...CHROME_FLAGS,
    `--user-data-dir=${userDataDir}`,
    `--window-size=${windowSize}`,
    "about:blank",
  ];
  const proc = spawn(chromeBin, args, {
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
  });

  let ws;
  let cleanupPromise;
  const cleanup = () =>
    (cleanupPromise ??= (async () => {
      ws?.close();
      if (proc.exitCode === null && proc.signalCode === null) {
        const exited = new Promise((r) => proc.once("exit", r));
        try {
          process.kill(-proc.pid, "SIGKILL");
        } catch {
          proc.kill("SIGKILL");
        }
        await exited;
      }
      proc.stderr.destroy();
      const rmOpts = {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      };
      await fs.promises.rm(userDataDir, rmOpts);
    })());

  try {
    const debugPort = await new Promise((resolve, reject) => {
      let stderr = "";
      const timer = setTimeout(
        () => reject(new Error(`DevTools port timeout. Stderr: ${stderr}`)),
        10_000,
      );
      const onData = (chunk) => {
        stderr += chunk.toString();
        const m = stderr.match(
          /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//,
        );
        if (m) {
          clearTimeout(timer);
          proc.stderr.off("data", onData);
          proc.stderr.resume();
          resolve(Number(m[1]));
        }
      };
      proc.stderr.on("data", onData);
      proc.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited (${code}). Stderr: ${stderr}`));
      });
    });
    proc.removeAllListeners("error");
    proc.removeAllListeners("exit");

    const listUrl = `http://127.0.0.1:${debugPort}/json/list`;
    const targets = await (await fetch(listUrl)).json();
    const pageTarget = targets.find((t) => t.type === "page");
    assert.ok(pageTarget?.webSocketDebuggerUrl, "Expected a page target");

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    let nextId = 0;
    const pending = new Map();
    const exceptions = [];
    ws.addEventListener("close", () => {
      for (const p of pending.values()) p.reject(new Error("CDP closed"));
      pending.clear();
    });
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === "Runtime.exceptionThrown")
        exceptions.push(msg.params.exceptionDetails);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evaluate = async (expression) => {
      const params = { expression, awaitPromise: true, returnByValue: true };
      const res = await send("Runtime.evaluate", params);
      const err = res.exceptionDetails;
      if (err) throw new Error(err.exception?.description ?? err.text);
      return res.result.value;
    };
    evaluate.exceptions = exceptions;

    await send("Page.enable");
    await send("Runtime.enable");
    return { send, evaluate, exceptions, cleanup, close: cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export async function waitForCondition(evaluate, predicateExpr, opts = {}) {
  const cfg = typeof opts === "number" ? { timeoutMs: opts } : opts;
  const { timeoutMs = 8_000, intervalMs = 25 } = cfg;
  const exceptions = cfg.exceptions ?? evaluate.exceptions;
  const check = () => {
    if (!exceptions?.length) return;
    const d = exceptions[0];
    throw new Error(
      `Uncaught page exception: ${d?.exception?.description ?? d?.text ?? d}`,
    );
  };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    check();
    const ok = await evaluate(`Boolean(${predicateExpr})`);
    check();
    if (ok) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for condition: ${predicateExpr}`);
}
