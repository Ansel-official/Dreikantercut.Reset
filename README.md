# Dreikantercut 3.0

Dreikantercut 是一个面向专业创作流程的开源视频剪辑器。浏览器即可运行，同一套 Web 核心可打包为 Windows 桌面端与 Android 应用；界面极简，支持多轨时间线、关键帧、调色、文字与插件扩展。

当前源码版本：**3.0.0**（MIT License）。

## 功能

- **多轨时间线**：视频、叠加、字幕、音频轨道，支持静音、独奏、隐藏、锁定、吸附、缩放、章节标记与 Shift 多选。
- **素材**：拖拽导入视频、图片、音频，素材搜索，视频最多 6 帧缩略图，真实音频波形。
- **剪辑**：分割、复制、删除、边缘修剪、波纹删除；拖动时按住 Alt 插入并推开同轨片段。
- **关键帧**：位置、缩放、旋转、不透明度、音量，使用 easeInOut 缓动。
- **画面**：24 个可叠加特效与 12 种风格预设；曝光、对比度、饱和度、色温、色调、暗角；11 种入场/擦除/模糊转场。
- **字幕**：SRT 导入/导出、独立字幕轨、文字样式与描边。
- **音频**：离线多轨混音、总线压缩、轨道音量、主输出、片段音量关键帧与淡入淡出、旁白录制。
- **工程**：工程设置、三分线、安全框、RGB 波形与矢量示波器、6 版自动恢复、80 步编辑历史、诊断面板。
- **导出**：WebCodecs 离线逐帧 H.264/AAC MP4、WAV 混音、PNG 静帧、WebM 兜底；支持进度、取消与导出预检。MP4 采用非分片封装，常规项目适用；超长或超大项目建议使用 WebM 或分段导出。
- **扩展**：插件 SDK 3.0，提供命令、面板、菜单、事件、存储、时间线、导出钩子与特效注册。

## 快速开始

需要 Node.js 22 或更高版本。仅本地预览不需要安装 npm 依赖。

### 浏览器 / 本地离线运行

```bash
node scripts/server.mjs
```

打开 <http://127.0.0.1:5173>。可通过 `PORT` 环境变量修改端口；`npm run dev` 与上面命令等价。

> **关于双击 `index.html`**：编辑器使用原生 ES Module。直接以 `file://` 打开时，主流浏览器会因模块 CORS 策略拒绝加载 `src/main.js`，页面只有静态外壳、功能不会启动。请使用上面的零依赖本地服务器（无需联网）离线运行。

### Windows 桌面端（开发模式）

```bash
npm install
npm start
```

`npm install` 会安装 Electron 与 `ffmpeg-static`；WebCodecs 不可用时，MP4 转码依赖后者提供的 FFmpeg 可执行文件。

### 构建 Windows 安装包

```bash
npm install
npm run build:win
```

安装包输出到 `release/Dreikantercut-Setup-3.0.0.exe`。需在 Windows 上构建；electron-builder 会把 `ffmpeg.exe` 一并打包。

## 构建

### Web 静态包

```bash
npm run build:web
```

输出 `dist/`，包含 `index.html`、`src/`、`plugins/` 与 `public/`，可直接部署到任意静态站点。

### Android APK

需要 JDK 17、Android SDK 34 与 Gradle 8.7+：

```bash
cd android
./gradlew assembleDebug
```

