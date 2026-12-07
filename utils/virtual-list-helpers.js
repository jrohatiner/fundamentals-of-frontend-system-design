import { resizeObserver } from "./observer.js";

export const MARGIN = 16;

/**
 * @return {HTMLElement | null}
 */
export function getList() {
  return document.getElementById("virtual-list");
}

/**
 * Returns top and bottom intersection sentinel elements.
 *
 * @return {Array<HTMLElement | null>}
 */
export function getObservers() {
  if (typeof document === "undefined") {
    return [null, null];
  }
  return [
    document.getElementById("top-observer"),
    document.getElementById("bottom-observer"),
  ];
}

/**
 * Returns `data-y` attribute of the HTMLElement, if value is provided
 * additionally updates the attribute
 *
 * @param element {HTMLElement | null | undefined}
 * @param value   {string | number}
 * @return {string | null | undefined}
 */
export function y(element, value = undefined) {
  if (value != null) {
    element?.setAttribute("data-y", value);
  }
  return element?.getAttribute("data-y");
}

/**
 * Computes vertical separation between adjacent cards from computed CSS margins,
 * scaling automatically with root font-size (rem) and custom spacing overrides.
 *
 * @param element {HTMLElement | null | undefined}
 * @return {number}
 */
export function getVerticalMargin(element) {
  if (typeof getComputedStyle === "function" && element) {
    const style = getComputedStyle(element);
    const marginTop = parseFloat(style?.marginTop);
    const marginBottom = parseFloat(style?.marginBottom);
    const maxMargin = Math.max(
      Number.isFinite(marginTop) ? marginTop : 0,
      Number.isFinite(marginBottom) ? marginBottom : 0,
    );
    if (maxMargin > 0) {
      return maxMargin;
    }
    const root =
      typeof document !== "undefined" ? document.documentElement : null;
    if (root) {
      const rootFontSize = parseFloat(getComputedStyle(root)?.fontSize);
      if (Number.isFinite(rootFontSize) && rootFontSize > 0) {
        return 2 * rootFontSize;
      }
    }
  }
  return 2 * MARGIN;
}

/**
 * Recalculates pooled card and sentinel translateY offsets while batching all
 * DOM geometry reads (Phase 1) before coordinate math (Phase 2) and DOM writes (Phase 3).
 *
 * @param options {{
 *   pool: HTMLElement[],
 *   start?: number,
 *   observers?: Array<HTMLElement | null>,
 *   cardSizes?: WeakMap<object, { inlineSize: number, blockSize: number }>,
 *   measureSentinels?: boolean,
 *   onAfterWrite?: (metrics: {
 *     positionedCount: number,
 *     topY: number,
 *     bottomObserverY: number,
 *     requiredHeight: number,
 *     verticalMargin: number,
 *   }) => void,
 * }}
 * @return {{
 *   positionedCount: number,
 *   topY: number,
 *   bottomObserverY: number,
 *   requiredHeight: number,
 *   verticalMargin: number,
 * } | null}
 */
export function recalculatePoolOffsets({
  pool,
  start = 0,
  observers,
  cardSizes,
  measureSentinels,
  onAfterWrite,
} = {}) {
  if (!Array.isArray(pool) || pool.length === 0) {
    return null;
  }
  const currentYValues = pool.map((el) => {
    const currentY = y(el);
    return currentY == null ? null : +currentY;
  });
  let positionedCount = 0;
  while (
    positionedCount < pool.length &&
    currentYValues[positionedCount] != null
  ) {
    positionedCount++;
  }
  if (positionedCount === 0) {
    return null;
  }

  const [topObserver = null, bottomObserver = null] =
    observers ?? getObservers();
  const shouldMeasureSentinels =
    measureSentinels ?? typeof onAfterWrite === "function";

  // Phase 1: Batch all DOM geometry and computed style reads before any writes
  const verticalMargin = getVerticalMargin(pool[0]);
  const heights = new Array(positionedCount);
  for (let i = 0; i < positionedCount; i++) {
    const rect = pool[i].getBoundingClientRect();
    heights[i] = rect.height;
    if (cardSizes && typeof pool[i] === "object" && pool[i] !== null) {
      cardSizes.set(pool[i], {
        inlineSize: rect.width,
        blockSize: rect.height,
      });
    }
  }
  const topObserverHeight =
    shouldMeasureSentinels && topObserver
      ? topObserver.getBoundingClientRect().height
      : 0;
  const bottomObserverHeight =
    shouldMeasureSentinels && bottomObserver
      ? bottomObserver.getBoundingClientRect().height
      : 0;

  // Phase 2: Compute target vertical positions in memory
  const targetY = new Array(positionedCount);
  targetY[0] = start === 0 ? 0 : currentYValues[0];
  for (let i = 1; i < positionedCount; i++) {
    targetY[i] = targetY[i - 1] + heights[i - 1] + verticalMargin;
  }
  const lastIdx = positionedCount - 1;
  const bottomObserverY = targetY[lastIdx] + heights[lastIdx] + verticalMargin;
  const requiredHeight =
    topObserverHeight + bottomObserverY + bottomObserverHeight;

  // Phase 3: Batch DOM attribute and transform writes
  for (let i = 0; i < positionedCount; i++) {
    if (Math.abs(currentYValues[i] - targetY[i]) > 0.01) {
      const current = pool[i];
      y(current, targetY[i]);
      current.style.transform = `translateY(${targetY[i]}px)`;
    }
  }
  if (topObserver) {
    topObserver.style.transform = `translateY(${targetY[0]}px)`;
  }
  if (bottomObserver) {
    bottomObserver.style.transform = `translateY(${bottomObserverY}px)`;
  }

  const result = {
    positionedCount,
    topY: targetY[0],
    bottomObserverY,
    requiredHeight,
    verticalMargin,
  };
  if (typeof onAfterWrite === "function") {
    onAfterWrite(result);
  }
  return result;
}

