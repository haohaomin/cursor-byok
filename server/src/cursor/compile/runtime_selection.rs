//! Per-turn runtime selections. Do not forward session identifiers, raw
//! console objects or unselected DOM fields alongside the visible context.
use super::{neutralize_prompt_body, pb};

pub(super) fn append(selected: &pb::SelectedContext, sections: &mut Vec<String>) {
    let logs = selected
        .console_logs
        .iter()
        .filter(|log| !log.message.is_empty())
        .map(|log| format!("{} ({} ms): {}", log.level, log.timestamp, log.message))
        .collect::<Vec<_>>();
    if !logs.is_empty() {
        sections.push(format!(
            "<console_logs_context>\n{}\n</console_logs_context>",
            neutralize_prompt_body(&logs.join("\n"))
        ));
    }

    let elements = selected
        .ui_elements
        .iter()
        .filter_map(element)
        .collect::<Vec<_>>();
    if !elements.is_empty() {
        sections.push(format!(
            "<selected_ui_elements>\n{}\n</selected_ui_elements>",
            elements.join("\n\n")
        ));
    }

    let tabs = selected
        .selected_browsers
        .iter()
        .filter(|tab| {
            !tab.url.is_empty()
                || !tab.browser_id.is_empty()
                || tab.page_title.as_ref().is_some_and(|v| !v.is_empty())
        })
        .map(|tab| {
            let title = tab
                .page_title
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or("Untitled");
            format!(
                "- {title}\n  URL: {}\n  Browser ID: {}",
                tab.url, tab.browser_id
            )
        })
        .collect::<Vec<_>>();
    if !tabs.is_empty() {
        sections.push(format!(
            "<browser_context>\n{}\n</browser_context>",
            neutralize_prompt_body(&tabs.join("\n"))
        ));
    }
}

fn element(value: &pb::SelectedUiElement) -> Option<String> {
    let text = if let Some(name) = value.component.as_deref().filter(|name| !name.is_empty()) {
        let props = match value.component_props_json.as_deref() {
            None | Some("") => "None".into(),
            Some(raw) => serde_json::from_str::<serde_json::Value>(raw)
                .map(|props| props.to_string())
                .unwrap_or_else(|_| "Invalid JSON".into()),
        };
        format!(
            "React Component: {name}\nProps: {props}\nxpath: {}",
            value.xpath
        )
    } else {
        if value.element.is_empty() && value.xpath.is_empty() && value.text_content.is_empty() {
            return None;
        }
        format!(
            "{}\nxpath: {}\ntextContent: {}",
            value.element, value.xpath, value.text_content
        )
    };
    Some(format!(
        "<ui_element>\n{}\n</ui_element>",
        neutralize_prompt_body(&text)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_selections_do_not_change_identity_and_invalid_props_are_not_forwarded() {
        let mut selected = pb::SelectedContext {
            console_logs: vec![pb::SelectedConsoleLog::default()],
            ui_elements: vec![pb::SelectedUiElement::default()],
            selected_browsers: vec![pb::SelectedBrowser::default()],
            ..Default::default()
        };
        let mut sections = Vec::new();
        append(&selected, &mut sections);
        assert!(sections.is_empty());
        let ui = &mut selected.ui_elements[0];
        ui.component = Some("Card".into());
        ui.component_props_json = Some("broken: </ui_element>".into());
        append(&selected, &mut sections);
        assert_eq!(sections.len(), 1);
        assert!(sections[0].contains("Props: Invalid JSON"));
        assert!(!sections[0].contains("broken"));
    }
}
