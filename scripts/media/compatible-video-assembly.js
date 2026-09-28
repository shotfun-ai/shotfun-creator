import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_FRAME_RATE = 24;
const DEFAULT_AUDIO_SAMPLE_RATE = 48_000;
const DEFAULT_AUDIO_CHANNELS = 2;
const DECODE_FAILURE_PATTERN =
  /non-monotonous dts|non monotonically increasing dts|timestamp discontinuity|invalid nal|error while decoding|corrupt decoded frame|invalid data found|could not find codec parameters/i;

export async function assembleCompatibleVideo(options, deps = {}) {
  const clips = (options.clips || []).map((clip) => path.resolve(clip));
  if (!clips.length) throw new Error("稳定合成至少需要一个视频片段");

  const outputPath = path.resolve(options.outputPath);
  const workDir = path.resolve(
    options.workDir || path.join(path.dirname(outputPath), "normalized"),
  );
  const normalizedDir = path.join(workDir, "segments");
  const concatListPath = path.join(workDir, "concat.txt");
  const frameRate = positiveNumber(options.frameRate, DEFAULT_FRAME_RATE);
  const audioSampleRate = positiveNumber(
    options.audioSampleRate,
    DEFAULT_AUDIO_SAMPLE_RATE,
  );
  const audioChannels = positiveNumber(
    options.audioChannels,
    DEFAULT_AUDIO_CHANNELS,
  );
  const finalTimestampRepair = options.finalTimestampRepair === true;
  const validateOutput = options.validateOutput !== false;
  const runCommand = deps.runCommand || runMediaCommand;
  const probeMedia =
    deps.probeMedia || ((file) => probeMediaFile(file, { runCommand }));

  await mkdir(normalizedDir, { recursive: true });
  await mkdir(path.dirname(outputPath), { recursive: true });

  const sourceMedia = [];
  for (const clip of clips) {
    assertNonEmptyFile(clip, `视频片段不存在或为空：${clip}`);
    const media = await probeMedia(clip);
    if (!media.hasVideo || !(media.durationSeconds > 0)) {
      throw new Error(`视频片段缺少有效视频流或时长：${clip}`);
    }
    sourceMedia.push({
      ...media,
      timelineDurationSeconds: positiveNumber(
        media.video?.durationSeconds,
        media.durationSeconds,
      ),
    });
  }

  const targetWidth = evenDimension(
    options.targetWidth || sourceMedia[0].video?.width,
    "目标视频宽度",
  );
  const targetHeight = evenDimension(
    options.targetHeight || sourceMedia[0].video?.height,
    "目标视频高度",
  );
  const normalizedClips = [];

  for (let index = 0; index < clips.length; index += 1) {
    const source = clips[index];
    const media = sourceMedia[index];
    const output = path.join(
      normalizedDir,
      `segment-${String(index + 1).padStart(4, "0")}.mp4`,
    );
    const args = buildNormalizationArgs({
      source,
      output,
      media,
      targetWidth,
      targetHeight,
      frameRate,
      audioSampleRate,
      audioChannels,
    });
    await runCommand("ffmpeg", args, workDir);
    assertNonEmptyFile(output, `标准化视频片段生成失败：${source}`);
    normalizedClips.push(output);
  }

  await writeFile(
    concatListPath,
    `${normalizedClips
      .map((clip) => `file '${escapeConcatPath(clip)}'`)
      .join("\n")}\n`,
    "utf8",
  );
  await runCommand(
    "ffmpeg",
    finalTimestampRepair
      ? buildTimestampRepairConcatArgs({
          clips: normalizedClips,
          output: outputPath,
          frameRate,
          audioSampleRate,
          audioChannels,
        })
      : buildStreamCopyConcatArgs({
          concatListPath,
          output: outputPath,
        }),
    workDir,
  );
  assertNonEmptyFile(outputPath, "标准化片段拼接没有生成有效视频");

  const expectedDurationSeconds = sourceMedia.reduce(
    (total, media) => total + media.timelineDurationSeconds,
    0,
  );
  const validation = validateOutput
    ? await validatePlayableVideo(
        outputPath,
        {
          expectedDurationSeconds,
          expectedWidth: targetWidth,
          expectedHeight: targetHeight,
          expectedFrameRate: frameRate,
          expectedAudioSampleRate: audioSampleRate,
          expectedAudioChannels: audioChannels,
          durationToleranceSeconds: Math.max(1, clips.length * 0.12),
        },
        { ...deps, runCommand, probeMedia },
      )
    : await inspectOutputMedia(outputPath, probeMedia, {
        durationSeconds: expectedDurationSeconds,
        width: targetWidth,
        height: targetHeight,
        frameRate,
        audioSampleRate,
        audioChannels,
      });

  return {
    outputPath,
    normalizedClips,
    concatListPath,
    expectedDurationSeconds,
    targetWidth,
    targetHeight,
    frameRate,
    audioSampleRate,
    audioChannels,
    finalTimestampRepair,
    media: validation,
  };
}

