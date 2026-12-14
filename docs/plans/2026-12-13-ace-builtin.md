# 内置 ACE Music V1 Flash（生成音乐第二引擎）

> 目标：把 ACE Music V1 Flash 从「用户自己有一台跑着 ACE 的机器」变成「游戏自己管」的本地生成引擎，
> 形态对齐现有的 Magenta RealTime 内嵌方案（`tools/mrt-desktop-embed/` + `src-tauri/src/lib.rs`）。
> 先长主题、后流式；一次完整生成 < 3 分钟，流式无上限。

前置成果已在 `feat/generated-bgm` 推送：ACE 客户端、bed 生产脚本、sidecar 的 `ace` 后端、游戏内两套包切换。

## 1. 三种形态

| 形态 | 前提 | 玩家装什么 | 体积 | 首启耗时 | 适合 |
| --- | --- | --- | --- | --- | --- |
| **A 局域网** | 局域网里有一台跑着 ACE 的机器（`local/lan-entry` 的 `lan-serve.py`：密码 cookie + TLS，23767） | 无 | 0 | 0 | 开发期最快验证 |
| **B 公网** | 一台公网主机跑 ACE（或它的 LAN 入口） | 无 | 0 | 0 | 给没有本地显卡的玩家一个远端补片通道 |
| **C 内置** | 游戏自己管 ACE 的安装/模型/服务 | 首次下载模型 | **13 GB 权重**（不进安装包） | 10–40 min 下载 + 模型加载 | 正式形态 |

三者共用同一条代码路径：游戏 → 我们的 sidecar（`--ace`）→ ACE 服务（`127.0.0.1:23765`）。
差别只在 `ACE_URL` / 密码 / 证书怎么来，以及谁来把服务拉起来。

## 2. 内置方案（C）设计

### 2.1 进程拓扑

```
Tauri shell (src-tauri/src/lib.rs)
  ├─ starts  sidecar (tools/mrt-music-server, --ace)   127.0.0.1:8787   ← 游戏的 HTTP 契约不变
  ├─ starts  acemusic service                         127.0.0.1:23765  ← 模型常驻
  │    └─ python workers (lm / dit / decoder)          权重 13 GB
  └─ sets   localStorage.abyssfire_music_server = http://127.0.0.1:8787
            localStorage.abyssfire_bgm_pack = ace      ← 游戏内选 ACE 包
```

ACE 服务只听 127.0.0.1（端口被占时顺延到 23784，用 `acemusic ps` 查当前地址），
内置形态因此天然不开放网络端口。

### 2.2 谁来管模型：调 `acemusic` CLI，不自己实现

ACE 仓库的 CLI 已经把这件事做完（`acemusic download` / `service start` / `service stop` / `ps` / `hardware`），
它的桌面端（Tauri 2 + 同一套 Rust 服务）也已经跑通了「首启向导 → 装 uv/Python → 下模型 → 起服务」。
所以我们的工作不是重写安装器，而是**编排**它：

| 步骤 | 动作 | 谁来做 |
| --- | --- | --- |
| 1 | 探测硬件（显卡/显存/内存）与可用后端 | `acemusic hardware` |
| 2 | 选精度/流式或分阶段（8 GB 卡的 `--staged`、10 GB 卡的 `ACEMUSIC_LOW_VRAM=1`） | 我们出 UI，`acemusic` 执行 |
| 3 | 下载权重到模型目录（HF / ModelScope，可续传，显示体积） | `acemusic download` |
| 4 | 起服务并等 `/api/info` 的 `readiness=ready` | `acemusic service start` |
| 5 | 记下实际地址，起我们的 sidecar（`ACE_URL=http://127.0.0.1:<port>`） | 我们的 shell |

### 2.3 装什么 / 不装什么

| 组件 | 决定 | 理由 |
| --- | --- | --- |
| `acemusic` 可执行文件（Rust） | **打包进安装包** | 代码 Apache-2.0，可再分发；二进制约几十 MB |
| Python 环境（uv + 托管 Python 3.13 + torch/vLLM） | **首启由 uv 装**（官方同款） | CUDA/vLLM wheel 与显卡强绑定，静态打包不可行 |
| 权重（lm / dit / decoder / drafter） | **首启下载，不打包** | 13 GB；Community License 再分发要附协议与 NOTICE |
| 我们的 sidecar | 打包（同 MRT） | 纯 Node，很小 |

### 2.4 降级链（任何一步失败都不影响游戏）

