# VI (Virtual Individual) · 0.1.0 开发者预览

[English](README.md) · 半开源 / Source-available · Windows x64

VI 是创建、培养与迁出虚拟个体的本地环境。第一次交流不需要先配置角色、提示词或工作任务。研究方向是主动感知、语义理解和超长对话；虚拟个体可以拥有独立工作台能力，但交流本身有意义。VI 模拟个体的连续性，并不宣称 AI 拥有真实意识。

这是源码预览，尚非面向所有用户的安装版。Windows x64 是当前验证平台。

## 构建并打开

需要 Node 24.22.3 以上兼容 24.x（实测 24.22.3 与 24.24.0）、npm、Rust 1.85.1 MSVC、MSVC 构建工具及 WebView2 Runtime。在源目录打开 PowerShell：

```powershell
npm --prefix sdk ci --ignore-scripts --no-audit --no-fund
$env:CARGO_TARGET_DIR = Join-Path (Get-Location) 'build'
cargo build --locked --manifest-path native/vi-core-rust/adapter/Cargo.toml
cargo build --locked --features desktop --manifest-path packages/vi-standard-window/Cargo.toml --bin vi-standard-window
node scripts/vi-launch/start-local.mjs
```

初次运行会准备独立 `%LOCALAPPDATA%\VI-0.1.0-preview` 目录，不读取或覆盖其他本地个体。首次打开时先显式选择 DeepSeek 账号登录（优先）或 API Key 连接，授权验证成功后才进入标准竖窗。登录不会发送任何消息。账号通过 DSH 官方浏览器授权流程登录，并在本机连接后验证；需自行授权并承担模型服务实际费用。领养免费，不等于提供方推理永久免费。现阶段的源码包不含 API key、用户资料、身份私域或第三方安装程序。

若构建目录不同，用 `--build-dir` 指定含两个 EXE 的目录。若单独安装固定 DSH SDK，可用 `--sdk-package` 指定包目录。用 `--data-root` 指定新的本地预览根，`--prepare-only` 只验证并准备运行清单，不打开窗口。再次运行自动重开唯一已有个体；`--new` 显式领养另一位；多位时用 `--individual <id>` 选择。不会自动覆盖既有运行时、连接或个体目录。旧预览需按审定的迁移方式升级。

## 证据与边界

Windows 合成测试用于证明连接、隔离、首聊、历史、冷恢复、退出及限定同机迁出路径；它不证明外部模型能力、所有账号接入、跨设备迁移或思维惯性的普遍成立。建议备份自己的数据，不把任何生产个体或真实凭据当测试素材。技术开发、公开发版授权与实际可再分发二进制审计分别独立。

## 许可

本源码交付中第一方 VI 材料使用 MIT + No Capture（MITNC-1.1）源代码可用许可证，并非 OSI 认可的开源许可证；第三方已有许可证和 attribution 保持不变。VI 品牌及图标另有范围，见 `LICENSE-SCOPE.md`。本版为开发者预览，具体可公开使用范围见 LICENSE-SCOPE.md。

## 本地隐私与模型连接边界

DeepSeek 官方连接会把用户消息及生成答复所需的会话、记忆上下文发送给选定模型服务商。关闭独立 DSH 会话日志上传不代表本地推理，也不意味着模型服务商收不到正常上下文；连接前请查看其数据处理及计费条款。固定 DSH 文件凭据提供方会将 API Key 或账号授权凭据作为本地 YAML 值保存在个体 host-home/.credentials.yaml，并非加密保险库。请保护个体目录，不要同步或分享，预览请使用专用可撤销 key。个体应用级隔离不构成同操作系统用户下其他程序的安全边界。真实凭据及外部用户隐私验收仍未完成；预览默认不启用工作台及自主主动行为。