export function buildStreamCopyConcatArgs({ concatListPath, output }) {
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-fflags",
    "+genpts",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatListPath,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    output,
  ];
}

async function inspectOutputMedia(file, probeMedia, fallback) {
  try {
    return {
      ...(await probeMedia(file)),
      decodeVerified: false,
      strictValidationSkipped: true,
    };
  } catch (error) {
    return {
      hasVideo: null,
      hasAudio: null,
      decodeVerified: false,
      strictValidationSkipped: true,
      outputProbeError: error.message,
      ...fallback,
    };
  }
}

export function buildTimestampRepairConcatArgs({
  clips,
  output,
  frameRate,
  audioSampleRate,
  audioChannels,
}) {
  const inputs = clips.flatMap((clip) => ["-i", clip]);
  const streams = clips
    .map(
      (_, index) =>
        `[${index}:v:0]setpts=PTS-STARTPTS[v${index}];` +
        `[${index}:a:0]asetpts=PTS-STARTPTS[a${index}]`,
    )
    .join(";");
  const concatInputs = clips
    .map((_, index) => `[v${index}][a${index}]`)
    .join("");
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-fflags",
    "+genpts",
    ...inputs,
    "-filter_complex",
    `${streams};${concatInputs}concat=n=${clips.length}:v=1:a=1[vout][aout]`,
    "-map",
    "[vout]",
    "-map",
    "[aout]",
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    "18",
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(frameRate),
    "-fps_mode",
    "cfr",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    String(audioSampleRate),
    "-ac",
    String(audioChannels),
    "-movflags",
    "+faststart",
    output,
  ];
}

