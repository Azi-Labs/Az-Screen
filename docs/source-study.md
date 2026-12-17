# Az-Screen 源码调研与取舍

2026 年 12 月 18 日 · [开发方案](../DEVELOPMENT_PLAN.md) · [验收用例](acceptance.md)

PixPin 的使用习惯适合定义产品体验。Snow Shot 最值得学的是并行准备截图、统一管理文档和隔离耗时任务。XCap 适合拿来测量第一条捕获路径，两个系统的正式实现仍需分开选择。

本次逐文件阅读了以下公开源码的关键路径，并对照了 PixPin 的公开说明和两个发行包的组件清单。下文链接固定到审阅版本。没有运行这些开源产品的基准测试，也没有反编译 PixPin。文中的 Az-Screen 方案均为设计提案。

## 1. PixPin 提供了什么参照

| 证据 | 可以确认 | 不能据此确认 |
| --- | --- | --- |
| Windows 3.6.6.0 安装目录的库版本 | Qt Core、Gui、Widgets 5.15.13，OpenCV Core 和 imgproc 4.13.0，ONNX Runtime 1.23.2。另有 `PixWin32CaptureCore`、`PixWinCapture`、`PixActionsBar`、`PixOCR2`、`PixAVCodec` 等独立库 | 具体用了哪些捕获 API、模型架构、编码器，或所有模块的编程语言 |
| [macOS 3.7.4.8 通用包](https://down.pixpin.cn/PixPin_mac_3.7.4.8_uni.dmg)的文件清单 | `QtWidgets.framework/Versions/5`、`QtCore.framework/Versions/5`、Cocoa 平台插件、OpenCV 4.13.0、ONNX Runtime 1.31.1、`libPixOCR2`、`libPixActionsBar`、`libPixScreenManager` | 与 Windows 版逐模块相同，或使用某一种具体的截图、OCR、拼接算法 |
| [官方说明](https://pixpin.cn/docs/getting-started/faq)和[产品功能](https://pixpin.cn/features/) | 系统辅助功能参与元素检测。图像可以从选区进入标注、贴图、长截图和文字识别 | 内部怎样实现状态同步、帧缓存及滚动对齐 |

Mac 安装包 SHA-256 为 `1f4918106c0c1b43d9227bbefc7ae98dab3a1aadda3aebfd7084ae2292d5743c`，与调研时的 [Homebrew 配方](https://github.com/Homebrew/homebrew-cask/blob/HEAD/Casks/p/pixpin.rb)一致。配方会随版本更新。两个样本来自不同版本，库版本的差异不能归因于平台。

结合这两个版本的发行包，可以高置信度判断 PixPin 采用 Qt 5 桌面框架，C++ 是很有可能的主力语言。值得保留的体验是选区直接转为贴图，原有的文字和箭头仍能修改。Az-Screen 让原生窗口承接连续指针操作，把图像、标注与历史放在共享的 Rust 文档中，React 只参与低频的管理界面。

## 2. Snow Shot 的一次截图

本次读取 [Snow Shot 60bc7d0](https://github.com/mg-chao/snow-shot/tree/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b) 和主仓固定的三个子模块。当前桌面端以 C++ / Qt 调用 Rust 服务。直接照搬它的窗口代码需要引入 Qt 运行时，下面主要提取可独立实现的交互规则、数据结构和失败处理。

### 从快捷键到画面出现

| 环节 | 源码观察 | Az-Screen 的取舍 |
| --- | --- | --- |
| 入口 | [托盘动作](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/app/applicationcontroller.cpp#L226-L237)、[快捷键](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/app/applicationcontroller.cpp#L296-L316)和[动作分派](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/app/applicationcontroller.cpp#L2017-L2060)最终到达 [startCapture](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/services/screenshotcontroller.cpp#L7957-L7961)。普通截图、直接贴图、OCR、长截图有各自的动作 | 托盘、快捷键和设置页试用共用同一条 `CaptureIntent`。保留入口意图，选完区域直接执行目标动作 |
| 会话 | [startCapture](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotcaptureworkflow.cpp#L77-L135)记录触发瞬间的光标位置，区分冷启动、已有资源和会话重启，按次递增 sessionId | 在异步工作前固定起点与显示器布局。连按热键不能产生两套有效的遮罩 |
| 并发 | [CaptureCoordinator](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotcapturecoordinator.cpp#L45-L101)负责派发与取消。[CaptureWorker](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotcaptureworker.cpp#L89-L198)先读布局，发出 layoutReady，再按同一布局取帧。[Rust 侧按屏管理工作线程](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-capture-c/src/desktop_workers.rs#L143-L184) | 并行取各屏图像和准备尚未显示的窗口。避免抓完图才开始建窗口，也避免窗口进入自己的截图 |
| 帧归属 | [布局描述](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotcaptureworker.cpp#L122-L161)同时保存稳定 ID、像素尺寸、坐标单位及 backing scale。非 macOS 路径的[布局重试](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-capture-c/src/desktop_workers.rs#L480-L529)和[对应测试](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-capture-c/src/desktop_workers.rs#L657-L715)保留截止时间，复用未变化的结果 | 第一版遇到布局变化直接废弃整批，按新布局重试一次。后续有测量依据再做部分复用 |
| 首帧 | [显示前校验](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotcaptureworkflow.cpp#L617-L648)检查会话、帧、初始智能选区是否就绪及屏幕几何是否变化。[窗口池](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/overlay/screenshotoverlaypool.cpp#L21-L86)分开处理预热、清画布、销毁 | 窗口框可先给，慢控件检测另设截止时间。鼠标按下即锁定当前候选。允许复用空窗口，结束后释放原图 |
| 收尾 | [取消与清理](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotcaptureworkflow.cpp#L219-L314)区分常规取消和导出中的延迟清理。[交互状态](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/core/screenshotinteractionstate.cpp#L45-L148)把拖动、OCR、工具、滚动截图拆开 | 会话管理、手势状态、输出任务分别建模。已确认的保存任务可继续，已退出会话的回调不能重开窗口 |

**最容易误判的等待。** 如果框选必须等所有控件的辅助功能查询结束，某个浏览器标签页卡顿就会拖慢全屏截图。Snow Shot 已分出[首次结果与后续精修](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/selector/screenshotselectorworkflow.cpp#L133-L177)。我们进一步将“有可操作背景”与“有精确控件候选”分开计时。

### 平台选择与几何

- **Windows**　[普通截图策略](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotcapturepolicy.cpp#L22-L39)的自动模式进入 [DisplayAuto](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-capture/src/platform/windows/mod.rs#L700-L719)。[优先级代码](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-capture/src/platform/windows/mod.rs#L70-L105)为 SDR 桌面快照优先考虑 GDI，HDR 优先考虑 WGC，窗口另有排序。由此可见，评估单张截图的首帧耗时不能只看录屏吞吐。
- **macOS**　[单帧](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-macos/src/capture.rs#L385-L437)把获取共享内容、过滤、异步返回纳入同一个截止时间，用 SCScreenshotManager 取样。[流回调](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-macos/src/capture.rs#L473-L498)检查状态和取消，请求来不及消费时替换旧帧。Az-Screen 将单帧与滚动采集分成两个接口。
- **坐标**　[导出规格](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/core/screenshotgeometry.cpp#L48-L76)只考察相交屏幕，在点坐标下取有效屏幕的最大倍率。[变换实现](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/core/screenshotgeometry.cpp#L126-L176)分别处理屏幕、画布和图像空间。Az-Screen 用一张布局快照定义所有转换，放大镜按源图像素读色。
- **智能选择**　Windows 的 [UIA 缓存](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-ui-selector/src/windows/uia.rs#L31-L121)允许从窗口快照建立查询，macOS 的 [AX 调用](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-ui-selector/src/macos/native.rs#L398-L414)按剩余预算设置超时。候选框可逐步精化，拖选期间不允许晚到结果移动选区。

## 3. 一张图怎样从标注走到贴图与导出

| 问题 | 源码走读 | Az-Screen 的决定 |
| --- | --- | --- |
| 拖动产生多少步撤销 | [绘制子模块](https://github.com/mg-chao/snow-draw-engine/tree/2cefa906b8585851a9da785e9ba3c115887228e0)的 [Operation 和 Transaction](https://github.com/mg-chao/snow-draw-engine/blob/2cefa906b8585851a9da785e9ba3c115887228e0/crates/snow-draw-engine-document/src/transaction.rs#L9-L56)把对象操作打包，[HistoryEntry](https://github.com/mg-chao/snow-draw-engine/blob/2cefa906b8585851a9da785e9ba3c115887228e0/crates/snow-draw-engine/src/history.rs#L18-L65)同时保存正、反操作，还会[校验往返一致性](https://github.com/mg-chao/snow-draw-engine/blob/2cefa906b8585851a9da785e9ba3c115887228e0/crates/snow-draw-engine/src/history.rs#L254-L289) | 按下开始一次预览，松开提交一条可逆编辑。输入法组字期间仅更新预览，确认后的文本才进入文档 |
| 马赛克边缘为什么容易留下残影 | [Qt 绘制子模块](https://github.com/mg-chao/snow_draw_qt/tree/2d898a8dee1342c9e598c0a9f9c7461d454adcff)的[重绘区域](https://github.com/mg-chao/snow_draw_qt/blob/2d898a8dee1342c9e598c0a9f9c7461d454adcff/src/rendering/snow_canvas_damage.cpp#L11-L111)把采样区、放大镜、滤镜半径纳入影响范围，[导出](https://github.com/mg-chao/snow_draw_qt/blob/2d898a8dee1342c9e598c0a9f9c7461d454adcff/src/rendering/snow_canvas_export.cpp#L28-L65)另有投影和栅格倍率 | 对新旧对象外框求并集，按画笔、阴影与滤镜的影响半径扩张。分块时读取相邻像素，按目标块裁回 |
| 贴图缩小后为何还能再编辑 | Snow Shot 的[贴图控制器](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/pinned/screenshotpinnededitcontroller.cpp#L480-L498)分别处理文字、表格和画布的撤销。[贴图位置](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/services/screenshotselectionpin.cpp#L6-L22)由选区和屏幕映射生成，[恢复位置](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/pinned/screenshotpinnedrestoregeometry.cpp#L9-L43)会检查可用桌面。[存储层](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/storage/pinnedwindowrepository.cpp#L2088-L2107)另有记录读取入口 | 贴图保存裁剪后的底图、可编辑对象和视图变换。缩放与透明度留在视图层，导出直接用内容层 |
| 复制何时算成功 | [选区发布](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/selection/screenshotselectionexportworkflow.cpp#L19-L67)拆开生成内容、写剪贴板、回执，并避免重复完成。[导出调度](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/services/screenshotexportcoordinator.cpp#L18-L25)设置排队和工作字节常量，[运行时](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/services/screenshotexportcoordinator.cpp#L105-L142)还区分前台任务和并发开销 | 编码完成不能替代系统写入回执。复制、保存、贴图共用不可变快照，各自回报结果。较旧的异步复制任务不能覆盖最新一次复制 |

这里有一处值得刻意简化。Snow Shot 的 [ScreenshotController](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/services/screenshotcontroller.cpp#L351-L418)同时协调大量工具，[贴图](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/services/screenshotcontroller.cpp#L3962-L3985)与[复制](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/services/screenshotcontroller.cpp#L6436-L6455)又要区分滚动、识别、历史等路径。Az-Screen 先把输出类型分成图像快照、文本结果和可编辑贴图，再分派到输出目标。新增一个识别工具时，无需在每种保存路径里增加工具判断。

## 4. 长截图和 OCR

### 截取滚动内容

1. [滚动控制器](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotscrollingcapturecontroller.cpp#L263-L295)在重置时暂停自动滚动，等待界面清理。[窗口排除](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotscrollingcapturecontroller.cpp#L394-L420)与拼接逻辑分开处理。第一张图在遮罩退出后重新取，截图工具自身不应出现在长图里。
2. [生产端](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotscrollingpipeline.cpp#L710-L746)可替换尚未开始处理的帧。[消费端](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotscrollingpipeline.cpp#L843-L892)取走一帧，完成时核对代次。丢弃旧帧能控制内存，副作用是高速滚动可能失去重叠。自动滚动应在拼接确认后再走下一步。
3. [Stitcher](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-stitch-images/src/stitcher.rs#L39-L158)负责增量接收和导出区间。[位移估计](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-stitch-images/src/estimator.rs#L541-L564)提取特征，另有[偏移精调](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-stitch-images/src/estimator.rs#L923-L953)。[决策记录](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-stitch-images/src/decisions.rs#L8-L29)区分重复帧、置信度和接受偏移。[失败分类](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/capture/screenshotscrollingpipeline.cpp#L196-L211)区分信息不足、歧义、重叠不足等原因。
4. [分块画布](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-stitch-images/src/tiled_canvas.rs#L8-L59)沿拼接轴以 256 为跨度组织块，快照共享块。[回放测试](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/tests/scrolling_image_replay_tests.cpp#L159-L260)包含可控帧来源和阻塞退出情形。把可复现的滚动序列纳入测试，比单独对两张网页截图做匹配更能发现错位。

**另一条更早可以实现的路径**来自 [截图吧当前主线](https://github.com/1003129155/jietuba/blob/master2/README_zh-CN.md)。[Rust 增量拼接](https://github.com/1003129155/jietuba/blob/f0584cff961589f514e402303fcda50088e8bdd1/rust_libs/longstitch/src/session.rs#L1-L46)先用行指纹与颜色特征定位，支持回滚、两端扩充、排除不动的侧栏，再用[分段像素证据](https://github.com/1003129155/jietuba/blob/f0584cff961589f514e402303fcda50088e8bdd1/rust_libs/longstitch/src/session.rs#L215-L266)检查候选。[自动滚动器](https://github.com/1003129155/jietuba/blob/f0584cff961589f514e402303fcda50088e8bdd1/cpp/src/stitch/auto_scroll.cpp#L34-L102)把注入滚动、等待稳定、采样和停止拆开。首版选择行匹配和像素复核，特征点算法只在失败样本证明需要时加入。

### OCR 生命周期

[识别服务](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/ocr/screenshotocrrecognitionservice.cpp#L219-L246)给任务分配 token，区分交互请求与普通请求，检查像素总量，并允许[按任务撤销](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow_shot/src/presentation/ocr/screenshotocrrecognitionservice.cpp#L325-L350)。[独立工作进程](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/snow-crates/crates/snow-ocr-process/src/worker.rs#L85-L151)记录取消结果。[OCR 子模块](https://github.com/mg-chao/simd-paddle-ocr-rs/tree/3a9d9215c132d5a9f9a0232e7f8fec659e7dd5a3)通过 [OcrLease](https://github.com/mg-chao/simd-paddle-ocr-rs/blob/3a9d9215c132d5a9f9a0232e7f8fec659e7dd5a3/src/engine.rs#L174-L243)管理执行资源，[行级结果](https://github.com/mg-chao/simd-paddle-ocr-rs/blob/3a9d9215c132d5a9f9a0232e7f8fec659e7dd5a3/src/ocr.rs#L55-L110)保留检测几何。

Az-Screen 先把任务、模型和输出坐标分开。识别范围由文档版本固定。普通截图不等待模型，选区或贴图关闭后取消投递。保留行框、方向与字符位置，用户才能在贴图上直接划选文字。若引擎只提供行框，第一版按行选择，不能伪造精确字符框。

## 5. 其他项目改变了哪些决定

| 参考实现 | 核对到的实际行为 | 在 Az-Screen 中怎么用 |
| --- | --- | --- |
| XCap 0.10.1 | [Cargo 功能](https://github.com/nashaofu/xcap/blob/0867e94af10a4cc40b95a35a4c0345b10f4ab7b5/Cargo.toml#L1-L32)和 [Windows 分派](https://github.com/nashaofu/xcap/blob/0867e94af10a4cc40b95a35a4c0345b10f4ab7b5/src/windows/capture.rs#L29-L91)表明 `wgc` 在编译时选择路径，普通截图关闭该功能走 GDI。[HDR 入口](https://github.com/nashaofu/xcap/blob/0867e94af10a4cc40b95a35a4c0345b10f4ab7b5/src/windows/impl_monitor.rs#L282-L297)另调 DXGI | 单独构建两种测量样本，正式包需要运行时回退时另写适配器。不能把同一依赖换两个名字当作隔离功能的办法 |
| XCap macOS | [屏幕几何](https://github.com/nashaofu/xcap/blob/0867e94af10a4cc40b95a35a4c0345b10f4ab7b5/src/macos/impl_monitor.rs#L145-L181)读取 CGDisplayBounds 与像素倍率。[单张截图](https://github.com/nashaofu/xcap/blob/0867e94af10a4cc40b95a35a4c0345b10f4ab7b5/src/macos/capture.rs#L10-L47)调用 CGWindowListCreateImage，逐行去掉填充字节并调整通道 | Mac 主路径优先 ScreenCaptureKit。行跨度必须是帧元数据的一部分 |
| Flameshot | [工具提交](https://github.com/flameshot-org/flameshot/blob/b7919345ab5bc48651cbd5a5b6acc525f298ec5d/src/widgets/capture/capturewidget.cpp#L805-L857)把修改放入撤销栈，[按钮布局](https://github.com/flameshot-org/flameshot/blob/b7919345ab5bc48651cbd5a5b6acc525f298ec5d/src/widgets/capture/buttonhandler.cpp#L56-L97)在外部空间不足时可向内安排 | 一次手势形成一次编辑。工具栏优先避让选区，屏幕边缘时换边、折叠，取图时不含工具栏 |
| Ksnip | [PinWindow](https://github.com/ksnip/ksnip/blob/c8379d1c652faeba955a32bd95bb4cf34ccf9daf/src/gui/modelessWindows/pinWindow/PinWindow.cpp#L27-L47)使用无边框置顶窗口。[滚轮处理](https://github.com/ksnip/ksnip/blob/c8379d1c652faeba955a32bd95bb4cf34ccf9daf/src/gui/modelessWindows/pinWindow/PinWindow.cpp#L126-L136)从原始图重新缩放 | 贴图用原生窗口和文档引用。视图缩放 20 次后，复制仍用原图分辨率 |
| global-hotkey | [Windows](https://github.com/tauri-apps/global-hotkey/blob/ca9f89a0d9cd19dd3fb1d2a35ee110d6b60c3dae/src/platform_impl/windows/mod.rs#L81-L121)处理注册失败，[macOS](https://github.com/tauri-apps/global-hotkey/blob/ca9f89a0d9cd19dd3fb1d2a35ee110d6b60c3dae/src/platform_impl/macos/mod.rs#L93-L173)有普通键组合与媒体键分支 | 先支持普通组合键。只在按下时触发一次，冲突时保留旧绑定。Tauri 插件的实际传递依赖版本需在首个锁文件中复核 |

### 复用边界

[Snow Shot 逐目录清单](https://github.com/mg-chao/snow-shot/blob/60bc7d0adccd165b8a4e3c7f86fc7c3ecee9327b/LICENSE.md)列出主应用、`snow-crates` 的 GPL-3.0-or-later 范围及例外，绘制引擎、Qt 绘制适配器与上述 OCR 子模块列为 Apache-2.0。另见 [Flameshot](https://github.com/flameshot-org/flameshot)、[Ksnip](https://github.com/ksnip/ksnip)、[XCap](https://github.com/nashaofu/xcap)、[截图吧](https://github.com/1003129155/jietuba)各自仓库的许可说明。

建议以独立实现为主。先写行为用例，使用公开 API 和自行设计的数据结构。引入依赖前记录精确版本、直接与传递依赖、许可文件、分发声明、模型和字典来源。图标、字体、模型权重单独核对。公开仓库的许可证留给项目所有者决定。此调研没有引入以上项目的代码、模型或界面资源。
