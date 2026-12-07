export const MARGIN = 16;

/**
 * Resolves the root `--virtual-card-gap` CSS custom property in pixels using
 * `getComputedStyle(document.documentElement)`, falling back to `2 * MARGIN`
 * (or the provided fallback) when unavailable.
 *
 * @param rootElement {Element | null | undefined}
 * @param fallback {number}
 * @returns {number}
 */
export function getVirtualCardGap(
  rootElement = typeof document !== "undefined"
    ? document.documentElement
    : null,
  fallback = 2 * MARGIN,
) {
  if (typeof getComputedStyle === "function" && rootElement) {
    const rootStyle = getComputedStyle(rootElement);
    const rootFontSize = parseFloat(rootStyle?.fontSize);
    const baseFontSize =
      Number.isFinite(rootFontSize) && rootFontSize > 0 ? rootFontSize : MARGIN;
    const rawGap = rootStyle?.getPropertyValue?.("--virtual-card-gap")?.trim();
    if (rawGap) {
      const value = parseFloat(rawGap);
      if (Number.isFinite(value) && value >= 0) {
        if (rawGap.endsWith("rem")) {
          return value * baseFontSize;
        }
        if (rawGap.endsWith("px") || value === 0) {
          return value;
        }
      }
    }
    if (Number.isFinite(rootFontSize) && rootFontSize > 0) {
      return 2 * rootFontSize;
    }
  }
  return fallback;
}

/**
 * @return {HTMLElement | null}
 */
export function getList() {
  return document.getElementById("virtual-list");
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
