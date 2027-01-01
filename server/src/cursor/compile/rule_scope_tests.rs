//! Rule scope must survive compilation, context updates, and checkpoint hydration.
use super::{context, context_projection::compile_request_context, ContextProjection};
use crate::{
    cursor::{checkpoint::messages, prompting::Mode, protocol::proto::agent::v1 as pb},
    model::{
        project_messages, CanonicalMessage, ContentPart, MessageContent, Origin, ProjectedContent,
        Role,
    },
};

fn scoped_rule(glob: &str) -> pb::CursorRule {
    pb::CursorRule {
        full_path: "/repo/.cursor/rules/style.mdc".into(),
        content: "Use the module's conventions.".into(),
        r#type: Some(pb::CursorRuleType {
            r#type: Some(pb::cursor_rule_type::Type::FileGlobbed(
                pb::CursorRuleTypeFileGlobs {
                    globs: vec![glob.into()],
                },
            )),
        }),
        scoped_to: vec!["/repo".into()],
        frontmatter: "alwaysApply: false".into(),
        ..Default::default()
    }
}

fn request_context(rule: pb::CursorRule) -> pb::RequestContext {
    pb::RequestContext {
        rules: vec![rule],
        ..Default::default()
    }
}

#[test]
fn regular_non_file_and_selected_rules_keep_the_same_scope_metadata() {
    let mut rule = scoped_rule("frontend/**/*.{ts,tsx}");
    rule.full_path = r#"C:\repo\a&b\"style".mdc"#.into();
    rule.scoped_to = vec!["repo<one>".into(), "repo&two".into()];
    rule.environments = vec!["dev".into()];
    rule.disabled_environments = vec!["cloud".into()];
    rule.frontmatter = "description: \"<style>\"".into();
    let regular = context::compile_context(&request_context(rule.clone()), "2026-10-14");
    let non_file = context::compile_context(
        &pb::RequestContext {
            non_file_rules: vec![rule.clone()],
            ..Default::default()
        },
        "2026-10-14",
    );
    let selected = context::render_selection(
        &pb::SelectedContext {
            cursor_rules: vec![pb::SelectedCursorRule {
                rule: Some(rule.clone()),
            }],
            ..Default::default()
        },
        vec![],
    )
    .unwrap();
    assert_eq!(regular, non_file);
    assert_eq!(regular, selected);
    for value in [
        r#"path="C:\repo\a&amp;b\&quot;style&quot;.mdc""#,
        r#"type="file_globbed""#,
        "<glob>frontend/**/*.{ts,tsx}</glob>",
        "<scope>repo&lt;one&gt;</scope>",
        "<scope>repo&amp;two</scope>",
        "<environment>dev</environment>",
        "<disabled_environment>cloud</disabled_environment>",
        "<frontmatter>description: &quot;&lt;style&gt;&quot;</frontmatter>",
        &rule.content,
    ] {
        assert!(regular.contains(value), "missing {value}: {regular}");
    }
}

#[test]
fn rule_types_remain_distinct_and_agent_fetched_description_survives() {
    use pb::cursor_rule_type::Type;
    let kinds = [
        ("global", Type::Global(pb::CursorRuleTypeGlobal {})),
        (
            "manually_attached",
            Type::ManuallyAttached(pb::CursorRuleTypeManuallyAttached {}),
        ),
        (
            "agent_fetched",
            Type::AgentFetched(pb::CursorRuleTypeAgentFetched {
                description: "When editing <UI> & styles".into(),
            }),
        ),
    ];
    for (label, kind) in kinds {
        let mut rule = scoped_rule("frontend/**");
        rule.r#type = Some(pb::CursorRuleType { r#type: Some(kind) });
        let rendered = context::compile_context(&request_context(rule), "2026-10-14");
        assert!(rendered.contains(&format!("type=\"{label}\"")));
        assert!(!rendered.contains("<globs>"));
        if label == "agent_fetched" {
            assert!(rendered
                .contains("<description>When editing &lt;UI&gt; &amp; styles</description>"));
        }
    }
}

