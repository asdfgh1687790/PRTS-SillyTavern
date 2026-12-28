# PRTS-SillyTavern 分发测试包使用说明

**版本：v2.4.2** · 基于 SillyTavern 定制 · 模块化预设工作台 · 阅读优先双分区世界书 · 手机端原生5槽底栏与单屏钻取简化 · 原版一键回切胶囊 · 热更新国内镜像多通道自动回退 · 角色卡与对话管理 · 自定义输入快捷栏 · 一键数据导入导出与快照回滚

---

## 一、快速开始（推荐）

1. 解压整个压缩包到任意目录（路径尽量不要含空格）。
2. **无需单独安装 Node.js / npm，也无需首次联网安装依赖**：本包已内置 Windows x64 便携运行时 `runtime\node\`（Node.js v24.15.0 + npm）与全套依赖 `node_modules\`，解压后即可直接运行。
3. 双击 **`启动PRTS-SillyTavern.bat`**（或直接双击 `PRTS-SillyTavern.lnk` 快捷方式）：
   - 自动以独立桌面窗口（无地址栏、无标签页）打开 **PRTS-SillyTavern**；
   - 关闭窗口时后台服务会自动停止。
4. 首次进入是全新空白酒馆，点击左侧 **「连接」** 或顶栏 «定制» 配置你自己的 API Key，即可开始聊天。

> 如果误删了 `node_modules`，再次双击 `启动PRTS-SillyTavern.bat` 会使用内置 npm 自动重新安装依赖（需联网一次）。
> 如果误删了 `runtime` 目录，脚本会回退使用系统 PATH 中的 node（需自行安装 Node.js 20+）。
> 若需桌面图标：右键 `启动PRTS-SillyTavern.bat` → 发送到 → 桌面快捷方式，再右键属性更换图标为 `public\arknights-ita\assets\prts-tavern.ico`。

---

## 二、PRTS-SillyTavern 界面与快捷键

| 位置 | 功能 |
| --- | --- |
| **左侧 62px 指挥栏** | 角色 / 世界书 / 预设 / 连接 / **反代**（内置 Robin2API + AutoClaw2API 启停中枢）/ **助手**（酒馆助手全部拓展一键收纳）/ **小红车**（Wallpaper Engine 本地壁纸库）/ **赏图** / **护眼** / 更多 |
| **顶部状态条** | 当前角色与楼层数、小红车当前壁纸标签（点开壁纸库）、**阅读排版**、**定制** |
| **阅读排版** | 护眼底色（炭墨 / 青灰 / 宣纸）、字体（系统宋体 / 无衬线 / 思源宋体）、字号、行距、书页透度、背景压暗、书页宽度、隐头像/隐悬浮 |
| **定制** | 小红车同步开关、MP4 动态开关、低配深度性能引擎、长对话离屏虚拟化、酒馆底层性能同步、按键精简预设、一键切回原版 |

**快捷键：**
- `Alt + F`：专注阅读（收起/展开阅读面板侧栏，或切换右侧画廊）。
- `Alt + G`：赏图模式（瞬间淡出界面，无遮挡欣赏全屏壁纸），再按一次或 `Esc` 恢复。
- `Esc`：关闭当前弹出面板 / 抽屉 / 退出赏图模式。
- 点左侧空白遮罩可收起抽屉回到阅读。

**阅读与性能特性：**
- 默认开启**低配深度性能引擎**：全站 0 毛玻璃、0 循环动画、0 重阴影、jQuery 动画停用、长对话离屏虚拟化（`content-visibility: auto`）、动态加载楼层上限 35。
- 全部特效均可在一键「定制 → 临时切回原版酒馆」或开关里关闭，随时还原。
- 默认使用零内存开销的系统护眼宋体；仅在手动选「思源宋体」时才按需加载字体。

---

## 三、小红车（Wallpaper Engine）直连说明

左侧栏「**小红车**」按钮会自动读取本机 Steam 工坊壁纸库（`steamapps/workshop/content/431960`）：

- **4K 场景壁纸（scene.pkg）**：自动提取内置高清原图并多层合成，缓存为 `public/arknights-ita/we-cache/<id>.webp`。
- **原生 MP4 动态壁纸**：浏览器原生 <video> 流式循环播放；窗口切到后台/最小化时**自动暂停省电**，可在壁纸库内一键切换「静帧省电」。
- **同步桌面壁纸**：点「同步桌面壁纸」立即跟随桌面小红车当前正在播放的那张。
- **反向推送**：壁纸卡片右下角的小显示器图标可让桌面小红车切到同一张（需安装并开启 Wallpaper Engine）。
- 若电脑没有安装 Wallpaper Engine：自动回退到内置 Pixiv 精选官图背景，功能不受影响。

**环境要求**：Windows 10/11，支持 Edge / Chrome 独立窗口模式；酒馆 `config.yaml` 中需保持 `enableServerPlugins: true`（分发版已默认开启）。

---

## 三之二、内置反代中枢（Robin2API + AutoClaw2API，开箱即用）

本包已内置两套纯 Go 零依赖的轻量反代网关（位于 `runtime\proxies\`，完全干净不含任何作者个人账号或密钥）：

| 内置反代 | 用途 | 本机接口 | 管理台 |
| --- | --- | --- | --- |
| **Robin2API** | Google Gemini 多账号反代网关 | `http://127.0.0.1:8787/v1` | `http://127.0.0.1:8787` |
| **AutoClaw2API** | AutoClaw / GLM 双区反代网关 | `http://127.0.0.1:8081/v1` | `http://127.0.0.1:8081` |

