// Test-only production entry. Do not mount or run app/provider code here.
import { mount } from "./virtual-range-map-allocation-fixture-v1-2";
const marker = "virtual-range-map-allocation-v1-2";
if (location.pathname !== "/__byok-api__/__fixture_bootstrap__" ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) ||
    document.documentElement.dataset.fixtureBootstrap !== marker ||
    "__TAURI_INTERNALS__" in window) {
  throw Error("Exact built neutral fixture required");
}
Object.defineProperty(window, "__rangeAllocationMount", { value: mount, writable: false, configurable: false });
