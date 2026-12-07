import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
};

const EXERCISES = [
  {
    name: "5-4-2-elements-pool-and-recycling-rendering/end",
    urlPath:
      "/5-virtualisation/5-4-2-elements-pool-and-recycling-rendering/end/index.html",
  },
  {
    name: "5-5-top-observer/end",
    urlPath: "/5-virtualisation/5-5-top-observer/end/index.html",
  },
  {
    name: "5-6-scroll-preservation/end",
    urlPath: "/5-virtualisation/5-6-scroll-preservation/end/index.html",
  },
];

const SECTION_2_3_5_ROUTES = [
  {
    name: "2-intersection-observer/begin",
    urlPath: "/2-intersection-observer/begin/index.html",
    minCards: 0,
    minSentinels: 1,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "2-intersection-observer/end",
    urlPath: "/2-intersection-observer/end/index.html",
    minCards: 10,
    minSentinels: 1,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "3-mutation-observer/begin",
    urlPath: "/3-mutation-observer/begin/index.html",
    minCards: 10,
    minSentinels: 1,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "3-mutation-observer/end",
    urlPath: "/3-mutation-observer/end/index.html",
    minCards: 10,
    minSentinels: 1,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-1-skeleton/begin",
    urlPath: "/5-virtualisation/5-1-skeleton/begin/index.html",
    minCards: 0,
    minSentinels: 0,
    hasContainer: false,
    gutterMode: "unstyled",
  },
  {
    name: "5-1-skeleton/end",
    urlPath: "/5-virtualisation/5-1-skeleton/end/index.html",
    minCards: 0,
    minSentinels: 2,
    gutterMode: "unstyled",
  },
  {
    name: "5-2-observer-handling/begin",
    urlPath: "/5-virtualisation/5-2-observer-handling/begin/index.html",
    minCards: 0,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-2-observer-handling/end",
    urlPath: "/5-virtualisation/5-2-observer-handling/end/index.html",
    minCards: 0,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-3-property-model-and-loading/begin",
    urlPath:
      "/5-virtualisation/5-3-property-model-and-loading/begin/index.html",
    minCards: 0,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-3-property-model-and-loading/end",
    urlPath: "/5-virtualisation/5-3-property-model-and-loading/end/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "container-padded",
  },
  {
    name: "5-4-elements-pool-and-recycling/begin",
    urlPath:
      "/5-virtualisation/5-4-elements-pool-and-recycling/begin/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "container-padded",
  },
  {
    name: "5-4-elements-pool-and-recycling/end",
    urlPath: "/5-virtualisation/5-4-elements-pool-and-recycling/end/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "unstyled",
  },
  {
    name: "5-4-1-elements-pool-and-recycling-preparation/begin",
    urlPath:
      "/5-virtualisation/5-4-1-elements-pool-and-recycling-preparation/begin/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "container-padded",
  },
  {
    name: "5-4-1-elements-pool-and-recycling-preparation/end",
    urlPath:
      "/5-virtualisation/5-4-1-elements-pool-and-recycling-preparation/end/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "container-padded",
  },
  {
    name: "5-4-2-elements-pool-and-recycling-rendering/begin",
    urlPath:
      "/5-virtualisation/5-4-2-elements-pool-and-recycling-rendering/begin/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-4-2-elements-pool-and-recycling-rendering/end",
    urlPath:
      "/5-virtualisation/5-4-2-elements-pool-and-recycling-rendering/end/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-5-top-observer/begin",
    urlPath: "/5-virtualisation/5-5-top-observer/begin/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-5-top-observer/end",
    urlPath: "/5-virtualisation/5-5-top-observer/end/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-6-scroll-preservation/begin",
    urlPath: "/5-virtualisation/5-6-scroll-preservation/begin/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
  {
    name: "5-6-scroll-preservation/end",
    urlPath: "/5-virtualisation/5-6-scroll-preservation/end/index.html",
    minCards: 10,
    minSentinels: 2,
    gutterMode: "symmetric-2rem",
  },
];

const SECTION_4_GRID_ROUTES = [
  {
    name: "4-resize-observer/begin",
    urlPath: "/4-resize-observer/begin/index.html",
  },
  {
    name: "4-resize-observer/end",
    urlPath: "/4-resize-observer/end/index.html",
  },
];

const SECTION_1_DOM_ROUTES = [
  {
    name: "1-dom/begin",
    urlPath: "/1-dom/begin/index.html",
    minCards: 0,
  },
  {
    name: "1-dom/end",
    urlPath: "/1-dom/end/index.html",
    minCards: 1,
  },
];

const VIEWPORTS = [
  { label: "desktop (1280x800)", width: 1280, height: 800, mobile: false },
  { label: "wide desktop (1432x900)", width: 1432, height: 900, mobile: false },
  { label: "mobile (390x844)", width: 390, height: 844, mobile: false },
  { label: "narrow mobile (375x812)", width: 375, height: 812, mobile: false },
];

const AUDIT_VIEWPORTS = VIEWPORTS.filter((v) =>
  [1280, 390, 375].includes(v.width),
);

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
    path.join(os.tmpdir(), "virtual-list-css-test-"),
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
    rmSync(userDataDir, { recursive: true, force: true });
  }

  return { send, evaluate, cleanup };
}

