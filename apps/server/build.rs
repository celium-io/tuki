use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    const SCRIPT: &str = "src/browser/page.ts";
    println!("cargo::rerun-if-changed={SCRIPT}");
    // Chromium evaluates a function expression. Keep the TypeScript source
    // checked by server:typecheck and embed only the stripped expression.
    let output = Command::new("node")
        .args([
            "--input-type=module",
            "--eval",
            r#"import { stripTypeScriptTypes } from "node:module";
               import { readFileSync } from "node:fs";
               const source = stripTypeScriptTypes(readFileSync(process.argv[1], "utf8")).trimEnd();
               process.stdout.write(source.replace(/;$/, ""));"#,
            SCRIPT,
        ])
        .output()
        .expect("Node.js 26 is required to build the browser script");
    assert!(
        output.status.success(),
        "Failed to prepare {SCRIPT}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("page.js"), output.stdout).unwrap();
}
