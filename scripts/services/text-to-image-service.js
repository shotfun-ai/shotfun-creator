import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ShotFunOpenApiError } from '../core/api-client.js';
import { normalizeInputs } from '../core/schema-runtime.js';
import { applyTaskInputRules } from '../core/task-registry.js';
import {
  IMAGE_MODELS,
  createClient,
  runTask,
  uploadFiles,
} from '../core/shotfun-service.js';
import { buildInputParams } from './input-params.js';

/**
 * 文生图/图像编辑服务。
 *
 * 按模型能力处理参考图、基础尺寸参数和自定义 inputParams。
 * 入参 schema 见 scripts/core/capability-schema.js#text-to-image，默认值与校验由 schema-runtime 提供。
 */
export const SERVICE_VERSION = '2026.07.30';

export const DRAMA_ASSET_IMAGE_GEOMETRY = Object.freeze({
  aspectRatio: '16:9',
  resolution: '2K',
  width: 2560,
  height: 1440,
});
export const DRAMA_ASSET_IMAGE_WRAPPER_ENV =
  'SHOTFUN_DRAMA_GEN_ASSET_IMAGE_WRAPPER';
export const DRAMA_ASSET_IMAGE_DIRECT_CALL_ERROR =
  'Short-drama asset images require the active workflow generate-asset-image.mjs wrapper with its prompt builders (not bundled in shotfun-creator). Do not call image-generate.js or generateImage() directly for character, scene, prop, or wardrobe asset images.';
export const WARDROBE_IMAGE_REFERENCE_REQUIRED_ERROR =
  'Wardrobe image generation requires the matching character turnaround or main image as a reference. Do not submit a text-only wardrobe image task.';

const DRAMA_PROJECT_TYPES = new Set(['drama-gen', 'short-drama-gen', 'redraw']);
const DRAMA_PROJECT_SKILL_MARKERS = [
  'drama-gen',
  'short-drama-gen',
  'shotfun-drama-localization-pipeline',
  'drama-localization',
  'redraw',
];
const DRAMA_ASSET_PROMPT_MARKERS = [
  'redraw image asset',
  'character reference sheet',
  'three-view character',
  'three-view lineup',
  'scene keyframe',
  'environment plate',
  'prop plate',
  'single isolated object',
  '生成角色参考图',
  '生成角色主图',
  '生成角色三视图',
  '生成角色多视图',
  '生成场景参考图',
  '生成道具参考图',
  '生成换装参考图',
  '请基于角色三视图为',
  '换装后的三视图参考图',
  '角色设定参考图',
  '场景设定参考图',
  '道具设定参考图',
  '换装参考图',
  '短剧角色资产',
  '短剧场景资产',
  '短剧道具资产',
  '资产参考图',
];

/**
 * 生成或规划图片任务。
 */
export async function generateImage(options, deps = {}) {
  const policyResult = applyDramaAssetImageGeometryPolicy(options, deps);
  if (policyResult.applied && !allowsDramaAssetImageGeneration(deps)) {
    throw new ShotFunOpenApiError(DRAMA_ASSET_IMAGE_DIRECT_CALL_ERROR);
  }
  if (policyResult.applied) {
    assertWardrobeImageReference(options);
  }

  const normalized = normalizeInputs('text-to-image', policyResult.options);

  const preset = IMAGE_MODELS[normalized.model];
  if (!preset)
    throw new ShotFunOpenApiError(`Unknown image model: ${normalized.model}`);

  const client = normalized.dryRun ? undefined : deps.client || createClient();
  if (options.resumeTaskNo && !normalized.dryRun) {
    return await (deps.runTask || runTask)({
      client,
      projectCode: normalized.projectCode,
      taskCode: normalized.taskCode || preset.taskCode,
      inputParams: {},
      wait: true,
      dryRun: false,
      resumeTaskNo: options.resumeTaskNo,
      meta: {
        category: 'image',
        model: normalized.model,
        resumed: true,
      },
    });
  }
  let uploadedUrls = [];
  if (normalized.imageFiles.length && !normalized.dryRun) {
    const upload = await uploadFiles(
      client,
      normalized.imageFiles,
      normalized.uploadPath,
    );
    uploadedUrls = upload.urls;
    normalized.uploads = upload.uploads;
  }

  const imageUrls = [...normalized.imageUrls, ...uploadedUrls];
  const inputParams = applyTaskInputRules(
    preset,
    buildImageInputParams({ preset, options: normalized, imageUrls }),
  );

  return await (deps.runTask || runTask)({
    client,
    projectCode: normalized.projectCode,
    taskCode: normalized.taskCode || preset.taskCode,
    inputParams,
    wait: normalized.wait,
    dryRun: normalized.dryRun,
    onTaskSubmitted: options.onTaskSubmitted || deps.onTaskSubmitted,
    resumeTaskNo: options.resumeTaskNo || deps.resumeTaskNo,
    meta: {
      category: 'image',
      model: normalized.model,
      ...(policyResult.applied
        ? { dramaAssetImageGeometry: DRAMA_ASSET_IMAGE_GEOMETRY }
        : {}),
      ...(uploadedUrls.length ? { uploadedImageUrls: uploadedUrls } : {}),
      ...(normalized.uploads ? { uploads: normalized.uploads } : {}),
    },
  });
}

