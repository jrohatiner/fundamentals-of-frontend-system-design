import {
  intersectionObserver,
  resizeObserver,
} from "../../../utils/observer.js";
import { MARGIN, getList, y } from "../../../utils/virtual-list-helpers.js";

const getObservers = () => [
  document.getElementById("top-observer"),
  document.getElementById("bottom-observer"),
];

function getContainer() {
  return document.getElementById("container");
}

function adjustWindowScroll(scrollDelta) {
  if (!scrollDelta || typeof window === "undefined") {
    return;
  }
  if (typeof window.scrollBy === "function") {
    window.scrollBy(0, scrollDelta);
  } else if (typeof window.scrollTo === "function") {
    window.scrollTo(window.scrollX ?? 0, (window.scrollY ?? 0) + scrollDelta);
  }
}

/**
 * Computes vertical separation between adjacent cards from computed CSS margins,
 * scaling automatically with root font-size (rem) and custom spacing overrides.
 *
 * @param element {HTMLElement | undefined}
 * @returns {number}
 */
function getVerticalMargin(element) {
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

export class VirtualList {
  #hasMore = true;
  #isLoading = false;
  #onScroll = null;
  #resizeObserver = null;
  #cardSizes = new WeakMap();
  #rafId = null;
  #appliedContainerHeight = 0;
  #container = null;
  #observers = null;
  #cachedMargin = null;
  #observerHeights = null;
  #topObserverY = null;
  #bottomObserverY = null;

  get hasMore() {
    return this.#hasMore;
  }

  set hasMore(value) {
    this.#hasMore = Boolean(value);
  }

  get isLoading() {
    return this.#isLoading;
  }

  set isLoading(value) {
    this.#isLoading = Boolean(value);
  }

  /**
   * @param root {HTMLElement}
   * @param props {{
   *    getPage: <T>(page: number) => Promise<T[]>,
   *    pageSize: number,
   *    getTemplate: (...args:any) => HTMLElement,
   *    updateTemplate: <T>(target: HTMLElement, datum:T) => void,
   * }}
   */
  constructor(root, props) {
    this.props = { ...props };
    this.start = 0;
    this.end = 0;
    this.root = root;
    this.pool = [];
    this.poolLimit = this.props.pageSize * 2;
    this.#hasMore = true;
    this.#isLoading = false;
    this.observer = null;
  }

  /**
   * Returns an HTML Representation of the component, should have the following structure:
   * #container >
   *    .top-observer+
   *    #virtual-list+
   *    #bottom-observer
   * @returns {string}
   */
  toHTML() {
    return `<div id="container">
        <div id="top-observer">Top Observer</div>
        <main id="virtual-list"></main>
        <div id="bottom-observer">Bottom Observer</div>
        </div>`.trim();
  }

  /**
   * Renders the content to the provided root container and runs
   * any additional side effects
   * @returns void
   */
  render() {
    this.#hasMore = true;
    this.#isLoading = false;
    this.#appliedContainerHeight = 0;
    this.#cardSizes = new WeakMap();
    this.#cachedMargin = null;
    this.#observerHeights = null;
    this.#topObserverY = null;
    this.#bottomObserverY = null;
    this.root.innerHTML = this.toHTML();
    this.#container = getContainer();
    this.#observers = getObservers();
    this.#effect();
  }

  #getContainer() {
    if (!this.#container) {
      this.#container = getContainer();
    }
    return this.#container;
  }

  #getObservers() {
    if (this.#observers?.[0] && this.#observers?.[1]) {
      return this.#observers;
    }
    this.#observers = getObservers();
    return this.#observers;
  }

  #getCardHeight(el) {
    const cached = this.#cardSizes.get(el);
    if (cached && !cached.dirty && typeof cached.blockSize === "number") {
      return cached.blockSize;
    }
    const rect = el.getBoundingClientRect();
    if (cached) {
      cached.inlineSize = rect.width;
      cached.blockSize = rect.height;
      cached.dirty = false;
    } else {
      this.#cardSizes.set(el, {
        inlineSize: rect.width,
        blockSize: rect.height,
        dirty: false,
        y: undefined,
        transformedY: undefined,
      });
    }
    return rect.height;
  }

  /**
   * Callback implementation for Top and Bottom Intersection observers
   * @return {IntersectionObserverCallback}
   */
  #handleIntersection() {
    return (entries) => {
      if (this.#isLoading) {
        return;
      }
      for (const entry of entries) {
        if (this.#isLoading) {
          return;
        }
        if (entry.isIntersecting) {
          const id = entry.target.id;
          if (id === "top-observer" && this.start > 0) {
            void this.#handleTopObserver().catch(() => {});
          } else if (id === "bottom-observer" && this.#hasMore) {
            void this.#handleBottomObserver().catch(() => {});
          }
        }
      }
    };
  }

  /**
   * Callback implementation for pooled card ResizeObserver
   * @return {ResizeObserverCallback}
   */
  #handleResize() {
    return (entries) => {
      let changed = false;
      for (const entry of entries) {
        const borderBox = Array.isArray(entry.borderBoxSize)
          ? entry.borderBoxSize[0]
          : entry.borderBoxSize;
        const inlineSize = borderBox?.inlineSize ?? entry.contentRect?.width;
        const blockSize = borderBox?.blockSize ?? entry.contentRect?.height;
        if (typeof blockSize === "number" && typeof inlineSize === "number") {
          const prev = this.#cardSizes.get(entry.target);
          if (
            !prev ||
            typeof prev.blockSize !== "number" ||
            typeof prev.inlineSize !== "number" ||
            Math.abs(prev.blockSize - blockSize) > 0.01 ||
            Math.abs(prev.inlineSize - inlineSize) > 0.01
          ) {
            if (prev) {
              prev.inlineSize = inlineSize;
              prev.blockSize = blockSize;
            } else {
              this.#cardSizes.set(entry.target, {
                inlineSize,
                blockSize,
                dirty: false,
                y: undefined,
                transformedY: undefined,
              });
            }
            changed = true;
          }
        } else {
          changed = true;
        }
      }
      if (changed) {
        this.#cachedMargin = null;
        this.#observerHeights = null;
        if (this.pool.length > 0) {
          this.#scheduleOffsetRecalculation();
        }
      }
    };
  }

  /**
   * Coalesces resize-driven offset recalculation into a single animation frame
   * @return {void}
   */
  #scheduleOffsetRecalculation() {
    if (this.#rafId != null) {
      return;
    }
    const schedule =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (cb) => setTimeout(cb, 0);
    this.#rafId = schedule(() => {
      this.#rafId = null;
      this.#recalculateOffsets();
    });
  }

  /**
   * Recalculates card and observer translateY offsets and updates #container height
   * while batching all geometry reads before DOM writes.
   * @return {void}
   */
  #recalculateOffsets() {
    const poolLength = this.pool.length;
    if (poolLength === 0) {
      return;
    }
    const currentYValues = new Array(poolLength);
    for (let i = 0; i < poolLength; i++) {
      const el = this.pool[i];
      const cached = this.#cardSizes.get(el);
      if (cached && cached.y !== undefined) {
        currentYValues[i] = cached.y;
      } else {
        const currentY = y(el);
        currentYValues[i] = currentY == null ? null : +currentY;
      }
    }
    let positionedCount = 0;
    while (
      positionedCount < poolLength &&
      currentYValues[positionedCount] != null
    ) {
      positionedCount++;
    }
    if (positionedCount === 0) {
      return;
    }

    const container = this.#getContainer();
    const [topObserver, bottomObserver] = this.#getObservers();

    // Phase 1: Batch all DOM geometry and computed style reads before any writes
    const verticalMargin = getVerticalMargin(this.pool[0]);
    this.#cachedMargin = verticalMargin;
    const heights = new Array(positionedCount);
    for (let i = 0; i < positionedCount; i++) {
      const el = this.pool[i];
      const rect = el.getBoundingClientRect();
      heights[i] = rect.height;
      const cached = this.#cardSizes.get(el);
      if (cached) {
        cached.inlineSize = rect.width;
        cached.blockSize = rect.height;
        cached.dirty = false;
      } else {
        this.#cardSizes.set(el, {
          inlineSize: rect.width,
          blockSize: rect.height,
          dirty: false,
          y: currentYValues[i],
          transformedY: undefined,
        });
      }
    }
    const topObserverHeight = topObserver
      ? topObserver.getBoundingClientRect().height
      : 0;
    const bottomObserverHeight = bottomObserver
      ? bottomObserver.getBoundingClientRect().height
      : 0;
    this.#observerHeights = {
      top: topObserverHeight,
      bottom: bottomObserverHeight,
    };

    // Phase 2: Compute target vertical positions in memory
    const targetY = new Array(positionedCount);
    targetY[0] = this.start === 0 ? 0 : currentYValues[0];
    for (let i = 1; i < positionedCount; i++) {
      targetY[i] = targetY[i - 1] + heights[i - 1] + verticalMargin;
    }
    const lastIdx = positionedCount - 1;
    const bottomObserverY =
      targetY[lastIdx] + heights[lastIdx] + verticalMargin;
    const requiredHeight =
      topObserverHeight + bottomObserverY + bottomObserverHeight;

    // Phase 3: Batch DOM attribute, transform, and container height writes
    for (let i = 0; i < positionedCount; i++) {
      if (Math.abs(currentYValues[i] - targetY[i]) > 0.01) {
        const current = this.pool[i];
        const nextY = targetY[i];
        y(current, nextY);
        current.style.transform = `translateY(${nextY}px)`;
        const cached = this.#cardSizes.get(current);
        if (cached) {
          cached.y = nextY;
          cached.transformedY = nextY;
        }
      }
    }
    if (topObserver && this.#topObserverY !== targetY[0]) {
      topObserver.style.transform = `translateY(${targetY[0]}px)`;
      this.#topObserverY = targetY[0];
    }
    if (bottomObserver && this.#bottomObserverY !== bottomObserverY) {
      bottomObserver.style.transform = `translateY(${bottomObserverY}px)`;
      this.#bottomObserverY = bottomObserverY;
    }
    const shouldUpdateHeight =
      positionedCount === poolLength
        ? requiredHeight !== this.#appliedContainerHeight
        : requiredHeight > this.#appliedContainerHeight;
    if (container && shouldUpdateHeight) {
      this.#appliedContainerHeight = requiredHeight;
      const nextHeight = `${requiredHeight}px`;
      container.style.minHeight = nextHeight;
      container.style.height = nextHeight;
    }
  }

  /**
   * Registers Events / Observers, this function is run after initial render
   * @returns void
   */
  #effect() {
    this.observer?.disconnect?.();
    this.observer = intersectionObserver(
      this.#getObservers(),
      this.#handleIntersection(),
      {},
    );
    this.#resizeObserver?.disconnect?.();
    this.#resizeObserver = resizeObserver(this.pool, this.#handleResize());
    if (
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    ) {
      if (this.#onScroll && typeof window.removeEventListener === "function") {
        window.removeEventListener("scroll", this.#onScroll);
      }
      this.#onScroll = () => {
        if (this.start > 0 && !this.#isLoading && this.pool.length > 0) {
          const first = this.pool[0];
          const topY = this.#cardSizes.get(first)?.y ?? +(y(first) ?? 0);
          if ((window.scrollY ?? 0) < topY) {
            void this.#handleTopObserver().catch(() => {});
          }
        }
      };
      window.addEventListener("scroll", this.#onScroll, { passive: true });
    }
  }

  /**
   * Handles Bottom Observer Intersection event
   * @returns Promise<void>
   */
  async #handleBottomObserver() {
    if (!this.#hasMore || this.#isLoading) {
      return;
    }
    this.#isLoading = true;
    try {
      const list = getList();
      const data = await this.props.getPage(this.end);
      if (!Array.isArray(data) || data.length === 0) {
        this.#hasMore = false;
        const [, bottomObserver] = this.#getObservers();
        if (bottomObserver) {
          this.observer?.unobserve?.(bottomObserver);
        }
        return;
      }
      if (data.length < this.props.pageSize) {
        this.#hasMore = false;
        const [, bottomObserver] = this.#getObservers();
        if (bottomObserver) {
          this.observer?.unobserve?.(bottomObserver);
        }
        if (this.pool.length >= this.poolLimit) {
          return;
        }
      }
      this.end++;
      if (this.pool.length < this.poolLimit) {
        const fragment = new DocumentFragment();
        const elements = data.map((datum) => this.props.getTemplate(datum));
        elements.forEach((el) => fragment.appendChild(el));
        this.pool.push(...elements);
        list.appendChild(fragment);
        elements.forEach((el) => this.#resizeObserver?.observe(el));
      } else {
        const [unchanged, recycled] = [
          this.pool.slice(this.props.pageSize, this.pool.length),
          this.pool.slice(0, this.props.pageSize),
        ];
        this.#blurActiveInRecycled(recycled);
        this.pool = [...unchanged, ...recycled];
        this.#updateData(recycled, data);
        this.start++;
      }
      this.#updateElement("down");
    } finally {
      this.#isLoading = false;
    }
  }

  /**
   * Handles Top Observer Intersection event
   * @returns Promise<void>
   */
  async #handleTopObserver() {
    if (this.start <= 0 || this.#isLoading) {
      return;
    }
    this.#isLoading = true;
    try {
      const data = await this.props.getPage(this.start - 1);
      if (!Array.isArray(data) || data.length === 0) {
        return;
      }
      this.start--;
      const recycleCount = Math.min(
        data.length,
        this.props.pageSize,
        this.pool.length,
      );
      const [recycled, unchanged] = [
        this.pool.slice(this.pool.length - recycleCount, this.pool.length),
        this.pool.slice(0, this.pool.length - recycleCount),
      ];
      this.#blurActiveInRecycled(recycled);
      this.pool = [...recycled, ...unchanged];
      this.#updateData(recycled, data);
      const { anchorDelta, topY } = this.#updateElement("up", recycleCount);
      this.end--;
      const wasExhausted = !this.#hasMore;
      this.#hasMore = true;
      if (wasExhausted) {
        const [, bottomObserver] = this.#getObservers();
        if (bottomObserver) {
          this.observer?.observe?.(bottomObserver);
        }
      }

      if (typeof window !== "undefined") {
        const currentScrollY = window.scrollY ?? 0;
        const targetScrollY = Math.max(topY, currentScrollY + anchorDelta);
        const scrollDelta = targetScrollY - currentScrollY;
        if (scrollDelta !== 0) {
          adjustWindowScroll(scrollDelta);
        }
      }
    } finally {
      this.#isLoading = false;
    }
  }

  /**
   * Blurs `document.activeElement` if focus resides on or inside any element
   * being recycled so coordinate updates do not trigger browser focus jumps.
   *
   * @param recycled {HTMLElement[]}
   * @return {void}
   */
  #blurActiveInRecycled(recycled) {
    const activeElement =
      typeof document !== "undefined" ? document.activeElement : null;
    if (!activeElement || typeof activeElement.blur !== "function") {
      return;
    }
    const containsTarget = (root, target) => {
      if (root === target) {
        return true;
      }
      if (typeof root?.contains === "function") {
        return root.contains(target);
      }
      if (Array.isArray(root?.children)) {
        return root.children.some((child) => containsTarget(child, target));
      }
      return false;
    };
    if (recycled.some((el) => containsTarget(el, activeElement))) {
      document.activeElement.blur();
    }
  }

  /**
   * 1. Recycles elements from top or bottom
   * 2. Updates absolute position of elements and observers
   *
   * @param direction {"up" | "down"}
   * @param count {number}
   * @return {{ prependedHeight: number, anchorDelta: number, topY: number }}
   */
  #updateElement(direction, count = this.props.pageSize) {
    const poolLength = this.pool.length;
    if (poolLength === 0) {
      return { prependedHeight: 0, anchorDelta: 0, topY: 0 };
    }
    const container = this.#getContainer();
    const [topObserver, bottomObserver] = this.#getObservers();
    const yValues = new Array(poolLength);
    const shouldTransform = new Array(poolLength);
    for (let i = 0; i < poolLength; i++) {
      const el = this.pool[i];
      const cached = this.#cardSizes.get(el);
      if (cached && cached.y !== undefined) {
        yValues[i] = cached.y;
      } else {
        const currentY = y(el);
        yValues[i] = currentY == null ? null : +currentY;
      }
      if (cached && cached.transformedY !== undefined) {
        shouldTransform[i] = cached.transformedY !== null;
      } else {
        shouldTransform[i] = Boolean(el.style.transform);
      }
    }

    const lastIndex = poolLength - 1;
    const recycledStart = poolLength - this.props.pageSize;
    const isPoolFull =
      poolLength >= this.poolLimit &&
      recycledStart > 0 &&
      yValues[recycledStart - 1] != null;

    const start =
      direction === "down"
        ? isPoolFull
          ? recycledStart
          : 0
        : Math.min(count - 1, lastIndex);
    const end = direction === "down" ? poolLength : 0;

    // Phase 1: Batch DOM geometry reads before any style or attribute mutations
    const verticalMargin =
      this.#cachedMargin ??
      (this.#cachedMargin = getVerticalMargin(this.pool[0]));
    const heights = new Array(poolLength);
    if (direction === "down") {
      for (let i = Math.max(0, start - 1); i < end; i++) {
        heights[i] = this.#getCardHeight(this.pool[i]);
      }
    } else {
      for (let i = end; i <= start; i++) {
        heights[i] = this.#getCardHeight(this.pool[i]);
      }
    }
    if (heights[lastIndex] === undefined) {
      heights[lastIndex] = this.#getCardHeight(this.pool[lastIndex]);
    }
    if (!this.#observerHeights) {
      this.#observerHeights = {
        top: topObserver ? topObserver.getBoundingClientRect().height : 0,
        bottom: bottomObserver
          ? bottomObserver.getBoundingClientRect().height
          : 0,
      };
    }
    const { top: topObserverHeight, bottom: bottomObserverHeight } =
      this.#observerHeights;

    // Phase 2: Compute target vertical positions in memory
    let prependedHeight = 0;
    let anchorDelta = 0;
    let writeEnd = start;

    if (direction === "down") {
      for (let i = start; i < end; i++) {
        if (i === 0 || yValues[i - 1] == null) {
          yValues[i] = 0;
        } else {
          yValues[i] = yValues[i - 1] + (heights[i - 1] + verticalMargin);
          shouldTransform[i] = true;
        }
      }
    } else {
      for (let i = end; i <= start; i++) {
        prependedHeight += heights[i] + verticalMargin;
      }
      const anchorIndex = start + 1;
      const hasAnchor =
        anchorIndex < poolLength && yValues[anchorIndex] != null;
      const previousAnchorY = hasAnchor ? yValues[anchorIndex] : 0;
      const firstY =
        !hasAnchor || this.start === 0
          ? 0
          : Math.max(0, previousAnchorY - prependedHeight);

      yValues[end] = firstY;
      if (hasAnchor || firstY !== 0) {
        shouldTransform[end] = true;
      }
      for (let i = end + 1; i <= start; i++) {
        yValues[i] = yValues[i - 1] + (heights[i - 1] + verticalMargin);
        shouldTransform[i] = true;
      }

      if (hasAnchor) {
        const newAnchorY = firstY + prependedHeight;
        anchorDelta = newAnchorY - previousAnchorY;
        if (anchorDelta !== 0) {
          writeEnd = lastIndex;
          for (let i = anchorIndex; i <= lastIndex; i++) {
            if (yValues[i] != null) {
              yValues[i] = Math.max(0, yValues[i] + anchorDelta);
              shouldTransform[i] = true;
            }
          }
        }
      }
    }

    const bottomObserverY =
      yValues[lastIndex] + heights[lastIndex] + verticalMargin;
    const requiredHeight =
      topObserverHeight + bottomObserverY + bottomObserverHeight;

    // Phase 3: Batch DOM attribute, transform, and container height writes
    if (direction === "down") {
      for (let i = start; i < end; i++) {
        const current = this.pool[i];
        const yPos = yValues[i];
        let cached = this.#cardSizes.get(current);
        if (!cached) {
          cached = {
            inlineSize: undefined,
            blockSize: undefined,
            dirty: false,
            y: undefined,
            transformedY: undefined,
          };
          this.#cardSizes.set(current, cached);
        }
        if (cached.y !== yPos) {
          y(current, yPos);
          cached.y = yPos;
        }
        if (shouldTransform[i]) {
          if (cached.transformedY !== yPos) {
            current.style.transform = `translateY(${yPos}px)`;
            cached.transformedY = yPos;
          }
        } else if (cached.transformedY === undefined) {
          cached.transformedY = null;
        }
      }
    } else {
      for (let i = writeEnd; i >= end; i--) {
        const current = this.pool[i];
        const yPos = yValues[i];
        let cached = this.#cardSizes.get(current);
        if (!cached) {
          cached = {
            inlineSize: undefined,
            blockSize: undefined,
            dirty: false,
            y: undefined,
            transformedY: undefined,
          };
          this.#cardSizes.set(current, cached);
        }
        if (cached.y !== yPos) {
          y(current, yPos);
          cached.y = yPos;
        }
        if (shouldTransform[i]) {
          if (cached.transformedY !== yPos) {
            current.style.transform = `translateY(${yPos}px)`;
            cached.transformedY = yPos;
          }
        } else if (cached.transformedY === undefined) {
          cached.transformedY = null;
        }
      }
    }

    const topY = yValues[0];
    if (topObserver && this.#topObserverY !== topY) {
      topObserver.style.transform = `translateY(${topY}px)`;
      this.#topObserverY = topY;
    }
    if (bottomObserver && this.#bottomObserverY !== bottomObserverY) {
      bottomObserver.style.transform = `translateY(${bottomObserverY}px)`;
      this.#bottomObserverY = bottomObserverY;
    }
    if (container && requiredHeight !== this.#appliedContainerHeight) {
      this.#appliedContainerHeight = requiredHeight;
      const nextHeight = `${requiredHeight}px`;
      container.style.minHeight = nextHeight;
      container.style.height = nextHeight;
    }

    return {
      prependedHeight,
      anchorDelta,
      topY,
    };
  }

  /**
   * @return {void}
   */
  #updateData(elements, data) {
    for (let i = 0; i < elements.length; i++) {
      if (data?.[i] !== undefined) {
        const el = elements[i];
        this.props.updateTemplate(el, data[i]);
        const cached = this.#cardSizes.get(el);
        if (cached) {
          cached.dirty = true;
        } else {
          this.#cardSizes.set(el, { dirty: true });
        }
      }
    }
  }
}
