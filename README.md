<!-- VI developer preview -->
<p align="center">
  <img src="docs/media/vi-logo.png" alt="VI logo" width="64" height="64">
</p>

<h1 align="center">Virtual Individual</h1>

<p align="center"><strong>A virtual existence, with a continuity of its own.</strong></p>

<p align="center">
  <a href="https://github.com/Archbishopovo-ux/Virtual-Individual/releases/tag/v0.1.0-dev-preview.1"><img alt="Release: developer preview 1" src="https://img.shields.io/badge/release-0.1.0--dev.preview.1-B5030F"></a>
  <img alt="Windows x64" src="https://img.shields.io/badge/platform-Windows%20x64-141416">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-Dioxus-141416">
  <a href="LICENSE"><img alt="MITNC 1.1" src="https://img.shields.io/badge/license-MITNC%201.1-141416"></a>
</p>
<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>

VI is a local-first environment for creating, cultivating and migrating virtual individuals. Its starting point is the continuity of an individual, rather than a task. Conversation can have meaning in its own right; a workbench may be an additional capability.

Our research focuses on **proactive perception**, **semantic understanding**, and **extended dialogue**. VI simulates individual continuity without making claims about subjective consciousness.

<p align="center">
  <img src="docs/media/seen-standard-preview.png" alt="Seen standard window, empty-state visual preview" width="285">
  <br><sub>Seen standard window · rendered offline visual fixture (Chinese UI)</sub>
</p>

## Developer preview · 2027.01.01

This is our first public, source-available developer preview. It includes the standard desktop window, independent core and Host integration, first-use connection and adoption, continuity and selected migration mechanisms. It is deliberately a lightweight starting point, not a complete general-purpose VI or a production installer.

| Included in this preview | In research or development |
| --- | --- |
| Windows x64 source build and launch | Stable installer and broader platform support |
| DeepSeek account sign-in or API Key | Broader provider compatibility |
| Local individual roots and conversation history | Comprehensive individual continuity and cognitive-inertia evaluation |
| Standard Seen window and synthetic regression tests | Full Subject–Inter–World architecture acceptance |

[Release notes](RELEASE-NOTES.md) · [Download source snapshot](https://github.com/Archbishopovo-ux/Virtual-Individual/releases/tag/v0.1.0-dev-preview.1)

## Getting started

**Requirements:** Windows x64, Node 24.x (24.22.3 or later), npm, Rust 1.85.1 with MSVC build tools, and WebView2 Runtime.

From the source directory in PowerShell:

```powershell
npm --prefix sdk ci --ignore-scripts --no-audit --no-fund
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'build'
cargo build --locked --manifest-path native/vi-core-rust/adapter/Cargo.toml
cargo build --locked --features desktop --manifest-path packages/vi-standard-window/Cargo.toml --bin vi-standard-window
node scripts/vi-launch/start-local.mjs
```

The first launch creates an independent local preview profile and opens the connection screen. Choose official DeepSeek account sign-in or an API Key. Sign-in itself sends no conversation message. Adoption is free; model inference is subject to the provider's actual usage charges.

[Full developer guide and tests](docs/DEVELOPER-GUIDE.md) · [Privacy and connection details](docs/DEVELOPER-GUIDE.md#local-privacy-and-connection-limits)

**Privacy:** inference is provided by the connected service, not performed locally. The selected provider receives messages and relevant context. The pinned DSH credential store is local YAML rather than an encrypted vault; prefer a dedicated, revocable credential and keep your individual directory private. This preview has no enabled workbench or autonomous initiative by default.

## Architecture

| Layer | Responsibility |
| --- | --- |
| **Seen** | Desktop window, presentation and interaction |
| **Host** | Model connection and runtime lifecycle |
| **Core** | Individual continuity, state, memory and migration |

The layers are intended to evolve independently through explicit interfaces. The longer-term Core design is organized around Subject, Inter and World; complete implementation and acceptance remain research work.

## Verification

The pinned release passed **373 automated tests** on Windows (279 Node + 94 Rust), with two documented skips and no failures. Eight real DSH carrier scenarios used synthetic responses and no paid inference. These tests verify the covered engineering paths, rather than general model intelligence or real-account compatibility.

Reproducible issue reports and engineering feedback are welcome via [GitHub Issues](https://github.com/Archbishopovo-ux/Virtual-Individual/issues).

## License and identity

First-party source in this snapshot is licensed under [MIT + No Capture 1.1 (MITNC-1.1)](LICENSE), a restricted source-available license. Third-party components retain their own licenses. **VI and Seen trademark rights are reserved.** See [distribution scope](LICENSE-SCOPE.md) and [notices](NOTICE).

Private individuals, their memories, personal data, private assets and model weights are not included.
