import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import {
  ShotFunOpenApiError,
  extractTaskNo,
  fetchTaskResultText,
} from "../core/api-client.js";
import {
  buildOutputPaths,
  ensureRunDirectories,
  writeProjectRunSummary,
} from "../core/output-paths.js";
import {
  createClient,
  makeStructuredFailureError,
  resolveProjectCode,
  runTask,
  uploadFiles,
} from "../core/shotfun-service.js";
import { getTaskDefinition, REGISTRY_VERSION } from "../core/task-registry.js";
import {
  estimateCost,
  buildUserArtifacts,
  hashInputs,
  jsonlLogger,
  loadStep,
  persistText,
  writeManifest,
  writeStep,
} from "../core/workflow-runtime.js";

/**
 * 视频字幕工作流。
 *
 * 1. 先把本地或远程视频落到本地，抽取音频并上传 OSS，再用 agent_asr_bailian_transcription_v2 做中文语音识别，输入为 audioUrls: [audioUrl]。
 * 2. 下载 ASR JSON，并和分镜内容一起打包成 base64 userMessage，提交 agent_llm_srt。
 * 3. 将返回的 SRT content 写入本地，默认用 ffmpeg 烧录回视频。
 */
export const WORKFLOW_ID = "video-subtitle";
export const WORKFLOW_VERSION = "2026.08.03";

const ASR_STEP_ID = "01-asr";
const SRT_STEP_ID = "02-srt";
const BURN_STEP_ID = "03-burn";
const ASR_REGISTRY_ID = "subtitle.agent_asr_bailian_transcription_v2";
const SRT_REGISTRY_ID = "subtitle.agent_llm_srt";

