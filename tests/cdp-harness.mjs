import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

export function findChromeBinary({ required = true } = {}) {
  const candidates = [
    process.env.CHROME_BIN,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  if (required) {
    throw new Error(
      "Could not find a Chrome/Chromium binary. Set CHROME_BIN to its path.",
    );
  }
  return null;
}

export async function startStaticServer(rootDir, options = {}) {
  const {
    mimeTypes = {},
    cacheControl = null,
    onRequest = null,
    t = null,
  } = options;
  const resolvedRoot = path.resolve(rootDir);
  const mergedMimeTypes = { ...DEFAULT_MIME_TYPES, ...mimeTypes };

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, "http://127.0.0.1");

      if (onRequest) {
        const handled = await onRequest(req, res, reqUrl);
        if (handled || res.writableEnded) {
          return;
        }
      }

      const decodedPath = decodeURIComponent(reqUrl.pathname);
      const resolvedPath = path.resolve(resolvedRoot, `.${decodedPath}`);
      if (
        resolvedPath !== resolvedRoot &&
        !resolvedPath.startsWith(resolvedRoot + path.sep)
      ) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }

      if (!existsSync(resolvedPath)) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }

      const content = await readFile(resolvedPath);
      const ext = path.extname(resolvedPath).toLowerCase();
      const headers = {
        "Content-Type": mergedMimeTypes[ext] ?? "application/octet-stream",
      };
      if (cacheControl) {
        headers["Cache-Control"] = cacheControl;
      }
      res.writeHead(200, headers);
      res.end(content);
    } catch {
      if (!res.headersSent) {
        res.writeHead(404);
      }
      if (!res.writableEnded) {
        res.end("Not found");
      }
    }
  });

  let closePromise = null;
  function close() {
    if (closePromise) {
      return closePromise;
    }
    closePromise = new Promise((resolve) => {
      try {
        server.closeAllConnections?.();
      } catch {}
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
    return closePromise;
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  if (t?.after) {
    t.after(async () => {
      await close();
    });
  }

  const { port } = server.address();
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close,
  };
}

export async function launchHeadlessChrome(options = {}) {
  const {
    chromeBin = findChromeBinary({ required: true }),
    profilePrefix = "cdp-harness-",
    windowSize = "1280,800",
    startupTimeoutMs = 10_000,
    onEvent = null,
    t = null,
  } = options;

  const userDataDir = mkdtempSync(path.join(os.tmpdir(), profilePrefix));
  let proc = null;
  let ws = null;
  let closed = false;
  let cleanupPromise = null;
  let nextId = 1;
  const pending = new Map();
  const exceptions = [];

  function rejectAllPending(reason) {
    if (pending.size === 0) {
      return;
    }
    const err = reason instanceof Error ? reason : new Error(String(reason));
    const entries = Array.from(pending.values());
    pending.clear();
    for (const { reject } of entries) {
      reject(err);
    }
  }

  let procExitPromise = Promise.resolve();

  function cleanup() {
    if (cleanupPromise) {
      return cleanupPromise;
    }
    cleanupPromise = (async () => {
      closed = true;
      rejectAllPending("CDP session closed");

      if (ws) {
        try {
          ws.close();
        } catch {}
      }

      if (proc) {
        if (proc.exitCode === null && proc.signalCode === null && proc.pid) {
          try {
            process.kill(-proc.pid, "SIGKILL");
          } catch {
            try {
              proc.kill("SIGKILL");
            } catch {}
          }
          await Promise.race([
            procExitPromise,
            new Promise((resolve) => {
              const timer = setTimeout(resolve, 2_000);
              timer.unref?.();
            }),
          ]);
        }
        try {
          proc.stderr?.destroy();
        } catch {}
      }

      try {
        await rm(userDataDir, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      } catch {}
    })();
    return cleanupPromise;
  }

  if (t?.after) {
    t.after(async () => {
      await cleanup();
    });
  }

  try {
    proc = spawn(
      chromeBin,
      [
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${userDataDir}`,
        `--window-size=${windowSize}`,
        "--remote-debugging-port=0",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"], detached: true },
    );

    procExitPromise = new Promise((resolve) => {
      proc.once("exit", (code, signal) => {
        rejectAllPending(
          `Chrome exited unexpectedly (code=${code}, signal=${signal})`,
        );
        resolve();
      });
    });

    const debugPort = await new Promise((resolve, reject) => {
      let stderr = "";
      let settled = false;

      const finish = (fn, value) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        proc.stderr?.off("data", onStderr);
        proc.off("error", onError);
        proc.off("exit", onExit);
        fn(value);
      };

      const timer = setTimeout(() => {
        finish(
          reject,
          new Error(
            `Timed out waiting for Chrome DevTools port. Stderr: ${stderr}`,
          ),
        );
      }, startupTimeoutMs);

      const onStderr = (chunk) => {
        stderr += chunk.toString();
        const match = stderr.match(
          /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//,
        );
        if (match) {
          finish(resolve, Number(match[1]));
        }
      };

      const onError = (err) => {
        finish(reject, err);
      };

      const onExit = (code, signal) => {
        finish(
          reject,
          new Error(
            `Chrome exited prematurely (code=${code}, signal=${signal}). Stderr: ${stderr}`,
          ),
        );
      };

      proc.stderr.on("data", onStderr);
      proc.once("error", onError);
      proc.once("exit", onExit);
    });

    const targetsResponse = await fetch(
      `http://127.0.0.1:${debugPort}/json/list`,
    );
    const targets = await targetsResponse.json();
    const pageTarget = targets.find((target) => target.type === "page");
    assert.ok(
      pageTarget?.webSocketDebuggerUrl,
      "Expected a debuggable page target in headless Chrome",
    );

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        ws.removeEventListener("error", onError);
        ws.removeEventListener("close", onClose);
        resolve();
      };
      const onError = (event) => {
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("close", onClose);
        reject(
          event?.error ??
            new Error(event?.message || "Failed to connect to CDP WebSocket"),
        );
      };
      const onClose = () => {
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("error", onError);
        reject(new Error("CDP WebSocket closed before opening"));
      };
      ws.addEventListener("open", onOpen, { once: true });
      ws.addEventListener("error", onError, { once: true });
      ws.addEventListener("close", onClose, { once: true });
    });

    ws.addEventListener("close", () => {
      rejectAllPending("CDP WebSocket closed");
    });

    ws.addEventListener("error", (event) => {
      rejectAllPending(
        event?.message
          ? `CDP WebSocket error: ${event.message}`
          : "CDP WebSocket error",
      );
    });

    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Runtime.exceptionThrown") {
        exceptions.push(message.params.exceptionDetails);
      }
      if (onEvent && message.method) {
        onEvent(message);
      }
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) {
          reject(new Error(message.error.message));
        } else {
          resolve(message.result);
        }
      }
    });
  } catch (err) {
    await cleanup();
    throw err;
  }

  function send(method, params = {}) {
    if (closed || !ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new Error(`Cannot send CDP command "${method}": WebSocket is not open`),
      );
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  }

  async function evaluate(expression) {
    const response = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description ??
          response.exceptionDetails.text,
      );
    }
    return response.result.value;
  }

  return {
    send,
    evaluate,
    exceptions,
    cleanup,
    close: cleanup,
    ws,
    proc,
  };
}

export async function waitForCondition(
  evaluate,
  predicateExpr,
  timeoutMs = 8_000,
  pollIntervalMs = 25,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await evaluate(`Boolean(${predicateExpr})`);
    if (ok) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  throw new Error(`Timed out waiting for condition: ${predicateExpr}`);
}
