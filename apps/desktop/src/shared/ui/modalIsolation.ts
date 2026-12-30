// Modal portals are sibling layers with the same stacking level. Their DOM
// order determines the visible layer, including when multiple layers mount in
// one React commit. Keep every covered dialog out of keyboard and AX navigation.
const layers = new Set<HTMLElement>();
const backgrounds = new Map<HTMLElement, { previousInert: boolean; isolated: boolean }>();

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
  for (const [background, registration] of backgrounds) {
    if (top) {
      if (!registration.isolated) {
        registration.previousInert = background.inert;
        registration.isolated = true;
      }
      background.inert = true;
    } else if (registration.isolated) {
      background.inert = registration.previousInert;
      registration.isolated = false;
    }
  }
}

// Register only the ordinary application page, not a body/root that contains
// the native window frame or active modal/popover portals.
export function registerModalBackground(background: HTMLElement | null) {
  if (!background) return;
  const previous = backgrounds.get(background);
  const registration = { previousInert: previous?.previousInert ?? false, isolated: previous?.isolated ?? false };
  backgrounds.set(background, registration);
  updateIsolation();
  return () => {
    if (backgrounds.get(background) !== registration) return;
    backgrounds.delete(background);
    if (registration.isolated) background.inert = registration.previousInert;
  };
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