export async function runVideoSubtitleWorkflow(options = {}, deps = {}) {
  const baseOptions = await normalizeOptions(options);
  if (!baseOptions.wait && !baseOptions.dryRun) {
    throw new ShotFunOpenApiError(
      "video-subtitle workflow requires --wait so the ASR JSON and SRT content are available.",
    );
  }

  const paths = await ensureRunDirectories(
    buildOutputPaths({
      runId: baseOptions.resumeRunId || baseOptions.runId,
      cwd: baseOptions.cwd,
      outputDir: baseOptions.outputDir,
      projectName: baseOptions.projectName,
      projectSlug: baseOptions.projectSlug,
    }),
    { fetchRemote: true },
  );
  const logger = jsonlLogger(paths.runDir);
  const client = baseOptions.dryRun ? undefined : deps.client || createClient();
  const resumeManifest = baseOptions.resumeRunId
    ? await loadResumeManifest(paths.manifestPath)
    : undefined;
  const normalized = {
    ...baseOptions,
    ...(await resolveAsrMedia(baseOptions, paths, {
      ...deps,
      client,
      resumeManifest,
    })),
  };
  const plan = buildPlan(normalized, paths);
  if (resumeManifest) validateResume(resumeManifest, plan);
  const startedAt = new Date().toISOString();
  const manifest = {
    ok: true,
    runId: paths.runId,
    projectCode: normalized.projectCode,
    projectName: paths.projectName,
    projectSlug: paths.projectSlug,
    workflow: WORKFLOW_ID,
    workflowVersion: WORKFLOW_VERSION,
    registryVersion: REGISTRY_VERSION,
    createdAt: resumeManifest?.createdAt || startedAt,
    startedAt,
    goal: "从视频语音识别生成中文字幕并烧录回视频",
    runSpecHash: plan.runSpecHash,
    cost: plan.cost,
    outputDir: paths.runDir,
    sourceVideo: normalized.sourceVideo,
    asrAudio: normalized.asrAudio,
    status: normalized.dryRun ? "dry-run" : "running",
    userArtifacts: [],
  };

  await writeManifest(paths.runDir, manifest);
  await logger.write({
    event: "workflow_start",
    workflow: WORKFLOW_ID,
    dryRun: normalized.dryRun,
  });

  if (normalized.dryRun) {
    const sidecars = [
      stepSidecar(plan.asrStep, {
        ok: true,
        status: "planned",
        request: plan.asrStep.request,
      }),
      stepSidecar(plan.srtStep, {
        ok: true,
        status: "planned",
        request: plan.srtStep.request,
      }),
      stepSidecar(plan.burnStep, {
        ok: true,
        status: normalized.burnSubtitles ? "planned" : "skipped",
      }),
    ];
    for (const sidecar of sidecars)
      await writeStep(paths.runDir, sidecar.stepId, sidecar);
    const finalManifest = {
      ...manifest,
      status: "dry-run",
      finishedAt: new Date().toISOString(),
      steps: sidecars.map(summaryFromSidecar),
    };
    await writeManifest(paths.runDir, finalManifest);
    await writeProjectRunSummary(paths, finalManifest);
    return finalOutput({ paths, manifest: finalManifest, dryRun: true, plan });
  }

  const taskRunner = deps.runTask || runTask;
  const sidecars = [];
  let activeStep;

  try {
    const existingAsr = baseOptions.resumeRunId
      ? await loadOptionalStep(paths.runDir, ASR_STEP_ID)
      : undefined;
    let asrSidecar;
    let asrJsonUrl;
    let asrJsonText;
    let asrJsonPath;
    if (await canSkipStep(existingAsr, plan.asrStep)) {
      await logger.write({ event: "step_skip", stepId: ASR_STEP_ID });
      asrSidecar = existingAsr;
      asrJsonUrl = existingAsr.asrJsonUrl;
      asrJsonPath = artifactLocalPath(existingAsr, "asr-json");
      asrJsonText = await readFile(asrJsonPath, "utf8");
    } else {
      await logger.write({ event: "step_start", stepId: ASR_STEP_ID });
      activeStep = plan.asrStep;
      const asrOutput = await taskRunner({
        client,
        projectCode: normalized.projectCode,
        taskCode: plan.asrStep.taskCode,
        inputParams: plan.asrStep.inputParams,
        wait: normalized.wait,
        dryRun: false,
        resumeTaskNo: resumableTaskNo(existingAsr, plan.asrStep),
        meta: { category: "subtitle", operation: "asr-cn" },
      });
      asrJsonUrl = extractAsrJsonUrl(asrOutput);
      asrJsonText = await (deps.fetchText || fetchText)(asrJsonUrl);
      asrJsonPath = await persistText({
        runDir: paths.runDir,
        stepId: ASR_STEP_ID,
        name: "asr-json",
        content: prettyJsonText(asrJsonText),
        ext: "json",
      });
      asrSidecar = stepSidecar(plan.asrStep, {
        ...asrOutput,
        ok: true,
        status: "success",
        asrJsonUrl,
        sourceVideo: normalized.sourceVideo,
        asrAudio: normalized.asrAudio,
        textArtifacts: [{ name: "asr-json", path: asrJsonPath }],
      });
      await writeStep(paths.runDir, ASR_STEP_ID, asrSidecar);
    }
    sidecars.push(asrSidecar);

    const srtInputParams = buildSrtInputParams({
      videoUrl: normalized.videoUrl,
      storyboardText: normalized.storyboardText,
      asrJsonUrl,
      asrJsonText,
    });
    const srtStep = {
      ...plan.srtStep,
      inputParams: srtInputParams,
      inputHash: hashInputs(srtInputParams),
      request: {
        projectCode: normalized.projectCode,
        taskCode: plan.srtStep.taskCode,
        inputParams: srtInputParams,
      },
    };
    const existingSrt = baseOptions.resumeRunId
      ? await loadOptionalStep(paths.runDir, SRT_STEP_ID)
      : undefined;
    let srtSidecar;
    let srtPath;
    if (await canSkipStep(existingSrt, srtStep)) {
      await logger.write({ event: "step_skip", stepId: SRT_STEP_ID });
      srtSidecar = existingSrt;
      srtPath = artifactLocalPath(existingSrt, "subtitles-zh");
    } else {
      await logger.write({ event: "step_start", stepId: SRT_STEP_ID });
      activeStep = srtStep;
      const srtOutput = await taskRunner({
        client,
        projectCode: normalized.projectCode,
        taskCode: srtStep.taskCode,
        inputParams: srtInputParams,
        wait: normalized.wait,
        dryRun: false,
        resumeTaskNo: resumableTaskNo(existingSrt, srtStep),
        meta: { category: "subtitle", operation: "srt-cn" },
      });
      const srtContent = extractSrtContent(srtOutput);
      srtPath = await persistText({
        runDir: paths.runDir,
        stepId: SRT_STEP_ID,
        name: "subtitles-zh",
        content: srtContent,
        ext: "srt",
      });
      srtSidecar = stepSidecar(srtStep, {
        ...srtOutput,
        ok: true,
        status: "success",
        textArtifacts: [{ name: "subtitles-zh", path: srtPath }],
      });
      await writeStep(paths.runDir, SRT_STEP_ID, srtSidecar);
    }
    sidecars.push(srtSidecar);

    let videoPath;
    let burnSidecar = stepSidecar(plan.burnStep, {
      ok: true,
      status: "skipped",
    });
    if (normalized.burnSubtitles) {
      const existingBurn = baseOptions.resumeRunId
        ? await loadOptionalStep(paths.runDir, BURN_STEP_ID)
        : undefined;
      if (await canSkipStep(existingBurn, plan.burnStep)) {
        await logger.write({ event: "step_skip", stepId: BURN_STEP_ID });
        burnSidecar = existingBurn;
        videoPath = localFilePath(existingBurn, "video-with-zh-subtitles");
      } else {
        await logger.write({ event: "step_start", stepId: BURN_STEP_ID });
        activeStep = plan.burnStep;
        videoPath = path.join(paths.videosDir, "video-with-zh-subtitles.mp4");
        await (deps.burnSubtitles || burnSubtitles)({
          inputVideo: normalized.sourceVideoInput,
          srtPath,
          outputPath: videoPath,
          fontName: normalized.fontName,
          fontSize: normalized.fontSize,
          marginV: normalized.marginV,
        });
        burnSidecar = stepSidecar(plan.burnStep, {
          ok: true,
          status: "success",
          localFiles: [
            { kind: "video", name: "video-with-zh-subtitles", path: videoPath },
          ],
        });
        await writeStep(paths.runDir, BURN_STEP_ID, burnSidecar);
      }
    }
    sidecars.push(burnSidecar);
    if (!normalized.burnSubtitles) {
      await writeStep(paths.runDir, BURN_STEP_ID, burnSidecar);
    }

    const userArtifacts = [
      {
        kind: "text",
        name: "asr-json",
        url: asrJsonUrl,
        localPath: asrJsonPath,
      },
      { kind: "text", name: "subtitles-zh-srt", localPath: srtPath },
      ...(videoPath
        ? [
            {
              kind: "video",
              name: "video-with-zh-subtitles",
              localPath: videoPath,
            },
          ]
        : []),
    ];
    const finalManifest = {
      ...manifest,
      status: "success",
      finishedAt: new Date().toISOString(),
      steps: sidecars.map(summaryFromSidecar),
      userArtifacts,
    };
    await writeManifest(paths.runDir, finalManifest);
    await writeProjectRunSummary(paths, finalManifest);
    return finalOutput({ paths, manifest: finalManifest, userArtifacts });
  } catch (error) {
    if (
      activeStep &&
      !sidecars.some(
        (sidecar) =>
          sidecar.stepId === activeStep.stepId && sidecar.status === "failed",
      )
    ) {
      const failedSidecar = stepSidecar(activeStep, {
        ok: false,
        status: "failed",
        message: error.message,
        details: error.details,
        taskNo: extractTaskNo(error.details),
        recoverable: true,
      });
      sidecars.push(failedSidecar);
      await writeStep(paths.runDir, failedSidecar.stepId, failedSidecar);
    }
    const failureOutput = await finishFailedRun({
      paths,
      manifest,
      sidecars,
      plan,
      error,
    });
    throw makeStructuredFailureError(failureOutput);
  }
}