**使用方法：**
1. 点击左侧指挥栏 **「反代」** 图标打开反代中枢；
2. 点击对应反代的 **「启动」**（平时默认休眠，0 内存占用；关闭软件时由酒馆拉起的反代会自动停止）；
3. 点 **「管理台」** 在网页里登录你自己的账号并生成 API 密钥；
4. 点 **「填入酒馆」**，系统会自动把 SillyTavern 的自定义端点切换为对应 `http://127.0.0.1:xxxx/v1` 并打开连接抽屉，粘贴密钥点连接即可使用。
5. 反代产生的个人账号与配置会隔离保存在 `data\prts-proxies\` 下；如启动异常会自动记录到 `错误日志\反代错误.log`。

---

## 三之三、安卓手机端使用方式（原生底部导航 + PWA 全屏）

PRTS-SillyTavern v2.2.0 已完整适配安卓手机与平板：
- **自适应手机 App 布局（≤860px）**：桌面左侧栏自动转为底部 6 槽导航栏（角色 / 世界书 / 反代 / 助手 / 小红车 / 更多），弹出软键盘时自动收起底栏防遮挡；
- **触控与省电优化**：触控屏自动放开楼层按钮热区、手机低配模式下自动使用静态高清背景替代耗电的 2.5K 视频解码、支持滚动边界隔离与离屏虚拟化。

**方式 A：电脑运行、安卓手机 Wi-Fi 局域网直连（最推荐，手机零发热且共享电脑小红车与内置反代）**
1. 确保手机与电脑连在同一个 Wi-Fi；
2. 电脑上双击 **`手机局域网连接PRTS.bat`**（会自动打印局域网访问地址，如 `http://192.168.x.x:8000`）；
3. 安卓手机 Chrome / Edge 打开该地址 → 菜单选择 **「添加到主屏幕」/「安装应用」**，即可作为全屏独立 App 使用。

**方式 B：安卓手机 Termux 本地独立运行**
```bash
# 在 Termux 中克隆或解压后执行：
chmod +x start-android-termux.sh
./start-android-termux.sh
```
启动后在手机浏览器打开 `http://127.0.0.1:8000` 并「添加到主屏幕」。如需在安卓本机运行内置反代，可将对应 Android ARM64 编译版放进 `runtime/proxies/robin2api/robin2api` 或 `runtime/proxies/autoclaw2api/autoclaw2api`。

---

## 四、安装到已有的 SillyTavern（精简方式）

如果你已经有自己的酒馆环境，只想加这套主题与桥接：

