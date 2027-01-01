# Tuki packaging

Shared release steps for the desktop installers and the CLI archive.

Each app assembles its own download. This library checks the build machine, compiles the release binaries and copies the bundled npm and collects dependency licenses. It runs only when a package is built and never ships with Tuki.

## Where it fits

- **Depends on:** nothing inside Tuki. It builds the [server](../../apps/server/README.md) and [CLI](../../apps/cli/README.md) through Cargo.
- **Used by:** the [desktop installer build](../../apps/desktop/packaging/build.ts) and the [CLI archive build](../../apps/cli/package.ts). The [Nightly workflow](../../.github/workflows/nightly.yml) runs both.

## Common tasks

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `moon run cli:test-package` | Builds the CLI archive, extracts it and exercises it |
| `moon run desktop:test-package` | Builds the installer and launches the packaged app |
| `moon run packaging:lint packaging:format packaging:typecheck` | Checks the packaging scripts |
| `moon run packaging:format-fix` | Apply the formatting checked above |

## Rules and pitfalls

- Build natively on Windows x64, macOS arm64 or Linux x64 with the pinned Node. When updating Node, change its version, the npm version and all three hashes in [index.ts](index.ts). Each hash is for the Node executable inside the official archive. Update the matching pins in the [Moon toolchain](../../.moon/toolchains.yml), both attempts in [CI setup](../../.github/actions/setup-node/action.yml) and the [desktop smoke test](../../apps/desktop/packaging/smoke.ts) in the same change.
- Request the server alone in both packages. Selecting the CLI and server in one Cargo command unified dependency features and made the desktop build compile the server again. Run both package tests with the same version and target. Check that the second server build is fresh and both packaged binaries start.
- Call it from an app's own directory, as Moon does. It finds the repository two levels above the working directory.
- Use `github.sha` directly for the nightly plan, package checkout and release target. Passing the revision through a job output caused CodeQL to flag the checkout as untrusted before cache writes. The [workflow tests](../../.github/quality/repository/workflows.test.ts) check that all three use the triggering commit.
- `release()` fails if a binary contains the repository or home directory path. On Windows it also fails if the binary needs the Visual C++ Redistributable. Fix the build flags and keep both checks.
- [Dependency notices](notices.ts) follow the production pnpm and Cargo graphs. Some archives omit upstream license files. Review their exact terms before adding an exception. Check `runtime/THIRD-PARTY-NOTICES.txt` in the extracted CLI and desktop resources, including the versioned MPL source link. Run both package tests after a dependency update.
- Web Push brought in `blake2b_simd` 1.0.5. Its archive declares MIT but omits the license file, which stopped packaging after compilation. Match the repository and version to the [upstream notice](https://github.com/oconnor663/blake2_simd/blob/47714dc3c424e82213d7f2eb4a833e3843017be5/LICENSE) at the revision in `.cargo_vcs_info.json`. Both package tests check the attribution and license text.
- The macOS dependency graph added by `trash` once blocked a nightly. The archives for `objc2`, `objc2-encode` and `objc2-foundation` omit the [upstream MIT terms](https://github.com/madsmtm/objc2/blob/d7d2fa23ceaa5e6096c923b081040e5d81b3b9df/LICENSE.md). Review each new version against its recorded source revision before extending the fallback. Cargo manifest and lockfile changes trigger package previews so the macOS smoke test checks the bundled notices before release.
- pnpm can list native packages for platforms it skipped. Following PDF.js into its optional Node canvas backend once made Linux packaging read a missing Android manifest. The CLI web client and desktop renderer both use the browser canvas. Skip that dependency only under PDF.js and keep the PDF.js notice in both package tests. Recheck this rule if PDF rendering moves to Node.
- Exclude the desktop’s two separately packaged Windows speech trees before opening their manifests. The desktop package test checks the versioned Windows notices and the absence of the speech folder on other platforms. Keep other missing manifests fatal.
- Add a step here only when both downloads need it. Keep installer and archive details in the owning app.

## Related docs

- [Application boundaries](../../AGENTS.md#application-boundaries)
- [Privacy review](../../AGENTS.md#privacy-review)
