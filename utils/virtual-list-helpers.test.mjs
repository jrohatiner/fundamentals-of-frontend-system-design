import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  MARGIN,
  createResizeOffsetController,
  getList,
  getObservers,
  getVerticalMargin,
  recalculatePoolOffsets,
  y,
} from "./virtual-list-helpers.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

const PRE_RESIZE_MODULES = [
  "5-virtualisation/5-4-1-elements-pool-and-recycling-preparation/end/virtual-list.js",
  "5-virtualisation/5-4-2-elements-pool-and-recycling-rendering/begin/virtual-list.js",
  "5-virtualisation/5-4-elements-pool-and-recycling/end/virtual-list.js",
];

const RESIZE_MODULES = [
  "5-virtualisation/5-4-2-elements-pool-and-recycling-rendering/end/virtual-list.js",
  "5-virtualisation/5-5-top-observer/begin/virtual-list.js",
  "5-virtualisation/5-5-top-observer/end/virtual-list.js",
  "5-virtualisation/5-6-scroll-preservation/begin/virtual-list.js",
  "5-virtualisation/5-6-scroll-preservation/end/virtual-list.js",
];

const EIGHT_MODULES = [...PRE_RESIZE_MODULES, ...RESIZE_MODULES];

class MockElement {
  constructor(tagName = "div", id = "", height = 100, width = 300) {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.nodeType = 1;
    this.attributes = new Map();
    this.children = [];
    this.style = {};
    this._height = height;
    this._width = width;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  appendChild(node) {
    if (node.children && node.isFragment) {
      this.children.push(...node.children);
      node.children = [];
      return node;
    }
    this.children.push(node);
    return node;
  }

  getBoundingClientRect() {
    return {
      height: this._height,
      top: 0,
      bottom: this._height,
      left: 0,
      right: this._width,
      width: this._width,
    };
  }

  get scrollHeight() {
    return 500;
  }
}

describe("utils/virtual-list-helpers.js", () => {
  const savedGlobals = {
    document: globalThis.document,
    DocumentFragment: globalThis.DocumentFragment,
    getComputedStyle: globalThis.getComputedStyle,
    IntersectionObserver: globalThis.IntersectionObserver,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(savedGlobals)) {
      if (value === undefined) {
        delete globalThis[key];
      } else {
        globalThis[key] = value;
      }
    }
  });
  it("exports MARGIN constant equal to 16", () => {
    assert.equal(typeof MARGIN, "number");
    assert.equal(MARGIN, 16);
  });

  it("exports getList returning #virtual-list from document", () => {
    const listEl = new MockElement("main", "virtual-list");
    globalThis.document = {
      getElementById(id) {
        return id === "virtual-list" ? listEl : null;
      },
    };

    assert.equal(getList(), listEl);

    globalThis.document = {
      getElementById() {
        return null;
      },
    };
    assert.equal(getList(), null);
  });

  it("exports y helper that gets and sets data-y with safe optional chaining", () => {
    const el = new MockElement("article");
    assert.equal(y(el), null);

    assert.equal(y(el, 0), "0");
    assert.equal(y(el), "0");

    assert.equal(y(el, 232), "232");
    assert.equal(y(el, undefined), "232");
    assert.equal(y(el, null), "232");

    assert.doesNotThrow(() => y(null));
    assert.doesNotThrow(() => y(undefined));
    assert.doesNotThrow(() => y(null, 128));
    assert.doesNotThrow(() => y(undefined, "64"));
    assert.equal(y(null), undefined);
    assert.equal(y(undefined, 128), undefined);
  });

  it("exports getObservers returning [#top-observer, #bottom-observer]", () => {
    delete globalThis.document;
    assert.deepEqual(getObservers(), [null, null]);

    const top = new MockElement("div", "top-observer");
    const bottom = new MockElement("div", "bottom-observer");
    globalThis.document = {
      getElementById(id) {
        if (id === "top-observer") return top;
        if (id === "bottom-observer") return bottom;
        return null;
      },
    };
    assert.deepEqual(getObservers(), [top, bottom]);

    globalThis.document = {
      getElementById(id) {
        return id === "bottom-observer" ? bottom : null;
      },
    };
    assert.deepEqual(getObservers(), [null, bottom]);
  });

