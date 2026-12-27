import type { ModelSelectOption } from "../../shared/ui/ModelSelect";

export type CommitModelOption = ModelSelectOption & {
  // Present only on ordinary accepted models, in current catalogue order.
  cataloguePosition?: number;
  identityPrefix?: string;
};

export function distinguishCommitModelChoices(options: readonly CommitModelOption[]): CommitModelOption[] {
  const ordinaryChoices = new Map<string, Map<string, Set<string>>>();
  const prefixKey = (label: string) => label.normalize("NFKC").replace(/\s+/g, " ").trim();
  const occupiedLabels = new Set(options.map(option => prefixKey(option.label)));
  for (const option of options) {
    if (option.cataloguePosition === undefined) continue;
    let labels = ordinaryChoices.get(option.group);
    if (!labels) ordinaryChoices.set(option.group, labels = new Map());
    let values = labels.get(option.label);
    if (!values) labels.set(option.label, values = new Set());
    values.add(option.value);
  }
  return options.map(option => {
    const position = option.cataloguePosition;
    const collisions = ordinaryChoices.get(option.group)?.get(option.label)?.size ?? 0;
    if (position === undefined || collisions < 2) return option;
    // Keep the distinguishing public position at the visible leading edge.
    // Literal user-supplied prefixes or other existing labels stay unchanged.
    let suffix = 0;
    let prefix = "#" + position + " · ";
    while ([...occupiedLabels].some(label => label.startsWith(prefixKey(prefix)))) {
      prefix = "#" + position + "." + (++suffix) + " · ";
    }
    const label = prefix + option.label;
    occupiedLabels.add(prefixKey(label));
    return { ...option, label, identityPrefix: prefix };
  });
}