function isTargetCollection(value) {
  if (Array.isArray(value)) {
    return true;
  }
  if (!value || typeof value !== "object") {
    return false;
  }
  if (typeof Element !== "undefined" && value instanceof Element) {
    return false;
  }
  if (typeof value.nodeType === "number" || typeof value.tagName === "string") {
    return false;
  }
  return typeof value[Symbol.iterator] === "function";
}

/**
 * Creates a ResizeObserver offset controller that caches pooled card sizes in a
 * WeakMap, filters <= 0.01px sub-pixel jitter, and coalesces offset recalculations
 * into a single animation frame.
 *
 * @param options {{
 *   getPool: () => HTMLElement[],
 *   getStart?: () => number,
 *   getObservers?: () => Array<HTMLElement | null>,
 *   measureSentinels?: boolean,
 *   onAfterWrite?: (metrics: {
 *     positionedCount: number,
 *     topY: number,
 *     bottomObserverY: number,
 *     requiredHeight: number,
 *     verticalMargin: number,
 *   }) => void,
 *   observerConfig?: ResizeObserverOptions,
 * }}
 */
export function createResizeOffsetController({
  getPool,
  getStart = () => 0,
  getObservers: resolveObservers = getObservers,
  measureSentinels,
  onAfterWrite,
  observerConfig,
} = {}) {
  const cardSizes = new WeakMap();
  let observer = null;
  let rafId = null;
  let scheduledWithRaf = false;
  let scheduleToken = null;

  function recalculate() {
    const pool = typeof getPool === "function" ? getPool() : [];
    if (!Array.isArray(pool) || pool.length === 0) {
      return null;
    }
    const start = typeof getStart === "function" ? getStart() : 0;
    return recalculatePoolOffsets({
      pool,
      start,
      observers: resolveObservers(),
      cardSizes,
      measureSentinels,
      onAfterWrite,
    });
  }

  function scheduleRecalculation() {
    if (scheduleToken !== null) {
      return;
    }
    const useRaf = typeof requestAnimationFrame === "function";
    const schedule = useRaf ? requestAnimationFrame : (cb) => setTimeout(cb, 0);
    const token = {};
    scheduleToken = token;
    scheduledWithRaf = useRaf;
    rafId = schedule(() => {
      if (scheduleToken !== token) {
        return;
      }
      rafId = null;
      scheduleToken = null;
      recalculate();
    });
  }

  function handleResize(entries) {
    if (!entries) {
      return;
    }
    let changed = false;
    for (const entry of entries) {
      const borderBox = Array.isArray(entry.borderBoxSize)
        ? entry.borderBoxSize[0]
        : entry.borderBoxSize;
      const inlineSize = borderBox?.inlineSize ?? entry.contentRect?.width;
      const blockSize = borderBox?.blockSize ?? entry.contentRect?.height;
      if (
        typeof blockSize === "number" &&
        typeof inlineSize === "number" &&
        entry?.target &&
        typeof entry.target === "object"
      ) {
        const prev = cardSizes.get(entry.target);
        if (
          !prev ||
          Math.abs(prev.blockSize - blockSize) > 0.01 ||
          Math.abs(prev.inlineSize - inlineSize) > 0.01
        ) {
          cardSizes.set(entry.target, { inlineSize, blockSize });
          changed = true;
        }
      } else {
        changed = true;
      }
    }
    const pool = typeof getPool === "function" ? getPool() : [];
    if (changed && Array.isArray(pool) && pool.length > 0) {
      scheduleRecalculation();
    }
  }

  function disconnect() {
    if (scheduleToken !== null) {
      const pendingId = rafId;
      const wasRaf = scheduledWithRaf;
      scheduleToken = null;
      rafId = null;
      if (pendingId != null) {
        if (wasRaf && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(pendingId);
        } else if (!wasRaf && typeof clearTimeout === "function") {
          clearTimeout(pendingId);
        }
      }
    }
    observer?.disconnect?.();
    observer = null;
  }

  function connect(targets, config = observerConfig) {
    disconnect();
    const initialTargets =
      targets !== undefined
        ? targets
        : typeof getPool === "function"
          ? getPool()
          : [];
    observer = resizeObserver(initialTargets, handleResize, config);
    return observer;
  }

  function observe(targets, config = observerConfig) {
    if (!observer || targets == null) {
      return;
    }
    const list = isTargetCollection(targets) ? targets : [targets];
    for (const el of list) {
      if (!el) {
        continue;
      }
      if (config !== undefined) {
        observer.observe(el, config);
      } else {
        observer.observe(el);
      }
    }
  }

  function recordSize(element, size) {
    if (
      !element ||
      typeof element !== "object" ||
      !size ||
      typeof size !== "object"
    ) {
      return;
    }
    const inlineSize = size.inlineSize ?? size.width;
    const blockSize = size.blockSize ?? size.height;
    if (typeof inlineSize === "number" && typeof blockSize === "number") {
      cardSizes.set(element, { inlineSize, blockSize });
    }
  }

  return {
    connect,
    observe,
    recordSize,
    recalculate,
    disconnect,
  };
}
