# 四份参考实现的调研与迁移结论

调研时间：2026-11-28。目标是给 Beans 桌面端补上「酷狗 / 波点为主、LX 音源兜底、lizi 播放特效」这三件事。
下面只记**实测过**或**从源码里读到**的东西，不写推测。

## 1. liziair（woshi32s/liziair）

仓库里有 `services/kugou-api` 与 `services/bodian-api` 两个**本地服务**，都是薄 HTTP 壳 + 上游协议库：

| 本地服务 | 上游包 | 许可 | 结论 |
|---|---|---|---|
| 酷狗 | `kugoumusicapi@1.6.0`（GitHub tarball，不在 npm） | MIT | 依赖 express/axios/crypto-js 共 121 个包，本机没有 npm，无法安装 |
| 波点 | `bodian-music-api@0.1.2`（Node ≥ 24） | AGPL-3.0 | 字节 guard 签名，不重写 |

**从它的 README 得到的关键事实（实测日期 2026-10-27）**

- 酷狗：`/search`、`/playlist/detail`、`/top/song`、`/login/qr/*` 匿名可用；
  **`/song/url` 匿名返回 `errcode 20028`「本次请求需要验证」**（腾讯天御风控）。
- 波点：`/search` 匿名可用；`/audio` 匿名只给 **30 秒试听**（`preview.endTime=29`）。
- 酷狗二维码状态码：`0` 过期 / `1` 等待 / `2` 待确认 / `4` 成功；设备 GUID 落盘，删了等于换设备。

**迁移做法**：不搬它的 npm 依赖，只搬**波点契约**。
`src/providers/bodian.js` 按它的路由（`/health` `/search` `/audio` `/lyrics`）实现客户端，
本机跑着这样的服务就能直连；没跑就标记「未连接」，播放自动落到酷狗 / 自定义音源。

## 2. EchoMusic（hoowhoami/EchoMusic）

Electron + Vue 的播放器，`server/` 是 git submodule（拿不到），所以音源实现无法直接读。
有价值的是 `src/main/audioSpectrum.ts`、`src/shared/audioSpectrum.ts`、`audioEffectFiles.ts` —— 它的可视化路线是
**主进程采集 → IPC 送频谱 → 渲染进程画**，对纯 Web 端不适用，但印证了一点：
频谱要用 `AnalyserNode` 的 `getByteFrequencyData`，并对低/中/高三段分别取均值，而不是整段平均。

**迁移做法**：`public/visualizer.js` 采用同样分段（bass 0~8%、mid 8~35%、treble 35~80%），
但直接在主渲染进程用 WebAudio 取，省掉 IPC。`dsp-provider-architecture.md` 里的「音效 provider 可插拔」思路
体现在 `VISUALIZER_MODES` 与 `setEffects()` 的接口设计上。

## 3. kgka_Music_hl（umr-xiaomai/kgka_Music_hl）

Flutter 酷狗客户端，298 个文件里只有 `kugou_comment_service.dart` 带 kugou 前缀，
它的 API 层在别处（多半也是走第三方包），**没有可直接移植的签名实现**。
可参考的是 `blurred_lyric_view.dart`（模糊歌词过渡）与 `audio_effects_sheet.dart`（音效面板交互）。

## 4. lxmusic-（guoyue2010/lxmusic-）

317 个文件，全是 **LX 音源脚本**的版本归档（`V260907/`、`V260817/` 等），单个脚本 60~150KB，
典型命名会标出各平台音质，例如
`lx-玉宁熙 【kg-flac24 ; kw-flac24 ; wy-master ; tx-master ; mg-failed】.js`
—— 说明这类脚本覆盖 酷狗(kg)/酷我(kw)/网易(wy)/QQ(tx)/咪咕(mg)，且咪咕常年失败。

**迁移做法**：不内置脚本（有版权与时效问题），而是**保证导入通道好用**：
设置页支持粘贴脚本 / 从链接导入、启停、测试、删除，运行时是 Node `vm` 沙箱 + `lx.request`。
脚本层的定位就是**兜底**：官方接口失败 → 跨平台同名 → 脚本。

## 5. 酷狗直连的实测结论（本轮自己验的）

不依赖任何 npm 包，以下通道可用：

| 能力 | 接口 | 结果 |
|---|---|---|
| 搜索 | `http://mobilecdn.kugou.com/api/v3/search/song` | ✅ 30 条，含 hash / 专辑 / 时长 / 专辑图 id |
| 榜单列表 | `.../api/v3/rank/list` | ✅ 56 个榜 |
| 榜单歌曲 | `.../api/v3/rank/song` | ✅ 100 首/榜，字段是 `authors[].author_name` + `filename` |
| 播放地址 | `http://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=` | ✅ 免费曲直接回 `sharefs.kugou.com` 直链；付费曲 `url` 为空、`pay_type=3` |
| 歌词 | `https://krcs.kugou.com/search` → `https://lyrics.kugou.com/download` | ✅ `fmt=lrc` 明文可解；`fmt=krc` 需 XOR(8 字节密钥)+zlib |
| `wwwapi.kugou.com/yy/index.php?r=play/getdata` | — | ❌ `err_code 30020` 风控 |

**结论**：酷狗可以做到「搜索 + 免费曲播放 + 歌词 + 榜单」全匿名可用；
付费曲靠跨源或音源补。这也是最终实现的边界，没有假装能播 VIP。

## 6. 波点的现实约束

`api.bodian.music.douyin.com`、`bodian.douyin.com`、`api.bodian.cn` 等候选域名在当前网络全部不可达，
无法实测协议。所以波点做成**可配置波点服务**：地址在设置里，默认为 `http://127.0.0.1:3213`。
接上就能用，接不上不影响主流程，UI 明确显示「未连接」。

## 7. 最终音源优先级

```
酷狗官方（免费曲直接可播）
  → 跨平台同名（酷我 320k → 网易云外链 → 波点）
    → 自定义 LX 音源脚本
```

每一层失败都会继续往下，`/api/stream` 通过 `X-Beans-Layer` / `X-Beans-Via` 告诉前端这一条是谁给的，
界面上能直接看出「由酷我接续」这种状态。
