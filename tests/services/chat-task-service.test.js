import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildChatInputParams,
  extractChatResponse,
  runChatTask,
} from "../../scripts/services/chat-task-service.js";

describe("chat task service", () => {
  it("builds Tauri-compatible base64 chat input params", () => {
    const inputParams = buildChatInputParams("你好，ShotFun");

    assert.equal(inputParams.type, "chat");
    assert.equal(
      Buffer.from(inputParams.userMessage, "base64").toString("utf8"),
      "你好，ShotFun",
    );
  });

  it("dry-runs a standard text task request", async () => {
    const result = await runChatTask({
      projectCode: "demo",
      taskCode: "scene_breakdown_cn_ref2v",
      content: "生成分镜",
      dryRun: true,
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.request.projectCode, "demo");
    assert.equal(result.request.taskCode, "scene_breakdown_cn_ref2v");
    assert.equal(result.request.inputParams.type, "chat");
    assert.equal(
      Buffer.from(result.request.inputParams.userMessage, "base64").toString(
        "utf8",
      ),
      "生成分镜",
    );
  });

  it("extracts text from common ShotFun task result shapes", () => {
    assert.equal(
      extractChatResponse({ task: { resultData: { response: "A" } } }),
      "A",
    );
    assert.equal(
      extractChatResponse({ task: { data: { resultData: { output: "B" } } } }),
      "B",
    );
    assert.equal(
      extractChatResponse({ resultPayload: { data: { content: "C" } } }),
      "C",
    );
  });

  it("forwards optional submission and resume controls to runTask", async () => {
    const onTaskSubmitted = async () => {};
    let received;

    const result = await runChatTask(
      {
        projectCode: "demo",
        taskCode: "scene_breakdown_cn_ref2v",
        content: "resume",
        onTaskSubmitted,
        resumeTaskNo: "TASK-CHAT-1",
      },
      {
        client: {},
        runTask: async (request) => {
          received = request;
          return {
            ok: true,
            taskNo: "TASK-CHAT-1",
            resultPayload: { content: "done" },
          };
        },
      },
    );

    assert.equal(received.onTaskSubmitted, onTaskSubmitted);
    assert.equal(received.resumeTaskNo, "TASK-CHAT-1");
    assert.equal(result.text, "done");
  });
});
