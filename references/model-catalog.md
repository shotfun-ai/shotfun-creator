<!-- 此文件由 scripts/core/dump-model-catalog.js 自动生成，禁止手动修改。 -->
<!-- 修改 scripts/core/task-registry.js 或 scripts/core/capability-schema.js 后，
     重新运行 `node scripts/core/dump-model-catalog.js`。 -->

# ShotFun Model Catalog

Registry version: `2026.09.28.1`

AI 在调任何 ShotFun service 之前必须读本文件。每个 capability 一节，覆盖：
适用场景 → 不适用场景 → 模型决策表 → 入参规范 → 出参 → 失败处理。
入参与出参的 SSOT 在 `scripts/core/capability-schema.js`，service / CLI 从 schema 派生默认值与校验。
调用模板与代码示例见 [`calling-conventions.md`](./calling-conventions.md)，
决策协议见 [`../SKILL.md`](../SKILL.md) 的「模型决策协议」节。

## 目录

- [图片生成](#text-to-image)
- [视频生成（图生视频）](#image-to-video)
- [音频 / TTS](#audio-generation)
- [视频处理](#video-processing)
- [视频分析](#video-analysis)
- [语音识别 / ASR](#asr-transcription)
- [字幕生成](#subtitle-generation)
- [项目素材](#asset)
- [单镜头工作流](#workflow-single-shot)

## 字段说明

**决策表列**
- `key`：传给 CLI `--model` / `--kind` / `--operation` 的别名
- `priceTier`：`low` / `standard` → 静默推进；`high` / `premium` → 必须向用户复述确认
- `推荐分`：0–10，越高越优先
- `能力/约束`：参考图、图编辑、素材模式、固定时长等硬约束

**入参表列**
- `字段`：service / CLI 共享的命名（CLI flag 见对应列）
- `必填`：✅ 必填；条件必填会注明触发条件
- `类型`：string / number / boolean / flag / json / enum / string[]
- `默认值`：未传时使用
- `CLI flag`：命令行 flag；`[alias]` 列出别名；`[repeatable]` 表示可重复传

**通用出参 schema**：

**standardTaskOutput**

| 字段 | 类型 | 可选 | 说明 |
| --- | --- | --- | --- |
| `ok` | boolean | — | 是否成功 |
| `taskNo` | string | — | 后端任务号 |
| `status` | enum<SUCCESS|FAILED|PENDING> | — | 任务状态 |
| `resultUrls` | string[] | — | 提取的 HTTP URL |
| `assetRefs` | string[] | — | Asset://... 或 asset-... 引用 |
| `textArtifacts` | object[] | 可选 | 文本类结果产物，如 LLM content / response |
| `artifacts` | object[] | 可选 | 按 Java TaskResult DTO 归一后的产物列表，包含 image / video / audio / text / asset_ref / asset_group |
| `result` | object | 可选 | 按 Java TaskResult DTO 归一后的业务结果摘要，包含 type 与核心字段 |
| `resultPayload` | object | 可选 | 从 resultData / data.resultData 解出的原始结果 DTO |
| `task` | object | — | 原始任务对象（--agent-output 时剥离） |
| `category` | string | — | capability 标识 |
| `model` | string | 可选 | 使用的模型 key（image / video） |
| `kind` | string | 可选 | 任务 kind（text / audio） |
| `operation` | string | 可选 | 操作 key（video-process / asset） |

工作流出参 schema：

**workflowOutput**

| 字段 | 类型 | 可选 | 说明 |
| --- | --- | --- | --- |
| `ok` | boolean | — |  |
| `runId` | string | — |  |
| `outputDir` | string | — | 本次运行的绝对输出目录 |
| `manifest` | string | — | 本次运行 manifest.json 绝对路径 |
| `userArtifacts` | object[] | — | 面向用户的最终产物（URL / 本地路径） |
| `cost` | object | — | { estimated, currency } 预估成本 |

## 图片生成

**Service**：`scripts/services/text-to-image-service.js` ｜ **CLI**：`scripts/cli/image-generate.js`


### 适用场景

- 文生图
- 参考图生图 / 参考图编辑
- 图片合成（人物 + 场景）
- 封面图、海报、场景图

### 不适用场景

- 需要多镜头角色一致性 → 先走 character-pack workflow
- 需要从图片直接生成视频 → 走 image-to-video

### 模型决策表

| key | 价格 (credits) | priceTier | 推荐分 | 适用场景 | 能力 / 约束 | 亮点 | 取舍 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `gpt-image2` | 55 | `standard` | 10 | 所有场景 | 参考图 / 图编辑 | 理解力最高的模型 / 默认 2K 分辨率 | — |
| `z-image` | 13 | `standard` | 9 | 快速出图 / 价格敏感 / 审美好 | 默认 720p | 最快 / 日常场景够用 / 默认 720p 分辨率 | — |
| `nano2` | 60 | `standard` | 9 | 所有场景 | 参考图 / 图编辑 | 综合能力最好的模型 / 默认 2K 分辨率 | — |
| `seedream5` | 55 | `standard` | 7 | 所有场景 | 参考图 / 图编辑 | 速度较快 / 理解力一般，适合作为备选 / 默认 2K 分辨率 | — |
| `seedream5-pro` | 150 | `standard` | 7 | 所有场景 | 参考图 / 图编辑 | 字节最新图像创作模型 / 限制宽松 / 可作为image2备选 | — |

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `prompt` | ✅ | string | — | `--prompt` | 图片描述提示词 |
| `model` | — | enum<gpt-image2\|nano2\|seedream5\|seedream5-pro\|z-image> | `"gpt-image2"` | `--model` | 图片模型 key，候选见决策表；未传时按 SKILL.md 决策协议选择 |
| `imageUrls` | — | string[] | `[]` | `--image-url`<br>repeatable | 参考图 URL，可重复；仅决策表标「参考图」的 model 可用 |
| `imageFiles` | — | string[] | `[]` | `--image-file`<br>repeatable | 本地参考图路径，自动上传，可重复 |
| `aspectRatio` | — | string | `"16:9"` | `--aspect-ratio` | 宽高比，如 9:16 / 16:9 / 4:3 / 1:1 |
| `resolution` | — | string | `"2K"` | `--resolution` | 分辨率（除 basic 外的 model 使用） |
| `width` | — | number | — | `--width` | basic 模型使用；默认 1280 |
| `height` | — | number | — | `--height` | basic 模型使用；默认 720 |
| `negativePrompt` | — | string | `""` | `--negative-prompt` | 负面词，限制 extra limbs / distorted hands 等 |
| `mode` | — | string | — | `--mode` | model 支持时切换 generate / edit / compose |
| `uploadPath` | — | string | — | `--upload-path` | 可选的远程上传路径 |
| `projectCode` | — | string | — | `--project-code` | 用户填写的 ShotFun 项目名；未传时 fallback 到 SHOTFUN_PROJECT_CODE / default |
| `input` | — | json | `{}` | `--input` | JSON，合并到 inputParams 并覆盖默认字段，用于传递扩展参数 |
| `taskCode` | — | string | — | `--task-code` | 覆盖 registry 默认 taskCode（高级用法） |
| `wait` | — | flag | `false` | `--wait` | 阻塞轮询直到任务终态 |
| `dryRun` | — | flag | `false` | `--dry-run` | 不调 OpenAPI，只输出执行计划 |
| `agentOutput` | — | flag | `false` | `--agent-output` | 返回稳定的 userArtifacts JSON，剥离原始 task 对象 |

### 出参 schema

引用通用 schema：`standardTaskOutput`（见顶部「字段说明」节）。

### 失败处理

- 缺 prompt → service 层拒绝
- 文生图-only 模型（如 basic）收到参考图 → service 层拒绝
- 后端任务失败 / 超时 → 保留 task 输出，由调用方决定是否换模型或重试

## 视频生成（图生视频）

**Service**：`scripts/services/image-to-video-service.js` ｜ **CLI**：`scripts/cli/video-generate.js`


### 适用场景

- 图生视频（参考图驱动）
- 参考图视频（asset 模式 / direct-url 模式）
- 轻量文生视频（少数模型支持）
- 固定 10s 短视频（ref2v-grok-cheap）

### 不适用场景

- 没有参考图且要求严格角色一致性 → 先走 text-to-image 或 character-pack
- 需要剪辑编排或多步增强 → 走 workflow
- 创建素材组 / 素材 → 走「项目素材」capability

### 模型决策表

| key | 价格 (credits) | priceTier | 推荐分 | 适用场景 | 能力 / 约束 | 亮点 | 取舍 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `minimax-h3-768p-cheap` | 50 credits/秒 | `premium` | 10 | 低成本 768p 视频生成 / 生成时长 4-15s 整数 / 图片/音频 URL 参考 | 参考图 / 参考音频 / direct URL / 默认 768p | MiniMax H3 NukoAI 线路 / 768p 分辨率 / 支持图片/音频直链输入 / 无需素材报白 | 生成时长仅支持 4-15 秒整数 / 不支持 Asset:// 素材报白引用 / 不支持参考视频输入 / 图片最多 9 张、音频最多 3 段，混合输入最多 12 个文件 / 音频不可单独输入，必须同时提供图片 / 图片边长 256-5760；单段音频 2-15s，总时长不超过 15s / 图片支持 JPG/JPEG/PNG/WEBP/HEIC/HEIF，音频支持 WAV/MP3 / 图片/音频单文件分别不超过 30/15 MB，API 请求体不超过 64 MB，提示词不超过 7000 字符 |
| `minimax-h3-2k-cheap` | 85 credits/秒 | `premium` | 10 | 低成本 2K 视频生成 / 生成时长 4-15s 整数 / 图片/音频 URL 参考 | 参考图 / 参考音频 / direct URL / 默认 2K | MiniMax H3 Cheap 线路 / 2K 分辨率 / 支持图片/音频直链输入 / 无需素材报白 | 不支持参考视频输入 / 音频不可单独输入，必须同时提供图片 |
| `sd2.0-720p-cheap` | 125 credits/秒 | `premium` | 10 | 低成本 720p 视频生成 / 支持真人 / 支持音画同出 / 支持时长 4-15s | 参考图 / direct URL / 默认 720p | Seedance 2.0 Cheap 线路 / 支持真人 / 使用参考素材直链 / 客户端无需素材报白 | 客户端不提供素材报白流程 |
| `sd2_mini_720p` | 125 credits/秒 | `premium` | 10 | 支持真人 / 支持音画同出 / 支持时长 4-15s / 真人参考图片/视频需先素材报白 | 参考图 / asset 模式 / direct URL / 默认 720p | 支持真人 / 兼顾质量和价格最均衡的视频生成模型 / 理解力好 / 一致性强 / 真人参考素材必须先转为 Asset:// 再生成 | — |
| `sd2.0-1080p-cheap` | 175 credits/秒 | `premium` | 10 | 低成本 1080p 视频生成 / 支持真人 / 支持音画同出 / 支持时长 4-15s | 参考图 / direct URL / 默认 1080p | Seedance 2.0 1080P Cheap 线路 / 支持真人 / 使用参考素材直链 / 客户端无需素材报白 | 客户端不提供素材报白流程 |
| `sd2.5-720p-cheap` | 175 credits/秒 | `premium` | 10 | 低成本 720p 视频生成 / 支持时长 4-30s / 最多 30 张参考图 / 最多 10 个参考视频 / 最多 10 个参考音频 | 参考图 / 参考音频 / 参考视频 / direct URL / 默认 720p | Seedance 2.5 Cheap 线路 / 最长生成 30 秒 / 支持大批量多模态参考素材直链 / 客户端无需素材报白 | 客户端不提供素材报白流程 |
| `sd2.0-fast-720p` | 200 credits/秒 | `premium` | 10 | 支持真人 / 支持音画同出 / 支持时长 4-15s / 真人参考图片/视频需先素材报白 | 参考图 / asset 模式 / direct URL / 默认 720p | 支持真人 / 当前最好的视频生成模型 / 理解力好 / 一致性强 / 真人参考素材必须先转为 Asset:// 再生成 | — |
| `sd2.0-720p` | 250 credits/秒 | `premium` | 10 | 支持真人 / 支持音画同出 / 支持时长 4-15s / 真人参考图片/视频需先素材报白 | 参考图 / asset 模式 / direct URL / 默认 720p | 支持真人 / 当前最好的视频生成模型 / 理解力好 / 一致性强 / 真人参考素材必须先转为 Asset:// 再生成 | — |
| `sd2.5-720p` | 375 credits/秒 | `premium` | 10 | 支持时长 4-30s / 最多 30 张参考图 / 最多 10 个参考视频 / 最多 10 个参考音频 | 参考图 / 参考音频 / 参考视频 / asset 模式 / direct URL / 默认 720p | Seedance 2.5 / 最长生成 30 秒 / 支持大批量多模态参考素材 | — |
| `happy-horse-720p` | 180 credits/秒 | `premium` | 9 | 支持真人 / 支持音画同出 / 支持时长 3-15s | 参考图 / direct URL / 默认 720P | 排第二的视频生成模型 / 便宜 / 画面精美 | — |
| `happy-horse-1080p` | 320 credits/秒 | `premium` | 9 | 支持真人 / 支持音画同出 / 支持时长 3-15s | 参考图 / direct URL | 排第二的视频生成模型 / 便宜 / 画面精美 | — |
| `sd2.0-1080p` | 625 credits/秒 | `premium` | 9 | 支持真人 / 支持音画同出 / 支持时长 4-15s / 真人参考图片/视频需先素材报白 | 参考图 / asset 模式 / direct URL / 默认 1080p | 支持真人 / 当前最好的视频生成模型 / 理解力好 / 一致性强 / 真人参考素材必须先转为 Asset:// 再生成 | — |
| `kling-3.0-omni-720p` | 250 credits/秒 | `premium` | 8 | 参考图生视频 / 复杂镜头叙事 / 多模态指令 / 支持时长 3-15.5s | 参考图 / direct URL / 默认 720p | 多模态指令理解 / 复杂多场景转换 / 角色视觉一致性 / 默认 720p | 当前仅接收图片 URL 引用 / 模型标签与特点待产品确认 |
| `wanx-3.0` | 75积分/秒 | `premium` | 6 | 万相 3.0 视频生成 / 图片/视频/音频直链参考 / 支持 aspectRatio 与 durationSeconds | 参考图 / 参考音频 / 参考视频 / direct URL | 走标准多媒体 URL 数组入参 / 无需素材报白 / 支持图片/视频/音频参考输入 | — |
| `minimax-h3-768p` | 165 credits/秒 | `premium` | 5 | 768p 视频生成 / 生成时长 4-15s 整数 / 图片/音频 URL 参考 | 参考图 / 参考音频 / direct URL / 默认 768p | 768p 分辨率 / 支持图片/音频直链输入 / 无需素材报白 / 默认 768p | 不支持参考视频输入 / 音频不可单独输入，必须同时提供图片 |
| `minimax-h3-2k` | 250 credits/秒 | `premium` | 5 | 2K 视频生成 / 生成时长 4-15s 整数 / 图片/音频 URL 参考 | 参考图 / 参考音频 / direct URL / 默认 2K | 2K 分辨率 / 支持图片/音频直链输入 / 无需素材报白 / 默认 2K | 不支持参考视频输入 / 音频不可单独输入，必须同时提供图片 |

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `prompt` | ✅ | string | — | `--prompt` | 视频动作 / 镜头描述 |
| `model` | — | enum<sd2.0-720p\|sd2.0-720p-cheap\|sd2_mini_720p\|sd2.0-1080p\|sd2.0-1080p-cheap\|sd2.0-fast-720p\|sd2.5-720p\|sd2.5-720p-cheap\|happy-horse-720p\|happy-horse-1080p\|kling-3.0-omni-720p\|minimax-h3-768p\|minimax-h3-768p-cheap\|minimax-h3-2k\|minimax-h3-2k-cheap\|wanx-3.0> | `"sd2.0-fast-720p"` | `--model` | 视频模型 key，候选见决策表 |
| `imageUrls` | — | string[] | `[]` | `--image-url`<br>repeatable | 参考图 URL，可重复；需要客户端报白的非 Cheap SD2 遇到真人参考图时必须配合 --asset-mode asset 先转 Asset:// |
| `imageRefs` | — | string[] | `[]` | `--image-ref`<br>repeatable | URL 或 Asset:// 引用，可重复；需要客户端报白的非 Cheap SD2 真人参考图优先传已报白的 Asset:// 引用 |
| `imageFiles` | — | string[] | `[]` | `--image-file`<br>repeatable | 本地参考图，自动上传，可重复；需要客户端报白的非 Cheap SD2 遇到真人参考图时必须配合 --asset-mode asset 先转 Asset:// |
| `videoUrls` | — | string[] | `[]` | `--video-url`<br>repeatable | 参考视频 URL，可重复；需要客户端报白的非 Cheap SD2 遇到真人参考视频时必须配合 --asset-mode asset 先转 Asset:// |
| `videoRefs` | — | string[] | `[]` | `--video-ref`<br>repeatable | 视频 URL 或 Asset:// 引用，可重复；需要客户端报白的非 Cheap SD2 真人参考视频优先传已报白的 Asset:// 引用 |
| `videoFiles` | — | string[] | `[]` | `--video-file`<br>repeatable | 本地参考视频，自动上传或按模型能力报白为 Video Asset，可重复；需要客户端报白的非 Cheap SD2 遇到真人参考视频时必须配合 --asset-mode asset |
| `audioUrls` | — | string[] | `[]` | `--audio-url`<br>repeatable | 参考音频 URL，可重复 |
| `audioRefs` | — | string[] | `[]` | `--audio-ref`<br>repeatable | 音频 URL 或 Asset:// 引用，可重复 |
| `audioFiles` | — | string[] | `[]` | `--audio-file`<br>repeatable | 本地参考音频，自动上传，可重复 |
| `preWhitelistedAssetUris` | — | json | `{}` | `--pre-whitelisted-asset-uris` | 已报白素材映射 JSON，key 为本地路径，value 为 Asset://... |
| `assetCacheDir` | — | string | — | `--asset-cache-dir` | 本地素材报白缓存目录；默认复用绝对 project-code 下的 .shotfun/runs |
| `assetMode` | — | enum<asset\|direct-url\|none> | — | `--asset-mode` | 默认：支持客户端报白的非 Cheap SD2 为 asset，Seedance Cheap 为 direct-url，其他模型为 none；支持报白的模型可显式传 asset。非 Cheap SD2 使用真人参考图片/视频时必须先得到 Asset:// 再生成 |
| `assetGroupName` | — | string | — | `--asset-group-name` | 资产模式下的资产组名；未传时自动生成 run id |
| `assetGroupId` | — | any | — | `--asset-group-id` | 资产模式下复用的已有资产组 ID（number 或 group-... string）；未传时按用户维度查找或创建 |
| `aspectRatio` | ✅ | string | — | `--aspect-ratio` | 必填宽高比；付费视频任务不使用隐藏默认值 |
| `resolution` | — | string | — | `--resolution` | 分辨率，1080P 触发高成本确认 |
| `durationSeconds` | — | number | — | `--duration-seconds` | 时长秒数；固定时长 model（如 ref2v-grok-cheap）只接受 10 |
| `generateAudio` | — | flag | — | `--generate-audio`<br>negate: `--no-generate-audio` | 是否生成音轨（仅部分 model 支持） |
| `uploadPath` | — | string | — | `--upload-path` | 可选的远程上传路径 |
| `projectCode` | — | string | — | `--project-code` | 用户填写的 ShotFun 项目名；未传时 fallback 到 SHOTFUN_PROJECT_CODE / default |
| `input` | — | json | `{}` | `--input` | JSON，合并到 inputParams 并覆盖默认字段，用于传递扩展参数 |
| `taskCode` | — | string | — | `--task-code` | 覆盖 registry 默认 taskCode（高级用法） |
| `wait` | — | flag | `false` | `--wait` | 阻塞轮询直到任务终态 |
| `dryRun` | — | flag | `false` | `--dry-run` | 不调 OpenAPI，只输出执行计划 |
| `agentOutput` | — | flag | `false` | `--agent-output` | 返回稳定的 userArtifacts JSON，剥离原始 task 对象 |

### 出参 schema

引用通用 schema：`standardTaskOutput`（见顶部「字段说明」节）。

### 失败处理

- 参考资产模式 model 缺参考图 → 停止并要求补图
- assetMode 非法 → service 层拒绝
- 资产创建失败 → 停止并保留已完成资产步骤

## 音频 / TTS

**Service**：`scripts/services/audio-generation-service.js` ｜ **CLI**：`scripts/cli/audio-generate.js`


### 适用场景

- 默认 Seed Audio 文本 / 参考图 / 参考音频生成 (seed-audio / seed_audio)
- 显式选择的音色目录 TTS (single)
- 声音克隆后生成语音 (clone)
- 克隆音色并直接生成语音 (clone-direct)
- 按平台读取 references/voice_<platform>.json 自动选择 voice_id

### 不适用场景

- 只需要文本类音色匹配建议 → 暂不支持

### 模型决策表

| key | 价格 (credits) | priceTier | 推荐分 | 适用场景 | 能力 / 约束 | 亮点 | 取舍 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `seed-audio` | 5积分/秒（0.02元/秒） | `low` | 9 | 文本生成音频 / 参考图生成语音 / 参考音频生成语音 | 参考图 / 参考音频 / direct URL | 默认音频生成和参考音频生成模型 / 支持文本、图片和音频参考输入 / 单任务直接返回 MP3 音频 | 生成时长边界待后端配置确认；长稿先分段并确认目标时长 |
| `clone` | 0 (unverified) | `unverified` | 8 | clone a voice from audio URL and generate speech | — | 先克隆音色，再用克隆 voiceId 合成目标文本 | — |
| `clone-direct` | 2 credits/秒 | `low` | 8 | 克隆音色并直接生成语音 | — | 单次提交，由后端完成临时音色克隆和语音合成 / 显式 clone-direct 模式的默认子模型 cosyvoice-v3-plus | 仅在明确选择旧克隆服务时使用；默认参考音频生成用 Seed Audio |
| `single` | 3 credits/秒 | `low` | 7 | 单段文本转语音 | — | 使用已选音色生成单条语音 | 仅在明确指定目录音色或选择 single 时使用；默认生成用 Seed Audio |
| `preview` | 3 credits/秒 | `low` | 7 | 音色试听 / 生成短预览 | — | 低成本确认音色是否合适 | 不适合长文本正式成片 |
| `list` | 3 credits/秒 | `low` | 7 | 查询可用音色列表 | — | 获取后续 TTS 可用的 voice 信息 | 只做音色发现，不生成最终音频 |
| `task` | 3 credits/秒 | `low` | 7 | 脚本级语音生成任务 | — | 面向脚本/分镜流程的语音生成 | 适合流程化生成，不是简单试听 |

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `kind` | — | enum<seed-audio\|single\|clone\|clone-direct\|preview\|list\|task> | `"seed-audio"` | `--kind` | 默认 seed-audio（别名 seed_audio）；single / clone / clone-direct 等旧服务需显式选择 |
| `prompt` | 条件 (kind∈[seed-audio]) | string | — | `--prompt` | Seed Audio 音频描述、角色设定和需要说出的内容；service 支持从 text 构造 |
| `durationSeconds` | — | number | — | `--duration-seconds` | Seed Audio 目标时长（秒）；未传时使用模型默认值 5 |
| `imageUrls` | — | string[] | `[]` | `--image-url`<br>repeatable | Seed Audio 参考图片 URL，可重复 |
| `videoUrls` | — | string[] | `[]` | `--video-url`<br>repeatable | Seed Audio 后端兼容的参考视频 URL，可重复；当前模型能力未单独确认 |
| `audioUrls` | — | string[] | `[]` | `--audio-url`<br>repeatable | Seed Audio 参考音频 URL，可重复 |
| `voiceName` | — | string | — | `--voice-name` | Seed Audio 的声音描述；显式选择 single 和 voice-platform 时作为目录音色名 |
| `voiceId` | — | string | — | `--voice-id` | 音色 ID；提交后端时写入 voiceName 字段 |
| `voicePlatform` | — | string | — | `--voice-platform` | 音色平台，对应 references/voice_<platform>.json |
| `text` | 条件 (kind∈[single,clone,clone-direct,task]) | string | — | `--text` | 待合成文本；默认 Seed Audio 将它写入 prompt，不需要指定音色 |
| `voiceUrl` | 条件 (kind∈[clone,clone-direct]) | string | — | `--voice-url` | 参考音频 URL；默认 Seed Audio 合并到 audioUrls；显式 clone / clone-direct 时必填 |
| `cloneName` | — | string | — | `--clone-name` | 克隆音色名称，可选 |
| `voicePrefix` | — | string | — | `--voice-prefix` | clone-direct 克隆音色前缀；未传时 Worker 可回退 voiceName |
| `model` | — | string | — | `--model` | 默认模型 seed_audio（兼容 seed-audio）；显式 clone-direct 可选 cosyvoice-v3-flash 等 |
| `cloneTaskCode` | — | string | — | `--clone-task-code` | 覆盖声音克隆 taskCode；默认 agent_tts_clone |
| `ttsTaskCode` | — | string | — | `--tts-task-code` | 覆盖克隆后 TTS taskCode；默认 agent_tts_minimax |
| `characterName` | — | string | `""` | `--character-name` | 关联角色名 |
| `language` | — | string | `"auto"` | `--language` | 语言代码 |
| `speed` | — | number | — | `--speed` | 语速 |
| `temperature` | — | number | — | `--temperature` | 随机度 |
| `projectCode` | — | string | — | `--project-code` | 用户填写的 ShotFun 项目名；未传时 fallback 到 SHOTFUN_PROJECT_CODE / default |
| `input` | — | json | `{}` | `--input` | JSON，合并到 inputParams 并覆盖默认字段，用于传递扩展参数 |
| `taskCode` | — | string | — | `--task-code` | 覆盖 registry 默认 taskCode（高级用法） |
| `wait` | — | flag | `false` | `--wait` | 阻塞轮询直到任务终态 |
| `dryRun` | — | flag | `false` | `--dry-run` | 不调 OpenAPI，只输出执行计划 |
| `agentOutput` | — | flag | `false` | `--agent-output` | 返回稳定的 userArtifacts JSON，剥离原始 task 对象 |

### 出参 schema

引用通用 schema：`standardTaskOutput`（见顶部「字段说明」节）。

### 失败处理

- 当前 kind 必填字段缺失 → service 层拒绝
- clone-direct 缺参考音频或文本 → service 层拒绝
- seed-audio 缺 prompt → service 层拒绝
- 只想找音色 → 暂不支持独立 list / preview

## 视频处理

**Service**：`scripts/services/video-processing-service.js` ｜ **CLI**：`scripts/cli/video-process.js`


### 适用场景

- 字幕去除 (subtitle-remove)

### 不适用场景

- 从图片生成视频 → 走 image-to-video
- 多步骤剪辑 / 增强 → 走 workflow

### 模型决策表

| key | 价格 (credits) | priceTier | 推荐分 | 适用场景 | 能力 / 约束 | 亮点 | 取舍 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `subtitle-remove` | 2 | `standard` | 7 | subtitle-remove video processing | — | 视频后处理能力 | — |

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `operation` | ✅ | enum<subtitle-remove> | — | `--operation` | subtitle-remove |
| `videoUrl` | — | string | — | `--video-url` | 远程视频 URL，与 --video-file 二选一 |
| `videoFile` | — | string | — | `--video-file` | 本地视频，自动上传后使用 |
| `durationSeconds` | — | number | `5` | `--duration-seconds` | 处理时长上限 |
| `uploadPath` | — | string | — | `--upload-path` | 可选的远程上传路径 |
| `projectCode` | — | string | — | `--project-code` | 用户填写的 ShotFun 项目名；未传时 fallback 到 SHOTFUN_PROJECT_CODE / default |
| `input` | — | json | `{}` | `--input` | JSON，合并到 inputParams 并覆盖默认字段，用于传递扩展参数 |
| `taskCode` | — | string | — | `--task-code` | 覆盖 registry 默认 taskCode（高级用法） |
| `wait` | — | flag | `false` | `--wait` | 阻塞轮询直到任务终态 |
| `dryRun` | — | flag | `false` | `--dry-run` | 不调 OpenAPI，只输出执行计划 |
| `agentOutput` | — | flag | `false` | `--agent-output` | 返回稳定的 userArtifacts JSON，剥离原始 task 对象 |

### 出参 schema

引用通用 schema：`standardTaskOutput`（见顶部「字段说明」节）。

### 失败处理

- 缺视频输入 → 停止并要求补 URL 或文件
- 未知 operation → service 层拒绝
- 处理失败 → 保留 step sidecar，等待续跑

## 视频分析

**Service**：`scripts/services/video-analysis-service.js` ｜ **CLI**：`scripts/cli/video-analyze.js`


### 适用场景

- 分析单个远程视频 URL
- 分析本地视频文件并自动生成 480p 代理视频后上传
- 按提示词理解视频内容并返回文本分析

### 不适用场景

- 需要生成或编辑视频 → 走 image-to-video 或 video-processing
- 需要字幕文件 → 走 subtitle-generation

### 模型决策表

| key | 价格 (credits) | priceTier | 推荐分 | 适用场景 | 能力 / 约束 | 亮点 | 取舍 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `gemini-3.5-flash` | 150积分/万token | `high` | 10 | 视频分析 / video analyze / 理解单个视频内容并返回文本分析 | — | 使用 prompt 和单个 videoUrls 输入分析视频 / 返回 rawResponse.analysisText 文本 | — |

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `model` | — | enum<gemini-3.5-flash> | `"gemini-3.5-flash"` | `--model` | 视频分析模型 key |
| `prompt` | — | string | — | `--prompt` | 视频分析提示词；未传时使用后端 taskCode 默认字符串 |
| `promptFile` | — | string | — | `--prompt-file` | 显式指定本地视频分析提示词文件；不传时不读取本地文件 |
| `videoUrls` | — | string[] | `[]` | `--video-url`<br>repeatable | 参考视频 URL 数组；当前服务只允许传一个视频 |
| `videoFile` | — | string | — | `--video-file` | 本地源视频；先生成 480p analysis proxy，再上传 proxy 并用于视频分析 |
| `episodeId` | — | string | — | `--episode-id` | 源 episode id，用于代理视频目录和分析元数据 |
| `sourceFileId` | — | string | — | `--source-file-id` | 源文件稳定 id/path label，用于分析元数据 |
| `analysisUnitId` | — | string | — | `--analysis-unit-id` | 分析单元 id，用于代理视频文件名 |
| `unitStartOffsetSec` | — | number | — | `--unit-start-offset-sec` | 当前分析单元在原片全局时间线的起点秒数 |
| `unitEndOffsetSec` | — | number | — | `--unit-end-offset-sec` | 当前分析单元在原片全局时间线的终点秒数 |
| `sourceDurationSeconds` | — | number | — | `--source-duration-seconds` | 原片总时长秒数；已知时传入 |
| `sourceAspectRatio` | — | string | — | `--source-aspect-ratio` | 原片宽高比；已知时传入，例如 9:16 |
| `splitAnalysis` | — | flag | `true` | `--split-analysis`<br>negate: `--no-split-analysis` | 本地长视频自动按 45 秒 analysis unit 切分分析 |
| `analysisUnitDurationSec` | — | number | `45` | `--analysis-unit-duration-sec` | 视频理解 analysis unit 常规上限秒数 |
| `analysisUnitOverlapSec` | — | number | `2` | `--analysis-unit-overlap-sec` | 相邻 analysis unit 的 overlap 秒数 |
| `analysisConcurrency` | — | number | `10` | `--analysis-concurrency` | 独立 analysis unit 并发数 |
| `analysisProxyDir` | — | string | — | `--analysis-proxy-dir` | 480p analysis proxy 输出目录；默认 .shotfun/source_proxy/<episodeId> |
| `analysisProxyPath` | — | string | — | `--analysis-proxy-path` | 480p analysis proxy 完整输出路径；优先级高于 --analysis-proxy-dir |
| `analysisOutputDir` | — | string | — | `--analysis-output-dir` | 写出 analysis_units.json、parts/ 和 video_understanding.json 的目录 |
| `uploadPath` | — | string | — | `--upload-path` | 可选的远程上传路径 |
| `projectCode` | — | string | — | `--project-code` | 用户填写的 ShotFun 项目名；未传时 fallback 到 SHOTFUN_PROJECT_CODE / default |
| `input` | — | json | `{}` | `--input` | JSON，合并到 inputParams 并覆盖默认字段，用于传递扩展参数 |
| `taskCode` | — | string | — | `--task-code` | 覆盖 registry 默认 taskCode（高级用法） |
| `wait` | — | flag | `false` | `--wait` | 阻塞轮询直到任务终态 |
| `dryRun` | — | flag | `false` | `--dry-run` | 不调 OpenAPI，只输出执行计划 |
| `agentOutput` | — | flag | `false` | `--agent-output` | 返回稳定的 userArtifacts JSON，剥离原始 task 对象 |

### 出参 schema

引用通用 schema：`standardTaskOutput`（见顶部「字段说明」节）。

### 失败处理

- 缺少 videoUrls / videoFile 或同时传入两者 → service 层拒绝
- 本地视频代理生成失败 → 停止并报告 ffmpeg 错误
- 后端没有返回 rawResponse.analysisText → 保留原始 resultPayload 供排查

## 语音识别 / ASR

**Service**：`scripts/services/asr-transcription-service.js` ｜ **CLI**：`scripts/cli/asr-transcribe.js`


### 适用场景

- 只跑 ShotFun 云端 ASR 并保存转写 JSON
- 转绘流程先抽取源视频音频，再上传音频做对白识别
- 已有远程音频 URL 时直接提交 ASR

### 不适用场景

- 需要生成 SRT 或烧字幕 → 走 subtitle-generation
- 需要理解画面内容 → 走 video-analysis

### 模型决策表

| key | 价格 (credits) | priceTier | 推荐分 | 适用场景 | 能力 / 约束 | 亮点 | 取舍 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `asr-cn` | 3 credits/秒 | `standard` | 8 | 中文视频语音识别 / 视频转写 / ASR JSON | — | 从单个视频 URL 生成中文语音识别 JSON / 入参使用 audioUrls 数组且只允许一个音频 | — |

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `audioUrl` | — | string | — | `--audio-url` | 远程音频 URL；推荐用于转绘 ASR，后端入参写成 audioUrls: [audioUrl] |
| `audioFile` | — | string | — | `--audio-file` | 本地音频文件；先上传为远程 URL，再作为 ASR 输入。转绘流程应先从源 MP4 抽取音频后使用该参数 |
| `videoUrl` | — | string | — | `--video-url` | 远程视频 URL；兼容输入，不推荐转绘 ASR 使用 |
| `videoFile` | — | string | — | `--video-file` | 本地视频文件；兼容输入，不推荐转绘 ASR 使用 |
| `projectCode` | — | string | — | `--project-code` | 用户填写的 ShotFun 项目名；未传时 fallback 到 SHOTFUN_PROJECT_CODE / default |
| `projectName` | — | string | — | `--project-name` | 本地归档目录名，未传时与 projectCode 一致 |
| `projectSlug` | — | string | — | `--project-slug` | 可选本地项目目录 slug |
| `runId` | — | string | — | `--run-id` | 指定本次运行 ID，便于复现或 dry-run |
| `outputDir` | — | string | — | `--output-dir` | 覆盖 SHOTFUN_OUTPUT_DIR，本次运行输出目录 |
| `uploadPath` | — | string | — | `--upload-path` | 可选的远程上传路径 |
| `dryRun` | — | flag | `false` | `--dry-run` | 不调 OpenAPI，只输出执行计划 |

### 出参 schema

引用通用 schema：`workflowOutput`（见顶部「字段说明」节）。

### 失败处理

- 未传入或传入不止一个 audioUrl/audioFile/videoUrl/videoFile → 停止
- 本地音频/视频上传后没有返回 URL → 停止
- ASR 未返回 JSON URL → 停止并保留 manifest
- ASR JSON 下载失败 → 停止并保留 manifest

## 字幕生成

**Service**：`scripts/workflows/video-subtitle-workflow.js` ｜ **CLI**：`scripts/cli/run-workflow.js --workflow video-subtitle`


### 适用场景

- 根据 ASR JSON 和分镜生成 SRT
- 把字幕烧录回视频

### 不适用场景

- 只需要 ASR JSON → 走 asr-transcription
- 只需要去字幕 → 走 subtitle-remove

### 模型决策表

| key | 价格 (credits) | priceTier | 推荐分 | 适用场景 | 能力 / 约束 | 亮点 | 取舍 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `srt-cn` | 0 | `standard` | 8 | 中文 SRT 生成 / ASR JSON 对齐分镜 / 字幕文本生成 | — | 结合 ASR JSON 与分镜内容生成中文 SRT / 返回 content 字段作为字幕文件内容 | — |

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `videoUrl` | — | string | — | `--video-url` | 远程视频 URL；与 --video-file 二选一；先下载视频、抽取音频、上传音频，再把音频 URL 写入后端 ASR 入参 audioUrls |
| `videoFile` | — | string | — | `--video-file` | 本地视频文件；先抽取音频、上传音频，再把音频 URL 写入后端 ASR 入参 audioUrls |
| `storyboardText` | — | string | — | `--storyboard-text` | 分镜/台词/画面说明文本，与 ASR JSON 一起传给 SRT 任务 |
| `storyboardFile` | — | string | — | `--storyboard-file` | 分镜文件路径；与 --storyboard-text 二选一 |
| `burnSubtitles` | — | flag | `true` | `--burn-subtitles`<br>negate: `--no-burn-subtitles` | 是否用本地 ffmpeg 把 SRT 烧录进视频；默认 true |
| `fontName` | — | string | `"Microsoft YaHei"` | `--font-name` | 烧字幕字体名 |
| `fontSize` | — | number | `18` | `--font-size` | 烧字幕字号 |
| `marginV` | — | number | `48` | `--margin-v` | 字幕底部边距 |
| `projectCode` | — | string | — | `--project-code` | 用户填写的 ShotFun 项目名；未传时 fallback 到 SHOTFUN_PROJECT_CODE / default |
| `wait` | — | flag | `true` | `--wait`<br>negate: `--no-wait` | 等待 ASR 和 SRT 任务完成；默认 true |
| `dryRun` | — | flag | `false` | `--dry-run` | 不调 OpenAPI，只输出执行计划 |

### 出参 schema

引用通用 schema：`workflowOutput`（见顶部「字段说明」节）。

### 失败处理

- 缺视频 URL 或本地视频文件 → 停止
- 远程视频下载、音频抽取或音频上传失败 → 停止
- ASR 未返回 JSON URL → 停止并保留 manifest
- SRT content 为空 → 停止并保留 ASR 结果
- 本地 ffmpeg 不可用 → 返回 SRT，提示无法烧字幕

## 项目素材

**Service**：`scripts/services/asset-service.js` ｜ **CLI**：`scripts/cli/project-assets.js`


### 适用场景

- 创建资产组 (asset-group-create)
- 创建资产 (asset-create)
- 为后续 asset 模式视频生成准备素材

### 不适用场景

- 缺 ShotFun OpenAPI 凭证

### 模型决策表

| key | 价格 (credits) | priceTier | 推荐分 | 适用场景 | 能力 / 约束 | 亮点 | 取舍 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `group-create` | 1 credits/个 | `standard` | 6 | group-create asset management | — | 项目素材管理 | — |
| `create` | 1 credits/个 | `standard` | 6 | create asset management | — | 项目素材管理 | — |

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `action` | — | enum<asset-group-create\|asset-create> | `"asset-group-create"` | `--action` | 资产动作 |
| `name` | ✅ | string | — | `--name` | 资产组或资产名称 |
| `description` | — | string | — | `--description` | 仅 asset-group-create 使用 |
| `groupId` | 条件 (action∈[asset-create]) | any | — | `--group-id` | 资产组 ID（string 或 number） |
| `url` | 条件 (action∈[asset-create]) | string | — | `--url` | 远程资产 URL，与 --file 二选一 |
| `file` | — | string | — | `--file` | 本地资产文件；创建资产前自动上传，与 --url 二选一 |
| `assetType` | — | string | `"Image"` | `--asset-type` | 资产类型，默认 Image |
| `projectName` | — | string | — | `--project-name` | 可选的 ShotFun 项目显示名 |
| `projectCode` | — | string | — | `--project-code` | 用户填写的 ShotFun 项目名；未传时 fallback 到 SHOTFUN_PROJECT_CODE / default |
| `taskCode` | — | string | — | `--task-code` | 覆盖 registry 默认 taskCode（高级用法） |
| `input` | — | json | `{}` | `--input` | JSON，合并到 inputParams 并覆盖默认字段，用于传递扩展参数 |
| `wait` | — | flag | `true` | `--wait`<br>negate: `--no-wait` | 阻塞轮询；默认 true，可用 --no-wait 关闭 |
| `dryRun` | — | flag | `false` | `--dry-run` | 不调 OpenAPI，只输出执行计划 |

### 出参 schema

引用通用 schema：`standardTaskOutput`（见顶部「字段说明」节）。

### 失败处理

- 缺凭证 → 立即失败
- 资产组不存在 → asset-create 失败

## 单镜头工作流

**Service**：`scripts/workflows/single-shot-workflow.js` ｜ **CLI**：`scripts/cli/one-shot.js`

> 入参规范为文档说明，runtime 不强制校验（workflow 入口有自定义解析）。

### 适用场景

- 用户输入一句话，同时得到图片和视频
- 短镜头、开场镜头、产品展示镜头
- 已有角色图 / 场景图，快速转视频

### 不适用场景

- 多镜头短剧、分镜脚本、旁白、配音 → 走短剧 workflow（暂未实现）
- 角色多视角一致性 → 先走角色资产包 workflow（暂未实现）
- 只要静态图 → 走 text-to-image

### 入参规范

| 字段 | 必填 | 类型 | 默认值 | CLI flag | 说明 |
| --- | --- | --- | --- | --- | --- |
| `prompt` | ✅ | string | — | `--prompt` | 镜头描述 |
| `projectCode` | ✅ | string | — | `--project-code` | 用户填写的 ShotFun 项目名，未传时 default |
| `projectName` | — | string | — | `--project-name` | 本地归档目录名，未传时与 projectCode 一致 |
| `imageUrl` | — | string | — | `--image-url` | 现有图片 URL，任一存在时跳过图片步骤 |
| `imageRef` | — | string | — | `--image-ref` | 现有 Asset:// 引用 |
| `imageFile` | — | string | — | `--image-file` | 现有本地图片 |
| `imageModel` | — | string | — | `--image-model` | 图片步骤 model；未传时按决策协议选 |
| `videoModel` | — | string | — | `--video-model` | 视频步骤 model；未传时按决策协议选 |
| `budget` | — | enum<low\|balanced\|quality> | `"balanced"` | `--budget` | 预算偏好 |
| `durationSeconds` | — | number | — | `--duration-seconds` | 视频时长 |
| `aspectRatio` | — | string | — | `--aspect-ratio` | 宽高比 |
| `imageResolution` | — | string | — | `--image-resolution` | 图片分辨率 |
| `videoResolution` | — | string | — | `--video-resolution` | 视频分辨率 |

### 出参 schema

引用通用 schema：`workflowOutput`（见顶部「字段说明」节）。

### 失败处理

- 缺 prompt 或必需图片输入 → 立即失败
- 图片步骤成功 / 视频步骤失败 → 保留图片 sidecar，可 --resume 续跑
- 任务失败 / 超时 → 保留失败 sidecar 和 manifest
- workflow 版本与 resume 不一致 → 必须重跑

> 断点续跑：`--resume <run-id>`。校验 registry 版本、workflow 版本、整体输入 hash、每步输入 hash。
