import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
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

function collectCssFiles(dir, results = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== ".git") {
        collectCssFiles(path.join(dir, entry.name), results);
      }
    } else if (entry.isFile() && entry.name.endsWith(".css")) {
      results.push(path.join(dir, entry.name));
    }
  }
  return results;
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  return candidates.find((c) => existsSync(c)) ?? null;
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      const urlPath = new URL(req.url, "http://127.0.0.1").pathname;
      const resolvedPath = path.resolve(rootDir, `.${urlPath}`);
      if (!resolvedPath.startsWith(rootDir) || !existsSync(resolvedPath)) {
        requests.push({ urlPath, status: 404 });
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(resolvedPath);
      requests.push({ urlPath, status: 200 });
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
      });
      res.end(readFileSync(resolvedPath));
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, requests });
    });
  });
}

async function launchHeadlessChrome(chromeBin) {
  const userDataDir = mkdtempSync(
    path.join(os.tmpdir(), "shared-styles-css-test-"),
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
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for DevTools: ${stderr}`)),
      10_000,
    );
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
      reject(new Error(`Chrome exited with code ${code}: ${stderr}`));
    });
  });

  const targets = await (
    await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  ).json();
  const pageTarget = targets.find((target) => target.type === "page");
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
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
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ??
          res.exceptionDetails.text,
      );
    }
    return res.result.value;
  }

  async function waitFor(expr, timeout = 8000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(`Boolean(${expr})`)) {
        return;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Timed out waiting for: ${expr}`);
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

  return { send, evaluate, waitFor, cleanup };
}