function buildPlan(options, paths) {
  const asrTask = getTaskDefinition(ASR_REGISTRY_ID);
  const srtTask = getTaskDefinition(SRT_REGISTRY_ID);
  const asrInputParams = { audioUrls: [options.asrAudioUrl] };
  const plannedSrtInputParams = buildSrtInputParams({
    videoUrl: options.videoUrl,
    storyboardText: options.storyboardText,
    asrJsonUrl: "<asr-json-url from step 01>",
    asrJsonText: '{"planned":true}',
  });
  const runSpec = {
    workflow: WORKFLOW_ID,
    videoUrl: options.videoUrl,
    sourceVideoInput: options.sourceVideoInput,
    asrAudioUrl: options.asrAudioUrl,
    storyboardText: options.storyboardText,
    burnSubtitles: options.burnSubtitles,
    fontName: options.fontName,
    fontSize: options.fontSize,
    marginV: options.marginV,
  };
  const asrStep = {
    stepId: ASR_STEP_ID,
    name: "asr-json",
    registryId: ASR_REGISTRY_ID,
    taskCode: asrTask.taskCode,
    inputParams: asrInputParams,
    inputHash: hashInputs(asrInputParams),
    request: {
      projectCode: options.projectCode,
      taskCode: asrTask.taskCode,
      inputParams: asrInputParams,
    },
  };
  const srtStep = {
    stepId: SRT_STEP_ID,
    name: "srt",
    registryId: SRT_REGISTRY_ID,
    taskCode: srtTask.taskCode,
    inputParams: plannedSrtInputParams,
    inputHash: hashInputs(plannedSrtInputParams),
    request: {
      projectCode: options.projectCode,
      taskCode: srtTask.taskCode,
      inputParams: plannedSrtInputParams,
    },
    upstream: [ASR_STEP_ID],
  };
  const burnStep = {
    stepId: BURN_STEP_ID,
    name: "burn-subtitles",
    registryId: undefined,
    taskCode: "local-ffmpeg",
    inputParams: {
      inputVideo: options.sourceVideoInput,
      outputPath: path.join(paths.videosDir, "video-with-zh-subtitles.mp4"),
      fontName: options.fontName,
      fontSize: options.fontSize,
      marginV: options.marginV,
    },
    inputHash: hashInputs({
      inputVideo: options.sourceVideoInput,
      fontName: options.fontName,
      fontSize: options.fontSize,
      marginV: options.marginV,
    }),
    upstream: [SRT_STEP_ID],
  };
  return {
    runSpecHash: hashInputs(runSpec),
    cost: estimateCost([
      { registryId: ASR_REGISTRY_ID },
      { registryId: SRT_REGISTRY_ID },
    ]),
    asrStep,
    srtStep,
    burnStep,
  };
}

