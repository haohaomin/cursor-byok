#![allow(dead_code)]
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")] Config(String),
    #[error(transparent)] Io(#[from] std::io::Error),
}
pub type Result<T> = std::result::Result<T, Error>;
mod current;
mod candidate;

macro_rules! callback_boundary {
    ($name:ident, $implementation:ident) => {
        #[tokio::test]
        async fn $name() {
            let mut callback = $implementation::bind(None, "/oauth/callback", "expected-state".into(), "Grok".into(), "".into(), serde_json::json!("synthetic account")).await.unwrap();
            let url = callback.redirect_uri.clone();
            let browser = tokio::spawn(async move {
                reqwest::Client::new().get(format!("{url}?user_id=synthetic-user&access_token=synthetic-token")).send().await.unwrap().text().await.unwrap()
            });
            let consumed = match tokio::time::timeout(std::time::Duration::from_millis(250), &mut callback.receiver).await {
                Ok(Ok(request)) => {
                    request.response.send($implementation::CallbackOutcome { success: false, message: Some("Synthetic audit rejected credentials".into()) }).unwrap();
                    true
                }
                Ok(Err(error)) => panic!("receiver closed unexpectedly: {error}"),
                Err(_) => false,
            };
            let _html = tokio::time::timeout(std::time::Duration::from_secs(2), browser).await.unwrap().unwrap();
            assert!(!consumed, "callback without expected OAuth state consumed the active authorization flow");
        }
    };
}
callback_boundary!(current_rejects_stateless_credentials, current);
callback_boundary!(candidate_rejects_stateless_credentials, candidate);
