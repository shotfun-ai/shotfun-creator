import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ShotFunOpenApiError, extractTaskNo } from '../core/api-client.js';
import { normalizeInputs } from '../core/schema-runtime.js';
import { applyTaskInputRules } from '../core/task-registry.js';
import { VIDEO_ANALYSIS_MODELS, createClient, runTask, uploadFiles } from '../core/shotfun-service.js';
import { buildInputParams } from './input-params.js';
import {
  DEFAULT_ANALYSIS_UNIT_DURATION_SECONDS,
  DEFAULT_ANALYSIS_UNIT_OVERLAP_SECONDS,
  generateAnalysisProxy,
  planAnalysisProxy,
  planAnalysisUnits,
  probeVideoFacts,
} from './video-analysis-proxy.js';

export const SERVICE_VERSION = '2026.06.27';
export const VIDEO_UNDERSTANDING_SCHEMA_VERSION = 'video_understanding.v2';
export const VIDEO_UNDERSTANDING_PROMPT_VERSION = 'video_understanding.v2.prompt';

const SERVICE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_VIDEO_UNDERSTANDING_PROMPT_PATH = path.resolve(
  SERVICE_DIR,
  '../../references/prompts/video_understanding.v2.prompt.md',
);

export async function analyzeVideo(options, deps = {}) {
  const normalized = normalizeInputs('video-analysis', options);
  const preset = VIDEO_ANALYSIS_MODELS[normalized.model];
  if (!preset) throw new ShotFunOpenApiError(`Unknown video analysis model: ${normalized.model}`);

  if (shouldAnalyzeInParts(normalized)) {
    const sourceFacts = await resolveSourceVideoFacts(normalized, deps);
    const unitDuration = normalized.analysisUnitDurationSec || DEFAULT_ANALYSIS_UNIT_DURATION_SECONDS;
    if (sourceFacts.durationSeconds > unitDuration || deps.partsOnly === true) {
      return await analyzeVideoInParts(
        {
          ...normalized,
          sourceDurationSeconds: sourceFacts.durationSeconds,
          sourceAspectRatio: normalized.sourceAspectRatio || sourceFacts.aspectRatio,
        },
        deps,
      );
    }
  }

  return await analyzeSingleVideo(normalized, deps);
}

async function analyzeSingleVideo(normalized, deps = {}) {
  const preset = VIDEO_ANALYSIS_MODELS[normalized.model];
  const client = normalized.dryRun ? undefined : deps.client || createClient();
  const analysisVideo = await resolveAnalysisVideo(normalized, {
    ...deps,
    client,
  });
  const prompt = await resolveAnalysisPrompt(normalized, analysisVideo.metadata, deps, deps.analysisPart);
  const videoUrls = [analysisVideo.videoUrl];
  const inputParams = applyTaskInputRules(
    preset,
    buildInputParams('video-analysis', {
      prompt: prompt.text,
      videoUrls,
      input: normalized.input,
    }),
  );

  // Preserve the resolved prompt as the first section; only service-owned slice context may follow it.
  inputParams.prompt = prompt.text;
  inputParams.videoUrls = cleanList(inputParams.videoUrls);
  assertSingleVideoUrl(inputParams.videoUrls);

  return await runTask({
    client,
    projectCode: normalized.projectCode,
    taskCode: normalized.taskCode || preset.taskCode,
    inputParams,
    wait: normalized.wait,
    dryRun: normalized.dryRun,
    resumeTaskNo:
      deps.resumeTaskNo || deps.resumeTaskNos?.[deps.analysisPart?.partId || normalized.analysisUnitId || 'full'],
    onTaskSubmitted:
      typeof deps.onTaskSubmitted === 'function'
        ? async (submission) =>
            deps.onTaskSubmitted({
              ...submission,
              partId: deps.analysisPart?.partId || normalized.analysisUnitId || 'full',
              analysisUnitId: normalized.analysisUnitId,
            })
        : undefined,
    meta: {
      category: 'video-analysis',
      model: normalized.model,
      schemaVersion: VIDEO_UNDERSTANDING_SCHEMA_VERSION,
      promptVersion: prompt.metadata.promptVersion,
      promptSource: prompt.metadata.promptSource,
      promptFile: prompt.metadata.promptFile,
      promptHash: prompt.metadata.promptHash,
      sourceFileId: normalized.sourceFileId || normalized.videoFile || analysisVideo.videoUrl,
      analysisVideo: analysisVideo.metadata,
    },
  });
}

