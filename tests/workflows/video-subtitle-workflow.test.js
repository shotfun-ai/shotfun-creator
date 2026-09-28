// 覆盖视频字幕工作流的 dry-run 请求、ASR/SRT 串联和本地烧字幕产物记录。
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  buildSubtitleBurnArgs,
  runVideoSubtitleWorkflow,
} from "../../scripts/workflows/video-subtitle-workflow.js";

const tempDirs = [];

describe("video subtitle workflow", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("re-encodes subtitle-burn audio onto a continuous AAC timeline", () => {
    const args = buildSubtitleBurnArgs({
      inputVideo: "input.mp4",
      outputPath: "output.mp4",
      videoFilter: "subtitles=test.srt",
    });
    assert.equal(args[args.indexOf("-c:v") + 1], "libx264");
    assert.equal(args[args.indexOf("-crf") + 1], "18");
    assert.equal(args[args.indexOf("-c:a") + 1], "aac");
    assert.equal(args[args.indexOf("-ar") + 1], "48000");
    assert.equal(args[args.indexOf("-ac") + 1], "2");
    assert.match(args[args.indexOf("-af") + 1], /async=1:first_pts=0/);
    assert.ok(args.includes("+genpts"));
    assert.ok(args.includes("+faststart"));
    assert.equal(args.includes("copy"), false);
    assert.equal(args.includes("make_zero"), false);
    assert.equal(args.includes("-shortest"), false);
    assert.doesNotMatch(args[args.indexOf("-af") + 1], /apad/);
  });

  it("writes dry-run ASR and SRT task requests", async () => {
    const outputDir = await makeTempDir();

    const result = await runVideoSubtitleWorkflow({
      projectCode: "demo",
      videoUrl: "https://example.com/source.mp4",
      storyboardText: "聂牙退后，师兄警告他。",
      dryRun: true,
      runId: "subtitle-dry-run",
      outputDir,
    });

    assert.equal(result.ok, true);
    assert.equal(result.dryRun, true);
    assert.equal(result.plan.steps.length, 3);
    assert.deepEqual(result.plan.steps[0].inputParams, {
      audioUrls: ["https://<uploaded-audio-from:source-audio.m4a>"],
    });
    assert.equal(
      result.plan.steps[0].taskCode,
      "agent_asr_bailian_transcription_v2",
    );
    assert.equal(result.plan.steps[1].taskCode, "agent_llm_srt");
    assert.equal(result.plan.steps[1].inputParams.imageUrls, null);
    assert.ok(result.plan.steps[1].inputParams.userMessage);

    const decoded = JSON.parse(
      Buffer.from(
        result.plan.steps[1].inputParams.userMessage,
        "base64",
      ).toString("utf8"),
    );
    assert.equal(decoded.video.url, "https://example.com/source.mp4");
    assert.equal(decoded.storyboard.content, "聂牙退后，师兄警告他。");

    const manifest = await readJson(
      path.join(result.outputDir, "manifest.json"),
    );
    assert.equal(manifest.status, "dry-run");
  });

  it("runs ASR, builds SRT, and records burned video artifact with mocked dependencies", async () => {
    const outputDir = await makeTempDir();
    const calls = [];

    const result = await runVideoSubtitleWorkflow(
      {
        projectCode: "demo",
        videoUrl: "https://example.com/source.mp4",
        storyboardText: "弃徒聂牙，退后。",
        runId: "subtitle-run",
        outputDir,
      },
      {
        client: {},
        downloadVideo: async (url, outputPath) => {
          assert.equal(url, "https://example.com/source.mp4");
          assert.equal(path.basename(outputPath), "source-video.mp4");
          return outputPath;
        },
        extractAudio: async ({ inputVideo, outputPath }) => {
          assert.equal(path.basename(inputVideo), "source-video.mp4");
          assert.equal(path.basename(outputPath), "source-audio.m4a");
        },
        uploadFiles: async (_client, files, uploadPath) => {
          assert.equal(path.basename(files[0]), "source-audio.m4a");
          assert.equal(uploadPath, "video-subtitle/audio");
          return {
            urls: ["https://example.com/source-audio.m4a"],
            uploads: [{ url: "https://example.com/source-audio.m4a" }],
          };
        },
        runTask: async ({ taskCode, inputParams, meta }) => {
          calls.push({ taskCode, inputParams, meta });
          if (taskCode === "agent_asr_bailian_transcription_v2") {
            return {
              ok: true,
              taskNo: "task-asr",
              status: "SUCCESS",
              resultUrls: ["https://example.com/asr.json"],
              resultPayload: { videoUrl: "https://example.com/asr.json" },
            };
          }
          return {
            ok: true,
            taskNo: "task-srt",
            status: "SUCCESS",
            resultPayload: {
              content: "1\n00:00:00,560 --> 00:00:02,800\n弃徒聂牙，退后\n",
            },
            textArtifacts: [
              {
                name: "content",
                text: "1\n00:00:00,560 --> 00:00:02,800\n弃徒聂牙，退后\n",
              },
            ],
          };
        },
        fetchText: async () =>
          '{"sentences":[{"text":"弃徒聂牙退后","begin_time":560,"end_time":2800}]}',
        burnSubtitles: async ({ inputVideo, outputPath }) => {
          assert.equal(path.basename(inputVideo), "source-video.mp4");
          assert.equal(
            path.basename(outputPath),
            "video-with-zh-subtitles.mp4",
          );
        },
      },
    );

    assert.equal(result.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].taskCode, "agent_asr_bailian_transcription_v2");
    assert.deepEqual(calls[0].inputParams.audioUrls, [
      "https://example.com/source-audio.m4a",
    ]);
    assert.equal(calls[1].taskCode, "agent_llm_srt");
    assert.equal(calls[1].inputParams.imageUrls, null);

    const srtPayload = JSON.parse(
      Buffer.from(calls[1].inputParams.userMessage, "base64").toString("utf8"),
    );
    assert.equal(srtPayload.video.asrJson.sentences[0].text, "弃徒聂牙退后");
    assert.equal(srtPayload.storyboard.content, "弃徒聂牙，退后。");
    assert.equal(result.userArtifacts.at(-1).kind, "video");

    const srt = await readFile(
      path.join(result.outputDir, "texts", "02-srt-subtitles-zh.srt"),
      "utf8",
    );
    assert.match(srt, /弃徒聂牙/);
  });

  it("extracts and uploads local video audio before submitting ASR", async () => {
    const outputDir = await makeTempDir();
    const calls = [];

    const result = await runVideoSubtitleWorkflow(
      {
        projectCode: "demo",
        videoFile: "/tmp/local-source.mp4",
        burnSubtitles: false,
        runId: "subtitle-local-file",
        outputDir,
      },
      {
        client: {},
        extractAudio: async ({ inputVideo, outputPath }) => {
          assert.equal(inputVideo, path.resolve("/tmp/local-source.mp4"));
          assert.equal(path.basename(outputPath), "source-audio.m4a");
        },
        uploadFiles: async (_client, files, uploadPath) => {
          assert.equal(path.basename(files[0]), "source-audio.m4a");
          assert.equal(uploadPath, "video-subtitle/audio");
          return {
            urls: ["https://example.com/uploaded-source-audio.m4a"],
            uploads: [{ url: "https://example.com/uploaded-source-audio.m4a" }],
          };
        },
        runTask: async ({ taskCode, inputParams }) => {
          calls.push({ taskCode, inputParams });
          if (taskCode === "agent_asr_bailian_transcription_v2") {
            return {
              ok: true,
              taskNo: "task-asr",
              status: "SUCCESS",
              resultPayload: { videoUrl: "https://example.com/asr.json" },
            };
          }
          return {
            ok: true,
            taskNo: "task-srt",
            status: "SUCCESS",
            resultPayload: {
              content: "1\n00:00:00,000 --> 00:00:01,000\n你好\n",
            },
          };
        },
        fetchText: async () =>
          '{"sentences":[{"text":"你好","begin_time":0,"end_time":1000}]}',
      },
    );

    assert.equal(result.ok, true);
    assert.deepEqual(calls[0].inputParams.audioUrls, [
      "https://example.com/uploaded-source-audio.m4a",
    ]);
    const srtPayload = JSON.parse(
      Buffer.from(calls[1].inputParams.userMessage, "base64").toString("utf8"),
    );
    assert.equal(srtPayload.video.url, path.resolve("/tmp/local-source.mp4"));
    assert.equal(result.userArtifacts.at(-1).kind, "text");
  });

  it("returns ASR artifacts when SRT generation fails after ASR succeeds", async () => {
    const outputDir = await makeTempDir();
    let output;

    try {
      await runVideoSubtitleWorkflow(
        {
          projectCode: "demo",
          videoUrl: "https://example.com/source.mp4",
          storyboardText: "弃徒聂牙，退后。",
          runId: "subtitle-partial",
          outputDir,
        },
        {
          client: {},
          downloadVideo: async (url, outputPath) => {
            assert.equal(url, "https://example.com/source.mp4");
            return outputPath;
          },
          extractAudio: async ({ outputPath }) => {
            assert.equal(path.basename(outputPath), "source-audio.m4a");
          },
          uploadFiles: async () => ({
            urls: ["https://example.com/source-audio.m4a"],
            uploads: [{ url: "https://example.com/source-audio.m4a" }],
          }),
          runTask: async ({ taskCode }) => {
            if (taskCode === "agent_asr_bailian_transcription_v2") {
              return {
                ok: true,
                taskNo: "task-asr",
                status: "SUCCESS",
                resultUrls: ["https://example.com/asr.json"],
                resultPayload: { videoUrl: "https://example.com/asr.json" },
              };
            }
            const error = new Error("积分不足");
            error.details = {
              code: 402,
              msg: "balance not enough",
              taskNo: "task-srt-failed",
            };
            throw error;
          },
          fetchText: async () =>
            '{"sentences":[{"text":"弃徒聂牙退后","begin_time":560,"end_time":2800}]}',
        },
      );
      assert.fail("expected structured partial failure");
    } catch (error) {
      output = error.output;
    }

    assert.equal(output.ok, false);
    assert.equal(output.status, "partial_failed");
    assert.deepEqual(output.summary, { total: 2, succeeded: 1, failed: 1 });
    assert.equal(output.steps[0].taskNo, "task-asr");
    assert.equal(output.steps[1].status, "failed");
    assert.equal(output.failures[0].error, "积分不足");
    assert.equal(output.userArtifacts[0].name, "asr-json");

    const manifest = await readJson(
      path.join(output.outputDir, "manifest.json"),
    );
    assert.equal(manifest.status, "partial_failed");
    assert.equal(
      manifest.userArtifacts.some(
        (artifact) =>
          artifact.name === "asr-json" &&
          artifact.localPath?.endsWith("01-asr-asr-json.json"),
      ),
      true,
    );

    const resumedCalls = [];
    const resumed = await runVideoSubtitleWorkflow(
      {
        projectCode: "demo",
        videoUrl: "https://example.com/source.mp4",
        storyboardText: "弃徒聂牙，退后。",
        resumeRunId: "subtitle-partial",
        outputDir,
      },
      {
        client: {},
        downloadVideo: async () => {
          throw new Error("resume must reuse downloaded video");
        },
        extractAudio: async () => {
          throw new Error("resume must reuse extracted audio");
        },
        uploadFiles: async () => {
          throw new Error("resume must reuse uploaded audio");
        },
        fetchText: async () => {
          throw new Error("resume must reuse ASR JSON");
        },
        runTask: async ({ taskCode, resumeTaskNo }) => {
          resumedCalls.push({ taskCode, resumeTaskNo });
          assert.equal(taskCode, "agent_llm_srt");
          assert.equal(resumeTaskNo, "task-srt-failed");
          return {
            ok: true,
            taskNo: "task-srt-failed",
            status: "SUCCESS",
            resultPayload: {
              content: "1\n00:00:00,560 --> 00:00:02,800\n弃徒聂牙，退后\n",
            },
          };
        },
        burnSubtitles: async () => {},
      },
    );
    assert.equal(resumed.ok, true);
    assert.equal(resumed.runId, "subtitle-partial");
    assert.equal(resumedCalls.length, 1);

    await assert.rejects(
      () =>
        runVideoSubtitleWorkflow(
          {
            projectCode: "demo",
            videoUrl: "https://example.com/source.mp4",
            storyboardText: "输入已经变化",
            resumeRunId: "subtitle-partial",
            outputDir,
          },
          { client: {} },
        ),
      /Workflow input changed/,
    );
  });
});

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "shotfun-video-subtitle-"));
  tempDirs.push(dir);
  return dir;
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}
