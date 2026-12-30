import type { ModelSelectOption } from "../../../shared/ui/ModelSelect";

type OrdinaryModel = { model_hash: string; model_id: string };

const labelKey = (label: string) => label.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();

function publicChoiceId(id: string, hashes: ReadonlySet<string>): string | null {
  const candidate = id.trim();
  const key = labelKey(candidate);
  // Only a short, conservative subset of an already-public model ID is
  // suitable for the leading edge of a fixed-width picker. Use a position
  // for URL-like, opaque, credential-shaped or repeated IDs instead.
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,23}$/u.test(candidate) ||
      /[0-9a-f]{16}/i.test(key) || hashes.has(key) ||
      /^(?:www\.|sk[-_]|pk[-_]|rk[-_]|ak[-_]|gh[pousr]_|xox[baprs][-_]|api[-_]?key[-_.]|token[-_.]|secret[-_.]|bearer[-_.]|AIza|ya29\.|eyJ)/i.test(key) ||
      /^[A-Za-z0-9_-]{20,}$/.test(key)) return null;
  return candidate;
}

export function distinguishOverviewModelFilterChoices(
  options: readonly ModelSelectOption[],
  models: readonly OrdinaryModel[],
): ModelSelectOption[] {
  const ordinary = new Map(models.map((model, index) => [
    model.model_hash, { id: model.model_id, position: index + 1 },
  ]));
  const hashes = new Set(models.map(model => labelKey(model.model_hash)));
  const peersByLabel = new Map<string, ModelSelectOption[]>();
  // Match the actual exact ModelSelect group. Only ordinary catalogue rows
  // are candidates; aliases, plugin rows and retained history stay unchanged.
  for (const option of options) {
    if (!ordinary.has(option.value)) continue;
    const key = JSON.stringify([option.group, labelKey(option.label)]);
    const peers = peersByLabel.get(key) ?? [];
    peers.push(option);
    peersByLabel.set(key, peers);
  }

  // All original labels, including distinct literal prefixed labels, own
  // their current text. Reserve leading prefixes too so an ellipsis does
  // not make the new discriminator look like one already in the menu.
  const occupied = new Set(options.map(option => labelKey(option.label)));
  const labels = new Map<ModelSelectOption, string>();
  for (const peers of peersByLabel.values()) {
    if (new Set(peers.map(option => option.value)).size < 2) continue;
    const idCounts = new Map<string, number>();
    for (const option of peers) {
      const key = labelKey(ordinary.get(option.value)!.id);
      idCounts.set(key, (idCounts.get(key) ?? 0) + 1);
    }
    // Distinct public IDs can still have the same leading visible cue in a
    // fixed-width menu (especially wide characters). Preserve the full safe
    // ID, but for peers with a shared early cue put catalogue position first.
    const leadingCue = (id: string) => [...labelKey(id)].slice(0, 8).join("");
    const safeIds = new Map<ModelSelectOption, string>();
    const cueCounts = new Map<string, number>();
    for (const option of peers) {
      const { id } = ordinary.get(option.value)!;
      const safeId = idCounts.get(labelKey(id)) === 1 ? publicChoiceId(id, hashes) : null;
      if (safeId === null) continue;
      safeIds.set(option, safeId);
      const cue = leadingCue(safeId);
      cueCounts.set(cue, (cueCounts.get(cue) ?? 0) + 1);
    }
    for (const option of peers) {
      const { position } = ordinary.get(option.value)!;
      const publicId = safeIds.get(option);
      const sharedCue = publicId !== undefined && (cueCounts.get(leadingCue(publicId)) ?? 0) > 1;
      const base = publicId !== undefined && !sharedCue ? publicId : "#" + position;
      let prefix = base + " · ";
      for (let suffix = 1; [...occupied].some(label => label.startsWith(labelKey(prefix))); suffix++) {
        prefix = base + "." + suffix + " · ";
      }
      const label = prefix + (sharedCue ? publicId + " · " : "") + option.label;
      occupied.add(labelKey(label));
      labels.set(option, label);
    }
  }
  return options.map(option => {
    const label = labels.get(option);
    return label === undefined ? option : { ...option, label };
  });
}
