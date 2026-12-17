# Az-Screen

[产品官网](https://screen.azi36.com/) · [在线标注演示](https://screen.azi36.com/#try) · [桌面快捷键](https://screen.azi36.com/#keys)

Windows 与 macOS 的本地截图、标注、贴图、长截图和录屏工具。当前源码已进入 **M6 稳定性与操作体验**。0.2.0 试用包对应 M0–M2。M3–M6 尚未打包，macOS 编译与真机验收待完成。

![Az-Screen 工作台](docs/images/workbench.png)

## 第一次使用

打开应用，点击「开始截图」或按 `Ctrl+1`。悬停先选窗口，再细化到按钮或列表。单击确认，直接拖动可以框选。画一支箭头、标两个序号，再按 `Ctrl+T` 或 `⌘+T` 贴到桌面。滚轮缩小贴图，按 `E` 改箭头方向，复制时仍会使用原始分辨率。

关闭工作台会保留托盘和热键。托盘菜单可临时隐藏贴图、恢复显示、解除鼠标穿透或退出应用。原有三个全局快捷键发生冲突时，程序依次尝试加入 Alt 和 Shift+Alt，工作台显示实际按键。隐藏或显示贴图的全局快捷键默认留空。可在「设置」重新绑定全局快捷键、选择快速保存目录、切换外观和调整常用标注工具。

![Az-Screen 框选与标注示例](docs/images/editor.png)

### 操作速查

全局数字快捷键在 Mac 上使用 Control。下表的「主键」在 Windows 上用 Ctrl，在 Mac 上用 Command。

| 操作 | 按键或手势 |
| --- | --- |
| 截图、从剪贴板贴图、恢复上一张关闭的贴图 | `Ctrl+1`、`Ctrl+2`、`Ctrl+3` |
| 切换吸附层级 | 悬停后滚轮向上选父级，向下选子级。按住 Alt 或 Option 暂停吸附 |
| 选取当前屏幕，再选整个桌面 | 连按两次 `主键+A` |
| 移动与精调 | 拖八个控制点调整边界，拖选区内部移动，按住空格临时平移。方向键移动 1 像素，Shift 加方向键移动 10 像素 |
| 取色 | `C` 复制 HEX，`Shift+C` 复制 RGB。选区确定前取色会结束截图 |
| 刷新当前画面 | 轻按 `F5` 或点选区尺寸旁的刷新按钮。按住 `F5` 查看桌面，松开时重新截图，保留选区、标注和撤销记录 |
| 重截同一位置 | 刚进入截图时按 `R` 调出最近选区，再按可切换更早的区域，`Shift+R` 反向切换。也可从托盘点「重截上次区域」 |
| 选择、矩形、椭圆、直线、箭头 | `V`、`R`、`I`、`F`、`A`。按 Shift 画正方形、圆或固定角度的线 |
| 录制屏幕 | 框选后按 `G`，设置帧率、延迟和声音。点击录制或按 Enter 开始。工具栏有焦点时，空格暂停或继续，Enter 停止。切换到其他应用后可用截图全局快捷键停止 |
| 摄像头叠加 | 录制前点摄像头，启用后拖动画面定位。可同时放两个镜头，分别调整形状、大小、边框、镜像和旋转 |
| 显示按键 | 点键盘图标启用快捷键、功能键和导航键提示。普通录制可在回放中隐藏提示、选择顶部或底部、修改配色、字号和停留时间 |
| 录制中标注 | 点画笔，或在浮动栏有焦点时按 `P`。画箭头、框、序号、笔迹或高亮，右键或 `Esc` 返回桌面操作。标注会留在画面中，可从画笔栏擦除或清空 |
| 回放与导出 | 拖动时间轴两端裁剪，空格播放或暂停，左右键逐帧定位。选择 MP4、GIF 或 WebP，主键加 S 另存，加 Shift 快速保存。主键加 C 保存并复制文件 |
| 长截图 | 在一块显示器内框选滚动区，按 `L`，将鼠标移入选区滚动。可在预览旁切换横向。再按 `L` 暂停或继续，`A` 开关自动滚动 |
| 长图裁剪与编辑 | `J` 设起点，`K` 设终点，主键加 Z 撤销上一段。`E` 完成并标注，`O` 识字，`Shift+C` 复制全文，`Esc` 返回原选区 |
| 画笔、荧光笔、文字、序号 | `P`、`H`、`T`、`N`。编辑文字时回车换行，主键加回车提交，Esc 放弃，双击重新编辑 |
| 马赛克、模糊、实色遮挡 | `M`、`B`、`D`。遮盖敏感信息时使用不透明实色，并复制或保存合成图 |
| 修改标注 | 点按图元后拖动，选中箭头或线段可拖端点。滚轮调粗细，Delete 删除，Alt 拖动能在已有图元上绘制 |
| 撤销与重做 | `主键+Z`、`主键+Shift+Z` 或 `主键+Y` |
| 移动或收起工具栏 | 拖最左的把手，`Tab` 隐藏或显示 |
| 复制 | Enter、`主键+C` 或双击选区空白 |
| 另存、快速保存 | `主键+S`、`主键+Shift+S`。快速保存默认写入图片目录下的 Az-Screen 子目录，同秒重名自动编号 |
| 原位贴图 | `主键+T` |
| 贴图对照 | 拖动或用方向键移动，Shift 加方向键加快。图片滚轮缩放，Alt 或 Option 加滚轮微调，主键加滚轮调透明度。中键、双击空白或 `0` 回到原始大小，`R` 或 Shift 加双击切换缩略 |
| 临时隐藏贴图 | 浏览时按 `B` 隐藏当前贴图。托盘或工作台可以批量隐藏和恢复。单张显示、定位或解除穿透可在「贴图」页操作 |
| 在贴图内编辑 | `E` 或悬停后点铅笔。右键可开启鼠标穿透，从托盘或贴图列表中找回 |
| 图片贴图直接选字 | 默认将鼠标移到文字上就能拖选。按住 Alt 或 Option 可从文字上拖动贴图。主键加 A 全选，Shift+C 或按住 Shift 右击复制全部文字 |
| 截图和贴图识字 | 按 `O`，单击一行、行内拖选或跨行框选。按主键加 C 复制，未选中时复制全部。用铅笔校对，Esc 返回图片 |
| 文字和颜色贴图 | 复制文字、`#3568FF` 或 `rgb(53, 104, 255)` 后按 `Ctrl+2`。用 `E` 编辑。点选颜色值复制 HEX、RGB、HSL 或 HSV |
| 查找结果 | 工作台打开「历史」，按日期、来源、识别文字或便签内容筛选，点缩略图重新贴出 |
| 退出 | `Esc` 放弃当前操作、退出编辑或关闭贴图 |

### 数据与边界

- 捕获、绘制、文字识别和搜索在本机完成。Windows 使用系统 OCR 语言组件，Mac 使用 Vision。Mac 的控件吸附需允许辅助功能，设置中可以请求或重新检查。
- 只有主动贴图时才读取剪贴板。历史默认保留 100 条、图像与预览等内容合计上限 512 MiB，可调整或停用。取消截图不入库。自动识字只处理最终合成图，原图、撤销栈和识别文字均不会夹带在导出 PNG 中。
- 编辑稿独立保存在应用本地数据目录的 `library.sqlite3`，包含能撤销实色遮挡的底图。关闭后可恢复最近 8 张，重启后可用 `Ctrl+3` 逐张恢复。清空历史会保留编辑稿，在「贴图」页可以单独清除已关闭的恢复记录。
- 热键、目录、外观、吸附、常用工具写入应用配置目录的 `settings.json`。画笔颜色与粗细在本地 WebView 中按工具保存。
- 长截图请在选区旁给预览留出位置。超长图可分段查看和编辑，整图保存为原分辨率 PNG。超过整图复制预算时会让你选择保存整图或复制、贴出当前分段。分块保存的超长图不写入历史。
- 录屏默认 24 FPS，显示指针，系统声音和麦克风独立开关，默认关闭。普通录制停止后进入回放，快速录制直接保存 MP4。录屏草稿位于应用本地数据目录的 `recordings`，中断后可从工作台尝试恢复。
- 摄像头和按键显示默认关闭。启用摄像头后即开始预览，暂停期间保留预览。摄像头与标注随画面录入。按键提示只展示组合键和功能导航键，跳过单独输入的字母、数字和标点。显示期间会检测其他应用中的快捷键，讲解敏感内容前可暂停或临时关闭提示。
- 重截会重新采集当前画面。最近选区只在本次运行中保存，最多 100 个，受历史数量上限控制。退出应用、清空历史或检测到显示布局变化后清除。手动框选或调整位置后，`R` 仍是矩形工具。
- 录屏草稿在工作台按时间列出，可选择一份恢复回放或丢弃。录制时点托盘退出可以保留草稿再退出。两路音频的原始文件每小时约需 1.38 GB，视频、回放和导出另占空间。
- 见 [M6 操作与回归](docs/m6.md)、[M5 录屏与回放验证](docs/m5.md)、[M4 长截图与回放验证](docs/m4.md)、[M3 使用与验收](docs/m3.md) 和 [M0–M2 验收记录](docs/m0-m2.md)。

## 开发与构建

准备 Node.js 24、Rust stable 和平台工具。Windows 使用 MSVC、Windows SDK 与 WebView2，macOS 使用 macOS 14 或更新版本与带相应 SDK 的 Xcode。首次在 Mac 截图时按系统提示允许屏幕录制。先运行 `npm ci` 下载与当前开发平台匹配的 `ffmpeg-static`，Rust 和 Tauri 共用这个本地编码器。首次安装依赖需要网络，录屏和导出在本机完成。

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

Windows 使用独立 EXE 时请保留同目录的 `az-ffmpeg.exe`。输出在 `src-tauri/target/release/` 及其 `bundle/` 子目录。[双端回归](.github/workflows/verify.yml) 仅运行检查和测试，应用打包在独立的[手动工作流](.github/workflows/check.yml)中。应用分发签名与公证尚未配置。

## 源码导航

- [工作台](src/Home.tsx) · [取景及贴图窗口](src/Editor.tsx) · [输入与编辑命令](src/session.ts) · [几何和历史](src/model.ts) · [预览与导出](src/render.ts)
- [窗口与托盘](src-tauri/src/lib.rs) · [Windows](src-tauri/src/windows.rs) · [macOS](src-tauri/src/capture.m) · [保存与剪贴板](src-tauri/src/io.rs)
- [控件定位](src-tauri/src/controls.rs) · [离线识字](src-tauri/src/ocr.rs) · [文字选择](src/Reader.tsx) · [文字与颜色贴图](src/Card.tsx) · [历史面板](src/Library.tsx) · [本地存储](src-tauri/src/archive.rs)
- [长截图工具栏](src/ScrollCapture.tsx) · [长图编辑与分段识字](src/longImage.ts) · [采集和保存](src-tauri/src/scroll.rs) · [拼接器](src-tauri/src/stitch.rs)
- [录制与回放](src/Recorder.tsx) · [录制状态和恢复](src-tauri/src/recorder/mod.rs) · [分轨音频](src-tauri/src/recorder/sound.rs) · [编码导出](src-tauri/src/recorder/encode.rs)
- [原始开发方案](DEVELOPMENT_PLAN.md) · [源码调研](docs/source-study.md) · [验收规格](docs/acceptance.md)
