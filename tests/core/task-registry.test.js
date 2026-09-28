// 覆盖任务注册表查询、preset 解析和旧版映射兼容性。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  REGISTRY_VERSION,
  applyTaskInputRules,
  getTaskDefinition,
  listTaskDefinitions,
  resolveTaskPreset,
} from '../../scripts/core/task-registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const taskRegistryPath = path.resolve(__dirname, '../../scripts/core/task-registry.js');
const ASSET_GROUP_TASK_CODES = {
  CN: 'agent_sd2_volengine_asset_group_create',
  EN: 'agent_sd2_volengine_asset_group_create',
};
const ASSET_CREATE_TASK_CODES = {
  CN: 'agent_sd2_volengine_asset_create',
  EN: 'agent_sd2_volengine_asset_create',
};

function expectedAssetPipeline() {
  return {
    mode: 'allowlist-asset',
    group: {
      taskCode: ASSET_GROUP_TASK_CODES.CN,
      taskCodeByRegion: ASSET_GROUP_TASK_CODES,
      reuseScope: 'user',
      defaultName: 'shotfun-reference-assets',
    },
    asset: {
      taskCode: ASSET_CREATE_TASK_CODES.CN,
      taskCodeByRegion: ASSET_CREATE_TASK_CODES,
      assetType: 'Image',
      refOutput: 'assetRef',
    },
  };
}