export function assertWardrobeImageReference(options = {}) {
  if (!isWardrobeAssetImagePrompt(options.prompt)) return;
  if (hasReferenceImageInput(options)) return;
  throw new ShotFunOpenApiError(WARDROBE_IMAGE_REFERENCE_REQUIRED_ERROR);
}

/**
 * 短剧资产参考图是生产资料，必须固定为横版 16:9。
 * 这里兜底拦住 Agent 临时脚本直接调用底层 generateImage() 时把正片画幅传进来的情况。
 */
export function applyDramaAssetImageGeometryPolicy(options = {}, deps = {}) {
  if (!isDramaAssetImagePrompt(options.prompt)) {
    return { options, applied: false };
  }

  if (!isDramaProjectScope(options, deps)) {
    return { options, applied: false };
  }

  return {
    applied: true,
    options: {
      ...options,
      ...DRAMA_ASSET_IMAGE_GEOMETRY,
      input: {
        ...(options.input || {}),
        ...DRAMA_ASSET_IMAGE_GEOMETRY,
      },
    },
  };
}

/**
 * 根据模型差异构造图片任务 inputParams。
 */
export function buildImageInputParams({ preset, options, imageUrls }) {
  const providerResolution =
    preset.resolution && options.resolution === '2K'
      ? preset.resolution
      : options.resolution;

  if (preset.supports?.referenceImage === false && imageUrls.length) {
    throw new ShotFunOpenApiError(
      `The ${options.model} image model is text-to-image only; use gpt-image2 or another reference-capable model.`,
    );
  }

  if (options.model === 'basic') {
    return buildInputParams('image', {
      ...options,
      imageUrls,
      resolution: undefined,
      width: options.width || 1280,
      height: options.height || 720,
    });
  }

  return buildInputParams('image', {
    ...options,
    imageUrls,
    resolution: providerResolution,
  });
}

function isDramaAssetImagePrompt(prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) return false;
  return DRAMA_ASSET_PROMPT_MARKERS.some((marker) => prompt.includes(marker));
}

function isWardrobeAssetImagePrompt(prompt) {
  if (typeof prompt !== 'string' || !prompt.trim()) return false;
  return [
    '请基于角色三视图为',
    '换装后的三视图参考图',
    '生成换装参考图',
    'wardrobe image',
    'outfit turnaround',
  ].some((marker) => prompt.toLowerCase().includes(marker.toLowerCase()));
}

function hasReferenceImageInput(options = {}) {
  return [options.imageFiles, options.imageUrls, options.imageRefs].some(
    (value) =>
      (Array.isArray(value) &&
        value.some((item) => String(item || '').trim())) ||
      (typeof value === 'string' && value.trim()),
  );
}

function isDramaProjectScope(options = {}, deps = {}) {
  if (isDramaProjectCwd(deps.cwd || process.cwd(), deps)) return true;
  const projectCode = String(options.projectCode || '').trim();
  if (!projectCode || !path.isAbsolute(projectCode)) return false;
  return isDramaProjectCwd(projectCode, deps);
}

function isDramaProjectCwd(cwd, deps = {}) {
  const projectFile = findProjectFile(cwd, deps);
  if (!projectFile) return false;

  try {
    const read = deps.readFileSync || readFileSync;
    const project = JSON.parse(read(projectFile, 'utf8'));
    return (
      DRAMA_PROJECT_TYPES.has(project.projectType) ||
      DRAMA_PROJECT_TYPES.has(project.workflow?.id) ||
      DRAMA_PROJECT_SKILL_MARKERS.some((marker) =>
        String(project.workflow?.skillPath || '').includes(marker),
      )
    );
  } catch {
    return false;
  }
}

function findProjectFile(startCwd, deps = {}) {
  const exists = deps.existsSync || existsSync;
  let current = path.resolve(startCwd || process.cwd());
  const root = path.parse(current).root;

  while (true) {
    const candidate = path.join(current, '.shotfun', 'project.json');
    if (exists(candidate)) return candidate;
    if (current === root) return undefined;
    current = path.dirname(current);
  }
}

function allowsDramaAssetImageGeneration(deps = {}) {
  if (deps.allowDramaAssetImageGeneration === true) return true;
  const env = deps.env || process.env;
  return env?.[DRAMA_ASSET_IMAGE_WRAPPER_ENV] === '1';
}
