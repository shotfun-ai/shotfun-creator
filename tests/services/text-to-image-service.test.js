// 覆盖图片服务的默认模型请求和不支持参考图的模型约束。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DRAMA_ASSET_IMAGE_GEOMETRY,
  DRAMA_ASSET_IMAGE_WRAPPER_ENV,
  generateImage,
} from '../../scripts/services/text-to-image-service.js';

describe('text-to-image service', () => {
  it('builds the default GPT Image2 dry-run request', async () => {
    const result = await generateImage({
      projectCode: 'demo',
      prompt: 'A lake',
      dryRun: true,
    });

    assert.deepEqual(result, {
      ok: true,
      dryRun: true,
      request: {
        projectCode: 'demo',
        taskCode: 'agent_ti2i_gpt_image2_cheap',
        inputParams: {
          prompt: 'A lake',
          aspectRatio: '16:9',
          resolution: '2K',
        },
      },
      wait: false,
      category: 'image',
      model: 'gpt-image2',
    });
  });

  it('rejects text-only image references before calling the API', async () => {
    await assert.rejects(
      () =>
        generateImage({
          projectCode: 'demo',
          model: 'z-image',
          prompt: 'A character',
          imageUrls: ['https://example.com/ref.png'],
          dryRun: true,
        }),
      /text-to-image only/,
    );
  });

  it('builds the GPT Image2 cheap API dry-run request', async () => {
    const result = await generateImage({
      projectCode: 'demo',
      model: 'gpt-image2',
      prompt: 'A product poster',
      imageUrls: ['https://example.com/ref.png'],
      dryRun: true,
    });

    assert.equal(result.request.taskCode, 'agent_ti2i_gpt_image2_cheap');
    assert.deepEqual(result.request.inputParams, {
      prompt: 'A product poster',
      aspectRatio: '16:9',
      resolution: '2K',
      imageUrls: ['https://example.com/ref.png'],
    });
  });

  it('rejects direct short-drama asset image calls that bypass the wrapper', async () => {
    const projectRoot = createDramaProjectRoot();
    try {
      await assert.rejects(
        () =>
          generateImage(
            {
              projectCode: '105测试',
              model: 'gpt-image2',
              prompt:
                '三渲二，架空古代精品短剧，竖版资产参考图。生成换装参考图：沈璃_EP03_01。',
              aspectRatio: '9:16',
              resolution: '2K',
              width: 1080,
              height: 1920,
              dryRun: true,
            },
            { cwd: projectRoot },
          ),
        /generate-asset-image\.mjs/,
      );
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it('detects absolute short-drama projectCode paths outside the project cwd', async () => {
    const projectRoot = createDramaProjectRoot();
    try {
      await assert.rejects(
        () =>
          generateImage(
            {
              projectCode: projectRoot,
              model: 'gpt-image2',
              prompt: '生成角色参考图：沈璃。',
              dryRun: true,
            },
            { cwd: tmpdir() },
          ),
        /generate-asset-image\.mjs/,
      );
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it('allows wrapper-marked short-drama asset image calls and locks geometry', async () => {
    const projectRoot = createDramaProjectRoot();
    try {
      const result = await generateImage(
        {
          projectCode: '105测试',
          model: 'gpt-image2',
          prompt:
            '三渲二，架空古代精品短剧，竖版资产参考图。生成换装参考图：沈璃_EP03_01。',
          aspectRatio: '9:16',
          resolution: '2K',
          width: 1080,
          height: 1920,
          input: {
            aspectRatio: '9:16',
            width: 1080,
            height: 1920,
          },
          imageUrls: ['https://example.com/shenli-turnaround.png'],
          dryRun: true,
        },
        {
          cwd: projectRoot,
          env: {
            [DRAMA_ASSET_IMAGE_WRAPPER_ENV]: '1',
          },
        },
      );

      assert.deepEqual(result.request.inputParams, {
        prompt:
          '三渲二，架空古代精品短剧，竖版资产参考图。生成换装参考图：沈璃_EP03_01。',
        aspectRatio: '16:9',
        resolution: '2K',
        width: 2560,
        height: 1440,
        imageUrls: ['https://example.com/shenli-turnaround.png'],
      });
      assert.deepEqual(
        result.dramaAssetImageGeometry,
        DRAMA_ASSET_IMAGE_GEOMETRY,
      );
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it('rejects direct redraw asset image calls that bypass the redraw wrapper', async () => {
    const projectRoot = createRedrawProjectRoot();
    try {
      await assert.rejects(
        () =>
          generateImage(
            {
              projectCode: projectRoot,
              model: 'gpt-image2',
              prompt:
                '请基于角色三视图为“Grace Hart”生成换装后的三视图参考图。',
              dryRun: true,
            },
            { cwd: projectRoot },
          ),
        /generate-asset-image\.mjs/,
      );
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it('rejects text-only wardrobe requests even through an approved workflow wrapper', async () => {
    const projectRoot = createRedrawProjectRoot();
    try {
      await assert.rejects(
        () =>
          generateImage(
            {
              projectCode: projectRoot,
              model: 'gpt-image2',
              prompt:
                '请基于角色三视图为“Grace Hart”生成换装后的三视图参考图。',
              dryRun: true,
            },
            {
              cwd: projectRoot,
              allowDramaAssetImageGeneration: true,
            },
          ),
        /requires the matching character turnaround or main image/,
      );
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it('allows redraw wardrobe requests with a reference and locks asset geometry', async () => {
    const projectRoot = createRedrawProjectRoot();
    try {
      const result = await generateImage(
        {
          projectCode: projectRoot,
          model: 'gpt-image2',
          prompt: '请基于角色三视图为“Grace Hart”生成换装后的三视图参考图。',
          imageUrls: ['https://example.com/grace-turnaround.png'],
          aspectRatio: '9:16',
          width: 1080,
          height: 1920,
          dryRun: true,
        },
        {
          cwd: projectRoot,
          allowDramaAssetImageGeneration: true,
        },
      );

      assert.deepEqual(result.request.inputParams, {
        prompt: '请基于角色三视图为“Grace Hart”生成换装后的三视图参考图。',
        aspectRatio: '16:9',
        resolution: '2K',
        width: 2560,
        height: 1440,
        imageUrls: ['https://example.com/grace-turnaround.png'],
      });
      assert.deepEqual(
        result.dramaAssetImageGeometry,
        DRAMA_ASSET_IMAGE_GEOMETRY,
      );
    } finally {
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });

  it('preserves explicit geometry for non-drama image calls', async () => {
    const result = await generateImage({
      projectCode: 'demo',
      model: 'gpt-image2',
      prompt: 'A vertical poster',
      aspectRatio: '9:16',
      width: 1080,
      height: 1920,
      dryRun: true,
    });

    assert.equal(result.request.inputParams.aspectRatio, '9:16');
    assert.equal(result.request.inputParams.width, 1080);
    assert.equal(result.request.inputParams.height, 1920);
    assert.equal(result.dramaAssetImageGeometry, undefined);
  });

  it('builds the Z-Image dry-run request with its registry resolution default', async () => {
    const result = await generateImage({
      projectCode: 'demo',
      model: 'z-image',
      prompt: 'A quick product sketch',
      dryRun: true,
    });

    assert.equal(result.request.taskCode, 'agent_t2i_zimage');
    assert.equal(result.request.inputParams.resolution, '720p');
  });

  it('resumes an image task before uploading local references', async () => {
    let received;

    const result = await generateImage(
      {
        projectCode: 'demo',
        prompt: 'A lake',
        imageFiles: ['/tmp/missing.png'],
        wait: true,
        resumeTaskNo: 'TASK-IMAGE-RESUME',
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
            taskNo: 'TASK-IMAGE-RESUME',
            resultUrls: ['https://example.com/image.png'],
          };
        },
      },
    );

    assert.equal(received.resumeTaskNo, 'TASK-IMAGE-RESUME');
    assert.deepEqual(received.inputParams, {});
    assert.equal(result.taskNo, 'TASK-IMAGE-RESUME');
  });
});

function createDramaProjectRoot() {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'shotfun-drama-'));
  mkdirSync(path.join(projectRoot, '.shotfun'), { recursive: true });
  writeFileSync(
    path.join(projectRoot, '.shotfun', 'project.json'),
    JSON.stringify({
      schemaVersion: 1,
      projectType: 'drama-gen',
      workflow: {
        id: 'drama-gen',
        skillPath: 'drama-gen/SKILL.md',
      },
    }),
    'utf8',
  );
  return projectRoot;
}

function createRedrawProjectRoot() {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'shotfun-redraw-'));
  mkdirSync(path.join(projectRoot, '.shotfun'), { recursive: true });
  writeFileSync(
    path.join(projectRoot, '.shotfun', 'project.json'),
    JSON.stringify({
      schemaVersion: 1,
      projectType: 'redraw',
      workflow: {
        id: 'redraw',
        skillPath: 'shotfun-drama-localization-pipeline/SKILL.md',
      },
    }),
    'utf8',
  );
  return projectRoot;
}
