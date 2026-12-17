# Az-Screen

[产品官网](https://azi-labs.github.io/Az-Screen/) · [在线标注演示](https://azi-labs.github.io/Az-Screen/#try) · [桌面快捷键](https://azi-labs.github.io/Az-Screen/#keys)

Windows 与 macOS 的本地截图、标注和贴图工具。当前版本 **0.2.0 · M0–M2 内部试用**。Windows x64 已构建，本次尚未完成 macOS 编译与真机验收。

![Az-Screen 工作台](docs/images/workbench.png)

## 第一次使用

打开应用，点击「开始截图」或按 `Ctrl+1`。先悬停在一个窗口上，单击可以选中窗口，直接拖动可以框选。画一支箭头、标两个序号，再按 `Ctrl+T` 或 `⌘+T` 贴到桌面。滚轮缩小贴图，按 `E` 改箭头方向，复制时仍会使用原始分辨率。

关闭工作台会保留托盘和热键。托盘菜单可打开工作台、释放鼠标穿透，或退出应用。检测到快捷键冲突时，工作台显示实际按键。程序会依次尝试加入 Alt 和 Shift+Alt，允许与已有的截图工具共存。可在「设置」重新绑定全局快捷键、选择快速保存目录、切换外观和调整常用标注工具。

![Az-Screen 框选与标注示例](docs/images/editor.png)

### 操作速查

全局数字快捷键在 Mac 上使用 Control。下表的「主键」在 Windows 上用 Ctrl，在 Mac 上用 Command。

| 操作 | 按键或手势 |
| --- | --- |
| 截图、从剪贴板贴图、恢复上一张关闭的贴图 | `Ctrl+1`、`Ctrl+2`、`Ctrl+3` |
| 选取当前屏幕，再选整个桌面 | 连按两次 `主键+A` |
| 移动与精调 | 拖八个控制点调整边界，拖选区内部移动，按住空格临时平移。方向键移动 1 像素，Shift 加方向键移动 10 像素 |
| 取色 | `C` 复制 HEX，`Shift+C` 复制 RGB。选区确定前取色会结束截图 |
| 选择、矩形、椭圆、直线、箭头 | `V`、`R`、`O`、`L`、`A`。按 Shift 画正方形、圆或固定角度的线 |
| 画笔、荧光笔、文字、序号 | `P`、`H`、`T`、`N`。编辑文字时回车换行，主键加回车提交，Esc 放弃，双击重新编辑 |
| 马赛克、模糊、实色遮挡 | `M`、`B`、`D`。遮盖敏感信息时使用不透明实色，并复制或保存合成图 |
| 修改标注 | 点按图元后拖动，选中箭头或线段可拖端点。滚轮调粗细，Delete 删除，Alt 拖动能在已有图元上绘制 |
| 撤销与重做 | `主键+Z`、`主键+Shift+Z` 或 `主键+Y` |
| 移动或收起工具栏 | 拖最左的把手，`Tab` 隐藏或显示 |
| 复制 | Enter、`主键+C` 或双击选区空白 |
| 另存、快速保存 | `主键+S`、`主键+Shift+S`。快速保存默认写入图片目录下的 Az-Screen 子目录，同秒重名自动编号 |
| 原位贴图 | `主键+T` |
| 贴图对照 | 拖动移动窗口，滚轮缩放，按住主键滚轮调透明度。双击空白或 `0` 回到原始大小，`R` 切换缩略 |
| 在贴图内编辑 | `E` 或悬停后点铅笔。右键可开启鼠标穿透，从托盘或贴图列表中找回 |
| 退出 | `Esc` 放弃当前操作、退出编辑或关闭贴图 |

### 数据与边界

- 捕获、绘制和导出在本地完成。截图和贴图无须登录。主动贴图时读取剪贴板图片。普通复制和 PNG 文件只包含合成像素。
- 编辑稿含裁剪底图和标注，实色覆盖可以在编辑稿里撤销。要发给别人时请使用复制或保存。关闭的贴图仅在当前进程内保留，最多 8 张，按 128 MiB 底图预算回收，至少保留最后一张。退出前请保存需要的结果。
- 热键、目录、外观、吸附、常用工具写入应用配置目录的 `settings.json`。画笔颜色与粗细在本地 WebView 中按工具保存。
- 当前支持窗口级吸附、区域截图和 PNG 导出。控件级吸附、OCR、持久历史、滚动长截图、录屏属于后续阶段。当前用例、实测数字和待验证项见 [M0–M2 验收记录](docs/m0-m2.md)。

## 开发与构建

准备 Node.js 24、Rust stable 和平台工具。Windows 使用 MSVC、Windows SDK 与 WebView2，macOS 使用 macOS 14 或更新版本与带相应 SDK 的 Xcode。首次在 Mac 截图时按系统提示允许屏幕录制。

```sh
npm ci
npm run tauri dev
```

```sh
npm test
npm run build
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --lib
cargo clippy --locked --release --manifest-path src-tauri/Cargo.toml --lib --tests -- -D warnings
```

界面回归使用生成图和模拟的系统接口。将环境变量 `AZ_CHROME` 指向本机 Chromium、Edge 或 Chrome 可执行文件，再运行 `npm run test:ui`。测试输出在 `qa-output/`，不读取真实剪贴板。

| 构建目标 | 本地命令 |
| --- | --- |
| Windows 独立 EXE | `npm run tauri build -- --no-bundle` |
| Windows 当前用户安装包 | `npm run tauri build -- --bundles nsis` |
| macOS 应用 | `npm run tauri build -- --bundles app` |
| macOS 磁盘映像 | `npm run tauri build -- --bundles dmg` |

输出在 `src-tauri/target/release/` 及其 `bundle/` 子目录。仓库内的手动工作流可在两个平台分别检查构建。应用分发签名与公证尚未配置。

## 源码导航

- [工作台](src/Home.tsx) · [取景及贴图窗口](src/Editor.tsx) · [输入与编辑命令](src/session.ts) · [几何和历史](src/model.ts) · [预览与导出](src/render.ts)
- [窗口与托盘](src-tauri/src/lib.rs) · [Windows](src-tauri/src/windows.rs) · [macOS](src-tauri/src/capture.m) · [保存与剪贴板](src-tauri/src/io.rs)
- [原始开发方案](DEVELOPMENT_PLAN.md) · [源码调研](docs/source-study.md) · [验收规格](docs/acceptance.md)