async function waitForCards(evaluate, minCount = 10, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const count = await evaluate(`document.querySelectorAll('.card').length`);
    if (count >= minCount) {
      return count;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for at least ${minCount} .card elements`);
}

async function navigateAndSettle(
  chrome,
  baseUrl,
  urlPath,
  { minCards = 0, minSentinels = 0, minBoxes = 0, timeoutMs = 8_000 } = {},
) {
  await chrome.send("Page.navigate", { url: `${baseUrl}${urlPath}` });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await chrome.evaluate(`(() => {
      if (window.location.pathname !== ${JSON.stringify(urlPath)}) return false;
      if (document.readyState !== 'complete') return false;
      const cards = document.querySelectorAll('.card').length;
      const sentinels = ['top-observer', 'bottom-observer']
        .filter((id) => document.getElementById(id) !== null).length;
      const boxes = document.querySelectorAll('.box').length;
      return cards >= ${minCards} && sentinels >= ${minSentinels} && boxes >= ${minBoxes};
    })()`);
    if (ready) {
      await chrome.evaluate(
        `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
      );
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out settling navigation for ${urlPath}`);
}

async function measureLayout(evaluate) {
  return evaluate(`(() => {
        const container = document.getElementById('container');
        const list = document.getElementById('virtual-list') ?? document.getElementById('list');
        const cards = Array.from(document.querySelectorAll('.card'));
        const sentinels = ['top-observer', 'bottom-observer']
            .map((id) => document.getElementById(id))
            .filter(Boolean);
        const boxes = Array.from(document.querySelectorAll('.box'));
        const containerRect = container ? container.getBoundingClientRect() : null;
        const containerStyle = container ? getComputedStyle(container) : null;
        const listRect = list ? list.getBoundingClientRect() : null;
        const listStyle = list ? getComputedStyle(list) : null;
        const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize);

        return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            rootFontSize,
            container: containerRect
                ? {
                      left: containerRect.left,
                      right: containerRect.right,
                      top: containerRect.top,
                      bottom: containerRect.bottom,
                      width: containerRect.width,
                      height: containerRect.height,
                      paddingLeft: containerStyle.paddingLeft,
                      paddingRight: containerStyle.paddingRight,
                      rowGap: containerStyle.rowGap,
                      columnGap: containerStyle.columnGap,
                  }
                : null,
            list: listRect
                ? {
                      left: listRect.left,
                      right: listRect.right,
                      width: listRect.width,
                      rowGap: listStyle.rowGap,
                  }
                : null,
            sentinels: sentinels.map((sentinel) => {
                const rect = sentinel.getBoundingClientRect();
                const style = getComputedStyle(sentinel);
                return {
                    id: sentinel.id,
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                    bottom: rect.bottom,
                    width: rect.width,
                    marginTop: style.marginTop,
                    marginRight: style.marginRight,
                    marginBottom: style.marginBottom,
                    marginLeft: style.marginLeft,
                };
            }),
            cards: cards.map((card, index) => {
                const rect = card.getBoundingClientRect();
                const style = getComputedStyle(card);
                return {
                    index,
                    left: rect.left,
                    right: rect.right,
                    width: rect.width,
                    top: rect.top,
                    bottom: rect.bottom,
                    dataY: card.getAttribute('data-y'),
                    position: style.position,
                    marginTop: style.marginTop,
                    marginRight: style.marginRight,
                    marginBottom: style.marginBottom,
                    marginLeft: style.marginLeft,
                };
            }),
            boxes: boxes.map((box, index) => {
                const rect = box.getBoundingClientRect();
                const style = getComputedStyle(box);
                return {
                    index,
                    label: box.textContent.trim(),
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                    bottom: rect.bottom,
                    width: rect.width,
                    height: rect.height,
                    marginTop: style.marginTop,
                    marginRight: style.marginRight,
                    marginBottom: style.marginBottom,
                    marginLeft: style.marginLeft,
                };
            }),
        };
    })()`);
}

describe("Virtual list .card inset offsets and dynamic width calculation", () => {
  let serverInfo;
  let chrome;

  before(async () => {
    serverInfo = await startStaticServer(REPO_ROOT);
    chrome = await launchHeadlessChrome();
    await chrome.send("Page.enable");
    await chrome.send("Runtime.enable");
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

  for (const exercise of EXERCISES) {
    it(`keeps .card within #container with symmetric 2rem gutters across viewports in ${exercise.name}`, async () => {
      await chrome.send("Emulation.setDeviceMetricsOverride", {
        width: VIEWPORTS[0].width,
        height: VIEWPORTS[0].height,
        deviceScaleFactor: 1,
        mobile: VIEWPORTS[0].mobile,
      });

      await navigateAndSettle(chrome, serverInfo.baseUrl, exercise.urlPath, {
        minCards: 10,
        minSentinels: 2,
      });

      for (const viewport of VIEWPORTS) {
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: 1,
          mobile: viewport.mobile,
        });

        const layout = await measureLayout(chrome.evaluate);
        const expectedInset = 2 * layout.rootFontSize; // 2rem = 32px
        assert.equal(
          layout.cards.length >= 10,
          true,
          `Expected rendered cards in ${exercise.name}`,
        );
        assert.ok(
          layout.scrollWidth <= layout.innerWidth,
          `Expected no horizontal document overflow on ${viewport.label} in ${exercise.name} (scrollWidth=${layout.scrollWidth}, innerWidth=${layout.innerWidth})`,
        );

        for (const sentinel of layout.sentinels) {
          const leftGutter = sentinel.left - layout.container.left;
          const rightGutter = layout.container.right - sentinel.right;
          assert.ok(
            sentinel.left >= layout.container.left - 0.5 &&
              sentinel.right <= layout.container.right + 0.5,
            `Sentinel #${sentinel.id} (${sentinel.left}..${sentinel.right}) exceeded #container (${layout.container.left}..${layout.container.right}) on ${viewport.label}`,
          );
          assert.ok(
            Math.abs(leftGutter - expectedInset) < 0.5,
            `Expected 32px left sentinel gutter for #${sentinel.id} on ${viewport.label}, got ${leftGutter}`,
          );
          assert.ok(
            Math.abs(rightGutter - expectedInset) < 0.5,
            `Expected 32px right sentinel gutter for #${sentinel.id} on ${viewport.label}, got ${rightGutter}`,
          );
        }

        for (const card of layout.cards) {
          const leftGutter = card.left - layout.container.left;
          const rightGutter = layout.container.right - card.right;
          const expectedWidth = layout.list.width - 2 * expectedInset;

          assert.equal(card.position, "absolute");
          assert.equal(card.marginTop, "0px");
          assert.equal(card.marginRight, "0px");
          assert.equal(card.marginBottom, "0px");
          assert.equal(card.marginLeft, "0px");
          assert.ok(
            card.right <= layout.container.right,
            `Card ${card.index} right edge (${card.right}) exceeded container right edge (${layout.container.right}) on ${viewport.label}`,
          );
          assert.ok(
            Math.abs(leftGutter - expectedInset) < 0.5,
            `Expected 32px left gutter on ${viewport.label}, got ${leftGutter}`,
          );
          assert.ok(
            Math.abs(rightGutter - expectedInset) < 0.5,
            `Expected 32px right gutter on ${viewport.label}, got ${rightGutter}`,
          );
          assert.ok(
            Math.abs(card.width - expectedWidth) < 0.5,
            `Expected card width ${expectedWidth} on ${viewport.label}, got ${card.width}`,
          );
        }
      }
    });
  }

  it("preserves container boundaries during scroll recycling and when horizontal padding is applied", async () => {
    await chrome.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await navigateAndSettle(
      chrome,
      serverInfo.baseUrl,
      "/5-virtualisation/5-6-scroll-preservation/end/index.html",
      { minCards: 10, minSentinels: 2 },
    );
    await waitForCards(chrome.evaluate, 10);

    // Scroll to bottom-observer twice to populate pool (20 cards) and trigger recycling
    for (let step = 0; step < 2; step++) {
      const prevTitles = await chrome.evaluate(
        `Array.from(document.querySelectorAll('#virtual-list .card h3')).map(h => h.textContent).join('|')`,
      );
      await chrome.evaluate(
        `document.getElementById('bottom-observer').scrollIntoView()`,
      );
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const nextTitles = await chrome.evaluate(
          `Array.from(document.querySelectorAll('#virtual-list .card h3')).map(h => h.textContent).join('|')`,
        );
        if (nextTitles !== prevTitles) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }

    const recycledLayout = await measureLayout(chrome.evaluate);
    assert.equal(
      recycledLayout.cards.length,
      20,
      "Pool should reach poolLimit (20 cards)",
    );
    for (const card of recycledLayout.cards) {
      assert.ok(card.right <= recycledLayout.container.right);
      assert.ok(Math.abs(card.left - recycledLayout.container.left - 32) < 0.5);
      assert.ok(
        Math.abs(recycledLayout.container.right - card.right - 32) < 0.5,
      );
    }

    // Apply horizontal padding to parent containers and verify cards stay within padded containing block
    await chrome.evaluate(`(() => {
            document.getElementById('container').style.padding = '0 24px';
            document.getElementById('virtual-list').style.padding = '0 16px';
        })()`);

    const paddedLayout = await measureLayout(chrome.evaluate);
    assert.ok(
      paddedLayout.scrollWidth <= paddedLayout.innerWidth,
      "Expected no horizontal scrollbar with padded container",
    );
    for (const card of paddedLayout.cards) {
      assert.ok(
        card.left >= paddedLayout.list.left + 31.5 &&
          card.right <= paddedLayout.list.right - 31.5,
        `Card ${card.index} should stay inset 2rem inside padded #virtual-list`,
      );
      assert.ok(
        card.right <= paddedLayout.container.right,
        `Card ${card.index} must not exceed padded #container right boundary`,
      );
    }
  });

  for (const route of SECTION_2_3_5_ROUTES) {
    it(`eliminates sentinel, .card, and document overflow across desktop and mobile viewports in ${route.name}`, async () => {
      await chrome.send("Emulation.setDeviceMetricsOverride", {
        width: AUDIT_VIEWPORTS[0].width,
        height: AUDIT_VIEWPORTS[0].height,
        deviceScaleFactor: 1,
        mobile: AUDIT_VIEWPORTS[0].mobile,
      });

      await navigateAndSettle(chrome, serverInfo.baseUrl, route.urlPath, {
        minCards: route.minCards,
        minSentinels: route.minSentinels,
      });

      for (const viewport of AUDIT_VIEWPORTS) {
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: 1,
          mobile: viewport.mobile,
        });

        const layout = await measureLayout(chrome.evaluate);
        const expectedInset = 2 * layout.rootFontSize;

        assert.ok(
          layout.scrollWidth <= layout.innerWidth,
          `Expected scrollWidth <= innerWidth on ${viewport.label} in ${route.name} (scrollWidth=${layout.scrollWidth}, innerWidth=${layout.innerWidth})`,
        );

        if (route.hasContainer === false) {
          continue;
        }

        assert.ok(
          layout.container !== null,
          `Expected #container in ${route.name}`,
        );
        assert.ok(
          layout.sentinels.length >= route.minSentinels,
          `Expected at least ${route.minSentinels} sentinel(s) in ${route.name}`,
        );
        assert.ok(
          layout.cards.length >= route.minCards,
          `Expected at least ${route.minCards} card(s) in ${route.name}`,
        );

        if (route.gutterMode === "container-padded") {
          assert.equal(layout.container.paddingLeft, `${expectedInset}px`);
          assert.equal(layout.container.paddingRight, `${expectedInset}px`);
          assert.equal(layout.container.rowGap, `${expectedInset}px`);
          assert.equal(layout.list.rowGap, `${expectedInset}px`);
        }

        for (const sentinel of layout.sentinels) {
          assert.ok(
            sentinel.left >= layout.container.left - 0.5 &&
              sentinel.right <= layout.container.right + 0.5,
            `Sentinel #${sentinel.id} (${sentinel.left}..${sentinel.right}) overflowed #container (${layout.container.left}..${layout.container.right}) on ${viewport.label} in ${route.name}`,
          );
          if (route.gutterMode !== "unstyled") {
            const leftGutter = sentinel.left - layout.container.left;
            const rightGutter = layout.container.right - sentinel.right;
            assert.ok(
              Math.abs(leftGutter - expectedInset) < 0.5 &&
                Math.abs(rightGutter - expectedInset) < 0.5,
              `Expected symmetric ${expectedInset}px inline gutters on #${sentinel.id} in ${route.name} on ${viewport.label}, got left=${leftGutter}, right=${rightGutter}`,
            );
          }
          if (route.gutterMode === "container-padded") {
            assert.equal(sentinel.marginLeft, "0px");
            assert.equal(sentinel.marginRight, "0px");
          }
        }

        for (let i = 0; i < layout.cards.length; i++) {
          const card = layout.cards[i];
          assert.ok(
            card.left >= layout.container.left - 0.5 &&
              card.right <= layout.container.right + 0.5,
            `Card ${card.index} (${card.left}..${card.right}) overflowed #container (${layout.container.left}..${layout.container.right}) on ${viewport.label} in ${route.name}`,
          );
          if (route.gutterMode !== "unstyled") {
            const leftGutter = card.left - layout.container.left;
            const rightGutter = layout.container.right - card.right;
            assert.ok(
              Math.abs(leftGutter - expectedInset) < 0.5 &&
                Math.abs(rightGutter - expectedInset) < 0.5,
              `Expected symmetric ${expectedInset}px inline gutters on card ${card.index} in ${route.name} on ${viewport.label}, got left=${leftGutter}, right=${rightGutter}`,
            );
          }
          if (route.gutterMode === "container-padded") {
            assert.equal(card.marginTop, "0px");
            assert.equal(card.marginRight, "0px");
            assert.equal(card.marginBottom, "0px");
            assert.equal(card.marginLeft, "0px");
            if (i > 0) {
              const verticalGap = card.top - layout.cards[i - 1].bottom;
              assert.ok(
                Math.abs(verticalGap - expectedInset) < 0.5,
                `Expected ${expectedInset}px vertical gap between cards ${i - 1} and ${i} in ${route.name}, got ${verticalGap}`,
              );
            }
          }
        }
      }
    });
  }

  for (const route of SECTION_4_GRID_ROUTES) {
    it(`renders four non-overlapping .box grid tracks inside #container with 1rem mobile gutters in ${route.name}`, async () => {
      await chrome.send("Emulation.setDeviceMetricsOverride", {
        width: AUDIT_VIEWPORTS[0].width,
        height: AUDIT_VIEWPORTS[0].height,
        deviceScaleFactor: 1,
        mobile: AUDIT_VIEWPORTS[0].mobile,
      });

      await navigateAndSettle(chrome, serverInfo.baseUrl, route.urlPath, {
        minBoxes: 4,
      });

      for (const viewport of AUDIT_VIEWPORTS) {
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: 1,
          mobile: viewport.mobile,
        });

        const layout = await measureLayout(chrome.evaluate);
        const expectedGap = 2 * layout.rootFontSize; // 2rem = 32px
        const expectedMobileOuterGutter = layout.rootFontSize; // 1rem = 16px

        assert.ok(
          layout.scrollWidth <= layout.innerWidth,
          `Expected scrollWidth <= innerWidth on ${viewport.label} in ${route.name} (scrollWidth=${layout.scrollWidth}, innerWidth=${layout.innerWidth})`,
        );
        assert.equal(
          layout.boxes.length,
          4,
          `Expected 4 .box items in ${route.name}`,
        );

        for (const box of layout.boxes) {
          assert.equal(box.marginTop, "0px");
          assert.equal(box.marginRight, "0px");
          assert.equal(box.marginBottom, "0px");
          assert.equal(box.marginLeft, "0px");
          assert.ok(
            box.left >= layout.container.left - 0.5 &&
              box.right <= layout.container.right + 0.5,
            `Box ${box.label} (${box.left}..${box.right}) overflowed #container (${layout.container.left}..${layout.container.right}) on ${viewport.label} in ${route.name}`,
          );
        }

        const [boxA, boxB, boxC, boxD] = layout.boxes;
        assert.ok(
          Math.abs(boxB.left - boxA.right - expectedGap) < 0.5,
          `Expected ${expectedGap}px column gap between Box A and Box B on ${viewport.label} in ${route.name}, got ${boxB.left - boxA.right}`,
        );
        assert.ok(
          Math.abs(boxD.left - boxC.right - expectedGap) < 0.5,
          `Expected ${expectedGap}px column gap between Box C and Box D on ${viewport.label} in ${route.name}, got ${boxD.left - boxC.right}`,
        );
        assert.ok(
          Math.abs(boxC.top - boxA.bottom - expectedGap) < 0.5,
          `Expected ${expectedGap}px row gap between Box A and Box C on ${viewport.label} in ${route.name}, got ${boxC.top - boxA.bottom}`,
        );
        assert.ok(
          Math.abs(boxD.top - boxB.bottom - expectedGap) < 0.5,
          `Expected ${expectedGap}px row gap between Box B and Box D on ${viewport.label} in ${route.name}, got ${boxD.top - boxB.bottom}`,
        );

        if (viewport.width === 1280) {
          assert.ok(
            Math.abs(layout.container.width - 600) < 0.5,
            `Expected 600px #container width on desktop in ${route.name}, got ${layout.container.width}`,
          );
          for (const box of layout.boxes) {
            assert.ok(
              box.width >= 150,
              `Expected initial .box width >= 150px on desktop in ${route.name}, got ${box.width}`,
            );
          }
        } else {
          const leftOuterGutter = layout.container.left;
          const rightOuterGutter = layout.innerWidth - layout.container.right;
          assert.ok(
            Math.abs(leftOuterGutter - expectedMobileOuterGutter) < 0.5 &&
              Math.abs(rightOuterGutter - expectedMobileOuterGutter) < 0.5,
            `Expected symmetric 1rem (${expectedMobileOuterGutter}px) outer mobile gutters on ${viewport.label} in ${route.name}, got left=${leftOuterGutter}, right=${rightOuterGutter}`,
          );
        }
      }
    });
  }

  for (const route of SECTION_1_DOM_ROUTES) {
    it(`preserves container and document boundaries in ${route.name}`, async () => {
      await navigateAndSettle(chrome, serverInfo.baseUrl, route.urlPath, {
        minCards: route.minCards,
      });

      for (const viewport of AUDIT_VIEWPORTS) {
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: 1,
          mobile: viewport.mobile,
        });

        const layout = await measureLayout(chrome.evaluate);
        assert.ok(
          layout.scrollWidth <= layout.innerWidth,
          `Expected scrollWidth <= innerWidth on ${viewport.label} in ${route.name}`,
        );
        for (const card of layout.cards) {
          assert.ok(
            card.left >= layout.container.left - 0.5 &&
              card.right <= layout.container.right + 0.5,
            `Card ${card.index} overflowed #container on ${viewport.label} in ${route.name}`,
          );
        }
      }
    });
  }
});