export async function validatePlayableVideo(file, options = {}, deps = {}) {
  const absolute = path.resolve(file);
  assertNonEmptyFile(absolute, `待校验视频不存在或为空：${absolute}`);
  const runCommand = deps.runCommand || runMediaCommand;
  const probeMedia =
    deps.probeMedia || ((value) => probeMediaFile(value, { runCommand }));
  const media = await probeMedia(absolute);

  if (!media.hasVideo || !media.hasAudio || !(media.durationSeconds > 0)) {
    throw new Error("成片必须包含有效的视频流、音频流和正数时长");
  }
  if (media.video?.codecName !== "h264") {
    throw new Error(
      `成片视频编码必须为 H.264，实际为 ${media.video?.codecName || "unknown"}`,
    );
  }
  if (media.video?.pixelFormat !== "yuv420p") {
    throw new Error(
      `成片像素格式必须为 yuv420p，实际为 ${media.video?.pixelFormat || "unknown"}`,
    );
  }
  if (media.audio?.codecName !== "aac") {
    throw new Error(
      `成片音频编码必须为 AAC，实际为 ${media.audio?.codecName || "unknown"}`,
    );
  }

  assertNear(
    media.startTimeSeconds,
    0,
    0.12,
    `成片起始时间必须接近 0 秒，实际为 ${media.startTimeSeconds}`,
  );
  assertNear(
    media.video?.startTimeSeconds,
    0,
    0.12,
    `成片视频流起始时间必须接近 0 秒，实际为 ${media.video?.startTimeSeconds}`,
  );
  assertNear(
    media.audio?.startTimeSeconds,
    0,
    0.12,
    `成片音频流起始时间必须接近 0 秒，实际为 ${media.audio?.startTimeSeconds}`,
  );
  assertExpectedNumber(
    media.video?.width,
    options.expectedWidth,
    0,
    "视频宽度",
  );
  assertExpectedNumber(
    media.video?.height,
    options.expectedHeight,
    0,
    "视频高度",
  );
  assertExpectedNumber(
    media.video?.frameRate,
    options.expectedFrameRate,
    0.02,
    "视频帧率",
  );
  assertExpectedNumber(
    media.audio?.sampleRate,
    options.expectedAudioSampleRate,
    0,
    "音频采样率",
  );
  assertExpectedNumber(
    media.audio?.channels,
    options.expectedAudioChannels,
    0,
    "音频声道数",
  );

  if (positiveNumber(options.expectedDurationSeconds, 0) > 0) {
    const tolerance = positiveNumber(options.durationToleranceSeconds, 1);
    assertNear(
      media.durationSeconds,
      options.expectedDurationSeconds,
      tolerance,
      `成片时长 ${media.durationSeconds.toFixed(3)} 秒与片段总时长 ${Number(options.expectedDurationSeconds).toFixed(3)} 秒不一致`,
    );
  }
  const videoDuration = positiveNumber(media.video?.durationSeconds, 0);
  const audioDuration = positiveNumber(media.audio?.durationSeconds, 0);
  if (videoDuration > 0 && audioDuration > 0) {
    assertNear(
      videoDuration,
      audioDuration,
      positiveNumber(options.audioVideoToleranceSeconds, 0.5),
      `成片音视频时长差过大：视频 ${videoDuration.toFixed(3)} 秒，音频 ${audioDuration.toFixed(3)} 秒`,
    );
  }

  const decodeResult = await runCommand(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-xerror",
      "-err_detect",
      "explode",
      "-i",
      absolute,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0",
      "-f",
      "null",
      "-",
    ],
    path.dirname(absolute),
  );
  if (DECODE_FAILURE_PATTERN.test(String(decodeResult?.stderr || ""))) {
    throw new Error(
      `成片完整解码检测到时间戳或码流错误：${decodeResult.stderr.trim()}`,
    );
  }

  const sampleTimes = [
    0,
    media.durationSeconds / 2,
    Math.max(
      0,
      media.durationSeconds - Math.min(0.5, media.durationSeconds / 4),
    ),
  ];
  const uniqueSampleTimes = [
    ...new Set(sampleTimes.map((value) => value.toFixed(3))),
  ];
  for (let index = 0; index < uniqueSampleTimes.length; index += 1) {
    const sampleTime = uniqueSampleTimes[index];
    if (deps.verifyFrame) {
      await deps.verifyFrame(absolute, Number(sampleTime), index);
      continue;
    }
    const framePath = path.join(
      path.dirname(absolute),
      `.playback-check-${process.pid}-${Date.now()}-${index}.png`,
    );
    try {
      await runCommand(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-xerror",
          "-ss",
          sampleTime,
          "-i",
          absolute,
          "-map",
          "0:v:0",
          "-frames:v",
          "1",
          "-y",
          framePath,
        ],
        path.dirname(absolute),
      );
      assertNonEmptyFile(framePath, `成片无法解码 ${sampleTime} 秒处的视频帧`);
    } finally {
      await rm(framePath, { force: true }).catch(() => {});
    }
  }

  return {
    ...media,
    decodeVerified: true,
    sampledFrameTimesSeconds: sampleTimes.map((value) =>
      Number(value.toFixed(3)),
    ),
  };
}

export async function probeMediaFile(file, deps = {}) {
  const runCommand = deps.runCommand || runMediaCommand;
  const result = await runCommand(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,start_time:stream=index,codec_type,codec_name,codec_tag_string,pix_fmt,width,height,r_frame_rate,avg_frame_rate,sample_rate,channels,start_time,duration",
      "-of",
      "json",
      path.resolve(file),
    ],
    path.dirname(path.resolve(file)),
  );
  let payload;
  try {
    payload = JSON.parse(String(result.stdout || "").trim());
  } catch {
    throw new Error(`ffprobe 没有返回有效媒体信息：${file}`);
  }
  const streams = Array.isArray(payload.streams) ? payload.streams : [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  return {
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    durationSeconds: positiveNumber(payload.format?.duration, 0),
    startTimeSeconds: numberOrZero(payload.format?.start_time),
    video: video
      ? {
          codecName: video.codec_name || "",
          codecTag: video.codec_tag_string || "",
          pixelFormat: video.pix_fmt || "",
          width: positiveNumber(video.width, 0),
          height: positiveNumber(video.height, 0),
          frameRate: fractionToNumber(
            video.r_frame_rate || video.avg_frame_rate,
          ),
          averageFrameRate: fractionToNumber(
            video.avg_frame_rate || video.r_frame_rate,
          ),
          startTimeSeconds: numberOrZero(video.start_time),
          durationSeconds: positiveNumber(video.duration, 0),
        }
      : null,
    audio: audio
      ? {
          codecName: audio.codec_name || "",
          codecTag: audio.codec_tag_string || "",
          sampleRate: positiveNumber(audio.sample_rate, 0),
          channels: positiveNumber(audio.channels, 0),
          startTimeSeconds: numberOrZero(audio.start_time),
          durationSeconds: positiveNumber(audio.duration, 0),
        }
      : null,
  };
}