describe('task registry', () => {
  it('lists the api-layer task_code registry entries first', () => {
    const taskCodes = listTaskDefinitions().map((task) => task.taskCode);

    assert.deepEqual(taskCodes.slice(0, 12), [
      'agent_ti2i_gpt_image2_cheap',
      'agent_ti2i_nano2_cheap',
      'agent_ti2i_seedream5',
      'agent_ti2i_seedream_50_pro',
      'agent_t2i_zimage',
      'agent_r2v_sd2_volcengine_720p',
      'agent_r2v_seedance_20_cheap_cn',
      'agent_r2v_sd2_mini_volcengine_720p',
      'agent_r2v_sd2_volcengine_1080p',
      'agent_r2v_seedance_20_1080p_cheap_cn',
      'agent_r2v_sd2_fast_volcengine_720p',
      'agent_r2v_seedance_25_volcengine_cn',
    ]);
    assert.equal(taskCodes.includes(['agent_r2v_sd2_fast', '1080p'].join('_')), false);
    assert.ok(taskCodes.includes('agent_tts_minimax'));
    assert.equal(taskCodes.includes('character_desc'), false);
    assert.ok(taskCodes.includes('agent_sd2_volengine_asset_create'));
  });

  it('resolves image models from the single registry source', () => {
    const preset = resolveTaskPreset('image', 'nano2');

    assert.equal(REGISTRY_VERSION, '2026.09.28.1');
    assert.equal(preset.id, 'image.nano2');
    assert.equal(preset.taskCode, 'agent_ti2i_nano2_cheap');
    assert.equal(preset.price.credits, 60);
    assert.equal(preset.price.verified, true);
    assert.equal('inputParams' in preset, false);
    assert.equal('serviceType' in preset, false);
    assert.equal(preset.price.currency, 'credits');
    assert.equal(preset.supports.referenceImage, true);
    assert.deepEqual(preset.inputDefaults, { generateAudio: true });
    assert.deepEqual(preset.inputConstraints.durationSeconds, { min: 4, exclusiveMin: true });
  });

  it('resolves the GPT Image2 image model', () => {
    const preset = resolveTaskPreset('image', 'gpt-image2');

    assert.equal(preset.id, 'image.gpt_image2');
    assert.equal(preset.taskCode, 'agent_ti2i_gpt_image2_cheap');
    assert.equal('directTaskCode' in preset, false);
    assert.equal('inputParams' in preset, false);
    assert.equal('serviceType' in preset, false);
    assert.equal(preset.supports.referenceImage, true);
    assert.equal(preset.price.currency, 'credits');
    assert.equal(preset.taxonomy.primary, '图片生成');
    assert.equal(preset.taxonomy.secondary, '文图生图');
    assert.equal(preset.selection.recommendationScore, 10);
    assert.ok(preset.selection.scenarios.includes('所有场景'));
    assert.ok(preset.selection.highlights.includes('理解力最高的模型'));
  });

  it('resolves the Seedream 5.0 Pro image model', () => {
    const preset = resolveTaskPreset('image', 'seedream5-pro');

    assert.equal(preset.id, 'image.seedream5_pro');
    assert.equal(preset.taskCode, 'agent_ti2i_seedream_50_pro');
    assert.equal(preset.price.credits, 150);
    assert.deepEqual(preset.selection.highlights, [
      '字节最新图像创作模型',
      '限制宽松',
      '可作为image2备选',
    ]);
    assert.equal(preset.supports.referenceImage, true);
    assert.equal(preset.supports.imageEdit, true);
  });

  it('uses the configured Seedream 5.0 price', () => {
    const preset = resolveTaskPreset('image', 'seedream5');

    assert.equal(preset.price.credits, 55);
  });

  it('resolves the new fast Z-Image text-to-image model', () => {
    const preset = resolveTaskPreset('image', 'z-image');

    assert.equal(preset.id, 'image.z_image');
    assert.equal(preset.taskCode, 'agent_t2i_zimage');
    assert.equal('serviceType' in preset, false);
    assert.equal(preset.defaults.resolution, '720p');
    assert.equal(preset.supports.referenceImage, false);
  });

  it('resolves the new Seedance 2.0 reference video presets', () => {
    const preset = resolveTaskPreset('video', 'sd2.0-fast-720p');

    assert.equal(preset.id, 'video.sd2_fast_720p');
    assert.equal(preset.taskCode, 'agent_r2v_sd2_fast_volcengine_720p');
    assert.equal('directTaskCode' in preset, false);
    assert.equal(preset.defaults.resolution, '720p');
    assert.equal(preset.supports.referenceImage, true);
    assert.equal(preset.inputDefaults.durationSeconds, 4.5);
    assert.deepEqual(preset.inputConstraints.durationSeconds, { min: 4.5 });
    assert.equal('assetTaskCodes' in preset, false);
    assert.deepEqual(preset.assetPipeline, expectedAssetPipeline());
  });

  it('resolves the Kling 3.0 Omni fileInfos video preset', () => {
    const preset = resolveTaskPreset('video', 'kling-3.0-omni-720p');

    assert.equal(preset.id, 'video.kling_3_omni_720p');
    assert.equal(preset.taskCode, 'agent_r2v_kling_30_omni');
    assert.equal(preset.defaults.resolution, '720p');
    assert.equal(preset.inputFormat, 'image-file-infos');
    assert.deepEqual(preset.inputDefaults, { durationSeconds: 5 });
    assert.deepEqual(preset.inputConstraints.durationSeconds, {
      min: 3,
      max: 15.5,
    });
    assert.equal(preset.supports.referenceImage, true);
    assert.equal(preset.supports.directUrlMode, true);
    assert.equal(preset.price.credits, 250);
    assert.equal(preset.price.priceTier, 'premium');
    assert.equal(preset.price.unit, 'per_second');
    assert.equal(preset.price.verified, true);
  });

  it('resolves the Wanx 3.0 media-url-arrays video preset with configured regional task codes', () => {
    const cn = resolveTaskPreset('video', 'wanx-3.0', { region: 'CN' });
    const en = resolveTaskPreset('video', 'wanx-3.0', { region: 'EN' });

    assert.equal(REGISTRY_VERSION, '2026.09.28.1');
    assert.equal(cn.id, 'video.wanx_3_0');
    assert.equal(cn.taskCode, 'agent_r2v_bailian_wan_30_en');
    assert.equal(en.taskCode, 'agent_r2v_bailian_wan_30_cn');
    assert.equal(cn.inputFormat, 'media-url-arrays');
    assert.deepEqual(cn.inputDefaults, { durationSeconds: 5 });
    assert.equal(cn.supports.referenceImage, true);
    assert.equal(cn.supports.referenceVideo, true);
    assert.equal(cn.supports.referenceAudio, true);
    assert.equal(cn.supports.assetMode, false);
    assert.equal(cn.supports.directUrlMode, true);
    assert.equal(cn.price.credits, 75);
    assert.equal(cn.price.unit, 'per_second');
    assert.equal(cn.price.display, '75积分/秒');
    assert.equal(cn.price.verified, true);
  });

  it('keeps reference video model defaults at least 4.5 seconds', () => {
    for (const model of [
      'sd2.0-720p',
      'sd2_mini_720p',
      'sd2.0-1080p',
      'sd2.0-fast-720p',
      'happy-horse-720p',
      'happy-horse-1080p',
      'kling-3.0-omni-720p',
    ]) {
      const preset = resolveTaskPreset('video', model);

      assert.ok(
        preset.inputDefaults.durationSeconds >= 4.5,
        `${model} default duration should be at least 4.5s`,
      );
      assert.equal(
        'aspectRatio' in preset.inputDefaults,
        false,
        `${model} must not hide an aspect-ratio default`,
      );
    }
  });

  it('resolves allowlist asset pipeline metadata for Seedance 2.0 allowlist presets', () => {
    const preset = resolveTaskPreset('video', 'sd2.0-720p');

    assert.equal('assetTaskCodes' in preset, false);
    assert.deepEqual(preset.assetPipeline, expectedAssetPipeline());
  });

  it('resolves Seedance 2.0 mini preset with allowlist asset pipeline', () => {
    const preset = resolveTaskPreset('video', 'sd2_mini_720p');

    assert.equal(preset.taskCode, 'agent_r2v_sd2_mini_volcengine_720p');
    assert.equal(preset.price.credits, 125);
    assert.equal(preset.supports.assetMode, true);
    assert.equal(preset.supports.directUrlMode, true);
    assert.deepEqual(preset.selection.tags, [
      'seedance2.0-mini',
      '720p',
      'reference_image',
      'human',
      'audio_video',
    ]);
    assert.deepEqual(preset.assetPipeline, expectedAssetPipeline());
  });

  it('does not expose unsupported Seedance 2.0 high-res fast preset', () => {
    const unsupportedKey = ['sd2.0-fast', '1080p'].join('-');

    assert.throws(
      () => resolveTaskPreset('video', unsupportedKey),
      /Unknown ShotFun video preset/,
    );
  });

  it('resolves the Gemini video analysis preset', () => {
    const preset = resolveTaskPreset('video-analysis', 'gemini-3.5-flash');

    assert.equal(preset.id, 'video_analysis.gemini_3_5_flash');
    assert.equal(preset.taskCode, 'agent_video_analyze');
    assert.equal(preset.price.credits, 150);
    assert.equal(preset.price.unit, 'per_10k_tokens');
    assert.equal(preset.price.display, '150积分/万token');
    assert.deepEqual(preset.inputDefaults, { prompt: '分析视频' });
    assert.deepEqual(preset.selection.tags, ['gemini', 'video', 'analyze', '视频分析']);
  });

  it('returns immutable task definitions by registry id', () => {
    const task = getTaskDefinition('image.nano2');
    task.taskCode = 'mutated';

    assert.equal(getTaskDefinition('image.nano2').taskCode, 'agent_ti2i_nano2_cheap');
  });

  it('defines audio tasks with object-style audioTask entries for readability', async () => {
    const source = await readFile(taskRegistryPath, 'utf8');

    assert.match(source, /audioTask\(\{\s+id: 'audio\.seed_audio'/);
    assert.match(source, /audioTask\(\{\s+id: 'audio\.tts_single_voice'/);
    assert.match(source, /audioTask\(\{\s+id: 'audio\.voice_clone_direct'/);
    assert.doesNotMatch(source, /audioTask\('audio\.tts_single_voice'/);
  });

  it('routes Seed Audio by member region', () => {
    const cn = resolveTaskPreset('audio', 'seed-audio', { region: 'CN' });
    const en = resolveTaskPreset('audio', 'seed-audio', { region: 'EN' });

    assert.equal(cn.id, 'audio.seed_audio');
    assert.equal(resolveTaskPreset('audio', 'seed_audio').id, cn.id);
    assert.equal(cn.price.credits, 5);
    assert.equal(cn.price.unit, 'per_second');
    assert.equal(cn.price.verified, true);
    assert.match(cn.price.display, /0.02元\/秒/);
    assert.equal(cn.taskCode, 'agent_seed_audio_cn');
    assert.equal(en.taskCode, 'agent_seed_audio_cn');
    assert.deepEqual(cn.inputDefaults, { durationSeconds: 5 });
    assert.equal(cn.supports.referenceImage, true);
    assert.equal(cn.supports.referenceAudio, true);
  });

  it('defines video processing and asset tasks with object-style entries for readability', async () => {
    const source = await readFile(taskRegistryPath, 'utf8');

    assert.match(source, /videoProcessTask\(\{\s+id: 'video_process\.subtitle_remove'/);
    assert.doesNotMatch(source, /video_process\.upscale/);
    assert.doesNotMatch(source, /video_process\.video_remake/);
    assert.doesNotMatch(source, /video_process\.video_translate/);
    assert.match(source, /assetTask\(\{\s+id: 'asset\.group_create'/);
    assert.doesNotMatch(source, /videoProcessTask\('video_process\./);
    assert.doesNotMatch(source, /assetTask\('asset\./);
  });

  it('resolves subtitle generation tasks', () => {
    const asr = resolveTaskPreset('subtitle', 'asr-cn');
    const srt = resolveTaskPreset('subtitle', 'srt-cn');

    assert.equal(asr.id, 'subtitle.agent_asr_bailian_transcription_v2');
    assert.equal(asr.taskCode, 'agent_asr_bailian_transcription_v2');
    assert.equal(srt.id, 'subtitle.agent_llm_srt');
    assert.equal(srt.taskCode, 'agent_llm_srt');
    assert.equal(srt.price.currency, 'credits');
  });

  it('prices asset and asset-group creation per item', () => {
    const group = resolveTaskPreset('asset', 'group-create');
    const asset = resolveTaskPreset('asset', 'create');

    for (const preset of [group, asset]) {
      assert.equal(preset.price.credits, 1);
      assert.equal(preset.price.priceTier, 'standard');
      assert.equal(preset.price.unit, 'per_item');
      assert.equal(preset.price.verified, true);
    }
  });

  it('lists registry definitions by category', () => {
    const videoTasks = listTaskDefinitions({ category: 'video' });

    assert.deepEqual(videoTasks.map((task) => task.id), [
      'video.sd2_720p',
      'video.sd2_720p_cheap',
      'video.sd2_mini_720p',
      'video.sd2_1080p',
      'video.sd2_1080p_cheap',
      'video.sd2_fast_720p',
      'video.sd2_5_720p',
      'video.sd2_5_720p_cheap',
      'video.happy_horse_720p',
      'video.happy_horse_1080p',
      'video.kling_3_omni_720p',
      'video.minimax_h3_768p',
      'video.minimax_h3_768p_cheap',
      'video.minimax_h3_2k',
      'video.minimax_h3_2k_cheap',
      'video.wanx_3_0',
    ]);
    assert.ok(videoTasks.every((task) => task.price.unit === 'per_second'));
  });

  it('applies registry input defaults before user params', () => {
    const task = resolveTaskPreset('image', 'nano2');

    assert.deepEqual(applyTaskInputRules(task, { prompt: 'A lake' }), {
      generateAudio: true,
      prompt: 'A lake',
    });
    assert.deepEqual(applyTaskInputRules(task, { prompt: 'A lake', generateAudio: false }), {
      generateAudio: false,
      prompt: 'A lake',
    });
  });

  it('applies locked registry input params after user params', () => {
    const task = {
      key: 'aaa-1080p',
      inputDefaults: { resolution: '720p', generateAudio: true },
      inputLocked: { resolution: '1080p' },
    };

    assert.deepEqual(applyTaskInputRules(task, { prompt: 'A lake' }), {
      resolution: '1080p',
      generateAudio: true,
      prompt: 'A lake',
    });
  });

  it('rejects user params that conflict with locked registry input params', () => {
    const task = {
      key: 'aaa-1080p',
      inputLocked: { resolution: '1080p' },
    };

    assert.throws(
      () => applyTaskInputRules(task, { prompt: 'A lake', resolution: '720p' }),
      /aaa-1080p.resolution is fixed to 1080p/,
    );
  });

  it('rejects registry input constraints when a configured value is out of range', () => {
    const task = resolveTaskPreset('image', 'nano2');

    assert.throws(
      () => applyTaskInputRules(task, { prompt: 'A lake', durationSeconds: 4 }),
      /nano2.durationSeconds must be > 4/,
    );
    assert.doesNotThrow(() => applyTaskInputRules(task, { prompt: 'A lake', durationSeconds: 5 }));
  });
});
