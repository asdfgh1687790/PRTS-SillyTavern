# PRTS-SillyTavern

基于 [SillyTavern](https://github.com/SillyTavern/SillyTavern) 深度定制的明日方舟痛馆桌面客户端，主打**低配流畅优化、小红车 4K/MP4 全覆盖痛馆、内置轻量反代中枢（Robin2API + AutoClaw2API）与报错自动日志导出**。

## 核心特性

- **独立桌面窗口启动**：双击 `启动PRTS-SillyTavern.bat` 或 `PRTS-SillyTavern.vbs`，以无地址栏/无标签页的独立软件窗口运行，关闭窗口自动停止后台服务。
- **内置反代中枢（开箱即用，默认 0 内存休眠）**：
  - 左侧栏新增 **「反代」** 按钮，内置纯 Go 零依赖的 **Robin2API**（Google Gemini，`127.0.0.1:8787/v1`）与 **AutoClaw2API**（AutoClaw / GLM，`127.0.0.1:8081/v1`）。
  - 支持一键启停、打开管理台、**一键填入酒馆自定义端点**，账号数据严格隔离在 `data/prts-proxies/` 中。
- **小红车（Wallpaper Engine）直连全覆盖痛馆**：
  - 自动读取本地 Steam 工坊壁纸库：4K `scene.pkg` 无损多层高清提取合成、MP4 原生流式动态播放（切后台自动暂停省电、可一键静帧省电）。
  - 支持一键同步桌面壁纸、`Alt + G` 一键赏图。
- **低配深度性能引擎**：
  - 0 `backdrop-filter` 毛玻璃、0 重阴影、0 无限帧动画（连角色卡自带循环霓虹动画一并关闭）、`jQuery.fx.off = true`；
  - 长对话离屏虚拟化（`content-visibility: auto`）、角色卡懒加载（`lazyLoadCharacters: true`）、动态楼层上限 35、小红车动图缩略图自动转静态轻 WebP、一键休眠低频原生扩展。
- **酒馆助手独立收纳**：左侧栏专属 **「助手」** 按钮统一收拢「酒馆助手」全部快捷按钮与扩展工具面板。
- **报错自动导出检修**：前后端异常、启动失败与反代异常自动写入 `错误日志/`（中文不可写时回退 `cuowu-rizhi/`），支持界面内一键导出 `.zip` 诊断包。

## 快速开始

### 方式一：下载 Release 完整便携包（推荐，免装 Node）
1. 在 Releases 下载 `PRTS-SillyTavern-v2.1.0.zip` 并解压到任意无空格路径；
2. 直接双击 **`启动PRTS-SillyTavern.bat`** 即可启动（已内置 Node v24 便携运行时 + 全部依赖 + 内置反代）。

### 方式二：从 Git 源码运行
```bash
git clone https://github.com/asdfgh1687790/PRTS-SillyTavern.git
cd PRTS-SillyTavern
npm install --omit=dev
# 双击 启动PRTS-SillyTavern.bat 或运行 node server.js
```

更多详细说明与快捷键见 [PRTS-SillyTavern-使用说明.md](./PRTS-SillyTavern-使用说明.md)。

## 许可说明

- SillyTavern 核心代码遵循 **AGPL-3.0** 协议（见 `LICENSE`）。
- 内置的 `Robin2API`、`AutoClaw2API` 及 `JS-Slash-Runner` 均保留其原始 **MIT License**（见对应目录 `LICENSE`）。
- 仓库不包含任何个人账号、Cookie、API 密钥或聊天记录。
