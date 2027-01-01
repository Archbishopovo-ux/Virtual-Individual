<p align="center">
  <img src="docs/media/vi-logo.png" alt="VI 标志" width="64" height="64">
</p>

<h1 align="center">Virtual Individual · 虚拟个体</h1>

<p align="center"><strong>让虚拟存在，以个体的方式延续。</strong></p>

<p align="center">
  <a href="https://github.com/Archbishopovo-ux/Virtual-Individual/releases/tag/v0.1.0-dev-preview.1"><img alt="开发者预览 0.1.0" src="https://img.shields.io/badge/release-0.1.0--dev.preview.1-B5030F"></a>
  <img alt="Windows x64" src="https://img.shields.io/badge/platform-Windows%20x64-141416">
  <img alt="Rust/Dioxus" src="https://img.shields.io/badge/Rust-Dioxus-141416">
  <a href="LICENSE"><img alt="MITNC 1.1" src="https://img.shields.io/badge/license-MITNC%201.1-141416"></a>
</p>
<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>

VI 是创建、培养与迁出虚拟个体的本地优先环境。它从个体的连续性出发。交流本身具有意义，工作台可以成为个体额外拥有的能力，第一次对话不需要先有一项任务。

我们的研究方向是 **主动感知、语义理解、超长对话**。VI 模拟个体的连续性，不宣称 AI 拥有真实的主观意识。

<p align="center">
  <img src="docs/media/seen-standard-preview.png" alt="Seen 标准竖窗空窗状态" width="285">
  <br><sub>Seen 标准竖窗 · 离线渲染视觉预览</sub>
</p>

## 开发者预览 · 2027.01.01

这是 VI 的首个公开半开源开发者预览。当前包含标准竖窗、独立 Core 与 Host 接入、首次连接与领养、历史连续性及部分迁出机制。以轻量通用 VI 为起点，完整 Core 和正式安装版仍在研发。

| 本次包含 | 后续研发 |
| --- | --- |
| Windows x64 源码构建与启动 | 正式安装版与更多平台 |
| DeepSeek 账号登录 / API Key | 更广泛的模型服务接入 |
| 本地个体目录与对话历史 | 完整个体连续性及判断惯性验证 |
| Seen 标准竖窗与合成回归 | Subject–Inter–World 完整架构验收 |

[发布说明](RELEASE-NOTES.md) · [下载固定版本源码](https://github.com/Archbishopovo-ux/Virtual-Individual/releases/tag/v0.1.0-dev-preview.1)

## 快速开始

**环境要求：** Windows x64、Node 24.x（24.22.3 或更新版本）、npm、Rust 1.85.1 MSVC、MSVC 构建工具与 WebView2 Runtime。

在源码根目录打开 PowerShell：

```powershell
npm --prefix sdk ci --ignore-scripts --no-audit --no-fund
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'build'
cargo build --locked --manifest-path native/vi-core-rust/adapter/Cargo.toml
cargo build --locked --features desktop --manifest-path packages/vi-standard-window/Cargo.toml --bin vi-standard-window
node scripts/vi-launch/start-local.mjs
```

首次启动会准备独立预览目录，打开模型连接首屏。可选择 DeepSeek 官方账号登录或 API Key；登录本身不会发送对话消息。领养免费，推理按模型服务实际使用计费。

[完整开发指南](docs/DEVELOPER-GUIDE.zh-CN.md) · [隐私与连接细节](docs/DEVELOPER-GUIDE.zh-CN.md#本地隐私与模型连接边界)

**隐私提示：** 当前推理由所连接的服务提供，消息及所需上下文将发送给服务商。固定 DSH 的本地凭据为 YAML 文件，并非加密保险库；建议使用专用可撤销凭据，妥善保护个体目录。本预览默认不启用工作台或自主主动行为。

## 三端架构

| 层 | 职责 |
| --- | --- |
| **Seen** | 桌面窗口、视觉呈现与交互 |
| **Host** | 模型接入与运行生命周期 |
| **Core** | 个体连续性、状态、记忆与迁出 |

三端以明确接口为连接目标，各端独立演进。Core 的长期设计围绕 Subject、Inter、World 展开，完整实现与验收仍属于研发工作。

## 测试

固定版本在 Windows 上通过 **373 项自动化测试**（Node 279 + Rust 94），另有两项注明原因的跳过，无失败。真实 DSH 载体的八个场景采用合成回复，无付费推理。这些测试用于验证已覆盖的工程路径，不代表模型智能或所有真实账号的兼容性已经得到证明。

欢迎通过 [GitHub Issues](https://github.com/Archbishopovo-ux/Virtual-Individual/issues) 提交可复现问题与工程反馈。

## 许可与标识

本次发布中第一方源码采用 [MIT + No Capture 1.1（MITNC-1.1）](LICENSE) 限制性源代码可用许可证；第三方组件沿用原许可。**VI 与 Seen 商标权保留。** 详见[发行范围](LICENSE-SCOPE.md)和[第三方声明](NOTICE)。

私人个体及其记忆、个人数据、私有资产与模型权重均不在本次公开范围内。
