/**
 * End-to-end headless Chrome verification for sentinel status updates and
 * IntersectionObserver detachment in:
 *   - 2-intersection-observer/end/index.html
 *   - 3-mutation-observer/end/index.html
 *
 * Run with:
 *   node --test tests/infinite-feed.test.js
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".gif": "image/gif",
};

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
  throw new Error(
    "Could not find a Chrome/Chromium binary. Set CHROME_BIN to its path.",
  );
}

function startStaticServer() {
  let dbRouteOptions = null;

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, "http://127.0.0.1");
      if (reqUrl.pathname === "/utils/db.js" && dbRouteOptions) {
        const dbFilePath = path.join(REPO_ROOT, "utils", "db.js");
        let originalDbSource = await fs.readFile(dbFilePath, "utf8");
        if (dbRouteOptions.delayMs !== undefined) {
          originalDbSource = originalDbSource.replace(
            "}, 1000);",
            `}, ${Number(dbRouteOptions.delayMs)});`,
          );
        }
        const overrideExpr =
          dbRouteOptions.overrideCount !== undefined
            ? String(Number(dbRouteOptions.overrideCount))
            : "count";
        const instrumentedSource =
          originalDbSource.replace(
            "export function initMockDB",
            "function __originalInitMockDB",
          ) +
          `
window.__getPageCalls = [];
window.__sentinelTextsAtFetchStart = [];
window.__topSentinelTextsAtFetchStart = [];
window.__topSentinelVisibleAtFetchStart = [];
window.__activeGetPageCalls = 0;
window.__maxConcurrentGetPageCalls = 0;
export function initMockDB(sample, count = 100, page = 10) {
    const effectiveCount = ${overrideExpr};
    const db = __originalInitMockDB(sample, effectiveCount, page);
    return {
        getPage(pointer) {
            window.__getPageCalls.push(pointer);
            window.__sentinelTextsAtFetchStart.push(
                document.getElementById("bottom-observer")?.textContent.trim() ?? null
            );
            const topEl = document.getElementById("top-observer");
            window.__topSentinelTextsAtFetchStart.push(
                topEl?.textContent.trim() ?? null
            );
            const topRect = topEl?.getBoundingClientRect();
            window.__topSentinelVisibleAtFetchStart.push(
                topRect
                    ? topRect.bottom > 0 && topRect.top < window.innerHeight
                    : false
            );
            window.__activeGetPageCalls++;
            if (window.__activeGetPageCalls > window.__maxConcurrentGetPageCalls) {
                window.__maxConcurrentGetPageCalls = window.__activeGetPageCalls;
            }
            return db.getPage(pointer).finally(() => {
                window.__activeGetPageCalls--;
            });
        }
    };
}
`;
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(instrumentedSource);
        return;
      }

      const safePath = path.resolve(
        REPO_ROOT,
        "." + decodeURIComponent(reqUrl.pathname),
      );
      if (
        !safePath.startsWith(REPO_ROOT + path.sep) &&
        safePath !== REPO_ROOT
      ) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      const content = await fs.readFile(safePath);
      const ext = path.extname(safePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end("Not Found");
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        setDbRouteOptions(opts) {
          dbRouteOptions = opts;
        },
      });
    });
  });
}

async function launchHeadlessChrome() {
  const chromeBin = findChromeBinary();
  const userDataDir = mkdtempSync(
    path.join(os.tmpdir(), "infinite-feed-test-"),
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
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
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

  return { send, evaluate, cleanup };
}

async function waitForCondition(evaluate, predicateExpr, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await evaluate(`Boolean(${predicateExpr})`);
    if (ok) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for condition: ${predicateExpr}`);
}

const EXERCISE_PAGES = [
  "/2-intersection-observer/end/index.html",
  "/3-mutation-observer/end/index.html",
];

describe(
  "Infinite feed sentinel status and observer detachment",
  { concurrency: false },
  () => {
    for (const pagePath of EXERCISE_PAGES) {
      test(`${pagePath}: displays Loading during fetches, restores Bottom Observer, and sets End of feed + unobserves at page 10`, async (t) => {
        const serverInfo = await startStaticServer();
        t.after(async () => {
          await new Promise((resolve) => serverInfo.server.close(resolve));
        });

        const chrome = await launchHeadlessChrome();
        t.after(async () => {
          await chrome.cleanup();
        });

        serverInfo.setDbRouteOptions({ delayMs: 150 });
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: 1280,
          height: 720,
          deviceScaleFactor: 1,
          mobile: false,
        });

        await chrome.send("Page.navigate", {
          url: `${serverInfo.baseUrl}${pagePath}`,
        });

        // Verify sentinel shows "Loading" while initial asynchronous page request is in flight.
        await waitForCondition(
          chrome.evaluate,
          `document.getElementById("bottom-observer")?.textContent.trim() === "Loading" || window.__sentinelTextsAtFetchStart?.[0] === "Loading"`,
        );

        // Page 0 finishes loading 10 cards and restores sentinel text to "Bottom Observer".
        await waitForCondition(
          chrome.evaluate,
          `document.querySelectorAll("#list .card").length === 10`,
        );
        assert.equal(
          await chrome.evaluate(
            `document.getElementById("bottom-observer").textContent.trim()`,
          ),
          "Bottom Observer",
        );

        // Scroll through pages 1..9 (10 items per page -> 100 items total).
        for (let pageIndex = 1; pageIndex < 10; pageIndex++) {
          const expectedCards = (pageIndex + 1) * 10;
          await chrome.evaluate(
            `document.getElementById("bottom-observer").scrollIntoView()`,
          );
          await waitForCondition(
            chrome.evaluate,
            `document.getElementById("bottom-observer")?.textContent.trim() === "Loading" || window.__sentinelTextsAtFetchStart?.[${pageIndex}] === "Loading"`,
          );
          await waitForCondition(
            chrome.evaluate,
            `document.querySelectorAll("#list .card").length === ${expectedCards}`,
          );
          assert.equal(
            await chrome.evaluate(
              `document.getElementById("bottom-observer").textContent.trim()`,
            ),
            "Bottom Observer",
          );
        }

        const cardSummary = await chrome.evaluate(`({
          count: document.querySelectorAll("#list .card").length,
          firstTitle: document.querySelectorAll("#list .card .card__title")[0]?.textContent ?? "",
          lastTitle: document.querySelectorAll("#list .card .card__title")[99]?.textContent ?? ""
        })`);
        assert.equal(cardSummary.count, 100);
        assert.match(cardSummary.firstTitle, /^\[Entry 0\]/);
        assert.match(cardSummary.lastTitle, /^\[Entry 99\]/);

        const callsBeforeExhaustion = await chrome.evaluate(
          `window.__getPageCalls.slice()`,
        );
        assert.deepEqual(callsBeforeExhaustion, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

        // Scroll to the sentinel after page 9 -> triggers getPage(10), showing "Loading" then "End of feed".
        await chrome.evaluate(
          `document.getElementById("bottom-observer").scrollIntoView()`,
        );
        await waitForCondition(
          chrome.evaluate,
          `document.getElementById("bottom-observer")?.textContent.trim() === "Loading" || window.__sentinelTextsAtFetchStart?.[10] === "Loading"`,
        );
        await waitForCondition(
          chrome.evaluate,
          `document.getElementById("bottom-observer")?.textContent.trim() === "End of feed"`,
        );

        assert.equal(
          await chrome.evaluate(
            `document.querySelectorAll("#list .card").length`,
          ),
          100,
        );
        const callsAtExhaustion = await chrome.evaluate(
          `window.__getPageCalls.slice()`,
        );
        assert.deepEqual(callsAtExhaustion, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

        // Confirm sentinel was already set to "Loading" prior to every db.getPage invocation.
        const sentinelTextsAtFetchStart = await chrome.evaluate(
          `window.__sentinelTextsAtFetchStart.slice()`,
        );
        assert.deepEqual(sentinelTextsAtFetchStart, Array(11).fill("Loading"));

        // Repeatedly scroll away from and back to #bottom-observer to verify observer was detached.
        for (let cycle = 0; cycle < 3; cycle++) {
          await chrome.evaluate(`window.scrollTo(0, 0)`);
          await new Promise((resolve) => setTimeout(resolve, 60));
          await chrome.evaluate(
            `document.getElementById("bottom-observer").scrollIntoView()`,
          );
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        await new Promise((resolve) => setTimeout(resolve, 350));

        const callsAfterRescroll = await chrome.evaluate(
          `window.__getPageCalls.slice()`,
        );
        assert.deepEqual(
          callsAfterRescroll,
          [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        );
        assert.equal(
          await chrome.evaluate(
            `document.getElementById("bottom-observer").textContent.trim()`,
          ),
          "End of feed",
        );
        assert.equal(
          await chrome.evaluate(
            `document.querySelectorAll("#list .card").length`,
          ),
          100,
        );
      });

      test(`${pagePath}: sets End of feed immediately, leaves list empty, and unobserves sentinel when initial database is empty`, async (t) => {
        const serverInfo = await startStaticServer();
        t.after(async () => {
          await new Promise((resolve) => serverInfo.server.close(resolve));
        });

        const chrome = await launchHeadlessChrome();
        t.after(async () => {
          await chrome.cleanup();
        });

        serverInfo.setDbRouteOptions({ overrideCount: 0, delayMs: 150 });
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: 1280,
          height: 720,
          deviceScaleFactor: 1,
          mobile: false,
        });

        await chrome.send("Page.navigate", {
          url: `${serverInfo.baseUrl}${pagePath}`,
        });

        await waitForCondition(
          chrome.evaluate,
          `document.getElementById("bottom-observer")?.textContent.trim() === "Loading" || window.__sentinelTextsAtFetchStart?.[0] === "Loading"`,
        );
        await waitForCondition(
          chrome.evaluate,
          `document.getElementById("bottom-observer")?.textContent.trim() === "End of feed"`,
        );

        assert.equal(
          await chrome.evaluate(
            `document.getElementById("list").children.length`,
          ),
          0,
        );
        assert.deepEqual(
          await chrome.evaluate(`window.__getPageCalls.slice()`),
          [0],
        );
        assert.deepEqual(
          await chrome.evaluate(`window.__sentinelTextsAtFetchStart.slice()`),
          ["Loading"],
        );

        // Toggle visibility / scroll to confirm observer stays detached.
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: 1280,
          height: 200,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await chrome.evaluate(`
          document.getElementById("list").style.height = "800px";
          window.scrollTo(0, 0);
        `);
        await new Promise((resolve) => setTimeout(resolve, 60));
        await chrome.evaluate(
          `document.getElementById("bottom-observer").scrollIntoView()`,
        );
        await new Promise((resolve) => setTimeout(resolve, 350));

        assert.deepEqual(
          await chrome.evaluate(`window.__getPageCalls.slice()`),
          [0],
        );
        assert.equal(
          await chrome.evaluate(
            `document.getElementById("bottom-observer").textContent.trim()`,
          ),
          "End of feed",
        );
      });
    }
  },
);

describe(
  "Virtualised feed sentinel status, fetch serialization, and upward scroll recovery",
  { concurrency: false },
  () => {
    test("/5-virtualisation/5-6-scroll-preservation/end/index.html: serializes fetches, updates top/bottom sentinel status, detaches on exhaustion, and drains back to [Entry 0] with scrollY === 0", async (t) => {
      const serverInfo = await startStaticServer();
      t.after(async () => {
        await new Promise((resolve) => serverInfo.server.close(resolve));
      });

      const chrome = await launchHeadlessChrome();
      t.after(async () => {
        await chrome.cleanup();
      });

      serverInfo.setDbRouteOptions({ delayMs: 120 });
      await chrome.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 720,
        deviceScaleFactor: 1,
        mobile: false,
      });

      await chrome.send("Page.navigate", {
        url: `${serverInfo.baseUrl}/5-virtualisation/5-6-scroll-preservation/end/index.html`,
      });

      // Initial load: #bottom-observer shows "Loading" then restores "Bottom Observer"
      await waitForCondition(
        chrome.evaluate,
        `document.getElementById("bottom-observer")?.textContent.trim() === "Loading" || window.__sentinelTextsAtFetchStart?.[0] === "Loading"`,
      );
      await waitForCondition(
        chrome.evaluate,
        `document.querySelectorAll("#virtual-list .card").length === 10 && document.getElementById("bottom-observer")?.textContent.trim() === "Bottom Observer"`,
      );

      // Scroll through pages 1..9 with overlapping scroll triggers during latency
      for (let pageIndex = 1; pageIndex < 10; pageIndex++) {
        const expectedLastEntry = `[Entry ${pageIndex * 10 + 9}]`;
        await chrome.evaluate(`
          document.getElementById("bottom-observer").scrollIntoView();
          window.scrollBy(0, 40);
          window.scrollBy(0, -20);
          document.getElementById("bottom-observer").scrollIntoView();
        `);
        await waitForCondition(
          chrome.evaluate,
          `window.__sentinelTextsAtFetchStart?.[${pageIndex}] === "Loading"`,
        );
        await waitForCondition(
          chrome.evaluate,
          `Array.from(document.querySelectorAll("#virtual-list .card h3")).some((el) => el.textContent.startsWith("${expectedLastEntry}")) && document.getElementById("bottom-observer")?.textContent.trim() === "Bottom Observer"`,
        );
      }

      const poolStateAtBottom = await chrome.evaluate(`({
        cardCount: document.querySelectorAll("#virtual-list .card").length,
        calls: window.__getPageCalls.slice(),
        maxConcurrent: window.__maxConcurrentGetPageCalls,
        bottomTexts: window.__sentinelTextsAtFetchStart.slice(),
      })`);
      assert.equal(poolStateAtBottom.cardCount, 20);
      assert.deepEqual(poolStateAtBottom.calls, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      assert.equal(poolStateAtBottom.maxConcurrent, 1);
      assert.deepEqual(
        poolStateAtBottom.bottomTexts,
        Array(10).fill("Loading"),
      );

      // Scroll into #bottom-observer after page 9 -> exhaustion ("Loading" -> "End of feed")
      await chrome.evaluate(
        `document.getElementById("bottom-observer").scrollIntoView()`,
      );
      await waitForCondition(
        chrome.evaluate,
        `window.__sentinelTextsAtFetchStart?.[10] === "Loading"`,
      );
      await waitForCondition(
        chrome.evaluate,
        `document.getElementById("bottom-observer")?.textContent.trim() === "End of feed"`,
      );

      // Wiggle near bottom to confirm #bottom-observer was unobserved on exhaustion
      await chrome.evaluate(`
        window.scrollBy(0, -150);
      `);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await chrome.evaluate(`
        document.getElementById("bottom-observer").scrollIntoView();
      `);
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.deepEqual(
        await chrome.evaluate(`window.__getPageCalls.slice()`),
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      );

      // Single-frame rapid jump to top of document (window.scrollTo(0, 0)) from start = 8
      const fetchIndexBeforeUpwardJump = await chrome.evaluate(
        `window.__getPageCalls.length`,
      );
      await chrome.evaluate(`window.scrollTo(0, 0)`);

      // During upward drain, #top-observer must be visible inside viewport displaying "Loading"
      await waitForCondition(
        chrome.evaluate,
        `window.__getPageCalls.length > ${fetchIndexBeforeUpwardJump}`,
      );

      // Wait until sequential upward drain reaches [Entry 0] and restores "Top Observer"
      await waitForCondition(
        chrome.evaluate,
        `Array.from(document.querySelectorAll("#virtual-list .card h3")).some((el) => el.textContent.startsWith("[Entry 0]")) && document.getElementById("top-observer")?.textContent.trim() === "Top Observer"`,
        15_000,
      );

      const stateAfterUpwardDrain = await chrome.evaluate(`({
        scrollY: window.scrollY,
        cardCount: document.querySelectorAll("#virtual-list .card").length,
        topObserverText: document.getElementById("top-observer")?.textContent.trim(),
        bottomObserverText: document.getElementById("bottom-observer")?.textContent.trim(),
        upwardCalls: window.__getPageCalls.slice(${fetchIndexBeforeUpwardJump}),
        upwardTopTexts: window.__topSentinelTextsAtFetchStart.slice(${fetchIndexBeforeUpwardJump}),
        upwardTopVisible: window.__topSentinelVisibleAtFetchStart.slice(${fetchIndexBeforeUpwardJump}),
        maxConcurrent: window.__maxConcurrentGetPageCalls,
        firstCardTitle: Array.from(document.querySelectorAll("#virtual-list .card"))
          .sort((a, b) => Number(a.dataset.y) - Number(b.dataset.y))[0]
          ?.querySelector("h3")?.textContent ?? "",
      })`);

      assert.equal(stateAfterUpwardDrain.scrollY, 0);
      assert.equal(stateAfterUpwardDrain.cardCount, 20);
      assert.equal(stateAfterUpwardDrain.topObserverText, "Top Observer");
      assert.equal(stateAfterUpwardDrain.bottomObserverText, "Bottom Observer");
      assert.deepEqual(
        stateAfterUpwardDrain.upwardCalls,
        [7, 6, 5, 4, 3, 2, 1, 0],
      );
      assert.deepEqual(
        stateAfterUpwardDrain.upwardTopTexts,
        Array(8).fill("Loading"),
      );
      assert.deepEqual(
        stateAfterUpwardDrain.upwardTopVisible,
        Array(8).fill(true),
      );
      assert.equal(stateAfterUpwardDrain.maxConcurrent, 1);
      assert.match(stateAfterUpwardDrain.firstCardTitle, /^\[Entry 0\]/);
    });

    for (const pagePath of [
      "/5-virtualisation/5-5-top-observer/end/index.html",
      "/5-virtualisation/5-6-scroll-preservation/begin/index.html",
    ]) {
      test(`${pagePath}: recovers from single-frame window.scrollTo(0, 0) jump past [Entry 20] down to [Entry 0] without blank viewport`, async (t) => {
        const serverInfo = await startStaticServer();
        t.after(async () => {
          await new Promise((resolve) => serverInfo.server.close(resolve));
        });

        const chrome = await launchHeadlessChrome();
        t.after(async () => {
          await chrome.cleanup();
        });

        serverInfo.setDbRouteOptions({ delayMs: 120 });
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: 1280,
          height: 720,
          deviceScaleFactor: 1,
          mobile: false,
        });

        await chrome.send("Page.navigate", {
          url: `${serverInfo.baseUrl}${pagePath}`,
        });

        // Wait for initial page 0
        await waitForCondition(
          chrome.evaluate,
          `document.querySelectorAll("#virtual-list .card").length === 10`,
        );

        // Scroll down through pages 1, 2, 3 so active pool holds [Entry 20]..[Entry 39] (start = 2)
        for (let pageIndex = 1; pageIndex <= 3; pageIndex++) {
          const expectedLastEntry = `[Entry ${pageIndex * 10 + 9}]`;
          await chrome.evaluate(
            `document.getElementById("bottom-observer").scrollIntoView()`,
          );
          await waitForCondition(
            chrome.evaluate,
            `Array.from(document.querySelectorAll("#virtual-list .card h3")).some((el) => el.textContent.startsWith("${expectedLastEntry}")) && document.getElementById("bottom-observer")?.textContent.trim() === "Bottom Observer"`,
          );
        }

        const idxBeforeJump = await chrome.evaluate(
          `window.__getPageCalls.length`,
        );
        await chrome.evaluate(`window.scrollTo(0, 0)`);

        await waitForCondition(
          chrome.evaluate,
          `Array.from(document.querySelectorAll("#virtual-list .card h3")).some((el) => el.textContent.startsWith("[Entry 0]")) && document.getElementById("top-observer")?.textContent.trim() === "Top Observer"`,
          10_000,
        );

        const recovery = await chrome.evaluate(`({
          scrollY: window.scrollY,
          cardCount: document.querySelectorAll("#virtual-list .card").length,
          upwardCalls: window.__getPageCalls.slice(${idxBeforeJump}),
          upwardTopTexts: window.__topSentinelTextsAtFetchStart.slice(${idxBeforeJump}),
          upwardTopVisible: window.__topSentinelVisibleAtFetchStart.slice(${idxBeforeJump}),
          maxConcurrent: window.__maxConcurrentGetPageCalls,
          firstVisibleRectTop: Array.from(document.querySelectorAll("#virtual-list .card"))
            .sort((a, b) => Number(a.dataset.y) - Number(b.dataset.y))[0]
            ?.getBoundingClientRect().top ?? -1,
        })`);

        assert.equal(recovery.scrollY, 0);
        assert.equal(recovery.cardCount, 20);
        assert.deepEqual(recovery.upwardCalls, [1, 0]);
        assert.deepEqual(recovery.upwardTopTexts, ["Loading", "Loading"]);
        assert.deepEqual(recovery.upwardTopVisible, [true, true]);
        assert.equal(recovery.maxConcurrent, 1);
        assert.ok(
          recovery.firstVisibleRectTop >= 0 &&
            recovery.firstVisibleRectTop < 720,
          `Expected [Entry 0] visible in viewport at scrollY = 0, got rect.top=${recovery.firstVisibleRectTop}`,
        );
      });
    }

    for (const pagePath of [
      "/5-virtualisation/5-3-property-model-and-loading/end/index.html",
      "/5-virtualisation/5-4-2-elements-pool-and-recycling-rendering/end/index.html",
    ]) {
      test(`${pagePath}: serializes overlapping bottom triggers, displays Loading, and sets End of feed on exhaustion`, async (t) => {
        const serverInfo = await startStaticServer();
        t.after(async () => {
          await new Promise((resolve) => serverInfo.server.close(resolve));
        });

        const chrome = await launchHeadlessChrome();
        t.after(async () => {
          await chrome.cleanup();
        });

        serverInfo.setDbRouteOptions({ overrideCount: 20, delayMs: 120 });
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: 1280,
          height: 720,
          deviceScaleFactor: 1,
          mobile: false,
        });

        await chrome.send("Page.navigate", {
          url: `${serverInfo.baseUrl}${pagePath}`,
        });

        await waitForCondition(
          chrome.evaluate,
          `window.__sentinelTextsAtFetchStart?.[0] === "Loading"`,
        );
        await waitForCondition(
          chrome.evaluate,
          `document.querySelectorAll("#virtual-list .card").length === 10 && document.getElementById("bottom-observer")?.textContent.trim() === "Bottom Observer"`,
        );

        // Load page 1 with overlapping scroll events
        await chrome.evaluate(`
          document.getElementById("bottom-observer").scrollIntoView();
          window.scrollBy(0, 30);
          document.getElementById("bottom-observer").scrollIntoView();
        `);
        await waitForCondition(
          chrome.evaluate,
          `document.querySelectorAll("#virtual-list .card").length === 20 && document.getElementById("bottom-observer")?.textContent.trim() === "Bottom Observer"`,
        );

        // Exhaust at page 2
        await chrome.evaluate(
          `document.getElementById("bottom-observer").scrollIntoView()`,
        );
        await waitForCondition(
          chrome.evaluate,
          `document.getElementById("bottom-observer")?.textContent.trim() === "End of feed"`,
        );

        const summary = await chrome.evaluate(`({
          calls: window.__getPageCalls.slice(),
          texts: window.__sentinelTextsAtFetchStart.slice(),
          maxConcurrent: window.__maxConcurrentGetPageCalls,
        })`);
        assert.deepEqual(summary.calls, [0, 1, 2]);
        assert.deepEqual(summary.texts, ["Loading", "Loading", "Loading"]);
        assert.equal(summary.maxConcurrent, 1);
      });
    }
  },
);
