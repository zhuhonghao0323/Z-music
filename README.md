# Z music · Windows 桌面端

与 iOS 端同源的桌面音乐播放器：本地曲库、沉浸式播放页、与 iPhone 双向同步歌单与播放进度。

![主页](screenshots/01-home.png)

## 启动

**方式一（推荐）**：双击 `launcher\Beans.vbs`，以 **Electron 无边框窗口**启动（含 macOS 交通灯、mini 迷你模式）。
**方式二**：双击 `launcher\Beans (Electron).bat`（同上，带控制台）。
**方式三（兜底）**：双击 `launcher\Beans Music.vbs`，用 Edge 应用窗口打开。

**方式二**：双击 `launcher\start.bat`（带控制台，方便看日志）

**方式三**：命令行

```bash
cd desktop-app
node server.js --open
```

首次使用波点前安装一次它的本地服务依赖：

```bash
cd services/bodian-api
npm install
```

首次打开是空曲库：**设置 → 添加文件夹**，选一个音乐目录（支持 mp3 / flac / m4a / wav / ogg）。
想快速看效果，可以选仓库里的 `test-music/`（含 3 首测试音频、封面与歌词）。

创建桌面快捷方式：

```powershell
powershell -ExecutionPolicy Bypass -File launcher\install-shortcut.ps1
```

## 功能

| 模块 | 说明 |
|---|---|
| 酷狗（主源） | 搜索、56 个榜单、免费曲直链播放、KRC/LRC 歌词；付费曲自动换源，不会卡住 |
| 波点 | `services/bodian-api` 内置服务：搜索、播放（未登录 30 秒试听）、歌词、扫码登录；主服务启动时自动拉起 |
| 网易云 | 每日推荐、65 个榜单、推荐歌单、搜索、播放、歌词 |
| 酷我 | 搜索、320k 直链、歌词（官方限流时用网易云同名匹配） |
| 跨源兜底 | 主源拿不到地址时按「歌名 + 歌手」去其它平台找同一首，成功率优先于音质 |
| 播放特效 | 六种 lizi 风格可视化：极光 / 频谱 / 波形 / 星海 / 火星 / 落雪，实时频谱驱动，可调强度 |
| 主题 | 深色 + 浅色「液态玻璃」双主题（毛玻璃 + 高光边，macOS 风格）；设置里可开关彩色渐变背景，默认关闭 |
| 灵动岛 | 刘海 / 胶囊两种形态，顶部 / 底部 / 左侧 / 右侧停靠；鼠标靠近展开、移开收起，双击固定；收起可显示单行歌词，展开显示完整播放控制与音质 / 音源设置；大屏显示更多入口，小屏只保留核心操作 |
| 平台徽标 | 酷狗 / 网易云 / 酷我 / 波点等彩色徽标，出现在平台切换、歌曲来源、封面角落 |
| 桌面壳 | Electron 无边框窗口 + macOS 交通灯 + mini 迷你栏 |
| 封面 | 酷狗等缺封面的源按「歌名 + 歌手」自动匹配网易云 / 酷我真图，带缓存；失败时优雅降级为渐变色块 |
| 热门歌单 | 主页常驻「热门歌单」（网易云歌单广场），不随平台切换消失 |
| 自定义音源 | LX Music / BakaMusic 脚本导入（粘贴或链接）、启停、删除、测试；官方地址失败时按平台自动兜底 |
| 多平台搜索 | 全部（并行 + 轮转 + 去重）/ 网易云 / 酷我 / 本地 |
| 本地曲库 | 递归扫描、按文件名/ID3/FLAC 标签解析歌名歌手专辑、读取内嵌封面、同名 `.lrc` 歌词 |
| 播放 | 队列、上一首/下一首、列表循环 / 单曲循环 / 随机、拖动进度、音量、Media Session（系统媒体面板） |
| 歌单 | 新建 / 重命名 / 删除、加歌 / 移歌、收藏 |
| 沉浸播放页 | 封面取色模糊背景、大封面、5 行滚动歌词、当前行放大高亮、点击封面展开 |
| 搜索 | 本地曲库 + 手机同步歌单一起搜 |
| WebDAV 同步 | 与 iOS 同一份 `beans-sync.json`，拉取手机歌单、上报桌面播放进度 |

灵动岛在 **设置 → 外观 → 灵动岛（音乐胶囊）** 里切换形态、停靠边、大小（80%–140%）与单行歌词。鼠标靠近展开、移开收起；双击岛体可固定展开，再双击恢复自动收起；拖动岛体松手会吸附到最近的屏幕边缘。刘海形态照搬岛仔的肩部曲线与底部大圆角，收起/展开时轮廓会平滑形变。大屏展开时显示音质 / 音源与全部辅助入口，小屏只保留播放、进度与队列。

快捷键：`空格` 播放/暂停 · `← →` 快退/快进 · `Esc` 收起播放页 / 关闭弹窗。

## 同步说明

协议与 iOS 完全一致，详见仓库 `doc/webdav-sync.md`。

- **会同步**：歌单与其歌曲（手机 → 桌面）、当前播放的歌曲与进度（双向）
- **不会同步**：桌面本地文件（iOS 无法访问你的磁盘）、平台账号绑定的云歌单
- 桌面端只有在播放**手机歌单里的网易云歌曲**时才上报进度；播放本地文件不会覆盖手机端的播放记录
- 远端歌单在桌面端是只读的，避免误删手机上的数据

配置路径：**设置 → 数据同步（WebDAV）**，与手机填同一套地址。

