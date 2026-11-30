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
- [ ] `cargo test --offline` 全部通过（LRC 歌词解析、扩展名识别、播放队列模式）
- [ ] `cargo build --release --offline` 成功，生成 `target/x86_64-pc-windows-gnu/release/zmusic.exe`
- [ ] 首次启动创建 `%APPDATA%\ZMusicRS\settings.json` 与 `library.json`；存在旧 `%APPDATA%\BeansMusic` 时自动迁移文件夹与曲目
- [ ] 设置 → 音乐文件夹，添加 `rust/testdata`，扫描出 `demo.wav`
- [ ] 点击播放能出声，暂停 / 继续 / 上一首 / 下一首 / 进度拖动 / 音量可用
- [ ] 歌单可新建、加歌、播放；收藏可切换并持久化
- [ ] 深色 / 浅色主题、渐变背景开关生效（默认关闭）
- [ ] 中文显示正常（注入 `msyh.ttc`），无方框
- [ ] 重启后设置、曲库、歌单、收藏、音量、播放模式保持

### 岛仔原版集成
- [ ] `vendor/xiaotang-daozai/` 为岛仔完整源码（v0.6.72），未改动其 `src/`、`Cargo.toml`、`vendor/` 补丁
- [ ] `island/bin/daozai.exe` 来自官方 release `Daozai-v0.6.72-windows-x64.zip`，`sha256sum -c SHA256SUMS.txt` 通过
- [ ] 启动 Z music 时按 `settings.island.enabled` 自动拉起 `daozai.exe`，任务管理器可见该进程
- [ ] 设置页显示「运行中 · daozai.exe」，可「立即启动 / 立即关闭」，关闭后进程退出
- [ ] 底栏「岛」按钮可开关岛仔，状态持久化到 `settings.json`
- [ ] 退出 Z music 时子进程被回收（不留后台孤儿进程）
- [ ] 界面上**不再出现自研岛窗口**：源码中已删除 `rust/src/island.rs`、`rust/src/shape.rs`，`main.rs` 不再声明这两个模块
- [ ] 岛体交互（刘海 / 胶囊、吸附、悬停展开、移开收起、图钉固定、拖动变形）由岛仔原版自行验证，Z music 不干预

## 明确不在本轮（后续微调）

- Z music 当前曲目 / 播放状态 / 进度 / 歌词 / 封面 → 岛仔 `smtc::Shared` 的状态桥接
- 岛仔播放控制反向控制 Z music
- 主题 / 形态 / 大小等设置联动
- 从源码构建岛仔（需要 MSVC Build Tools + Windows SDK，本轮直接用官方 release 二进制）
- 酷狗 / 波点 / 网易云 / 酷我在线搜索与播放
- WebDAV 双向同步、播放页可视化特效、插件集市

> 后续桥接的正确注入点：岛仔 `src/smtc.rs` 的 `spawn_poller` 里 `netease/ bodian / kuwo` 的 native 来源链与 `choose_media` / `media_rank`，或复用 `src/plugin_notice.rs` 的 TCP + JSON 行协议。**不要另起线程直接写 `Shared`**，会被 poller 每轮 `*cur = np` 覆盖。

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

- 岛仔是独立进程，其媒体信息来自系统 SMTC 与自身音源；本轮 Z music 本地播放的曲目不会自动同步到岛体，这是下一轮桥接的目标。
- 官方 `daozai.exe` 已随仓库提交（`island/bin/Daozai-v0.6.72-windows-x64/`），但官方 zip 本体与下载缓存不入库；重新获取方式见 `island/README.md`。
- 音频解码依赖 rodio / symphonia，个别编码可能不支持。
- 岛仔原版设置保存在其自身目录 / `%APPDATA%\Daozai`，与 ZMusicRS 的设置相互独立。