function buildSrtInputParams({
  videoUrl,
  storyboardText,
  asrJsonUrl,
  asrJsonText,
}) {
  const payload = {
    video: {
      url: videoUrl,
      asrJsonUrl,
      asrJson: parseJsonOrText(asrJsonText),
    },
    storyboard: {
      content: storyboardText || "",
    },
    output: {
      format: "srt",
      language: "zh-CN",
    },
    rules: [
      "根据 ASR 时间轴生成标准 SRT。",
      "结合分镜内容修正错字、角色台词和断句。",
      "只输出可直接保存为 .srt 的字幕内容。",
      "不要添加说话人标签、解释文字、Markdown 或代码块。",
    ],
  };
  return {
    userMessage: Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64",
    ),
    imageUrls: null,
  };
}

async function normalizeOptions(options = {}) {
  const storyboardText =
    options.storyboardText ||
    (options.storyboardFile
      ? await readFile(options.storyboardFile, "utf8")
      : "");
  if (!options.videoUrl && !options.videoFile) {
    throw new ShotFunOpenApiError(
      "video-subtitle workflow requires --video-url or --video-file.",
    );
  }
  return {
    projectCode: resolveProjectCode(options.projectCode),
    projectName: options.projectName,
    projectSlug: options.projectSlug,
    runId: options.runId,
    resumeRunId: options.resumeRunId,
    outputDir: options.outputDir,
    cwd: options.cwd,
    videoUrl: options.videoUrl,
    videoFile: options.videoFile,
    sourceVideoFile: options.videoFile,
    uploadPath: options.uploadPath,
    storyboardText,
    burnSubtitles: options.burnSubtitles !== false,
    fontName: options.fontName || "Microsoft YaHei",
    fontSize: Number(options.fontSize || 18),
    marginV: Number(options.marginV || 48),
    wait: options.wait !== false,
    dryRun: Boolean(options.dryRun),
  };
}