async function analyzeVideoInParts(normalized, deps = {}) {
  const sourceDurationSeconds = Number(normalized.sourceDurationSeconds);
  const analysisUnits = planAnalysisUnits({
    ...normalized,
    sourceDurationSeconds,
    analysisUnitDurationSec: normalized.analysisUnitDurationSec || DEFAULT_ANALYSIS_UNIT_DURATION_SECONDS,
    analysisUnitOverlapSec: normalized.analysisUnitOverlapSec || DEFAULT_ANALYSIS_UNIT_OVERLAP_SECONDS,
  });
  if (analysisUnits.length <= 1 && deps.partsOnly !== true) {
    return await analyzeSingleVideo(normalized, deps);
  }

  const concurrency = Math.max(1, Math.floor(Number(normalized.analysisConcurrency || 10)));
  const execution = await runWithConcurrency(
    analysisUnits,
    concurrency,
    async (unit) => {
      const completedPart =
        typeof deps.loadCompletedAnalysisPart === 'function'
          ? await deps.loadCompletedAnalysisPart(unit)
          : undefined;
      if (completedPart?.videoUnderstanding) {
        return {
          partId: unit.partId,
          analysisUnitId: unit.analysisUnitId,
          unit,
          output: completedPart.output || {
            taskNo: completedPart.taskNo,
            status: completedPart.status || 'SUCCESS',
          },
          videoUnderstanding: completedPart.videoUnderstanding,
          jsonRecovery: completedPart.jsonRecovery,
          reused: true,
        };
      }
      const unitOptions = {
        ...normalized,
        analysisUnitId: unit.analysisUnitId,
        unitStartOffsetSec: unit.startSeconds,
        unitEndOffsetSec: unit.endSeconds,
        sourceDurationSeconds,
        analysisProxyPath: undefined,
      };
      const result = await analyzeSingleVideo(unitOptions, {
        ...deps,
        analysisPart: unit,
        resumeTaskNo: deps.resumeTaskNos?.[unit.partId],
      });
      const parsedPart = await parseVideoUnderstandingFromResult(result, { normalized, unit }, deps);
      const videoUnderstanding = parsedPart?.payload
        ? rebaseVideoUnderstandingPartTimeline(parsedPart.payload, unit)
        : undefined;
      return {
        partId: unit.partId,
        analysisUnitId: unit.analysisUnitId,
        unit,
        output: result,
        videoUnderstanding,
        jsonRecovery: parsedPart?.jsonRecovery,
      };
    },
    { shouldStop: isInsufficientBalanceError },
  );
  const partResults = execution.results;
  if (execution.failures.length) {
    throw buildVideoAnalysisPartsError({
      normalized,
      analysisUnits,
      partResults,
      failures: execution.failures,
      skippedUnits: execution.skippedItems,
    });
  }
  partResults.sort((left, right) => left.unit.index - right.unit.index);
  const materializedAnalysisUnits = enrichAnalysisUnits(analysisUnits, partResults);

  const mergedVideoUnderstanding =
    deps.partsOnly === true
      ? undefined
      : mergeVideoUnderstandingParts({
          normalized,
          sourceDurationSeconds,
          analysisUnits: materializedAnalysisUnits,
          partResults,
        });
  const outputPaths = normalized.analysisOutputDir
    ? await writeAnalysisOutputs(normalized.analysisOutputDir, {
        analysisUnits: materializedAnalysisUnits,
        partResults,
        mergedVideoUnderstanding,
        partsOnly: deps.partsOnly === true,
      })
    : undefined;

  const firstPart = partResults[0]?.output || {};
  const text = JSON.stringify(mergedVideoUnderstanding, null, 2);
  return cleanObject({
    ok: true,
    category: 'video-analysis',
    kind: 'split-video-analysis',
    model: normalized.model,
    schemaVersion: VIDEO_UNDERSTANDING_SCHEMA_VERSION,
    promptVersion: firstPart.promptVersion || VIDEO_UNDERSTANDING_PROMPT_VERSION,
    promptSource: firstPart.promptSource,
    promptFile: firstPart.promptFile,
    promptHash: firstPart.promptHash,
    sourceFileId: normalized.sourceFileId || normalized.videoFile,
    analysisUnits: materializedAnalysisUnits,
    partResults: partResults.map((part) =>
      cleanObject({
        partId: part.partId,
        analysisUnitId: part.analysisUnitId,
        unit: part.unit,
        taskNo: part.output?.taskNo,
        status: part.output?.status,
        analysisVideo: part.output?.analysisVideo,
        promptHash: part.output?.promptHash,
        parsed: Boolean(part.videoUnderstanding),
        reused: part.reused === true,
        jsonRecovery: part.jsonRecovery,
      }),
    ),
    ...(mergedVideoUnderstanding ? { mergedVideoUnderstanding } : {}),
    outputPaths,
    ...(mergedVideoUnderstanding
      ? {
          result: { type: 'json', content: mergedVideoUnderstanding },
          textArtifacts: [{ name: 'video_understanding.json', text }],
        }
      : {}),
    dryRun: normalized.dryRun ? true : undefined,
    request: normalized.dryRun
      ? {
          split: true,
          analysisUnits,
          requests: partResults.map((part) => part.output?.request).filter(Boolean),
        }
      : undefined,
  });
}

