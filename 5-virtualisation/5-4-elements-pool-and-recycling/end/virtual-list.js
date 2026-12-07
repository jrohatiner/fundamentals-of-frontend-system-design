import { intersectionObserver } from "../../../utils/observer.js";
import { MARGIN, getList, y } from "../../../utils/virtual-list-helpers.js";

const getObservers = () => [
  document.getElementById("top-observer"),
  document.getElementById("bottom-observer"),
];

export class VirtualList {
  #hasMore = true;
  #isLoading = false;
  #generation = 0;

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
   * Disconnects active observers across re-renders or teardown.
   * @returns {void}
   */
  destroy() {
    this.#generation++;
    this.observer?.disconnect?.();
    this.observer = null;
    this.#isLoading = false;
  }

  /**
   * Renders the content to the provided root container and runs
   * any additional side effects
   * @returns void
   */
  render() {
    this.destroy();
    this.start = 0;
    this.end = 0;
    this.pool = [];
    this.#hasMore = true;
    this.root.innerHTML = this.toHTML();
    this.#effect();
  }

  /**
   * Registers Events / Observers, this function is run after initial render
   * @returns void
   */
  #effect() {
    this.observer?.disconnect?.();
    this.observer = intersectionObserver(
      getObservers(),
      this.#handleIntersection(),
      {},
    );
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
          if (id === "top-observer") {
            void this.#handleTopObserver();
          } else if (id === "bottom-observer" && this.#hasMore) {
            void this.#handleBottomObserver().catch(() => {});
          }
        }
      }
    };
  }

  /**
   * Handles Top Observer Intersection event
   * @returns Promise<void>
   */
  #handleTopObserver() {}

  /**
   * Handles Bottom Observer Intersection event
   * @returns Promise<void>
   */
  async #handleBottomObserver() {
    if (!this.#hasMore || this.#isLoading) {
      return;
    }
    const generation = this.#generation;
    this.#isLoading = true;
    const [, bottomObserver] = getObservers();
    if (bottomObserver) {
      bottomObserver.textContent = "Loading";
    }
    try {
      const [list] = [getList()];
      const data = await this.props.getPage(this.end);
      if (generation !== this.#generation) {
        return;
      }
      if (!Array.isArray(data) || data.length === 0) {
        this.#hasMore = false;
        if (bottomObserver) {
          bottomObserver.textContent = "End of feed";
          this.observer?.unobserve?.(bottomObserver);
        }
        return;
      }
      if (data.length < this.props.pageSize) {
        this.#hasMore = false;
        if (bottomObserver) {
          bottomObserver.textContent = "End of feed";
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
      if (this.#hasMore && bottomObserver) {
        bottomObserver.textContent = "Bottom Observer";
      }
    } finally {
      if (generation === this.#generation) {
        this.#isLoading = false;
        if (
          this.#hasMore &&
          bottomObserver &&
          bottomObserver.textContent === "Loading"
        ) {
          bottomObserver.textContent = "Bottom Observer";
        }
      }
    }
  }

  /**
   * 1. Recycles elements from top or bottom
   * 2. Updates absolute position of elements and observers
   *
   * @param direction {"up" | "down"}
   * @return {void}
   */
  #updateElement(direction) {
    if (this.pool.length === 0) {
      return;
    }
    const [topObserver, bottomObserver] = getObservers();
    const start = 0,
      end = this.pool.length;
    for (let index = start; index < end; index++) {
      const [prev, current] = [this.pool.at(index - 1), this.pool[index]];
      if (y(prev) == null) {
        y(current, "0");
      } else {
        const previousHeight = prev.getBoundingClientRect().height;
        const yPos = y(current, +y(prev) + (previousHeight + 2 * MARGIN));
        current.style.transform = `translateY(${yPos}px)`;
      }
    }
    if (topObserver) {
      topObserver.style.transform = `translateY(${y(this.pool[0])}px)`;
    }
    const lastElement = this.pool.at(-1);
    const bottomObserverY =
      +y(this.pool.at(-1)) +
      lastElement.getBoundingClientRect().height +
      MARGIN * 2;
    if (bottomObserver) {
      bottomObserver.style.transform = `translateY(${bottomObserverY}px)`;
    }
  }

  /**
   * @return {void}
   */
  #updateData(elements, data) {
    for (let i = 0; i < elements.length; i++) {
      if (data?.[i] !== undefined) {
        this.props.updateTemplate(elements[i], data[i]);
      }
    }
  }
}
