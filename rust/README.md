# Z music · Rust + egui

Z music 的彻底重构版：大面板不再使用 Electron / HTML / CSS / Node，界面、曲库、播放、歌词与持久化全部用 Rust + egui 实现。

**灵动岛与小窗口不使用自研实现**：按用户要求，直接集成岛仔原版 [`Renly1994/xiaotang-daozai`](https://github.com/Renly1994/xiaotang-daozai) v0.6.72，先完整跑起来，后续再微调。Z music 只负责启动 / 关闭官方 `daozai.exe`，岛体形态、吸附、悬停展开、图钉、拖动变形、托盘设置全部由岛仔自己管理。

## 界面（本轮重写）

整窗自绘，围绕「液态玻璃」组织，不再依赖 egui 默认控件皮肤：

- `theme.rs`：配色、整窗背景（底色渐变 + 两团跟随封面主色缓慢漂移的霞光）、玻璃面板
  （半透明底 + 上缘高光 + 1px 细边 + 模糊投影）、自绘滑杆与开关。
- `icons.rs`：全部图标用 painter 现画，任意缩放都清晰。
- `cover.rs`：从音频标签读内嵌封面，解码后上传成纹理；同时算主色驱动整窗色调。
- `ui.rs`：标题栏（可拖动 + 最小化/最大化/关闭）、侧栏（导航 + 歌单 + 状态）、
  主页（正在播放大卡 + 最近加入封面墙 + 收藏）、音乐库（搜索 / 排序 / 列表与网格切换）、
  歌单（卡片墙 + 详情页 + 重命名 + 删除 + 移除曲目）、搜索、设置（外观 / 播放 / 文件夹 / 岛仔 / 关于）、
  悬浮播放器底栏（封面、歌词行、进度、音量、模式、队列、岛仔开关）、
  右侧队列抽屉、全屏歌词页（大封面 + 跟随高亮 + 点行跳转）、右下角通知堆叠。

快捷键：`空格` 播放/暂停、`Ctrl+←/→` 上一首/下一首、`↑/↓` 音量、`Esc` 关闭浮层。
系统媒体键通过 SMTC 会话直达（和岛仔共用同一条会话）。

## 托盘 / 在线音源 / WebDAV

**托盘**（`tray.rs`）：独立线程建 message-only 窗口收 `Shell_NotifyIcon` 回调，图标运行时用 GDI 画
（琥珀圆角块 + 三根音柱）。左键显示窗口，双击隐藏/显示，右键菜单可播放/暂停、上一首、下一首、退出。

**在线音源**（`service.rs` + `online.rs`）：仓库里的 `server.js` 与 `src/scriptSources.js` 已经有完整的
酷狗 / 网易云 / 酷我 / 波点检索与取流能力，且依赖大量 Node 生态，因此把它当作本地 sidecar：
Rust 用 `BEANS_PORT=17977` 拉起 `node server.js`，再用标准库 `TcpStream` 手写一个极简 HTTP/1.1 客户端
（localhost 无 TLS，不必引入 reqwest）访问 `/api/search`、`/api/stream`。
搜索页切到「在线音源」后按关键词聚合检索，点播放会在后台线程取流、落到
`%APPDATA%\ZMusicRS\online-cache`，再交给本地播放器——重复播放命中缓存不再下载。

**推荐流 / 平台切换 / 歌单分类**（`online.rs`）：主页顶部是平台切换（聚合 / 酷狗 / 网易云 / 酷我 / 波点），
下面是 `/api/home` 的推荐封面墙；歌单页同样有平台切换 + `/api/playlist-categories` 的分类胶囊 + 歌单网格
（封面 + 播放量），点开进入详情。切换平台或分类会重新拉取，结果都在后台线程。

**远程封面**（`http.rs` + `cover.rs`）：在线封面是 CDN 上的 http(s) 图（含 webp），
用 WinHTTP 拉取后解码成纹理：内存缓存 → 磁盘缓存（`%APPDATA%\ZMusicRS\cover-cache`）→ 后台线程下载，
界面永远只拿「已就绪的纹理或占位」，不会因为等图卡帧。

**账号 / 扫码登录 / 签到 / 歌单集市**（`account.rs`）：账号状态、酷狗扫码登录（拿二维码 → 每 2 秒轮询 →
登录成功自动刷新）、每日签到（酷狗领 VIP + 波点同步）、歌单集市（推荐歌单卡片 → 详情列表 → 播放）。
二维码是 `data:image/png;base64`，解出 PNG 后走和封面同一套图片解码，渲染成纹理显示。

**封面 → 岛体**（`smtc_pub.rs`）：岛仔读的是 SMTC 会话的缩略图，所以把音频内嵌封面通过
`DataWriter → IBuffer → InMemoryRandomAccessStream → RandomAccessStreamReference` 写进会话；
只在封面变化时写一次。岛体因此能显示真实专辑图，而不是音符占位。

**WebDAV 同步**（`webdav.rs`）：用系统自带 WinHTTP 发 `PROPFIND / MKCOL / GET / PUT`（支持 https 与
Basic 认证，不额外依赖 TLS 库）。同步策略保守：先取远端 `library.json`，歌单按名字并集、收藏取并集，
再推回合并结果。设置页可测试连接与立即同步，结果通过通知条反馈。

## 目录结构

```
desktop-app/
├─ rust/                       # Z music 大面板（Rust + egui 重构）
│  ├─ src/                     # app / ui / theme / icons / cover / player / library / lyrics / store / model
│  ├─ testdata/                # 验收用 demo.wav + demo.lrc
│  ├─ ACCEPTANCE.md            # 本轮验收清单
│  └─ README.md
├─ vendor/xiaotang-daozai/     # 岛仔完整源码（v0.6.72，原样保留）
└─ island/
   ├─ bin/daozai.exe           # 官方 release 便携包解压出的可执行文件
   ├─ SHA256SUMS.txt           # 官方校验文件
   └─ README.md                # 便携包获取与放置说明
```

## 构建

需要 Rust stable、MinGW-w64（GNU target）和可用的 crates 镜像。

```bash
cd rust
cargo test --offline
cargo build --release --offline -j 4
./target/x86_64-pc-windows-gnu/release/zmusic.exe --demo
```

Windows 上默认使用 `x86_64-pc-windows-gnu`，`.cargo/config.toml` 已指向本机 MinGW。`--demo` 会自动把 `rust/testdata` 加入曲库并播放测试音频。

## 已实现（大面板）

- 本地曲库扫描（mp3 / flac / m4a / wav / ogg / aac / opus），读取标题、歌手、专辑、时长
- 播放队列、播放 / 暂停、上一首 / 下一首、顺序 / 单曲 / 随机、进度拖动、音量
- 歌单新建与加歌、收藏
- LRC 歌词解析与当前行显示
- 深色 / 浅色主题、渐变背景开关（默认关闭）
- 中文字体注入（`C:/Windows/Fonts/msyh.ttc`）
- 设置与曲库持久化；首次运行从旧 `%APPDATA%\BeansMusic` 迁移

## 岛仔原版集成

- `IslandProcess`（`rust/src/app.rs`）按以下顺序定位 `daozai.exe`：
  设置页覆盖路径 → 环境变量 `ZMUSIC_DAOZAI_EXE` → 运行目录 / 上级目录的 `island/bin` → 开发目录 → `%APPDATA%\Daozai`
- 设置页「灵动岛 · 岛仔原版」可开关自启、查看运行状态、立即启动 / 关闭；底栏「岛」按钮同样可开关
- 开关写入 `%APPDATA%\ZMusicRS\settings.json` 的 `island.enabled`；退出 Z music 时子进程自动回收
- 启动失败按 6 秒节流重试，并在设置页显示原因（例如未找到便携包）

## 状态桥接（Z music ↔ 岛仔）

大面板会把当前曲目发布成 **Windows 标准媒体会话（SMTC）**，岛仔原版订阅的正是系统媒体会话，所以：

- 岛体自动显示标题 / 歌手 / 播放状态 / 进度，不用改 `daozai.exe` 一行代码；
- 岛体上的播放 / 暂停 / 上一首 / 下一首 / 拖动进度会以 SMTC 事件回到 Z music 并驱动 `Player`。

实现见 `rust/src/smtc_pub.rs`：`ISystemMediaTransportControlsInterop::GetForWindow` 取窗口的媒体控件，
WinRT 对象与事件回调放在独立 MTA 线程，主线程只发快照（元数据变化立即发、进度按 700ms 节流）与收命令，
两边通过 channel 通信，不共享可变状态。`island.enabled = false` 时停止发布，避免留下幽灵会话。

### 本地歌词

岛仔查词顺序是「本地缓存 → 网易云 → QQ 音乐 → LRCLIB」，缓存文件是
`%APPDATA%\Daozai\lyrics\{fnv1a(title|artist|duration)}.lrc`（见其 `src/lyrics.rs` 的 `cache_path()`）。
Z music 按同一套归一化规则与哈希写入本地 LRC，岛体就能显示本地歌词；同时清掉岛仔可能留下的
同名 `.none`（它把「确认没有歌词」记 7 天，不清掉会让缓存永远被跳过）。实现见 `rust/src/island_lyrics.rs`。

### 音量

岛仔的音量按钮改的是**进程音频会话**（`ISimpleAudioVolume`），并按 `xxx.exe` 形式的来源名匹配进程。
所以 Z music 把播放器增益固定为 1.0，改用 `rust/src/session_volume.rs` 读写自己那条会话：
岛体调音量 → 我们会话变了 → 每 400ms 读回并同步到滑块与设置；我们调滑块 → 写入会话 → 岛体读到的也是新值。
两端始终是同一份状态，不会被乘两次。

## 后续微调（本轮不做）

封面图推送到岛体（需要把内嵌封面写进 SMTC 缩略图）、主题 / 形态 / 大小联动。说明见 `ACCEPTANCE.md`。

## 未实现（后续阶段）

在线音源、WebDAV 双向同步、可视化特效、多屏跟随与全屏避让、插件集市。

验收清单见 `ACCEPTANCE.md`。
