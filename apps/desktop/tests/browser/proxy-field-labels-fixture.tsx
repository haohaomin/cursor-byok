import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ProxySettingsCard } from "../../src/features/settings/ProxySettingsCard";
import type { ProxySettings, ProxySettingsInput } from "../../src/shared/api";
import { initializeI18n } from "../../src/i18n/store";
import "../../src/styles/globals.scss";

localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
initializeI18n();

const saved: ProxySettings = {
  mode: "custom", address: "", auth_enabled: true, username: "", has_password: false,
};
const emptyDraft: ProxySettingsInput = {
  mode: "custom", address: "", auth_enabled: true, username: "", password: "",
};
const fixture = { saves: 0 };
Object.assign(window, { proxyLabelsFixture: fixture });

function Fixture() {
  const [draft, setDraft] = useState(emptyDraft);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  return <>
    <button type="button" onClick={() => setSaving(old => !old)}>{saving ? "Unlock fixture" : "Lock fixture"}</button>
    <ProxySettingsCard
      settings={saved}
      draft={draft}
      editing={editing}
      saving={saving}
      onDraftChange={setDraft}
      onEdit={() => setEditing(true)}
      onCancel={() => { setDraft(emptyDraft); setEditing(false); }}
      onSave={() => { fixture.saves++; }}
    />
  </>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