  it("exports getVerticalMargin supporting computed margins, root font-size rem scaling, and 2 * MARGIN fallback", () => {
    const card = new MockElement("article");
    delete globalThis.getComputedStyle;
    assert.equal(getVerticalMargin(card), 2 * MARGIN);
    assert.equal(getVerticalMargin(undefined), 2 * MARGIN);

    const docEl = new MockElement("html");
    globalThis.document = { documentElement: docEl };
    globalThis.getComputedStyle = (el) => {
      if (el === card) {
        return { marginTop: "24px", marginBottom: "48px" };
      }
      return { fontSize: "20px" };
    };
    assert.equal(getVerticalMargin(card), 48);

    // Zero or unparseable element margins fall back to 2 * root font-size
    globalThis.getComputedStyle = (el) => {
      if (el === card) {
        return { marginTop: "0px", marginBottom: "auto" };
      }
      if (el === docEl) {
        return { fontSize: "22px" };
      }
      return {};
    };
    assert.equal(getVerticalMargin(card), 44);
    assert.equal(getVerticalMargin(null), 2 * MARGIN);

    // Invalid root font-size falls back to 2 * MARGIN (32)
    globalThis.getComputedStyle = () => ({
      marginTop: "0px",
      marginBottom: "0px",
      fontSize: "0px",
    });
    assert.equal(getVerticalMargin(card), 32);
  });

  it("exports recalculatePoolOffsets that batches reads before writes and supports optional sentinel height reads + Phase 3 hook", () => {
    assert.equal(recalculatePoolOffsets({ pool: [] }), null);

    const unpositioned = [new MockElement("article")];
    assert.equal(recalculatePoolOffsets({ pool: unpositioned }), null);

    let wroteInPhase = false;
    let readsAfterWrite = 0;

    function createInstrumentedElement(tag, id, height) {
      const el = new MockElement(tag, id, height, 400);
      let transform = "";
      Object.defineProperty(el.style, "transform", {
        get() {
          return transform;
        },
        set(val) {
          transform = String(val);
          wroteInPhase = true;
        },
      });
      const origSetAttribute = el.setAttribute.bind(el);
      el.setAttribute = (name, value) => {
        if (name === "data-y") {
          wroteInPhase = true;
        }
        origSetAttribute(name, value);
      };
      const origGetRect = el.getBoundingClientRect.bind(el);
      el.getBoundingClientRect = () => {
        if (wroteInPhase) {
          readsAfterWrite++;
        }
        return origGetRect();
      };
      return el;
    }

    const topObserver = createInstrumentedElement("div", "top-observer", 80);
    const bottomObserver = createInstrumentedElement(
      "div",
      "bottom-observer",
      90,
    );
    const c0 = createInstrumentedElement("article", "c0", 150);
    const c1 = createInstrumentedElement("article", "c1", 250);
    const c2 = createInstrumentedElement("article", "c2", 180);

    y(c0, 500);
    y(c1, 700);
    // Leave c2 without data-y to verify partial positionedCount handling
    wroteInPhase = false;

    globalThis.getComputedStyle = () => {
      if (wroteInPhase) {
        readsAfterWrite++;
      }
      return { marginTop: "30px", marginBottom: "30px" };
    };

    const cardSizes = new WeakMap();
    let hookPayload = null;
    const result = recalculatePoolOffsets({
      pool: [c0, c1, c2],
      start: 1,
      observers: [topObserver, bottomObserver],
      cardSizes,
      onAfterWrite(metrics) {
        hookPayload = metrics;
      },
    });

    assert.equal(readsAfterWrite, 0, "Must perform zero reads after writes");
    assert.equal(result.positionedCount, 2);
    assert.equal(result.topY, 500);
    assert.equal(y(c0), "500");
    // c0 delta is 0 (<= 0.01), so its transform should not be rewritten
    assert.equal(c0.style.transform, "");
    // c1 moves to 500 + 150 + 30 = 680
    assert.equal(y(c1), "680");
    assert.equal(c1.style.transform, "translateY(680px)");
    assert.equal(y(c2), null);

    // bottomObserverY = 680 + 250 + 30 = 960; requiredHeight = 80 + 960 + 90 = 1130
    assert.equal(result.bottomObserverY, 960);
    assert.equal(result.requiredHeight, 1130);
    assert.deepEqual(hookPayload, result);
    assert.equal(topObserver.style.transform, "translateY(500px)");
    assert.equal(bottomObserver.style.transform, "translateY(960px)");
    assert.deepEqual(cardSizes.get(c0), { inlineSize: 400, blockSize: 150 });
    assert.deepEqual(cardSizes.get(c1), { inlineSize: 400, blockSize: 250 });

    // When start === 0, first card anchors to 0 and sentinel reads are skipped by default without onAfterWrite
    let sentinelReads = 0;
    topObserver.getBoundingClientRect = () => {
      sentinelReads++;
      return { height: 80, width: 400 };
    };
    bottomObserver.getBoundingClientRect = () => {
      sentinelReads++;
      return { height: 90, width: 400 };
    };
    wroteInPhase = false;
    const startZeroResult = recalculatePoolOffsets({
      pool: [c0, c1],
      start: 0,
      observers: [topObserver, bottomObserver],
    });
    assert.equal(sentinelReads, 0);
    assert.equal(startZeroResult.topY, 0);
    assert.equal(y(c0), "0");
    assert.equal(y(c1), "180");
    assert.equal(startZeroResult.bottomObserverY, 460);
    assert.equal(startZeroResult.requiredHeight, 460);
  });

