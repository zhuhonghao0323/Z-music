# Z music Rust + egui 重构 · 验收清单

## 本轮架构（用户明确纠偏后的范围）

原应用分两部分，本轮按不同策略处理：

| 部分 | 本轮做法 |
| --- | --- |
| 大面板 | 彻底用 Rust + egui 重构（主页 / 音乐库 / 歌单 / 搜索 / 设置 / 播放器 / 曲库 / 歌词 / 持久化） |
| 灵动岛与小窗口 | **不自研、不重写**。直接集成岛仔原版 `xiaotang-daozai v0.6.72`，先完整跑起来，后续再微调 |

Z music 大面板对岛仔只做一件事：按设置启动 / 关闭官方 `daozai.exe` 进程。岛体形态、贴边吸附、悬停展开、图钉、拖动变形、透明命中、托盘设置全部由岛仔原版自己管理。

## 必须通过

### 大面板（Rust + egui）
- [x] `cargo test --offline` 全部通过（LRC 歌词解析、扩展名识别、播放队列模式、无标签 WAV 时长、岛仔歌词缓存键）
- [x] `cargo build --release --offline` 成功，生成 `target/x86_64-pc-windows-gnu/release/zmusic.exe`
- [x] 首次启动创建 `%APPDATA%\ZMusicRS\settings.json` 与 `library.json`；存在旧 `%APPDATA%\BeansMusic` 时自动迁移文件夹与曲目
- [x] 设置 → 音乐文件夹，添加 `rust/testdata`，扫描出 `demo.wav`
- [x] 点击播放能出声，暂停 / 继续 / 上一首 / 下一首 / 进度拖动 / 音量可用
- [x] 歌单可新建、重命名、删除、加歌、移除、播放；收藏可切换并持久化
- [x] 深色 / 浅色主题、渐变背景开关生效（默认关闭）
- [x] 中文显示正常（注入 `msyh.ttc`），无方框
- [x] 重启后设置、曲库、歌单、收藏、音量、播放模式保持

### 界面重写（对齐 Electron 主程序）
- [x] 整窗自绘玻璃质感：背景霞光随封面主色变化，玻璃面板有高光 / 细边 / 投影
- [x] 自绘标题栏（拖动、最小化、最大化、关闭），自绘图标与滑杆，不依赖默认控件皮肤
- [x] 主页：正在播放大卡（封面 / 标题 / 播放控制 / 统计）、最近加入封面墙、收藏列表
- [x] 音乐库：搜索、四种排序、列表与网格切换、行内收藏与加入歌单、右键菜单
- [x] 歌单：卡片墙、详情页、播放全部、重命名、删除、移除曲目
- [x] 搜索页、设置页（外观 / 播放 / 文件夹 / 岛仔 / 关于）分卡片组织
- [x] 悬浮播放器底栏：封面、曲目、歌词行、进度、音量、播放模式、队列、岛仔开关
- [x] 右侧队列抽屉、全屏歌词页（跟随高亮、点行跳转）、右下角通知堆叠
- [x] 封面从音频内嵌图读取并缓存（上限 160 张），无封面时用双色渐变占位
- [x] 快捷键：空格、Ctrl+←/→、↑/↓、Esc；系统媒体键经 SMTC 生效

### 岛仔原版集成
- [ ] `vendor/xiaotang-daozai/` 为岛仔完整源码（v0.6.72），未改动其 `src/`、`Cargo.toml`、`vendor/` 补丁
- [ ] `island/bin/daozai.exe` 来自官方 release `Daozai-v0.6.72-windows-x64.zip`，`sha256sum -c SHA256SUMS.txt` 通过
- [ ] 启动 Z music 时按 `settings.island.enabled` 自动拉起 `daozai.exe`，任务管理器可见该进程
- [ ] 设置页显示「运行中 · daozai.exe」，可「立即启动 / 立即关闭」，关闭后进程退出
- [ ] 底栏「岛」按钮可开关岛仔，状态持久化到 `settings.json`
- [ ] 退出 Z music 时子进程被回收（不留后台孤儿进程）
- [ ] 界面上**不再出现自研岛窗口**：源码中已删除 `rust/src/island.rs`、`rust/src/shape.rs`，`main.rs` 不再声明这两个模块
- [ ] 岛体交互（刘海 / 胶囊、吸附、悬停展开、移开收起、图钉固定、拖动变形）由岛仔原版自行验证，Z music 不干预

