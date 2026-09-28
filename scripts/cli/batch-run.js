#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { ShotFunOpenApiError, extractTaskNo } from '../core/api-client.js';
import { CAPABILITY_SCHEMA } from '../core/capability-schema.js';
import {
  SKILL_ROOT_DIR,
  buildOutputPaths,
  ensureRunDirectories,
  generateRunId,
  writeProjectRunSummary,
} from '../core/output-paths.js';
import { formatAgentTaskOutput, writeJson } from '../core/shotfun-service.js';
import { createLimiter, hashInputs, writeManifest } from '../core/workflow-runtime.js';

export async function runBatch({
  capability,
  items,
  projectCode,
  concurrency,
  resumeRunId,
  deps = {},
} = {}) {
  const schema = CAPABILITY_SCHEMA[capability];
  if (!schema) throw new ShotFunOpenApiError(`Unknown capability: ${capability}`);
  if (!Array.isArray(items) || items.length === 0) {
    throw new ShotFunOpenApiError('--items must resolve to a non-empty JSON array.');
  }
  if (typeof schema.serviceFn !== 'string') {
    throw new ShotFunOpenApiError(
      `Capability '${capability}' is not batch-run compatible (schemaMode: ${schema.schemaMode}, serviceFn: ${JSON.stringify(schema.serviceFn)})`,
    );
  }

  const resolveServiceFn = deps.resolveServiceFn || defaultResolveServiceFn;
  const serviceFn = await resolveServiceFn(schema);
  if (typeof serviceFn !== 'function') {
    throw new ShotFunOpenApiError(
      `Capability '${capability}' resolved a non-function serviceFn (got ${typeof serviceFn}); batch-run cannot proceed.`,
    );
  }

  const persistManifestFn = deps.writeManifest || writeManifest;

  const runId = resumeRunId || generateRunId();
  const paths = buildOutputPaths({ runId, outputDir: deps.outputDir, projectName: projectCode });
  const readyPaths = await ensureRunDirectories(paths);

  const manifestItems = resumeRunId
    ? await loadResumableManifestItems(readyPaths.manifestPath, items, resumeRunId)
    : items.map((item, index) => ({ index, status: 'pending', inputHash: hashInputs(item) }));

  const startedAt = new Date().toISOString();

  // Serialize manifest writes: concurrent items finishing in the same tick would otherwise race
  // on atomicWriteJson's tmp-file rename (tmp path collides on identical Date.now() + pid).
  // A single write failure (e.g. disk full) must not abort the batch or poison the queue for
  // subsequent writes — manifest persistence is best-effort bookkeeping, not the source of truth
  // for the final summary (which is recomputed from in-memory manifestItems below).
  let manifestWriteQueue = Promise.resolve();
  const persistManifest = () => {
    manifestWriteQueue = manifestWriteQueue
      .catch(() => {})
      .then(() => persistManifestFn(readyPaths.runDir, { capability, runId, startedAt, items: manifestItems }))
      .catch((error) => {
        console.error(`[batch-run] failed to persist manifest for run ${runId}: ${error?.message ?? String(error)}`);
      });
    return manifestWriteQueue;
  };

  await persistManifest();

  const limit = createLimiter(concurrency);

  await Promise.all(
    items.map((item, index) =>
      limit(async () => {
        if (manifestItems[index].status === 'succeeded') return;
        manifestItems[index] = await runOne({ serviceFn, item, index, projectCode });
        await persistManifest();
      }),
    ),
  );

  const succeeded = manifestItems.filter((entry) => entry.status === 'succeeded');
  const failed = manifestItems.filter((entry) => entry.status === 'failed');
  const userArtifacts = manifestItems.flatMap((entry) => entry.userArtifacts || []);
  const status = deriveBatchStatus({
    total: items.length,
    succeeded: succeeded.length,
    failed: failed.length,
    recoveredArtifacts: userArtifacts.length,
  });
  const tasks = manifestItems.map(formatBatchTask);
  const finishedAt = new Date().toISOString();

  await writeProjectRunSummary(readyPaths, {
    ok: failed.length === 0,
    status,
    runId,
    workflow: `batch-run:${capability}`,
    outputDir: readyPaths.runDir,
    userArtifacts,
    startedAt,
    finishedAt,
  });

  return {
    ok: failed.length === 0,
    status,
    summary: { total: items.length, succeeded: succeeded.length, failed: failed.length },
    runId,
    manifest: readyPaths.manifestPath,
    tasks,
    userArtifacts,
    failures: failed.map((entry) => cleanObject({ index: entry.index, taskNo: entry.taskNo, error: entry.error })),
  };
}

function deriveBatchStatus({ total, succeeded, failed, recoveredArtifacts = 0 }) {
  if (failed === 0) return 'succeeded';
  if ((succeeded > 0 && succeeded < total) || recoveredArtifacts > 0) return 'partial_failed';
  return 'failed';
}

