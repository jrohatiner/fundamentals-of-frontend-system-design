/**
 * End-to-end headless Chrome verification for scoped CSS containment on .card:
 *   - .card applies contain: layout style across non-virtualized and virtualized pages
 *   - #list .card applies content-visibility: auto and reserves 283.4375px card box height
 *   - #virtual-list .card keeps content-visibility: visible and measures identical offscreen/onscreen heights
 *   - Outer box-shadow layers remain unclipped 6px outside .card borders
 *   - Active LayoutObjects at 500 appended cards stay below 800
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
};

const NON_VIRTUALIZED_PAGES = [
  "/2-intersection-observer/end/index.html",
  "/3-mutation-observer/end/index.html",
];

const VIRTUALIZED_PAGES = [
  "/5-virtualisation/5-4-2-elements-pool-and-recycling-rendering/end/index.html",
  "/5-virtualisation/5-5-top-observer/end/index.html",
  "/5-virtualisation/5-6-scroll-preservation/end/index.html",
];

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

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = new URL(req.url, "http://127.0.0.1").pathname;
      const resolvedPath = path.resolve(rootDir, `.${urlPath}`);
      if (!resolvedPath.startsWith(rootDir) || !existsSync(resolvedPath)) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(resolvedPath);
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(readFileSync(resolvedPath));
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function launchHeadlessChrome() {
  const chromeBin = findChromeBinary();
  const userDataDir = mkdtempSync(
    path.join(os.tmpdir(), "card-containment-test-"),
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
      "--window-size=1280,800",
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"], detached: true },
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
      ws.close();
    } catch {}
    if (proc.exitCode === null) {
      try {
        process.kill(-proc.pid, "SIGKILL");
      } catch {
        proc.kill("SIGKILL");
      }
      await new Promise((resolve) => proc.once("exit", resolve));
    }
    proc.stderr.destroy();
    try {
      rmSync(userDataDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    } catch {}
  }

  return { send, evaluate, cleanup };
}

async function waitForSelectorCount(
  evaluate,
  selector,
  minCount = 10,
  timeoutMs = 8_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await evaluate(
      `document.querySelectorAll(${JSON.stringify(selector)}).length`,
    );
    if (count >= minCount) {
      return count;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(
    `Timed out waiting for at least ${minCount} elements matching ${selector}`,
  );
}

describe("Scoped CSS containment for infinite feed and virtualized cards", () => {
  let serverInfo;
  let chrome;

  before(async () => {
    serverInfo = await startStaticServer(REPO_ROOT);
    chrome = await launchHeadlessChrome();
    await chrome.send("Page.enable");
    await chrome.send("Runtime.enable");
    await chrome.send("Performance.enable");
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const origSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = (fn, delay, ...args) =>
          origSetTimeout(
            fn,
            typeof delay === "number" && delay >= 900 ? 15 : delay,
            ...args,
          );
      })();`,
    });
  });

  after(async () => {
    if (chrome) {
      await chrome.cleanup();
    }
    if (serverInfo?.server) {
      serverInfo.server.closeAllConnections?.();
      serverInfo.server.close();
    }
  });

  it("applies contain: layout style to .card and content-visibility: auto with 283.4375px box height on #list .card", async () => {
    await chrome.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    for (const pagePath of NON_VIRTUALIZED_PAGES) {
      await chrome.send("Page.navigate", {
        url: `${serverInfo.baseUrl}${pagePath}`,
      });
      await waitForSelectorCount(chrome.evaluate, "#list .card", 10);

      // Append two additional offscreen pages without scrolling them into view
      const metrics = await chrome.evaluate(`(async () => {
        const list = document.getElementById("list");
        const template = document.getElementById("card_template");
        const fragment = new DocumentFragment();
        for (let i = 10; i < 30; i++) {
          const el = template.content.cloneNode(true).firstElementChild;
          el.querySelector(".card__title").textContent =
            "[Entry " + i + "] Fundamentals of Frontend System Design";
          el.querySelector(".card__body__content").textContent =
            "Learning to use Intersection Observer";
          fragment.appendChild(el);
        }
        list.appendChild(fragment);
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );

        const onscreenCard = list.children[0];
        const offscreenCard = list.children[25];
        const onscreenStyle = getComputedStyle(onscreenCard);
        const offscreenStyle = getComputedStyle(offscreenCard);

        return {
          onscreenContain: onscreenStyle.contain,
          offscreenContain: offscreenStyle.contain,
          onscreenContentVisibility: onscreenStyle.contentVisibility,
          offscreenContentVisibility: offscreenStyle.contentVisibility,
          onscreenHeight: onscreenCard.getBoundingClientRect().height,
          offscreenHeight: offscreenCard.getBoundingClientRect().height,
        };
      })()`);

      assert.equal(
        metrics.onscreenContain,
        "layout style",
        `Expected .card contain: layout style in ${pagePath}`,
      );
      assert.equal(metrics.offscreenContain, "layout style");
      assert.equal(metrics.onscreenContentVisibility, "auto");
      assert.equal(metrics.offscreenContentVisibility, "auto");
      assert.equal(metrics.onscreenHeight, 283.4375);
      assert.equal(
        metrics.offscreenHeight,
        283.4375,
        `Expected unrendered offscreen #list .card to reserve 283.4375px box height in ${pagePath}`,
      );
    }
  });

  it("applies contain: layout style and keeps content-visibility: visible with identical offscreen/onscreen multi-line heights in #virtual-list", async () => {
    await chrome.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    for (const pagePath of VIRTUALIZED_PAGES) {
      await chrome.send("Page.navigate", {
        url: `${serverInfo.baseUrl}${pagePath}`,
      });
      await waitForSelectorCount(chrome.evaluate, "#virtual-list .card", 10);

      const styleCheck = await chrome.evaluate(`(() => {
        const cards = Array.from(
          document.querySelectorAll("#virtual-list .card"),
        );
        return cards.map((card) => {
          const cs = getComputedStyle(card);
          return {
            contain: cs.contain,
            contentVisibility: cs.contentVisibility,
          };
        });
      })()`);

      for (const item of styleCheck) {
        assert.equal(
          item.contain,
          "layout style",
          `Expected .card contain: layout style in ${pagePath}`,
        );
        assert.equal(
          item.contentVisibility,
          "visible",
          `Expected #virtual-list .card content-visibility: visible in ${pagePath}`,
        );
      }
    }

    // Verify 20-line multi-line cards report identical onscreen and offscreen heights (483.4375px) in 5-6
    const multiLineHeights = await chrome.evaluate(`(async () => {
      const cards = document.querySelectorAll("#virtual-list .card");
      const text = Array.from({ length: 20 }, (_, i) => "Line " + (i + 1)).join(
        "\\n",
      );
      const onscreenCard = cards[0];
      const offscreenCard = cards[9];

      for (const card of [onscreenCard, offscreenCard]) {
        const content = card.querySelector(".card__body__content");
        content.style.whiteSpace = "pre-line";
        content.textContent = text;
      }

      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );

      const onscreenRect = onscreenCard.getBoundingClientRect();
      const offscreenRect = offscreenCard.getBoundingClientRect();
      return {
        onscreenTop: onscreenRect.top,
        onscreenHeight: onscreenRect.height,
        offscreenTop: offscreenRect.top,
        offscreenHeight: offscreenRect.height,
      };
    })()`);

    assert.ok(
      multiLineHeights.onscreenTop < 800,
      "Expected first virtualized card to be onscreen",
    );
    assert.ok(
      multiLineHeights.offscreenTop > 2000,
      "Expected tenth virtualized card to be far offscreen below viewport",
    );
    assert.equal(multiLineHeights.onscreenHeight, 483.4375);
    assert.equal(
      multiLineHeights.offscreenHeight,
      multiLineHeights.onscreenHeight,
      "Expected offscreen #virtual-list .card height to match onscreen multi-line height identically",
    );
  });

  it("preserves unclipped outer box-shadow pixels 6px below and beside .card borders", async () => {
    await chrome.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await chrome.send("Page.navigate", {
      url: `${serverInfo.baseUrl}/2-intersection-observer/end/index.html`,
    });
    await waitForSelectorCount(chrome.evaluate, "#list .card", 10);
    await chrome.evaluate(
      `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`,
    );

    const screenshot = await chrome.send("Page.captureScreenshot", {
      format: "png",
    });

    const shadowPixels = await chrome.evaluate(`(async () => {
      const img = new Image();
      img.src = "data:image/png;base64,${screenshot.data}";
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);

      const rect = document
        .querySelector("#list .card")
        .getBoundingClientRect();
      const midX = Math.round(rect.left + rect.width / 2);
      const midY = Math.round(rect.top + rect.height / 2);
      const belowY = Math.round(rect.bottom) + 6;
      const leftX = Math.round(rect.left) - 6;
      const rightX = Math.round(rect.right) - 1 + 6;

      return {
        below: Array.from(ctx.getImageData(midX, belowY, 1, 1).data),
        left: Array.from(ctx.getImageData(leftX, midY, 1, 1).data),
        right: Array.from(ctx.getImageData(rightX, midY, 1, 1).data),
      };
    })()`);

    assert.deepEqual(
      shadowPixels.below,
      [202, 202, 202, 255],
      "Expected pixel 6px below .card border to match rgba(202, 202, 202, 255)",
    );
    assert.deepEqual(
      shadowPixels.left,
      [239, 239, 239, 255],
      "Expected pixel 6px left of .card border to match rgba(239, 239, 239, 255)",
    );
    assert.deepEqual(
      shadowPixels.right,
      [239, 239, 239, 255],
      "Expected pixel 6px right of .card border to match rgba(239, 239, 239, 255)",
    );
  });

  it("keeps active LayoutObjects below 800 after appending 500 cards into #list", async (t) => {
    const isolatedChrome = await launchHeadlessChrome();
    t.after(async () => {
      await isolatedChrome.cleanup();
    });

    await isolatedChrome.send("Page.enable");
    await isolatedChrome.send("Runtime.enable");
    await isolatedChrome.send("Performance.enable");
    await isolatedChrome.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const origSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = (fn, delay, ...args) =>
          origSetTimeout(
            fn,
            typeof delay === "number" && delay >= 900 ? 15 : delay,
            ...args,
          );
      })();`,
    });
    await isolatedChrome.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await isolatedChrome.send("Page.navigate", {
      url: `${serverInfo.baseUrl}/2-intersection-observer/end/index.html`,
    });
    await waitForSelectorCount(isolatedChrome.evaluate, "#list .card", 10);

    const totalCards = await isolatedChrome.evaluate(`(async () => {
      const list = document.getElementById("list");
      const template = document.getElementById("card_template");
      for (let page = 0; page < 50; page++) {
        const fragment = new DocumentFragment();
        for (let i = 0; i < 10; i++) {
          const idx = list.children.length + i;
          const el = template.content.cloneNode(true).firstElementChild;
          el.querySelector(".card__title").textContent =
            "[Entry " + idx + "] Fundamentals of Frontend System Design";
          el.querySelector(".card__body__content").textContent =
            "Learning to use Intersection Observer";
          fragment.appendChild(el);
        }
        list.appendChild(fragment);
        document.body.offsetHeight;
      }
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)),
      );
      return list.children.length;
    })()`);

    assert.equal(totalCards, 510);

    await isolatedChrome.send("HeapProfiler.collectGarbage");
    const { metrics } = await isolatedChrome.send("Performance.getMetrics");
    const layoutObjects = metrics.find(
      (metric) => metric.name === "LayoutObjects",
    )?.value;
    assert.ok(
      typeof layoutObjects === "number" && layoutObjects < 800,
      `Expected active LayoutObjects < 800 at 500 appended cards, got ${layoutObjects}`,
    );
  });
});