async function resolveAsrMedia(options, paths, deps = {}) {
  if (options.dryRun) {
    const sourceVideoInput = options.videoUrl
      ? plannedDownloadedVideoPath(paths, options.videoUrl)
      : path.resolve(options.videoFile);
    const audioLocalPath = plannedAudioPath(paths);
    const asrAudioUrl = `https://<uploaded-audio-from:${path.basename(audioLocalPath)}>`;
    return {
      videoUrl: options.videoUrl || sourceVideoInput,
      sourceVideoInput,
      sourceVideo: {
        source: options.videoUrl ? "remote-url" : "local-file",
        ...(options.videoUrl
          ? { url: options.videoUrl, plannedDownloadPath: sourceVideoInput }
          : { file: options.videoFile, localPath: sourceVideoInput }),
      },
      asrAudioUrl,
      asrAudio: {
        localPath: audioLocalPath,
        remoteUrl: asrAudioUrl,
        uploadPath: resolveAudioUploadPath(options),
      },
      dryRun: true,
    };
  }

  if (deps.resumeManifest) {
    const sourceVideo = deps.resumeManifest.sourceVideo;
    const asrAudio = deps.resumeManifest.asrAudio;
    if (!sourceVideo?.localPath || !asrAudio?.remoteUrl) {
      throw new ShotFunOpenApiError(
        "The saved video-subtitle run does not contain resumable media state; start a new run.",
      );
    }
    return {
      videoUrl: sourceVideo.url || sourceVideo.localPath,
      sourceVideoInput: sourceVideo.localPath,
      sourceVideo,
      asrAudioUrl: asrAudio.remoteUrl,
      asrAudio,
    };
  }

  const sourceVideoInput = options.videoUrl
    ? await (deps.downloadVideo || downloadRemoteVideo)(
        options.videoUrl,
        plannedDownloadedVideoPath(paths, options.videoUrl),
      )
    : path.resolve(options.videoFile);
  const audioLocalPath = plannedAudioPath(paths);
  await (deps.extractAudio || extractAudio)({
    inputVideo: sourceVideoInput,
    outputPath: audioLocalPath,
  });

  const uploader = deps.uploadFiles || uploadFiles;
  const uploadPath = resolveAudioUploadPath(options);
  const uploaded = await uploader(deps.client, [audioLocalPath], uploadPath);
  const asrAudioUrl = uploaded.urls?.[0];
  if (!asrAudioUrl)
    throw new ShotFunOpenApiError(
      "ASR audio upload response did not include a URL.",
      uploaded,
    );
  return {
    videoUrl: options.videoUrl || sourceVideoInput,
    sourceVideoInput,
    sourceVideo: {
      source: options.videoUrl ? "remote-url" : "local-file",
      ...(options.videoUrl
        ? { url: options.videoUrl, localPath: sourceVideoInput }
        : { file: options.videoFile, localPath: sourceVideoInput }),
    },
    asrAudioUrl,
    asrAudio: {
      localPath: audioLocalPath,
      remoteUrl: asrAudioUrl,
      uploadPath,
      uploads: uploaded.uploads,
    },
  };
}

async function loadResumeManifest(manifestPath) {
  try {
    return JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new ShotFunOpenApiError(
        "The requested video-subtitle run does not exist; start a new run.",
      );
    }
    throw error;
  }
}

function validateResume(previous, plan) {
  if (previous.workflow !== WORKFLOW_ID) {
    throw new ShotFunOpenApiError(
      `Cannot resume ${previous.workflow || "unknown"} as ${WORKFLOW_ID}.`,
    );
  }
  if (previous.workflowVersion !== WORKFLOW_VERSION) {
    throw new ShotFunOpenApiError(
      `Workflow version changed from ${previous.workflowVersion} to ${WORKFLOW_VERSION}; start a new run.`,
    );
  }
  if (previous.registryVersion !== REGISTRY_VERSION) {
    throw new ShotFunOpenApiError(
      "Registry version changed; start a new video-subtitle run.",
    );
  }
  if (previous.runSpecHash !== plan.runSpecHash) {
    throw new ShotFunOpenApiError(
      "Workflow input changed; start a new video-subtitle run.",
    );
  }
}

