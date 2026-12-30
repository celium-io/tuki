use super::*;

#[test]
fn exact_npm_specifications() {
    assert!(package("@example/agent@1.2.3").is_ok());
    for bad in [
        "foo",
        "../project@1.0.0",
        "@../x@1.0.0",
        "git+ssh:example@1.2.3",
        "--prefix@1.2.3",
        "x@latest",
    ] {
        assert!(package(bad).is_err());
    }
}

#[test]
fn installed_npm_packages() -> Result<()> {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../../libs/testing/npm-packages.json"))?;
    let folder = env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let (name, version) = package("@example/agent@1.0.0")?;
    let root = folder.join("node_modules").join(name);
    fs::create_dir_all(root.join("folder"))?;
    for file in ["run.js", "other.js", "../outside.js"] {
        fs::write(root.join(file), "fixture")?;
    }
    for case in cases {
        let manifest = json!({
            "name": case["name"].as_str().unwrap_or(name),
            "version": case["version"].as_str().unwrap_or(version),
            "bin": case["bin"]
        });
        fs::write(root.join("package.json"), serde_json::to_vec(&manifest)?)?;
        let actual = npm_executable(&folder, name, version);
        if let Some(expected) = case["expected"].as_str() {
            assert_eq!(actual?, dunce::canonicalize(root.join(expected))?, "{case}");
        } else {
            assert!(actual.is_err(), "{case}");
        }
    }
    fs::remove_dir_all(folder)?;
    Ok(())
}