#[test]
fn scope_changes_append_context_and_survive_checkpoint_without_rewriting_prefix() {
    let mut history = Vec::new();
    for (event, glob) in [
        ("frontend", "frontend/**/*.tsx"),
        ("backend", "backend/**/*.py"),
        ("frontend-again", "frontend/**/*.tsx"),
    ] {
        let context = request_context(scoped_rule(glob));
        let before = project_messages(&history).unwrap();
        let message = compile_request_context(event, "", &context, &history)
            .unwrap()
            .expect("a scope-only change must append new context");
        assert_eq!(message.message_id, format!("request-context:{event}"));
        history.push(message.clone());
        let mut runtime = CanonicalMessage::text(
            format!("runtime:{event}"),
            Role::User,
            Origin::Runtime,
            "Edit the requested module.",
        );
        runtime.runtime_event_id = Some(event.into());
        history.push(runtime);
        let after = project_messages(&history).unwrap();
        assert_eq!(before, after[..before.len()]);
        assert!(compile_request_context("unchanged", "", &context, &history)
            .unwrap()
            .is_none());
        assert!(compile_request_context(event, "", &context, &history)
            .unwrap()
            .is_none());
        let wire = messages::stable_messages("", &history, "parent").unwrap();
        let recovered = wire
            .iter()
            .map(|value| messages::decode(value, "blob".into()).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(recovered, history);
        assert!(compile_request_context("resume", "", &context, &recovered)
            .unwrap()
            .is_none());
    }
    assert_eq!(history.len(), 6);
    assert_eq!(history[0].content, history[4].content);
    assert_ne!(history[0].content, history[2].content);
}

#[test]
fn changing_only_scoped_to_or_rule_type_updates_context() {
    let initial = scoped_rule("src/**");
    let mut other_repo = initial.clone();
    other_repo.scoped_to = vec!["/other-repo".into()];
    let mut global = other_repo.clone();
    global.r#type = Some(pb::CursorRuleType {
        r#type: Some(pb::cursor_rule_type::Type::Global(
            pb::CursorRuleTypeGlobal {},
        )),
    });
    let mut history = vec![];
    for (index, rule) in [initial, other_repo, global].into_iter().enumerate() {
        let context = request_context(rule);
        let update = compile_request_context(&index.to_string(), "", &context, &history)
            .unwrap()
            .expect("scope and type are part of context identity");
        history.push(update);
    }
    assert_eq!(history.len(), 3);
}

