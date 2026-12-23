//! Dispatches Tool calls that require Cursor user interaction.
//! Interaction query dispatch and approval continuation.

#[cfg(test)]
mod tests;

use crate::{
    cursor::{protocol::proto::agent::v1 as pb, tools::codec as interaction},
    model::ToolCall,
    search::{WebFetch, WebFetchRequest, WebSearch},
    Error, Result,
};

use super::{normalized, InteractionContinuation, ToolStart};
use crate::cursor::tools::{
    runtime::{CursorToolRuntime, ExecContext, PendingInteraction},
    tool_call_result::{self as result, ToolResultSender},
};

pub(super) async fn start(
    runtime: &CursorToolRuntime,
    call: &ToolCall,
    context: &ExecContext,
) -> Result<ToolStart> {
    // Validate before reserving so invalid requests never leave a pending approval.
    match normalized(&call.name).as_str() {
        "webfetch" => {
            WebFetchRequest::from_arguments(&call.arguments)?;
        }
        "websearch" => {
            interaction::web_search_term(call)?;
        }
        _ => {}
    }
    let id = runtime.reserve_interaction(call, context).await?;
    let message = match interaction::tool_query(id, call) {
        Ok(message) => message,
        Err(error) => {
            runtime.discard_interaction(id).await;
            return Err(error);
        }
    };
    Ok(ToolStart {
        messages: vec![message],
        completion: None,
    })
}

pub(super) async fn resume(
    runtime: &CursorToolRuntime,
    results: &ToolResultSender,
    search: &WebSearch,
    fetch: &WebFetch,
    pending: PendingInteraction,
    response: &pb::InteractionResponse,
) -> Result<InteractionContinuation> {
    use pb::interaction_response::Result as Response;
    enum Approved {
        Search(WebSearch, String),
        Fetch(WebFetch, WebFetchRequest),
    }
    let call = &pending.call;
    let request = match (normalized(&call.name).as_str(), response.result.as_ref()) {
        (
            "websearch",
            Some(Response::WebSearchRequestResponse(pb::WebSearchRequestResponse {
                result: Some(pb::web_search_request_response::Result::Approved(_)),
            })),
        ) => Approved::Search(search.clone(), interaction::web_search_term(call)?.into()),
        (
            "webfetch",
            Some(Response::WebFetchRequestResponse(pb::WebFetchRequestResponse {
                result: Some(pb::web_fetch_request_response::Result::Approved(_)),
            })),
        ) => Approved::Fetch(
            fetch.clone(),
            WebFetchRequest::from_arguments(&call.arguments)?,
        ),
        _ => {
            if let Some(work) = &pending.work {
                runtime.release_worker(&call.call_id, work).await;
            }
            return Ok(InteractionContinuation::Completed(Box::new(
                result::from_interaction(pending, response)?,
            )));
        }
    };
    let owner = pending
        .work
        .clone()
        .ok_or_else(|| Error::Protocol("Web approval has no execution owner".into()))?;
    let call_id = call.call_id.clone();
    let worker_id = call_id.clone();
    let worker_owner = owner.clone();
    let worker_runtime = runtime.clone();
    let sender = results.clone();
    let worker = Box::pin(async move {
        let completion = match request {
            Approved::Search(search, query) => {
                let outcome = search
                    .search(&query)
                    .await
                    .map_err(|error| error.to_string());
                result::complete_web_search(pending, outcome)
            }
            Approved::Fetch(fetch, request) => {
                let outcome = fetch
                    .execute(&pending.conversation_id, request)
                    .await
                    .map_err(|error| error.to_string());
                result::complete_web_fetch(pending, outcome)
            }
        };
        worker_runtime
            .finish_worker(&worker_id, &worker_owner, &sender, completion)
            .await;
    });
    runtime.spawn_worker(&call_id, &owner, worker).await;
    Ok(InteractionContinuation::Pending)
}
