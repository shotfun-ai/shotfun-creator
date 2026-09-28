import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { extractTaskNo, fetchTaskResultFile } from "../core/api-client.js";
import {
  VIDEO_MODELS,
  createClient,
  formatTaskOutput,
} from "../core/shotfun-service.js";
import {
  DRAMA_SUPPLEMENT_VIDEO_WRAPPER_ID,
  REDRAW_SUPPLEMENT_VIDEO_WRAPPER_ID,
  generateVideo,
} from "./image-to-video-service.js";

const WORKFLOWS = new Set(["drama", "redraw"]);
const ASPECT_RATIO_PATTERN = /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/;
const OUTPUT_PATH_PATTERNS = [
  /^补镜头\/(EP\d{1,3})\/(GROUP\d{1,3})_补镜头(\d{2,})\.mp4$/i,
  /^pickup-shots\/(EP\d{1,3})\/(GROUP\d{1,3})-pickup-(\d{2,})\.mp4$/i,
];
const REFERENCE_LIMITS = Object.freeze({ audio: 3, image: 9, video: 3 });
const MINIMAX_H3_MODEL_PREFIX = "minimax-h3-";

export async function startSupplementVideoTask(options, deps = {}) {
  const context = await readTaskContext(options);
  let { record } = context;
  if (record.taskNo) return record;
  if (record.status === "success") return record;

  let stopHeartbeat = async () => {};
  try {
    const generate = deps.generateVideo || generateVideo;
    const client = deps.client || (deps.createClient || createClient)();
    const preset = VIDEO_MODELS[record.model];
    if (!preset) throw new Error(`Unknown video model: ${record.model}`);

    const normalizedReferences = referencesForSupplementSubmission(record);
    if (
      JSON.stringify(normalizedReferences) !== JSON.stringify(record.references)
    ) {
      record = await updateTask(context, { references: normalizedReferences });
    }

    stopHeartbeat = await startTaskHeartbeat(context, deps.heartbeatIntervalMs);
    const mediaOptions = referenceMediaOptions(context);
    const workflowEntry =
      context.workflow === "redraw"
        ? REDRAW_SUPPLEMENT_VIDEO_WRAPPER_ID
        : DRAMA_SUPPLEMENT_VIDEO_WRAPPER_ID;
    const result = await generate(
      {
        workflowEntry,
        projectCode: context.projectRoot,
        assetCacheDir: context.projectRoot,
        outputPath: record.outputPath,
        model: record.model,
        aspectRatio: record.aspectRatio,
        durationSeconds: record.durationSeconds,
        generateAudio: true,
        wait: false,
        prompt: record.prompt,
        ...mediaOptions,
      },
      {
        client,
        allowDramaSupplementVideoGeneration: context.workflow === "drama",
        allowRedrawSupplementVideoGeneration: context.workflow === "redraw",
      },
    );
    const taskNo = String(result?.taskNo || "").trim();
    if (!taskNo)
      throw new Error("Supplement task submission did not return taskNo.");
    await stopHeartbeat();
    return await updateTask(context, {
      status: "running",
      taskCode: result.taskCode || preset.taskCode,
      taskNo,
      submittedAt: new Date().toISOString(),
      heartbeatAt: new Date().toISOString(),
    });
  } catch (error) {
    await stopHeartbeat();
    throw await failTask(
      context,
      errorMessage(error),
      extractTaskNo(error?.details),
    );
  }
}

export async function waitForSupplementVideoTask(options, deps = {}) {
  const context = await readTaskContext(options);
  const { record } = context;
  if (record.status === "success" && existsSync(context.outputAbsolutePath)) {
    return record;
  }
  if (!record.taskNo) {
    throw await failTask(
      context,
      "Supplement task cannot resume before taskNo is recorded.",
    );
  }

  const client = deps.client || (deps.createClient || createClient)();
  const formatOutput = deps.formatTaskOutput || formatTaskOutput;
  try {
    const task = await client.waitForTask(record.taskNo);
    const output = formatOutput(task, {
      category: "video",
      model: record.model,
    });
    const source = firstVideoArtifact(output);
    if (!source.localPath && !source.url) {
      throw new Error(
        "Supplement task result did not include a playable video artifact.",
      );
    }

    await mkdir(path.dirname(context.candidatePath), { recursive: true });
    if (source.localPath) {
      await copyFile(source.localPath, context.candidatePath);
    } else {
      await downloadFile(
        source.url,
        context.candidatePath,
        deps.fetch || fetch,
      );
    }
    await mkdir(path.dirname(context.outputAbsolutePath), { recursive: true });
    await rename(context.candidatePath, context.outputAbsolutePath);

    const completedAt = new Date().toISOString();
    const resultUrl = source.url || output.resultUrls?.[0] || "";
    const completed = await updateTask(context, {
      status: "success",
      resultUrl,
      completedAt,
      error: "",
    });
    await writeJson(context.metadataAbsolutePath, {
      episode: completed.episode,
      group: completed.group,
      sourceShotIds: completed.sourceShotIds,
      sourceShotOrdinals: completed.sourceShotOrdinals,
      prompt: completed.prompt,
      references: completed.references,
      model: completed.model,
      taskCode: completed.taskCode,
      taskNo: completed.taskNo,
      resultUrl: completed.resultUrl || undefined,
      outputPath: completed.outputPath,
      generatedAt: completedAt,
    });
    return completed;
  } catch (error) {
    throw await failTask(
      context,
      errorMessage(error),
      extractTaskNo(error?.details),
    );
  }
}

