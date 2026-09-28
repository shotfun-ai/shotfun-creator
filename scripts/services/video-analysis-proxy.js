import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { ShotFunOpenApiError } from '../core/api-client.js';

const DEFAULT_PROXY_ROOT = '.shotfun/source_proxy';
export const DEFAULT_ANALYSIS_UNIT_DURATION_SECONDS = 45;
export const DEFAULT_ANALYSIS_UNIT_OVERLAP_SECONDS = 2;

export async function generateAnalysisProxy(options = {}) {
  const sourcePath = path.resolve(String(options.videoFile || ''));
  if (!sourcePath || !existsSync(sourcePath)) {
    throw new ShotFunOpenApiError(`Local video file does not exist: ${options.videoFile}`);
  }

  const localPath = path.resolve(resolveProxyPath(options, sourcePath));
  await mkdir(path.dirname(localPath), { recursive: true });

  const startSeconds = finiteNumber(options.unitStartOffsetSec);
  const endSeconds = finiteNumber(options.unitEndOffsetSec);
  const trimDuration = Number.isFinite(startSeconds) && Number.isFinite(endSeconds) && endSeconds > startSeconds
    ? endSeconds - startSeconds
    : undefined;
  const trimArgs = [];
  if (Number.isFinite(startSeconds) && startSeconds > 0) trimArgs.push('-ss', formatSeconds(startSeconds));
  if (Number.isFinite(trimDuration)) trimArgs.push('-t', formatSeconds(trimDuration));

  await runFfmpeg([
    '-y',
    '-loglevel',
    'error',
    ...trimArgs,
    '-i',
    sourcePath,
    '-vf',
    "scale='min(854,iw)':'min(480,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '28',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart',
    localPath,
  ]);

  return {
    kind: '480p_proxy',
    localPath,
    derivedFrom: sourcePath,
    ...(Number.isFinite(startSeconds) ? { sourceStartSeconds: startSeconds } : {}),
    ...(Number.isFinite(endSeconds) ? { sourceEndSeconds: endSeconds } : {}),
  };
}

export function planAnalysisProxy(options = {}) {
  const sourcePath = path.resolve(String(options.videoFile || ''));
  return {
    kind: '480p_proxy',
    localPath: path.resolve(resolveProxyPath(options, sourcePath)),
    derivedFrom: sourcePath,
    ...(Number.isFinite(finiteNumber(options.unitStartOffsetSec)) ? { sourceStartSeconds: finiteNumber(options.unitStartOffsetSec) } : {}),
    ...(Number.isFinite(finiteNumber(options.unitEndOffsetSec)) ? { sourceEndSeconds: finiteNumber(options.unitEndOffsetSec) } : {}),
    dryRun: true,
  };
}

export async function probeVideoFacts(videoFile) {
  const sourcePath = path.resolve(String(videoFile || ''));
  if (!sourcePath || !existsSync(sourcePath)) {
    throw new ShotFunOpenApiError(`Local video file does not exist: ${videoFile}`);
  }
  const stdout = await runFfprobe([
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    sourcePath,
  ]);
  let payload;
  try {
    payload = JSON.parse(stdout);
  } catch (error) {
    throw new ShotFunOpenApiError(`ffprobe returned invalid JSON: ${error.message}`);
  }
  const videoStream = Array.isArray(payload.streams)
    ? payload.streams.find((stream) => stream.codec_type === 'video')
    : undefined;
  const durationSeconds = finiteNumber(payload.format?.duration) ?? finiteNumber(videoStream?.duration);
  const width = finiteNumber(videoStream?.width);
  const height = finiteNumber(videoStream?.height);
  return {
    durationSeconds,
    width,
    height,
    aspectRatio: width && height ? `${width}:${height}` : undefined,
  };
}

export function planAnalysisUnits(options = {}) {
  const durationSeconds = finiteNumber(options.sourceDurationSeconds ?? options.durationSeconds);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  const unitDuration = positiveNumber(
    options.analysisUnitDurationSec ?? options.analysisUnitDurationSeconds,
    DEFAULT_ANALYSIS_UNIT_DURATION_SECONDS,
  );
  const overlap = Math.min(
    positiveNumber(
      options.analysisUnitOverlapSec ?? options.analysisUnitOverlapSeconds,
      DEFAULT_ANALYSIS_UNIT_OVERLAP_SECONDS,
    ),
    Math.max(0, unitDuration / 2),
  );
  const episodeId = safeSegment(options.episodeId || 'EP01');
  const baseUnitId = safeSegment(options.analysisUnitId || episodeId);
  const units = [];
  const ownerCount = Math.max(1, Math.ceil(durationSeconds / unitDuration));
  for (let index = 0; index < ownerCount; index += 1) {
    const ownerStartSeconds = roundSeconds(index * unitDuration);
    const ownerEndSeconds = roundSeconds(Math.min(durationSeconds, (index + 1) * unitDuration));
    const startSeconds = roundSeconds(index === 0 ? ownerStartSeconds : Math.max(0, ownerStartSeconds - overlap));
    const endSeconds = roundSeconds(ownerEndSeconds);
    const partId = `part-${String(index + 1).padStart(3, '0')}`;
    units.push({
      partId,
      analysisUnitId: ownerCount === 1 ? baseUnitId : `${baseUnitId}_${partId}`,
      index: index + 1,
      startSeconds,
      endSeconds,
      durationSeconds: roundSeconds(endSeconds - startSeconds),
      ownerStartSeconds,
      ownerEndSeconds,
      ownerDurationSeconds: roundSeconds(ownerEndSeconds - ownerStartSeconds),
      overlapBeforeSeconds: roundSeconds(ownerStartSeconds - startSeconds),
      overlapAfterSeconds: 0,
      episodeId,
    });
  }
  return units;
}

function resolveProxyPath(options, sourcePath) {
  if (options.analysisProxyPath) return options.analysisProxyPath;
  const episodeId = safeSegment(options.episodeId || 'unknown');
  const analysisUnitId = safeSegment(options.analysisUnitId || path.basename(sourcePath, path.extname(sourcePath)) || 'source');
  const proxyRoot = options.analysisProxyDir || path.join(DEFAULT_PROXY_ROOT, episodeId);
  return path.join(proxyRoot, `${analysisUnitId}_480p_analysis_proxy.mp4`);
}

function safeSegment(value) {
  return String(value || '')
    .trim()
    .replace(/[\\/:\0]/g, '_')
    .replace(/\s+/g, '_') || 'unknown';
}

async function runFfmpeg(args) {
  await new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      reject(new ShotFunOpenApiError(`ffmpeg is required to create the 480p analysis proxy: ${error.message}`));
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new ShotFunOpenApiError(`ffmpeg failed to create the 480p analysis proxy with exit code ${code}: ${stderr.trim()}`));
    });
  });
}

async function runFfprobe(args) {
  return await new Promise((resolve, reject) => {
    const child = spawn('ffprobe', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      reject(new ShotFunOpenApiError(`ffprobe is required to inspect the analysis source video: ${error.message}`));
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }
      reject(new ShotFunOpenApiError(`ffprobe failed with exit code ${code}: ${stderr.trim()}`));
    });
  });
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function positiveNumber(value, fallback) {
  const number = finiteNumber(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function roundSeconds(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function formatSeconds(value) {
  return roundSeconds(value).toFixed(3);
}