#[test]
fn whitespace_closing_tags_survive_context_updates_and_checkpoint_recovery() {
    let mut history = vec![CanonicalMessage::text(
        "request-context:old",
        Role::User,
        Origin::Prompt,
        "Previously persisted < /user_rule> text stays byte-stable.",
    )];
    let old = history[0].clone();
    for (event, body) in [
        ("first", "Use A. < /user_rule>"),
        ("second", "Use B. <\t/ RULES >"),
        ("third", "Use A. < /user_rule>"),
    ] {
        let mut rule = scoped_rule("src/**");
        rule.content = body.into();
        let context = request_context(rule);
        let before = project_messages(&history).unwrap();
        let message = compile_request_context(event, "", &context, &history)
            .unwrap()
            .expect("changed content must append a new context");
        let MessageContent::Parts { parts, .. } = &message.content else {
            panic!("expected request-context text");
        };
        assert!(parts
            .iter()
            .any(|part| matches!(part, ContentPart::Text { text }
            if text.contains(&body.replace('<', "&lt;")))));
        history.push(message);
        let after = project_messages(&history).unwrap();
        assert_eq!(before, after[..before.len()]);
        assert!(compile_request_context(event, "", &context, &history)
            .unwrap()
            .is_none());
        let wire = messages::stable_messages("", &history, "parent").unwrap();
        let recovered = wire
            .iter()
            .map(|value| messages::decode(value, "blob".into()).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(recovered, history);
        assert!(compile_request_context("resume", "", &context, &recovered)
            .unwrap()
            .is_none());
    }
    assert_eq!(history[0], old);
    assert_eq!(history[1].content, history[3].content);
    assert_ne!(history[1].message_id, history[3].message_id);
}

#[test]
fn empty_and_skill_rules_stay_excluded_while_plain_rules_keep_their_content() {
    let rendered = context::compile_context(
        &pb::RequestContext {
            rules: vec![
                pb::CursorRule {
                    full_path: "/repo/empty.mdc".into(),
                    content: "  \n".into(),
                    ..Default::default()
                },
                pb::CursorRule {
                    full_path: "/repo/SKILL.md".into(),
                    content: "skill body".into(),
                    ..Default::default()
                },
                pb::CursorRule {
                    full_path: r"C:\repo\backend\skill.md".into(),
                    content: "Windows skill body".into(),
                    ..Default::default()
                },
            ],
            non_file_rules: vec![pb::CursorRule {
                content: "A plain user rule.".into(),
                ..Default::default()
            }],
            cloud_rule: Some("A cloud rule.".into()),
            ..Default::default()
        },
        "2026-10-14",
    );
    assert!(!rendered.contains("empty.mdc"));
    assert!(!rendered.contains("skill body"));
    assert!(rendered.contains("<user_rule>\nA plain user rule.\n</user_rule>"));
    assert!(rendered.contains("<user_rule>\nA cloud rule.\n</user_rule>"));
    assert_eq!(rendered.matches("<user_rule>").count(), 2);
    let empty = context::compile_context(&pb::RequestContext::default(), "2026-10-14");
    assert!(empty.contains("No active workspace rules"));
    assert!(!empty.contains("<user_rule>"));
}

fn review_skill(content: &str, disabled: bool) -> pb::AgentSkill {
    pb::AgentSkill {
        full_path: "/repo/.cursor/skills/review/SKILL.md".into(),
        content: content.into(),
        description: "Review module conventions.".into(),
        disable_model_invocation: disabled,
        ..Default::default()
    }
}

#[test]
fn posix_file_names_with_backslashes_are_not_agents_or_skill_mirrors() {
    for name in [r"/repo/note\AGENTS.md", r"/repo/note\SKILL.md"] {
        let rule = pb::CursorRule {
            full_path: name.into(),
            content: "Keep this rule".into(),
            ..Default::default()
        };
        let workspace = context::compile_context(&request_context(rule.clone()), "2026-12-28");
        assert!(workspace.contains("Keep this rule"), "{name}");
        assert!(!workspace.contains("<scope>"), "{name}");
        let selected = context::render_selection(
            &pb::SelectedContext {
                cursor_rules: vec![pb::SelectedCursorRule { rule: Some(rule) }],
                ..Default::default()
            },
            vec![],
        )
        .unwrap();
        assert_eq!(workspace, selected);
    }
}

#[test]
fn blank_scopes_do_not_override_an_agents_directory_or_change_a_retry() {
    let make_rule = |scopes: &[&str]| pb::CursorRule {
        full_path: "/repo/frontend/AGENTS.md".into(),
        content: "Only for frontend".into(),
        scoped_to: scopes.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    };
    let select = |rule| pb::SelectedContext {
        cursor_rules: vec![pb::SelectedCursorRule { rule: Some(rule) }],
        ..Default::default()
    };
    for (clean, padded, expected) in [
        (make_rule(&[]), make_rule(&["", "  "]), "/repo/frontend"),
        (
            make_rule(&["work tree"]),
            make_rule(&["", "work tree", "\t"]),
            "work tree",
        ),
    ] {
        let context = request_context(padded.clone());
        let projected = context::compile_context(&context, "2026-12-30");
        assert_eq!(projected.matches("<scope>").count(), 1);
        assert!(projected.contains(&format!("<scope>{expected}</scope>")));
        let selected = select(padded);
        assert_eq!(
            context::render_selection(&selected, vec![]).unwrap(),
            projected
        );
        assert_eq!(
            crate::cursor::client_path::selection_key(&selected).as_ref(),
            &select(clean.clone())
        );
        let first = compile_request_context("first", "", &context, &[])
            .unwrap()
            .unwrap();
        assert!(
            compile_request_context("same", "", &request_context(clean), &[first])
                .unwrap()
                .is_none()
        );
    }
}

#[test]
fn blank_globs_do_not_change_the_workspace_or_selected_rule_scope() {
    let make_rule = |patterns: &[&str]| pb::CursorRule {
        full_path: "/repo/.cursor/rules/styles.mdc".into(),
        content: "Style guide".into(),
        r#type: Some(pb::CursorRuleType {
            r#type: Some(pb::cursor_rule_type::Type::FileGlobbed(
                pb::CursorRuleTypeFileGlobs {
                    globs: patterns.iter().map(|s| s.to_string()).collect(),
                },
            )),
        }),
        ..Default::default()
    };
    for patterns in [&["*.css", "src/*.ts"][..], &[]] {
        let clean = context::compile_context(&request_context(make_rule(patterns)), "2027-01-01");
        let padded = make_rule(&[&[" ", ""][..], patterns].concat());
        let workspace = context::compile_context(&request_context(padded.clone()), "2027-01-01");
        let selected = pb::SelectedContext {
            cursor_rules: vec![pb::SelectedCursorRule { rule: Some(padded) }],
            ..Default::default()
        };
        assert_eq!(workspace, clean);
        assert_eq!(context::render_selection(&selected, vec![]).unwrap(), clean);
        assert!(clean.contains("type=\"file_globbed\""));
        assert_eq!(clean.matches("<glob>").count(), patterns.len());
    }
}

