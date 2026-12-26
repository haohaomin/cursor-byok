// Modal portals are sibling layers with the same stacking level. Their DOM
// order determines the visible layer, including when multiple layers mount in
// one React commit. Keep every covered dialog out of keyboard and AX navigation.
const layers = new Set<HTMLElement>();

let top: HTMLElement | undefined;

export function topDialog() {
  return top;
}

function updateIsolation() {
  top = undefined;
  for (const layer of layers) {
    if (layer.isConnected && (!top || top.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      top = layer;
    }
  }
  for (const layer of layers) {
    layer.inert = layer !== top;
  }
}

export function registerModalLayer(layer: HTMLElement) {
  layers.add(layer);
  updateIsolation();
  return () => {
    layers.delete(layer);
    layer.inert = false;
    // Layout cleanup runs before the modal's passive focus restoration. The
    // opener in the newly exposed dialog must be focusable again by then.
    updateIsolation();
  };
}
