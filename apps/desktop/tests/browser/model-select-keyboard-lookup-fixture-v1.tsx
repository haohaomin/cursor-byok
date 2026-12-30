// Test-only standalone ordinary ModelSelect. No application or transport.
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ModelSelect, type ModelSelectOption } from "../../src/shared/ui/ModelSelect";
import { setRuntimeLocale } from "../../src/i18n/runtime";
import "../../src/styles/globals.scss";

const marker = "model-select-keyboard-lookup-v1";
const N = 2048;
type Spec = { id: string; label: string; group: string };
const originals: Spec[] = Array.from({ length: N }, (_, i) => ({
  id: "row-" + String(i).padStart(4, "0"),
  label: "Fictional option " + String(i).padStart(4, "0"),
  group: "Fictional group " + String(Math.floor(i / 128)).padStart(2, "0"),
}));
const revised = [{ id: "revised-first", label: "Revised fictional first", group: originals[0].group },
  originals[0], ...originals.slice(2, N - 2), originals[N - 1], originals[N - 2]];
function requireNeutral() {
  if (location.pathname !== "/__byok-api__/__fixture_bootstrap__" ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) ||
      document.documentElement.dataset.fixtureBootstrap !== marker ||
      "__TAURI_INTERNALS__" in window || document.querySelector("[data-model-lookup-host]")) {
    throw Error("Exact neutral ordinary ModelSelect fixture required");
  }
}
export function mount(mode: "single" | "multiple") {
  requireNeutral();
  if (mode !== "single" && mode !== "multiple") throw Error("Invalid synthetic scene");
  setRuntimeLocale("en-US");
  document.documentElement.lang = "en-US";
  document.documentElement.dataset.theme = "default-dark";
  const counts = [0, 0];
  let generation = 0, commits = 0, changes = 0;
  let replace: (() => void) | null = null;
  const make = (specs: Spec[], phase: number): ModelSelectOption[] => specs.map(spec => Object.freeze({
    get value() { counts[phase]++; return spec.id; },
    label: spec.label,
    group: spec.group,
  }));
  const initialOptions = make(originals, 0);
  const revisedOptions = make(revised, 1);
  const empty: string[] = [];
  // The original first value remains present in the revised roster (at index
  // one), so this is a navigation comparison, not a missing-selection test.
  const singleValue = originals[0].id;
  const host = document.createElement("div");
  host.dataset.modelLookupHost = mode;
  Object.assign(host.style, { margin: "24px", width: "360px" });
  document.body.replaceChildren(host);
  function Fixture() {
    const [phase, setPhase] = useState(0);
    useLayoutEffect(() => { generation = phase; commits++; });
    useLayoutEffect(() => {
      replace = () => flushSync(() => setPhase(1));
      return () => { replace = null; };
    }, []);
    const options = phase === 0 ? initialOptions : revisedOptions;
    return <>
      {mode === "multiple"
        ? <ModelSelect mode="multiple" label="Fictional keyboard catalogue" value={empty} options={options} onChange={() => { changes++; }} />
        : <ModelSelect mode="single" label="Fictional keyboard catalogue" value={singleValue} options={options} onChange={() => { changes++; }} />}
      <button type="button" data-model-lookup-neighbor="" style={{ marginTop: 16 }} onClick={() => { changes++; }}>Fictional next control</button>
    </>;
  }
  const root = createRoot(host);
  flushSync(() => root.render(<Fixture />));
  return {
    snapshot: () => ({ mode, generation, commits, count: N, reads: counts[0] + counts[1], generationReads: [...counts], changes }),
    replace: () => {
      if (!replace || generation !== 0 || host.querySelector('[aria-expanded="true"]')) throw Error("Replace only the closed local catalogue once");
      replace();
    },
    dispose: () => { root.unmount(); host.remove(); },
  };
}
requireNeutral();
Object.defineProperty(window, "__modelSelectLookupMount", { value: mount, writable: false, configurable: false });
