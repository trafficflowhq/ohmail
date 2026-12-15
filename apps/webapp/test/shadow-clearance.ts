/**
 * Measure element box shadows against rectangular clips inside the window.
 * Excludes pseudo-elements, filters, outlines, masks and overflow-clip-margin.
 * Content visibility contains descendant paint. A clip margin cannot protect it on every engine.
 */
export function clippedShadows(selector?: string | void): string[] {
  const failures = new Set<string>();
  const name = (node: Element) => [node.localName, ...node.classList].join(".");
  const sides = ["left", "right", "top", "bottom"];
  for (const element of document.querySelectorAll(selector || "*")) {
    const shadow = getComputedStyle(element).boxShadow;
    if (shadow === "none" || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      continue;
    const box = element.getBoundingClientRect();
    if (
      !box.width ||
      !box.height ||
      box.right <= 0 ||
      box.left >= innerWidth ||
      box.bottom <= 0 ||
      box.top >= innerHeight
    )
      continue;

    // Computed colours can contain commas. Each outer layer has four resolved lengths.
    const reach = [0, 0, 0, 0];
    for (const layer of shadow.split(/,(?![^(]*\))/)) {
      if (layer.includes("inset") || layer.includes("rgba(0, 0, 0, 0)")) continue;
      const [x, y, blur, spread] = Array.from(layer.matchAll(/(-?[\d.]+)px/g), (m) => Number(m[1]));
      const radius = blur + spread;
      [radius - x, radius + x, radius - y, radius + y].forEach((distance, i) => {
        reach[i] = Math.max(reach[i], distance);
      });
    }

    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.display === "contents") continue;
      const paint = style.contentVisibility === "auto" || /\b(paint|strict|content)\b/.test(style.contain) || style.clipPath !== "none";
      const horizontal = paint || style.overflowX !== "visible";
      const vertical = paint || style.overflowY !== "visible";
      if (!horizontal && !vertical) continue;
      // Measure the scrollport, excluding classic scrollbar gutters and borders.
      const rect = parent.getBoundingClientRect();
      const left = rect.left + parent.clientLeft;
      const top = rect.top + parent.clientTop;
      const right = left + parent.clientWidth;
      const bottom = top + parent.clientHeight;
      if (box.right <= left || box.left >= right || box.bottom <= top || box.top >= bottom) break;
      const inside = [
        horizontal && left > 0,
        horizontal && right < innerWidth,
        vertical && top > 0,
        vertical && bottom < innerHeight,
      ];
      const gaps = [box.left - left, right - box.right, box.top - top, bottom - box.bottom];
      gaps.forEach((gap, i) => {
        // A row already scrolling past an edge has no exposed shadow on that side.
        if (inside[i] && gap >= -0.5 && gap + 0.5 < reach[i]) {
          failures.add(
            `${name(element)} inside ${name(parent)} at ${sides[i]} needs ${reach[i]}px, has ${gap.toFixed(1)}px`,
          );
        }
      });
    }
  }
  return [...failures];
}
