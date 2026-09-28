import path from 'node:path';

import { ShotFunOpenApiError, fetchTaskResultText } from '../core/api-client.js';
import { buildOutputPaths, ensureRunDirectories, writeProjectRunSummary } from '../core/output-paths.js';
import { createClient, resolveProjectCode, runTask, uploadFiles } from '../core/shotfun-service.js';
import { getTaskDefinition, REGISTRY_VERSION } from '../core/task-registry.js';
import {
  estimateCost,
  hashInputs,
  jsonlLogger,
  persistText,
  writeManifest,
  writeStep,
} from '../core/workflow-runtime.js';

export const SERVICE_ID = 'asr-transcription';
export const SERVICE_VERSION = '2026.07.07';

const ASR_STEP_ID = '01-asr';
const ASR_REGISTRY_ID = 'subtitle.agent_asr_bailian_transcription_v2';

export async function runAsrTranscription(options = {}, deps = {}) {
  const normalized = await normalizeOptions(options, deps);
  if (!normalized.wait && !normalized.dryRun) {
    throw new ShotFunOpenApiError('asr-transcription requires --wait so the ASR JSON can be downloaded.');
  }

  const paths = await ensureRunDirectories(
    buildOutputPaths({
      runId: normalized.runId,
      cwd: normalized.cwd,
      outputDir: normalized.outputDir,
      projectName: normalized.projectName,
      projectSlug: normalized.projectSlug,
    }),
    { fetchRemote: true },
  );
  const logger = jsonlLogger(paths.runDir);
  const plan = buildPlan(normalized);
  const startedAt = new Date().toISOString();
  const manifest = {
    ok: true,
    runId: paths.runId,
    projectCode: normalized.projectCode,
    projectName: paths.projectName,
    projectSlug: paths.projectSlug,
    workflow: SERVICE_ID,
    workflowVersion: SERVICE_VERSION,
    registryVersion: REGISTRY_VERSION,
    createdAt: startedAt,
    startedAt,
    goal: 'Run ShotFun ASR and save the transcription JSON',
    runSpecHash: plan.runSpecHash,
    cost: plan.cost,
    outputDir: paths.runDir,
    status: normalized.dryRun ? 'dry-run' : 'running',
    userArtifacts: [],
  };

  await writeManifest(paths.runDir, manifest);
  await logger.write({
    event: 'workflow_start',
    workflow: SERVICE_ID,
    dryRun: normalized.dryRun,
  });

  if (normalized.dryRun) {
    const sidecar = stepSidecar(plan.asrStep, {
      ok: true,
      status: 'planned',
      request: plan.asrStep.request,
    });
    await writeStep(paths.runDir, ASR_STEP_ID, sidecar);
    const finalManifest = {
      ...manifest,
      status: 'dry-run',
      finishedAt: new Date().toISOString(),
      steps: [summaryFromSidecar(sidecar)],
    };
    await writeManifest(paths.runDir, finalManifest);
    await writeProjectRunSummary(paths, finalManifest);
    return finalOutput({ paths, manifest: finalManifest, dryRun: true, plan });
  }

  const taskRunner = deps.runTask || runTask;
  const client = deps.client || createClient();
  const sidecars = [];

  try {
    await logger.write({ event: 'step_start', stepId: ASR_STEP_ID });
    const asrOutput = await taskRunner({
      client,
      projectCode: normalized.projectCode,
      taskCode: plan.asrStep.taskCode,
      inputParams: plan.asrStep.inputParams,
      wait: normalized.wait,
      dryRun: false,
      onTaskSubmitted: options.onTaskSubmitted || deps.onTaskSubmitted,
      resumeTaskNo: options.resumeTaskNo || deps.resumeTaskNo,
      meta: { category: 'subtitle', operation: 'asr-cn' },
    });
    const asrJsonUrl = extractAsrJsonUrl(asrOutput);
    const asrJsonText = await (deps.fetchText || fetchText)(asrJsonUrl);
    const asrJsonPath = await persistText({
      runDir: paths.runDir,
      stepId: ASR_STEP_ID,
      name: 'asr-json',
      content: prettyJsonText(asrJsonText),
      ext: 'json',
    });
    const asrSidecar = stepSidecar(plan.asrStep, {
      ...asrOutput,
      ok: true,
      status: 'success',
      asrJsonUrl,
      textArtifacts: [{ name: 'asr-json', path: asrJsonPath }],
    });
    sidecars.push(asrSidecar);
    await writeStep(paths.runDir, ASR_STEP_ID, asrSidecar);

    const userArtifacts = [
      {
        kind: 'text',
        name: 'asr-json',
        url: asrJsonUrl,
        localPath: asrJsonPath,
      },
    ];
    const finalManifest = {
      ...manifest,
      status: 'success',
      finishedAt: new Date().toISOString(),
      steps: sidecars.map(summaryFromSidecar),
      userArtifacts,
    };
    await writeManifest(paths.runDir, finalManifest);
    await writeProjectRunSummary(paths, finalManifest);
    return finalOutput({ paths, manifest: finalManifest, userArtifacts });
  } catch (error) {
    await writeManifest(paths.runDir, {
      ...manifest,
      status: 'failed',
      failedAt: new Date().toISOString(),
      error: error.message,
      steps: sidecars.map(summaryFromSidecar),
    });
    throw error;
  }
}

