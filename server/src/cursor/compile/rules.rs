//! Preserves Cursor rule provenance and applicability in model-visible context.
use std::{collections::HashSet, path::Path};

use super::{is_skill_rule, neutralize_prompt_body, pb, skill_contents, xml};

const SCOPE: &str = "Apply each rule only within its stated scope; inclusion here does not make a scoped rule global. AGENTS.md instructions apply to files in their containing directory and its descendants, with more specific AGENTS.md instructions taking precedence within that subtree. File-globbed rules apply only to matching files. Honor scoped_to restrictions and use agent-fetched rules when relevant to their description.";

pub(super) fn section(rules: Vec<String>) -> Option<String> {
    if rules.is_empty() {
        return None;
    }
    Some(format!("<rules>\n{SCOPE}\n{}\n</rules>", rules.join("\n")))
}

/// Split only unscoped rule bodies out of the surrounding workspace text.
/// The checkpoint can then distinguish a true duplicate from a scoped rule,
/// without interpreting tag-like text in user content.
pub(super) fn workspace(context: &pb::RequestContext, sections: &mut Vec<String>) -> Vec<String> {
    let skill_contents = skill_contents(&context.agent_skills);
    enum ClientRule {
        Global(String),
        WithMetadata(String),
    }
    let mut rules = context
        .rules
        .iter()
        .chain(&context.non_file_rules)
        .map(pb::CursorRule::without_empty_restrictions)
        .filter(|rule| !rule.content.trim().is_empty() && !is_skill_rule(rule, &skill_contents))
        .map(|rule| {
            if *rule
                == (pb::CursorRule {
                    content: rule.content.clone(),
                    ..Default::default()
                })
            {
                ClientRule::Global(neutralize_prompt_body(&rule.content))
            } else {
                ClientRule::WithMetadata(compile(&rule))
            }
        })
        .chain(
            context
                .cloud_rule
                .iter()
                .filter(|rule| !rule.trim().is_empty())
                .map(|rule| ClientRule::Global(neutralize_prompt_body(rule))),
        )
        .peekable();
    let mut segments = Vec::new();
    if rules.peek().is_none() {
        sections.push(
            "<rules>\nNo active workspace rules. Earlier workspace rules are cleared.\n</rules>"
                .into(),
        );
        return segments;
    }
    sections.push(format!("<rules>\n{SCOPE}"));
    let mut text = sections.join("\n\n");
    sections.clear();
    for rule in rules {
        text.push('\n');
        match rule {
            ClientRule::Global(body) => {
                text.push_str("<user_rule>\n");
                segments.push(text);
                segments.push(body);
                text = "\n</user_rule>".into();
            }
            ClientRule::WithMetadata(scoped) => text.push_str(&scoped),
        }
    }
    text.push_str("\n</rules>");
    sections.push(text);
    segments
}

/// Local rules have their own lifetime. Compare only the complete global
/// rule bodies that the client exposed, never text inside a scoped rule or skill.
pub(in crate::cursor::compile) fn local_rules<'a>(
    rules_dir: &Path,
    globals: impl Iterator<Item = &'a str>,
) -> String {
    let records = match crate::cursor::services::knowledge::RuleStore::open(rules_dir.into())
        .and_then(|store| store.list())
    {
        Ok(records) => records,
        Err(error) => {
            tracing::warn!(%error, "cannot read local rules; continuing without them");
            return "<user_rules>\nLocal rules could not be read.\n</user_rules>".into();
        }
    };
    const EMPTY: &str = "<user_rules>\nNo active local rules beyond the workspace rules. Earlier local rules are cleared.\n</user_rules>";
    if records.is_empty() {
        return EMPTY.into();
    }
    let mut seen = globals
        .map(|body| body.trim().to_owned())
        .collect::<HashSet<_>>();
    let mut local = Vec::new();
    for record in records {
        let body = neutralize_prompt_body(&record.knowledge);
        if !body.trim().is_empty() && seen.insert(body.trim().to_owned()) {
            local.push(format!("<user_rule>\n{body}\n</user_rule>"));
        }
    }
    if local.is_empty() {
        return EMPTY.into();
    }
    format!(
        "<user_rules>\nThese global rules replace earlier local rules. Keep workspace rules in their stated scope.\n{}\n</user_rules>",
        local.join("\n")
    )
}

// Cursor can report Windows paths to a Unix server (and vice versa).
fn agents_directory(path: &str) -> Option<&str> {
    let (parent, name) = path.rsplit_once(crate::cursor::client_path::separators(path))?;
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
            .filter(|glob| !glob.trim().is_empty())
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

fn skill_restrictions(skill: &pb::AgentSkill) -> Vec<String> {
    let skill = skill.without_empty_restrictions();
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
    lines
}

// Explicitly attached skills include their body. They still apply only in
// the locations and environments declared by the client.
pub(super) fn selected_skill(skill: &pb::AgentSkill) -> String {
    let mut lines = vec![format!("<skill path=\"{}\">", xml(&skill.full_path))];
    lines.extend(skill_restrictions(skill));
    lines.push(neutralize_prompt_body(&skill.description));
    lines.push(neutralize_prompt_body(&skill.content));
    lines.push("</skill>".into());
    lines.join("\n")
}

pub(super) fn skill(skill: &pb::AgentSkill) -> String {
    let lines = skill_restrictions(skill);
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
