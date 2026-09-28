import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  startSupplementVideoTask,
  waitForSupplementVideoTask,
} from "../../scripts/services/supplement-video-service.js";

describe("supplement video service", () => {
  it("submits the exact final prompt once and resumes by taskNo to the canonical output", async () => {
    const projectRoot = await mkdtemp(
      path.join(os.tmpdir(), "shotfun-supplement-"),
    );
    const stateDir = path.join(
      projectRoot,
      ".shotfun",
      "runs",
      "supplement_tasks",
    );
    const statePath = path.join(stateDir, "supplement-test.json");
    const referencePath = path.join(
      projectRoot,
      "目标资产",
      "角色",
      "图片",
      "hero.png",
    );
    await mkdir(path.dirname(referencePath), { recursive: true });
    await mkdir(stateDir, { recursive: true });
    await writeFile(referencePath, "image");
    await writeFile(statePath, `${JSON.stringify(taskRecord(), null, 2)}\n`);

    const submissions = [];
    const client = {
      async waitForTask(taskNo) {
        assert.equal(taskNo, "TASK-SUPPLEMENT-001");
        return { taskNo, status: "SUCCESS" };
      },
    };

    try {
      const submitted = await startSupplementVideoTask(
        { projectRoot, statePath, workflow: "redraw" },
        {
          client,
          async generateVideo(options, deps) {
            submissions.push({ options, deps });
            return { taskNo: "TASK-SUPPLEMENT-001" };
          },
        },
      );

      assert.equal(submitted.status, "running");
      assert.equal(submitted.taskNo, "TASK-SUPPLEMENT-001");
      assert.equal(submissions.length, 1);
      assert.equal(submissions[0].options.prompt, "用户最终编辑后的完整提示词");
      assert.equal(submissions[0].options.model, "happy-horse-720p");
      assert.equal(submissions[0].options.aspectRatio, "9:16");
      assert.equal(submissions[0].options.generateAudio, true);
      assert.deepEqual(submissions[0].options.imageFiles, [referencePath]);
      assert.equal(
        submissions[0].deps.allowRedrawSupplementVideoGeneration,
        true,
      );

      const completed = await waitForSupplementVideoTask(
        { projectRoot, statePath, workflow: "redraw" },
        {
          client,
          formatTaskOutput() {
            return {
              artifacts: [
                {
                  kind: "video",
                  url: "https://example.com/supplement.mp4",
                },
              ],
              resultUrls: ["https://example.com/supplement.mp4"],
            };
          },
          async fetch() {
            return {
              ok: true,
              async arrayBuffer() {
                return Buffer.from("video-bytes");
              },
            };
          },
        },
      );

      assert.equal(completed.status, "success");
      assert.equal(
        await readFile(path.join(projectRoot, completed.outputPath), "utf8"),
        "video-bytes",
      );
      const metadata = JSON.parse(
        await readFile(path.join(projectRoot, completed.metadataPath), "utf8"),
      );
      assert.equal(metadata.prompt, "用户最终编辑后的完整提示词");
      assert.equal(metadata.taskNo, "TASK-SUPPLEMENT-001");
      assert.equal(metadata.model, "happy-horse-720p");
      assert.deepEqual(metadata.sourceShotIds, ["EP01_SC01", "EP01_SC02"]);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("keeps a submission heartbeat alive until taskNo is persisted", async () => {
    const projectRoot = await mkdtemp(
      path.join(os.tmpdir(), "shotfun-supplement-heartbeat-"),
    );
    const stateDir = path.join(
      projectRoot,
      ".shotfun",
      "runs",
      "supplement_tasks",
    );
    const statePath = path.join(stateDir, "supplement-test.json");
    const referencePath = path.join(
      projectRoot,
      "目标资产",
      "角色",
      "图片",
      "hero.png",
    );
    await mkdir(path.dirname(referencePath), { recursive: true });
    await mkdir(stateDir, { recursive: true });
    await writeFile(referencePath, "image");
    await writeFile(statePath, `${JSON.stringify(taskRecord(), null, 2)}\n`);

    let releaseSubmission;
    let markSubmissionStarted;
    const submissionStarted = new Promise((resolve) => {
      markSubmissionStarted = resolve;
    });

    try {
      const submission = startSupplementVideoTask(
        { projectRoot, statePath, workflow: "redraw" },
        {
          client: {},
          heartbeatIntervalMs: 5,
          async generateVideo() {
            markSubmissionStarted();
            return await new Promise((resolve) => {
              releaseSubmission = resolve;
            });
          },
        },
      );
      await submissionStarted;
      const firstHeartbeat = JSON.parse(
        await readFile(statePath, "utf8"),
      ).heartbeatAt;
      await new Promise((resolve) => setTimeout(resolve, 35));
      const activeRecord = JSON.parse(await readFile(statePath, "utf8"));

      assert.equal(activeRecord.status, "submitting");
      assert.equal(activeRecord.runnerInstanceId, "runner-test");
      assert.notEqual(activeRecord.heartbeatAt, firstHeartbeat);

      releaseSubmission({ taskNo: "TASK-HEARTBEAT-001" });
      const submitted = await submission;
      assert.equal(submitted.status, "running");
      assert.equal(submitted.taskNo, "TASK-HEARTBEAT-001");
      assert.ok(submitted.heartbeatAt);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("accepts the English canonical pickup-shot output path", async () => {
    const projectRoot = await mkdtemp(
      path.join(os.tmpdir(), "shotfun-supplement-en-"),
    );
    const stateDir = path.join(
      projectRoot,
      ".shotfun",
      "runs",
      "supplement_tasks",
    );
    const statePath = path.join(stateDir, "supplement-test.json");
    const referenceRelativePath = "target-assets/characters/images/hero.png";
    const referencePath = path.join(projectRoot, referenceRelativePath);
    await mkdir(path.dirname(referencePath), { recursive: true });
    await mkdir(stateDir, { recursive: true });
    await writeFile(referencePath, "image");
    await writeFile(
      statePath,
      `${JSON.stringify(
        taskRecord({
          references: [
            { kind: "image", name: "hero", path: referenceRelativePath },
          ],
          outputPath: "pickup-shots/EP01/GROUP01-pickup-01.mp4",
          metadataPath: "pickup-shots/EP01/GROUP01-pickup-01.json",
        }),
        null,
        2,
      )}\n`,
    );

    try {
      const submitted = await startSupplementVideoTask(
        { projectRoot, statePath, workflow: "redraw" },
        {
          client: {},
          async generateVideo(options) {
            assert.equal(
              options.outputPath,
              "pickup-shots/EP01/GROUP01-pickup-01.mp4",
            );
            return { taskNo: "TASK-SUPPLEMENT-EN-001" };
          },
        },
      );
      assert.equal(submitted.status, "running");
      assert.equal(submitted.taskNo, "TASK-SUPPLEMENT-EN-001");
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("submits the redraw model selected in the task record", async () => {
    const projectRoot = await mkdtemp(
      path.join(os.tmpdir(), "shotfun-supplement-model-"),
    );
    const stateDir = path.join(
      projectRoot,
      ".shotfun",
      "runs",
      "supplement_tasks",
    );
    const statePath = path.join(stateDir, "supplement-kling.json");
    const referencePath = path.join(
      projectRoot,
      "目标资产",
      "角色",
      "图片",
      "hero.png",
    );
    await mkdir(path.dirname(referencePath), { recursive: true });
    await mkdir(stateDir, { recursive: true });
    await writeFile(referencePath, "image");
    await writeFile(
      statePath,
      `${JSON.stringify(
        taskRecord({ model: "kling-3.0-omni-720p" }),
        null,
        2,
      )}\n`,
    );

    try {
      const submitted = await startSupplementVideoTask(
        { projectRoot, statePath, workflow: "redraw" },
        {
          client: {},
          async generateVideo(options) {
            assert.equal(options.model, "kling-3.0-omni-720p");
            return { taskNo: "TASK-SUPPLEMENT-KLING-001" };
          },
        },
      );
      assert.equal(submitted.model, "kling-3.0-omni-720p");
      assert.equal(submitted.taskNo, "TASK-SUPPLEMENT-KLING-001");
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("requires MiniMax H3 video-reference confirmation and then keeps image and audio", async () => {
    const projectRoot = await mkdtemp(
      path.join(os.tmpdir(), "shotfun-supplement-cheap-"),
    );
    const stateDir = path.join(
      projectRoot,
      ".shotfun",
      "runs",
      "supplement_tasks",
    );
    const statePath = path.join(stateDir, "supplement-cheap.json");
    const references = [
      { kind: "image", name: "hero", path: ".shotfun/hero.png" },
      { kind: "audio", name: "voice", path: ".shotfun/voice.wav" },
      { kind: "video", name: "context", path: ".shotfun/context.mp4" },
    ];
    await mkdir(stateDir, { recursive: true });
    await Promise.all(
      references.map((reference) =>
        writeFile(path.join(projectRoot, reference.path), reference.kind),
      ),
    );
    await writeFile(
      statePath,
      `${JSON.stringify(
        taskRecord({
          model: "minimax-h3-2k-cheap",
          references,
          unsupportedVideoReferencesConfirmed: false,
        }),
        null,
        2,
      )}\n`,
    );

    try {
      await assert.rejects(
        startSupplementVideoTask(
          { projectRoot, statePath, workflow: "redraw" },
          { client: {}, async generateVideo() {} },
        ),
        /minimax-h3-2k-cheap 模型不支持视频参考/,
      );

      const retryRecord = taskRecord({
        model: "minimax-h3-2k-cheap",
        references,
        unsupportedVideoReferencesConfirmed: true,
      });
      await writeFile(statePath, `${JSON.stringify(retryRecord, null, 2)}\n`);
      const submitted = await startSupplementVideoTask(
        { projectRoot, statePath, workflow: "redraw" },
        {
          client: {},
          async generateVideo(options) {
            assert.deepEqual(options.imageFiles, [
              path.join(projectRoot, ".shotfun/hero.png"),
            ]);
            assert.deepEqual(options.audioFiles, [
              path.join(projectRoot, ".shotfun/voice.wav"),
            ]);
            assert.deepEqual(options.videoFiles, []);
            return { taskNo: "TASK-SUPPLEMENT-CHEAP-001" };
          },
        },
      );
      assert.deepEqual(submitted.references, references.slice(0, 2));
      const persisted = JSON.parse(await readFile(statePath, "utf8"));
      assert.deepEqual(persisted.references, references.slice(0, 2));
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("persists client initialization failures instead of leaving the task submitting", async () => {
    const projectRoot = await mkdtemp(
      path.join(os.tmpdir(), "shotfun-supplement-client-error-"),
    );
    const stateDir = path.join(
      projectRoot,
      ".shotfun",
      "runs",
      "supplement_tasks",
    );
    const statePath = path.join(stateDir, "supplement-test.json");
    const referencePath = path.join(
      projectRoot,
      "目标资产",
      "角色",
      "图片",
      "hero.png",
    );
    await mkdir(path.dirname(referencePath), { recursive: true });
    await mkdir(stateDir, { recursive: true });
    await writeFile(referencePath, "image");
    await writeFile(statePath, `${JSON.stringify(taskRecord(), null, 2)}\n`);

    try {
      await assert.rejects(
        startSupplementVideoTask(
          { projectRoot, statePath, workflow: "redraw" },
          {
            createClient() {
              throw new Error("Missing ShotFun client credentials");
            },
            async generateVideo() {
              assert.fail("generation must not start without a client");
            },
          },
        ),
        (error) => {
          assert.equal(error.message, "Missing ShotFun client credentials");
          assert.equal(error.taskRecord?.status, "failed");
          return true;
        },
      );

      const persisted = JSON.parse(await readFile(statePath, "utf8"));
      assert.equal(persisted.status, "failed");
      assert.equal(persisted.error, "Missing ShotFun client credentials");
      assert.equal(persisted.taskNo, "");
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });
});

function taskRecord(overrides = {}) {
  return {
    jobId: "supplement-test",
    workflow: "redraw",
    status: "submitting",
    episode: "EP01",
    group: "GROUP01",
    sourceShotIds: ["EP01_SC01", "EP01_SC02"],
    sourceShotOrdinals: [1, 2],
    prompt: "用户最终编辑后的完整提示词",
    references: [
      {
        kind: "image",
        name: "hero",
        path: "目标资产/角色/图片/hero.png",
      },
    ],
    model: "happy-horse-720p",
    durationSeconds: 4,
    aspectRatio: "9:16",
    outputPath: "补镜头/EP01/GROUP01_补镜头01.mp4",
    metadataPath: "补镜头/EP01/GROUP01_补镜头01.json",
    taskCode: "",
    taskNo: "",
    resultUrl: "",
    error: "",
    createdAt: "2026-07-19T00:00:00Z",
    updatedAt: "2026-07-19T00:00:00Z",
    submittedAt: "",
    completedAt: "",
    runnerInstanceId: "runner-test",
    heartbeatAt: "2026-07-19T00:00:00Z",
    ...overrides,
  };
}
