# VI (Virtual Individual) — 0.1.0 Developer Preview

[简体中文](README.zh-CN.md) · Source-available · Windows x64

VI is a local environment for creating, cultivating and migrating independent virtual individuals. The product research goals are proactive perception, semantic understanding, and extended dialogue. Workbench execution is independent of conversation; the first conversation does not require a task. This is a developer preview, not a stable end-user release. Synthetic lifecycle tests establish isolation and recovery, not actual model intelligence, consciousness, or long-context accuracy.

## Windows development build

Prerequisites: 64-bit Windows, Node ^24.22.3 (tested with 24.22.3 and 24.24.0), npm, Rust 1.85.1 (MSVC toolchain), MSVC build tools, WebView2 Runtime. The DSH package is pinned to 0.4.1-alpha.1. Use physical, canonical paths for Node and the runtime files, not junction aliases; the launcher rejects noncanonical or hard-linked executable paths. Install the pinned SDK separately; no production profile or existing individual's credentials are needed. Cargo.lock files must remain unchanged. Do not attach a real account for synthetic testing.

```powershell
npm --prefix sdk ci --ignore-scripts --no-audit --no-fund
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'build'
cargo build --locked --manifest-path native/vi-core-rust/adapter/Cargo.toml
cargo build --locked --features desktop --manifest-path packages/vi-standard-window/Cargo.toml --bin vi-standard-window
rustc --edition=2021 test/connection-window.rs -o build/synthetic-window.exe
$env:VI_R24_STUB = (Resolve-Path build/synthetic-window.exe).Path
node --test test/connection.test.mjs test/vi-first-use-window.test.mjs test/vi-adoption-window.test.mjs test/vi-adoption.test.mjs test/session-log-privacy.test.mjs test/migration-workbench.test.mjs test/vi-specialty-bench.test.mjs
cargo test --locked --manifest-path packages/vi-standard-window/Cargo.toml --test first_use_view --test adoption_view
$cli = (Resolve-Path sdk/node_modules/@deepseek-ai/dsh).Path
node test/connection-live.mjs $cli
node test/connection-entry.mjs $cli (Resolve-Path build/debug/core-dsh-adapter.exe).Path
```

The last two tests use the real DSH carrier with synthetic responses and no real model credentials. Windows tests are not evidence for other platforms. Model requests in these tests are intercepted; do not substitute a real provider key. A real first-use launch requires an explicit independent profile and runtime manifest (with SHA256 pins for Node, DSH manifest and both executables), plus authorized route settings; this candidate does not provide a public installer, a configured account or a ready-to-use model. The sole lifecycle entry is `node scripts/vi-launch/launch-individual.mjs`; the development `--first-use` workflow is exercised by `test/connection-entry.mjs` in a new isolated root.

## Boundaries

`native/vi-core-rust` and `packages/vi-core` contain the core and host bridge; `scripts/vi-launch` owns individual lifecycle; `packages/vi-standard-window` owns the standard desktop window; `packages/vi-continuity` and related packages provide memory and migration support. Historical compatibility names and persisted schema identifiers are retained to avoid breaking recovery and role expression behavior. Do not share individual roots, credentials, memory or session data with another individual.

## License

First-party VI materials in this source distribution: MIT + No Capture (MITNC-1.1), see LICENSE. This is a restricted source-available license, not an OSI-approved open-source license. Third-party code and dictionary notices remain applicable. Brand marks and artwork are separately governed; see LICENSE-SCOPE.md. The distribution scope applies to this released snapshot only; follow the license and preserve third-party notices.


## Start the Windows source preview after building

After installing the pinned SDK and compiling the two executables as above, start from the source directory:

```powershell
node scripts/vi-launch/start-local.mjs
```

This prepares a separate `%LOCALAPPDATA%\VI-0.1.0-preview` runtime; it does not migrate or overwrite an existing VI or another individual's files. The first-use window asks for explicit connection authorization before opening the conversation window. Sign-in alone sends no message. Choose official DeepSeek account sign-in (recommended) or API Key. Account sign-in uses DSH’s official browser authorization flow and the individual’s local credential store; no account is bundled. The software is free to adopt; inference may cost money under the provider's own terms. This preview does not include credentials, a free inference allowance, or a bundled third-party installer. It works with the existing launcher; it is not a second runtime.

If you built elsewhere, pass `--build-dir <directory containing both executables>`. If you intentionally installed the pinned SDK in a separate physical location, pass `--sdk-package <absolute DSH package directory>`. `--data-root <new folder>` keeps the preview isolated. `--prepare-only` validates and creates the manifest offline without opening a window. On later starts the sole existing individual reopens. `--new` explicitly starts another adoption; `--individual <id>` is required when choosing among multiple individuals. Existing preview roots and their runtime/route settings are never automatically overwritten; if a newer source distribution changes the launcher, use a separate preview data root or a verified migration path.

## Local privacy and connection limits

The official DeepSeek route sends your message and the conversation/memory context needed for the response to the selected provider. Disabling the separate DSH session-log contributor does not make inference local or prevent the provider from receiving normal context. Review the provider's data and billing terms before connecting. The pinned DSH file credential provider stores the API key or account grant in the individual's host-home/.credentials.yaml as a local YAML value, not an encrypted vault. Protect the individual directory, do not synchronize or share it, and use a dedicated revocable key for a preview. Separate application identities are not protection against other programs running as the same OS user. No production credential or external-user privacy assessment has been completed. The preview has no enabled workbench or autonomous initiative by default.
