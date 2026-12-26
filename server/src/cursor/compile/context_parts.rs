//! Resolve each static context reference against the snapshot that accompanied the input.
use std::mem::take;

use prost::Message;

use super::{pb, BlobId, Error, RequestContextSynchronizer, Result};

pub(super) async fn hydrate(
    mut context: pb::RequestContext,
    parts: Option<&pb::RequestContextPartReferences>,
    conversation_id: &str,
    sync: &RequestContextSynchronizer,
) -> Result<pb::RequestContext> {
    let Some(parts) = parts else {
        return Ok(context);
    };

    // Validate every available part before requesting a newer client snapshot.
    // A missing skill must not replace valid rules, roles or tool definitions.
    let rules = resolve(
        sync,
        "rules",
        &parts.rules_blob_id,
        parts.rules_byte_length,
        take_rules(&mut context),
    )
    .await?;
    let skills = resolve(
        sync,
        "skills",
        &parts.skills_blob_id,
        parts.skills_byte_length,
        take_skills(&mut context),
    )
    .await?;
    let subagents = resolve(
        sync,
        "subagents",
        &parts.subagents_blob_id,
        parts.subagents_byte_length,
        take_subagents(&mut context),
    )
    .await?;
    let mcps = resolve(
        sync,
        "MCP",
        &parts.mcps_blob_id,
        parts.mcps_byte_length,
        take_mcps(&mut context),
    )
    .await?;

    let (rules, skills, subagents, mcps) = match (rules, skills, subagents, mcps) {
        (Some(rules), Some(skills), Some(subagents), Some(mcps)) => {
            (rules, skills, subagents, mcps)
        }
        (rules, skills, subagents, mcps) => {
            let mut current = sync.load(conversation_id).await?;
            if subagents.is_none() && current.custom_subagents_info_complete == Some(false) {
                context.custom_subagents_info_complete = Some(false);
            }
            (
                fill(sync, rules, take_rules(&mut current)).await?,
                fill(sync, skills, take_skills(&mut current)).await?,
                fill(sync, subagents, take_subagents(&mut current)).await?,
                fill(sync, mcps, take_mcps(&mut current)).await?,
            )
        }
    };
    context.rules = rules.rules;
    context.non_file_rules = rules.non_file_rules;
    context.cloud_rule = rules.cloud_rule;
    context.agent_skills = skills.agent_skills;
    context.skill_options = skills.skill_options;
    context.custom_subagents = subagents.custom_subagents;
    context.tools = mcps.tools;
    context.mcp_instructions = mcps.mcp_instructions;
    context.mcp_file_system_options = mcps.mcp_file_system_options;
    context.mcp_meta_tool_options = mcps.mcp_meta_tool_options;
    Ok(context)
}

fn take_rules(context: &mut pb::RequestContext) -> pb::RequestContextRulesPart {
    pb::RequestContextRulesPart {
        rules: take(&mut context.rules),
        non_file_rules: take(&mut context.non_file_rules),
        cloud_rule: context.cloud_rule.take(),
    }
}

fn take_skills(context: &mut pb::RequestContext) -> pb::RequestContextSkillsPart {
    pb::RequestContextSkillsPart {
        agent_skills: take(&mut context.agent_skills),
        skill_options: context.skill_options.take(),
    }
}

fn take_subagents(context: &mut pb::RequestContext) -> pb::RequestContextSubagentsPart {
    pb::RequestContextSubagentsPart {
        custom_subagents: take(&mut context.custom_subagents),
    }
}

fn take_mcps(context: &mut pb::RequestContext) -> pb::RequestContextMcpsPart {
    pb::RequestContextMcpsPart {
        tools: take(&mut context.tools),
        mcp_instructions: take(&mut context.mcp_instructions),
        mcp_file_system_options: context.mcp_file_system_options.take(),
        mcp_meta_tool_options: context.mcp_meta_tool_options.take(),
    }
}

fn part_id(name: &str, raw_id: &[u8], expected_length: u32) -> Result<Option<BlobId>> {
    if !raw_id.is_empty() {
        return BlobId::from_bytes(raw_id).map(Some);
    }
    if expected_length != 0 {
        return Err(Error::Protocol(format!(
            "{name} context has a byte length but no BlobID"
        )));
    }
    Ok(None)
}

pub(in crate::cursor::compile) fn validate_parts(
    parts: &pb::RequestContextPartReferences,
) -> Result<()> {
    part_id("rules", &parts.rules_blob_id, parts.rules_byte_length)?;
    part_id("skills", &parts.skills_blob_id, parts.skills_byte_length)?;
    part_id(
        "subagents",
        &parts.subagents_blob_id,
        parts.subagents_byte_length,
    )?;
    part_id("MCP", &parts.mcps_blob_id, parts.mcps_byte_length)?;
    Ok(())
}

async fn resolve<T: Message + Default>(
    sync: &RequestContextSynchronizer,
    name: &str,
    raw_id: &[u8],
    expected_length: u32,
    inline: T,
) -> Result<Option<T>> {
    let Some(id) = part_id(name, raw_id, expected_length)? else {
        return Ok(Some(inline));
    };
    let check_length = |size: usize| {
        if size != expected_length as usize {
            return Err(Error::Protocol(format!(
                "{name} context Blob length mismatch: expected {expected_length}, got {size}"
            )));
        }
        Ok(())
    };
    // All four references can be present even when some parts are empty.
    if id == BlobId::digest(&[]) {
        check_length(0)?;
        return Ok(Some(T::default()));
    }
    let Some(bytes) = sync.get(&id).await? else {
        // Cursor's dual mode includes both the references and their bodies.
        let bytes = inline.encode_to_vec();
        if BlobId::digest(&bytes) != id {
            return Ok(None);
        }
        check_length(bytes.len())?;
        sync.cache(&bytes).await?;
        return Ok(Some(inline));
    };
    check_length(bytes.len())?;
    T::decode(bytes.as_slice())
        .map(Some)
        .map_err(|error| Error::Protocol(format!("invalid {name} context Blob: {error}")))
}

async fn fill<T: Message>(
    sync: &RequestContextSynchronizer,
    resolved: Option<T>,
    current: T,
) -> Result<T> {
    if let Some(part) = resolved {
        return Ok(part);
    }
    // RequestContext returns current data. Never save it under a stale reference.
    sync.cache(&current.encode_to_vec()).await?;
    Ok(current)
}