function enrichAnalysisUnits(analysisUnits, partResults) {
  const partById = new Map(partResults.map((part) => [part.partId, part]));
  return analysisUnits.map((unit) => {
    const part = partById.get(unit.partId);
    const analysisVideo = part?.output?.analysisVideo || {};
    return cleanObject({
      ...unit,
      proxyLocalPath: analysisVideo.localPath,
      proxyRemoteUrl: analysisVideo.remoteUrl,
      remoteUrlSource: analysisVideo.remoteUrlSource,
      uploadPath: analysisVideo.uploadPath,
      taskNo: part?.output?.taskNo,
      status: part?.output?.status || (part?.output?.dryRun ? 'DRY_RUN' : undefined),
      parsed: Boolean(part?.videoUnderstanding),
      partPath: `parts/video_understanding.${unit.partId}.json`,
    });
  });
}

function shouldAnalyzeInParts(normalized) {
  if (normalized.splitAnalysis === false) return false;
  if (cleanList(normalized.videoUrls).length > 0) return false;
  if (!String(normalized.videoFile || '').trim()) return false;
  return true;
}

async function resolveSourceVideoFacts(normalized, deps = {}) {
  const explicitDuration = Number(normalized.sourceDurationSeconds);
  if (Number.isFinite(explicitDuration) && explicitDuration > 0) {
    return {
      durationSeconds: explicitDuration,
      aspectRatio: normalized.sourceAspectRatio,
    };
  }
  const probe = deps.probeVideoFacts || probeVideoFacts;
  try {
    return await probe(normalized.videoFile);
  } catch (error) {
    if (deps.probeVideoFacts) throw error;
    return {
      durationSeconds: explicitDuration,
      aspectRatio: normalized.sourceAspectRatio,
    };
  }
}

async function resolveAnalysisPrompt(normalized, analysisVideo, deps = {}, analysisPart = {}) {
  const inlinePrompt = String(normalized.prompt || '').trim();
  let promptText;
  let metadata;
  if (inlinePrompt) {
    promptText = normalized.prompt;
    metadata = {
      promptVersion: 'custom.inline',
      promptSource: 'inline',
    };
  } else if (!normalized.promptFile) {
    promptText = '分析视频';
    metadata = {
      promptVersion: 'backend.default',
      promptSource: 'backend',
    };
  } else {
    const promptFile = path.resolve(normalized.promptFile);
    const readPromptFile = deps.readPromptFile || readFile;
    let filePrompt;
    try {
      filePrompt = await readPromptFile(promptFile, 'utf8');
    } catch (error) {
      throw new ShotFunOpenApiError(`Unable to read video analysis prompt file: ${promptFile}`, {
        cause: error.message,
        promptFile,
      });
    }
    if (!String(filePrompt || '').trim()) {
      throw new ShotFunOpenApiError(`Video analysis prompt file is empty: ${promptFile}`);
    }
    promptText = appendRuntimeContext(filePrompt, normalized, analysisVideo);
    metadata = {
      promptVersion: 'custom.file',
      promptSource: 'file',
      promptFile,
    };
  }

  const sliceContext = buildSliceAnalysisContext(normalized, analysisPart);
  const hasLocalAnalysisVideo = analysisVideo?.kind && analysisVideo.kind !== 'remote_url';
  if (!sliceContext && metadata.promptSource === 'backend' && hasLocalAnalysisVideo) {
    promptText = appendRuntimeContext(promptText, normalized, analysisVideo);
    metadata = {
      ...metadata,
      promptVersion: `${metadata.promptVersion}.runtime-context.v1`,
      promptSource: `${metadata.promptSource}+runtime-context`,
    };
  }
  const renderedPrompt = sliceContext ? appendSliceAnalysisContext(promptText, sliceContext) : promptText;
  return {
    text: renderedPrompt,
    metadata: {
      ...metadata,
      promptVersion: sliceContext ? `${metadata.promptVersion}.slice-context.v1` : metadata.promptVersion,
      promptSource: sliceContext ? `${metadata.promptSource}+runtime-context` : metadata.promptSource,
      promptHash: sha256(renderedPrompt),
    },
  };
}

