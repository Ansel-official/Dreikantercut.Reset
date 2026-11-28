# Changelog

本项目的主要变更记录。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [未发布]

### 新增

- WebCodecs 离线逐帧 H.264/AAC MP4 导出，内置 ISO BMFF 封装器，支持进度、取消与导出预检。
- OfflineAudioContext 多轨离线混音、总线压缩、音量关键帧与淡入淡出；新增 WAV 混音导出。
- PNG 当前帧静帧导出。
- SRT 字幕导入/导出与独立字幕轨。
- 24 个可叠加特效、12 种风格预设与 11 种转场；特效参数可在检查器调整。
- RGB 波形、矢量示波器、编码能力诊断、80 步编辑历史面板。
- Shift 多选与批量复制/删除。
- 插件 SDK 3.0 特效注册接口。

### 修复

- 图片缩略图改为内嵌 data URL，避免刷新后旧 Blob URL 失效。
- 图片离线解码增加超时与就绪检查，避免隐藏标签页导出卡死。

## [2.0.0] - 2026-11-27

### 新增

- 多轨时间线：视频、叠加、音频轨道，静音、独奏、隐藏、锁定、吸附、缩放与章节标记。
- 素材导入与管理：拖拽导入、素材搜索、视频最多 6 帧缩略图、真实音频波形。
- 剪辑操作：分割、复制、删除、边缘修剪、波纹删除，以及按住 Alt 拖动时的插入移动。
- 变换关键帧：位置、缩放、旋转、不透明度与音量，支持 easeInOut 缓动。
- 专业调色：曝光、对比度、饱和度、色温、色调、暗角，以及 8 种画面滤镜。
- 文字与转场：文字样式、描边、淡入淡出 / 黑场 / 推进 / 滑入。
- 音频：混音器、轨道音量、主输出、淡入淡出、旁白录制。
- 工程能力：工程设置、三分线、安全框、命令面板、快捷键、6 版自动恢复历史与 `.dkan` 工程文件。
- 插件 SDK 2.0：命令、面板、菜单、事件、存储、时间线与导出钩子。
- 导出：浏览器与 Android 输出 WebM；Windows 桌面端通过 FFmpeg 转码 MP4。
- 平台工程：Electron 桌面壳与 Android WebView 工程。
- GitHub Actions：自动构建 Web 静态包、Windows 安装包与 Android debug APK。

### 修复

- Android 移除不必要的 AppCompat 依赖，解决 Kotlin Stdlib 重复类导致的 APK 构建失败。
- Windows 打包直接使用 npm 安装的 Electron，关闭签名与 EXE 资源编辑，避免离线环境额外下载。
- 提交 Gradle Wrapper 与 npm lockfile，提升三端构建可复现性。

### 说明

- 工程文件保存剪辑数据与素材索引，不内嵌原始媒体文件。
- Web 与 Android 的导出格式为 WebM；MP4 依赖 Windows 桌面端与 FFmpeg。
- V1 工程在打开时会自动升级为 V2 数据模型。
