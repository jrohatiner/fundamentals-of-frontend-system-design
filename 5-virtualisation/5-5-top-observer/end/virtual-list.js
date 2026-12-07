import {
  intersectionObserver,
  resizeObserver,
} from "../../../utils/observer.js";
import { MARGIN, getList, y } from "../../../utils/virtual-list-helpers.js";

const getObservers = () => [
  document.getElementById("top-observer"),
  document.getElementById("bottom-observer"),
];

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
  #resizeObserver = null;
  #cardSizes = new WeakMap();
  #rafId = null;
  #observers = null;
  #cachedMargin = null;
  #topObserverY = null;
  #bottomObserverY = null;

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
    this.#cardSizes = new WeakMap();
    this.#cachedMargin = null;
    this.#topObserverY = null;
    this.#bottomObserverY = null;
    this.root.innerHTML = this.toHTML();
    this.#observers = getObservers();
    this.#effect();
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
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const id = entry.target.id;
          if (id === "top-observer" && this.start > 0) {
            void this.#handleTopObserver();
          } else if (id === "bottom-observer") {
            void this.#handleBottomObserver();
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
   * Recalculates card and observer translateY offsets while batching reads before writes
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

    // Phase 2: Compute target vertical positions in memory
    const targetY = new Array(positionedCount);
    targetY[0] = this.start === 0 ? 0 : currentYValues[0];
    for (let i = 1; i < positionedCount; i++) {
      targetY[i] = targetY[i - 1] + heights[i - 1] + verticalMargin;
    }
    const lastIdx = positionedCount - 1;
    const bottomObserverY =
      targetY[lastIdx] + heights[lastIdx] + verticalMargin;

    // Phase 3: Batch DOM attribute and transform writes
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
  }

  /**
   * Registers Events / Observers, this function is run after initial render
   * @returns void
   */
  #effect() {
    intersectionObserver(this.#getObservers(), this.#handleIntersection(), {});
    this.#resizeObserver = resizeObserver(this.pool, this.#handleResize());
  }

  /**
   * Handles Bottom Observer Intersection event
   * @returns Promise<void>
   */
  async #handleBottomObserver() {
    const list = getList();
    const data = await this.props.getPage(this.end++);
    if (!data?.length) {
      this.end--;
      return;
    }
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
      this.pool = [...unchanged, ...recycled];
      this.#updateData(recycled, data);
      this.start++;
    }
    this.#updateElement("down");
  }

  /**
   * Handles Top Observer Intersection event
   * @returns Promise<void>
   */
  async #handleTopObserver() {
    const data = await this.props.getPage(--this.start);
    const [recycled, unchanged] = [
      this.pool.slice(this.props.pageSize, this.pool.length),
      this.pool.slice(0, this.props.pageSize),
    ];
    this.pool = [...recycled, ...unchanged];
    this.#updateData(recycled, data);
    this.#updateElement("up");
    this.end--;
  }

  /**
   * 1. Recycles elements from top or bottom
   * 2. Updates absolute position of elements and observers
   *
   * @param direction {"up" | "down"}
   * @return {void}
   */
  #updateElement(direction) {
    const poolLength = this.pool.length;
    if (poolLength === 0) {
      return;
    }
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
        : Math.min(this.props.pageSize - 1, lastIndex);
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
      const measureEnd = Math.min(lastIndex, start + 1);
      for (let i = 0; i <= measureEnd; i++) {
        heights[i] = this.#getCardHeight(this.pool[i]);
      }
    }
    if (heights[lastIndex] === undefined) {
      heights[lastIndex] = this.#getCardHeight(this.pool[lastIndex]);
    }

    // Phase 2: Compute target vertical positions in memory
    let shiftedAll = false;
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
      for (let i = start; i >= end; i--) {
        if (i + 1 >= poolLength || yValues[i + 1] == null) {
          yValues[i] = 0;
        } else {
          yValues[i] = yValues[i + 1] - (heights[i] + verticalMargin);
          shouldTransform[i] = true;
        }
      }
      if (yValues[0] < 0) {
        const underflowShift = -yValues[0];
        for (let i = 0; i <= lastIndex; i++) {
          if (yValues[i] != null) {
            yValues[i] += underflowShift;
            shouldTransform[i] = true;
          }
        }
        shiftedAll = true;
      }
    }

    // Phase 3: Batch DOM attribute and transform writes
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
      const writeStart = shiftedAll ? lastIndex : start;
      for (let i = writeStart; i >= end; i--) {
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
    const bottomObserverY =
      yValues[lastIndex] + heights[lastIndex] + verticalMargin;
    if (bottomObserver && this.#bottomObserverY !== bottomObserverY) {
      bottomObserver.style.transform = `translateY(${bottomObserverY}px)`;
      this.#bottomObserverY = bottomObserverY;
    }
  }

  /**
   * @return {void}
   */
  #updateData(elements, data) {
    for (let i = 0; i < elements.length; i++) {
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
