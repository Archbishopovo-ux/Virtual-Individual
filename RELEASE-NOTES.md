# VI 0.1.0 Developer Preview 1

2027-01-01 | Source-available developer preview | Windows x64

VI (Virtual Individual) is a local environment for creating, cultivating and migrating virtual individuals. Our research focuses on proactive perception, semantic understanding and extended dialogue. This release does not assert consciousness or demonstrate general gains in those capabilities.

## Included
- Selected first-party VI source, an independent Rust desktop window and core adapter, Host connection/lifecycle code, memory and migration mechanisms, build instructions and synthetic tests.
- DeepSeek account authorization or API key connection. No account, credential, model weights or paid inference is bundled.
- The standard window only. No Sirius identity, artwork, memory, state, private history or production configuration.
- MIT + No Capture (MITNC-1.1) for the included first-party materials. Third-party licenses continue to apply; VI/Seen marks and visual assets have a separate limited permission, see LICENSE-SCOPE.md.

## Pre-release verification
- On Windows x64, Node 24.22.3: 279 passed, 2 skipped (POSIX-only permission and synthetic browser hover); zero failed.
- Rust/MSVC: 94 tests passed, zero failed; locked offline Core adapter and desktop builds succeeded.
- Actual pinned DSH with synthetic interception: eight connection/validation/recovery scenarios succeeded, zero real inference requests. The real launcher with a dummy UI and isolated Host/Core completed cleanly.
- Earlier R40 development evidence includes a single authorized official-account sign-in and a normal Windows launch; this does not prove all external accounts, production credentials, or generic live-model Q17 behavior.
- Source-only preview; not a stable installer, production privacy certification, general cognitive-inertia result, or completed architecture acceptance. See the README privacy notes and use a separate local preview data root.

## 中文发布说明

这是 Virtual Individual 的半开源开发者预览，以通用 VI 为范围。当前可在 Windows x64 上自行构建，以 DeepSeek 账号或 API Key 连接。个体领养免费；模型推理按服务实际使用计费。主动感知、语义理解与超长对话是研发方向，而非已经全面证明的效果。核心长期连续性、完整跨模型判断惯性、多平台及正式安装版仍待后续评估。

本次只发布清理后的通用源码及其必要构建资产，Sirius 个体与私有研发历史不公开。第一方源码适用 MITNC-1.1，第三方仍适用原许可，VI／Seen 商标权保留。欢迎开发者提交可复现的问题与反馈。
