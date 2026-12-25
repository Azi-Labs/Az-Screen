# Az-Screen 仓库协作与工程规范

本地跨平台（macOS + Windows）截图、标注、贴图、识字、翻译、二维码识别、长截图与录屏工具。

## 构建与验证命令

```sh
# 1. 前端单元测试与类型/打包检查
npm test
npm run build

# 2. 浏览器 UI 回归（macOS 示例）
AZ_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:ui

# 3. Rust 单元测试（纯逻辑 + 本地 Mock HTTP + 二维码 + 图像编码）
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 4. Rust 原生集成测试（macOS Vision OCR / 长图拼接 / FFmpeg 录屏导出）
AZ_OCR_TEST="$PWD/qa-output/ocr-fixture.png" cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored --nocapture

# 5. 构建桌面安装包（macOS .app / Windows NSIS）
npm run tauri build -- --bundles app
npm run tauri build -- --bundles nsis
```

> **macOS 打包说明**：`src-tauri/Cargo.toml` 必须保留 `[profile.release.build-override] strip = false`，否则 `strip = "symbols"` 会剥离过程宏（如 `phf_macros`）符号导致 macOS Release 编译失败。

## 核心架构与状态边界

- **macOS 多屏与窗口模型**：
  - 应用启用 `LSUIElement` / `ActivationPolicy::Accessory`，静默常驻菜单栏，不抢占全屏 Space。
  - macOS 多显示器时按屏创建独立取景窗口（`shot`、`shot-1`、…），避免系统「显示器具有单独空间」裁剪跨屏窗口；所有后端取景校验统一通过 `is_shot(label)`。
  - 贴图窗口通过 `platform::show_overlay(&w, false)` 呈现，不抢占当前前台应用焦点；Retina 屏幕下剪贴板与历史重新贴图均通过 `platform::scale_at(x, y)` 换算逻辑点尺寸。
- **前端叠加模式互斥**：
  - `Session` 中的 `reading`（OCR 选字）、`translating`（截屏翻译）、`scanning`（二维码/条码）、`scrolling`（长截图）、`recording`（录屏）互斥；进入任一模式须关闭其他叠加模式并结束未提交文字输入。
  - 贴图旋转/翻转（`turn` / `flipX` / `flipY`）保存在 `PinModel`，标注坐标保留在原始文档空间，通过 `transformUnit` / `inverseTransformUnit` 与 `transformCanvas` 统一投影与导出。
- **后端锁与互斥约定**：
  - `scroll_start` 与 `recording_begin` 彼此检查互斥，不能同时进行。
  - 外部网络仅在用户主动触发「截屏翻译」时由 `src-tauri/src/translate.rs` 发起（Bing / Google / OpenAI 兼容 / DeepL），基础截图、OCR、二维码、长图与录屏完全离线。
