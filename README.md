# PRTS-SillyTavern

基于 [SillyTavern](https://github.com/SillyTavern/SillyTavern) 深度定制的明日方舟痛馆桌面 & 安卓双端客户端 —— 主打 **丝滑启动与秒切响应、低内存高兼容、全界面懒人化精简、内置预设切片与缝合工坊、小红车 4K/MP4 直连痛馆、内置轻量反代中枢（Robin2API + AutoClaw2API）与一键热更新**。

![主界面 · 小红车 4K 痛馆与护眼阅读书页](./docs/screenshots/01-main-reading-ui.png)

---

## 界面实机预览

<table>
  <tr>
    <td width="50%">
      <strong>角色卡书柜（封面墙 / 紧凑列表 / 原版一键切）</strong><br>
      <img src="./docs/screenshots/02-character-shelf.png" alt="角色卡书柜封面墙" />
    </td>
    <td width="50%">
      <strong>内置预设切片与缝合工坊（三步懒人一键换件）</strong><br>
      <img src="./docs/screenshots/03-preset-stitcher-wizard.png" alt="预设切片与缝合工坊" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>全页面懒人精简 + PRTS 快捷控制台（一键性能/热更/体检）</strong><br>
      <img src="./docs/screenshots/04-simplified-presets-and-console.png" alt="精简预设页与快捷控制台" />
    </td>
    <td width="50%">
      <strong>内置反代中枢（Robin2API + AutoClaw2API 按需零内存启停）</strong><br>
      <img src="./docs/screenshots/05-built-in-proxy-hub.png" alt="内置反代中枢" />
    </td>
  </tr>
</table>

---

## v2.3.1 核心特性一览

### 1. 内置「预设切片与缝合工坊」（系统自带 · 启动零开销）
- 左侧栏新增 **「缝合」** 入口（首次点击按需加载，不拖慢启动速度）。
- **⚡ 三步懒人一键换件**：选底板预设 → 勾选想借用的文风 / 思维链 / 状态栏 / 破甲模块 → 一键生成并立即启用。
- 自动带走关联正则脚本、自动补全缺失的变量依赖（reset / producer / consumer）、覆盖前自动备份旧版，并支持**上游预设出新版时自动识别 + 一键热更新重建**。

### 2. 角色卡书柜 & 全页面懒人化精简（零删功能，随时一键还原）
- **角色卡书柜**：默认清爽竖版封面墙（手机端 2 列），支持 **书柜 / 紧凑单行 / 原版** 三视图秒切，内置「最近聊过 / 收藏置顶 / 最新导入 / 名称」快排与常驻秒搜。
- **全页面减负**：预设采样页默认只保留核心参数（自动收起 29 项冷门专家控件）、扩展管理页新增实时关键词秒搜、API/世界书/人设页均配备顶部高频快捷条，每页均可一键点击 **「展开完整原版项」** 无损还原。
- **顶栏高频中枢**：点击左上角即可秒切当前预设、秒搜角色卡、直达历史存档；阅读排版新增 **深夜沉浸 / 护眼书页 / 宣纸日间** 一键场景方案。

### 3. 启动、切换与内存深度优化（100% 兼容 MVU / 酒馆助手 / 复杂正则）
- **后端异步化与智能缓存**：聊天记录流式异步加载与二进制扫描缓存、世界书元数据并发缓存、启动期磁盘缓存后台校验、小红车目录 60s 路径缓存与 Jimp WASM 并发限流。
- **前端秒切体验**：并行初始化与扩展预加载、零分配后缀楼层深度计算、切角色轻量属性合并、有界 LRU 世界书缓存、`0 毛玻璃 / 0 重阴影 / 0 循环动画` 与长对话离屏虚拟化。
- **核心架构解耦**：`prompt-converters`、PRTS 前端外壳（7 浮窗全懒挂载）、壁纸桥接与日志上报插件全面模块化，更稳更省内存。

### 4. Git / 便携包双引擎热更新 + 自动脱敏报错反馈
- **一键热更新**：控制台内置「检查更新 / 立即热更 / 一键回滚」。Git 源码版走 `--ff-only` 快进，绿色便携包走严格白名单热更新（绝对保护 `data/`、`config.yaml`、`runtime/` 与用户自装第三方扩展），支持退出码 `42` 无感平滑重启。
- **安全报错诊断**：自动过滤上游 404/429/500 噪音，将本地异常翻译为中文排查提示；支持导出深度脱敏 `.zip` 日志包（自动隐藏路径用户名、API Key、Cookie 等隐私），并可选开启 24 小时指纹去重上报或一键预填 GitHub Issue。

### 5. 自定义背景图 + 三角色主色调主题 + 内置反代 + 安卓独立 APK
- **自定义背景 & 三角色主色调**：手机/电脑均可一键上传自定义背景图（服务端自动压缩至 ≤1440px 轻量化 WebP 缓存于 `data/prts-wallpapers/`，升级不丢），支持构图焦点定位（智能/偏上露脸/居中/偏下）与极简纯色无图模式；夕（墨青）/ 空弦（绯金）/ 寒芒克洛丝（晴蓝）三套角色主色调可独立于背景随时切换；Windows 端同时保留 **小红车（Wallpaper Engine）** 4K / MP4 直连。
- **内置反代中枢**：集成零依赖 Go 引擎 **Robin2API**（`127.0.0.1:8787/v1`）与 **AutoClaw2API**（`127.0.0.1:8081/v1`），按需启停平时 0 内存，一键启填接口并隔离账号数据于 `data/prts-proxies/`。
- **安卓独立 APK**：原生 Kotlin 打包内置 **Node.js 24 LTS（arm64）+ 完整 PRTS-SillyTavern + 双反代引擎**，免 Termux / 免电脑直接安装即用；v2.3.1 启用 Node 24 V8 字节码编译缓存（`NODE_COMPILE_CACHE`）、缓冲加速解压、批量日志写入、状态栏深浅色联动与完整弹窗返回键支持。

---

## 快速开始

### 方式一：Windows 电脑完整便携包（免装 Node，解压即用）
1. 前往 [Releases](https://github.com/asdfgh1687790/PRTS-SillyTavern/releases) 下载 **`PRTS-SillyTavern-v2.3.1.zip`** 并解压到无空格路径；
2. 双击 **`启动PRTS-SillyTavern.bat`** 即可启动独立桌面窗口（已内置 Node v24 运行时 + 全套依赖 + 双反代引擎）；
3. 局域网手机同 Wi-Fi 访问请双击 **`手机局域网连接PRTS.bat`**。

### 方式二：安卓独立软件（APK 直接安装，免 Termux）
1. 前往 [Releases](https://github.com/asdfgh1687790/PRTS-SillyTavern/releases) 下载 **`PRTS-SillyTavern-v2.3.1-android-arm64.apk`** 安装到手机；
2. 首次打开自动解压核心环境（约 20–40 秒），完成后直接进入手机端底部导航界面；
3. 点底栏 **「反代」** 可直接在手机本机启停内置反代，点 **「连接」** 即可开聊。

### 方式三：从 Git 源码运行
```bash
git clone https://github.com/asdfgh1687790/PRTS-SillyTavern.git
cd PRTS-SillyTavern
npm install --omit=dev
# 双击 启动PRTS-SillyTavern.bat 或运行 node server.js
```

更多详细说明与快捷键见 [PRTS-SillyTavern-使用说明.md](./PRTS-SillyTavern-使用说明.md)。

---

## 许可说明

- SillyTavern 核心代码遵循 **AGPL-3.0** 协议（见 `LICENSE`）。
- 内置的 `Robin2API`、`AutoClaw2API` 及 `JS-Slash-Runner` 均保留其原始 **MIT License**（见对应目录 `LICENSE`）。
- 仓库与发行包不包含任何个人账号、Cookie、API 密钥、私人角色卡或聊天记录。