### 媒体会话桥接（Z music ↔ 岛仔）
实现方式：Z music 通过 `ISystemMediaTransportControlsInterop::GetForWindow` 把主窗口发布成 **Windows 标准媒体会话**；
岛仔原版订阅的就是 `GlobalSystemMediaTransportControlsSessionManager`，因此**不需要给 `daozai.exe` 打任何补丁**，
桥接完全落在 `rust/src/smtc_pub.rs`。

- [x] 岛体显示当前曲目：标题 `demo`、歌手（无标签时回退「未知艺术家」）
- [x] 岛体显示正确总时长与进度（`demo.wav` 3 秒：`00:03 / -00:00` 随播放变化）
- [x] 岛体播放/暂停按钮能反控 Z music（点暂停后 Z music 底栏同步为播放三角）
- [x] 岛体点击 / 拖动进度条能反控 Z music（`PlaybackPositionChangeRequested` → `Player::seek_to`）
- [x] 关闭岛仔（`island.enabled = false`）时停止发布会话，避免任务栏/音量浮层留下点了没反应的幽灵会话
- [x] 桥接线程与 UI 线程完全解耦：WinRT 对象与事件回调在独立 MTA 线程，主线程只发快照、收命令

### 本地歌词与音量（Z music ↔ 岛仔）
两处都走岛仔自己的既有机制，没有改它一行代码：

- **歌词**：岛仔查词先读 `%APPDATA%\Daozai\lyrics\{fnv1a(title|artist|duration)}.lrc`（`src/lyrics.rs::cache_path()`）。
  Z music 用同一归一化（只留字母数字、转小写）与同一 FNV-1a 8 字节哈希写入本地 LRC，并清掉同名 `.none` 负缓存。
- **音量**：岛仔按 `xxx.exe` 形式的来源名匹配进程会话（`src/music_volume.rs::executable()`）。
  Z music 把播放器增益固定为 1.0，读写自己那条 `ISimpleAudioVolume` 会话，两端共享同一份音量。

- [x] 歌词缓存键与岛仔完全一致：`demo|未知艺术家|3` → `d6c3635132fb9951`，与岛仔先前写下的 `.none` 文件名相同
- [x] 启动后 `.none` 被清除、`.lrc` 写入 `[00:00.000]Z music Rust 重构` / `[00:01.500]灵动岛测试音轨`
- [x] 岛体显示本地歌词（截图见 `screenshots/lyrics-island2.png`）
- [x] 岛体音量控件读到 Z music 的音量（初始 80%，来自 `settings.last_volume`）
- [x] 岛体拖到 35% → Z music 读回并落盘 `last_volume = 0.35`
- [x] 大面板拖到 90% → 岛体音量控件显示 90%
- [x] 两端一致不会相乘：播放器 sink 增益固定 1.0，音量只由会话说算

### 托盘 / 在线音源 / WebDAV
- [x] 托盘图标（GDI 运行时绘制）与右键菜单：显示窗口 / 播放暂停 / 上一首 / 下一首 / 退出；双击隐藏或显示
- [x] 托盘在独立线程跑自己的消息循环，不干扰 eframe 主循环
- [x] 在线音源：按需拉起 `node server.js`（`BEANS_PORT=17977`），健康检查后可用；关闭开关即停止子进程
- [x] 搜索页「在线音源」聚合检索（酷狗 / 网易云 / 酷我 / 波点），显示来源徽标、歌名、歌手、时长
- [x] 在线播放：后台线程取流 → 落到 `%APPDATA%\ZMusicRS\online-cache` → 本地播放；命中缓存不再下载
- [x] 实测：搜索 `love` 返回 89 条；点播《Love - Keyshia Cole》成功，底栏显示 4:15 与真实封面
- [x] WebDAV：WinHTTP 发 PROPFIND / MKCOL / GET / PUT，支持 https 与 Basic 认证
- [x] 合并策略：歌单按名字并集、收藏取并集；测试连接与立即同步在设置页，结果走通知条
- [x] 实测：指向普通 HTTP 服务时返回「服务器返回 HTTP 404」，证明请求链路与状态码解析正常
- [x] 单元测试：base64url / base64(Basic) / mm:ss 解析 / 曲库合并 / URL 解析

