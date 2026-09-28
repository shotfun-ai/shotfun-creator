import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  buildNewsBroadcastVideoPlan,
  runNewsBroadcastVideoWorkflow,
} from '../../scripts/workflows/news-broadcast-video-workflow.js';

const tempDirs = [];

function options(overrides = {}) {
  return {
    projectCode: 'demo',
    inputPayload: {
      title: 'Sample briefing',
      stories: [{ title: 'Sample story', summary: 'A short update.' }],
      narration: { text: 'This is a sample briefing.', durationSeconds: 10 },
    },
    useShotfunTts: true,
    generateStoryVisuals: false,
    ...overrides,
  };
}

async function runOptions(overrides = {}) {
  const outputDir = await mkdtemp(path.join(os.tmpdir(), 'shotfun-seed-broadcast-'));
  tempDirs.push(outputDir);
  return options({
    outputDir,
    confirm: true,
    approveConfirmationPlan: true,
    approveAudienceAndStyle: true,
    approveStoryPlan: true,
    ...overrides,
  });
}

describe('news broadcast audio defaults', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('estimates Seed Audio narration by seconds, including during dry-run', () => {
    for (const dryRun of [false, true]) {
      const plan = buildNewsBroadcastVideoPlan(options({ dryRun, approveTtsPreview: true }));
      const narration = plan.steps.find((step) => step.name === 'narration');
      assert.equal(narration.registryId, 'audio.seed_audio');
      assert.equal(narration.durationSeconds, 10);
      assert.equal(plan.cost.estimated, 50);
    }
  });

  it('includes a pending Seed Audio preview in the cost estimate', () => {
    const plan = buildNewsBroadcastVideoPlan(options());
    const preview = plan.steps.find((step) => step.name === 'tts-preview');
    assert.equal(preview.registryId, 'audio.seed_audio');
    assert.ok(preview.durationSeconds >= 5);
    assert.equal(plan.cost.estimated, 50 + preview.durationSeconds * 5);
  });

  it('retains explicitly selected catalog TTS with duration-based pricing', () => {
    const plan = buildNewsBroadcastVideoPlan(options({ voicePlatform: 'minimax', approveTtsPreview: true }));
    assert.equal(plan.steps.find((step) => step.name === 'narration').registryId, 'audio.tts_single_voice');
    assert.equal(plan.cost.estimated, 30);
  });

  it('generates the voice preview with Seed Audio by default', async () => {
    const calls = [];
    const result = await runNewsBroadcastVideoWorkflow(await runOptions(), {
      generateAudio: async (input) => { calls.push(input); return { taskNo: 'preview-1' }; },
    });
    const manifest = JSON.parse(await readFile(result.manifest, 'utf8'));
    assert.equal(manifest.status, 'needs-tts-approval');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, 'seed-audio');
    assert.equal(calls[0].voicePlatform, undefined);
    assert.ok(calls[0].durationSeconds >= 5);
  });

  it('generates full narration with Seed Audio after preview approval', async () => {
    const calls = [];
    const result = await runNewsBroadcastVideoWorkflow(await runOptions({ approveTtsPreview: true, approveBgmStyle: true }), {
      generateAudio: async (input) => { calls.push(input); return { taskNo: 'narration-1' }; },
    });
    const manifest = JSON.parse(await readFile(result.manifest, 'utf8'));
    assert.equal(manifest.status, 'needs-narration-approval');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, 'seed-audio');
    assert.equal(calls[0].text, 'This is a sample briefing.');
    assert.equal(calls[0].durationSeconds, 10);
    const sidecar = JSON.parse(await readFile(path.join(result.outputDir, 'steps', '02-narration.json'), 'utf8'));
    assert.equal(sidecar.registryId, 'audio.seed_audio');
    assert.equal(sidecar.summary.voicePlatform, 'seed_audio');
  });

  it('requires cost approval before submitting a paid preview', async () => {
    let calls = 0;
    const optionsForRun = await runOptions({ confirm: false });
    const previous = process.env.SHOTFUN_CONFIRM_COST_ABOVE;
    process.env.SHOTFUN_CONFIRM_COST_ABOVE = '5';
    try {
      await assert.rejects(() => runNewsBroadcastVideoWorkflow(optionsForRun, {
        generateAudio: async () => { calls += 1; return {}; },
      }), /rerun with --confirm/);
    } finally {
      if (previous === undefined) delete process.env.SHOTFUN_CONFIRM_COST_ABOVE;
      else process.env.SHOTFUN_CONFIRM_COST_ABOVE = previous;
    }
    assert.equal(calls, 0);
  });
});
