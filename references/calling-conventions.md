---
capability: calling-conventions
service: scripts/core/api-client.js
cli: scripts/cli/*.js
---

# Calling Conventions

ShotFun 所有 service / CLI 共享的统一调用约定。各 capability 的语义、入参、出参、失败处理见 [`model-catalog.md`](./model-catalog.md)；本文件只承担「调用模板 + 通用 CLI 选项 + 环境变量 + 输出 schema」。

## 认证与项目

- 认证：独立安装通过当前工作目录的 `.env.local`、`.shotfun-agent/.env` 或进程环境读取 `SHOTFUN_API_KEY`，OpenAPI 请求把它作为 `X-Api-Key` 发送。支持 Claude Code、Codex、Hermes、OpenClaw 等客户端，不需要 ShotFunClaw 内部脚本。凭证不能写入代码、manifest、日志或 git。检查配置仍不可用时，引导用户前往 [ShotFun API Keys](https://shotfun.cn/dashboard/api-keys) 获取 API Key。
- 项目名称：CLI 通过 `--project-code <project-name>` 传 ShotFun 项目名；未传时读取 `SHOTFUN_PROJECT_CODE`，仍为空则使用 `default`。OpenAPI 字段名仍叫 `projectCode`。
- 本地归档：CLI 通过 `--project-name` 覆盖本地 `shotfun-output/projects/<slug>/` 目录名；未传时读取 `SHOTFUN_PROJECT_NAME`，仍为空则使用 `default`。

输出目录结构详见 [`output-conventions.md`](./output-conventions.md)。

## 环境变量

### 独立安装

先做不产生付费任务的环境检查（不验证远端密钥有效性）：

```bash
node scripts/cli/doctor.js
```

需要查询可用积分时：

```bash
node scripts/cli/account-balance.js
```

通过 `SHOTFUN_OUTPUT_DIR` 或支持该参数的 CLI 的 `--output-dir` 指定输出目录。会员区域默认 `CN`；国际账号设置 `SHOTFUN_REGION=EN`。若桌面宿主提供 `SHOTFUN_AUTH_STATE_PATH` 和 `SHOTFUN_EXPECTED_REGION`，必须同时提供且与登录账号区域一致。不要读取或展示登录 JSON 的原始内容。

Load priority:

1. CLI args
2. `<cwd>/.env.local`
3. `EXTEND.md`
4. env vars
5. `<cwd>/.shotfun-agent/.env`
6. `~/.shotfun-agent/.env`

`.env.local` 和 `.env` 使用普通 `KEY=value` 格式。新用户获取 API Key 后默认写入 `<cwd>/.env.local`，例如 `SHOTFUN_API_KEY=...`；该文件被 `.gitignore` 的 `.env.*` 规则忽略。`EXTEND.md` 支持 YAML front matter 中的 `env:` / `environment:` 字段，也支持顶层大写环境变量键。支持的 `EXTEND.md` 位置为 `<cwd>/.shotfun-agent/EXTEND.md`、`~/.shotfun-agent/EXTEND.md`，其中 cwd 级配置覆盖 home 级配置。`<cwd>/.shotfun-agent/` 已被 git 忽略；不要把包含密钥的 `EXTEND.md` 放到仓库跟踪路径。

必需：

- `SHOTFUN_API_KEY`

可选：

| 变量 | 作用 |
| --- | --- |
| `SHOTFUN_OUTPUT_DIR` | 自定义输出根目录 |
| `SHOTFUN_PROJECT_CODE` | 未传 `--project-code` 时的默认 ShotFun 项目名 |
| `SHOTFUN_REGION` | 独立安装的会员区域，`CN`（默认）或 `EN`；按实际账号区域配置 |
| `SHOTFUN_TIMEOUT_MS` | 单任务轮询超时，默认 1200000 毫秒（20 分钟） |
| `SHOTFUN_POLL_INTERVAL_MS` | 任务轮询间隔 |
| `SHOTFUN_CONCURRENCY` | 工作流并发度上限；未配置时通用工作流默认 50，执行层默认不超过 50 |
| `SHOTFUN_GLOBAL_CONCURRENCY_DIR` | 宿主注入的应用实例私有文件许可目录；未设置时不启用跨子进程共享池 |
| `SHOTFUN_GLOBAL_CONCURRENCY_LIMIT` | 文件许可池总容量；ShotFunClaw 当前固定注入 50，由最多 8 个 Codex 会话动态共享 |
| `SHOTFUN_GLOBAL_CONCURRENCY_OWNER` | 当前 Codex turn 的唯一许可 owner，用于进程退出和 turn 结束时精确清理槽位 |
| `SHOTFUN_DRY_RUN` | 全局开启 dry-run，等价于所有 CLI 追加 `--dry-run` |
| `SHOTFUN_CONFIRM_COST_ABOVE` | 成本超过该 credits 阈值时强制确认 |
| `SHOTFUN_FETCH_REMOTE` | 工作流远程下载预留开关；单能力 `--wait` 任务默认会下载媒体产物 |
| `SHOTFUN_KEEP_RAW` | 保留 `raw/` 目录中的原始响应 |

`SHOTFUN_GLOBAL_CONCURRENCY_*` 是 ShotFunClaw 的内部宿主协议，不是独立 CLI 的常规用户配置。独立 CLI 仍只受本进程 `SHOTFUN_CONCURRENCY` 的默认/最大 50 控制；其他应用实例使用不同目录，不共享槽位。`wait=true` 会持有全局许可直到远端任务终态，`wait=false` 只覆盖创建请求。

## 输出目录解析顺序

1. `SHOTFUN_OUTPUT_DIR`
2. `SKILL.md` 同级目录下 `./shotfun-output/projects/<project-slug>/runs/<run-id>/`
3. 当前目录不可写时使用 `~/ShotFun/outputs/projects/<project-slug>/runs/<run-id>/`

未指定 `--project-name` / `SHOTFUN_PROJECT_NAME` 时 `<project-slug>` 为 `default`。仓库 `.gitignore` 已忽略 `shotfun-output/` 与 `ShotFun/outputs/`；自定义路径由用户自行维护忽略规则。

## 安全约束

- 不提交 `.env.local`、生成资产、响应中的 token 或私有 URL
- OpenAPI 请求体必须通过 JSON 或 `FormData` 结构化提交
- 不用用户输入拼接 shell 命令
- 高成本 workflow 必须先做成本估算，并在超过门槛时要求显式确认（详见 [`../SKILL.md`](../SKILL.md) 模型决策协议第 3 节）

## 通用 CLI 选项

| 选项 | 作用 |
| --- | --- |
| `--wait` | 阻塞轮询直到任务终态（SUCCESS / FAILED）。不传时只返回创建响应。 |
| `--dry-run` | 不调用 OpenAPI，只输出执行计划，用于含糊请求或高成本任务的预演。 |
| `--agent-output` | 单能力 CLI 返回稳定的 `userArtifacts` JSON，剥离原始 `task` 对象。Agent 调用时建议默认带上。 |
| `--input '{"k":"v"}'` | 合并到 `inputParams`，覆盖脚本默认字段，用于传递 registry 未列入的扩展参数。 |
| `--confirm` | 工作流入口使用：表示用户已同意真实执行；未传时部分工作流强制 dry-run。 |
| `--resume <run-id>` | 工作流断点续跑。 |

模型选择不在 CLI 层决定。AI 必须按 [`../SKILL.md`](../SKILL.md) 的「模型决策协议」选 `--model` / `--kind` / `--operation`，可用清单见 [`./model-catalog.md`](./model-catalog.md)。

## OpenAPI 路由

- 提交任务：`POST /open-api/v1/task/create`
- 查询任务：`GET /open-api/v1/task/query/{taskNo}`
- 文件上传：`POST /open-api/v1/file/upload`
- 账号余额：`GET /open-api/v1/account/balance`

## 账号余额 / 积分准绳

付费生成前的积分判断必须使用 ShotFun 积分余额：

```bash
node scripts/cli/account-balance.js
```

该命令使用运行环境中的 `SHOTFUN_API_KEY` / `shotfun_api_key`，请求 `/open-api/v1/account/balance`，并输出：

```json
{
  "ok": true,
  "source": "shotfun-openapi",
  "auth": "SHOTFUN_API_KEY",
  "endpoint": "/open-api/v1/account/balance",
  "credits": 123.45,
  "frozenCredits": 20,
  "parentFrozenCredits": 0,
  "balance": {
    "balance": 143.45,
    "frozenCredits": 20,
    "parentFrozenCredits": 0,
    "effectiveAvailableCredits": 123.45
  }
}
```

`credits` 优先取 OpenAPI 返回的 `effectiveAvailableCredits`，用于表示真实可提交付费任务的可用积分；子账号场景下它包含父账号可用余额。如果后端只返回账面余额和冻结金额，`credits` 会按 `balance - frozenCredits` 计算。`balance.balance` 仍是当前 API Key 所属账号自身账面余额，`frozenCredits` / `parentFrozenCredits` 只用于展示或排查。

客户端会员页、设置页或 `/member/analytics/balance` 返回值只适合 UI 展示，不能作为付费生成的余额判断。只有 `account-balance` 返回的 ShotFun 积分余额确认不足，或真实付费任务接口明确返回积分不足时，才可以告诉用户积分不够。如果查询失败，说“无法确认 ShotFun 积分余额”，不要说“没有积分”。

## 单能力 CLI 标准输出

```json
{
  "ok": true,
  "taskNo": "task-123",
  "status": "SUCCESS",
  "resultUrls": ["https://..."],
  "assetRefs": ["assetId://asset-..."],
  "task": {},
  "category": "image"
}
```

- `resultUrls`：从 `resultUrl` / `resultData` 及嵌套字段递归提取的 HTTP URL。
- `assetRefs`：递归提取的 `assetId://...`、历史 `Asset://...` 或 `asset-...` 引用；SD / Seedance 提交前统一为 `assetId://...`。
- 加 `--agent-output` 后：剥离 `task`，只暴露稳定的 `userArtifacts`。

## 工作流标准输出

```json
{
  "ok": true,
  "runId": "20260514-031211-a1b2c3d4",
  "outputDir": "/abs/path/to/shotfun-output/...",
  "manifest": "/abs/path/to/manifest.json",
  "userArtifacts": [
    { "kind": "video", "name": "video", "url": "https://..." }
  ],
  "cost": { "estimated": 0, "currency": "credits" }
}
```

stdout 只输出最终 JSON。进度、余额、成本摘要、人类可读错误和堆栈只写 stderr 或 `logs/run.jsonl`。

## 各 capability 调用入口

### 图片生成

```js
import { generateImage } from './scripts/services/text-to-image-service.js';

await generateImage({ projectCode, prompt, model, imageUrls, wait: true });
```

```bash
node scripts/cli/image-generate.js --project-code <project-name> --prompt "..." --wait --agent-output
```

带参考图时附 `--image-url <url>` 或 `--image-file <path>`。详见 [`model-catalog.md#图片生成`](./model-catalog.md#图片生成)。

### 视频生成（图生视频）

```js
import { generateVideo } from './scripts/services/image-to-video-service.js';

await generateVideo({ projectCode, prompt, imageUrls, model, aspectRatio: '16:9', wait: true });
```

```bash
node scripts/cli/video-generate.js --project-code <project-name> --prompt "..." --image-url <url> --aspect-ratio 16:9 --wait --agent-output
```

`--asset-mode` 取值 `asset` / `direct-url` / `none`。支持报白的 SD / Seedance 模型默认 `asset`，其余模型默认 `none`。SD2.0 系列统一使用 `sd20_asset_create`，SD2.5 使用 `sd25_asset_create`；不先创建资产组，不发送 `groupId`。真人参考图片/视频须先报白，再提交 `assetId://...` 引用；历史 `Asset://...`、原始 `--input` 和预报白缓存中的旧引用会在提交前转换。

视频模型、taskCode、价格、分辨率和输入约束同步自 ShotFun Core `2026.10.23.1`，当前完整列表见 [`model-catalog.md#视频生成图生视频`](./model-catalog.md#视频生成图生视频)。`sd2_mini_720p_discount` 不支持参考视频；`wanx-3.0` 和 `wanx-3.0-discount-720p` 固定 720P、支持 4–30 秒；`minimax-h3-768p-cheap` 保留历史 key，实际固定输出 720P。

SD2.5 标准版按生成时长收取 375 积分/秒，并对每次请求的全部参考视频总时长另收 75 积分/秒；复用同一视频的每次请求均计费。成本估算必须提供参考视频时长，不能只报生成费用。单镜头工作流使用 `videoInput.videoUrls` 时，将已探测的总时长写入 `videoInput.referenceVideoDurationSeconds`（CLI 的 `--video-input` JSON）；该字段只参与本地估算，不提交后端。缺少有效参考视频时长时停止报价。

短剧/转绘的 EP/GROUP 提交保护与源服务一致，需使用对应业务工作流的 `generate-video-groups.mjs`；这些业务脚本不包含在本仓库中。普通单能力视频生成使用上述 CLI。

### 音频 / TTS

```js
import { generateAudio } from './scripts/services/audio-generation-service.js';

await generateAudio({
  projectCode,
  kind: 'seed-audio',
  prompt: '沉稳和蔼的长老说道：你可愿入我仙门，做我弟子！',
  durationSeconds: 5,
  imageUrls: ['https://example.com/character.png'],
  wait: true,
});
await generateAudio({ projectCode, text, durationSeconds: 5, wait: true });
await generateAudio({ projectCode, model: 'seed_audio', voiceUrl, text, durationSeconds: 5, language: 'zh', wait: true });
```

```bash
node scripts/cli/audio-generate.js --project-code <project-name> --kind seed-audio --prompt "参考音频，讲话内容是：王林，你可想出去历练" --duration-seconds 5 --audio-url <url> --wait
node scripts/cli/audio-generate.js --project-code <project-name> --model seed_audio --text "..." --duration-seconds 5 --wait
node scripts/cli/audio-generate.js --project-code <project-name> --model seed_audio --voice-url <url> --text "..." --duration-seconds 5 --language zh --wait
```

普通音频生成和声音克隆（参考音频生成）默认使用 `seed_audio`。CLI kind 为 `seed-audio`（兼容 `seed_audio`），也可显式传 `--model seed_audio`。service 会按当前会员区域自动路由；支持只传 prompt，或把 `--text` 转为包含准确口播稿的 prompt。通过 `--image-url` / `--audio-url` 添加参考素材；`--voice-url` 会合并到 `audioUrls`。输出优先读取 `resultData.resultUrl`，并将 MP3 归一为音频产物。

价格为 **5 积分/秒，即人民币 0.02 元/秒**。成本按目标生成时长估算，不按调用次数估算；例如 5 秒为 25 积分、0.10 元。默认目标时长为 5 秒，长稿需分段并确认时长边界，不能假定单次任务支持任意长度。参考声音须获得授权；此模式不保证返回可复用的音色 ID。

只有显式选择 `--kind single` / `--kind preview` 时才使用音色目录。音色列表放在 `references/voice_<platform>.json`，格式见 [`voice-catalog-format.md`](./voice-catalog-format.md)。传 `--voice-platform` 和可选 `--voice-id`；未指定 ID 时从该平台推荐默认音色。Seed Audio 不使用目录音色 ID，`--voice-name` 仅作为声音描述。

旧服务 `kind=clone-direct` 对应 Worker 的 `qwencosy_clone_direct`，仅在用户显式选择时使用（可选择 CosyVoice 子模型），不作为默认克隆入口。旧 `kind=clone` 两步任务链也仅显式调用。

详见 [`model-catalog.md#音频--tts`](./model-catalog.md#音频--tts)。

### 视频处理

```js
import { processVideo } from './scripts/services/video-processing-service.js';

await processVideo({ projectCode, operation: 'subtitle-remove', videoUrl, wait: true });
```

```bash
node scripts/cli/video-process.js --project-code <project-name> --operation subtitle-remove --video-url <url> --wait --agent-output
```

详见 [`model-catalog.md#视频处理`](./model-catalog.md#视频处理)。

### 项目素材

```bash
node scripts/cli/project-assets.js --project-code <project-name> --action asset-group-create --name "Hero refs" --wait
node scripts/cli/project-assets.js --project-code <project-name> --action asset-create --group-id 123 --url <url> --name hero --asset-type Image --wait
node scripts/cli/project-assets.js --project-code <project-name> --action asset-create --group-id 123 --file ./voice.m4a --name voice --asset-type Audio --wait
```

详见 [`model-catalog.md#项目素材`](./model-catalog.md#项目素材)。

### 单镜头工作流

```bash
node scripts/cli/one-shot.js --project-code <project-name> --prompt "..." --confirm
node scripts/cli/run-workflow.js --workflow single-shot --project-code <project-name> --prompt "..." --image-url <url> --confirm
```

详见 [`model-catalog.md#单镜头工作流`](./model-catalog.md#单镜头工作流)。

### 视频分析与 ASR

```bash
node scripts/cli/video-analyze.js --video-url https://example.com/input.mp4 --dry-run
node scripts/cli/video-analyze.js --video-file ./input.mp4 --prompt-file references/prompts/video_understanding.v2.prompt.md --wait --agent-output
node scripts/cli/asr-transcribe.js --audio-url https://example.com/input.wav --dry-run
node scripts/cli/asr-transcribe.js --video-file ./input.mp4
```

视频分析未指定 prompt/prompt-file 时使用后端默认分析，不自动启用结构化提示词。需要结构化镜头分析时显式传 `--prompt-file`。本地视频代理需要 `ffmpeg` / `ffprobe`；长视频可按 catalog 参数分段。ASR CLI 真实执行会等待任务、归档转录与时间戳，不接受通用 `--wait` 或 `--agent-output`。

### 字幕生成与烧录

```bash
node scripts/cli/run-workflow.js --workflow video-subtitle --video-url https://example.com/input.mp4 --storyboard-text "Hello" --dry-run
```

先规划并确认成本，再用 `--confirm` 执行。工作流按 ASR → SRT → 本地字幕烧录处理，支持原有字幕输入和恢复；烧录需要 `ffmpeg` / `ffprobe`。模型和入参见 catalog 的「字幕生成」节。

### 批量执行

```bash
node scripts/cli/batch-run.js --capability text-to-image --items ./items.json --project-code demo --concurrency 3
```

`items.json` 是 service 入参对象数组；预演时每项设置 `dryRun: true`。批量 CLI 没有全局 `--dry-run`，会按每项配置执行，真实批处理前须确认总成本。使用 `--resume <run-id>` 恢复相同批次，成功且输入未变化的项会跳过。远端已创建任务但轮询失败时，记录 `taskNo` 并通过 service 的 `resumeTaskNo` 恢复原任务，避免重复创建扣费。

### 文本任务

```js
import { runChatTask } from './scripts/services/chat-task-service.js';

await runChatTask({ projectCode: 'demo', taskCode: '<existing-backend-task-code>', content: '...', dryRun: true });
```

本服务编码 `userMessage` 为 UTF-8 base64，固定 `type=chat`。它不自带通用文本模型目录或可猜测的 taskCode，必须由已配置工作流提供有效后端 taskCode。未知任务使用低层 CLI 时同样不能编造模型或报价。

### 结构化产物保存

```bash
node scripts/cli/save-artifact.js --project-root ./project --output-path <canonical-project-relative-path> --content-file ./approved-storyboard.json --base-sha256 <current-file-sha256>
```

仅支持 `references/artifact-contracts/` 与项目 `.shotfun/project_manifest.json` 定义的规范产物路径，不是任意文件写入器。修改分镜必须提供当前文件哈希；影响已有视频的修改须确认后传 `--confirm-video-impact`。保存器执行校验、备份、追踪及下游失效处理。补镜 API 见 `scripts/services/supplement-video-service.js`，视频拼接 API 见 `scripts/media/compatible-video-assembly.js`；这些 helper 不等于已安装短剧/转绘业务工作流。

服务保留短剧/转绘项目的生产保护：检测到这些项目中的分组视频或资产生成时，必须经相应已安装工作流 wrapper 调用。此仓库不附带这些业务 wrapper，不要伪造 workflow 标识或绕过保护。

已有时间段数组（`start` / `end` / `text`）可用 `python3 scripts/cli/subtitle-segments-to-srt.py ./segments.json` 在本地转换为同目录 `.srt`，不调用付费 API；需要 Python 3.9 或更高版本。