function formatBatchTask(entry) {
  return {
    index: entry.index,
    status: entry.status,
    ...(entry.taskNo ? { taskNo: entry.taskNo } : {}),
    ...(entry.userArtifacts?.length ? { userArtifacts: entry.userArtifacts } : {}),
    ...(entry.tasks?.length ? { tasks: entry.tasks } : {}),
    ...(entry.summary ? { summary: entry.summary } : {}),
    ...(entry.error ? { error: entry.error } : {}),
    ...(entry.inputHash ? { inputHash: entry.inputHash } : {}),
  };
}

async function runOne({ serviceFn, item, index, projectCode }) {
  const inputHash = hashInputs(item);
  try {
    const options = { ...item, projectCode: item.projectCode || projectCode, wait: true };
    const result = await serviceFn(options);
    const agentOutput = formatAgentTaskOutput(result);
    return {
      index,
      status: 'succeeded',
      taskNo: agentOutput.taskNo,
      userArtifacts: agentOutput.userArtifacts,
      inputHash,
    };
  } catch (error) {
    const output = error?.output;
    if (output?.status === 'partial_failed') {
      return {
        index,
        status: 'failed',
        taskNo: extractRecoverableTaskNo(error),
        error: output.error || error?.message || String(error),
        userArtifacts: output.userArtifacts || [],
        tasks: output.tasks,
        summary: output.summary,
        failures: output.failures,
        inputHash,
      };
    }
    return cleanObject({
      index,
      status: 'failed',
      taskNo: extractRecoverableTaskNo(error),
      error: error?.message ?? String(error),
      inputHash,
    });
  }
}

function extractRecoverableTaskNo(error) {
  return extractTaskNo(error?.output) || extractTaskNo(error?.details);
}

async function loadResumableManifestItems(manifestPath, items, resumeRunId) {
  let existing;
  try {
    existing = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new ShotFunOpenApiError(
      `Cannot resume run ${resumeRunId}: ${error.message}. 请确认 --project-code 与该 run 首次执行时一致（resume 依赖 project-code 计算 run 目录路径）。`,
    );
  }
  if (items.length !== existing.items?.length) {
    throw new ShotFunOpenApiError(
      `Cannot resume run ${resumeRunId}: item count changed (was ${existing.items?.length}, now ${items.length}).`,
    );
  }
  return items.map((item, index) => {
    const previous = existing.items?.[index];
    const currentHash = hashInputs(item);
    return previous?.status === 'succeeded' && previous.inputHash === currentHash
      ? previous
      : { index, status: 'pending', inputHash: currentHash };
  });
}

async function defaultResolveServiceFn(schema) {
  const modulePath = path.join(SKILL_ROOT_DIR, schema.service);
  const module = await import(pathToFileURL(modulePath).href);
  return module[schema.serviceFn];
}

function cleanObject(value) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

export function parseArgv(argv) {
  const options = {};
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--capability':
        options.capability = argv[(i += 1)];
        break;
      case '--items':
        options.itemsPath = argv[(i += 1)];
        break;
      case '--project-code':
        options.projectCode = argv[(i += 1)];
        break;
      case '--concurrency':
        options.concurrency = Number(argv[(i += 1)]);
        break;
      case '--resume':
        options.resumeRunId = argv[(i += 1)];
        break;
      default:
        throw new ShotFunOpenApiError(`Unknown option: ${arg}`);
    }
  }
  return { options, help };
}

function printUsage() {
  console.log(`ShotFun 批量任务执行

Usage:
  node scripts/cli/batch-run.js --capability <key> --items <file.json> [options]

Options:
  --capability <key>     必填。CAPABILITY_SCHEMA 中已注册的 capability（如 text-to-image / image-to-video）
  --items <file.json>    必填。JSON 数组文件，每项字段对应该 capability 的单条 CLI 参数
  --project-code <name>  缺省 projectCode；某一项自带 projectCode 时以该项为准
  --concurrency <n>      覆盖 SHOTFUN_CONCURRENCY，硬上限 50
  --resume <runId>       跳过已成功项，只重跑 pending/failed 的项
`);
}

async function main() {
  const { options, help } = parseArgv(process.argv.slice(2));
  if (help) {
    printUsage();
    return;
  }
  if (!options.capability) throw new ShotFunOpenApiError('Missing --capability.');
  if (!options.itemsPath) throw new ShotFunOpenApiError('Missing --items.');

  const raw = await readFile(path.resolve(options.itemsPath), 'utf8');
  const items = JSON.parse(raw);

  const result = await runBatch({
    capability: options.capability,
    items,
    projectCode: options.projectCode,
    concurrency: options.concurrency,
    resumeRunId: options.resumeRunId,
  });

  writeJson(result);
  if (!result.ok) process.exitCode = 1;
}

const isMainModule = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMainModule) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error.message, details: error.details }, null, 2));
    process.exit(1);
  });
}
