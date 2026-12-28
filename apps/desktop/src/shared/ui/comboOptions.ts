// Both the displayed catalogue and its first matching option use the exact
// same trim, locale-lowercase and substring predicate. Keep original order.
function comboPredicate(value: string) {
  const query = value.trim().toLocaleLowerCase();
  return (option: string) => !query || option.toLocaleLowerCase().includes(query);
}

export function matchingComboOptions(options: readonly string[], value: string) {
  return options.filter(comboPredicate(value));
}

export function firstMatchingComboOption(options: readonly string[], value: string) {
  return options.find(comboPredicate(value));
}