export async function publishValidatedVideo(options) {
  const source = path.resolve(options.source);
  const target = path.resolve(options.target);
  const archiveDir = path.resolve(options.archiveDir);
  assertNonEmptyFile(source, `待发布成片不存在或为空：${source}`);
  await mkdir(path.dirname(target), { recursive: true });
  await mkdir(archiveDir, { recursive: true });

  const extension = path.extname(target) || ".mp4";
  const stem = path.basename(target, extension);
  const staging = path.join(
    path.dirname(target),
    `.${stem}.staging-${process.pid}-${Date.now()}${extension}`,
  );
  await copyFile(source, staging);
  assertNonEmptyFile(staging, "成片发布暂存文件生成失败");

  let archivePath = null;
  try {
    if (existsSync(target)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      archivePath = path.join(archiveDir, `${stem}-${stamp}${extension}`);
      await rename(target, archivePath);
    }
    await rename(staging, target);
  } catch (error) {
    if (existsSync(staging)) {
      await rename(staging, `${staging}.failed`).catch(() => {});
    }
    if (archivePath && existsSync(archivePath) && !existsSync(target)) {
      await rename(archivePath, target).catch(() => {});
    }
    throw error;
  }
  return { target, archivePath };
}

export function buildNormalizationArgs(options) {
  const timelineDurationSeconds = positiveNumber(
    options.media.timelineDurationSeconds,
    options.media.durationSeconds,
  );
  const videoFilter = [
    `scale=${options.targetWidth}:${options.targetHeight}:force_original_aspect_ratio=decrease`,
    `pad=${options.targetWidth}:${options.targetHeight}:(ow-iw)/2:(oh-ih)/2:color=black`,
    `fps=${options.frameRate}:round=up`,
    "format=yuv420p",
    "setpts=PTS-STARTPTS",
  ].join(",");
  const audioFilter = [
    `aresample=${options.audioSampleRate}:async=1:first_pts=0`,
    "asetpts=PTS-STARTPTS",
    "apad",
  ].join(",");
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-fflags",
    "+genpts",
    "-i",
    options.source,
  ];
  if (!options.media.hasAudio) {
    args.push(
      "-f",
      "lavfi",
      "-t",
      timelineDurationSeconds.toFixed(6),
      "-i",
      `anullsrc=r=${options.audioSampleRate}:cl=stereo`,
    );
  }
  args.push(
    "-map",
    "0:v:0",
    "-map",
    options.media.hasAudio ? "0:a:0" : "1:a:0",
    "-vf",
    videoFilter,
    "-af",
    audioFilter,
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    "18",
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(options.frameRate),
    "-fps_mode",
    "cfr",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    String(options.audioSampleRate),
    "-ac",
    String(options.audioChannels),
    "-shortest",
    "-t",
    timelineDurationSeconds.toFixed(6),
    "-movflags",
    "+faststart",
    options.output,
  );
  return args;
}

export function runMediaCommand(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr, code });
      else
        reject(
          new Error(`${command} exited with ${code}: ${stderr || stdout}`),
        );
    });
  });
}

function assertNonEmptyFile(file, message) {
  if (
    !file ||
    !existsSync(file) ||
    !statSync(file).isFile() ||
    statSync(file).size <= 0
  ) {
    throw new Error(message);
  }
}

function escapeConcatPath(value) {
  return path.resolve(value).replace(/\\/g, "/").replace(/'/g, "'\\''");
}

function evenDimension(value, label) {
  const number = Math.floor(positiveNumber(value, 0));
  if (!(number > 0)) throw new Error(`${label}无效：${value}`);
  return number % 2 === 0 ? number : number - 1;
}

function fractionToNumber(value) {
  const [numerator, denominator] = String(value || "0/1").split("/");
  const top = Number(numerator);
  const bottom = Number(denominator);
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom === 0)
    return 0;
  return top / bottom;
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function assertNear(actual, expected, tolerance, message) {
  if (Math.abs(Number(actual) - Number(expected)) > tolerance) {
    throw new Error(message);
  }
}

function assertExpectedNumber(actual, expected, tolerance, label) {
  if (expected === undefined || expected === null) return;
  if (Math.abs(Number(actual) - Number(expected)) > tolerance) {
    throw new Error(`${label}必须为 ${expected}，实际为 ${actual}`);
  }
}