function buildPlan(options) {
  const asrTask = getTaskDefinition(ASR_REGISTRY_ID);
  const inputParams = { audioUrls: [options.asrMediaUrl] };
  const runSpec = {
    workflow: SERVICE_ID,
    asrMediaUrl: options.asrMediaUrl,
    asrMediaSource: options.asrMediaSource,
  };
  const asrStep = {
    stepId: ASR_STEP_ID,
    name: 'asr-json',
    registryId: ASR_REGISTRY_ID,
    taskCode: asrTask.taskCode,
    inputParams,
    inputHash: hashInputs(inputParams),
    request: {
      projectCode: options.projectCode,
      taskCode: asrTask.taskCode,
      inputParams,
    },
  };
  return {
    runSpecHash: hashInputs(runSpec),
    cost: estimateCost([{ registryId: ASR_REGISTRY_ID }]),
    asrStep,
  };
}

async function normalizeOptions(options = {}, deps = {}) {
  const source = await resolveAsrMedia(options, deps);
  return {
    projectCode: resolveProjectCode(options.projectCode),
    projectName: options.projectName,
    projectSlug: options.projectSlug,
    runId: options.runId,
    outputDir: options.outputDir,
    cwd: options.cwd,
    asrMediaUrl: source.url,
    asrMediaSource: source.source,
    sourceFile: source.file,
    upload: source.upload,
    wait: options.wait !== false,
    dryRun: Boolean(options.dryRun),
  };
}

async function resolveAsrMedia(options, deps = {}) {
  const sources = [
    ['audioUrl', options.audioUrl],
    ['audioFile', options.audioFile],
    ['videoUrl', options.videoUrl],
    ['videoFile', options.videoFile],
  ].filter(([, value]) => Boolean(String(value || '').trim()));

  if (sources.length !== 1) {
    throw new ShotFunOpenApiError(
      'asr-transcription requires exactly one of --audio-url, --audio-file, --video-url, or --video-file.',
    );
  }

  const [kind, value] = sources[0];
  if (kind === 'audioUrl') return { url: value, source: 'remote-audio' };
  if (kind === 'videoUrl') return { url: value, source: 'remote-video' };

  if (options.resumeTaskNo) {
    return {
      url: `https://resume.shotfun.invalid/${encodeURIComponent(options.resumeTaskNo)}`,
      source: kind === 'audioFile' ? 'resumed-local-audio-file' : 'resumed-local-video-file',
      file: value,
      resumed: true,
    };
  }

  if (options.dryRun) {
    return {
      url: `https://<uploaded-from:${value}>`,
      source: kind === 'audioFile' ? 'local-audio-file' : 'local-video-file',
      file: value,
      dryRun: true,
    };
  }

  const uploader = deps.uploadFiles || uploadFiles;
  const client = deps.client || createClient();
  const uploadPath =
    options.uploadPath || (kind === 'audioFile' ? 'asr-transcription-audio' : 'asr-transcription-video');
  const uploaded = await uploader(client, [value], uploadPath);
  const mediaUrl = uploaded.urls?.[0];
  if (!mediaUrl) throw new ShotFunOpenApiError('Upload response did not include a media URL.', uploaded);
  return {
    url: mediaUrl,
    source: kind === 'audioFile' ? 'local-audio-file' : 'local-video-file',
    file: value,
    upload: { uploads: uploaded.uploads },
  };
}

function stepSidecar(step, payload) {
  return {
    stepId: step.stepId,
    name: step.name,
    registryId: step.registryId,
    taskCode: step.taskCode,
    inputParams: step.inputParams,
    inputHash: step.inputHash,
    registryVersion: REGISTRY_VERSION,
    workflowVersion: SERVICE_VERSION,
    upstream: [],
    ...payload,
  };
}

function summaryFromSidecar(sidecar) {
  return {
    stepId: sidecar.stepId,
    name: sidecar.name,
    status: sidecar.status,
    registryId: sidecar.registryId,
    taskCode: sidecar.taskCode,
    taskNo: sidecar.taskNo,
    resultUrls: sidecar.resultUrls,
    asrJsonUrl: sidecar.asrJsonUrl,
    textArtifacts: sidecar.textArtifacts,
  };
}

function finalOutput({ paths, manifest, userArtifacts = [], dryRun = false, plan = undefined }) {
  const taskNo = manifest.steps?.find((step) => step.taskNo)?.taskNo;
  return {
    ok: true,
    ...(dryRun ? { dryRun: true, plan: publicPlan(plan) } : {}),
    runId: paths.runId,
    projectName: paths.projectName,
    projectSlug: paths.projectSlug,
    outputDir: paths.runDir,
    manifest: paths.manifestPath,
    ...(taskNo ? { taskNo } : {}),
    status: manifest.status,
    userArtifacts,
    cost: manifest.cost,
  };
}

function publicPlan(plan) {
  return {
    workflow: SERVICE_ID,
    workflowVersion: SERVICE_VERSION,
    registryVersion: REGISTRY_VERSION,
    runSpecHash: plan.runSpecHash,
    cost: plan.cost,
    steps: [plan.asrStep].map((step) => ({
      stepId: step.stepId,
      name: step.name,
      registryId: step.registryId,
      taskCode: step.taskCode,
      upstream: step.upstream || [],
      inputParams: step.inputParams,
    })),
  };
}

function extractAsrJsonUrl(output) {
  const url = output?.resultPayload?.videoUrl || output?.resultPayload?.resultUrl || output?.resultUrls?.[0];
  if (!url)
    throw new ShotFunOpenApiError('ASR task did not return videoUrl/resultUrl for the transcription JSON.', output);
  return url;
}

async function fetchText(url) {
  return await fetchTaskResultText(url);
}

function prettyJsonText(value) {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

export function defaultAsrOutputPath(outputDir) {
  return path.join(outputDir, 'texts', `${ASR_STEP_ID}-asr-json.json`);
}
