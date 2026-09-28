import { ShotFunOpenApiError, extractTaskNo } from "../core/api-client.js";
import { resolveCurrentMemberRegion } from "../core/member-region.js";
import { normalizeInputs } from "../core/schema-runtime.js";
import {
  applyTaskInputRules,
  resolveTaskPreset,
} from "../core/task-registry.js";
import {
  AUDIO_TASKS,
  createClient,
  formatTaskOutput,
  makeStructuredFailureError,
  resolveProjectCode,
  runTask,
} from "../core/shotfun-service.js";
import { buildUserArtifacts } from "../core/workflow-runtime.js";
import { extractResultPayload } from "../core/result-adapter.js";
import { buildInputParams } from "./input-params.js";
import { resolveVoice } from "./voice-catalog.js";

/**
 * 音频生成服务。
 *
 * 支持单句 TTS、两步音色克隆、克隆直生成、音色预览、音色列表和任务配音请求。
 * 入参 schema 见 capability-schema.js#audio-generation；conditional required 校验由 schema-runtime 处理。
 */
export const SERVICE_VERSION = "2026.07.29";

/**
 * 生成或规划音频任务。
 */
export async function generateAudio(options, deps = {}) {
  const normalized = normalizeInputs("audio-generation", options);
  if (!AUDIO_TASKS[normalized.kind])
    throw new ShotFunOpenApiError(`Unknown audio kind: ${normalized.kind}`);
  if (normalized.kind === "seed-audio")
    return await generateSeedAudio(normalized, deps);
  if (normalized.kind === "clone")
    return await generateClonedAudio(normalized, deps);
  if (normalized.kind === "clone-direct")
    return await generateCloneDirectAudio(normalized, deps);
  validateVoiceSelector(normalized);
  const voice = await resolveVoice(normalized);
  const taskCode = normalized.taskCode || AUDIO_TASKS[normalized.kind];
  const inputParams = buildInputParams(
    "audio",
    applyResolvedVoice(normalized, voice),
  );

  return await runTask({
    client: normalized.dryRun ? undefined : deps.client || createClient(),
    projectCode: normalized.projectCode,
    taskCode,
    inputParams,
    wait: normalized.wait,
    dryRun: normalized.dryRun,
    meta: {
      category: "audio",
      ...(voice ? { voice } : {}),
    },
  });
}

async function generateSeedAudio(options, deps = {}) {
  const preset = resolveAudioTaskPreset(options.kind, options, deps);
  const taskCode = options.taskCode || preset.taskCode;
  const inputParams = applyTaskInputRules(
    preset,
    buildInputParams("seed-audio", options),
  );

  return await runTask({
    client: options.dryRun ? undefined : deps.client || createClient(),
    projectCode: options.projectCode,
    taskCode,
    inputParams,
    wait: options.wait,
    dryRun: options.dryRun,
    onTaskSubmitted: options.onTaskSubmitted,
    resumeTaskNo: options.resumeTaskNo,
    meta: {
      category: "audio",
      kind: "seed-audio",
      taskCode,
      region: preset.region,
      serviceVersion: SERVICE_VERSION,
    },
  });
}

function resolveAudioTaskPreset(kind, normalized, deps = {}) {
  let preset;
  try {
    preset = resolveTaskPreset("audio", kind);
  } catch {
    throw new ShotFunOpenApiError(`Unknown audio kind: ${kind}`);
  }
  if (normalized.taskCode) return preset;
  if (!preset.taskCodeByRegion) return preset;

  const resolveMemberRegion =
    deps.resolveMemberRegion || resolveCurrentMemberRegion;
  try {
    const region = resolveMemberRegion({
      environment: deps.environment,
      readAuthState: deps.readAuthState,
    });
    return resolveTaskPreset("audio", kind, { region });
  } catch (error) {
    throw new ShotFunOpenApiError(error?.message || String(error));
  }
}

