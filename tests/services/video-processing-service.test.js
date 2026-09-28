// 覆盖视频处理服务的请求构造和输入来源校验。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { processVideo } from '../../scripts/services/video-processing-service.js';

describe('video processing service', () => {
  it('builds a subtitle-remove dry-run request', async () => {
    const result = await processVideo({
      projectCode: 'demo',
      operation: 'subtitle-remove',
      videoUrl: 'https://example.com/a.mp4',
      durationSeconds: 12,
      dryRun: true,
    });

    assert.deepEqual(result.request, {
      projectCode: 'demo',
      taskCode: 'ai_smart_erase',
      inputParams: {
        url: 'https://example.com/a.mp4',
        durationSeconds: 12,
      },
    });
    assert.equal(result.category, 'video-processing');
    assert.equal(result.operation, 'subtitle-remove');
  });

  it('requires either videoUrl or videoFile', async () => {
    await assert.rejects(
      () =>
        processVideo({
          projectCode: 'demo',
          operation: 'subtitle-remove',
          dryRun: true,
        }),
      /Missing --video-url or --video-file/,
    );
  });

  it('rejects unsupported video processing operations', async () => {
    await assert.rejects(
      () =>
        processVideo({
          projectCode: 'demo',
          operation: 'unsupported-operation',
          videoUrl: 'https://example.com/a.mp4',
          dryRun: true,
        }),
      /operation must be one of: subtitle-remove/,
    );
  });

  it('rejects removed upscale operation', async () => {
    await assert.rejects(
      () =>
        processVideo({
          projectCode: 'demo',
          operation: 'upscale',
          videoUrl: 'https://example.com/a.mp4',
          dryRun: true,
        }),
      /operation must be one of: subtitle-remove/,
    );
  });
});
