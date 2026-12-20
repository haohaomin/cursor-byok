import { useMemo } from "react";
import type { AliasInput, AliasSource } from "../../shared/api";
import type { ModelSelectOption } from "../../shared/ui/ModelSelect";

export function useAliasSourceOptions(options: ModelSelectOption[], targets: AliasInput["targets"], sourceId: (source: AliasSource) => string | null) {
  const deletedLabel = t("来源已删除");
  const missingGroup = t("来源不可用");
  return useMemo(() => {
    const byValue = new Map<string, ModelSelectOption>();
    // Preserve the previous first-match behavior if an option occurs twice.
    for (const option of options) if (!byValue.has(option.value)) byValue.set(option.value, option);
    const allOptions = [...options];
    const selected = targets.map((target) => {
      const id = sourceId(target.source);
      const value = id || `missing:${target.id}`;
      if (!byValue.has(value)) {
        const option = { value, label: id || deletedLabel, group: missingGroup };
        allOptions.push(option);
        byValue.set(value, option);
      }
      return value;
    });
    return { selected, allOptions, byValue };
  }, [options, targets, sourceId, deletedLabel, missingGroup]);
}
