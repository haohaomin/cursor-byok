import {createRoot} from "react-dom/client";
import {JsonEditor} from "../../src/shared/ui/JsonEditor";

// Synthetic read-only data; no call records or backend requests.
export function showReadOnly(node: HTMLElement) {
  createRoot(node).render(<JsonEditor ariaLabel="Read-only fixture JSON" value={'{"note":"display only"}'} readOnly />);
}
