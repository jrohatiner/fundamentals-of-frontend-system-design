import { intersectionObserver } from "../../../utils/observer.js";
function getObservers() {
  return [
    document.getElementById("bottom-observer"),
    document.getElementById("top-observer"),
  ];
}
function getList() {
  return document.getElementById("virtual-list");
}

/**
 * Part 4 - Creating element pool - Preparation phase
 *
 * 1. Create an array - pool - as a state variable
 * 2. Define poolLimit variable which is equal pageSize * 2
 * 3. Update #handleBottomObserver
 *   - When pool size exceeds limit - push items [0, pageSize] to the end
 *   - Update items with a new method - updateData - it should cycle through elements that were moved
 *     and call the template update callback
 *   - Increase -start- counter by 1 since we moved to page + 1
 */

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
    this.root = root;
    this.start = 0;
    this.end = 0;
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
   * Handles Bottom Observer Intersection event
   * @returns Promise<void>
   */
  async #handleBottomObserver() {
    if (!this.#hasMore || this.#isLoading) {
      return;
    }
    const generation = this.#generation;
    this.#isLoading = true;
    const bottomObserver = document.getElementById("bottom-observer");
    if (bottomObserver) {
      bottomObserver.textContent = "Loading";
    }
    try {
      const list = getList();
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
      this.end++;
      const fragment = new DocumentFragment();
      data
        .map((datum) =>
          this.props.getTemplate.length >= 2
            ? this.props.getTemplate(undefined, datum)
            : this.props.getTemplate(datum),
        )
        .forEach((el) => fragment.appendChild(el));
      list.appendChild(fragment);
      if (
        typeof this.props.pageSize === "number" &&
        data.length < this.props.pageSize
      ) {
        this.#hasMore = false;
        if (bottomObserver) {
          bottomObserver.textContent = "End of feed";
          this.observer?.unobserve?.(bottomObserver);
        }
      } else if (bottomObserver) {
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
   * Handles Top Observer Intersection event
   * @returns Promise<void>
   */
  #handleTopObserver() {}
}
