# Inkline · 墨线双语网页翻译

[![License](https://img.shields.io/badge/License-Apache--2.0-c84426.svg)](./LICENSE)

**Inkline（墨线）** 是一款基于 **Apache-2.0 协议** 独立净室实现的开源极简双语网页翻译应用。遵循克制的纸墨编辑部审美与「零干扰阅读」哲学：

- **桌面端页面零悬浮元素**：无悬浮球、无划词气泡、无广告、零遥测、无自托管后端；通过工具栏 Popup 或 `Alt+T` 一键翻译与一键 **100% 无损复原** DOM。
- **移动端无障碍覆盖**：仅在触控屏（`pointer: coarse`）通过 Shadow DOM 渲染一枚可关闭的单手轻胶囊，并提供 Firefox for Android、iOS Safari Web Extension 及通用移动端 Userscript 三种形态。
- **可插拔鉴权与传输层（`TranslationTransport`）**：网页文本仅从浏览器直连你所选的服务或本机 CLI 进程。
- **高可靠双语 DOM 引擎**：正文提取、纯 DOM 行内标记保真（杜绝 `innerHTML` XSS 风险）、视口优先调度 + SPA 追踪、批处理失配自动二分重试、类 TCP 自适应限速、内容寻址 IndexedDB 缓存与 4 套纸墨排版预设。

---

## 快速构建与验证

环境要求：Node.js 20+（推荐 Node 22/24）。

```bash
npm install

# 运行类型检查、Vitest 单元测试、全平台构建及 Native Host 真实帧通信烟测
npm run verify
```

单独构建各目标产物：

| 命令 | 产物路径 | 目标平台 |
| --- | --- | --- |
| `npm run build:chrome` | `.output/chrome-mv3/` | Chrome / Edge / Brave / Arc |
| `npm run build:firefox` | `.output/firefox-mv3/` | Firefox Desktop & Firefox for Android |
| `npm run build:safari` | `.output/safari-mv3/` | macOS & iOS Safari Web Extension |
| `npm run build:userscript` | `dist/inkline.user.js` | iOS (Stay / Userscripts) · Android (Tampermonkey / Violentmonkey / Via) |
| `npm run build:native-host` | `dist/native-host/inkline-host` | 桌面 Local CLI Agent 桥接器（Native Messaging Host） |

---

## 各平台安装指南

### 1. Chrome / Edge / Brave / Arc（桌面端）
1. 运行 `npm run icons && npm run build:chrome`。
2. 打开 `chrome://extensions`（或 `edge://extensions` / `brave://extensions`），开启**开发者模式**。
3. 点击**加载已解压的扩展程序**，选择 `.output/chrome-mv3/`。
4. 记下扩展卡片中的 **Extension ID**（如需使用 Local CLI Agent 桥接器，注册时会用到）。

### 2. Firefox 桌面端与 Firefox for Android
1. 运行 `npm run icons && npm run build:firefox`。
2. **桌面临时加载**：访问 `about:debugging#/runtime/this-firefox` → **临时载入附加组件** → 选择 `.output/firefox-mv3/manifest.json`。
3. **Firefox for Android**：生成的 `manifest.json` 已内置 `browser_specific_settings.gecko_android` 与 `data_collection_permissions: { required: ["none"] }`，可直接通过 `web-ext run --target=firefox-android` 调试或提交 AMO 签名安装。

### 3. macOS & iOS Safari Web Extension
1. 在 macOS（已安装 Xcode）上运行一键打包脚本：
   ```bash
   bash scripts/package-safari.sh
   ```
2. 脚本会先构建 `.output/safari-mv3/`，随后调用 `xcrun safari-web-extension-converter` 生成包含 macOS 与 iOS Target 的 Xcode 工程 `xcode-safari/Inkline/Inkline.xcodeproj`。
3. 在 Xcode 中配置签名团队并运行，随后在 Safari 设置 → 扩展中启用 **Inkline**。

### 4. 移动端通用 Userscript（iOS / Android）
由于 iOS/Android 版 Chrome 不支持 WebExtensions，可直接使用复用同一套核心 DOM 引擎与 IndexedDB 缓存的 Userscript：
1. 运行 `npm run build:userscript` 生成 `dist/inkline.user.js`。
2. 导入至移动端脚本管理器：
   - **iOS Safari**：[Stay](https://apps.apple.com/app/stay-for-safari/id1591620171) 或 [Userscripts](https://apps.apple.com/app/userscripts/id1463298887)
   - **Android**：Tampermonkey / Violentmonkey（搭配 Kiwi / Lemur / Firefox）或 Via 浏览器
3. 在任意网页点击右下角轻胶囊的 `⚙` 图标（或通过脚本管理器菜单「Inkline: 打开设置」）填入 OpenAI-Compatible API 配置即可使用。

---

## 翻译引擎配置与本地 CLI Agent 桥接

打开扩展设置页（Options）可在 4 种引擎间一键切换，并通过统一的 **「测试连接」** 校验延迟与真实译文：

1. **OAuth 2.0 PKCE（OpenRouter 一键登录）**
   - 标准 RFC 7636 `S256` PKCE，浏览器内 `chrome.identity.launchWebAuthFlow` 完成授权，API Key 仅存储在本地 `chrome.storage.local`。
2. **桌面 Local CLI Agent Bridge（Native Messaging）**
   - 直接复用本机已登录的 `claude`（Claude Code）、`codex`、`gemini` CLI 或自定义可执行文件，移动端自动隐藏该选项。
   - **安全硬约束**：
     - 始终强制 `shell: false`，禁止直接调用 `sh/bash/zsh/cmd/powershell` 与任何 shell 拼接；
     - 不可信网页文本**只通过 `stdin` 传入**，绝不进入命令行 `argv`；
     - 每次请求生成 128-bit 随机 Nonce 围栏隔离网页正文，防止网页 Prompt Injection 劫持；
     - 强制启用只读 / 无工具 / 无会话持久化参数：
       - `claude -p --tools "" --no-session-persistence --output-format text`
       - `codex exec --sandbox read-only --ephemeral -`
       - `gemini --sandbox --approval-mode plan -p ""`
     - `stdin` 关闭时等待所有在途异步请求刷新完毕后优雅退出。
   - **注册本机 Manifest**：
     - **macOS / Linux**：
       ```bash
       npm run build:native-host
       bash scripts/install-native-host.sh --extension-id <你的_Chrome_扩展_ID>
       ```
     - **Windows (PowerShell)**：
       ```powershell
       npm run build:native-host
       powershell -ExecutionPolicy Bypass -File scripts\install-native-host.ps1 -ExtensionId <你的_Chrome_扩展_ID>
       ```
   - 运行真实 `stdin/stdout` 4 字节小端帧烟测验证桥接器：
     ```bash
     npm run smoke:native-host
     ```
3. **Chrome Built-in On-Device `Translator` API**
   - 零配置、完全端侧运行，自动展示语言对实时可用性（`available / downloadable / unavailable`），并内置行内占位符切分与回拼以保真链接与行内代码。
4. **OpenAI-Compatible（BYOK / 本地模型）**
   - 内置 OpenAI、DeepSeek、Ollama（`http://localhost:11434/v1`）、LM Studio（`http://localhost:1234/v1`）快捷预设，支持 **Zod 校验的 JSON 粘贴导入**。

---

## 排版风格与快捷键

- **快捷键**：`Alt+T` 切换「翻译此页 / 恢复原文」（焦点位于 `<input>`、`<textarea>`、`<select>` 或 `contenteditable` 内时自动忽略，绝不误触）。
- **4 套内置纸墨排版预设**：
  1. **朱砂细线（Hairline）** — 2px 朱砂左侧细线，克制清晰
  2. **淡墨批注（Muted）** — 柔和批注灰度，降低视觉干扰
  3. **暖纸底色（Tinted）** — 极轻暖纸底纹，提升段落区分度
  4. **微虚下线（Underline）** — 细腻朱砂点状下划线
- 自动计算宿主祖先背景 WCAG 相对亮度并结合 `prefers-color-scheme` 切换译文深浅色对比度；支持 **双语对照 / 仅译文** 零重译即时切换。

---

## 项目结构

```text
src/
├── core/
│   ├── cache/idb-cache.ts          # SHA-256 内容寻址 IndexedDB 缓存 + 过期清理
│   ├── dom/                        # 正文提取、语言判定、行内编解码(零 innerHTML)、对比度与无损渲染器
│   ├── engine/                     # BatchQueue(失配二分重试)、AdaptivePacer(类 TCP 拥塞控制)、PageTranslator
│   ├── protocol/                   # MV3 长连接 Port 心跳保活通道
│   └── transports/                 # OAuth PKCE / Native Bridge / Chrome Built-in / OpenAI-Compat
├── native-host/                    # 4 字节 LE 帧编解码、加固 CLI 预设与优雅退出主循环
├── entrypoints/                    # WXT background / content / popup(320px) / options
└── userscript/entry.ts             # 跨平台移动端 Userscript 入口
scripts/                            # 图标生成、Userscript/Native Host 打包、Safari 转换与多平台注册脚本
tests/                              # Vitest 单元测试与 DOM 集成测试
```

---

## 开源协议

本项目基于 [Apache License 2.0](./LICENSE) 开源发布。