async function loadOptionalStep(runDir, stepId) {
  try {
    return await loadStep(runDir, stepId);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function canSkipStep(sidecar, step) {
  if (
    !sidecar ||
    sidecar.ok !== true ||
    sidecar.status !== "success" ||
    sidecar.inputHash !== step.inputHash ||
    sidecar.registryVersion !== REGISTRY_VERSION ||
    sidecar.workflowVersion !== WORKFLOW_VERSION
  ) {
    return false;
  }
  const localPath =
    step.stepId === BURN_STEP_ID
      ? localFilePath(sidecar, "video-with-zh-subtitles", false)
      : artifactLocalPath(
          sidecar,
          step.stepId === ASR_STEP_ID ? "asr-json" : "subtitles-zh",
          false,
        );
  if (!localPath || (step.stepId === ASR_STEP_ID && !sidecar.asrJsonUrl)) {
    return false;
  }
  try {
    await access(localPath);
    return true;
  } catch {
    return false;
  }
}

function resumableTaskNo(sidecar, step) {
  return sidecar?.status === "failed" &&
    sidecar.taskNo &&
    sidecar.inputHash === step.inputHash &&
    sidecar.registryVersion === REGISTRY_VERSION &&
    sidecar.workflowVersion === WORKFLOW_VERSION
    ? sidecar.taskNo
    : undefined;
}

function artifactLocalPath(sidecar, name, required = true) {
  const localPath = sidecar?.textArtifacts?.find(
    (artifact) => artifact.name === name,
  )?.path;
  if (!localPath && required) {
    throw new ShotFunOpenApiError(`Saved step is missing ${name}.`);
  }
  return localPath;
}

function localFilePath(sidecar, name, required = true) {
  const localPath = sidecar?.localFiles?.find(
    (file) => file.name === name,
  )?.path;
  if (!localPath && required) {
    throw new ShotFunOpenApiError(`Saved step is missing ${name}.`);
  }
  return localPath;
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
    workflowVersion: WORKFLOW_VERSION,
    upstream: step.upstream || [],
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
    localFiles: sidecar.localFiles,
    sourceVideo: sidecar.sourceVideo,
    asrAudio: sidecar.asrAudio,
    error: sidecar.message,
    details: sidecar.details,
    recoverable: sidecar.recoverable,
  };
}

function finalOutput({
  paths,
  manifest,
  userArtifacts = [],
  dryRun = false,
  plan = undefined,
}) {
  return {
    ok: manifest.status !== "partial_failed" && manifest.status !== "failed",
    status: normalizeOutputStatus(manifest.status),
    ...(dryRun ? { dryRun: true, plan: publicPlan(plan) } : {}),
    runId: paths.runId,
    projectName: paths.projectName,
    projectSlug: paths.projectSlug,
    outputDir: paths.runDir,
    manifest: paths.manifestPath,
    summary: summarizeSteps(manifest.steps || []),
    steps: manifest.steps,
    userArtifacts,
    failures: manifest.failures,
    cost: manifest.cost,
  };
}

async function finishFailedRun({ paths, manifest, sidecars, plan, error }) {
  const steps = sidecars.map(summaryFromSidecar);
  const userArtifacts = buildUserArtifacts(
    sidecars.filter((sidecar) => sidecar.ok === true),
  );
  const succeededCount = sidecars.filter(
    (sidecar) => sidecar.status === "success",
  ).length;
  const status = succeededCount > 0 ? "partial_failed" : "failed";
  const failures = sidecars
    .filter((sidecar) => sidecar.status === "failed")
    .map((sidecar) => ({
      stepId: sidecar.stepId,
      name: sidecar.name,
      taskNo: sidecar.taskNo,
      error: sidecar.message || error.message,
      details: sidecar.details,
      recoverable: sidecar.recoverable,
    }));
  const finalManifest = {
    ...manifest,
    ok: false,
    status,
    failedAt: new Date().toISOString(),
    error: error.message,
    steps,
    userArtifacts,
    failures,
  };
  await writeManifest(paths.runDir, finalManifest);
  await writeProjectRunSummary(paths, finalManifest);
  return finalOutput({ paths, manifest: finalManifest, userArtifacts, plan });
}

function normalizeOutputStatus(status) {
  if (status === "success") return "succeeded";
  return status;
}

function summarizeSteps(steps = []) {
  return {
    total: steps.length,
    succeeded: steps.filter((step) => step.status === "success").length,
    failed: steps.filter((step) => step.status === "failed").length,
  };
}

function publicPlan(plan) {
  return {
    workflow: WORKFLOW_ID,
    workflowVersion: WORKFLOW_VERSION,
    registryVersion: REGISTRY_VERSION,
    runSpecHash: plan.runSpecHash,
    cost: plan.cost,
    steps: [plan.asrStep, plan.srtStep, plan.burnStep].map((step) => ({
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
  const url =
    output?.resultPayload?.videoUrl ||
    output?.resultPayload?.resultUrl ||
    output?.resultUrls?.[0];
  if (!url)
    throw new ShotFunOpenApiError(
      "ASR task did not return videoUrl/resultUrl for the transcription JSON.",
      output,
    );
  return url;
}

function extractSrtContent(output) {
  const content =
    output?.resultPayload?.content ||
    output?.result?.content ||
    output?.textArtifacts?.find((item) => item.name === "content")?.text;
  if (!content || !String(content).trim())
    throw new ShotFunOpenApiError(
      "SRT task did not return non-empty content.",
      output,
    );
  return String(content).trimEnd() + "\n";
}

async function fetchText(url) {
  return await fetchTaskResultText(url);
}

async function downloadRemoteVideo(url, outputPath) {
  await mkdir(path.dirname(outputPath), { recursive: true });
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new ShotFunOpenApiError(
      `Failed to download source video: ${response.status} ${response.statusText}`,
      { url },
    );
  }
  await pipeline(response.body, createWriteStream(outputPath));
  return outputPath;
}

async function extractAudio({ inputVideo, outputPath }) {
  await mkdir(path.dirname(outputPath), { recursive: true });
  await runProcess("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    inputVideo,
    "-map",
    "0:a:0",
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "aac",
    "-b:a",
    "96k",
    outputPath,
  ]);
}

function prettyJsonText(value) {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

function parseJsonOrText(value) {
  try {
    return JSON.parse(value);
  } catch {
    return { rawText: value };
  }
}

function plannedDownloadedVideoPath(paths, url) {
  return path.join(
    paths.videosDir,
    `source-video${extensionFromUrl(url, ".mp4")}`,
  );
}

function plannedAudioPath(paths) {
  return path.join(paths.audioDir, "source-audio.m4a");
}

function resolveAudioUploadPath(options) {
  return options.uploadPath || "video-subtitle/audio";
}

function extensionFromUrl(url, fallback) {
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    if (/^\.[a-z0-9]{1,8}$/.test(ext)) return ext;
  } catch {
    // Fall through to fallback.
  }
  return fallback;
}

async function burnSubtitles({
  inputVideo,
  srtPath,
  outputPath,
  fontName,
  fontSize,
  marginV,
}) {
  const filter = [
    `subtitles='${escapeSubtitlePath(srtPath)}'`,
    `force_style='FontName=${escapeStyleValue(fontName)},FontSize=${Number(fontSize)},Outline=2,Shadow=0,MarginV=${Number(marginV)},Alignment=2'`,
  ].join(":");
  const videoFilter = `${filter},fps=24:round=up,format=yuv420p,setpts=PTS-STARTPTS`;
  await runProcess(
    "ffmpeg",
    buildSubtitleBurnArgs({ inputVideo, outputPath, videoFilter }),
  );
}

export function buildSubtitleBurnArgs({ inputVideo, outputPath, videoFilter }) {
  return [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-fflags",
    "+genpts",
    "-i",
    inputVideo,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-vf",
    videoFilter,
    "-af",
    "aresample=48000:async=1:first_pts=0,asetpts=PTS-STARTPTS",
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    "18",
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-r",
    "24",
    "-fps_mode",
    "cfr",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    outputPath,
  ];
}

function runProcess(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new ShotFunOpenApiError(
            `${command} failed with exit code ${code}: ${stderr.trim()}`,
          ),
        );
    });
  });
}

function escapeSubtitlePath(filePath) {
  return path
    .resolve(filePath)
    .replaceAll("\\", "/")
    .replace(/^([A-Za-z]):/, "$1\\:")
    .replaceAll("'", "\\'")
    .replaceAll(",", "\\,");
}

function escapeStyleValue(value) {
  return String(value).replaceAll(",", " ").replaceAll("'", "");
}
