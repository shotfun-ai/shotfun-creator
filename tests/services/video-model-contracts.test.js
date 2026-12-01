import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { generateVideo } from '../../scripts/services/image-to-video-service.js';
import { resolveTaskPreset } from '../../scripts/core/task-registry.js';

const cnDeps = { resolveMemberRegion: () => 'CN' };
const base = {
  projectCode: 'demo', prompt: 'A sample scene', aspectRatio: '16:9', dryRun: true,
  imageRefs: ['assetId://image-001'],
};

describe('updated video model contracts', () => {
  it('routes SD assets without groups and normalizes all submitted asset reference arrays', async () => {
    for (const model of ['sd2.0-720p', 'sd2_mini_720p', 'sd2_mini_720p_discount', 'sd2.0-fast-720p', 'sd2.0-1080p', 'sd2.5-720p']) {
      const preset = resolveTaskPreset('video', model);
      assert.deepEqual(preset.assetPipeline.group, { required: false });
      assert.equal(preset.assetPipeline.asset.taskCode, model === 'sd2.5-720p' ? 'sd25_asset_create' : 'sd20_asset_create');
      const result = await generateVideo({
        ...base, model,
        input: { imageUrls: ['Asset://image-001'], audioUrls: ['Asset://voice-001'] },
      }, cnDeps);
      assert.deepEqual(result.request.inputParams.imageUrls, ['assetId://image-001']);
      assert.deepEqual(result.request.inputParams.audioUrls, ['assetId://voice-001']);
      assert.equal(result.request.inputParams.groupId, undefined);
    }
  });

  it('rejects every reference-video entry point for Mini Discount before submission', async () => {
    for (const inputs of [
      { videoUrls: ['https://example.com/ref.mp4'] },
      { videoRefs: ['assetId://video-001'] },
      { videoRefs: ['Asset://video-001'] },
      { videoFiles: ['/missing/reference.mp4'] },
      { input: { videoUrls: ['https://example.com/ref.mp4'] } },
    ]) {
      await assert.rejects(() => generateVideo({ ...base, model: 'sd2_mini_720p_discount', ...inputs }, cnDeps), /does not support reference video inputs/);
    }
    const result = await generateVideo({ ...base, model: 'sd2_mini_720p_discount', durationSeconds: 5 }, cnDeps);
    assert.equal(result.request.taskCode, 'sd20_mini_720p_shotfun_discount');
    assert.equal(result.request.inputParams.resolution, '720p');
    assert.equal(resolveTaskPreset('video', 'sd2_mini_720p_discount').price.credits, 65);
  });

  it('enforces the current Wanx models task codes, 720P output, and 4–30 second range', async () => {
    for (const [model, taskCode, credits] of [
      ['wanx-3.0', 'agent_r2v_bailian_wan_30_cn', 150],
      ['wanx-3.0-discount-720p', 'video_discount_wan30_720P', 100],
    ]) {
      for (const region of ['CN', 'EN']) {
        for (const durationSeconds of [4, 30]) {
          const result = await generateVideo({ ...base, imageRefs: [], imageUrls: ['https://example.com/reference.png'], model, durationSeconds }, { resolveMemberRegion: () => region });
          assert.equal(result.request.taskCode, taskCode);
          assert.equal(result.request.inputParams.resolution, '720p');
        }
      }
      assert.equal(resolveTaskPreset('video', model).price.credits, credits);
      for (const durationSeconds of [3, 31]) {
        await assert.rejects(() => generateVideo({ ...base, imageRefs: [], model, durationSeconds }, cnDeps), /durationSeconds must be/);
      }
    }
  });
});
