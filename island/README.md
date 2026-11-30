# 岛仔原版灵动岛（v0.6.72）

Z music 的灵动岛 / 小窗口**不自研、不重写**，直接使用 [`Renly1994/xiaotang-daozai`](https://github.com/Renly1994/xiaotang-daozai) 的官方发布版。大面板（Rust + egui）只负责启动和关闭 `daozai.exe`；岛体形态、贴边吸附、悬停展开、图钉、拖动变形、托盘设置全部由岛仔自己管理。

## 目录

```
island/
├─ bin/
│  └─ Daozai-v0.6.72-windows-x64/
│     ├─ daozai.exe                  # 原版岛体可执行文件（38 MB）
│     ├─ daozai-codex-adapter.exe
│     ├─ LICENSE
│     └─ THIRD_PARTY_NOTICES.txt
├─ SHA256SUMS.txt                   # 官方校验值
└─ README.md
```

`bin/` 由官方便携包 `Daozai-v0.6.72-windows-x64.zip` 解压得到，未做任何修改，并已随仓库提交（含 `daozai.exe`、`daozai-codex-adapter.exe`、`LICENSE`、`THIRD_PARTY_NOTICES.txt`）。克隆仓库后无需额外下载即可运行。

> 官方 zip 本体与分块下载缓存不入库，见 `.gitignore`；如需重新获取或校验，按下面步骤操作。

## 重新获取便携包

```bash
curl -L --fail -o Daozai-v0.6.72-windows-x64.zip \
  https://github.com/Renly1994/xiaotang-daozai/releases/download/v0.6.72/Daozai-v0.6.72-windows-x64.zip
curl -L --fail -o SHA256SUMS.txt \
  https://github.com/Renly1994/xiaotang-daozai/releases/download/v0.6.72/SHA256SUMS.txt

# 官方 SHA256SUMS.txt 是 CRLF，先去掉回车再校验
tr -d '\r' < SHA256SUMS.txt > /tmp/sums.clean
sha256sum -c --ignore-missing /tmp/sums.clean

unzip -o Daozai-v0.6.72-windows-x64.zip -d bin
```

官方 zip 的校验值：

```
8257e926b8d825487b1dd4f65123317217b5d81924badfe6b68a50998c12a03b  Daozai-v0.6.72-windows-x64.zip
```

> 国内网络下 `github.com/releases/download` 常被中断，可改用
> `https://api.github.com/repos/Renly1994/xiaotang-daozai/releases/assets/807232900`
> 配合分块 `-r start-end` 并行下载，或使用可用的加速镜像；最终务必用 SHA256 校验。

## Z music 如何找到它

`rust/src/app.rs` 的 `IslandProcess::locate()` 按以下顺序查找：

1. 设置页填写的「可执行文件」路径
2. 环境变量 `ZMUSIC_DAOZAI_EXE`
3. 运行目录 / 上级目录下的 `island/bin/daozai.exe`，以及在 `island/bin` 内递归查找**精确文件名** `daozai.exe`
4. `%APPDATA%\Daozai\daozai.exe`

注意：官方便携包里还有 `daozai-codex-adapter.exe`，定位逻辑只认精确文件名，避免误启动适配器。

## 开关

- 设置页 →「灵动岛 · 岛仔原版」：自启开关、运行状态、立即启动 / 立即关闭
- 底栏「岛」按钮：一键开关
- 开关写入 `%APPDATA%\ZMusicRS\settings.json` 的 `island.enabled`
- 退出 Z music 时自动回收岛仔子进程

## 后续微调（本轮不做）

Z music 播放状态 → 岛仔 `smtc::Shared` 桥接、岛仔播放控制反控 Z music、主题 / 形态 / 大小联动。完整源码放在仓库的 `vendor/xiaotang-daozai/`，保持原样未改动，供后续在其基础上微调。
