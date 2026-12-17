//! Match handoff receipts and terminal shell events to live executions.
use super::{pb, CursorToolRuntime, ExecStage, PendingExec};
use std::collections::{BTreeMap, HashMap, HashSet};

impl CursorToolRuntime {
    /// Consume only live executions from this batch. An old detached Task can
    /// share the current tool ID, so ambiguous IDs cannot resolve either one.
    pub(crate) async fn take_interrupt_results(
        &self,
        active: &HashSet<String>,
        resolutions: Option<pb::InterruptedPendingToolCallResolutions>,
    ) -> Vec<(
        u32,
        PendingExec,
        pb::interrupted_pending_tool_call_resolution::Resolution,
    )> {
        use pb::interrupted_pending_tool_call_resolution::Resolution;
        let Some(resolutions) = resolutions.filter(|r| !r.resolutions.is_empty()) else {
            return Vec::new();
        };
        let mut entries = self.execs.lock().await;
        let mut ids = HashMap::new();
        let mut selected = BTreeMap::new();
        for (&id, entry) in entries.iter() {
            let call = &entry.call.call_id;
            if call.is_empty() || !active.contains(call) {
                continue;
            }
            ids.entry(call.as_str())
                .and_modify(|previous| *previous = None)
                .or_insert(Some(id));
        }
        for item in resolutions.resolutions {
            let Some(&Some(id)) = ids.get(item.tool_call_id.as_str()) else {
                continue;
            };
            let entry = &entries[&id];
            let Some(resolution) = item.resolution else {
                continue;
            };
            let name = entry.call.name.as_str();
            let valid = match &resolution {
                Resolution::ShellResult(shell) => {
                    matches!(entry.stage, ExecStage::Direct | ExecStage::ShellDraining(_))
                        && shell.result.is_some()
                        && (name.eq_ignore_ascii_case("Shell") || name.eq_ignore_ascii_case("Bash"))
                }
                Resolution::TaskResult(task) => {
                    matches!(entry.stage, ExecStage::Direct)
                        && name.eq_ignore_ascii_case("Task")
                        && matches!(&task.result, Some(pb::task_result::Result::Success(s)) if s.is_background)
                }
            };
            if valid {
                selected.entry(id).or_insert(resolution);
            }
        }
        let mut results = Vec::with_capacity(selected.len());
        if !selected.is_empty() {
            let mut completed = self.completed.lock().await;
            for (id, supplied) in selected {
                let mut entry = entries.remove(&id).expect("selected live execution");
                // A terminal stream event wins even before StreamClose arrives.
                let result = match std::mem::replace(&mut entry.stage, ExecStage::Direct) {
                    ExecStage::ShellDraining(value) => Resolution::ShellResult(*value),
                    _ => supplied,
                };
                completed.insert(id, entry.call.call_id.clone());
                results.push((id, entry, result));
            }
        }
        results
    }
}