function appendRuntimeContext(promptText, normalized, analysisVideo) {
  const runtimeContext = cleanObject({
    schemaVersion: VIDEO_UNDERSTANDING_SCHEMA_VERSION,
    promptVersion: VIDEO_UNDERSTANDING_PROMPT_VERSION,
    episodeId: normalized.episodeId,
    sourceFileId: normalized.sourceFileId || normalized.videoFile || analysisVideo?.remoteUrl,
    analysisUnitId: normalized.analysisUnitId,
    model: normalized.model,
    durationSeconds: normalized.sourceDurationSeconds,
    aspectRatio: normalized.sourceAspectRatio,
    unitTimeRange: cleanObject({
      unitStartOffsetSec: normalized.unitStartOffsetSec,
      unitEndOffsetSec: normalized.unitEndOffsetSec,
      sourceStartSeconds: normalized.unitStartOffsetSec,
      sourceEndSeconds: normalized.unitEndOffsetSec,
    }),
    analysisVideo,
  });
  return [
    closeDanglingCodeFence(String(promptText || '').trimEnd()),
    '',
    '## Runtime Context',
    'Use these runtime values exactly for matching top-level JSON fields when present. Do not copy placeholder values from the schema example over these values.',
    '',
    '```json',
    JSON.stringify(runtimeContext, null, 2),
    '```',
    '',
  ].join('\n');
}

function buildSliceAnalysisContext(normalized, analysisPart) {
  const sourceStartSeconds = numberValue(normalized.unitStartOffsetSec);
  const sourceEndSeconds = numberValue(normalized.unitEndOffsetSec);
  if (!Number.isFinite(sourceStartSeconds) || !Number.isFinite(sourceEndSeconds)) return undefined;
  if (sourceEndSeconds <= sourceStartSeconds) return undefined;
  const clipDurationSeconds = roundSeconds(sourceEndSeconds - sourceStartSeconds);
  const sourceDurationSeconds = numberValue(normalized.sourceDurationSeconds);
  return {
    analysisUnitId: normalized.analysisUnitId,
    timeBase: 'slice_local',
    sourceStartSeconds: roundSeconds(sourceStartSeconds),
    sourceEndSeconds: roundSeconds(sourceEndSeconds),
    clipDurationSeconds,
    overlapBeforeSeconds: roundSeconds(numberValue(analysisPart?.overlapBeforeSeconds) || 0),
    isFinalSlice: Number.isFinite(sourceDurationSeconds) && Math.abs(sourceEndSeconds - sourceDurationSeconds) <= 0.01,
  };
}

function appendSliceAnalysisContext(backendPrompt, context) {
  const duration = context.clipDurationSeconds;
  return [
    backendPrompt,
    '',
    '## 当前视频切片时间约束',
    `你看到的是原片 ${context.sourceStartSeconds}-${context.sourceEndSeconds} 秒的切片。`,
    `本切片实际时长为 ${duration} 秒，输出必须使用 0-${duration} 秒的切片局部时间。`,
    `开头 ${context.overlapBeforeSeconds} 秒与上一切片重叠，但仍须完整分析；客户端会负责去重。`,
    '原片全局时间只用于理解切片位置，禁止直接写入 shots 的时间字段。',
    '',
    '```json',
    JSON.stringify({ analysisContext: context }, null, 2),
    '```',
    '',
    '输出时间轴必须满足：',
    `1. 第一个 shot 的 timeRange.startSeconds 必须严格等于 0。`,
    `2. 最后一个 shot 的 timeRange.endSeconds 必须严格等于 ${duration}。`,
    '3. 相邻 shots 必须首尾相接，不得出现时间空洞。',
    '4. 每个 shot 的 durationSeconds 必须等于 endSeconds - startSeconds。',
    `5. unitTimeRange 使用局部时间：sourceStartSeconds=0，sourceEndSeconds=${duration}。`,
    `6. 如果最后没有新剪辑，延长最后一个 shot 到 ${duration}；如果尾部是黑场、静帧或转场，则单独建立尾部 shot。`,
    '7. 只输出合法 JSON，不输出解释文字或 Markdown 代码围栏。',
    '',
  ].join('\n');
}