### 界面与内容对齐原版
- [x] 默认浅色液态玻璃：卡片有纵向渐变、上缘高光、细边与投影；播放器为悬浮圆角面板
- [x] 主页顶部平台切换（聚合 / 酷狗 / 网易云 / 酷我 / 波点），切换即重拉推荐
- [x] 推荐封面墙：真实专辑封面 + 来源徽标 + hover 播放，另有「播放全部」
- [x] 歌单页：平台切换 + 分类胶囊（华语 / 欧美 / 摇滚 / 古风 …）+ 歌单网格（封面 + 播放量）
- [x] 远程封面走 WinHTTP：内存 / 磁盘两级缓存 + 后台线程，支持 jpeg / png / webp
- [x] 播放器底栏：圆形主按钮、音质（标准/高品质/无损）与音质层（自动/兼容）胶囊、音量中性细条
- [x] 后端 `server.js` 给首页推荐补封面（`enrichCovers`），Electron 版同样受益
- [x] 实测：推荐 24 首中 9/10 显示真实封面（仅个别平台本身无封面），歌单集市 40 个全部有图

### 账号 / 登录 / 签到 / 集市 / 岛体封面
- [x] 设置页「账号与登录」显示酷狗（昵称 · VIP）与波点（昵称 / 连接状态），可刷新
- [x] 酷狗扫码登录：POST 取二维码 → 解码成纹理显示 → 每 2 秒轮询 → status=4 自动关闭并刷新账号
- [x] 二维码过期显示「已过期」蒙层与「刷新二维码」
- [x] 每日签到：酷狗领取一天 VIP + 听歌奖励，波点同步签到，结果走通知条
- [x] 歌单集市：首页拉取推荐歌单卡片（名称 / 来源 / 类型 / 曲目数），点开为详情列表
- [x] 详情列表可点歌播放；整单加入本地歌单需要先下载（避免把 online: 临时 id 写进曲库）
- [x] 封面写进 SMTC 会话缩略图（DataWriter → IBuffer → InMemoryRandomAccessStream →
      RandomAccessStreamReference），岛体显示真实专辑图
- [x] 实测：岛体显示 Keyshia Cole 专辑封面 + `Love` + 4:15 + 剩余时间，右侧为岛仔自取歌词
- [x] 单元测试：dataURL PNG 解码、base64 padding

## 明确不在本轮（后续微调）

- 主题 / 形态 / 大小等设置联动
- 从源码构建岛仔（需要 MSVC Build Tools + Windows SDK，本轮直接用官方 release 二进制）
- 酷狗 / 波点 / 网易云 / 酷我在线搜索与播放
- WebDAV 双向同步、播放页可视化特效、插件集市

> 桥接为什么不用改岛仔：`vendor/xiaotang-daozai/src/smtc.rs` 的 `query_system()` 会枚举系统全部媒体会话并按 `media_rank()` 选取，
> `control()` 对未知来源也走 `TryTogglePlayPauseAsync` / `TrySkipNextAsync` / `TryChangePlaybackPositionAsync`。
> 所以把 Z music 变成一个标准会话即可双向互通；若将来要绕过 SMTC 直连，再考虑 `spawn_poller` 的 native 来源链或 `plugin_notice.rs` 的 TCP + JSON 协议，
> **不要另起线程直接写 `Shared`**，会被 poller 每轮 `*cur = np` 覆盖。

## 验收方式

```bash
cd rust
cargo test --offline
cargo build --release --offline -j 4
./target/x86_64-pc-windows-gnu/release/zmusic.exe --demo
```

1. `--demo` 会自动添加 `rust/testdata` 并播放测试音频，用于快速验证播放、进度、歌词与持久化。
2. 设置页查看「灵动岛 · 岛仔原版」区域的状态、开与关。
3. 任务管理器 / `tasklist` 确认 `daozai.exe` 随开关出现与消失。
4. 逐项对照上面的清单打勾。

## 已知风险

- 岛仔是独立进程。桥接依赖 Windows SMTC：若系统里同时有网易云 / 酷狗等在**播放**，岛仔会按 `media_rank`（音乐+正在播放优先）择一显示，这不是 Z music 的 bug。
- 官方 `daozai.exe` 已随仓库提交（`island/bin/Daozai-v0.6.72-windows-x64/`），但官方 zip 本体与下载缓存不入库；重新获取方式见 `island/README.md`。
- 音频解码依赖 rodio / symphonia，个别编码可能不支持；无标签文件（尤其裸 WAV）的时长靠解码器 / WAV 头回退推算。
- 岛仔原版设置保存在其自身目录 / `%APPDATA%\Daozai`，与 ZMusicRS 的设置相互独立。
