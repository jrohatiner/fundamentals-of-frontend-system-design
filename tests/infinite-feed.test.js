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
import fs from "node:fs/promises";
import path from "node:path";
import { describe, test } from "node:test";
import {
  REPO_ROOT,
  launchHeadlessChrome,
  startStaticServer,
  waitForCondition,
} from "./helpers/cdp-harness.mjs";

function createDbRouteHandler({ delayMs, overrideCount } = {}) {
  return async (_req, res, reqUrl) => {
    if (reqUrl.pathname !== "/utils/db.js") return false;
    let src = await fs.readFile(path.join(REPO_ROOT, "utils", "db.js"), "utf8");
    if (delayMs !== undefined) {
      src = src.replace("}, 1000);", `}, ${Number(delayMs)});`);
    }
    const effective =
      overrideCount !== undefined ? Number(overrideCount) : "count";
    const body =
      src.replace("export function initMockDB", "function __origInitMockDB") +
      `\nwindow.__getPageCalls = [];\nwindow.__sentinelTextsAtFetchStart = [];\n` +
      `export function initMockDB(sample, count = 100, page = 10) {\n` +
      `  const db = __origInitMockDB(sample, ${effective}, page);\n` +
      `  return { getPage(p) {\n` +
      `    window.__getPageCalls.push(p);\n` +
      `    window.__sentinelTextsAtFetchStart.push(document.getElementById("bottom-observer")?.textContent.trim() ?? null);\n` +
      `    return db.getPage(p);\n  } };\n}\n`;
    res
      .writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      })
      .end(body);
    return true;
  };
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
        const serverInfo = await startStaticServer(REPO_ROOT, {
          onRequest: createDbRouteHandler({ delayMs: 150 }),
        });
        t.after(() => serverInfo.close());

        const chrome = await launchHeadlessChrome({
          windowSize: "1280,720",
          prefix: "infinite-feed-test-",
        });
        t.after(() => chrome.cleanup());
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
        const serverInfo = await startStaticServer(REPO_ROOT, {
          onRequest: createDbRouteHandler({ overrideCount: 0, delayMs: 150 }),
        });
        t.after(() => serverInfo.close());

        const chrome = await launchHeadlessChrome({
          windowSize: "1280,720",
          prefix: "infinite-feed-test-",
        });
        t.after(() => chrome.cleanup());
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