async function resolveAnalysisVideo(normalized, deps = {}) {
  const videoUrls = cleanList(normalized.videoUrls);
  const hasUrl = videoUrls.length > 0;
  const hasFile = Boolean(String(normalized.videoFile || '').trim());
  if (hasUrl && hasFile) {
    throw new ShotFunOpenApiError(
      'video-analysis requires either exactly one --video-url or one --video-file, not both.',
    );
  }
  if (hasUrl) {
    assertSingleVideoUrl(videoUrls);
    return {
      videoUrl: videoUrls[0],
      metadata: {
        kind: 'remote_url',
        remoteUrl: videoUrls[0],
        remoteUrlSource: 'provided',
      },
    };
  }
  if (!hasFile) {
    throw new ShotFunOpenApiError('video-analysis requires exactly one --video-url or one --video-file.');
  }

  if (normalized.dryRun) {
    const proxy = planAnalysisProxy(normalized);
    const remoteUrl = `https://<uploaded-analysis-proxy:${proxy.localPath}>`;
    return {
      videoUrl: remoteUrl,
      metadata: {
        ...proxy,
        remoteUrl,
        remoteUrlSource: 'shotfun-file-service',
        uploadPath: normalized.uploadPath || 'video-analysis',
      },
    };
  }

  const createProxy = deps.generateAnalysisProxy || generateAnalysisProxy;
  const uploader = deps.uploadFiles || uploadFiles;
  const proxy = await createProxy(normalized);
  const upload = await uploader(deps.client, [proxy.localPath], normalized.uploadPath || 'video-analysis');
  const remoteUrl = upload.urls?.[0];
  if (!remoteUrl) throw new ShotFunOpenApiError('Analysis proxy upload response did not include a video URL.', upload);
  return {
    videoUrl: remoteUrl,
    metadata: {
      ...proxy,
      remoteUrl,
      remoteUrlSource: 'shotfun-file-service',
      uploadPath: normalized.uploadPath || 'video-analysis',
      uploads: upload.uploads,
    },
  };
}

function assertSingleVideoUrl(videoUrls) {
  if (videoUrls.length !== 1) {
    throw new ShotFunOpenApiError('video-analysis requires exactly one --video-url or one --video-file.');
  }
}

async function runWithConcurrency(items, concurrency, worker, options = {}) {
  const results = new Array(items.length);
  const failures = [];
  let nextIndex = 0;
  let stopped = false;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      if (stopped) return;
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        failures.push({ index, item: items[index], error });
        if (options.shouldStop?.(error)) stopped = true;
      }
    }
  });
  await Promise.all(workers);
  return {
    results: results.filter(Boolean),
    failures,
    skippedItems: items.slice(nextIndex),
    stopped,
  };
}

function buildVideoAnalysisPartsError({ normalized, analysisUnits, partResults, failures, skippedUnits }) {
  const insufficientBalance = failures.some(({ error }) => isInsufficientBalanceError(error));
  const successfulParts = partResults.map((part) =>
    cleanObject({
      partId: part.partId,
      analysisUnitId: part.analysisUnitId,
      taskNo: part.output?.taskNo,
      status: part.output?.status || 'success',
      parsed: Boolean(part.videoUnderstanding),
      jsonRecovery: part.jsonRecovery,
    }),
  );
  const failedParts = failures.map(({ item, error }) =>
    cleanObject({
      partId: item?.partId,
      analysisUnitId: item?.analysisUnitId,
      taskNo: extractTaskNo(error?.details),
      status: 'failed',
      error: error?.message || String(error),
    }),
  );
  const skippedParts = skippedUnits.map((unit) => ({
    partId: unit.partId,
    analysisUnitId: unit.analysisUnitId,
    status: 'skipped',
  }));
  const parts = [...successfulParts, ...failedParts, ...skippedParts];
  const taskNos = [...new Set(parts.map((part) => part.taskNo).filter(Boolean))];
  const failureCode = insufficientBalance ? 'insufficient_balance' : 'part_failed';
  return new ShotFunOpenApiError(
    insufficientBalance
      ? `${normalized.episodeId || 'video'} video analysis stopped because the account balance is insufficient.`
      : `${normalized.episodeId || 'video'} video analysis failed for ${failedParts.length} part(s).`,
    cleanObject({
      failureCode,
      episodeId: normalized.episodeId,
      partial: successfulParts.length > 0,
      taskNos,
      partResults: parts,
      analysisUnitCount: analysisUnits.length,
      skippedPartIds: skippedParts.map((part) => part.partId),
    }),
  );
}

function isInsufficientBalanceError(error) {
  const code = Number(error?.details?.code ?? error?.details?.data?.code);
  if (code === 402) return true;
  const text = [error?.message, safeStringify(error?.details), safeStringify(error?.output)].join(' ').toLowerCase();
  return /balance not enough|insufficient (balance|credit)|\u4f59\u989d\u4e0d\u8db3|\u79ef\u5206\u4e0d\u8db3/.test(
    text,
  );
}

function safeStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value || '');
  }
}