export async function runSupplementVideoTaskCli({ argv, workflow }) {
  const args = parseArgs(argv);
  const projectRoot = path.resolve(requiredArg(args, "project-root"));
  const statePath = path.resolve(requiredArg(args, "state-file"));
  const mode = String(args.mode || "start").trim();
  if (mode === "start") {
    return await startSupplementVideoTask({ projectRoot, statePath, workflow });
  }
  if (mode === "wait") {
    return await waitForSupplementVideoTask({
      projectRoot,
      statePath,
      workflow,
    });
  }
  throw new Error(`Unsupported supplement task mode: ${mode}`);
}

async function readTaskContext({ projectRoot, statePath, workflow }) {
  const normalizedWorkflow = String(workflow || "").trim();
  if (!WORKFLOWS.has(normalizedWorkflow)) {
    throw new Error(`Unsupported supplement workflow: ${normalizedWorkflow}`);
  }
  const root = path.resolve(projectRoot || "");
  const state = path.resolve(statePath || "");
  assertInside(root, state, "state file");
  const record = JSON.parse(await readFile(state, "utf8"));
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("Supplement task state must be a JSON object.");
  }
  if (record.workflow !== normalizedWorkflow) {
    throw new Error(
      `Supplement task workflow mismatch: expected ${normalizedWorkflow}.`,
    );
  }
  validateRecord(record);

  const match = supplementOutputMatch(record.outputPath);
  if (!match || match.episode !== record.episode.toUpperCase()) {
    throw new Error(`Invalid supplement output path: ${record.outputPath}`);
  }
  if (match.group !== record.group.toUpperCase()) {
    throw new Error(`Supplement output group mismatch: ${record.outputPath}`);
  }
  const expectedMetadataPath = record.outputPath.replace(/\.mp4$/i, ".json");
  if (record.metadataPath !== expectedMetadataPath) {
    throw new Error(
      "Supplement metadata path must share the output video basename.",
    );
  }

  const outputAbsolutePath = resolveProjectFile(
    root,
    record.outputPath,
    "output path",
  );
  const metadataAbsolutePath = resolveProjectFile(
    root,
    record.metadataPath,
    "metadata path",
  );
  const candidatePath = resolveProjectFile(
    root,
    `.shotfun/tmp/supplement-tasks/${record.jobId}.mp4`,
    "candidate path",
  );
  return {
    candidatePath,
    metadataAbsolutePath,
    outputAbsolutePath,
    projectRoot: root,
    record,
    statePath: state,
    workflow: normalizedWorkflow,
  };
}

function supplementOutputMatch(value) {
  for (const pattern of OUTPUT_PATH_PATTERNS) {
    const match = pattern.exec(String(value || ""));
    if (match) {
      return {
        episode: match[1].toUpperCase(),
        group: match[2].toUpperCase(),
        sequence: match[3],
      };
    }
  }
  return null;
}

