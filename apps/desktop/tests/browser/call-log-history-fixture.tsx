import { useState } from "react";
import { createRoot } from "react-dom/client";
import { initializeI18n } from "/src/i18n/store";
import { DataTable } from "/src/shared/ui/DataTable";
import { TooltipProvider } from "/src/shared/ui/Tooltip";
import "/src/styles/globals.scss";

type LogRow = { id: string };
const generate = (source: string, newest: number, total = 100): LogRow[] =>
  Array.from({ length: total }, (_, offset) => ({ id: source + "-" + (newest - offset) }));
const columns = [{ key: "id", header: "Call ID", render: (row: LogRow) => row.id }];
const liveByDefault = new URLSearchParams(window.location.search).has("default");

function Fixture() {
  const [origin, setOrigin] = useState("alpha");
  const [rows, setRows] = useState(generate("alpha", 100));
  return <>
    <button onClick={() => setRows(generate(origin, 101))}>New live call</button>
    <button onClick={() => { setOrigin("beta"); setRows(generate("beta", 100)); }}>Switch filtered source</button>
    <button onClick={() => setRows([])}>Confirmed clear</button>
    <DataTable rows={rows} columns={columns} rowKey={(row) => row.id} historyScope={liveByDefault ? undefined : origin} />
  </>;
}

localStorage.setItem("cursor-byok.locale", "zh-CN");
initializeI18n();
createRoot(document.getElementById("root")!).render(<TooltipProvider><Fixture /></TooltipProvider>);
