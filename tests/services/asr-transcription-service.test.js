// Covers the standalone ASR-only CLI service: no SRT generation, no burn-in step.
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { defaultAsrOutputPath, runAsrTranscription } from '../../scripts/services/asr-transcription-service.js';

const tempDirs = [];

describe('ASR transcription service', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('writes a dry-run ASR request without planning SRT', async () => {
    const outputDir = await makeTempDir();

    const result = await runAsrTranscription({
      projectCode: 'demo',
      audioUrl: 'https://example.com/source.wav',
      dryRun: true,
      runId: 'asr-dry-run',
      outputDir,
    });

    assert.equal(result.ok, true);
    assert.equal(result.dryRun, true);
    assert.equal(result.plan.steps.length, 1);
    assert.equal(result.plan.steps[0].taskCode, 'agent_asr_bailian_transcription_v2');
    assert.deepEqual(result.plan.steps[0].inputParams, {
      audioUrls: ['https://example.com/source.wav'],
    });

    const manifest = await readJson(path.join(result.outputDir, 'manifest.json'));
    assert.equal(manifest.workflow, 'asr-transcription');
    assert.equal(manifest.status, 'dry-run');
    assert.equal(manifest.steps.length, 1);
  });

  it('runs ASR once, downloads JSON, and returns the ASR artifact only', async () => {
    const outputDir = await makeTempDir();
    const calls = [];

    const result = await runAsrTranscription(
      {
        projectCode: 'demo',
        audioFile: '/tmp/source.wav',
        runId: 'asr-run',
        outputDir,
      },
      {
        client: {},
        uploadFiles: async (_client, files, uploadPath) => {
          assert.deepEqual(files, ['/tmp/source.wav']);
          assert.equal(uploadPath, 'asr-transcription-audio');
          return {
            urls: ['https://example.com/uploaded.wav'],
            uploads: [{ url: 'https://example.com/uploaded.wav' }],
          };
        },
        runTask: async ({ taskCode, inputParams, meta }) => {
          calls.push({ taskCode, inputParams, meta });
          return {
            ok: true,
            taskNo: 'task-asr',
            status: 'SUCCESS',
            resultUrls: ['https://example.com/asr.json'],
            resultPayload: { videoUrl: 'https://example.com/asr.json' },
          };
        },
        fetchText: async () => '{"sentences":[{"text":"你好","begin_time":0,"end_time":1000}]}',
      },
    );

    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].taskCode, 'agent_asr_bailian_transcription_v2');
    assert.equal(calls[0].meta.operation, 'asr-cn');
    assert.deepEqual(calls[0].inputParams.audioUrls, ['https://example.com/uploaded.wav']);
    assert.equal(result.userArtifacts.length, 1);
    assert.equal(result.userArtifacts[0].name, 'asr-json');

    const asr = await readFile(defaultAsrOutputPath(result.outputDir), 'utf8');
    assert.match(asr, /"text": "你好"/);

    const manifest = await readJson(path.join(result.outputDir, 'manifest.json'));
    assert.equal(manifest.status, 'success');
    assert.equal(manifest.steps[0].taskCode, 'agent_asr_bailian_transcription_v2');
    assert.equal(manifest.steps.length, 1);
  });

  it('rejects ambiguous ASR sources before upload or task submission', async () => {
    await assert.rejects(
      () =>
        runAsrTranscription({
          audioUrl: 'https://example.com/a.wav',
          videoUrl: 'https://example.com/a.mp4',
          dryRun: true,
        }),
      /requires exactly one/,
    );
  });

  it('resumes a local-file ASR task without uploading or creating a replacement', async () => {
    const outputDir = await makeTempDir();
    const onTaskSubmitted = async () => {};
    let received;

    const result = await runAsrTranscription(
      {
        projectCode: 'demo',
        audioFile: '/tmp/source.wav',
        runId: 'asr-resume',
        outputDir,
        resumeTaskNo: 'TASK-ASR-RESUME',
        onTaskSubmitted,
      },
      {
        client: {},
        uploadFiles: async () => {
          throw new Error('resume must not upload');
        },
        runTask: async (request) => {
          received = request;
          return {
            ok: true,
            taskNo: 'TASK-ASR-RESUME',
            status: 'SUCCESS',
            resultPayload: { videoUrl: 'https://example.com/asr.json' },
          };
        },
        fetchText: async () => '{"sentences":[]}',
      },
    );

    assert.equal(received.resumeTaskNo, 'TASK-ASR-RESUME');
    assert.equal(received.onTaskSubmitted, onTaskSubmitted);
    assert.match(received.inputParams.audioUrls[0], /resume\.shotfun\.invalid/);
    assert.equal(result.taskNo, 'TASK-ASR-RESUME');
  });
});

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shotfun-asr-'));
  tempDirs.push(dir);
  return dir;
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}
