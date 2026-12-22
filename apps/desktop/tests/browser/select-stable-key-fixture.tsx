import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Select, type SelectOption } from "/src/shared/ui/Select";

const initial = [
  { value: "start", label: "Synthetic initial value" },
  { value: "duplicate-left", label: "Synthetic repeated label" },
  { value: "duplicate-right", label: "Synthetic repeated label" },
];
const writes: string[] = [];
function Fixture() {
  const [value, setValue] = useState("start");
  const [options, setOptions] = useState<SelectOption[]>(initial);
  window.selectStableKeyFixture = {
    writes,
    order: options.map(option => option.value),
    reorderLabels: () => setOptions([initial[0], initial[2], initial[1]]),
    clearOptions: () => setOptions([]),
  };
  return <div style={{ padding: 32, width: 260 }}>
    <Select value={value} options={options} ariaLabel="Synthetic keyboard selector" onChange={(next) => {
      writes.push(next);
      setValue(next);
    }} />
  </div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