```
内置 ACE 服务就绪 ──▶ ACE 包 + 实时补片
        │ 失败
        ├──▶ 局域网 ACE（玩家填地址+密码）
        ├──▶ 公网 ACE（玩家填地址）
        ├──▶ 随包 ACE/MRT bed（离线，永远可用）
        └──▶ 程序化配乐（ScorePlayer，永远可用）
```

## 3. 许可合规（必须做，否则不能发）

依据：ACE Music v1 Flash Community License Agreement（TimeDomain, Inc.）；仓库代码另按 Apache-2.0。

| 条款 | 对我们的要求 | 落地 |
| --- | --- | --- |
| §3 署名 | 任何给他人使用的产品，必须在**用户创建/播放音乐的界面**和**关于/版权页**显示「ACE Music」并链接 `https://acemusic.ai`（可点击、不小于次要文字） | ① 音频设置面板的 ACE 选项旁；② 菜单「制作名单」加一条 ACE Music 归属 |
| §3 再分发 | 若再分发权重：附协议、标注改动、放 NOTICE 文件 | 我们**不再分发权重**（首启下载），不触发 |
| §4.2 收入门槛 | 年收入超过 50 万美元须 30 天内书面告知，之后需单独书面许可 | 记录在案 |
| §4.3 服务 | 把模型做成「以生成为主」的服务需单独许可；**游戏属于豁免情形** | 不提供面向第三方的音乐生成 API；sidecar 只服务本机 |
| §5 AUP | 不得违法、冒充真人歌手/艺人等 | 我们的 caption 是器乐场景描述；文案审核 |
| §5.3 | 不得用输出训练其他模型 | 我们只用输出做配乐 |

另：ACE 的豁免取决于**产品主用途**，所以不要把 ACE 做成对外的作曲功能。

## 4. 里程碑

| 里程碑 | 内容 | 验收 |
| --- | --- | --- |
| **M0 局域网跑通**（形态 A） | 用局域网那台 ACE + `lan-serve.py`，Windows 侧 `ACE_URL=https://<host>:23767 ACE_PASSWORD=… ACE_INSECURE=1` 跑 `npm run music:beds:ace` | ✅ 已用本机的 ACE 服务产出 14 条真实 ACE bed（60 s、按小节对齐），manifest 的 bpm 与场景一致 |
| **M1 公网跑通**（形态 B） | 公网主机跑 ACE 或 LAN 入口（真证书），sidecar 指向它 | 远程补片成功、预算内返回、缓存命中 |
| **M2 流式接入** | sidecar 加 PCM 代理（`/api/sessions/{id}/pcm`）→ `AudioLoader` 可续写缓冲 → `MusicEngine` 流式层 | 生成中就能听到（ACE 在 GPU 上比播放更快），**流式不套 3 分钟预算** |
| **M3 内置编排** | `tools/ace-desktop-embed/`（打包/自检脚本）+ `tools/ace-music-beds/aceService.mjs`（编排官方 CLI）+ `src-tauri/src/lib.rs` 拉起 ACE 服务与 sidecar + 音频设置里的「本地 ACE 服务」一行 | 全新 Windows 机器：装 → 下模型 → 起服务 → 游戏内切到 ACE 并出声 |
| **M4 发行** | 真实 ACE bed 随包、归属文案到位、许可文件入库 | 随包 bed ✅（`public/assets/audio/bgm_gen_ace/` + CREDITS.md）、归属文案 ✅（音频面板 + 制作名单）、`npm test` / `smoke:dist` 全绿 |

M2 之后，「一次完整生成 < 3 分钟」这条约束只作用于**补片**（要整段文件、缓存、按预算截断）；
**流式没有上限**，这是流式相对完整生成的根本优势。

## 5. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 权重 13 GB，首启下载失败/中断 | 玩家卡在安装向导 | 可续传、显示进度、可跳过（回落到随包 bed）、不阻塞游戏 |
| Windows + AMD 显卡 | 官方 setup 直接拒绝（无 Windows vLLM） | 提示手工准备环境或用 `--backend cpp`；游戏侧照常降级 |
| 显存不足（8 GB 卡） | 服务起不来 | `--staged` / `ACEMUSIC_LOW_VRAM=1`；向导里预选 |
| 服务端口被占 | sidecar 连不上 | 用 `acemusic ps` 取实际端口，不要写死 23765 |
| 许可合规（署名） | 不能发行 | 归属文案纳入 M4 的验收清单 |
| 模型更新（协议可改） | 需要跟进 | 锁版本：记录模型版本与协议版本，升级走一次审查 |
| 外网暴露 ACE 服务 | 被滥用 | 内置形态不开放端口；公网形态必须走 LAN 入口（密码 + TLS） |