async function parseVideoUnderstandingFromResult(result, context, deps = {}) {
  const candidates = [];
  if (result?.result?.content !== undefined) candidates.push(result.result.content);
  for (const artifact of result?.textArtifacts || []) {
    if (artifact?.text !== undefined) candidates.push(artifact.text);
  }
  if (typeof deps.parseVideoUnderstandingPart === 'function') {
    const candidate = candidates.find((value) => String(value ?? '').trim());
    if (candidate === undefined) return undefined;
    const rawText = unwrapAnalysisTextCandidate(candidate);
    return await deps.parseVideoUnderstandingPart({
      rawText,
      result,
      ...context,
    });
  }
  for (const candidate of candidates) {
    const parsed = parseMaybeJson(candidate);
    if (parsed) return { payload: parsed };
  }
  return undefined;
}

function parseMaybeJson(value) {
  value = unwrapAnalysisTextCandidate(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  const text = String(value || '').trim();
  if (!text) return undefined;
  const direct = tryParseJson(text);
  if (direct) return direct;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    const parsed = tryParseJson(fenced[1].trim());
    if (parsed) return parsed;
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) return tryParseJson(text.slice(firstBrace, lastBrace + 1));
  return undefined;
}

function unwrapAnalysisTextCandidate(value) {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  let envelope = tryParseJson(text);
  if (!envelope && /^"analysisText"\s*:/.test(text)) {
    envelope = tryParseJson(`{${text}}`);
  }
  const analysisText = envelope?.analysisText || envelope?.rawResponse?.analysisText;
  return typeof analysisText === 'string' && analysisText.trim() ? analysisText : value;
}

function tryParseJson(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function rebaseVideoUnderstandingPartTimeline(payload, unit = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const unitStartSeconds = roundSeconds(numberValue(unit.startSeconds) || 0);
  const unitEndSeconds = roundSeconds(
    numberValue(unit.endSeconds) ?? unitStartSeconds + (numberValue(unit.durationSeconds) || 0),
  );
  const rebased = rebaseTimelineRanges(payload, unitStartSeconds);
  const existingRange = rebased.unitTimeRange || rebased.unit_time_range || {};
  const unitTimeRange = {
    ...existingRange,
    unitStartOffsetSec: unitStartSeconds,
    unitEndOffsetSec: unitEndSeconds,
    sourceStartSeconds: unitStartSeconds,
    sourceEndSeconds: unitEndSeconds,
  };
  const result = {
    ...rebased,
    episodeId: unit.episodeId || rebased.episodeId,
    analysisUnitId: unit.analysisUnitId || rebased.analysisUnitId,
    durationSeconds: roundSeconds(Math.max(0, unitEndSeconds - unitStartSeconds)),
    unitTimeRange,
  };
  if ('unit_time_range' in result) delete result.unit_time_range;
  return result;
}

function rebaseTimelineRanges(value, offsetSeconds) {
  if (Array.isArray(value)) {
    return value.map((item) => rebaseTimelineRanges(item, offsetSeconds));
  }
  if (!value || typeof value !== 'object') return value;
  if (looksLikeTimeRange(value)) return rebaseTimeRange(value, offsetSeconds);
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, rebaseTimelineRanges(entry, offsetSeconds)]),
  );
}

function looksLikeTimeRange(value) {
  return TIME_RANGE_FIELD_PAIRS.some(
    ([startField, endField]) =>
      Number.isFinite(numberValue(value[startField])) && Number.isFinite(numberValue(value[endField])),
  );
}

function rebaseTimeRange(value, offsetSeconds) {
  const rebased = { ...value };
  let displayRange;
  for (const [startField, endField] of TIME_RANGE_FIELD_PAIRS) {
    const startSeconds = numberValue(value[startField]);
    const endSeconds = numberValue(value[endField]);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) continue;
    const rebasedStart = roundSeconds(startSeconds + offsetSeconds);
    const rebasedEnd = roundSeconds(endSeconds + offsetSeconds);
    rebased[startField] = rebasedStart;
    rebased[endField] = rebasedEnd;
    displayRange ||= { startSeconds: rebasedStart, endSeconds: rebasedEnd };
  }
  if (displayRange && typeof value.display === 'string') {
    rebased.display = formatDisplayRange(displayRange.startSeconds, displayRange.endSeconds);
  }
  return rebased;
}

const TIME_RANGE_FIELD_PAIRS = [
  ['startSeconds', 'endSeconds'],
  ['start_seconds', 'end_seconds'],
  ['timestamp_start', 'timestamp_end'],
  ['sourceStartSeconds', 'sourceEndSeconds'],
  ['unitStartOffsetSec', 'unitEndOffsetSec'],
  ['start', 'end'],
];

