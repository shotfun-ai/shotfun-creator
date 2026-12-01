// 覆盖图生视频服务的默认请求、资产模式规划和引用校验。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DRAMA_GROUP_VIDEO_WRAPPER_ID,
  DRAMA_SUPPLEMENT_VIDEO_WRAPPER_ID,
  REDRAW_GROUP_VIDEO_WRAPPER_ID,
  REDRAW_SUPPLEMENT_VIDEO_WRAPPER_ID,
  generateVideo as generateVideoService,
} from '../../scripts/services/image-to-video-service.js';

describe('image-to-video service', () => {
  it('rejects paid video requests without an explicit aspect ratio', async () => {
    await assert.rejects(
      () =>
        generateVideoService({
          projectCode: 'demo',
          prompt: 'A lake',
          imageUrls: ['https://example.com/a.png'],
          assetMode: 'none',
          dryRun: true,
        }),
      /Missing --aspect-ratio.*never defaults to 16:9/,
    );
  });

  it('builds the default Seedance 2.0 fast 720p dry-run request', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      prompt: 'A lake',
      imageUrls: ['https://example.com/a.png'],
      assetMode: 'none',
      dryRun: true,
    });

    assert.equal(result.request.taskCode, 'sd20_fast_720p_shotfun');
    assert.equal('type' in result.request.inputParams, false);
    assert.deepEqual(result.request.inputParams.imageUrls, ['https://example.com/a.png']);
    assert.equal(result.request.inputParams.durationSeconds, 4.5);
    assert.equal(result.category, 'video');
    assert.equal(result.model, 'sd2.0-fast-720p');
  });

  it('uses at least 4.5 seconds by default across reference video models', async () => {
    for (const model of [
      'sd2.0-720p',
      'sd2_mini_720p',
      'sd2.0-1080p',
      'sd2.0-fast-720p',
      'sd2.5-720p',
      'minimax-h3-768p',
      'minimax-h3-768p-cheap',
      'minimax-h3-2k',
    ]) {
      const result = await generateVideo(
        {
          projectCode: 'demo',
          model,
          prompt: 'Animate this character',
          imageUrls: ['https://example.com/character.png'],
          assetMode: 'none',
          dryRun: true,
        },
        { resolveMemberRegion: () => 'CN' },
      );

      assert.ok(result.request.inputParams.durationSeconds >= 4.5, `${model} request duration should be at least 4.5s`);
    }
  });


  it('plans allowlist asset pipeline for Seedance 2.0 dry-run asset mode', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      model: 'sd2.0-720p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      assetMode: 'asset',
      dryRun: true,
    });

    assert.deepEqual(result.assetPlan, {
      mode: 'allowlist-asset',
      refs: ['https://example.com/character.png'],
      resolveAssetGroup: false,
      assetPipeline: {
        mode: 'allowlist-asset',
        group: { required: false },
        asset: {
          taskCode: 'sd20_asset_create',
          assetType: 'Image',
          refOutput: 'assetRef',
          refScheme: 'assetId://',
        },
      },
    });
    assert.deepEqual(result.request.inputParams.imageUrls, [
      'assetId://<created-from:https://example.com/character.png>',
    ]);
  });

  it('uses allowlist asset mode for Seedance 2.0 fast by default', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      model: 'sd2.0-fast-720p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      dryRun: true,
    });

    assert.equal(result.assetMode, 'asset');
    assert.equal(result.assetPlan.mode, 'allowlist-asset');
    assert.equal(result.request.taskCode, 'sd20_fast_720p_shotfun');
    assert.deepEqual(result.request.inputParams.imageUrls, [
      'assetId://<created-from:https://example.com/character.png>',
    ]);
  });

  it('uses allowlist asset mode for Seedance 2.0 mini by default', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      model: 'sd2_mini_720p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      assetGroupId: 'group-existing-assets',
      dryRun: true,
    });

    assert.equal(result.assetMode, 'asset');
    assert.equal(result.assetPlan.mode, 'allowlist-asset');
    assert.equal(result.request.taskCode, 'sd20_mini_720p_shotfun');
    assert.deepEqual(result.request.inputParams.imageUrls, [
      'assetId://<created-from:https://example.com/character.png>',
    ]);
  });

  it('uses the regional Seedance 2.5 route and allowlist asset mode by default', async () => {
    const result = await generateVideo(
      {
        projectCode: 'demo',
        model: 'sd2.5-720p',
        prompt: 'Animate this character',
        imageUrls: ['https://example.com/character.png'],
        videoUrls: ['https://example.com/motion.mp4'],
        audioUrls: ['https://example.com/voice.wav'],
        durationSeconds: 30,
        dryRun: true,
      },
      { resolveMemberRegion: () => 'EN' },
    );

    assert.equal(result.assetMode, 'asset');
    assert.equal(result.request.taskCode, 'sd25_720p_shotfun');
    assert.equal(result.request.inputParams.durationSeconds, 30);
    assert.deepEqual(result.request.inputParams.imageUrls, [
      'assetId://<created-from:https://example.com/character.png>',
    ]);
    assert.deepEqual(result.request.inputParams.videoUrls, [
      'assetId://<created-from:https://example.com/motion.mp4>',
    ]);
    assert.deepEqual(result.request.inputParams.audioUrls, ['https://example.com/voice.wav']);
  });

  it('plans video and audio references for Seedance 2.0 requests', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      model: 'sd2.0-720p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      videoUrls: ['https://example.com/voice-lock.mp4'],
      audioUrls: ['https://example.com/voice.wav'],
      assetMode: 'asset',
      dryRun: true,
    });

    assert.deepEqual(result.request.inputParams.imageUrls, [
      'assetId://<created-from:https://example.com/character.png>',
    ]);
    assert.deepEqual(result.request.inputParams.videoUrls, [
      'assetId://<created-from:https://example.com/voice-lock.mp4>',
    ]);
    assert.deepEqual(result.request.inputParams.audioUrls, ['https://example.com/voice.wav']);
    assert.equal(result.assetPlans.length, 2);
    assert.equal(result.assetPlans[1].assetPipeline.asset.assetType, 'Video');
  });

  it('rejects direct short-drama group videos outside the group-video wrapper', async () => {
    const projectRoot = await makeDramaProject();

    try {
      await assert.rejects(
        () =>
          generateVideo(
            {
              projectCode: projectRoot,
              model: 'sd2.0-720p',
              prompt:
                '参考信息说明：视频1是（角色：甲）\n不要字幕，不要背景音乐。\n[{"scene_number":"EP03_SC01","duration":3}]',
              imageUrls: ['https://example.com/character.png'],
              assetMode: 'asset',
              dryRun: true,
            },
            { cwd: projectRoot },
          ),
        /generate-video-groups\.mjs/,
      );
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('allows wrapper-authorized group videos and enforces video reference caps', async () => {
    const projectRoot = await makeDramaProject();

    try {
      const result = await generateVideo(
        {
          workflowEntry: DRAMA_GROUP_VIDEO_WRAPPER_ID,
          projectCode: projectRoot,
          model: 'sd2.0-720p',
          prompt: '本段为 EP03_GROUP01，总时长约 10 秒。',
          imageUrls: ['https://example.com/scene.png'],
          videoUrls: [
            'https://example.com/role-a.mp4',
            'https://example.com/role-b.mp4',
            'https://example.com/role-c.mp4',
          ],
          assetMode: 'asset',
          generateAudio: false,
          dryRun: true,
        },
        { cwd: projectRoot, allowDramaGroupVideoGeneration: true },
      );

      assert.deepEqual(result.request.inputParams.videoUrls, [
        'assetId://<created-from:https://example.com/role-a.mp4>',
        'assetId://<created-from:https://example.com/role-b.mp4>',
        'assetId://<created-from:https://example.com/role-c.mp4>',
      ]);
      assert.equal(result.request.inputParams.generateAudio, true);

      await assert.rejects(
        () =>
          generateVideo(
            {
              workflowEntry: DRAMA_GROUP_VIDEO_WRAPPER_ID,
              projectCode: projectRoot,
              model: 'sd2.0-720p',
              prompt: '本段为 EP03_GROUP01，总时长约 10 秒。',
              imageUrls: ['https://example.com/scene.png'],
              videoUrls: [
                'https://example.com/role-a.mp4',
                'https://example.com/role-b.mp4',
                'https://example.com/role-c.mp4',
                'https://example.com/role-d.mp4',
              ],
              assetMode: 'asset',
              dryRun: true,
            },
            { cwd: projectRoot, allowDramaGroupVideoGeneration: true },
          ),
        /at most 3 video references; got 4/,
      );
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('allows only the registered redraw group-video wrapper identity', async () => {
    const options = {
      workflowEntry: REDRAW_GROUP_VIDEO_WRAPPER_ID,
      projectCode: 'redraw-demo',
      model: 'sd2.0-720p',
      prompt: '本段为 EP01_GROUP01，总时长约 8 秒。',
      imageUrls: ['https://example.com/scene.png'],
      assetMode: 'asset',
      aspectRatio: '9:16',
      dryRun: true,
    };

    await assert.rejects(
      () => generateVideoService(options),
      /agent-skills\/redraw\/scripts\/generate-video-groups\.mjs/,
    );

    const result = await generateVideo(options, {
      allowRedrawGroupVideoGeneration: true,
      resolveMemberRegion: () => 'CN',
    });
    assert.equal(result.request.inputParams.generateAudio, true);
    assert.equal(result.request.inputParams.aspectRatio, '9:16');
  });

  it('allows only registered supplement wrappers to submit supplement tasks', async () => {
    const drama = await generateVideoService(
      {
        workflowEntry: DRAMA_SUPPLEMENT_VIDEO_WRAPPER_ID,
        projectCode: 'drama-supplement',
        model: 'sd2.0-720p',
        prompt: '用户最终编辑后的完整提示词',
        imageUrls: ['https://example.com/scene.png'],
        aspectRatio: '9:16',
        dryRun: true,
      },
      {
        allowDramaSupplementVideoGeneration: true,
        resolveMemberRegion: () => 'CN',
      },
    );
    assert.equal(drama.request.taskCode, 'sd20_720p_shotfun');
    assert.equal(drama.request.inputParams.generateAudio, true);

    const redraw = await generateVideoService(
      {
        workflowEntry: REDRAW_SUPPLEMENT_VIDEO_WRAPPER_ID,
        projectCode: 'redraw-supplement',
        model: 'sd2.0-1080p',
        prompt: '用户最终编辑后的完整提示词',
        imageUrls: ['https://example.com/scene.png'],
        aspectRatio: '16:9',
        dryRun: true,
      },
      {
        allowRedrawSupplementVideoGeneration: true,
        resolveMemberRegion: () => 'CN',
      },
    );
    assert.equal(redraw.request.taskCode, 'agent_r2v_sd2_volcengine_1080p');
    assert.equal(redraw.request.inputParams.generateAudio, true);
  });

  it('does not block short-drama character reference video tasks', async () => {
    const projectRoot = await makeDramaProject();

    try {
      const result = await generateVideo(
        {
          projectCode: projectRoot,
          model: 'sd2.0-720p',
          prompt: 'Animate this character reference for voice locking.',
          imageUrls: ['https://example.com/character.png'],
          assetMode: 'asset',
          dryRun: true,
        },
        { cwd: projectRoot },
      );

      assert.equal(result.request.taskCode, 'sd20_720p_shotfun');
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('requires references for asset-mode reference video', async () => {
    await assert.rejects(
      () =>
        generateVideo({
          projectCode: 'demo',
          model: 'sd2.0-720p',
          prompt: 'Animate this character',
          assetMode: 'asset',
          dryRun: true,
        }),
      /requires at least one/,
    );
  });





  it('builds MiniMax H3 as a default 15-second 2K direct-URL request without asset allowlisting', async () => {
    const prompt = 'A cinematic sunrise over a futuristic city';
    const cnDeps = { resolveMemberRegion: () => 'CN' };
    const result = await generateVideo(
      {
        projectCode: 'demo',
        model: 'minimax-h3-2k',
        prompt,
        dryRun: true,
      },
      cnDeps,
    );

    assert.equal(result.assetMode, 'none');
    assert.equal(result.request.taskCode, 'agent_r2v_minimax_h3_2k_cn');
    assert.deepEqual(result.request.inputParams, {
      prompt,
      durationSeconds: 15,
      aspectRatio: '16:9',
      resolution: '2K',
      imageUrls: [],
      videoUrls: [],
      audioUrls: [],
    });
    assert.equal('duration' in result.request.inputParams, false);

    const enResult = await generateVideo(
      {
        projectCode: 'demo',
        model: 'minimax-h3-2k',
        prompt,
        dryRun: true,
      },
      { resolveMemberRegion: () => 'EN' },
    );
    assert.equal(enResult.request.taskCode, 'agent_r2v_minimax_h3_2k_en');
    assert.deepEqual(enResult.request.inputParams, result.request.inputParams);

    await assert.rejects(
      () =>
        generateVideo(
          {
            projectCode: 'demo',
            model: 'minimax-h3-2k',
            prompt,
            imageUrls: ['https://example.com/reference.png'],
            assetMode: 'asset',
            dryRun: true,
          },
          cnDeps,
        ),
      /does not support asset allowlisting mode/,
    );
    await assert.rejects(
      () =>
        generateVideo(
          {
            projectCode: 'demo',
            model: 'minimax-h3-2k',
            prompt,
            imageRefs: ['Asset:\/\/allowlist\/reference-1'],
            dryRun: true,
          },
          cnDeps,
        ),
      /does not support Asset:\/\/ allowlisting references/,
    );
    const tenSecondResult = await generateVideo(
      {
        projectCode: 'demo',
        model: 'minimax-h3-2k',
        prompt,
        durationSeconds: 10,
        dryRun: true,
      },
      cnDeps,
    );
    assert.equal(tenSecondResult.request.inputParams.durationSeconds, 10);
    await assert.rejects(
      () =>
        generateVideo(
          {
            projectCode: 'demo',
            model: 'minimax-h3-2k',
            prompt,
            resolution: '1080p',
            dryRun: true,
          },
          cnDeps,
        ),
      /minimax-h3-2k.resolution is fixed to 2K/,
    );
  });


  it('builds the independent MiniMax H3 720p cheap request with regional task codes', async () => {
    const prompt = 'A cinematic sunrise over a futuristic city';
    const base = {
      projectCode: 'demo',
      model: 'minimax-h3-768p-cheap',
      prompt,
      dryRun: true,
    };
    const cnResult = await generateVideo(base, { resolveMemberRegion: () => 'CN' });
    const enResult = await generateVideo(base, { resolveMemberRegion: () => 'EN' });

    assert.equal(cnResult.request.taskCode, 'agent_r2v_minimax_h3');
    assert.equal(enResult.request.taskCode, 'agent_r2v_minimax_h3');
    assert.deepEqual(cnResult.request.inputParams, enResult.request.inputParams);
    assert.deepEqual(cnResult.request.inputParams, {
      prompt,
      durationSeconds: 15,
      aspectRatio: '16:9',
      resolution: '720p',
      imageUrls: [],
      videoUrls: [],
      audioUrls: [],
    });
    assert.equal(cnResult.assetMode, 'none');

    await assert.rejects(
      () =>
        generateVideo(
          {
            ...base,
            videoUrls: ['https://example.com/reference.mp4'],
          },
          { resolveMemberRegion: () => 'CN' },
        ),
      /supports at most 0 video inputs; got 1/,
    );
    await assert.rejects(
      () =>
        generateVideo(
          {
            ...base,
            resolution: '768p',
          },
          { resolveMemberRegion: () => 'CN' },
        ),
      /minimax-h3-768p-cheap.resolution is fixed to 720p/,
    );
  });

  it('builds the separate MiniMax H3 768p request with regional taskCodes and locked resolution', async () => {
    const prompt = 'A cinematic sunrise over a futuristic city';
    const result = await generateVideo(
      {
        projectCode: 'demo',
        model: 'minimax-h3-768p',
        prompt,
        dryRun: true,
      },
      { resolveMemberRegion: () => 'CN' },
    );

    assert.equal(result.assetMode, 'none');
    assert.equal(result.request.taskCode, 'agent_r2v_minimax_h3_cn');
    assert.deepEqual(result.request.inputParams, {
      prompt,
      durationSeconds: 15,
      aspectRatio: '16:9',
      resolution: '768p',
      imageUrls: [],
      videoUrls: [],
      audioUrls: [],
    });

    const enResult = await generateVideo(
      {
        projectCode: 'demo',
        model: 'minimax-h3-768p',
        prompt,
        dryRun: true,
      },
      { resolveMemberRegion: () => 'EN' },
    );
    assert.equal(enResult.request.taskCode, 'agent_r2v_minimax_h3_en');
    assert.deepEqual(enResult.request.inputParams, result.request.inputParams);

    await assert.rejects(
      () =>
        generateVideo(
          {
            projectCode: 'demo',
            model: 'minimax-h3-768p',
            prompt,
            resolution: '2K',
            dryRun: true,
          },
          { resolveMemberRegion: () => 'CN' },
        ),
      /minimax-h3-768p.resolution is fixed to 768p/,
    );
  });

  it('enforces MiniMax H3 image/audio reference input limits without accepting video', async () => {
    const deps = { resolveMemberRegion: () => 'CN' };
    const makeUrls = (kind, count) =>
      Array.from({ length: count }, (_, index) => `https://example.com/${kind}-${index + 1}`);
    const generateH3 = (overrides = {}) =>
      generateVideo(
        {
          projectCode: 'demo',
          model: 'minimax-h3-2k',
          prompt: 'Animate these references',
          dryRun: true,
          ...overrides,
        },
        deps,
      );

    await assert.rejects(
      () => generateH3({ prompt: 'x'.repeat(7001) }),
      /prompt must contain at most 7000 characters; got 7001/,
    );
    await assert.doesNotReject(() => generateH3({ durationSeconds: 4 }));
    await assert.doesNotReject(() => generateH3({ durationSeconds: 15 }));
    await assert.rejects(
      () => generateH3({ durationSeconds: 3 }),
      /durationSeconds must be >= 4/,
    );
    await assert.rejects(
      () => generateH3({ durationSeconds: 16 }),
      /durationSeconds must be <= 15/,
    );
    await assert.rejects(
      () => generateH3({ durationSeconds: 4.5 }),
      /durationSeconds must be an integer/,
    );
    await assert.rejects(
      () => generateH3({ imageUrls: makeUrls('image.png', 10) }),
      /supports at most 9 image inputs; got 10/,
    );
    await assert.rejects(
      () => generateH3({ videoUrls: makeUrls('video.mp4', 1) }),
      /supports at most 0 video inputs; got 1/,
    );
    await assert.rejects(
      () =>
        generateH3({
          imageUrls: makeUrls('image.png', 1),
          audioUrls: makeUrls('audio.mp3', 4),
        }),
      /supports at most 3 audio inputs; got 4/,
    );
    await assert.doesNotReject(
      () =>
        generateH3({
          imageUrls: makeUrls('image.png', 9),
          audioUrls: makeUrls('audio.mp3', 3),
        }),
    );
    await assert.rejects(
      () => generateH3({ audioUrls: makeUrls('audio.mp3', 1) }),
      /audio inputs require at least one image or video input and cannot be submitted alone/,
    );

    const maximumInput = await generateH3({
      imageUrls: makeUrls('image.png', 9),
      audioUrls: makeUrls('audio.mp3', 3),
    });
    assert.equal(maximumInput.request.inputParams.imageUrls.length, 9);
    assert.deepEqual(maximumInput.request.inputParams.videoUrls, []);
    assert.equal(maximumInput.request.inputParams.audioUrls.length, 3);
  });

  it('builds the new Seedance 2.0 fast 720p dry-run request', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      model: 'sd2.0-fast-720p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      assetMode: 'direct-url',
      dryRun: true,
    });

    assert.equal(result.request.taskCode, 'sd20_fast_720p_shotfun');
    assert.equal(result.request.inputParams.resolution, '720p');
    assert.deepEqual(result.request.inputParams.imageUrls, ['https://example.com/character.png']);
  });

  it('locks 1080p registry video presets against user resolution overrides', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      model: 'sd2.0-1080p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      assetMode: 'direct-url',
      dryRun: true,
    });

    assert.equal(result.request.inputParams.resolution, '1080p');

    await assert.rejects(
      () =>
        generateVideo({
          projectCode: 'demo',
          model: 'sd2.0-1080p',
          prompt: 'Animate this character',
          imageUrls: ['https://example.com/character.png'],
          assetMode: 'direct-url',
          resolution: '720p',
          dryRun: true,
        }),
      /sd2.0-1080p.resolution is fixed to 1080p/,
    );
  });

  it('applies registry input defaults and constraints to video requests', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      model: 'sd2.0-fast-720p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      assetMode: 'none',
      dryRun: true,
    });

    assert.equal(result.request.inputParams.generateAudio, true);
    assert.equal(result.request.inputParams.durationSeconds, 4.5);

    await assert.rejects(
      () =>
        generateVideo({
          projectCode: 'demo',
          model: 'sd2.0-fast-720p',
          prompt: 'Animate this character',
          imageUrls: ['https://example.com/character.png'],
          assetMode: 'none',
          durationSeconds: 4,
          dryRun: true,
        }),
      /sd2.0-fast-720p.durationSeconds must be >= 4.5/,
    );

    const fourPointFiveSecondResult = await generateVideo({
      projectCode: 'demo',
      model: 'sd2.0-fast-720p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      assetMode: 'none',
      durationSeconds: 4.5,
      dryRun: true,
    });
    assert.equal(fourPointFiveSecondResult.request.inputParams.durationSeconds, 4.5);
  });

  it('creates allowlist assets and submits video with asset refs', async () => {
    const calls = [];
    const client = {
      async createTaskAndWait(request) {
        calls.push({ method: 'createTaskAndWait', request });
        if (request.taskCode === 'agent_sd2_volengine_asset_group_create') {
          return { data: { groupId: 'group-created-321' } };
        }
        if (request.taskCode === 'sd20_asset_create') {
          return { data: { resultData: 'Asset://allowlist/reference-1' } };
        }
        throw new Error(`unexpected taskCode: ${request.taskCode}`);
      },
      async createTask(request) {
        calls.push({ method: 'createTask', request });
        return { taskNo: 'video-task-1', data: { taskNo: 'video-task-1' } };
      },
    };

    const result = await generateVideo(
      {
        projectCode: 'demo',
        model: 'sd2.0-720p',
        prompt: 'Animate this character',
        imageUrls: ['https://example.com/character.png'],
        assetMode: 'asset',
      },
      { client },
    );

    assert.equal(result.taskNo, 'video-task-1');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].request.taskCode, 'sd20_asset_create');
    assert.equal(calls[0].request.inputParams.groupId, undefined);
    assert.equal(calls[0].request.inputParams.url, 'https://example.com/character.png');
    assert.equal(calls[1].request.taskCode, 'sd20_720p_shotfun');
    assert.deepEqual(calls[1].request.inputParams.imageUrls, ['assetId://allowlist/reference-1']);
  });

  it('submits mini video with asset allowlisting', async () => {
    const calls = [];
    const client = {
      async createTaskAndWait(request) {
        calls.push({ method: 'createTaskAndWait', request });
        if (request.taskCode === 'agent_sd2_volengine_asset_group_create') {
          return { data: { groupId: 789 } };
        }
        if (request.taskCode === 'sd20_asset_create') {
          return { data: { resultData: 'Asset://allowlist/mini-reference-1' } };
        }
        throw new Error(`unexpected taskCode: ${request.taskCode}`);
      },
      async createTask(request) {
        calls.push({ method: 'createTask', request });
        return {
          taskNo: 'video-task-mini-1',
          data: { taskNo: 'video-task-mini-1' },
        };
      },
    };

    const result = await generateVideo(
      {
        projectCode: 'demo',
        model: 'sd2_mini_720p',
        prompt: 'Animate this character',
        imageUrls: ['https://example.com/character.png'],
        assetMode: 'asset',
      },
      { client },
    );

    assert.equal(result.taskNo, 'video-task-mini-1');
    assert.equal(calls[0].request.taskCode, 'sd20_asset_create');
    assert.equal(calls[1].request.taskCode, 'sd20_mini_720p_shotfun');
    assert.deepEqual(calls[1].request.inputParams.imageUrls, ['assetId://allowlist/mini-reference-1']);
  });

  it('still supports direct-url mode for mini video when explicitly requested', async () => {
    const result = await generateVideo({
      projectCode: 'demo',
      model: 'sd2_mini_720p',
      prompt: 'Animate this character',
      imageUrls: ['https://example.com/character.png'],
      assetMode: 'direct-url',
      dryRun: true,
    });

    assert.equal(result.request.taskCode, 'sd20_mini_720p_shotfun');
    assert.deepEqual(result.request.inputParams.imageUrls, ['https://example.com/character.png']);
  });

  it('does not call a legacy asset group resolver for SD video', async () => {
    const calls = [];
    const client = {
      async resolveOrCreateAssetGroup(request) {
        calls.push({ method: 'resolveOrCreateAssetGroup', request });
        return { data: { assetGroupId: 654 } };
      },
      async createTaskAndWait(request) {
        calls.push({ method: 'createTaskAndWait', request });
        return { data: { resultData: 'Asset://allowlist/reference-2' } };
      },
      async createTask(request) {
        calls.push({ method: 'createTask', request });
        return { taskNo: 'video-task-2', data: { taskNo: 'video-task-2' } };
      },
    };

    await generateVideo(
      {
        projectCode: 'demo',
        model: 'sd2.0-720p',
        prompt: 'Animate this character',
        imageUrls: ['https://example.com/character.png'],
        assetMode: 'asset',
      },
      { client },
    );

    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, 'createTaskAndWait');
    assert.equal(calls[0].request.taskCode, 'sd20_asset_create');
    assert.equal('groupId' in calls[0].request.inputParams, false);
    assert.equal(calls[1].request.taskCode, 'sd20_720p_shotfun');
    assert.deepEqual(calls[1].request.inputParams.imageUrls, ['assetId://allowlist/reference-2']);
  });

  it('uploads local Wanx references as URLs without creating allowlist assets', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'shotfun-wanx-urls-'));
    const files = {
      image: path.join(projectRoot, 'scene.png'),
      video: path.join(projectRoot, 'character.mp4'),
      audio: path.join(projectRoot, 'voice.wav'),
    };
    await Promise.all(Object.values(files).map((filePath) => writeFile(filePath, Buffer.from('reference'))));
    const calls = [];
    const client = {
      async uploadFile(filePath) {
        calls.push({ method: 'uploadFile', filePath });
        return { url: `https://uploads.example/${path.basename(filePath)}` };
      },
      async createTaskAndWait(request) {
        calls.push({ method: 'createTaskAndWait', request });
        throw new Error('direct-url mode must not create allowlist assets');
      },
      async createTask(request) {
        calls.push({ method: 'createTask', request });
        return {
          taskNo: 'wanx-task',
          data: { taskNo: 'wanx-task' },
        };
      },
    };

    try {
      const result = await generateVideo(
        {
          projectCode: projectRoot,
          model: 'wanx-3.0',
          prompt: 'Animate the selected references',
          imageFiles: [files.image],
          videoFiles: [files.video],
          audioFiles: [files.audio],
          assetMode: 'direct-url',
        },
        { client },
      );

      assert.equal(result.taskNo, 'wanx-task');
      assert.equal(calls.filter((call) => call.method === 'uploadFile').length, 3);
      assert.equal(
        calls.some((call) => call.method === 'createTaskAndWait'),
        false,
      );
      const submit = calls.find((call) => call.method === 'createTask');
      assert.equal(submit.request.taskCode, 'agent_r2v_bailian_wan_30_cn');
      assert.deepEqual(submit.request.inputParams.imageUrls, ['https://uploads.example/scene.png']);
      assert.deepEqual(submit.request.inputParams.videoUrls, ['https://uploads.example/character.mp4']);
      assert.deepEqual(submit.request.inputParams.audioUrls, ['https://uploads.example/voice.wav']);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('caches local video asset refs by content for reuse across groups', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'shotfun-video-assets-'));
    const videoPath = path.join(projectRoot, 'hero-reference.mp4');
    await writeFile(videoPath, Buffer.from('fake-video-bytes'));

    const calls = [];
    const client = {
      async uploadFile(filePath) {
        calls.push({ method: 'uploadFile', filePath });
        return { url: `https://uploads.example/${path.basename(filePath)}` };
      },
      async createTaskAndWait(request) {
        calls.push({ method: 'createTaskAndWait', request });
        if (request.taskCode === 'agent_sd2_volengine_asset_group_create') {
          return { data: { groupId: 321 } };
        }
        if (request.taskCode === 'sd20_asset_create') {
          return { data: { resultData: 'Asset://allowlist/video-1' } };
        }
        throw new Error(`unexpected taskCode: ${request.taskCode}`);
      },
      async createTask(request) {
        calls.push({ method: 'createTask', request });
        return {
          taskNo: `video-task-${calls.length}`,
          data: { taskNo: `video-task-${calls.length}` },
        };
      },
    };

    try {
      await generateVideo(
        {
          projectCode: projectRoot,
          model: 'sd2.0-720p',
          prompt: 'Group 1',
          videoFiles: ['hero-reference.mp4'],
          assetMode: 'asset',
        },
        { client },
      );
      await generateVideo(
        {
          projectCode: projectRoot,
          model: 'sd2.0-720p',
          prompt: 'Group 2',
          videoFiles: ['hero-reference.mp4'],
          assetMode: 'asset',
        },
        { client },
      );

      assert.equal(calls.filter((call) => call.method === 'uploadFile').length, 1);
      assert.equal(
        calls.filter(
          (call) => call.method === 'createTaskAndWait' && call.request.taskCode === 'sd20_asset_create',
        ).length,
        1,
      );
      const videoSubmits = calls.filter(
        (call) => call.method === 'createTask' && call.request.taskCode === 'sd20_720p_shotfun',
      );
      assert.equal(videoSubmits.length, 2);
      assert.deepEqual(videoSubmits[0].request.inputParams.videoUrls, ['assetId://allowlist/video-1']);
      assert.deepEqual(videoSubmits[1].request.inputParams.videoUrls, ['assetId://allowlist/video-1']);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('isolates cached asset refs by member region without creating groups', async () => {
    const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'shotfun-region-assets-'));
    const imagePath = path.join(projectRoot, 'hero.png');
    await writeFile(imagePath, Buffer.from('same-reference-content'));

    const calls = [];
    const client = {
      async uploadFile(filePath) {
        calls.push({ method: 'uploadFile', filePath });
        return { url: `https://uploads.example/${path.basename(filePath)}` };
      },
      async createTaskAndWait(request) {
        calls.push({ method: 'createTaskAndWait', request });
        const taskCallCount = calls.filter(
          (call) => call.method === 'createTaskAndWait',
        ).length;
        if (request.taskCode === 'agent_sd2_volengine_asset_group_create') {
          return { data: { groupId: taskCallCount === 1 ? 'cn-group' : 'en-group' } };
        }
        if (request.taskCode === 'sd20_asset_create') {
          return {
            data: {
              resultData: taskCallCount === 1 ? 'Asset://cn/reference' : 'Asset://en/reference',
            },
          };
        }
        throw new Error(`unexpected taskCode: ${request.taskCode}`);
      },
      async createTask(request) {
        calls.push({ method: 'createTask', request });
        return { taskNo: `video-task-${calls.length}` };
      },
    };

    try {
      await generateVideo(
        {
          projectCode: projectRoot,
          model: 'sd2.0-720p',
          prompt: 'CN generation',
          imageFiles: ['hero.png'],
          assetMode: 'asset',
        },
        { client, resolveMemberRegion: () => 'CN' },
      );
      await generateVideo(
        {
          projectCode: projectRoot,
          model: 'sd2.0-720p',
          prompt: 'EN generation',
          imageFiles: ['hero.png'],
          assetMode: 'asset',
        },
        { client, resolveMemberRegion: () => 'EN' },
      );

      assert.equal(calls.filter((call) => call.method === 'uploadFile').length, 2);
      assert.deepEqual(
        calls
          .filter((call) => call.method === 'createTaskAndWait')
          .map((call) => call.request.taskCode),
        [
          'sd20_asset_create',
          'sd20_asset_create',
        ],
      );
      const videoCalls = calls.filter((call) => call.method === 'createTask');
      assert.deepEqual(videoCalls[0].request.inputParams.imageUrls, ['assetId://cn/reference']);
      assert.deepEqual(videoCalls[1].request.inputParams.imageUrls, ['assetId://en/reference']);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it('resumes a video task before resolving or uploading references', async () => {
    let received;

    const result = await generateVideo(
      {
        projectCode: 'demo',
        prompt: 'A lake',
        imageFiles: ['/tmp/missing.png'],
        assetMode: 'asset',
        wait: true,
        resumeTaskNo: 'TASK-VIDEO-RESUME',
      },
      {
        client: {},
        runTask: async (request) => {
          received = request;
          return {
            ok: true,
            taskNo: 'TASK-VIDEO-RESUME',
            resultUrls: ['https://example.com/video.mp4'],
          };
        },
      },
    );

    assert.equal(received.resumeTaskNo, 'TASK-VIDEO-RESUME');
    assert.deepEqual(received.inputParams, {});
    assert.equal(result.taskNo, 'TASK-VIDEO-RESUME');
  });
});

function generateVideo(options, deps = {}) {
  return generateVideoService(
    { aspectRatio: '16:9', ...options },
    { resolveMemberRegion: () => 'CN', ...deps },
  );
}

async function makeDramaProject() {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), 'shotfun-drama-video-'));
  await mkdir(path.join(projectRoot, '.shotfun'), { recursive: true });
  await writeFile(
    path.join(projectRoot, '.shotfun', 'project.json'),
    `${JSON.stringify({
      projectType: 'drama-gen',
      workflow: {
        id: 'drama-gen',
        skillPath: 'drama-gen/SKILL.md',
      },
    })}\n`,
  );
  return projectRoot;
}
