# Dreikantercut 2.0

面向专业创作流程的开源视频剪辑器。极简界面、可扩展插件架构，同一套核心支持 Windows、Android 与浏览器。

## V2.0 专业能力

- 动态多轨时间线：视频、叠加、音频轨道，静音/独奏/隐藏/锁定
- 素材搜索、视频六帧缩略图、真实音频波形、拖拽添加
- 分割、复制、删除、边缘修剪、波纹删除、Alt 插入移动
- 章节标记、标记导航、吸附、时间线缩放
- 变换关键帧：位置、缩放、旋转、不透明度、音量与缓动
- 专业调色：曝光、对比度、饱和度、色温、色调、暗角
- 文字样式、描边、淡入淡出/黑场/推进/滑入转场
- 音频混音器、轨道音量、主输出、关键帧音量、淡入淡出
- 工程设置、三分线、安全框、导出预设
- 命令面板、快捷键、6 版自动恢复历史
- 插件 SDK 2.0：命令、面板、菜单、事件、存储、时间线与导出钩子
- WebM 完整渲染导出；Windows 桌面端完整渲染后转码 MP4，保留全部特效与关键帧

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm run dev
```

打开 `http://127.0.0.1:5173`。零依赖预览：

```bash
node scripts/server.mjs
```

## 构建 Windows EXE

```bash
npm install
npm run build:win
```

安装包输出到 `release/`。Electron 会打包 FFmpeg，用于将完整渲染结果转码为 MP4。

## 构建 Android APK

需要 JDK 17、Android SDK 34 与 Gradle 8.7+。使用 Android Studio 打开 `android/`，或执行：

```bash
cd android
gradle wrapper
./gradlew assembleDebug
```

APK 输出到 `android/app/build/outputs/apk/debug/app-debug.apk`。Gradle 会自动同步 Web 源码到 `assets/www`。

Android 壳支持文件选择、麦克风权限、旁白录制、下载目录导出与本地工程恢复。

## 自动构建

GitHub Actions 会在推送与 Pull Request 时自动构建 Web、Windows EXE 和 Android APK，并在 Artifacts 中提供下载。

## 插件开发

插件由 `manifest.json` 与 JavaScript 入口组成：

```json
{
  "id": "com.example.my-plugin",
  "name": "我的插件",
  "version": "2.0.0",
  "author": "Your Name",
  "icon": "P"
}
```

```js
export function activate(api) {
  api.commands.register('hello', () => api.ui.toast('Hello from V2'));
  api.ui.registerMenuItem('hello-menu', '运行 Hello', () => api.commands.execute('hello'));
  api.timeline.onSelection((clip) => console.log(clip?.id));
  api.export.onProgress(({ progress }) => console.log(progress));
}
```

在左侧「插件」面板点击“安装”，依次选择清单与入口文件。内置示例位于 `plugins/sample-text-stamp/`。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 播放 / 暂停 | Space |
| 分割 | S |
| 选择 /  razor 工具 | V / C |
| 复制 | Ctrl/⌘ + D |
| 删除 / 波纹删除 | Delete / Shift + Delete |
| 添加标记 | M |
| 上一个 / 下一个标记 | [ / ] |
| 撤销 / 重做 | Ctrl/⌘ + Z / Ctrl/⌘ + Shift + Z |
| 保存工程 | Ctrl/⌘ + S |
| 命令面板 | Ctrl/⌘ + K |
| 逐帧步进 | ← / → |

## 项目结构

- `src/`：编辑器核心、渲染、时间线、关键帧、导出与插件运行时
- `electron/`：Windows 桌面壳与 MP4 转码
- `android/`：Android WebView 原生工程
- `plugins/`：内置插件示例
- `public/`：应用图标与 PWA 清单
- `scripts/`：本地预览与 Web 构建脚本

## 说明

- 工程文件保存剪辑数据与素材索引，大型素材不会重复写入工程文件。
- Web 与 Android 导出格式为 WebM；Windows 桌面版使用 FFmpeg 转码 MP4。
- V1 工程打开时会自动升级为 V2 数据模型。
- 当前交付为完整源码与平台工程。生成 EXE/APK 需要对应平台的构建工具链。
