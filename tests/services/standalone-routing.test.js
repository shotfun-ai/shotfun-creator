import assert from 'node:assert/strict';
import test from 'node:test';
import { listTaskDefinitions, resolveTaskPreset } from '../../scripts/core/task-registry.js';
import { generateVideo } from '../../scripts/services/image-to-video-service.js';
import { generateAudio } from '../../scripts/services/audio-generation-service.js';

for (const region of ['CN', 'EN']) {
  test(`standalone ${region} plans every registered video model without host auth files`, async () => {
    for (const preset of listTaskDefinitions({ category: 'video' })) {
      const result = await generateVideo({
        projectCode: 'demo',
        model: preset.key,
        prompt: 'A person walks beside a lake',
        imageUrls: ['https://example.com/person.png'],
        aspectRatio: '9:16',
        durationSeconds: 5,
        dryRun: true,
      }, { environment: { SHOTFUN_REGION: region } });
      assert.equal(result.ok, true, preset.key);
      assert.equal(result.request.taskCode, resolveTaskPreset('video', preset.key, { region }).taskCode, preset.key);
    }
  });

  test(`standalone ${region} routes multimodal audio without host auth files`, async () => {
    const result = await generateAudio({
      projectCode: 'demo', kind: 'seed-audio', prompt: 'A calm greeting', durationSeconds: 5, dryRun: true,
    }, { environment: { SHOTFUN_REGION: region } });
    assert.equal(result.request.taskCode, resolveTaskPreset('audio', 'seed-audio', { region }).taskCode);
  });
}