async function generateClonedAudio(options, deps = {}) {
  const projectCode = resolveProjectCode(options.projectCode);
  const cloneTaskCode = options.cloneTaskCode || AUDIO_TASKS.clone;
  const ttsTaskCode =
    options.ttsTaskCode || options.taskCode || AUDIO_TASKS.single;
  const cloneInputParams = buildInputParams("audio-clone", options);
  const ttsBaseOptions = {
    ...options,
    kind: "single",
    voiceId: "<voiceId from clone result>",
    voiceName: undefined,
    voicePlatform: undefined,
  };
  const plannedTtsInputParams = buildInputParams("audio", ttsBaseOptions);

  if (options.dryRun) {
    return {
      ok: true,
      dryRun: true,
      category: "audio",
      kind: "clone",
      clonePlan: {
        request: {
          projectCode,
          taskCode: cloneTaskCode,
          inputParams: cloneInputParams,
        },
      },
      ttsPlan: {
        request: {
          projectCode,
          taskCode: ttsTaskCode,
          inputParams: plannedTtsInputParams,
        },
      },
    };
  }

  const client = deps.client || createClient();
  const cloneTask = await client.createTaskAndWait({
    projectCode,
    taskCode: cloneTaskCode,
    inputParams: cloneInputParams,
  });
  const cloneTaskOutput = formatTaskOutput(cloneTask, {
    category: "audio",
    kind: "voice-clone",
  });
  const cloneVoiceId = extractCloneVoiceId(cloneTask);
  if (!cloneVoiceId) {
    throw new ShotFunOpenApiError(
      "Clone task result did not include resultData.voiceId.",
      cloneTask,
    );
  }

  const ttsInputParams = buildInputParams("audio", {
    ...ttsBaseOptions,
    voiceId: cloneVoiceId,
  });
  let output;
  try {
    output = await runTask({
      client,
      projectCode,
      taskCode: ttsTaskCode,
      inputParams: ttsInputParams,
      wait: options.wait,
      dryRun: false,
      meta: {
        category: "audio",
        kind: "clone",
        cloneVoiceId,
        cloneTask: cloneTaskOutput,
      },
    });
  } catch (error) {
    throw makeStructuredFailureError(
      formatCloneFailureOutput({
        error,
        projectCode,
        cloneTaskCode,
        ttsTaskCode,
        cloneInputParams,
        ttsInputParams,
        cloneTaskOutput,
        cloneVoiceId,
      }),
    );
  }
  return output;
}

async function generateCloneDirectAudio(options, deps = {}) {
  const language =
    options.language && options.language !== "auto" ? options.language : "zh";
  const taskCode = options.taskCode || AUDIO_TASKS["clone-direct"];
  const inputParams = buildInputParams("audio-clone-direct", {
    ...options,
    language,
  });

  return await runTask({
    client: options.dryRun ? undefined : deps.client || createClient(),
    projectCode: options.projectCode,
    taskCode,
    inputParams,
    wait: options.wait,
    dryRun: options.dryRun,
    meta: {
      category: "audio",
      kind: "clone-direct",
    },
  });
}

function extractCloneVoiceId(task) {
  const payload = extractResultPayload(task);
  return typeof payload.voiceId === "string" && payload.voiceId.length
    ? payload.voiceId
    : undefined;
}

function formatCloneFailureOutput({
  error,
  projectCode,
  cloneTaskCode,
  ttsTaskCode,
  cloneInputParams,
  ttsInputParams,
  cloneTaskOutput,
  cloneVoiceId,
}) {
  const cloneUserArtifacts = buildUserArtifacts([
    {
      name: "voice-clone",
      resultUrls: cloneTaskOutput.resultUrls,
      assetRefs: cloneTaskOutput.assetRefs,
      textArtifacts: cloneTaskOutput.textArtifacts,
    },
  ]);
  return {
    ok: false,
    status: "partial_failed",
    category: "audio",
    kind: "clone",
    summary: { total: 2, succeeded: 1, failed: 1 },
    cloneVoiceId,
    tasks: [
      {
        index: 0,
        name: "voice-clone",
        status: "succeeded",
        taskNo: cloneTaskOutput.taskNo,
        taskCode: cloneTaskCode,
        inputParams: cloneInputParams,
        userArtifacts: cloneUserArtifacts,
      },
      {
        index: 1,
        name: "cloned-tts",
        status: "failed",
        taskCode: ttsTaskCode,
        projectCode,
        taskNo: extractTaskNo(error.details),
        inputParams: ttsInputParams,
        error: error.message,
        details: error.details,
      },
    ],
    userArtifacts: cloneUserArtifacts,
    failures: [
      {
        index: 1,
        name: "cloned-tts",
        taskCode: ttsTaskCode,
        taskNo: extractTaskNo(error.details),
        error: error.message,
        details: error.details,
      },
    ],
    error: error.message,
    details: error.details,
  };
}

function validateVoiceSelector(options) {
  if (options.kind === "list") return;
  if (options.voiceId || options.voiceName || options.voicePlatform) return;
  throw new ShotFunOpenApiError(
    "Missing voice selector. Provide --voice-platform for automatic recommendation, or pass --voice-id / --voice-name.",
  );
}

function applyResolvedVoice(options, voice) {
  if (!voice) return options;
  return {
    ...options,
    voiceId: voice.id,
    voiceName: voice.name,
    voicePlatform: voice.platform,
    language:
      options.language === "auto" && voice.language
        ? voice.language
        : options.language,
  };
}
