// Preserve the first match for a value even if a caller supplies duplicate
// option identities. Virtual indices count group headers; option indices do not.
export function buildModelSelectLookup<T extends { value: string }>(
  items: readonly ({ kind: "group" } | { kind: "option"; option: T })[],
): { orderedOptions: T[]; firstByValue: Map<string, { itemIndex: number; orderIndex: number }> } {
  const orderedOptions: T[] = [];
  const firstByValue = new Map<string, { itemIndex: number; orderIndex: number }>();
  items.forEach((item, itemIndex) => {
    if (item.kind !== "option") return;
    const value = item.option.value;
    if (!firstByValue.has(value)) firstByValue.set(value, { itemIndex, orderIndex: orderedOptions.length });
    orderedOptions.push(item.option);
  });
  return { orderedOptions, firstByValue };
}
