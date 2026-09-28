// 覆盖批量执行入口的参数解析、并发限制、单项失败隔离、resume 跳过逻辑和 manifest/index 落盘。
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ShotFunOpenApiError } from '../../scripts/core/api-client.js';
import { parseArgv, runBatch } from '../../scripts/cli/batch-run.js';

const tempDirs = [];

describe('batch-run: parseArgv', () => {
  it('parses capability/items/project-code into an options object', () => {
    const { options, help } = parseArgv([
      '--capability',
      'text-to-image',
      '--items',
      './items.json',
      '--project-code',
      'demo',
    ]);

    assert.equal(help, false);
    assert.deepEqual(options, {
      capability: 'text-to-image',
      itemsPath: './items.json',
      projectCode: 'demo',
    });
  });

  it('parses --concurrency as a number and --resume as a string', () => {
    const { options } = parseArgv([
      '--capability',
      'text-to-image',
      '--items',
      './items.json',
      '--concurrency',
      '5',
      '--resume',
      'run-123',
    ]);

    assert.equal(options.concurrency, 5);
    assert.equal(options.resumeRunId, 'run-123');
  });

  it('flags --help without requiring other options', () => {
    const { options, help } = parseArgv(['--help']);
    assert.equal(help, true);
    assert.deepEqual(options, {});
  });

  it('throws on an unrecognized flag', () => {
    assert.throws(() => parseArgv(['--bogus']), /Unknown option/);
  });
});