function mergeVideoUnderstandingParts({ normalized, sourceDurationSeconds, analysisUnits, partResults }) {
  const parsedParts = partResults.filter((part) => part.videoUnderstanding);
  const first = parsedParts[0]?.videoUnderstanding || {};
  const merged = {
    schemaVersion: VIDEO_UNDERSTANDING_SCHEMA_VERSION,
    promptVersion: VIDEO_UNDERSTANDING_PROMPT_VERSION,
    episodeId: normalized.episodeId || first.episodeId,
    sourceFileId: normalized.sourceFileId || first.sourceFileId || normalized.videoFile,
    analysisUnitId: `${normalized.episodeId || 'EP'}_MERGED`,
    model: normalized.model,
    durationSeconds: roundSeconds(sourceDurationSeconds),
    aspectRatio: normalized.sourceAspectRatio || first.aspectRatio || first.aspect_ratio,
    sourceLanguage: first.sourceLanguage || first.source_language,
    unitTimeRange: {
      unitStartOffsetSec: 0,
      unitEndOffsetSec: roundSeconds(sourceDurationSeconds),
      sourceStartSeconds: 0,
      sourceEndSeconds: roundSeconds(sourceDurationSeconds),
    },
    analysisUnits: analysisUnits.map((unit) =>
      cleanObject({
        partId: unit.partId,
        analysisUnitId: unit.analysisUnitId,
        startSeconds: unit.startSeconds,
        endSeconds: unit.endSeconds,
        durationSeconds: unit.durationSeconds,
        ownerStartSeconds: unit.ownerStartSeconds,
        ownerEndSeconds: unit.ownerEndSeconds,
        overlapBeforeSeconds: unit.overlapBeforeSeconds,
        partPath: `parts/video_understanding.${unit.partId}.json`,
      }),
    ),
    overallSummary: mergeText(
      parsedParts.map((part) => part.videoUnderstanding.overallSummary || part.videoUnderstanding.overall_summary),
    ),
    sourceCharacters: mergeEntityArrays(
      parsedParts.map((part) => part.videoUnderstanding.sourceCharacters || part.videoUnderstanding.source_characters),
      ['sourceCharacterId', 'source_character_id', 'id', 'sourceNameOrLabel'],
    ),
    sourceScenes: mergeEntityArrays(
      parsedParts.map((part) => part.videoUnderstanding.sourceScenes || part.videoUnderstanding.source_scenes),
      ['sourceSceneId', 'source_scene_id', 'id', 'sourceNameOrLabel'],
    ),
    coreProps: mergeEntityArrays(
      parsedParts.map((part) => part.videoUnderstanding.coreProps || part.videoUnderstanding.core_props),
      ['sourcePropId', 'source_prop_id', 'id', 'sourceNameOrLabel'],
    ),
    visibleText: mergeEntityArrays(
      parsedParts.map((part) => part.videoUnderstanding.visibleText || part.videoUnderstanding.visible_text),
      ['visibleTextId', 'visible_text_id', 'id', 'text'],
    ),
    dialogueObservations: mergeEntityArrays(
      parsedParts.map(
        (part) => part.videoUnderstanding.dialogueObservations || part.videoUnderstanding.dialogue_observations,
      ),
      ['dialogueObservationId', 'dialogue_observation_id', 'id'],
    ),
    shots: mergeShotArrays(partResults),
  };
  return cleanObject(merged);
}