| 服务 | 地址 | 密码 |
|---|---|---|
| 坚果云 | `https://dav.jianguoyun.com/dav/` | 第三方应用密码（账户信息 → 安全选项 → 第三方应用管理） |
| Nextcloud | `https://域名/remote.php/dav/files/用户名` | 登录密码 |
| Alist | `http://地址:5244/dav` | Alist 账号 |

> 夸克网盘没有官方 WebDAV，不能直接填。需要用 Alist 在常开设备上挂载夸克后，再连 Alist 的 `/dav`。

## 验证

内置自检覆盖 15 项：服务、扫描、标签、歌单、收藏、歌词、Range、越权拦截、音频、同步、远端歌单、播放器、播放页结构、DOM、主题。

```bash
node server.js
# 浏览器打开
http://127.0.0.1:17866/?selftest=1
```

结果会写到 `%APPDATA%\BeansMusic\test-report.json`，页面也会列出来。

同步链路可以配 `test/mock-webdav.mjs` 做端到端验证：

```bash
node test/mock-webdav.mjs          # 监听 17999，内置一份「手机」同步文档
# 设置里把地址填 http://127.0.0.1:17999，点立即同步
```

## 数据位置

```
%APPDATA%\BeansMusic\
  library.json     曲库、歌单、收藏、远端歌单与播放记录
  settings.json    音乐文件夹、WebDAV 配置
  covers\          从音频/目录提取的封面缓存
  edge-profile\    应用窗口的独立浏览器配置
```

WebDAV 密码保存在 `settings.json`（本机应用数据目录），不会上传到除你填写的服务器以外的地方。

## 目录结构

```
desktop-app/
  server.js              HTTP 服务 + REST API + 媒体流
  src/
    scanner.js           目录扫描、ID3/FLAC/M4A 标签、封面缓存
    store.js             曲库与设置持久化
    lyrics.js            LRC 解析
    syncService.js       WebDAV 同步编排
    core/                同步核心（与 desktop-sync 同源）
  public/                界面（原生 ES Module，无构建步骤）
  launcher/              启动器与快捷方式安装脚本
  test/mock-webdav.mjs   假 WebDAV，用于同步验证
```

## 为什么不是 exe

这台机器上 npm registry 与 Rust 工具链都不可用，无法安装 Electron / Tauri 依赖。
当前方案用系统自带的 Edge（WebView2 内核）以应用窗口运行，功能与外观一致，且**前端代码可以直接复用**：后续只要加一个 Electron/Tauri 壳（`server.js` 作为主进程内的本地服务），不用改界面。

## 登录（可选）

- **酷狗**：设置 → 音源与播放特效 → 「扫码登录酷狗」，用酷狗 App 扫码并在手机确认，登录态自动写进设置。
  也可以命令行出二维码：`node scripts/kugou-qr.mjs --out qr-kugou.png`，脚本会在扫码成功后自动写 Cookie。
- **波点**：本机服务已随主服务自动启动（`services/bodian-api`，端口 3213）。
  「扫码登录波点」会显示波点生成的二维码；未登录只有 30 秒试听，登录后播放整首。
  波点的设备 ID 在 `services/bodian-api/.auth-device.json`，登录态在 `.auth-session.json`，删了等于换设备。

登录态只保存在本机 `%APPDATA%\BeansMusic\settings.json` 的 `sources.kugouCookie` / `sources.bodianCookie`。

## 签到 / 金币任务

**波点**：设置页「波点金币」处有「立即签到」和「一键日常」，接口是波点 App 的 `bd-api.kuwo.cn/api/advert/earning`
（`payload` 头 = base64(XOR(JSON,"bd2025@"))，且 `devid` 必须与登录时一致）。
「一键日常」会依次跑：签到 → 听歌奖励 → 开宝箱 → 免费抽奖 → 吃饭打卡。

**酷狗概念版**：设置页「酷狗概念版 VIP」有「酷狗签到」按钮，直连概念版网关
（`POST /youth/v1/recharge/receive_vip_listen_song` + 听歌 `report/listen_song`），
协议对齐自建插件 kugou-daily-checkin。注意：插件的「看广告领 VIP」是伪造广告上报，本应用**不实现**。

**自动签到**：设置页可开「每日自动签到」——启动时（当天没签过才签）+ 每小时检查一次，
自动领酷狗 VIP 和波点金币，各自幂等，不会重复领。

## 音源优先级

```
酷狗官方（免费曲直链）
  → 跨平台同名（酷我 → 网易云 → 波点）
    → 自定义 LX 音源脚本
```

`/api/stream` 会返回 `X-Beans-Layer` / `X-Beans-Via`，界面上能看到这条地址是哪一层给的。
参考实现的调研结论写在 [`doc/reference-research.md`](doc/reference-research.md)。

## 已知限制

- 酷狗**付费 / VIP 曲**匿名拿不到地址（官方风控），会走跨源或音源；填了酷狗 Cookie 后有机会直连
- 波点需要本机服务就绪（字节 guard 签名不重写），当前网络无法直连官方 API
- QQ / 咪咕 / 汽水的官方播放地址需要签名或账号，当前靠**自定义音源**补齐
- 没有平台账号登录，因此 VIP 音质（无损 / Hi-Res）走不了官方通道；自定义音源若能给出高音质地址则可播放
- 网易云 VIP 歌曲的公开外链会 404，会先尝试自定义音源，再跳过
- 还没有下载、均衡器、倍速、定时、评论
- 酷我歌词接口会限流，失败时用网易云同名歌曲匹配

## 功能梳理

完整的功能盘点、平台能力矩阵与差距分析见 [`doc/parity-audit.md`](doc/parity-audit.md)。