describe('batch-run: runBatch', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('rejects an unregistered capability before touching the filesystem', async () => {
    await assert.rejects(
      () => runBatch({ capability: 'not-a-capability', items: [{ prompt: 'a' }] }),
      /Unknown capability/,
    );
  });

  it('rejects an empty items array', async () => {
    await assert.rejects(() => runBatch({ capability: 'text-to-image', items: [] }), /non-empty/);
  });

  it('rejects a capability whose real schema serviceFn is not a plain string (array form)', async () => {
    const outputDir = await makeTempDir();
    await assert.rejects(
      () =>
        runBatch({
          capability: 'asset',
          items: [{ name: 'a' }],
          deps: { outputDir },
        }),
      /not batch-run compatible/,
    );
  });

  it('rejects a capability with no serviceFn at all (documentation-only schemaMode)', async () => {
    const outputDir = await makeTempDir();
    await assert.rejects(
      () =>
        runBatch({
          capability: 'workflow-single-shot',
          items: [{ prompt: 'a' }],
          deps: { outputDir },
        }),
      /not batch-run compatible/,
    );
  });

  it('rejects when a custom deps.resolveServiceFn does not return a function', async () => {
    const outputDir = await makeTempDir();
    await assert.rejects(
      () =>
        runBatch({
          capability: 'text-to-image',
          items: [{ prompt: 'a' }],
          deps: { outputDir, resolveServiceFn: async () => undefined },
        }),
      /non-function serviceFn/,
    );
  });

  it('runs every item, forcing wait:true and falling back to the batch projectCode', async () => {
    const outputDir = await makeTempDir();
    const calls = [];
    const serviceFn = async (options) => {
      calls.push(options);
      return {
        ok: true,
        taskNo: `task-${calls.length}`,
        status: 'SUCCESS',
        resultUrls: [`https://cdn.example.com/${calls.length}.png`],
      };
    };

    const result = await runBatch({
      capability: 'text-to-image',
      items: [
        { prompt: 'a', wait: false },
        { prompt: 'b', wait: false, projectCode: 'item-project' },
      ],
      projectCode: 'default-project',
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    assert.equal(result.ok, true);
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(result.summary, { total: 2, succeeded: 2, failed: 0 });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].wait, true);
    assert.equal(calls[0].projectCode, 'default-project');
    assert.equal(calls[1].projectCode, 'item-project');
    assert.equal(result.userArtifacts.length, 2);
    assert.equal(result.tasks.length, 2);
    assert.equal(result.tasks[0].status, 'succeeded');
    assert.equal(result.tasks[0].taskNo, 'task-1');
    assert.equal(result.tasks[0].userArtifacts.length, 1);
  });

  it('limits concurrent service calls to the requested value', async () => {
    const outputDir = await makeTempDir();
    let active = 0;
    let maxActive = 0;
    const serviceFn = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return { ok: true, taskNo: 'task', status: 'SUCCESS', resultUrls: ['https://cdn.example.com/x.png'] };
    };

    await runBatch({
      capability: 'text-to-image',
      items: Array.from({ length: 6 }, (_, index) => ({ prompt: `p${index}` })),
      concurrency: 2,
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    assert.equal(maxActive, 2);
  });

  it('keeps other items running when one item throws, and reports it in failures', async () => {
    const outputDir = await makeTempDir();
    const serviceFn = async (options) => {
      if (options.prompt === 'boom') throw new Error('upstream exploded');
      return { ok: true, taskNo: 'task', status: 'SUCCESS', resultUrls: ['https://cdn.example.com/x.png'] };
    };

    const result = await runBatch({
      capability: 'text-to-image',
      items: [{ prompt: 'ok-1' }, { prompt: 'boom' }, { prompt: 'ok-2' }],
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'partial_failed');
    assert.deepEqual(result.summary, { total: 3, succeeded: 2, failed: 1 });
    assert.deepEqual(result.failures, [{ index: 1, error: 'upstream exploded' }]);
    assert.equal(result.tasks.length, 3);
    assert.equal(result.tasks[0].status, 'succeeded');
    assert.equal(result.tasks[0].taskNo, 'task');
    assert.equal(result.tasks[1].status, 'failed');
    assert.equal(result.tasks[1].error, 'upstream exploded');
    assert.equal(result.tasks[2].status, 'succeeded');
    assert.equal(result.tasks[2].taskNo, 'task');
  });

  it('preserves successful audio artifacts when an audio-generation item fails', async () => {
    const outputDir = await makeTempDir();
    const serviceFn = async (options) => {
      if (options.text === 'boom') throw new Error('积分不足');
      return {
        ok: true,
        taskNo: 'audio-task-001',
        status: 'SUCCESS',
        category: 'audio',
        resultUrls: ['https://cdn.example.com/narration.mp3'],
      };
    };

    const result = await runBatch({
      capability: 'audio-generation',
      items: [
        { kind: 'single', voiceId: 'voice-1', text: 'ok' },
        { kind: 'single', voiceId: 'voice-1', text: 'boom' },
      ],
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'partial_failed');
    assert.deepEqual(result.summary, { total: 2, succeeded: 1, failed: 1 });
    assert.equal(result.tasks[0].taskNo, 'audio-task-001');
    assert.equal(result.tasks[0].userArtifacts[0].kind, 'audio');
    assert.equal(result.tasks[0].userArtifacts[0].url, 'https://cdn.example.com/narration.mp3');
    assert.equal(result.tasks[1].status, 'failed');
    assert.equal(result.tasks[1].taskNo, undefined);
    assert.deepEqual(result.failures, [{ index: 1, error: '积分不足' }]);
  });

  it('keeps subtask artifacts when a batch item fails with structured partial output', async () => {
    const outputDir = await makeTempDir();
    const serviceFn = async () => {
      const error = new Error('cloned TTS failed');
      error.output = {
        ok: false,
        status: 'partial_failed',
        summary: { total: 2, succeeded: 1, failed: 1 },
        tasks: [
          { index: 0, status: 'succeeded', taskNo: 'clone-001' },
          { index: 1, status: 'failed', error: '积分不足' },
        ],
        userArtifacts: [{ kind: 'audio', name: 'voice-clone-preview', url: 'https://cdn.example.com/clone.mp3' }],
        failures: [{ index: 1, error: '积分不足' }],
        error: '积分不足',
      };
      throw error;
    };

    const result = await runBatch({
      capability: 'audio-generation',
      items: [{ kind: 'clone', voiceUrl: 'https://cdn.example.com/voice.mp3', text: 'Hello' }],
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'partial_failed');
    assert.deepEqual(result.summary, { total: 1, succeeded: 0, failed: 1 });
    assert.equal(result.userArtifacts[0].url, 'https://cdn.example.com/clone.mp3');
    assert.equal(result.tasks[0].tasks[0].taskNo, 'clone-001');
    assert.equal(result.tasks[0].summary.succeeded, 1);
  });

  it('records a string thrown by the service fn as the failure error, not undefined', async () => {
    const outputDir = await makeTempDir();
    const serviceFn = async () => {
      throw 'plain string failure';
    };

    const result = await runBatch({
      capability: 'text-to-image',
      items: [{ prompt: 'a' }],
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.failures, [{ index: 0, error: 'plain string failure' }]);
    assert.deepEqual(result.tasks.map((task) => task.status), ['failed']);
  });

  it('preserves task numbers for items that fail after the remote task was created', async () => {
    const outputDir = await makeTempDir();
    const serviceFn = async () => {
      throw new ShotFunOpenApiError('Task remote-task-001 timed out after 1200000ms.', {
        taskNo: 'remote-task-001',
        status: 'processing',
      });
    };

    const result = await runBatch({
      capability: 'text-to-image',
      items: [{ prompt: 'eventually succeeds remotely' }],
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'failed');
    assert.equal(result.tasks[0].status, 'failed');
    assert.equal(result.tasks[0].taskNo, 'remote-task-001');
    assert.equal(result.failures[0].taskNo, 'remote-task-001');
  });

  it('resumes a run by skipping succeeded items and retrying failed ones', async () => {
    const outputDir = await makeTempDir();
    let callCount = 0;
    const firstServiceFn = async (options) => {
      callCount += 1;
      if (options.prompt === 'will-fail') throw new Error('temporary failure');
      return { ok: true, taskNo: 'task', status: 'SUCCESS', resultUrls: ['https://cdn.example.com/x.png'] };
    };

    const items = [{ prompt: 'will-succeed' }, { prompt: 'will-fail' }];
    const firstRun = await runBatch({
      capability: 'text-to-image',
      items,
      projectCode: 'resume-project',
      deps: { outputDir, resolveServiceFn: async () => firstServiceFn },
    });

    assert.equal(firstRun.ok, false);
    assert.equal(callCount, 2);

    const secondServiceFn = async () => {
      callCount += 1;
      return { ok: true, taskNo: 'task-retry', status: 'SUCCESS', resultUrls: ['https://cdn.example.com/y.png'] };
    };

    const secondRun = await runBatch({
      capability: 'text-to-image',
      items,
      projectCode: 'resume-project',
      resumeRunId: firstRun.runId,
      deps: { outputDir, resolveServiceFn: async () => secondServiceFn },
    });

    assert.equal(callCount, 3);
    assert.equal(secondRun.ok, true);
    assert.equal(secondRun.status, 'succeeded');
    assert.deepEqual(secondRun.summary, { total: 2, succeeded: 2, failed: 0 });
    assert.equal(secondRun.tasks[0].taskNo, 'task');
    assert.equal(secondRun.tasks[1].taskNo, 'task-retry');
  });

  it('rejects resuming a run when the item count has changed', async () => {
    const outputDir = await makeTempDir();
    const serviceFn = async () => ({
      ok: true,
      taskNo: 'task',
      status: 'SUCCESS',
      resultUrls: ['https://cdn.example.com/x.png'],
    });

    const items = [{ prompt: 'a' }, { prompt: 'b' }];
    const firstRun = await runBatch({
      capability: 'text-to-image',
      items,
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    const changedItems = [{ prompt: 'a' }, { prompt: 'b' }, { prompt: 'c' }];
    await assert.rejects(
      () =>
        runBatch({
          capability: 'text-to-image',
          items: changedItems,
          resumeRunId: firstRun.runId,
          deps: { outputDir, resolveServiceFn: async () => serviceFn },
        }),
      /item count changed/,
    );
  });

  it('re-runs a previously-succeeded item when its content changed at the same index, even with same count', async () => {
    const outputDir = await makeTempDir();
    let callCount = 0;
    const firstServiceFn = async () => {
      callCount += 1;
      return { ok: true, taskNo: 'task', status: 'SUCCESS', resultUrls: ['https://cdn.example.com/x.png'] };
    };

    const items = [{ prompt: 'will-succeed' }, { prompt: 'also-succeeds' }];
    const firstRun = await runBatch({
      capability: 'text-to-image',
      items,
      deps: { outputDir, resolveServiceFn: async () => firstServiceFn },
    });
    assert.equal(firstRun.ok, true);
    assert.equal(callCount, 2);

    // Same length, but index 0's content changed (e.g. user edited items.json between runs).
    const modifiedItems = [{ prompt: 'CHANGED-CONTENT' }, { prompt: 'also-succeeds' }];
    const secondServiceFn = async () => {
      callCount += 1;
      return { ok: true, taskNo: 'task-retry', status: 'SUCCESS', resultUrls: ['https://cdn.example.com/y.png'] };
    };

    const secondRun = await runBatch({
      capability: 'text-to-image',
      items: modifiedItems,
      resumeRunId: firstRun.runId,
      deps: { outputDir, resolveServiceFn: async () => secondServiceFn },
    });

    // The changed item (index 0) must be re-run; only the unchanged item (index 1) is skipped.
    assert.equal(callCount, 3);
    assert.equal(secondRun.ok, true);
  });

  it('persists manifest items and a project run summary under outputDir', async () => {
    const outputDir = await makeTempDir();
    const serviceFn = async () => ({
      ok: true,
      taskNo: 'task-1',
      status: 'SUCCESS',
      resultUrls: ['https://cdn.example.com/x.png'],
    });

    const result = await runBatch({
      capability: 'text-to-image',
      items: [{ prompt: 'a' }],
      projectCode: 'manifest-project',
      deps: { outputDir, resolveServiceFn: async () => serviceFn },
    });

    const manifest = JSON.parse(await readFile(result.manifest, 'utf8'));
    assert.equal(manifest.runId, result.runId);
    assert.equal(manifest.items[0].status, 'succeeded');
    assert.equal(manifest.items[0].taskNo, 'task-1');

    const latestPath = path.join(outputDir, 'projects', 'manifest-project', 'latest.json');
    const latest = JSON.parse(await readFile(latestPath, 'utf8'));
    assert.equal(latest.runId, result.runId);
    assert.equal(latest.ok, true);
    assert.equal(latest.status, 'succeeded');
  });

  it('does not abort the batch when manifest persistence fails mid-run', async () => {
    const outputDir = await makeTempDir();
    const serviceFn = async (options) => {
      if (options.prompt === 'boom') throw new Error('upstream exploded');
      return { ok: true, taskNo: 'task', status: 'SUCCESS', resultUrls: ['https://cdn.example.com/x.png'] };
    };
    let writeManifestCalls = 0;
    const failingWriteManifest = async () => {
      writeManifestCalls += 1;
      throw new Error('disk full');
    };

    const result = await runBatch({
      capability: 'text-to-image',
      items: [{ prompt: 'ok-1' }, { prompt: 'boom' }, { prompt: 'ok-2' }],
      deps: { outputDir, resolveServiceFn: async () => serviceFn, writeManifest: failingWriteManifest },
    });

    assert.equal(result.ok, false);
    assert.deepEqual(result.summary, { total: 3, succeeded: 2, failed: 1 });
    assert.deepEqual(result.failures, [{ index: 1, error: 'upstream exploded' }]);
    assert.ok(writeManifestCalls > 0, 'failing writeManifest mock should have been invoked');
  });

  it('gives an actionable error when resuming with a mismatched project-code', async () => {
    const outputDir = await makeTempDir();
    await assert.rejects(
      () =>
        runBatch({
          capability: 'text-to-image',
          items: [{ prompt: 'a' }],
          projectCode: 'no-such-project',
          resumeRunId: 'run-does-not-exist',
          deps: { outputDir },
        }),
      (error) => {
        assert.match(error.message, /Cannot resume run/);
        assert.match(error.message, /--project-code/);
        return true;
      },
    );
  });
});

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shotfun-batch-run-'));
  tempDirs.push(dir);
  return dir;
}
