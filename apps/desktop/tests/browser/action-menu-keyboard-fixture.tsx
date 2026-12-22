import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ActionMenu } from "../../src/shared/ui/ActionMenu";

function Fixture() {
  const [events, setEvents] = useState<string[]>([]);
  const record = (id: string) => () => setEvents((previous) => [...previous, id]);

  return <>
    <button type="button">Before mock menu</button>
    <ActionMenu label="Mock menu" items={[
      { id: "text", type: "text", label: "Mock group" },
      { id: "disabled", label: "Unavailable action", disabled: true, onSelect: record("disabled") },
      { id: "first", label: "First action", onSelect: record("first") },
      { id: "second", label: "Second action", onSelect: record("second") },
    ]} />
    <button type="button">After mock menu</button>
    <ActionMenu label="All unavailable" items={[
      { id: "none", label: "Not available", disabled: true, onSelect: record("unexpected") },
    ]} />
    <button type="button">After unavailable menu</button>
    <ActionMenu label="Disabled trigger" disabled items={[
      { id: "blocked", label: "Blocked action", onSelect: record("blocked") },
    ]} />
    <output aria-label="Mock selections">{events.join(",")}</output>
  </>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