describe("Shared card stylesheet tokens, deduplication, container queries, and dark mode", () => {
  it("keeps .card__body, .card__body__image, and .card__body__content exclusively in styles/index.css", () => {
    const cssFiles = collectCssFiles(REPO_ROOT).sort();
    const sharedPath = path.join(REPO_ROOT, "styles/index.css");

    for (const filePath of cssFiles) {
      if (filePath === sharedPath) {
        continue;
      }
      const content = readFileSync(filePath, "utf8");
      const relPath = path.relative(REPO_ROOT, filePath);
      assert.doesNotMatch(
        content,
        /\.card__body\b/,
        `Duplicate .card__body selector found in ${relPath}`,
      );
      assert.doesNotMatch(
        content,
        /\.card__body__image\b/,
        `Duplicate .card__body__image selector found in ${relPath}`,
      );
      assert.doesNotMatch(
        content,
        /\.card__body__content\b/,
        `Duplicate .card__body__content selector found in ${relPath}`,
      );
    }
  });

  it("uses standard gap: 2rem in 4-resize-observer/end/index.html", () => {
    const html = readFileSync(
      path.join(REPO_ROOT, "4-resize-observer/end/index.html"),
      "utf8",
    );
    assert.match(html, /\bgap:\s*2rem;/);
    assert.doesNotMatch(html, /\bgrid-row-gap\b/);
    assert.doesNotMatch(html, /\bgrid-column-gap\b/);
  });

  describe("Browser verification", () => {
    const chromeBin = findChromeBinary();
    let serverInfo;
    let chrome;

    before(async () => {
      if (!chromeBin) {
        return;
      }
      serverInfo = await startStaticServer(REPO_ROOT);
      chrome = await launchHeadlessChrome(chromeBin);
      await chrome.send("Page.enable");
      await chrome.send("Runtime.enable");
      await chrome.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const orig = window.setTimeout.bind(window);
          window.setTimeout = (fn, delay, ...args) =>
            orig(fn, typeof delay === "number" && delay >= 900 ? 15 : delay, ...args);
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

    it("loads 5-4-elements-pool-and-recycling/end/index.html with zero HTTP 404 responses", async (t) => {
      if (!chromeBin) {
        t.skip("No Chrome/Chromium binary found");
        return;
      }
      serverInfo.requests.length = 0;
      await chrome.send("Page.navigate", {
        url: `${serverInfo.baseUrl}/5-virtualisation/5-4-elements-pool-and-recycling/end/index.html`,
      });
      await chrome.waitFor(`document.querySelectorAll('.card').length >= 10`);
      const css404s = serverInfo.requests.filter(
        (r) => r.status === 404 && r.urlPath.endsWith(".css"),
      );
      assert.deepEqual(css404s, [], "Expected zero 404 stylesheet requests");
    });

    it("applies 80% centered container width in 1-dom/end/index.html", async (t) => {
      if (!chromeBin) {
        t.skip("No Chrome/Chromium binary found");
        return;
      }
      await chrome.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await chrome.send("Page.navigate", {
        url: `${serverInfo.baseUrl}/1-dom/end/index.html`,
      });
      await chrome.waitFor(`document.querySelectorAll('.card').length === 1`);
      const metrics = await chrome.evaluate(`(() => {
        const bodyWidth = document.body.clientWidth;
        const container = document.getElementById('container');
        const rect = container.getBoundingClientRect();
        return {
          bodyWidth,
          containerWidth: rect.width,
          left: rect.left,
          rightGap: window.innerWidth - rect.right,
        };
      })()`);
      assert.ok(
        Math.abs(metrics.containerWidth - metrics.bodyWidth * 0.8) < 1,
        `Expected #container width (~${metrics.bodyWidth * 0.8}), got ${metrics.containerWidth}`,
      );
      assert.ok(
        Math.abs(metrics.left - metrics.rightGap) < 1,
        `Expected #container centered horizontally, left=${metrics.left}, rightGap=${metrics.rightGap}`,
      );
    });

    it("triggers @container (max-width: 420px) at 320x640 and 375x812 with zero overflow and preserves desktop row layout", async (t) => {
      if (!chromeBin) {
        t.skip("No Chrome/Chromium binary found");
        return;
      }
      await chrome.send("Page.navigate", {
        url: `${serverInfo.baseUrl}/5-virtualisation/5-6-scroll-preservation/end/index.html`,
      });
      await chrome.waitFor(
        `document.querySelectorAll('.card[data-y]').length >= 10`,
      );

      for (const vp of [
        { width: 320, height: 640 },
        { width: 375, height: 812 },
      ]) {
        await chrome.send("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await chrome.evaluate(
          `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`,
        );

        const mobile = await chrome.evaluate(`(() => {
          const card = document.querySelector('.card');
          const body = card.querySelector('.card__body');
          const image = card.querySelector('.card__body__image');
          const content = card.querySelector('.card__body__content');
          const cardRect = card.getBoundingClientRect();
          const bodyStyle = getComputedStyle(body);
          const imageRect = image.getBoundingClientRect();
          const contentRect = content.getBoundingClientRect();
          const cardStyle = getComputedStyle(card);
          const innerContentWidth =
            cardRect.width -
            parseFloat(cardStyle.borderLeftWidth) -
            parseFloat(cardStyle.borderRightWidth) -
            parseFloat(cardStyle.paddingLeft) -
            parseFloat(cardStyle.paddingRight);
          return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            flexDirection: bodyStyle.flexDirection,
            imageWidth: imageRect.width,
            imageHeight: imageRect.height,
            contentWidth: contentRect.width,
            innerContentWidth,
            contentRight: contentRect.right,
            cardRight: cardRect.right,
          };
        })()`);

        assert.ok(
          mobile.scrollWidth <= mobile.innerWidth,
          `Expected no horizontal overflow at ${vp.width}x${vp.height}, got scrollWidth=${mobile.scrollWidth} > innerWidth=${mobile.innerWidth}`,
        );
        assert.equal(mobile.flexDirection, "column");
        assert.equal(mobile.imageWidth, 72);
        assert.equal(mobile.imageHeight, 72);
        assert.ok(
          Math.abs(mobile.contentWidth - mobile.innerContentWidth) < 1,
          `Expected .card__body__content (${mobile.contentWidth}) to span full card content width (${mobile.innerContentWidth}) at ${vp.width}x${vp.height}`,
        );
        assert.ok(
          mobile.contentRight <= mobile.cardRight + 0.5,
          `Expected .card__body__content not to overflow .card at ${vp.width}x${vp.height}`,
        );
      }

      // Desktop layout (> 420px card inline size) preserves horizontal row layout and 128px avatar
      await chrome.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await chrome.evaluate(
        `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`,
      );
      const desktop = await chrome.evaluate(`(() => {
        const card = document.querySelector('.card');
        const bodyStyle = getComputedStyle(card.querySelector('.card__body'));
        const imageRect = card.querySelector('.card__body__image').getBoundingClientRect();
        return {
          flexDirection: bodyStyle.flexDirection,
          imageWidth: imageRect.width,
          imageHeight: imageRect.height,
        };
      })()`);
      assert.equal(desktop.flexDirection, "row");
      assert.equal(desktop.imageWidth, 128);
      assert.equal(desktop.imageHeight, 128);
    });

    it("resolves Canvas and CanvasText to dark system colors under prefers-color-scheme: dark", async (t) => {
      if (!chromeBin) {
        t.skip("No Chrome/Chromium binary found");
        return;
      }
      await chrome.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: "dark" }],
      });

      const pages = [
        "/1-dom/end/index.html",
        "/5-virtualisation/5-4-1-elements-pool-and-recycling-preparation/end/index.html",
        "/5-virtualisation/5-6-scroll-preservation/end/index.html",
      ];

      try {
        for (const pagePath of pages) {
          await chrome.send("Page.navigate", {
            url: `${serverInfo.baseUrl}${pagePath}`,
          });
          await chrome.waitFor(
            `document.querySelectorAll('.card').length >= 1`,
          );
          const colors = await chrome.evaluate(`(() => {
            const card = document.querySelector('.card');
            const style = getComputedStyle(card);
            return {
              bg: style.backgroundColor,
              color: style.color,
            };
          })()`);
          assert.notEqual(
            colors.bg,
            "rgb(255, 255, 255)",
            `Expected dark Canvas surface on ${pagePath}, got white`,
          );
          assert.notEqual(
            colors.bg,
            "rgba(0, 0, 0, 0)",
            `Expected opaque dark Canvas surface on ${pagePath}, got transparent`,
          );
          assert.notEqual(
            colors.color,
            "rgb(0, 0, 0)",
            `Expected light CanvasText on ${pagePath} in dark mode, got black`,
          );
        }
      } finally {
        await chrome.send("Emulation.setEmulatedMedia", { features: [] });
      }
    });

    it("synchronizes VirtualList stride when --card-gutter token is updated on :root", async (t) => {
      if (!chromeBin) {
        t.skip("No Chrome/Chromium binary found");
        return;
      }
      await chrome.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await chrome.send("Page.navigate", {
        url: `${serverInfo.baseUrl}/5-virtualisation/5-6-scroll-preservation/end/index.html`,
      });
      await chrome.waitFor(
        `document.querySelectorAll('.card[data-y]').length >= 10`,
      );
      await chrome.evaluate(
        `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`,
      );

      // Update --card-gutter to 3rem (48px) and trigger resize recalculation
      const gapAfterUpdate = await chrome.evaluate(`(async () => {
        document.documentElement.style.setProperty('--card-gutter', '3rem');
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
        const cards = [...document.querySelectorAll('.card[data-y]')];
        const r0 = cards[0].getBoundingClientRect();
        const r1 = cards[1].getBoundingClientRect();
        return r1.top - r0.bottom;
      })()`);
      assert.ok(
        Math.abs(gapAfterUpdate - 48) < 1,
        `Expected 48px vertical gap after setting --card-gutter: 3rem, got ${gapAfterUpdate}`,
      );
    });
  });
});