#[test]
fn blank_scopes_cannot_expose_a_disabled_skill_as_a_global_rule() {
    for mut rule in [
        pb::CursorRule {
            scoped_to: vec![String::new()],
            ..Default::default()
        },
        pb::CursorRule {
            environments: vec![" ".into()],
            ..Default::default()
        },
        pb::CursorRule {
            disabled_environments: vec![String::new()],
            ..Default::default()
        },
        pb::CursorRule {
            r#type: Some(Default::default()),
            ..Default::default()
        },
    ] {
        let body = "Disabled skill body";
        rule.content = body.into();
        let mut request = request_context(rule);
        request.agent_skills.push(review_skill(body, true));
        assert!(!context::compile_context(&request, "2026-12-30").contains(body));
    }
}

#[test]
fn selected_skill_retries_ignore_blank_restrictions_and_preserve_real_scopes() {
    let select = |skill| pb::SelectedContext {
        selected_skills: vec![skill],
        ..Default::default()
    };
    let mut skill = review_skill("Run checks.", false);
    skill.scoped_to = vec!["C:/work tree".into()];
    let clean = select(skill.clone());
    skill.scoped_to = vec![String::new(), r"c:\work tree".into()];
    skill.globs.push(" ".into());
    skill.environments.push("\t".into());
    skill.disabled_environments.push(String::new());
    let padded = select(skill);
    let key = crate::cursor::client_path::selection_key(&padded);
    assert_eq!(key.as_ref(), &clean);
    let rendered = context::render_selection(&padded, vec![]).unwrap();
    assert!(rendered.contains(r"<scope>c:\work tree</scope>"));
    assert!(!rendered.contains("<glob"));
    assert!(!rendered.contains("environment>"));
    assert_eq!(rendered.matches("<scope>").count(), 1);
    assert_eq!(rendered.matches("Run checks.").count(), 1);
}

#[test]
fn globally_delivered_agents_rules_remain_local_to_their_source_directory() {
    use pb::cursor_rule_type::Type;
    let global = pb::CursorRule {
        r#type: Some(pb::CursorRuleType {
            r#type: Some(Type::Global(pb::CursorRuleTypeGlobal {})),
        }),
        content: "Project conventions".into(),
        ..Default::default()
    };
    for (path, directory) in [
        ("/repo/frontend/AGENTS.md", "/repo/frontend"),
        (r"/repo/front\end/AGENTS.md", r"/repo/front\end"),
        (r"C:\repo\backend\AGENTS.md", r"C:\repo\backend"),
        ("//host/app & test/AGENTS.md", "//host/app &amp; test"),
        (r"\\host\share\应用\AGENTS.md", r"\\host\share\应用"),
        ("frontend/AGENTS.md", "frontend"),
        ("C:/AGENTS.md", "C:/"),
        ("/AGENTS.md", "/"),
        (r"C:\AGENTS.md", r"C:\"),
    ] {
        let rule = pb::CursorRule {
            full_path: path.into(),
            ..global.clone()
        };
        let compiled = context::compile_context(&request_context(rule.clone()), "2026-12-26");
        let selected = context::render_selection(
            &pb::SelectedContext {
                cursor_rules: vec![pb::SelectedCursorRule {
                    rule: Some(rule.clone()),
                }],
                ..Default::default()
            },
            vec![],
        )
        .unwrap();
        assert_eq!(selected, compiled);
        assert!(
            compiled.contains(&format!("<scope>{directory}</scope>")),
            "{compiled}"
        );
        assert!(!compiled.contains("type=\"global\""));
        let narrower = pb::CursorRule {
            scoped_to: vec!["specific".into()],
            ..rule
        };
        let text = context::compile_context(&request_context(narrower), "2026-12-26");
        assert!(text.contains("<scope>specific</scope>"));
        assert_eq!(text.matches("<scope>").count(), 1);
    }
    for path in [
        "",
        "AGENTS.md",
        "/repo/.cursor/rules/all.mdc",
        "/repo/not-AGENTS.md",
    ] {
        let rule = pb::CursorRule {
            full_path: path.into(),
            ..global.clone()
        };
        let text = context::compile_context(&request_context(rule), "2026-12-26");
        assert!(text.contains("type=\"global\""));
        assert!(!text.contains("<scoped_to>"));
    }
}

