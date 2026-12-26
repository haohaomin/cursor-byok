//! Preserves Cursor rule provenance and applicability in model-visible context.
use super::{neutralize_prompt_body, pb, xml};

pub(super) fn section(rules: Vec<String>) -> Option<String> {
    if rules.is_empty() {
        return None;
    }
    Some(format!(
        "<rules>\nApply each rule only within its stated scope; inclusion here does not make a scoped rule global. AGENTS.md instructions apply to files in their containing directory and its descendants, with more specific AGENTS.md instructions taking precedence within that subtree. File-globbed rules apply only to matching files. Honor scoped_to restrictions and use agent-fetched rules when relevant to their description.\n{}\n</rules>",
        rules.join("\n")
    ))
}

// Cursor can report Windows paths to a Unix server (and vice versa).
fn agents_directory(path: &str) -> Option<&str> {
    let (parent, name) = path.rsplit_once(['/', '\\'])?;
    if !name.eq_ignore_ascii_case("AGENTS.md") {
        return None;
    }
    // Keep the separator on filesystem roots. C: alone is drive-relative.
    if parent.is_empty()
        || (parent.len() == 2
            && parent.ends_with(':')
            && parent.as_bytes()[0].is_ascii_alphabetic())
    {
        return Some(&path[..parent.len() + 1]);
    }
    Some(parent)
}

fn globs(lines: &mut Vec<String>, patterns: &[String]) {
    lines.push("<globs>".into());
    lines.extend(
        patterns
            .iter()
            .map(|glob| format!("<glob>{}</glob>", xml(glob))),
    );
    lines.push("</globs>".into());
}

fn restrictions(
    lines: &mut Vec<String>,
    scopes: &[String],
    environments: &[String],
    disabled: &[String],
) {
    if !scopes.is_empty() {
        lines.push("<scoped_to>".into());
        lines.extend(
            scopes
                .iter()
                .map(|scope| format!("<scope>{}</scope>", xml(scope))),
        );
        lines.push("</scoped_to>".into());
    }
    for environment in environments {
        lines.push(format!("<environment>{}</environment>", xml(environment)));
    }
    for environment in disabled {
        lines.push(format!(
            "<disabled_environment>{}</disabled_environment>",
            xml(environment)
        ));
    }
}

pub(super) fn skill(skill: &pb::AgentSkill) -> String {
    let mut lines = Vec::new();
    if !skill.globs.is_empty() {
        globs(&mut lines, &skill.globs);
    }
    restrictions(
        &mut lines,
        &skill.scoped_to,
        &skill.environments,
        &skill.disabled_environments,
    );
    let mut content = xml(&skill.description);
    if !lines.is_empty() {
        content = format!(
            "\n<description>{content}</description>\n{}\n",
            lines.join("\n")
        );
    }
    format!(
        "<agent_skill fullPath=\"{}\">{content}</agent_skill>",
        xml(&skill.full_path)
    )
}

pub(super) fn compile(rule: &pb::CursorRule) -> String {
    use pb::cursor_rule_type::Type;

    let mut opening = String::from("<user_rule");
    if !rule.full_path.is_empty() {
        opening.push_str(&format!(" path=\"{}\"", xml(&rule.full_path)));
    }
    let kind = rule.r#type.as_ref().and_then(|kind| kind.r#type.as_ref());
    // A global delivery flag from Cursor does not widen an AGENTS.md file.
    let directory = agents_directory(&rule.full_path);
    if let Some(kind) = kind.filter(|k| directory.is_none() || !matches!(k, Type::Global(_))) {
        opening.push_str(&format!(
            " type=\"{}\"",
            match kind {
                Type::Global(_) => "global",
                Type::FileGlobbed(_) => "file_globbed",
                Type::AgentFetched(_) => "agent_fetched",
                Type::ManuallyAttached(_) => "manually_attached",
            }
        ));
    }
    opening.push('>');
    let mut lines = vec![opening];
    match kind {
        Some(Type::FileGlobbed(globbed)) => globs(&mut lines, &globbed.globs),
        Some(Type::AgentFetched(fetched)) => {
            lines.push(format!(
                "<description>{}</description>",
                xml(&fetched.description)
            ));
        }
        _ => {}
    }
    let implicit;
    let scopes = if let Some(parent) = directory.filter(|_| rule.scoped_to.is_empty()) {
        implicit = [parent.to_owned()];
        &implicit[..]
    } else {
        &rule.scoped_to
    };
    restrictions(
        &mut lines,
        scopes,
        &rule.environments,
        &rule.disabled_environments,
    );
    if !rule.frontmatter.is_empty() {
        lines.push(format!(
            "<frontmatter>{}</frontmatter>",
            xml(&rule.frontmatter)
        ));
    }
    lines.push(neutralize_prompt_body(&rule.content));
    lines.push("</user_rule>".into());
    lines.join("\n")
}
