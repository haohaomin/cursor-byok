use super::*;

#[test]
fn absolute_launchers_do_not_need_a_which_helper() {
    const PROBE: &str = "SEMBLE_BENCH_TEST_EXPLICIT_LAUNCHER";
    if let Some(launcher) = std::env::var_os(PROBE) {
        let launcher = PathBuf::from(launcher);
        let relative = Path::new(".").join(launcher.file_name().unwrap());
        let actual = locate_executable(launcher.to_str().unwrap()).unwrap();
        assert_eq!(actual, fs::canonicalize(&launcher).unwrap());
        assert_eq!(
            locate_executable(relative.to_str().unwrap()).unwrap(),
            actual
        );
        assert!(locate_executable(launcher.parent().unwrap().to_str().unwrap()).is_err());
        return;
    }
    // Run the actual lookup in a separate process; never mutate the test runner's PATH.
    let dir = tempfile::tempdir().unwrap();
    let launcher = std::env::current_exe().unwrap();
    let output = Command::new(&launcher)
        .args([
            "--exact",
            "codegraph::explicit_launcher_test::absolute_launchers_do_not_need_a_which_helper",
        ])
        .current_dir(launcher.parent().unwrap())
        .env("PATH", dir.path())
        .env(PROBE, &launcher)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
}
