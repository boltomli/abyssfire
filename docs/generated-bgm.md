# 实时生成配乐（demo）

> 基于 [mrt-toolkit](https://github.com/boltomli/mrt-toolkit)（Magenta RealTime 2 · `mrt2_small` 230M · JAX CPU）的**本地生成背景音乐**演示。
> 设计依据：[design.md](https://github.com/boltomli/mrt-toolkit/blob/main/docs/design.md)（形态 A + D），落地形态见下方「为什么不是真·实时」。

## 1. 玩家看到什么

- 背景音乐默认播放**随包发行的生成片段**（第 5 节：14 条按拍对齐的 Ogg/Opus bed，场景主题 × explore/combat 各一条），
  没有对应 bed 的场景才回落到 CC0 内容包 / 程序化配乐（`ScorePlayer` + `Composer`）。不联网、不需要服务。
- **生成引擎可切换**：音频设置（O 键）里可以选「随包片段」或「ACE Music」（第 11 节，ACE Music V1 Flash）。
  两套片段各有自己的键空间（`bgm_gen_*` / `bgm_gen_ace_*`），随时切换、互不干扰；
  也可以用 `?bgm=ace` 直接指定。
- 启动本地配乐服务并用 `?mrt` 打开后，游戏每次**切场景 / 进入战斗**都会请求一段对应氛围的生成片段；
  片段就绪后在下一次crossfade 里无缝接管（1 s 淡入淡出）。**不带 `?mrt` 时完全不联网**（也不探 127.0.0.1），播放的是随包 bed。
- 只要**当前正在播放的一层音乐来自生成器**，左上角会出现角标：

  | 角标 | 含义 |
  | --- | --- |
  | 亮色 `♪ 生成音乐`（呼吸闪烁） | 你听到的这一层就是本地生成的片段 |
  | 暗色 `♪ 配乐生成中…` | 刚进入新状态，服务还在合成；此时仍由程序化配乐顶着 |
  | 无 | 程序化配乐 / 预生成内容包 / 服务未启动 |

- 点角标可展开 `backend + prompt`，方便调词库时对照「听到的音乐 ↔ 发出的描述」。

## 2. 为什么不是「真·实时」

[design.md](https://github.com/boltomli/mrt-toolkit/blob/main/docs/design.md) §8 实测：CPU 上 RTF ≈ 6.5（1 s 音频 ≈ 6.5 s 算力），
Windows 上没有可用的 GPU/JAX 实时后端。所以集成形态是设计文档里的 **A（兜底）+ D（后台接管）**：

```
玩家状态变化 ──0 ms──▶ 程序化配乐继续播（永不静音）
                      └─ 后台请求生成 ──约 2 分钟（20 s 片段）──▶ 小节/淡化边界接管
```

秒级事件（死亡、Boss 出场、拾取）仍走即时合成音效，不经过生成器。

## 3. 链路

```
ZoneScene ─ZONE_ENTERED / COMBAT_STATE_CHANGED─▶ AudioManager
                                                   │  desiredZone + desiredState
                                                   ▼
                                        GenerativeMusicBridge
                                   (prompt 组装 · 探活 · 排队 · 轮询 · 解码)
                                                   │ HTTP
                                                   ▼
                                  tools/mrt-music-server (sidecar 进程)
                                     ├─ demo 后端：本地确定性合成（秒级）
                                     └─ mrt  后端：mrt_worker.py（模型常驻）
                                                   │ wav
                                                   ▼
                        AudioLoader('bgm_gen_{theme}_{state}')
                                                   │
                     MusicEngine 层选择：生成 ▶ 内容包 ▶ 程序化
                                                   │
                                       MUSIC_SOURCE 事件 ▶ 角标
```

关键点：

- **优先级**：`bgm_gen_{theme}_{state}` > `bgm_{theme}_{state}`（内容包 mp3）> 程序化配乐；
  迷宫楼层（`dungeon_floor_*`）与深渊裂谷共用主题，因此共用生成片段（`musicThemeId`）。
- **绝不阻塞**：探活/请求/轮询全在 Promise 里，任何一步失败都只是保持程序化配乐；`whenSettled()` 只给测试和优雅退出用。
- **去重/取代**：同一 prompt 签名的并发请求合并；切到新状态时旧任务被放弃，服务端队列上限 2（当前 + 预测）。
- **缓存**：服务端按 `sha1(backend|model|duration|prompt)` 缓存 wav；回到同一场景状态 0 成本。浏览器侧保留当前主题的三份 take。

## 4. 状态 → prompt

`src/systems/audio/MusicPromptComposer.ts`（纯函数，含单测）：

| 维度 | 例子 |
| --- | --- |
| 场景（主题） | `emerald_plains` → `warm pastoral fantasy, gentle strings, soft flute and harp`；`ember_tower`（余烬之塔）→ `cozy hearthside homestead, warm acoustic guitar, soft humming pad` |
| 阶段（MusicState） | `explore` → `exploration, no drums, spacious arrangement`；`combat` → `driving percussion, tense strings, battle music` |
| 进度（0..1 三分法） | `understated opening` / `building middle section` / `climactic final section` |
| 威胁 | 战斗时追加 `dark brooding undertone` |

`victory` 永远不生成（预置 stinger）；连续量（强度、音量）**不进 prompt**，留在 Web Audio 侧。

### 场景表（每个场景都有可用标签）

`src/systems/audio/musicScenes.ts` 是唯一来源：场景 id → 主题，主题同时拥有程序化配乐、内容包键、
生成片段键和生成标签。当前覆盖：

| 场景 | 主题 | 生成标签 |
| --- | --- | --- |
| `menu` | menu | wistful solo piano, slow and quiet |
| `emerald_plains` | emerald_plains | warm pastoral fantasy, gentle strings, soft flute and harp |
| `twilight_forest` | twilight_forest | calm ambient forest, sparse piano, mysterious night air |
| `anvil_mountains` | anvil_mountains | epic dwarven forge, low brass, hammered anvil percussion |
| `scorching_desert` | scorching_desert | exotic desert caravan, plucked oud, phrygian melodic line |
| `abyss_rift` | abyss_rift | dark brooding abyss, dissonant strings, distant choir |
| `ember_tower`（余烬之塔/homestead） | ember_tower | cozy hearthside homestead, warm acoustic guitar, soft humming pad |
| `dungeon_floor_N`（深渊迷宫各层） | abyss_rift | 同上（前缀规则） |

`MusicSceneLabels.test.ts` 遍历 `AllMaps` + `menu` + 迷宫层 + 点唱机曲目，断言每个场景都能解析出
主题、配乐和标签，且 `ZONE_THEMES` / `ZONE_SCORES` / `ZONE_PROMPT_STYLES` 三张表键完全一致——
新加场景不写标签会直接测试失败。

## 5. 预生成的床（默认就播这套）

`npm run music:beds` 用同一个 ONNX pipeline 为**每个场景 × explore/combat** 预生成一条片段，
按拍对齐、存成 Ogg(Opus)，放在 `public/assets/audio/bgm_gen/`：

| 项 | 值 |
| --- | --- |
| 片段数 | 14（7 个场景主题 × explore/combat；victory 仍是程序化 stinger） |
| 单条长度 | 整小节对齐，≈58–62 s（如 `emerald_plains` 21 小节 @84 BPM = 60.007 s） |
| 格式 | Ogg Opus 112 kbps / 48 kHz 立体声，单条 0.8–1.1 MB，整包 **13 MB** |
| 附带 | `manifest.json`：`bpm` / `beatsPerBar` / `bars` / `loopStart` / `loopEnd` / `decodedSamples` / `prompt` |
| 生成成本 | 单条约 40 s CPU（核心 7.5 s × 8 次变奏），整包 ≈10 min |

**启动即用**：`vite.config.ts` 把 manifest 注入为 `__BGM_GEN_BEDS__`；进入某个场景时
`AudioManager` 把它解码进 `bgm_gen_{theme}_{state}`——和本地实时生成用的是同一批键，
所以默认播放的就是这套床，不需要 `?mrt`、不需要服务、不联网，角标如实显示「生成音乐」。
如果本地 sidecar 出了更新鲜的片段，直接覆盖同一个键并在 1 s 淡化里接管。

**按拍循环 + 处理**：`MusicEngine._buildGeneratedBed` 用 manifest 的 `loopStart/loopEnd` 设
`AudioBufferSourceNode.loopStart/loopEnd`（跳过 Opus 编码器 padding，接缝落在小节线上），
再叠一层缓慢呼吸的低通（约 1.5 个循环周期开合）和一层延迟半个循环、±0.3% 失谐、420 Hz 高通的副本，
让 60 s 的床在长时间会话里持续变化而不是冻住的循环。

`BgmBeds.test.ts` 校验：每个场景主题的 explore/combat 都有片段、`bpm`/`beatsPerBar` 与
`ZONE_SCORES` 一致、`loopEnd` 是整数小节（误差 < 0.1% 小节）、不超过解码长度、文件确实存在；
`npm run smoke:dist` 还会在无头浏览器里断言「默认加载 bed」并真实解码成 48 kHz 立体声 60 s。

@@SPLIT@@

```bash
# 1) 只验证链路：demo 后端（无模型、秒级出片）
npm run music-server

# 2) 真实生成：mrt 后端（需要 mrt-toolkit 的 venv，模型常驻，一次装 15 s）
#    git clone https://github.com/boltomli/mrt-toolkit  &&  MRT_TOOLKIT=<clone> npm run music-server:mrt
npm run music-server:mrt

# 3) 打开游戏（生成是显式开启的；不带参数播第 5 节的随包 bed，不联网）
npm run dev
#   http://localhost:5173/abyssfire/?mrt                → 用本机 127.0.0.1:8787
#   http://localhost:5173/abyssfire/?mrt=http://192.168.1.9:8787
#   http://localhost:5173/abyssfire/                    → 不提生成，播随包 bed
#   ?mrt=off                                            → 显式关掉（存在 localStorage 时也用它覆盖）
```

**发行默认不联网**：`dist/` 里的游戏不会主动去探 `127.0.0.1`，没有 `?mrt`（也没有
localStorage `abyssfire_music_server`）就完全不发请求、不产生控制台报错——此时播放的是
第 5 节那套**随包发行的生成片段**（没有对应 bed 的场景才回落到 CC0 内容包 / 程序化配乐）。
启用后的地址会被记住（localStorage），存 `off` 即恢复关闭。
服务端细节见 `tools/mrt-music-server/README.md`；打开 `http://127.0.0.1:8787/` 有独立的 prompt → wav 试听页。

> 局域网 Mac（能真流式）时把 `?mrt=` 指向那台机器即可，游戏侧无需改动；
> 浏览器对 `https` 页面访问 `http://127.0.0.1` 会走 Private Network Access 预检，
> sidecar 已回 `Access-Control-Allow-Private-Network: true`。

## 7. 文件

| 文件 | 作用 |
| --- | --- |
| `src/systems/audio/MusicPromptComposer.ts` | 状态 → 英文 prompt / 时长 / 签名（纯函数） |
| `src/systems/audio/generatedMusic.ts` | 缓存键、服务地址解析、`?mrt=` 覆盖、层优先级（纯函数） |
| `src/systems/audio/GenerativeMusicBridge.ts` | sidecar 客户端：探活、排队、轮询、解码、失败降级 |
| `src/systems/audio/musicSourcePayload.ts` | 引擎层 + 生成状态 → `MUSIC_SOURCE` 事件负载（纯函数） |
| `src/systems/audio/MusicEngine.ts` | 新增生成层优先与 `getSource()` / `getThemeId()` |
| `src/systems/audio/AudioManager.ts` | 桥接、保留生成片段、发 `MUSIC_SOURCE` |
| `src/ui/generatedMusicHud.ts` | 角标显示规则（纯函数） |
| `src/ui/GeneratedMusicBadge.ts` | 角标控件（呼吸点、点开展开 prompt） |
| `src/scenes/UIScene.ts` | 创建角标 + 订阅事件 + 语言切换重绘 |
| `tools/mrt-music-server/server.mjs` | sidecar：HTTP 契约、队列/缓存、demo 合成后端、MRT 常驻工作进程 |
| `tools/mrt-music-server/mrt_worker.py` | 常驻模型 worker（stdin/stdout JSONL） |
| `src/__tests__/GeneratedMusic.test.ts` | prompt/键/地址解析/层优先级/桥接/角标规则 |
| `src/systems/audio/musicScenes.ts` | 场景 → 主题 → 标签的唯一注册表 |
| `src/systems/audio/bgmBeds.ts` | 预生成 bed 的 manifest 类型与拍/循环元数据校验 |
| `src/data/musicJukebox.ts` | 点唱机曲目（纯数据，可被测试遍历） |
| `public/assets/audio/bgm_gen/` | **14 条预生成 bed（Ogg/Opus）+ manifest.json + CREDITS.md** |
| `tools/mrt-desktop-embed/prepare_beds.py` | 生产这套 bed（`npm run music:beds`） |
| `tools/ace-music-beds/` | ACE Music V1 Flash 的客户端、主题表与 bed 生产脚本（第 11 节） |
| `src/systems/audio/bedPacks.ts` | 两套生成片段包（`mrt` / `ace`）的注册表与选择规则 |
| `src/__tests__/BgmBeds.test.ts` | bed 覆盖/拍对齐/文件存在性校验 |
| `src/__tests__/AudioManagerGenerativeWiring.test.ts` | `?mrt` → 桥接地址（含默认关闭） |
| `tools/smoke-dist.mjs` | 发行包冒烟：真 sidecar + 无头浏览器跑 `dist/` |

## 8. 验收清单（demo 标准）

- [x] 发行默认：不带 `?mrt` 时零请求、零控制台报错，播放的是随包 bed（`GeneratedMusic.test.ts` 直接断言 `server = null / state = off`，`BgmBeds.test.ts` + `smoke:dist` 断言 bed 真实解码）。
- [x] `?mrt=off` 或在播放中强杀服务：现有片段播完即回落到程序化配乐，无异常、无静音。
- [x] `npm run music-server` + 进场景：几秒内角标亮起，solo/战斗切换有淡化过渡。
- [x] 回到同一场景状态：走缓存，无重复生成。
- [x] `npx tsc --noEmit` / `npm test` / `npm run build` 全绿。

### 发行包冒烟（已跑通）

```bash
npm run build
npm run smoke:dist      # 需要 Chromium/Edge，路径用 CHROME=... 覆盖
```

它做的事：用静态服务器托管 `dist/`、启动真实的 sidecar（demo 后台）、用无头 Chromium 跑两遍并断言：

| 检查 | 结果 |
| --- | --- |
| 发行包能正常启动（主 chunk 加载、无异常） | ✅ |
| 不带 `?mrt`：**零**请求到 `127.0.0.1:8787`，零控制台报错 | ✅ |
| `?mrt`：探活 → `POST /generate`（含 CORS 预检 204）→ 轮询 job → 拉取 wav 200 | ✅ |
| 拉到的 wav 能被浏览器真实解码：48 kHz / 立体声 / 20 s | ✅（证明 demo 合成输出是合法 PCM） |
| 带 `?mrt` 全程无控制台报错 | ✅ |

## 9. 桌面内嵌（Tauri）：已实现并跑通

> 详细数据与复现步骤：`tools/mrt-desktop-embed/README.md`（该目录只有测试工具，模型与 venv 都在 .gitignore 里）

用社区 ONNX 导出（`blanchon/magenta-realtime-2-onnx`，权重 CC-BY-4.0，源自 `google/magenta-realtime-2`）在本机实测：

| 变体 | 权重 | 每 40 ms 帧 | RTF（LLM） | 与 fp32 的码一致性 |
| --- | --- | --- | --- | --- |
| fp32 / CPU 4 线程 | 879 MB | 174 ms | 4.35 | 基准 |
| fp16 / CPU 4 线程 | **538 MB** | 176 ms | 4.40 | **100%** |
| int8 动态量化 / CPU | 323 MB | 237 ms | 5.92 | **0.3%（不可用）** |
| DirectML（本机 RTX 4060） | — | 段错误 | — | — |

SpectroStream 解码 RTF 0.9–1.5；全部图加载后工作集 ≈ 1.1 GB。

结论：

- **fp16 可以量化，int8 不行。** int8 从同一 cache 状态出发只有 0.3% 的码与 fp32 相同——自回归轨迹立刻发散，等于换了个模型。与 Core ML 移植的经验一致。
- **CPU 就够用。** 20 s 片段 ≈ 2 分钟，正好落在「程序化配乐继续播、生成片段到位后淡化接管」的设计里，不要求 GPU、不要求驱动。
- **GPU 暂不承诺。** ORT-DirectML 1.24.4 在本机加载后首次 run 段错误（fp32/fp16 都一样，小图 encoder 反而正常），后续可试 CUDA EP。
- **可发行载荷 ≈ 0.7 GB**：fp16 LLM 538 MB + 解码器 152 MB + 预计算 style tokens（<10 KB，省掉 550 MB 的 MusicCoCa——本作 prompt 词表是固定的，见 `MusicPromptComposer.ts`）。

**新片段还没出时不会掉回程序化配乐**：`MusicEngine` 会继续循环同主题已有的生成片段，并做「叠加运算」——
主层缓慢开合的滤波呼吸（约 3 个循环周期），外加一层延迟半个 buffer、轻微失谐、高通后的副本，
让每次循环都在重新和声，而不是一段冻住的 loop；新片段落地后仍走 1 s 淡化接管。

落地形态（已实现，见 `tools/mrt-desktop-embed/`）：PyInstaller 打的 **ONNX Runtime sidecar** + fp16 权重 + 预计算 style tokens，
HTTP 契约与 `tools/mrt-music-server` 完全一致，因此**游戏代码零改动**（网页版继续 `?mrt=` opt-in，桌面壳用 localStorage 指向 127.0.0.1）。

| 项目 | 实测 |
| --- | --- |
| 打包目录（exe + `_internal` + 权重 + style tokens） | **813 MB**（其中 exe/运行时 ~120 MB） |
| 模型加载（首次请求，之后常驻） | ~4 s |
| 工作集 | ~1.1 GB |
| 20 s 片段：核心 5.1 s × 4 次变奏 | **32 s 墙钟，等效 RTF 1.6**（直接生成 20 s 需 ~100 s） |
| 发行包冒烟（真 `dist/` + 无头 Chromium + 该 sidecar） | 8 项全绿，含浏览器真实解码 48 kHz 立体声 |

**"短核心 + 乐理变奏"填充**（`musical_extend.py`）：CPU 生成不够实时，所以模型只跑几小节（4.8 s ≈ 4 小节 @100 BPM），
再由 DSP 把它铺满目标时长：
- 尾巴等功率交叉淡入到头部 → 接缝无爆音（`test_extend.py` 用归一化样本跳变校验，实测 0.08× 平均差分）；
- 每次重复做**不会跑调、不会脱拍**的编曲变化：频谱倾斜（变亮/收一点）、中侧加宽、短延迟合唱、±2 dB 电平，
  外加整段的缓慢强度弧线；
- 成品再对头尾做一次交叉淡入（游戏是循环播放该 buffer）；
- 同一 prompt + seed 结果可复现，缓存命中即零成本。

量化结论不变：**fp16 可发，int8 不可发**（0.3% 码一致）；GPU 仍未承诺（ORT-DirectML 在本机段错误），CPU 已够用。

## 10. 对上游 [mrt-toolkit](https://github.com/boltomli/mrt-toolkit) 的反馈

实际接入时踩到的点（按价值排序，尚未改动上游）：

1. **缺少「运行期」接口**：`mcp/server.py` 只有面向人和 LLM 的 stdio MCP 工具，没有游戏 sidecar 需要的
   `health / enqueue / job / fetch-clip` 形态。建议上游补一个 `mrt_serve.py`（HTTP + 常驻模型 + 任务队列），
   本文的 `tools/mrt-music-server` 就是在它缺失时的最小替代。
2. **模型常驻缺失，每次调用都重新付费**：`_generate()` 每个 MCP 进程加载一次模型（15 s）+ 首次 JIT；
   而 sidecar 需要「一次加载、多次出片」。建议 MCP 增加一个常驻 worker 模式（本文的 `mrt_worker.py` 即此）。
3. **`RTF` 只有 `mrt2_small`**：`RTF = {"mrt2_small": 6.5}`，`mrt2_base` 的 `mrt_estimate` 返回 null，
   但 design.md §5 又要求「预生成用 base」。建议补 base 实测值，或在 `mrt_estimate` 里明确提示「未标定」。
4. **SKILL.md 缺运行时集成指引**：文档只到「生成 wav 文件」，没有「游戏怎么消费」的最小示例，
   §6.2 的三级兜底、`PullAudio` 契约都只在 design.md 里。建议 SKILL.md 加一节 20 行级的 sidecar 示例（或在 `examples/`）。
5. **无 `Cancel` / 优先级**：design.md §4.3 提到队列取消、优先级、pause/resume，MCP 侧没有对应工具。
6. **`MAX_DURATION_S = 600` 与 CPU RTF 组合 = 65 分钟**：单次工具调用在 MCP 客户端里通常活不到那一刻，
   建议默认值下调或强制分段（`frames` 流式续写）。
7. **许可提醒**：SKILL.md 说权重许可以 HF 模型卡为准，但代码 MIT；建议在 README 顶部署一行「发行前必须核对权重许可」，
   因为这条最容易在上线前被忽略。

## 11. ACE Music V1 Flash：第二个生成引擎（可选）

> 第二个可选的本地生成器：[ACE Music V1 Flash](https://github.com/boltomli/ACE-Music-V1-Flash)
> （本仓库用 `local/lan-entry` 分支：`127.0.0.1:23765` 的服务，外加一层带密码和 TLS 的局域网入口）。

落地顺序和 MRT 完全一致，**先长主题、再流式**：

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| ① 长主题 | 每个 scene × explore/combat 一条足够长的 theme（≥ 60 s，按拍对齐），随包发行 | 工具就绪 |
| ② 实时补片 | sidecar 接 ACE 服务，按需生成短片段替换当前 bed | 工具就绪 |
| ③ 流式接入 | 生成时把音频直接流进游戏（长度无上限） | 接口已留好（PCM），未接入 |

### 11.1 时间预算

- **一次完整生成 ≤ 3 分钟**：每次生成都有墙钟预算（默认 170 s，`ACE_BUDGET_MS` / `--budget`）。
  超预算就 `stop` 掉这一首，保留已经渲染出来的部分，再按整小节裁到最近的循环点 —— 片段永远可用，
  manifest 里记 `truncated: true`。
- **流式没有上限**：流式走 ACE 的 PCM 接口（`/api/sessions/{id}/pcm`），不套用上面的预算。

### 11.2 准备 ACE 服务

```bash
# macOS / Linux
curl -fsSL https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/install.sh | sh
# Windows（PowerShell）
irm https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/install.ps1 | iex

acemusic service start      # 模型常驻，监听 http://127.0.0.1:23765
```

局域网入口（`local/lan-entry` 分支的 `lan-serve.py`）把服务包成 HTTPS + 密码 cookie，
这样另一台机器也能驱动它：

```bash
python3 lan-serve.py --listen auto:23767 --upstream 127.0.0.1:23765 \
    --tls-cert lan-cert.pem --tls-key lan-key.pem
```

入口的 cookie 由本地密码派生（`sha256("acemusic-lan:" + 密码)` 的前 32 位），
证书是自签的 —— 工具侧用 `--password` / `--insecure` 就能连上。

### 11.3 生成 bed 包

> 这一包已经用本地 ACE 分支真机生成并随包发布（14 条，60 s，按小节对齐）。

```bash
npm run music:beds:ace                                       # 本机服务
npm run music:beds:ace -- --only emerald_plains --states explore
npm run music:beds:ace -- --url https://mac.local:23767 --password <密码> --insecure
```

产物和第 5 节的随包 bed 一一对应（`public/assets/audio/bgm_gen_ace/`）：

| 项 | 值 |
| --- | --- |
| 片段数 | 14（7 个场景主题 × explore/combat） |
| 单条长度 | 整小节对齐，≈ 60 s（如 `emerald_plains` 21 小节 @84 BPM = 60.007 s） |
| 格式 | Ogg Opus 112 kbps / 48 kHz 立体声 |
| 附带 | `manifest.json`：`bpm` / `beatsPerBar` / `bars` / `loopStart` / `loopEnd` / `caption` / `seed` / `truncated` |

每条片段的 caption、速度都来自 `tools/ace-music-beds/themes.json`，
它和游戏自己的音乐注册表一一对应（`AceBeds.test.ts` 会核对 tempo / beatsPerBar / 标签，
场景改了速度忘了改这张表，测试直接失败）。ACE 被要求按场景速度写（`bpm` / `timesignature`），
所以片段和程序化配乐落在同一拍格上。

### 11.4 在游戏里选

- 音频设置（O 键）底部一行「生成音乐」：**随包片段** / **ACE Music**（没构建过则标「(未构建)」）。
- 或者地址栏：`?bgm=ace` / `?bgm=mrt`；选择会记在 localStorage（`abyssfire_bgm_pack`）。
- 两套片段各有键空间（`bgm_gen_*` vs `bgm_gen_ace_*`），切换时另一套的解码缓存会被释放
  （一条 60 s 立体声 bed 解码后约 23 MB）。
- 角标会区分引擎：`♪ 生成音乐` / `♪ ACE 生成音乐`（点开可看 backend 与 caption）。

### 11.5 内置形态：游戏自己管 ACE（M3）

局域网/公网形态都要求玩家自己有跑着 ACE 的机器。**内置形态**让游戏自己编排这个服务，
形态对齐既有的 MRT 内嵌方案（`tools/mrt-desktop-embed/` + `src-tauri/src/lib.rs`）：

```
Tauri shell (src-tauri/src/lib.rs)
  ├─ starts sidecar (node server.mjs --ace)   127.0.0.1:8787   ← 游戏的 HTTP 契约不变
  ├─ sidecar starts acemusic service           127.0.0.1:23765  ← 模型常驻
  ├─ sets localStorage.abyssfire_music_server = http://127.0.0.1:8787
  │        localStorage.abyssfire_bgm_pack    = ace
  └─ on exit: POST /ace/stop → 再杀 sidecar（模型随即释放）
```

我们**不自研安装器**，而是编排官方 CLI（`acemusic hardware|download|service start|stop|ps`）：

| 步骤 | 谁来做 | 工具侧落点 |
| --- | --- | --- |
| 找程序 | `tools/ace-music-beds/aceService.mjs` 的 `locate()` | 安装目录 / `ACEMUSIC_BIN` / PATH |
| 探硬件 | `acemusic hardware` | `GET /ace/hardware` |
| 下权重 | `acemusic download`（13 GB，不进包） | `POST /ace/download` |
| 起服务并等 `readiness=ready` | `acemusic service start` | `POST /ace/start` |
| 停服务（释放模型） | `acemusic service stop` | `POST /ace/stop` |

要点：

- **端口不写死**：服务被占时顺延到 23784，地址用 `acemusic ps` 取，sidecar 生成前会重新解析。
- **启动不阻塞**：`service start` 会阻塞到服务就绪（模型加载以分钟计），所以它在后台跑，
  sidecar 轮询 `/api/info` 直到 `readiness=ready`。
- **不开放网络**：ACE 服务只听 127.0.0.1。
- **游戏内可见**：音频设置里多一行「本地 ACE 服务」，显示状态并提供
  **启动 / 停止 / 权重** 三个按钮（走 sidecar 的 `/ace/*`）。
- **打包**：`npm run music:pkg:ace -- --acemusic-src <本地仓库>`（`tools/ace-desktop-embed/`）
  会用 `cargo build --release --locked` 编出 `acemusic`（Rust，Apache-2.0，可再分发），
  连同 Node 运行时 + sidecar 一起暂存；Tauri 用 `src-tauri/tauri.ace.conf.json` 这个 overlay
  把它们当资源带上。权重不进包，首启下载。
- **代理坑**：Windows 上 `acemusic download` 读系统代理；若代理对大文件很慢，
  下载会停在 0%（302 之后的 CDN 主机也走代理）。用 `NO_PROXY` 把 HF 域名放行即可。

详见 `docs/plans/2026-12-13-ace-builtin.md`。

### 11.6 实时补片（sidecar）

同一个 sidecar 加一个后端即可，游戏的 HTTP 契约完全不变：

```bash
npm run music-server:ace
ACE_URL=https://mac.local:23767 ACE_PASSWORD=<密码> ACE_INSECURE=1 npm run music-server:ace
```

| 环境变量 | 默认 | 含义 |
| --- | --- | --- |
| `ACE_URL` | `http://127.0.0.1:23765` | ACE 服务（或局域网入口）地址 |
| `ACE_PASSWORD` | 空 | 局域网入口的本地密码（换算成 cookie） |
| `ACE_COOKIE` | 空 | 直接给 cookie token（优先于密码） |
| `ACE_INSECURE` | 关 | 接受自签证书 |
| `ACE_BUDGET_MS` | `170000` | 一次完整生成的墙钟预算 |

生成的片段落在 `tools/mrt-music-server/cache/`，键和随包 bed 一样（`bgm_gen_ace_*`），
所以实时片段会直接顶掉当前 pack 的 bed。

### 11.7 流式（第 ③ 阶段，接口已留）

```ts
// tools/ace-music-beds/aceClient.mjs —— 取一段 32-bit float 立体声采样（≤ 32 s / 次）
const pcm = await fetchPcm(config, sessionId, startFrame, endFrame);
```

- `fetchPcm(config, id, start, end)`：边生成边取，**不受 3 分钟预算约束**；
- `renderTake()` 是完整生成（有预算），两者共用同一套连接配置。

接进游戏还需要：sidecar 暴露一段 PCM 代理 + `AudioLoader` 支持「边解码边续写」的缓冲区，
以及一个把流式层接到 `MusicEngine` 过渡里的开关。这是下一阶段的工作，本节只固定接口。

### 11.8 验证

- `src/__tests__/AceBeds.test.ts`：主题表与游戏注册表一致、两套包的键空间与选择规则、
  ACE 客户端（渲染 / 超预算截断 / 局域网 cookie）、bed 生产脚本（小节对齐 + manifest）。
- `src/__tests__/AceService.test.ts`：内置编排（找程序 / 起停服务 / 探硬件 / 下权重）、
  sidecar 的 `/ace/*` 端点、游戏侧客户端的解析与调用。
- `tools/ace-music-beds/mock_ace_service.mjs`：不装模型也能跑通整条链路
  （`npm run music:beds:ace:mock` 起一个假服务，再把 `--url` 指过去）。
- `npm run music:pkg:ace`：打包内置形态并自检（用替身程序，不需要模型）。
- 真实 ACE 服务的端到端（`npm run music:beds:ace`）需要本机/局域网有一台跑着 ACE 的机器；
  本仓库的随包 ACE bed 已用本地 ACE 分支生成（见 §11.5 的真机记录）。