## 6. 测试矩阵

| | CPU | NVIDIA (Windows) | Apple silicon | 局域网 | 公网 |
| --- | --- | --- | --- | --- | --- |
| 完整生成（< 3 min 预算） | 目标 | ✅ | ✅ | ✅ | ✅ |
| 流式（无上限） | 目标 | ✅ | ✅ | ✅ | ✅ |
| 随包 bed 离线播放 | ✅（不依赖） | ✅ | ✅ | — | — |
| 断网 / 服务挂掉 | ✅ 回落 | ✅ | ✅ | ✅ | ✅ |

每格都要跑：explore/combat × 7 场景 = 14 条 bed、manifest 拍对齐、`AceBeds.test.ts`、`smoke:dist`。

## 7. 立刻可做

```bash
# M0：局域网（需要 <host> 与本地密码）
npm run music:beds:ace -- --url https://<host>:23767 --password <密码> --insecure
```

连通性自检（cookie token 由密码派生，见 aceClient.mjs 的 lanCookieToken）：

```bash
curl -k -H 'cookie: acemusic_lan=<token>' https://<host>:23767/api/info
```

M3 的代码部分（`tools/ace-desktop-embed/` 脚本 + Tauri 编排）不依赖真实模型，
可以先用 `tools/ace-music-beds/mock_ace_service.mjs` 做端到端联调，等 M0/M1 的真实服务就位再换过去。

## 8. 进度（M3 已落地）

| 组件 | 文件 | 状态 |
| --- | --- | --- |
| 服务编排 | `tools/ace-music-beds/aceService.mjs` | ✅ 找程序 / 探状态 / 起停 / 探硬件 / 下权重 |
| sidecar 端点 | `tools/mrt-music-server/server.mjs` | ✅ `/ace/{status,hardware,start,stop,download}` |
| 游戏侧客户端 | `src/systems/audio/aceService.ts` | ✅ 状态解析 + 调用 |
| 音频面板 | `src/scenes/UIScene.ts` | ✅ 「本地 ACE 服务」一行 + 启动/停止/权重 |
| Tauri 编排 | `src-tauri/src/lib.rs` | ✅ 起 Node sidecar、注入 localStorage、退出时释放服务 |
| 打包 | `tools/ace-desktop-embed/package.mjs` | ✅ 从本地分支 `cargo build --release` 后暂存 Node+sidecar+程序，带自检 |
| 测试 | `src/__tests__/AceService.test.ts` | ✅ 编排 + 端点 + 客户端（用替身程序，不需要模型） |

**还没做的**：

1. **权重下载的进度**：面板现在只显示「下载中」，
   没有百分比（`acemusic download` 的进度要靠解析它的输出）。
2. **流式（M2）**：PCM 代理还没接进 `AudioLoader`。

### 8.1 真机（2026-12-13）

本机就是开发机，所以整条链路能在这里真跑一遍：

| 步骤 | 结果 |
| --- | --- |
| 编译程序 | `cargo build --release --locked` → `acemusic.exe`（9.8 MB，Apache-2.0），已打进 `.pkg/acemusic/` |
| 硬件 | `acemusic hardware` 认出 RTX 4060 Laptop 8 GB，给出 fp8 + 低显存 + 分词表切分的推荐配置 |
| 权重 | `acemusic download --models <仓库>/models` → 8.7 GB（dit 5.6 G + lm-fp8 2.4 G + decoder 690 M） |
| 运行时 | `acemusic service start` 自己装 Python 3.13 + torch/vLLM 到 `%LOCALAPPDATA%\acemusic\runtime\` |
| 音乐包 | `npm run music:beds:ace -- --url http://127.0.0.1:23765` → 14 条 60 s bed |

**下载的坑**（都会让下载看起来「卡在 0%」）：

- Windows 上 `acemusic download` 读**系统代理**；HF 的 302 会跳到
  `cas-bridge.xethub.hf.co`，那个主机也走代理 → 实测 14 KB/s（直连 12 MB/s）。
  用 `NO_PROXY` 放行 HF 域名可解决，但 **ModelScope 源更快**（实测 25–35 MB/s）。
- 反过来，**运行时安装（uv / PyPI）必须走代理**：直连 29 KB/s，代理 3.3 MB/s。
  所以「下权重用 ModelScope + 装运行时用默认代理」是最快的组合。
