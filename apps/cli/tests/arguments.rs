use std::process::Command;

#[test]
fn help_and_invalid_arguments_do_not_start_a_host() {
    let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let invoke = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_tuki"))
            .env("TUKI_DATA_DIR", &path)
            .args(args)
            .output()
            .unwrap()
    };
    let help = invoke(&["serve", "--help"]);
    assert!(help.status.success());
    assert!(
        String::from_utf8(help.stdout)
            .unwrap()
            .contains("--tailscale")
    );
    for args in [
        &["serve", "--lan"][..],
        &["serve", "--local", "--tailscale"],
        &["pair", "--terminal"],
    ] {
        assert_eq!(invoke(args).status.code(), Some(2));
    }
    assert!(!path.exists());
}