1. 复制目录 `public/scripts/extensions/third-party/arknights-ita-ui/` → 你的酒馆同路径；
2. 复制目录 `public/arknights-ita/` → 你的酒馆 `public/arknights-ita/`；
3. 复制目录 `plugins/wallpaper-engine-bridge/` → 你的酒馆 `plugins/wallpaper-engine-bridge/`；
4. 复制 `prts-desktop-launcher.cjs`、`PRTS-SillyTavern.vbs`、`启动PRTS-SillyTavern.bat` 到你的酒馆根目录；
5. 确保 `config.yaml` 中 `enableServerPlugins: true`；
6. 重启酒馆，刷新页面即可。

**还原原版界面**：在「定制」里关闭「启用 PRTS-SillyTavern 桌面客户端布局」；或在「更多 → 临时切回原版酒馆」。

---

## 四之二、错误日志自动导出（检修用）

遇到报错时无需手动复现，PRTS-SillyTavern 会自动记录日志到安装目录的 **`错误日志`** 文件夹：

| 文件 | 内容 |
| --- | --- |
| `前端界面错误.log` | 浏览器端脚本异常、未处理的 Promise 拒绝、资源加载失败、控制台 `console.error` 报错 |
| `桌面端错误.log` | 服务端未捕获异常、未处理的 Promise 拒绝 |
| `启动失败.log` | 启动器检测到的启动失败信息（含服务端输出尾部） |
| `运行记录.log` | 每次服务端启动的时间、Node 版本与日志目录位置 |
| `反代错误.log` | 内置 Robin2API / AutoClaw2API 启动失败或异常退出时的诊断日志 |

- **文件夹名**：优先使用中文目录 **`错误日志`**；如果所在文件系统不支持/不可写中文名，会自动回退为拼音目录 **`cuowu-rizhi`**。
- **一键导出**：点顶部「定制」展开设置面板，最下方「05 错误日志自动导出」中有 **「导出错误日志压缩包」** 按钮；也可以从左侧「更多 → 导出错误日志 (.zip)」。会把整个 `错误日志` 文件夹打成 zip 下载，直接发给开发者即可排查。
- 日志文件超过 2MB 会自动轮转为 `.old.log`；前端对同类报错做了去重与限流，不会拖慢界面。

---

## 五、隐私与许可说明

- 本分发包**不包含任何 `data/` 数据**：没有用户设置、API 密钥（`secrets.json`）、角色卡、世界书、聊天记录或缓存。
- 可选的本地字体（`public/zwilling`）、此前无关主题资源（`public/sarkaz`）、小红车提取缓存（`public/arknights-ita/we-cache`）均未打包，首次使用会按需生成。
- 核心 SillyTavern 遵循 **AGPL-3.0** 许可（见包内 `LICENSE`）。`public/scripts/extensions/third-party/JS-Slash-Runner`（酒馆助手，v4.13.0，MIT 许可）为便于体验「助手收纳」已一并附带，可自行决定保留或移除。

---

## 六、常见问题

**Q：双击启动脚本没反应？**
A：查看根目录 `.prts-app-launcher.log` 和 `.prts-app-server.log` 排查；`PRTS-SillyTavern.vbs` 已优先使用随包的 `runtime\node\node.exe`，若该目录缺失会回退到系统 PATH 里的 node。也可在命令行运行 `runtime\node\node.exe server.js` 查看完整报错。

**Q：小红车按钮里显示「未检测到」？**
A：确认 Wallpaper Engine 安装在 Steam 库中，且酒馆已重启以加载 `wallpaper-engine-bridge` 插件（`config.yaml` 中 `enableServerPlugins: true`）。若 Steam 库在别的盘，也可把 `steamapps/workshop/content/431960` 的路径发我适配。

**Q：低配机想更省性能？**
A：在「定制」中保持「低配深度性能引擎」开启，并在小红车面板把「MP4动态」切为「静帧省电」；「阅读排版」中可把书页透度拉高减轻透底干扰。

**Q：书页太透/太实？**
A：点顶部「阅读排版」，调「书页透度」或「背景压暗」滑块实时生效。
