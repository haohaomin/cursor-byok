type ExistingFilterChoice = { value: string; label: string; group: string };
type UnavailableFilterChoice = { value: string; label: string; group: string };

const visibleKey = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();

export function unavailableOrdinaryModelFilterOptions(
  options: readonly ExistingFilterChoice[],
  retainedIds: readonly string[],
  unavailable: string,
): UnavailableFilterChoice[] {
  const known = new Set(options.map(option => option.value));
  const occupiedPrefixes = new Set<string>();
  const occupiedGroupNames = new Set<string>();
  const occupiedGroupPrefixes = new Set<string>();
  // Reserve existing literal leading ordinal cues, including compatibility
  // characters and collapsed whitespace, without rescanning the whole menu
  // for every missing choice.
  const ordinalCue = /^(#\d+(?:\.\d+)? ·)/u;
  for (const option of options) {
    const prefix = ordinalCue.exec(visibleKey(option.label))?.[1];
    if (prefix) occupiedPrefixes.add(prefix);
    const groupKey = visibleKey(option.group);
    occupiedGroupNames.add(groupKey);
    const groupPrefix = ordinalCue.exec(groupKey)?.[1];
    if (groupPrefix) occupiedGroupPrefixes.add(groupPrefix);
  }

  // ModelSelect uses the exact group string for membership and its group
  // checkbox. Never join a configured or existing historical group merely
  // because its translated display name equals our unavailable label.
  let group = unavailable;
  if (occupiedGroupNames.has(visibleKey(group))) {
    let position = 1;
    let prefix = "#" + position + " ·";
    while (occupiedGroupPrefixes.has(prefix) || occupiedGroupNames.has(visibleKey(prefix + " " + unavailable))) {
      prefix = "#" + (++position) + " ·";
    }
    group = prefix + " " + unavailable;
  }

  const result: UnavailableFilterChoice[] = [];
  for (const value of new Set(retainedIds)) {
    // Ordinary model hashes are canonical lowercase 16-hex. Aliases and
    // plugin identities have their own contracts; do not add either here.
    if (!/^[0-9a-f]{16}$/.test(value) || known.has(value)) continue;
    const position = result.length + 1;
    let prefix = "#" + position + " ·";
    for (let suffix = 1; occupiedPrefixes.has(prefix); suffix++) {
      prefix = "#" + position + "." + suffix + " ·";
    }
    occupiedPrefixes.add(prefix);
    result.push({ value, label: prefix + " " + unavailable, group });
  }
  return result;
}