Windows 下使用 `gradlew.bat assembleDebug`。APK 输出到 `android/app/build/outputs/apk/debug/app-debug.apk`。构建时 `syncWebAssets` 任务会把 Web 源码复制到 `android/app/src/main/assets/www`（生成目录，不提交）。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 播放 / 暂停 | `Space` |
| 分割 | `S` |
| 选择 / 剃刀工具 | `V` / `C` |
| 复制片段 | `Ctrl/⌘ + D` |
| 删除 / 波纹删除 | `Delete` 或 `Backspace` / `Shift + Delete` |
| 添加标记 | `M` |
| 上一个 / 下一个标记 | `[` / `]` |
| 撤销 / 重做 | `Ctrl/⌘ + Z` / `Ctrl/⌘ + Shift + Z`（或 `Ctrl + Y`） |
| 保存工程 | `Ctrl/⌘ + S` |
| 命令面板 | `Ctrl/⌘ + K` |
| 逐帧步进 | `←` / `→` |
| 跳到开头 / 结尾 | `Home` / `End` |
| 导出视频（仅 Electron 菜单） | `Ctrl/⌘ + E` |

拖动片段时按住 `Alt` 可插入并推开同轨片段。

## 目录结构

```text
index.html                 编辑器入口
src/                       编辑器核心：状态、时间线、渲染、属性面板、导出、插件运行时、样式
electron/                  Windows 桌面壳（main.cjs）与 preload
android/                   Android WebView 原生工程（Gradle）
plugins/sample-text-stamp/ 内置插件示例
public/                    PWA 清单与应用图标
scripts/                   本地预览、Web 构建与语法检查脚本
.github/workflows/         GitHub Actions 构建工作流
```

`src/main.js` 负责启动与事件绑定，`src/state.js` 管理工程状态、撤销栈与自动保存，`src/renderer.js` 负责 Canvas 画面合成，`src/offline-export.js` 负责 WebCodecs 逐帧编码、离线音频混合与 MP4 导出，`src/mp4.js` 提供无依赖 ISO BMFF 封装器。

## 工程文件与数据

- `.dkan` 工程文件是 JSON，保存工程设置、剪辑数据、素材索引、缩略图与波形缓存，不内嵌原始媒体文件。
- 原始素材存放在浏览器 / Electron 的 IndexedDB 中；换设备打开工程时无法自动找回原文件，需要重新导入素材。
- Electron 桌面端固定使用 `127.0.0.1:4137` 的本地服务，以保证 IndexedDB 与 localStorage 在重启后仍可访问；可用 `DREIKANTERCUT_PORT` 环境变量覆盖。
- 旧版工程会在打开时自动升级为 V3 数据模型。

## 插件开发

插件由 `manifest.json` 与 JavaScript 入口组成：

```json
{
  "id": "com.example.my-plugin",
  "name": "我的插件",
  "version": "3.0.0",
  "author": "Your Name",
  "icon": "P"
}
```

```js
export function activate(api) {
  api.commands.register('hello', () => api.ui.toast('Hello from V3'));
  api.ui.registerMenuItem('hello-menu', '运行 Hello', () => api.commands.execute('hello'));
  api.timeline.onSelection((clip) => console.log(clip?.id));
  api.export.onProgress(({ progress }) => console.log(progress));
  api.effects.register({
    id: 'com.example.soft-fade', name: '柔和褪色', category: '风格', kind: 'filter',
    params: [{ key: 'amount', label: '强度', type: 'range', min: 0, max: 1, step: 0.01, default: 0.6 }],
    filter: (p) => `contrast(${1 - p.amount * 0.18}) saturate(${1 - p.amount * 0.25})`
  });
}
```

在左侧「插件」面板点击「安装」，依次选择清单与入口文件。完整接口可在应用内「插件 → 查看插件接口」查看；内置示例位于 `plugins/sample-text-stamp/`。

## 持续集成与发布

`.github/workflows/build.yml` 在推送到 `main`、向 `main` 提交 Pull Request 或手动触发时运行三个任务：

- `web`：执行 `npm run check` 语法校验并构建 `dist/`
- `windows`：构建 NSIS 安装包
- `android`：构建 debug APK

构建产物通过 Actions Artifacts 提供下载。当前工作流不会自动创建 GitHub Release；正式发布时请从对应 run 下载产物后手动发布。

## 许可

本项目采用 [MIT License](LICENSE)。
