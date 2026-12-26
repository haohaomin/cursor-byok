//! A model ID can be the only information Cursor supplies for a review.
use super::*;
use crate::plugin::PluginRegistry;

#[tokio::test]
async fn mixed_review_resolves_only_the_selected_and_configured_plugin_names() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let plugins = PluginRegistry::for_test(store.clone(), root.path()).unwrap();
    let installed = root.path().join("catalog/installed/fixture");
    std::fs::create_dir_all(&installed).unwrap();
    std::fs::write(
        installed.join("plugin.json"),
        r#"{"apiVersion":2,"id":"fixture","name":"Fixture","version":"0.1.0","icon":"icon.svg","entry":"plugin.ts"}"#,
    )
    .unwrap();
    std::fs::write(installed.join("icon.svg"), "<svg/>").unwrap();
    std::fs::write(installed.join("plugin.ts"), "// metadata only").unwrap();
    let models = root.path().join("data/fixture");
    std::fs::create_dir_all(&models).unwrap();
    std::fs::write(
        models.join("models-local.json"),
        r#"[
          {"id":"region/one","display_name":"Review <One>","private_data":{"name":"private-record"}},
          {"id":"two","display_name":"Configured Reviewer"},
          {"id":"off","display_name":"Hidden Reviewer","enabled":false},
          {"id":"unused","display_name":"Other Reviewer"}
        ]"#,
    )
    .unwrap();
    let mut req = user("parent");
    req.selected_subagent_model_details.push(pb::ModelDetails {
        model_id: "official".into(),
        display_name: "Official Reviewer".into(),
        ..Default::default()
    });
    for id in ["region/one", "off", "missing"] {
        req.selected_subagent_models.push(pb::RequestedModel {
            model_id: format!("plugin:fixture/local/{id}"),
            ..Default::default()
        });
    }
    req.subagent_model_overrides = vec![override_for("generalPurpose", "plugin:fixture/local/two")];
    let ctx = prepare_for_client(&store, &req, false, false, Some(&plugins))
        .await
        .unwrap();
    let text = ctx.context_projection.subagent_models;
    assert!(text.contains(r#""official":"Official Reviewer""#));
    assert!(text.contains(r#""plugin:fixture/local/region/one":"Review &lt;One&gt;""#));
    assert!(text.contains(r#""display_name":"Configured Reviewer""#));
    assert!(text.contains(r#""plugin:fixture/local/off":"""#));
    assert!(text.contains(r#""plugin:fixture/local/missing":"""#));
    for forbidden in [
        "private-record",
        "Hidden Reviewer",
        "Other Reviewer",
        "unused",
    ] {
        assert!(!text.contains(forbidden));
    }

    // A stale selection may outlive its plugin. Keep the supplied ID and
    // label, without advertising the old on-disk catalog or failing the Run.
    std::fs::remove_file(installed.join("plugin.json")).unwrap();
    req.selected_subagent_model_details.push(pb::ModelDetails {
        model_id: "plugin:fixture/local/region/one".into(),
        display_name: "Client label".into(),
        ..Default::default()
    });
    let ctx = prepare_for_client(&store, &req, false, false, Some(&plugins))
        .await
        .unwrap();
    let text = ctx.context_projection.subagent_models;
    assert!(text.contains(r#""plugin:fixture/local/region/one":"Client label""#));
    assert!(!text.contains("Configured Reviewer"));
}
