import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ModelJsonResultError,
  atomicWriteJson,
  classifyJsonRepair,
  parseModelJsonResult,
} from "../../scripts/core/model-json-result.js";

test("parses valid fenced JSON without entering repair mode", () => {
  const result = parseModelJsonResult(
    '说明如下：\n```json\n{"name":"沈璃","duration":4}\n```',
    {
      label: "测试结果",
      validate: (payload) => ({
        ok: payload.name === "沈璃",
        errors: payload.name === "沈璃" ? [] : ["missing name"],
      }),
    },
  );

  assert.deepEqual(result.payload, { name: "沈璃", duration: 4 });
  assert.equal(result.jsonRecovery.status, "strict");
  assert.equal(result.jsonRecovery.extraction, "code_fence");
});

test("auto-applies punctuation-only repairs and records a trace", (t) => {
  const projectRoot = makeProject(t);
  const result = parseModelJsonResult(
    `{
      "name": "沈璃"
      "lines": ["台词里的 {、] 和逗号，保持不变", "第二句",],
      "meta": {"duration": 4}
    `,
    {
      projectRoot,
      operation: "test-json-recovery",
      artifactKind: "storyboard",
      taskNo: "task-1",
      outputPath: "分镜/storyboard-EP01.json",
      now: new Date("2026-07-10T12:00:00.000Z"),
      validate: (payload) => ({
        ok: Array.isArray(payload.lines),
        errors: Array.isArray(payload.lines) ? [] : ["lines must be an array"],
      }),
    },
  );

  assert.equal(result.payload.name, "沈璃");
  assert.equal(result.payload.lines[0], "台词里的 {、] 和逗号，保持不变");
  assert.equal(result.jsonRecovery.status, "repaired");
  assert.equal(result.jsonRecovery.risk, "low");
  assert.equal(result.jsonRecovery.autoApplied, true);
  assert.ok(result.jsonRecovery.repairs.includes("missing_comma"));
  assert.ok(result.jsonRecovery.repairs.includes("missing_closing_brace"));
  assert.match(result.jsonRecovery.tracePath, /json_recovery/);

  const report = JSON.parse(
    readFileSync(
      path.join(projectRoot, result.jsonRecovery.tracePath, "report.json"),
      "utf8",
    ),
  );
  assert.equal(report.autoApplicable, true);
  assert.equal(report.validation.ok, true);
  assert.equal(report.nextAction.action, "continue_with_validated_repair");
});

test("keeps repeated recovery attempts in distinct trace directories", (t) => {
  const projectRoot = makeProject(t);
  const options = {
    projectRoot,
    operation: "test-json-recovery",
    taskNo: "same-task",
    now: new Date("2026-07-10T12:00:00.000Z"),
  };
  const first = parseModelJsonResult('{"ok":true,}', options);
  const second = parseModelJsonResult('{"ok":true,}', options);

  assert.notEqual(first.jsonRecovery.tracePath, second.jsonRecovery.tracePath);
});

test("classifies content-token changes as high risk", () => {
  const classification = classifyJsonRepair(
    "{name: '沈璃'}",
    '{"name": "沈璃"}',
  );

  assert.equal(classification.risk, "high");
  assert.ok(classification.repairs.includes("content_token_changed"));
});

test("rejects broad repairs even when the repaired candidate is valid", (t) => {
  const projectRoot = makeProject(t);
  assert.throws(
    () =>
      parseModelJsonResult("{name: '沈璃'}", {
        projectRoot,
        operation: "test-json-recovery",
        artifactKind: "characters",
        outputPath: "资产/角色/角色定义.json",
        now: new Date("2026-07-10T12:01:00.000Z"),
      }),
    (error) => {
      assert.ok(error instanceof ModelJsonResultError);
      assert.equal(error.code, "MODEL_JSON_REPAIR_REVIEW_REQUIRED");
      assert.equal(error.jsonRecovery.risk, "high");
      assert.equal(
        error.jsonRecovery.nextAction.scriptId,
        "repair-json-artifact",
      );
      assert.match(error.jsonRecovery.tracePath, /json_recovery/);
      return true;
    },
  );
});

test("rejects truncated string content instead of silently completing it", (t) => {
  const projectRoot = makeProject(t);
  assert.throws(
    () =>
      parseModelJsonResult('{"voice_content":"这句话没有说完', {
        projectRoot,
        operation: "test-json-recovery",
        artifactKind: "storyboard",
        now: new Date("2026-07-10T12:02:00.000Z"),
      }),
    (error) => {
      assert.ok(error instanceof ModelJsonResultError);
      assert.notEqual(error.jsonRecovery.risk, "low");
      return true;
    },
  );
});

test("requires domain validation after syntactic repair", (t) => {
  const projectRoot = makeProject(t);
  assert.throws(
    () =>
      parseModelJsonResult('{"chapters": [],}', {
        projectRoot,
        operation: "test-json-recovery",
        artifactKind: "storyboard",
        now: new Date("2026-07-10T12:03:00.000Z"),
        validate: () => ({ ok: false, errors: ["没有 scenes"] }),
      }),
    (error) => {
      assert.ok(error instanceof ModelJsonResultError);
      assert.equal(error.code, "MODEL_JSON_VALIDATION_FAILED");
      assert.equal(error.jsonRecovery.validation.ok, false);
      return true;
    },
  );
});

test("atomically writes canonical JSON", (t) => {
  const projectRoot = makeProject(t);
  const outputPath = path.join(projectRoot, "output", "result.json");
  atomicWriteJson(outputPath, { ok: true, name: "沈璃" });

  assert.deepEqual(JSON.parse(readFileSync(outputPath, "utf8")), {
    ok: true,
    name: "沈璃",
  });
});

function makeProject(t) {
  const projectRoot = mkdtempSync(path.join(os.tmpdir(), "model-json-result-"));
  t.after(() => rmSync(projectRoot, { recursive: true, force: true }));
  return projectRoot;
}