function validateRecord(record) {
  for (const key of [
    "jobId",
    "episode",
    "group",
    "prompt",
    "model",
    "aspectRatio",
    "outputPath",
    "metadataPath",
  ]) {
    if (!String(record[key] || "").trim())
      throw new Error(`Missing supplement task field: ${key}`);
  }
  if (!ASPECT_RATIO_PATTERN.test(record.aspectRatio)) {
    throw new Error(`Invalid supplement aspect ratio: ${record.aspectRatio}`);
  }
  const [width, height] = record.aspectRatio.split(":").map(Number);
  if (!(width > 0) || !(height > 0)) {
    throw new Error(`Invalid supplement aspect ratio: ${record.aspectRatio}`);
  }
  if (
    !(
      Number(record.durationSeconds) >= 3 &&
      Number(record.durationSeconds) <= 15
    )
  ) {
    throw new Error("Supplement duration must be between 3 and 15 seconds.");
  }
  if (!Array.isArray(record.references) || record.references.length === 0) {
    throw new Error("Supplement task requires at least one reference.");
  }
  const counts = { audio: 0, image: 0, video: 0 };
  for (const reference of record.references) {
    const kind = String(reference?.kind || "").trim();
    if (!(kind in counts))
      throw new Error(`Unsupported supplement reference kind: ${kind}`);
    counts[kind] += 1;
    if (!String(reference?.path || "").trim())
      throw new Error("Supplement reference path is required.");
  }
  if (isMinimaxH3Model(record.model)) {
    if (
      counts.video > 0 &&
      record.unsupportedVideoReferencesConfirmed !== true
    ) {
      throw new Error(`${record.model} 模型不支持视频参考`);
    }
    if (counts.image === 0) {
      throw new Error(
        `${record.model} 补镜头任务使用音频参考时至少需要一张图片参考。`,
      );
    }
  }
  for (const [kind, count] of Object.entries(counts)) {
    if (isMinimaxH3Model(record.model) && kind === "video") {
      continue;
    }
    if (count > REFERENCE_LIMITS[kind]) {
      throw new Error(
        `Supplement task accepts at most ${REFERENCE_LIMITS[kind]} ${kind} references; got ${count}.`,
      );
    }
  }
}

function referenceMediaOptions(context) {
  const options = { audioFiles: [], imageFiles: [], videoFiles: [] };
  for (const reference of context.record.references) {
    const absolutePath = resolveProjectFile(
      context.projectRoot,
      reference.path,
      "reference path",
    );
    if (!existsSync(absolutePath)) {
      throw new Error(`Supplement reference does not exist: ${reference.path}`);
    }
    options[`${reference.kind}Files`].push(absolutePath);
  }
  return options;
}

function referencesForSupplementSubmission(record) {
  if (!isMinimaxH3Model(record.model)) return record.references;
  return record.references.filter((reference) => reference.kind !== "video");
}

function isMinimaxH3Model(model) {
  return String(model || "")
    .trim()
    .startsWith(MINIMAX_H3_MODEL_PREFIX);
}

function firstVideoArtifact(output) {
  const artifacts = Array.isArray(output?.artifacts) ? output.artifacts : [];
  const video = artifacts.find(
    (artifact) =>
      artifact?.kind === "video" && (artifact.localPath || artifact.url),
  );
  if (video) return video;
  const local = Array.isArray(output?.localFiles)
    ? output.localFiles.find((file) => file?.kind === "video" && file.path)
    : undefined;
  if (local) return { localPath: local.path, url: local.url || "" };
  const url =
    output?.resultUrls?.find((value) => typeof value === "string") || "";
  return { localPath: "", url };
}

async function downloadFile(url, targetPath, fetchImpl) {
  const { bytes } = await fetchTaskResultFile(url, { fetchImpl });
  await writeFile(targetPath, bytes);
}

async function updateTask(context, patch) {
  context.record = {
    ...context.record,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await writeJson(context.statePath, context.record);
  return context.record;
}

async function startTaskHeartbeat(context, requestedIntervalMs) {
  const intervalMs =
    Number.isFinite(requestedIntervalMs) && requestedIntervalMs > 0
      ? requestedIntervalMs
      : 5_000;
  await updateTask(context, { heartbeatAt: new Date().toISOString() });
  let stopped = false;
  let pendingWrite = Promise.resolve();
  const timer = setInterval(() => {
    pendingWrite = pendingWrite
      .then(async () => {
        if (stopped) return;
        await updateTask(context, { heartbeatAt: new Date().toISOString() });
      })
      .catch(() => undefined);
  }, intervalMs);
  timer.unref?.();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await pendingWrite;
  };
}

async function failTask(context, message, taskNo = "") {
  const record = await updateTask(context, {
    status: "failed",
    error: message,
    ...(taskNo && !context.record.taskNo ? { taskNo } : {}),
  });
  const error = new Error(message);
  error.taskRecord = record;
  return error;
}

async function writeJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporaryPath, filePath);
}

function resolveProjectFile(projectRoot, relativePath, label) {
  if (path.isAbsolute(relativePath))
    throw new Error(`${label} must be project-relative.`);
  const resolved = path.resolve(projectRoot, relativePath);
  assertInside(projectRoot, resolved, label);
  return resolved;
}

function assertInside(root, candidate, label) {
  const relative = path.relative(root, candidate);
  if (!relative || (!relative.startsWith("..") && !path.isAbsolute(relative)))
    return;
  throw new Error(`${label} must stay inside the project root.`);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) args[key] = true;
    else {
      args[key] = value;
      index += 1;
    }
  }
  return args;
}

function requiredArg(args, key) {
  const value = String(args[key] || "").trim();
  if (!value) throw new Error(`Missing --${key}.`);
  return value;
}

function errorMessage(error) {
  return error?.message || String(error);
}