  it("exports createResizeOffsetController with WeakMap caching, 0.01 delta threshold, frame coalescing, setTimeout fallback, and disconnect", async () => {
    const observed = [];
    let disconnectedCount = 0;
    let resizeCb = null;
    const rafQueue = [];
    const cancelledRafs = [];

    globalThis.ResizeObserver = class {
      constructor(cb) {
        resizeCb = cb;
      }
      observe(target) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {
        disconnectedCount++;
      }
    };
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    globalThis.cancelAnimationFrame = (id) => {
      cancelledRafs.push(id);
    };
    globalThis.getComputedStyle = () => ({
      marginTop: "32px",
      marginBottom: "32px",
    });

    const topObserver = new MockElement("div", "top-observer", 50);
    const bottomObserver = new MockElement("div", "bottom-observer", 60);
    const cardA = new MockElement("article", "a", 200, 600);
    const cardB = new MockElement("article", "b", 200, 600);
    y(cardA, 0);
    y(cardB, 232);

    let pool = [cardA];
    let start = 0;
    const afterWriteHeights = [];

    const controller = createResizeOffsetController({
      getPool: () => pool,
      getStart: () => start,
      getObservers: () => [topObserver, bottomObserver],
      onAfterWrite: ({ requiredHeight }) => {
        afterWriteHeights.push(requiredHeight);
      },
    });

    controller.connect();
    assert.deepEqual(observed, [cardA]);

    pool = [cardA, cardB];
    controller.observe([cardB]);
    assert.deepEqual(observed, [cardA, cardB]);

    // Pre-record measured sizes and verify <= 0.01px sub-pixel jitter does not schedule rAF
    controller.recordSize(cardA, { width: 600, height: 200 });
    controller.recordSize(cardB, { inlineSize: 600, blockSize: 200 });

    resizeCb([
      {
        target: cardA,
        borderBoxSize: [{ inlineSize: 600.005, blockSize: 200.009 }],
      },
      {
        target: cardB,
        borderBoxSize: { inlineSize: 599.995, blockSize: 199.992 },
      },
    ]);
    assert.equal(rafQueue.length, 0);

    // Multiple > 0.01px resize notifications in one frame coalesce into a single rAF
    cardA._height = 300;
    cardB._height = 240;
    resizeCb([
      {
        target: cardA,
        borderBoxSize: [{ inlineSize: 600, blockSize: 300 }],
      },
    ]);
    resizeCb([
      {
        target: cardB,
        contentRect: { width: 600, height: 240 },
      },
    ]);
    assert.equal(rafQueue.length, 1);

    const frame = rafQueue.shift();
    frame();
    assert.equal(y(cardA), "0");
    assert.equal(y(cardB), "332");
    assert.equal(bottomObserver.style.transform, "translateY(604px)");
    assert.deepEqual(afterWriteHeights, [50 + 604 + 60]);

    // Verify setTimeout fallback when requestAnimationFrame is unavailable
    delete globalThis.requestAnimationFrame;
    start = 1;
    y(cardA, 100);
    y(cardB, 432);
    cardA._height = 350;
    resizeCb([
      {
        target: cardA,
        contentRect: { width: 600, height: 350 },
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(y(cardA), "100");
    assert.equal(y(cardB), "482");

    // Verify disconnect cancels pending frame and disconnects observer
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    cardA._height = 500;
    resizeCb([
      {
        target: cardA,
        borderBoxSize: [{ inlineSize: 600, blockSize: 500 }],
      },
    ]);
    assert.equal(rafQueue.length, 1);
    controller.disconnect();
    assert.equal(disconnectedCount, 1);
    assert.deepEqual(cancelledRafs, [1]);
    // Even if queued rAF callback is invoked manually after disconnect, it is a no-op
    rafQueue.shift()();
    assert.equal(y(cardB), "482");
  });

  it("replaces local MARGIN, getList, y, getObservers, getVerticalMargin, and resize methods across virtualization modules", async () => {
    for (const relPath of EIGHT_MODULES) {
      const absPath = resolve(repoRoot, relPath);
      const source = await readFile(absPath, "utf8");

      assert.doesNotMatch(
        source,
        /\bconst\s+MARGIN\b/,
        `Unexpected local MARGIN in ${relPath}`,
      );
      assert.doesNotMatch(
        source,
        /\bfunction\s+getList\b/,
        `Unexpected local getList in ${relPath}`,
      );
      assert.doesNotMatch(
        source,
        /\bfunction\s+y\b/,
        `Unexpected local y in ${relPath}`,
      );
      assert.doesNotMatch(
        source,
        /\bfunction\s+getVerticalMargin\b/,
        `Unexpected local getVerticalMargin in ${relPath}`,
      );
    }

    for (const relPath of PRE_RESIZE_MODULES) {
      const source = await readFile(resolve(repoRoot, relPath), "utf8");
      assert.match(
        source,
        /import\s*\{\s*MARGIN\s*,\s*getList\s*,\s*y\s*\}\s*from\s*["']\.\.\/\.\.\/\.\.\/utils\/virtual-list-helpers\.js["'];?/,
        `Expected ${relPath} to import {MARGIN, getList, y} from ../../../utils/virtual-list-helpers.js`,
      );
    }

    for (const relPath of RESIZE_MODULES) {
      const source = await readFile(resolve(repoRoot, relPath), "utf8");
      const helperImportMatch = source.match(
        /import\s*\{([^}]+)\}\s*from\s*["']\.\.\/\.\.\/\.\.\/utils\/virtual-list-helpers\.js["'];?/,
      );
      assert.ok(
        helperImportMatch,
        `Expected ${relPath} to import from ../../../utils/virtual-list-helpers.js`,
      );
      const importedNames = helperImportMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .sort();
      assert.deepEqual(
        importedNames,
        [
          "createResizeOffsetController",
          "getList",
          "getObservers",
          "getVerticalMargin",
          "y",
        ],
        `Expected ${relPath} to import shared resize and DOM helpers without unused MARGIN`,
      );

      for (const forbiddenPattern of [
        /\bconst\s+getObservers\b/,
        /\bfunction\s+getObservers\b/,
        /#handleResize\b/,
        /#scheduleOffsetRecalculation\b/,
        /#recalculateOffsets\b/,
      ]) {
        assert.doesNotMatch(
          source,
          forbiddenPattern,
          `Unexpected local resize boilerplate (${forbiddenPattern}) in ${relPath}`,
        );
      }
    }
  });

  it("executes render and bottom observer lifecycle across all eight virtualization modules without runtime errors", async () => {
    for (const relPath of EIGHT_MODULES) {
      const elementsById = new Map();
      let observerCallback = null;

      const root = new MockElement("body");
      Object.defineProperty(root, "innerHTML", {
        get() {
          return this._html ?? "";
        },
        set(html) {
          this._html = html;
          elementsById.clear();
          const container = new MockElement("div", "container");
          const topObserver = new MockElement("div", "top-observer");
          const list = new MockElement("main", "virtual-list");
          const bottomObserver = new MockElement("div", "bottom-observer");
          container.appendChild(topObserver);
          container.appendChild(list);
          container.appendChild(bottomObserver);
          elementsById.set("container", container);
          elementsById.set("top-observer", topObserver);
          elementsById.set("virtual-list", list);
          elementsById.set("bottom-observer", bottomObserver);
        },
      });

      globalThis.document = {
        getElementById(id) {
          return elementsById.get(id) ?? null;
        },
      };
      globalThis.DocumentFragment = class {
        constructor() {
          this.isFragment = true;
          this.children = [];
        }
        appendChild(node) {
          this.children.push(node);
          return node;
        }
      };
      globalThis.IntersectionObserver = class {
        constructor(cb) {
          observerCallback = cb;
        }
        observe() {}
        disconnect() {}
      };

      const mod = await import(resolve(repoRoot, relPath));
      assert.equal(
        typeof mod.VirtualList,
        "function",
        `${relPath} must export VirtualList`,
      );

      const instance = new mod.VirtualList(root, {
        pageSize: 2,
        getPage: async (page) => [
          { title: `Item ${page}-0` },
          { title: `Item ${page}-1` },
        ],
        getTemplate: (datum) => {
          const card = new MockElement("article");
          card.textContent = datum.title;
          return card;
        },
        updateTemplate: (el, datum) => {
          el.textContent = datum.title;
        },
      });

      instance.render();
      observerCallback([
        { isIntersecting: true, target: elementsById.get("bottom-observer") },
      ]);
      await new Promise((r) => setImmediate(r));
      assert.equal(
        elementsById.get("virtual-list").children.length,
        2,
        `${relPath} should mount initial page`,
      );
    }
  });
});