function mergeShotArrays(partResults) {
  const rows = [];
  const seen = new Set();
  let coveredEndSeconds;
  for (const part of partResults) {
    const unit = part.unit;
    const shots = asArray(part.videoUnderstanding?.shots);
    const ownerStartSeconds = roundSeconds(
      Number.isFinite(coveredEndSeconds) && coveredEndSeconds < unit.ownerStartSeconds
        ? Math.max(unit.startSeconds, coveredEndSeconds)
        : unit.ownerStartSeconds,
    );
    for (const shot of shots) {
      if (!shot || typeof shot !== 'object') continue;
      const range = normalizeTimeRange(shot.timeRange || shot.time_range || shot);
      if (!range) continue;
      const ownedStartSeconds = roundSeconds(Math.max(range.startSeconds, ownerStartSeconds));
      const ownedEndSeconds = roundSeconds(Math.min(range.endSeconds, unit.ownerEndSeconds));
      if (ownedEndSeconds <= ownedStartSeconds) continue;
      const ownedRange = {
        ...range,
        startSeconds: ownedStartSeconds,
        endSeconds: ownedEndSeconds,
        durationSeconds: roundSeconds(ownedEndSeconds - ownedStartSeconds),
        display: formatDisplayRange(ownedStartSeconds, ownedEndSeconds),
      };
      const key = `${ownedStartSeconds}-${ownedEndSeconds}-${shot.sourceShotId || shot.shotId || shot.id || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        ...shot,
        timeRange: {
          ...shot.timeRange,
          ...ownedRange,
        },
        analysisUnitId: part.analysisUnitId,
      });
      coveredEndSeconds = Number.isFinite(coveredEndSeconds)
        ? Math.max(coveredEndSeconds, ownedEndSeconds)
        : ownedEndSeconds;
    }
  }
  rows.sort((left, right) => {
    const leftRange = normalizeTimeRange(left.timeRange) || { startSeconds: 0 };
    const rightRange = normalizeTimeRange(right.timeRange) || {
      startSeconds: 0,
    };
    return leftRange.startSeconds - rightRange.startSeconds;
  });
  return rows.map((shot, index) => ({
    ...shot,
    shotNumber: shot.shotNumber || index + 1,
  }));
}

function mergeEntityArrays(groups, keyCandidates) {
  const result = [];
  const seen = new Set();
  for (const group of groups) {
    for (const item of asArray(group)) {
      if (!item || typeof item !== 'object') continue;
      const key =
        keyCandidates.map((candidate) => item[candidate]).find((value) => String(value || '').trim()) ||
        JSON.stringify(item).slice(0, 200);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

function normalizeTimeRange(value) {
  if (!value || typeof value !== 'object') return undefined;
  const startSeconds = numberValue(value.startSeconds ?? value.start_seconds ?? value.timestamp_start ?? value.start);
  const endSeconds = numberValue(value.endSeconds ?? value.end_seconds ?? value.timestamp_end ?? value.end);
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds) return undefined;
  return {
    startSeconds: roundSeconds(startSeconds),
    endSeconds: roundSeconds(endSeconds),
    durationSeconds: roundSeconds(
      numberValue(value.durationSeconds ?? value.duration_seconds) || endSeconds - startSeconds,
    ),
    display: typeof value.display === 'string' ? value.display : undefined,
  };
}

async function writeAnalysisOutputs(
  outputDir,
  { analysisUnits, partResults, mergedVideoUnderstanding, partsOnly = false },
) {
  const root = path.resolve(outputDir);
  const partsDir = path.join(root, 'parts');
  await mkdir(partsDir, { recursive: true });
  const analysisUnitsPath = path.join(root, 'analysis_units.json');
  const mergedPath = path.join(root, 'video_understanding.json');
  await writeFile(
    analysisUnitsPath,
    `${JSON.stringify({ schemaVersion: 'analysis_units.v1', units: analysisUnits }, null, 2)}\n`,
  );
  const partPaths = [];
  for (const part of partResults) {
    const partPath = path.join(partsDir, `video_understanding.${part.partId}.json`);
    const payload = part.videoUnderstanding || {
      schemaVersion: VIDEO_UNDERSTANDING_SCHEMA_VERSION,
      analysisUnitId: part.analysisUnitId,
      rawText: part.output?.result?.content || part.output?.textArtifacts?.[0]?.text || '',
      parseError: 'Unable to parse part output as JSON.',
    };
    await writeFile(partPath, `${JSON.stringify(payload, null, 2)}\n`);
    partPaths.push(partPath);
  }
  if (!partsOnly) {
    await writeFile(mergedPath, `${JSON.stringify(mergedVideoUnderstanding, null, 2)}\n`);
  }
  return {
    analysisUnitsPath,
    partsDir,
    partPaths,
    ...(!partsOnly ? { videoUnderstandingPath: mergedPath } : {}),
  };
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function numberValue(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function roundSeconds(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function formatDisplayRange(startSeconds, endSeconds) {
  return `${formatTimestamp(startSeconds)}-${formatTimestamp(endSeconds)}`;
}

function formatTimestamp(value) {
  const totalMs = Math.max(0, Math.round(Number(value) * 1000));
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function mergeText(values) {
  return values
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join('\n');
}

function cleanList(value) {
  return Array.isArray(value) ? value.map((item) => String(item || '').trim()).filter(Boolean) : [];
}

function cleanObject(value = {}) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => {
      if (entry === undefined || entry === null) return false;
      if (typeof entry === 'string' && entry.length === 0) return false;
      if (Array.isArray(entry) && entry.length === 0) return false;
      if (entry && typeof entry === 'object' && !Array.isArray(entry) && Object.keys(entry).length === 0) return false;
      return true;
    }),
  );
}

function closeDanglingCodeFence(value) {
  const fenceCount = (value.match(/^```/gm) || []).length;
  return fenceCount % 2 === 1 ? `${value}\n\`\`\`` : value;
}

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}
