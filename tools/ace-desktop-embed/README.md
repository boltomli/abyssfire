# 内置 ACE 形态打包（built-in ACE form）

把 **ACE Music V1 Flash** 服务变成游戏自己管理的本地引擎，形态对齐既有的
Magenta RealTime 内嵌方案（`tools/mrt-desktop-embed/` + `src-tauri/src/lib.rs`）。
详见 `docs/plans/2026-12-13-ace-builtin.md`（里程碑 M3）。

> 构建产物**不入库**：本目录的 `.pkg/` 已被 `.gitignore` 忽略。

## 打包什么

| 目录 | 内容 | 体积 |
| --- | --- | --- |
| `.pkg/node/` | 一份 Node 运行时（打包脚本自己用的那个 node） | ~85 MB |
| `.pkg/music-server/` | 我们的 sidecar（`server.mjs`），它驱动 ACE 服务 | < 1 MB |
| `.pkg/ace-music-beds/` | sidecar 依赖的模块（`aceClient.mjs` / `aceService.mjs`） | < 1 MB |
| `.pkg/acemusic/` | `acemusic` 程序（**可选**，本机没有就跳过） | 几十 MB |

**权重（13 GB）不进包**：`acemusic download` 在首启时自己拉，
下载进度可以在游戏内的「音频设置 → 本地 ACE 服务 → 权重」里看到。

## 用法

```bash
# 从本地 ACE 仓库直接编译并打包（程序本体进安装包）
npm run music:pkg:ace -- --acemusic-src D:/exp/ACE-Music-V1-Flash

# 或用本机已装好的程序
npm run music:pkg:ace

npm run tauri build -- --config src-tauri/tauri.ace.conf.json
```

`--acemusic-src` 会在那个仓库里跑 `cargo build --release --locked`（Rust CLI 是 Apache-2.0，
可再分发），把 `target/release/acemusic.exe` 打进 `.pkg/acemusic/`，并附上它的 LICENSE。
程序自带 Python 源码与 `uv.lock`，所以**不需要**把 Python 一起打包。

自检会用 `src/__tests__/fixtures/fake-acemusic.mjs` 这个替身程序（真程序要 13 GB 模型），
把打包出来的 sidecar 跑一遍：找到程序 → 起服务 → 服务就绪 → 停服务。

## 网络：代理会拖垮下载

`acemusic download` 在 Windows 上会读**系统代理**（`HKCU\...\Internet Settings`）。
如果这台机器的代理对大文件很慢（实测 14 KB/s，直连 12 MB/s），下载会像卡死一样停在 0%——
因为 302 之后的 CDN 主机（`cas-bridge.xethub.hf.co`）也走代理。

绕过办法（只对 HF 相关域名直连，其余仍走代理）：

```powershell
$env:HTTPS_PROXY='http://127.0.0.1:7890'
$env:NO_PROXY='hf-mirror.com,huggingface.co,cas-bridge.xethub.hf.co,xethub.hf.co,cdn-lfs.hf.co'
```

（`HF_ENDPOINT=https://hf-mirror.com` 时 hf-mirror 本身直连即可。）

## 装什么 / 不装什么

| 组件 | 决定 | 理由 |
| --- | --- | --- |
| `acemusic` 可执行文件（Rust） | 打包进安装包（如果本机有） | 代码 Apache-2.0，可再分发 |
| Python 环境（uv + 托管 Python 3.13 + torch/vLLM） | 首启由 uv 装（官方同款） | CUDA/vLLM wheel 与显卡强绑定，静态打包不可行 |
| 权重（lm / dit / decoder / drafter） | 首启下载，不打包 | 13 GB；Community License 再分发要附协议与 NOTICE |
| 我们的 sidecar | 打包（同 MRT） | 纯 Node，很小 |

## 运行时拓扑

```
Tauri shell (src-tauri/src/lib.rs)
  ├─ starts sidecar (node server.mjs --ace)   127.0.0.1:8787   ← 游戏的 HTTP 契约不变
  ├─ sidecar starts acemusic service           127.0.0.1:23765  ← 模型常驻
  ├─ sidecar 的 /ace/* 端点负责启停与下载权重
  ├─ sets localStorage.abyssfire_music_server = http://127.0.0.1:8787
  │        localStorage.abyssfire_bgm_pack    = ace
  └─ on exit: POST /ace/stop → 再杀 sidecar（模型随即释放）
```

ACE 服务只听 127.0.0.1（端口被占时顺延到 23784，用 `acemusic ps` 取实际地址），
内置形态因此天然不开放网络端口。

## 降级链

```
内置 ACE 服务就绪 ──▶ ACE 包 + 实时补片
        │ 失败
        ├──▶ 局域网 ACE（玩家填地址+密码）
        ├──▶ 公网 ACE（玩家填地址）
        ├──▶ 随包 ACE/MRT bed（离线，永远可用）
        └──▶ 程序化配乐（永远可用）
```