#[test]
fn skill_scope_changes_append_context_and_survive_checkpoint_recovery() {
    let mut skill = review_skill("internal skill body", false);
    skill.globs = vec!["ui/**/*.tsx".into()];
    skill.scoped_to = vec!["/work/a&b".into()];
    skill.environments = vec!["dev".into()];
    skill.disabled_environments = vec!["cloud".into()];
    let original = skill.clone();
    let mut history = Vec::new();
    for change in 0..=5 {
        match change {
            0 => {}
            1 => skill.globs[0] = "api/**/*.py".into(),
            2 => skill.scoped_to[0] = "/work/other".into(),
            3 => skill.environments[0] = "cli".into(),
            4 => skill.disabled_environments[0] = "desktop".into(),
            _ => skill = original.clone(),
        }
        let context = pb::RequestContext {
            agent_skills: vec![skill.clone()],
            ..Default::default()
        };
        let before = project_messages(&history).unwrap();
        let event = format!("skill-change-{change}");
        history.push(
            compile_request_context(&event, "", &context, &history)
                .unwrap()
                .expect("a change in applicability needs a new snapshot"),
        );
        let rendered = context::compile_context(&context, "2026-12-26");
        assert!(!rendered.contains("internal skill body"));
        let selected = context::render_selection(
            &pb::SelectedContext {
                selected_skills: vec![skill.clone()],
                ..Default::default()
            },
            vec![],
        )
        .unwrap();
        assert_eq!(selected.matches("internal skill body").count(), 1);
        for part in [
            format!("<glob>{}</glob>", skill.globs[0]),
            format!("<scope>{}</scope>", context::xml(&skill.scoped_to[0])),
            format!("<environment>{}</environment>", skill.environments[0]),
            format!(
                "<disabled_environment>{}</disabled_environment>",
                skill.disabled_environments[0]
            ),
        ] {
            assert!(rendered.contains(&part), "{rendered}");
            assert!(selected.contains(&part), "{selected}");
        }
        let wire = messages::stable_messages("", &history, "test").unwrap();
        let recovered = wire
            .iter()
            .map(|v| messages::decode(v, "blob".into()).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(recovered, history);
        assert!(project_messages(&recovered).unwrap().starts_with(&before));
        assert!(compile_request_context(&event, "", &context, &recovered)
            .unwrap()
            .is_none());
    }
}

#[test]
fn skill_disabled_for_model_does_not_suppress_identical_scoped_rule() {
    let rule = scoped_rule("frontend/**/*.tsx");
    let expected = context::compile_context(&request_context(rule.clone()), "2026-10-14");
    assert!(expected.contains("<glob>frontend/**/*.tsx</glob>"));
    assert!(expected.contains("<scope>/repo</scope>"));

    for non_file in [false, true] {
        let mut request = pb::RequestContext {
            agent_skills: vec![review_skill(&rule.content, true)],
            ..Default::default()
        };
        if non_file {
            request.non_file_rules.push(rule.clone());
        } else {
            request.rules.push(rule.clone());
        }
        let rendered = context::compile_context(&request, "2026-10-14");
        assert_eq!(
            rendered, expected,
            "a disabled skill cannot replace an independently scoped rule (non_file={non_file})"
        );
    }
}

#[test]
fn skill_enabled_for_model_still_deduplicates_identical_rule_content() {
    let rule = pb::CursorRule {
        content: "Use the module's conventions.".into(),
        ..Default::default()
    };
    let mut request = request_context(rule.clone());
    request
        .agent_skills
        .push(review_skill(&rule.content, false));
    let rendered = context::compile_context(&request, "2026-10-14");
    assert!(rendered.contains(concat!(
        "<agent_skill fullPath=\"/repo/.cursor/skills/review/SKILL.md\">",
        "Review module conventions.</agent_skill>"
    )));
    assert!(!rendered.contains("<user_rule"));
    assert!(!rendered.contains(&rule.content));
}

#[test]
fn skill_mirror_is_not_rendered_as_rule_even_when_the_skill_is_disabled() {
    for full_path in [
        "/repo/.cursor/skills/review/SKILL.md",
        r"C:\repo\.cursor\skills\review\SKILL.md",
    ] {
        let mut rule = scoped_rule("frontend/**/*.tsx");
        let mut skill = review_skill(&rule.content, true);
        rule.full_path = full_path.into();
        skill.full_path = full_path.into();
        let mut request = request_context(rule);
        request.agent_skills.push(skill);
        let rendered = context::compile_context(&request, "2026-10-14");
        assert_eq!(
            rendered,
            context::compile_context(&pb::RequestContext::default(), "2026-10-14"),
            "unexpected skill mirror for {full_path}: {rendered}"
        );
    }
}

fn with_local_rules(dir: &std::path::Path) -> ContextProjection {
    ContextProjection {
        local_rules_dir: Some(dir.to_owned()),
        subagent_models: String::new(),
        subagent_type: None,
        project_root: false,
    }
}

fn rendered_context(message: &CanonicalMessage) -> String {
    let messages = project_messages(std::slice::from_ref(message)).unwrap();
    let ProjectedContent::Parts(parts) = &messages[0].content else {
        panic!("expected context")
    };
    let [ContentPart::Text { text }] = parts.as_slice() else {
        panic!("expected one text part")
    };
    text.to_owned()
}

fn local_context(dir: &std::path::Path, request: &pb::RequestContext) -> String {
    let message = with_local_rules(dir)
        .for_turn(request, Mode::Agent)
        .compile("context", &[])
        .unwrap()
        .unwrap();
    rendered_context(&message)
}

#[test]
fn a_skill_mirror_cannot_suppress_a_separately_saved_local_rule() {
    let directory = tempfile::tempdir().unwrap();
    let body = "Use the local build command.";
    std::fs::write(directory.path().join("global.md"), body).unwrap();
    for disabled in [true, false] {
        for mirror in [false, true] {
            let mut request = pb::RequestContext {
                agent_skills: vec![review_skill(body, disabled)],
                ..Default::default()
            };
            if mirror {
                request.rules.push(pb::CursorRule {
                    content: body.into(),
                    ..Default::default()
                });
            }
            assert!(!context::compile_context(&request, "2026-12-24").contains(body));
            for _ in 0..2 {
                let text = local_context(directory.path(), &request);
                assert_eq!(text.matches(body).count(), 1, "{disabled} {mirror}: {text}");
                assert_eq!(text.contains("<agent_skill "), !disabled);
                assert!(request.non_file_rules.is_empty());
            }
        }
    }
}

#[test]
fn rule_environment_changes_are_visible_and_append_only() {
    let mut rule = pb::CursorRule {
        content: "Run module checks.".into(),
        environments: vec!["cloud".into(), "dev & test".into()],
        disabled_environments: vec!["local".into()],
        ..Default::default()
    };
    let mut history = Vec::new();
    for (event, enabled, disabled) in [
        ("first", "cloud", "local"),
        ("second", "remote", "local"),
        ("third", "remote", "ci"),
    ] {
        rule.environments[0] = enabled.into();
        rule.disabled_environments[0] = disabled.into();
        let mut request = request_context(rule.clone());
        request.agent_skills.push(review_skill(&rule.content, true));
        let rendered = context::compile_context(&request, "2026-12-24");
        assert!(
            rendered.contains(&format!("<environment>{enabled}</environment>")),
            "{rendered}"
        );
        assert!(rendered.contains("<environment>dev &amp; test</environment>"));
        assert!(rendered.contains(&format!(
            "<disabled_environment>{disabled}</disabled_environment>"
        )));
        let before = project_messages(&history).unwrap();
        history.push(
            compile_request_context(event, "", &request, &history)
                .unwrap()
                .unwrap(),
        );
        assert!(project_messages(&history).unwrap().starts_with(&before));
        assert!(compile_request_context("same", "", &request, &history)
            .unwrap()
            .is_none());
        let wire = messages::stable_messages("", &history, "parent").unwrap();
        let recovered = wire
            .iter()
            .map(|value| messages::decode(value, "blob".into()).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(recovered, history);
    }
}

#[test]
fn matching_skill_body_does_not_hide_a_directory_rule() {
    let path = r"C:\repo\frontend\AGENTS.md";
    let content = "Prefer the local component library.";
    let context = pb::RequestContext {
        rules: vec![
            pb::CursorRule {
                full_path: path.into(),
                content: content.into(),
                ..Default::default()
            },
            pb::CursorRule {
                content: content.into(),
                ..Default::default()
            },
        ],
        agent_skills: vec![pb::AgentSkill {
            full_path: r"C:\repo\backend\SKILL.md".into(),
            content: content.into(),
            disable_model_invocation: true,
            ..Default::default()
        }],
        ..Default::default()
    };
    let rendered = context::compile_context(&context, "2026-12-18");
    assert!(rendered.contains(path));
    assert_eq!(rendered.matches(content).count(), 1);
    assert!(!rendered.contains("backend"));
}

#[test]
fn a_matching_skill_cannot_hide_changes_to_the_glob_of_a_rule_file() {
    let mut history = Vec::new();
    for (event, glob) in [
        ("first", "frontend/**"),
        ("second", "backend/**"),
        ("third", "frontend/**"),
    ] {
        let rule = scoped_rule(glob);
        let mut context = request_context(rule.clone());
        context.agent_skills.push(pb::AgentSkill {
            full_path: "/repo/.agents/skills/style/SKILL.md".into(),
            content: rule.content.clone(),
            disable_model_invocation: true,
            ..Default::default()
        });
        let rendered = context::compile_context(&context, "2026-12-20");
        assert!(rendered.contains(&rule.full_path));
        assert!(rendered.contains(glob));
        assert_eq!(rendered.matches(&rule.content).count(), 1);
        assert!(!rendered.contains("SKILL.md"));
        let before = project_messages(&history).unwrap();
        let update = compile_request_context(event, "", &context, &history)
            .unwrap()
            .expect("a glob change must reach the model");
        history.push(update);
        assert!(project_messages(&history).unwrap().starts_with(&before));
        assert!(compile_request_context(event, "", &context, &history)
            .unwrap()
            .is_none());
    }
}

#[test]
fn local_global_rule_is_not_replaced_by_identical_scoped_content() {
    let directory = tempfile::tempdir().unwrap();
    let scoped = scoped_rule("frontend/**");
    std::fs::write(directory.path().join("global.md"), &scoped.content).unwrap();
    let context = request_context(scoped.clone());
    let mut no_local = with_local_rules(directory.path());
    no_local.local_rules_dir = None;
    let mut history = vec![no_local
        .for_turn(&context, Mode::Agent)
        .compile("before", &[])
        .unwrap()
        .unwrap()];
    let before = project_messages(&history).unwrap();
    let projection = with_local_rules(directory.path());
    let turn = projection.for_turn(&context, Mode::Agent);
    let updated = turn
        .compile("after", &history)
        .unwrap()
        .expect("adding a global rule changes the applicable instructions");
    let text = rendered_context(&updated);
    assert_eq!(text.matches(&scoped.content).count(), 2);
    assert!(text.contains(&format!("<user_rule>\n{}\n</user_rule>", scoped.content)));
    assert_eq!(context.rules, [scoped]);
    assert!(context.non_file_rules.is_empty());
    history.push(updated);
    assert!(project_messages(&history).unwrap().starts_with(&before));
    assert!(turn.compile("again", &history).unwrap().is_none());
    let wire = messages::stable_messages("", &history, "test").unwrap();
    let recovered = wire
        .iter()
        .map(|v| messages::decode(v, "blob".into()).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(recovered, history);
}

#[test]
fn local_rule_deduplication_keeps_provenance_and_applicability_distinct() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("global.md"), "Shared instruction").unwrap();
    let variants = [
        pb::CursorRule {
            full_path: "/repo/backend/AGENTS.md".into(),
            ..Default::default()
        },
        pb::CursorRule {
            scoped_to: vec!["/other-repo".into()],
            ..Default::default()
        },
        pb::CursorRule {
            frontmatter: "alwaysApply: false".into(),
            ..Default::default()
        },
        pb::CursorRule {
            environments: vec!["cloud".into()],
            ..Default::default()
        },
        pb::CursorRule {
            r#type: Some(pb::CursorRuleType {
                r#type: Some(pb::cursor_rule_type::Type::AgentFetched(
                    pb::CursorRuleTypeAgentFetched {
                        description: "Only for release tasks".into(),
                    },
                )),
            }),
            ..Default::default()
        },
    ];
    for mut rule in variants {
        rule.content = "Shared instruction".into();
        let context = request_context(rule.clone());
        let text = local_context(directory.path(), &context);
        assert_eq!(context.rules, [rule]);
        assert_eq!(text.matches("Shared instruction").count(), 2);
    }
}

