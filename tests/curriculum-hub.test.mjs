import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, startServer } from "../scripts/serve.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const EXERCISE_DIRS = [
  "1-dom",
  "2-intersection-observer",
  "3-mutation-observer",
  "4-resize-observer",
  "5-virtualisation/5-1-skeleton",
  "5-virtualisation/5-2-observer-handling",
  "5-virtualisation/5-3-property-model-and-loading",
  "5-virtualisation/5-4-elements-pool-and-recycling",
  "5-virtualisation/5-4-1-elements-pool-and-recycling-preparation",
  "5-virtualisation/5-4-2-elements-pool-and-recycling-rendering",
  "5-virtualisation/5-5-top-observer",
  "5-virtualisation/5-6-scroll-preservation",
];

const EXERCISE_PAGES = EXERCISE_DIRS.flatMap((dir) => [
  `${dir}/begin/index.html`,
  `${dir}/end/index.html`,
]);

function findChromeBinary() {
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
  return null;
}

function rawHttpGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: rawPath,
        method: "GET",
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function launchHeadlessChrome(chromeBin) {
  const userDataDir = mkdtempSync(
    path.join(os.tmpdir(), "curriculum-hub-test-"),
  );

  const proc = spawn(
    chromeBin,
    [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${userDataDir}`,
      "--window-size=1280,720",
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const debugPort = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for Chrome DevTools port. Stderr: ${stderr}`,
        ),
      );
    }, 10_000);

    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(
        /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//,
      );
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });

    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Chrome exited prematurely with code ${code}. Stderr: ${stderr}`,
        ),
      );
    });
  });

  const targetsResponse = await fetch(
    `http://127.0.0.1:${debugPort}/json/list`,
  );
  const targets = await targetsResponse.json();
  const pageTarget = targets.find((target) => target.type === "page");
  assert.ok(
    pageTarget?.webSocketDebuggerUrl,
    "Expected a debuggable page target",
  );

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        reject(new Error(message.error.message));
      } else {
        resolve(message.result);
      }
      return;
    }
    if (message.method && listeners.has(message.method)) {
      for (const cb of listeners.get(message.method)) {
        cb(message.params);
      }
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  function on(method, cb) {
    if (!listeners.has(method)) {
      listeners.set(method, new Set());
    }
    listeners.get(method).add(cb);
    return () => listeners.get(method)?.delete(cb);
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

  async function cleanup() {
    try {
      await send("Browser.close");
    } catch {}
    try {
      ws.close();
    } catch {}
    if (proc.exitCode === null) {
      proc.kill("SIGKILL");
      await new Promise((resolve) => proc.once("exit", resolve));
    }
    try {
      rmSync(userDataDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    } catch {}
  }

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");

  return { send, on, evaluate, cleanup };
}

describe("Local HTTP server and curriculum hub", () => {
  test("serves / and /index.html with HTTP 200, shared styles, accurate MIME types, and no-store caching", async (t) => {
    const { server, port, url } = await startServer({ port: 0 });
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);

    const rootRes = await rawHttpGet(port, "/");
    assert.equal(rootRes.statusCode, 200);
    assert.equal(rootRes.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(rootRes.headers["cache-control"], "no-store");

    const indexRes = await rawHttpGet(port, "/index.html");
    assert.equal(indexRes.statusCode, 200);
    assert.equal(indexRes.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(indexRes.headers["cache-control"], "no-store");
    assert.equal(rootRes.body.toString("utf8"), indexRes.body.toString("utf8"));

    const assetChecks = [
      ["/styles/index.css", "text/css; charset=utf-8"],
      ["/utils/db.js", "application/javascript; charset=utf-8"],
      ["/scripts/serve.mjs", "application/javascript; charset=utf-8"],
      ["/5-virtualisation/5-1-skeleton/begin/goal.png", "image/png"],
      ["/5-virtualisation/5-2-observer-handling/begin/goal.gif", "image/gif"],
    ];

    for (const [assetPath, expectedMime] of assetChecks) {
      const res = await rawHttpGet(port, assetPath);
      assert.equal(res.statusCode, 200, `Expected 200 for ${assetPath}`);
      assert.equal(
        res.headers["content-type"],
        expectedMime,
        `Unexpected MIME type for ${assetPath}`,
      );
      assert.equal(
        res.headers["cache-control"],
        "no-store",
        `Expected Cache-Control: no-store for ${assetPath}`,
      );
    }
  });

  test("rejects directory traversal requests outside repository root with 403 or 404", async (t) => {
    const { server, port } = await startServer({ port: 0 });
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    const traversalPaths = [
      "/../package.json",
      "/../../etc/passwd",
      "/%2e%2e/package.json",
      "/%2e%2e/%2e%2e/etc/passwd",
      "/1-dom/../../package.json",
      "/..\\package.json",
    ];

    for (const badPath of traversalPaths) {
      const res = await rawHttpGet(port, badPath);
      assert.ok(
        res.statusCode === 403 || res.statusCode === 404,
        `Expected 403 or 404 for ${badPath}, got ${res.statusCode}`,
      );
    }
  });

  test("CLI prints a clickable http://127.0.0.1 URL and respects PORT env var", async () => {
    const serveScript = path.resolve(__dirname, "..", "scripts", "serve.mjs");
    const child = spawn(process.execPath, [serveScript], {
      env: { ...process.env, PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const printedUrl = await new Promise((resolve, reject) => {
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for server URL. stdout=${stdout} stderr=${stderr}`,
            ),
          );
        }, 5_000);

        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString();
          const match = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
          if (match) {
            clearTimeout(timer);
            resolve(match[0]);
          }
        });

        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString();
        });

        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(
            new Error(
              `Server exited prematurely with code ${code}. stderr=${stderr}`,
            ),
          );
        });
      });

      const res = await fetch(printedUrl);
      assert.equal(res.status, 200);
    } finally {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
  });

  test("root /index.html uses styles/index.css and renders 24 working links for all 12 exercises", async (t) => {
    const { server, port } = await startServer({ port: 0 });
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    const hubRes = await rawHttpGet(port, "/index.html");
    assert.equal(hubRes.statusCode, 200);
    const html = hubRes.body.toString("utf8");

    assert.match(html, /href="\.\/styles\/index\.css"/);

    const hrefs = [...html.matchAll(/href="(\.[^"]+index\.html)"/g)].map(
      (m) => m[1],
    );
    assert.equal(
      hrefs.length,
      24,
      `Expected 24 exercise links on root /index.html, found ${hrefs.length}`,
    );

    const expectedHrefs = EXERCISE_PAGES.map((p) => `./${p}`);
    assert.deepEqual(new Set(hrefs), new Set(expectedHrefs));

    for (const page of EXERCISE_PAGES) {
      const res = await rawHttpGet(port, `/${page}`);
      assert.equal(res.statusCode, 200, `Expected HTTP 200 for /${page}`);
    }
  });

  test("all 24 exercise pages declare 24 distinct <title> values naming the exercise and begin/end state", async () => {
    const titles = new Set();

    for (const page of EXERCISE_PAGES) {
      const fullPath = path.join(REPO_ROOT, page);
      const html = await fs.readFile(fullPath, "utf8");
      const match = html.match(/<title>([^<]+)<\/title>/);
      assert.ok(match, `Missing <title> in ${page}`);
      const title = match[1].trim();
      const expectedState = page.includes("/begin/") ? "begin" : "end";
      assert.match(
        title.toLowerCase(),
        new RegExp(`\\b${expectedState}\\b`),
        `Expected title "${title}" in ${page} to include "${expectedState}"`,
      );
      titles.add(title);
    }

    assert.equal(
      titles.size,
      24,
      `Expected 24 distinct exercise titles, found ${titles.size}`,
    );
  });

  test("README.md documents npm start, npm test, all 12 exercise paths, and zero legacy branch or file:// references", async () => {
    const readme = await fs.readFile(path.join(REPO_ROOT, "README.md"), "utf8");

    assert.match(readme, /npm start/);
    assert.match(readme, /npm test/);
    assert.doesNotMatch(readme, /file:\/\//i);
    assert.doesNotMatch(readme, /\b[\w.-]+-(?:begin|end)\b/);

    for (const dir of EXERCISE_DIRS) {
      assert.ok(
        readme.includes(dir),
        `Expected README.md to document exercise directory ${dir}`,
      );
    }
  });

  test("all 24 exercise pages load over local HTTP in headless Chrome with zero CORS errors", async (t) => {
    const chromeBin = findChromeBinary();
    if (!chromeBin || typeof WebSocket === "undefined") {
      t.skip("Headless Chrome or global WebSocket unavailable in this runtime");
      return;
    }

    const { server, url } = await startServer({ port: 0 });
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    const chrome = await launchHeadlessChrome(chromeBin);
    t.after(async () => {
      await chrome.cleanup();
    });

    const corsErrors = [];
    chrome.on("Log.entryAdded", ({ entry }) => {
      const text = entry?.text ?? "";
      if (/cors|origin 'null'|access-control-allow-origin/i.test(text)) {
        corsErrors.push(text);
      }
    });
    chrome.on("Runtime.consoleAPICalled", ({ type, args }) => {
      if (type === "error") {
        const text = (args || [])
          .map((a) => a.value ?? a.description ?? "")
          .join(" ");
        if (/cors|origin 'null'|access-control-allow-origin/i.test(text)) {
          corsErrors.push(text);
        }
      }
    });

    const observedTitles = new Set();

    for (const page of EXERCISE_PAGES) {
      const loadDone = new Promise((resolve) => {
        const off = chrome.on("Page.loadEventFired", () => {
          off();
          resolve();
        });
      });

      await chrome.send("Page.navigate", { url: `${url}/${page}` });
      await loadDone;

      const title = await chrome.evaluate("document.title");
      observedTitles.add(title);
    }

    assert.equal(
      corsErrors.length,
      0,
      `Expected zero CORS errors, observed: ${corsErrors.join("; ")}`,
    );
    assert.equal(observedTitles.size, 24);
  });
});