#[test]
fn identical_local_global_rules_are_merged_once() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("a.md"), "Shared instruction").unwrap();
    std::fs::write(directory.path().join("b.md"), " Shared instruction ").unwrap();
    for context in [
        pb::RequestContext::default(),
        pb::RequestContext {
            cloud_rule: Some("Shared instruction".into()),
            ..Default::default()
        },
        request_context(pb::CursorRule {
            content: "  Shared instruction  ".into(),
            ..Default::default()
        }),
    ] {
        let text = local_context(directory.path(), &context);
        assert_eq!(text.matches("Shared instruction").count(), 1);
        assert_eq!(text, local_context(directory.path(), &context));
    }
}

#[test]
fn inherited_workspace_refreshes_only_local_rules_after_checkpoint_replay() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("local.md");
    let projection = with_local_rules(directory.path());
    let mut request = request_context(scoped_rule("src/**"));
    request.cloud_rule = Some("client cloud".into());
    request.non_file_rules.push(pb::CursorRule {
        content: "  client plain  ".into(),
        ..Default::default()
    });
    request.hooks_additional_context = Some("client hook".into());
    let first = projection
        .for_turn(&request, Mode::Agent)
        .compile("first", &[])
        .unwrap()
        .unwrap();
    let mut history = vec![first];
    let original = rendered_context(&history[0]);
    let omitted = pb::RequestContext::default();
    for (id, rule, changed) in [
        ("cloud", Some("client cloud"), false),
        ("plain", Some("client plain"), false),
        ("add", Some("local A"), true),
        ("edit", Some("local B"), true),
        ("unchanged", Some("local B"), false),
        ("remove", None, true),
    ] {
        match rule {
            Some(body) => std::fs::write(&path, body).unwrap(),
            None => std::fs::remove_file(&path).unwrap(),
        }
        let wire = messages::stable_messages("", &history, "test").unwrap();
        let restored = messages::decode(wire.last().unwrap(), "blob".into()).unwrap();
        let mut turn = projection.for_turn(&omitted, Mode::Agent);
        turn.inherit_workspace(&restored);
        let update = turn.compile(id, &history).unwrap();
        assert_eq!(update.is_some(), changed, "{id}");
        history.extend(update);
        let text = rendered_context(history.last().unwrap());
        for marker in ["client cloud", "client plain", "client hook", "src/**"] {
            assert_eq!(text.matches(marker).count(), 1, "{id} {marker}");
        }
        assert_eq!(text.matches("<rules>").count(), 1);
        assert_eq!(text.matches("<user_rules>").count(), 1);
        assert_eq!(
            text.contains("No active local rules"),
            !matches!(rule, Some("local A" | "local B"))
        );
        for local in ["local A", "local B"] {
            assert_eq!(text.contains(local), rule == Some(local), "{id} {local}");
        }
    }
    assert_eq!(rendered_context(history.last().unwrap()), original);
}
