import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  saveArtifact,
  validateGroupingPlan,
  validateRedrawTargetAssetDefinition,
  validateStoryboardArtifact,
} from "../../scripts/core/artifact-store.js";

const EPISODE = "EP01";
const OUTPUT_PATH = `视频片段/分组方案/${EPISODE} 视频分组方案.json`;
const INITIAL_GROUPING = {
  第一组: {
    group: ["EP01_SC01", "EP01_SC02"],
    reason: "同一连续场景，总时长 8 秒。",
  },
  第二组: {
    group: ["EP01_SC03"],
    reason: "独立动作节拍，总时长 4 秒。",
  },
};
const UPDATED_GROUPING = {
  第一组: {
    group: ["EP01_SC01"],
    reason: "独立动作节拍，总时长 4 秒。",
  },
  第二组: {
    group: ["EP01_SC02", "EP01_SC03"],
    reason: "连续互动，总时长 8 秒。",
  },
};

test("drama save asks before invalidating generated videos, then archives them", () => {
  const root = createProject("drama-gen");
  writeJson(root, "分镜/storyboard-EP01.json", storyboard());
  writeJson(root, OUTPUT_PATH, INITIAL_GROUPING);
  writeJson(root, "视频片段/视频提示词/EP01 视频提示词.json", {
    第一组: { prompt: "old" },
  });
  writeText(root, "视频片段/视频/EP01/GROUP_01.mp4", "old-video");

  const request = {
    projectRoot: root,
    outputPath: OUTPUT_PATH,
    content: JSON.stringify(UPDATED_GROUPING),
    baseContent: `${JSON.stringify(INITIAL_GROUPING, null, 2)}\n`,
    actor: "user",
  };
  const warning = saveArtifact(request);
  assert.equal(warning.status, "requires_confirmation");
  assert.deepEqual(warning.existingVideoPaths, [
    "视频片段/视频/EP01/GROUP_01.mp4",
  ]);
  assert.deepEqual(readJson(root, OUTPUT_PATH), INITIAL_GROUPING);

  const saved = saveArtifact(
    { ...request, confirmVideoImpact: true },
    { now: new Date("2026-07-20T12:34:56.000Z") },
  );
  assert.equal(saved.status, "saved");
  assert.deepEqual(readJson(root, OUTPUT_PATH), UPDATED_GROUPING);
  assert.equal(
    existsSync(path.join(root, "视频片段/视频/EP01/GROUP_01.mp4")),
    false,
  );
  assert.equal(
    existsSync(path.join(root, "视频片段/视频/history/EP01_GROUP1_v1.mp4")),
    true,
  );
  assert.ok(
    saved.archivedPaths.includes("视频片段/视频/history/EP01_GROUP1_v1.mp4"),
  );
  assert.equal(
    existsSync(path.join(root, "视频片段/视频提示词/EP01 视频提示词.json")),
    false,
  );
  assert.equal(
    readJson(root, "视频片段/分组方案/分组确认记录.json").episodes.EP01.status,
    "needs_confirmation",
  );
  assert.deepEqual(
    readJson(root, ".shotfun/runs/scene_groups/video_group_part01.json"),
    UPDATED_GROUPING,
  );
});

test("grouping save rolls back grouping, prompts, confirmations, and videos after a write failure", () => {
  const root = createProject("drama-gen");
  const confirmationPath = "视频片段/分组方案/分组确认记录.json";
  const originalConfirmation = {
    schemaVersion: 1,
    episodes: { EP01: { status: "confirmed", groupingPath: OUTPUT_PATH } },
  };
  writeJson(root, "分镜/storyboard-EP01.json", storyboard());
  writeJson(root, OUTPUT_PATH, INITIAL_GROUPING);
  writeJson(root, confirmationPath, originalConfirmation);
  writeJson(root, "视频片段/视频提示词/EP01 视频提示词.json", {
    第一组: { prompt: "old" },
  });
  writeText(root, "视频片段/视频/EP01/GROUP_01.mp4", "old-video");

  assert.throws(
    () =>
      saveArtifact(
        {
          projectRoot: root,
          outputPath: OUTPUT_PATH,
          content: JSON.stringify(UPDATED_GROUPING),
          baseContent: `${JSON.stringify(INITIAL_GROUPING, null, 2)}\n`,
          actor: "user",
          confirmVideoImpact: true,
        },
        {
          now: new Date("2026-07-20T12:34:56.000Z"),
          groupingMutationHook({ step }) {
            if (step === "write-confirmation") {
              throw new Error("simulated grouping persistence failure");
            }
          },
        },
      ),
    /simulated grouping persistence failure/,
  );

  assert.deepEqual(readJson(root, OUTPUT_PATH), INITIAL_GROUPING);
  assert.deepEqual(readJson(root, confirmationPath), originalConfirmation);
  assert.deepEqual(readJson(root, "视频片段/视频提示词/EP01 视频提示词.json"), {
    第一组: { prompt: "old" },
  });
  assert.equal(
    readFileSync(path.join(root, "视频片段/视频/EP01/GROUP_01.mp4"), "utf8"),
    "old-video",
  );
  assert.equal(
    existsSync(path.join(root, "视频片段/视频/history/EP01_GROUP1_v1.mp4")),
    false,
  );
  assert.equal(
    existsSync(
      path.join(
        root,
        ".shotfun/artifact-history/storyboard-grouping-plan/EP01/20260720-123456",
        "grouping",
        "EP01 视频分组方案.json",
      ),
    ),
    false,
  );
});

test("redraw moveShots uses the same saver and preserves storyboard order", () => {
  const root = createProject("redraw");
  const sourceStoryboard = storyboard();
  sourceStoryboard.scenes[1].duration = "4秒";
  writeJson(root, "目标分镜/storyboard-EP01.json", sourceStoryboard);
  writeJson(root, OUTPUT_PATH, INITIAL_GROUPING);

  const result = saveArtifact({
    projectRoot: root,
    outputPath: OUTPUT_PATH,
    operation: {
      type: "moveShots",
      shotIds: ["EP01_SC02"],
      fromGroup: "第一组",
      toGroup: "第二组",
    },
  });

  assert.equal(result.workflow, "redraw");
  const saved = readJson(root, OUTPUT_PATH);
  assert.deepEqual(saved.第一组.group, ["EP01_SC01"]);
  assert.deepEqual(saved.第二组.group, ["EP01_SC02", "EP01_SC03"]);
  assert.match(saved.第一组.reason, /总时长为 4 秒/);
  assert.match(saved.第二组.reason, /总时长为 8 秒/);
  assert.deepEqual(
    readJson(root, ".shotfun/redraw/runs/scene_groups/video_group_part01.json"),
    saved,
  );
});

test("drama storyboard edits use the strict contract, backup, and trace without regeneration", () => {
  const root = createProject("drama-gen");
  const outputPath = "分镜/storyboard-EP01.json";
  const initial = canonicalStoryboard();
  writeJson(root, outputPath, initial);
  const updated = structuredClone(initial);
  updated.chapters[0].scenes[0].spatial_anchor =
    "角色位于画面左侧中景层，面向画面右侧，背后紧贴石门。";

  const result = saveArtifact(
    {
      projectRoot: root,
      outputPath,
      content: JSON.stringify(updated),
      baseSha256: sha256(`${JSON.stringify(initial, null, 2)}\n`),
      actor: "agent",
    },
    { now: new Date("2026-07-21T09:08:07.000Z") },
  );

  assert.equal(result.status, "saved");
  assert.equal(result.artifactKind, "storyboard");
  assert.equal(result.workflow, "drama-gen");
  assert.equal(result.sceneCount, 3);
  assert.deepEqual(readJson(root, outputPath), updated);
  assert.match(result.tracePath, /artifact_writes/);
  assert.equal(existsSync(path.join(root, result.tracePath)), true);
  assert.equal(
    result.archivedPaths.some((item) =>
      item.endsWith("/storyboard/storyboard-EP01.json"),
    ),
    true,
  );
  assert.equal(
    readJson(root, "视频片段/分组方案/分组确认记录.json").episodes.EP01.status,
    "needs_regenerate_groups",
  );
});

test("redraw storyboard edits use the target-storyboard path and the same schema", () => {
  const root = createProject("redraw");
  const outputPath = "目标分镜/storyboard-EP01.json";
  const initial = canonicalStoryboard({ useBooleanClothing: true });
  writeJson(root, outputPath, initial);
  const updated = structuredClone(initial);
  updated.chapters[0].scenes[1].end_state_action =
    "角色收刀站稳，衣摆仍沿画面右侧惯性摆动，等待下一镜承接。";

  const result = saveArtifact({
    projectRoot: root,
    outputPath,
    content: JSON.stringify(updated),
    baseSha256: sha256(`${JSON.stringify(initial, null, 2)}\n`),
  });

  assert.equal(result.status, "saved");
  assert.equal(result.workflow, "redraw");
  assert.deepEqual(readJson(root, outputPath), updated);
  assert.equal(
    readJson(root, ".shotfun/redraw/runs/video_group_confirmation.json")
      .episodes.EP01.status,
    "needs_regenerate_groups",
  );
});

test("English redraw storyboard and grouping saves follow persisted path rules", () => {
  const root = createProject("redraw");
  writeEnglishRedrawPathContract(root);
  const storyboardPath = "target-storyboards/storyboard-EP01.json";
  const groupingPath = "video-clips/grouping-plans/EP01-grouping-plan.json";
  const promptPath = "video-clips/video-prompts/EP01-video-prompts.json";
  const videoPath = "video-clips/videos/EP01/GROUP01_12s.mp4";
  const initialStoryboard = canonicalStoryboard({ useBooleanClothing: true });
  const updatedStoryboard = structuredClone(initialStoryboard);
  updatedStoryboard.chapters[0].scenes[0].scene_description =
    "The character crosses the doorway and stops at frame right.";
  writeJson(root, storyboardPath, initialStoryboard);
  writeJson(root, groupingPath, INITIAL_GROUPING);
  writeJson(root, promptPath, { firstGroup: { prompt: "old" } });
  writeText(root, videoPath, "old-video");

  const request = {
    projectRoot: root,
    outputPath: storyboardPath,
    content: JSON.stringify(updatedStoryboard),
    baseSha256: sha256(`${JSON.stringify(initialStoryboard, null, 2)}\n`),
  };
  assert.equal(saveArtifact(request).status, "requires_confirmation");
  const savedStoryboard = saveArtifact(
    { ...request, confirmVideoImpact: true },
    { now: new Date("2026-07-23T01:02:03.000Z") },
  );
  assert.equal(savedStoryboard.status, "saved");
  assert.equal(existsSync(path.join(root, groupingPath)), false);
  assert.equal(existsSync(path.join(root, promptPath)), false);
  assert.equal(
    existsSync(
      path.join(root, "video-clips/videos/history/EP01_GROUP1_v1.mp4"),
    ),
    true,
  );
  assert.equal(
    readJson(root, "video-clips/grouping-plans/grouping-confirmation.json")
      .episodes.EP01.status,
    "needs_regenerate_groups",
  );

  writeJson(root, groupingPath, INITIAL_GROUPING);
  const moved = saveArtifact({
    projectRoot: root,
    outputPath: groupingPath,
    operation: {
      type: "moveShots",
      shotIds: ["EP01_SC02"],
      fromGroup: "第一组",
      toGroup: "第二组",
    },
  });
  assert.equal(moved.status, "saved");
  assert.deepEqual(readJson(root, groupingPath).第一组.group, ["EP01_SC01"]);
});

test("English redraw target asset definitions use persisted definition paths", () => {
  const root = createProject("redraw");
  writeEnglishRedrawPathContract(root);
  const outputPath = "target-assets/characters/character-definitions.json";
  const initial = { characters: [{ name: "Ana", description: "Reporter" }] };
  const updated = {
    characters: [{ name: "Ana", description: "Forensic investigator" }],
  };
  writeJson(root, outputPath, initial);

  const result = saveArtifact({
    projectRoot: root,
    outputPath,
    content: JSON.stringify(updated),
    baseSha256: sha256(`${JSON.stringify(initial, null, 2)}\n`),
  });

  assert.equal(result.status, "saved");
  assert.equal(result.assetKind, "character");
  assert.deepEqual(readJson(root, outputPath), updated);
});

test("redraw target asset definitions allow validated full-file safe saves", () => {
  const root = createProject("redraw");
  const outputPath = "目标资产/角色/角色定义.json";
  const initial = {
    characters: [
      {
        name: "Ana",
        sourceName: "安娜",
        sourceDescription: "原片女主角",
        description: "目标剧中的调查记者",
      },
      {
        name: "Tomás",
        sourceName: "周明",
        description: "目标剧中的律师",
      },
    ],
  };
  writeJson(root, outputPath, initial);
  const updated = structuredClone(initial);
  updated.characters[0].name = "María";
  updated.characters[0].description = "目标剧中的法医，银灰短发";
  updated.characters[1].name = "Diego";
  updated.characters.push({
    name: "Lucía",
    sourceName: "林夏",
    description: "目标剧新增的记者角色",
  });

  const result = saveArtifact(
    {
      projectRoot: root,
      outputPath,
      content: JSON.stringify(updated),
      baseSha256: sha256(`${JSON.stringify(initial, null, 2)}\n`),
      actor: "agent",
    },
    { now: new Date("2026-07-22T01:02:03.000Z") },
  );

  assert.equal(result.status, "saved");
  assert.equal(result.artifactKind, "redraw-target-asset-definition");
  assert.equal(result.assetKind, "character");
  assert.equal(result.recordCount, 3);
  assert.deepEqual(readJson(root, outputPath), updated);
  assert.equal(existsSync(path.join(root, result.tracePath)), true);
  assert.equal(
    result.archivedPaths.some((item) =>
      item.endsWith("/character/20260722T010203Z/角色定义.json"),
    ),
    true,
  );
  assert.equal(
    readJson(root, result.tracePath).operation,
    "edit-target-assets",
  );
  assert.equal(readJson(root, result.tracePath).previousRecordCount, 2);
  assert.equal(readJson(root, result.tracePath).recordCount, 3);

  const secondUpdate = structuredClone(updated);
  secondUpdate.characters[0].description = "目标剧中的法医，银灰短发，黑色风衣";
  const currentContent = readFileSync(path.join(root, outputPath), "utf8");
  const secondResult = saveArtifact(
    {
      projectRoot: root,
      outputPath,
      content: JSON.stringify(secondUpdate),
      baseContent: currentContent,
      actor: "agent",
    },
    { now: new Date("2026-07-22T01:02:03.000Z") },
  );
  assert.notEqual(secondResult.tracePath, result.tracePath);
  assert.equal(
    secondResult.archivedPaths[0].endsWith(
      "/character/20260722T010203Z-2/角色定义.json",
    ),
    true,
  );
  assert.deepEqual(readJson(root, result.archivedPaths[0]), initial);
  assert.deepEqual(readJson(root, secondResult.archivedPaths[0]), updated);
  assert.deepEqual(readJson(root, outputPath), secondUpdate);
});

test("redraw target asset definition safe saves reject malformed structures", () => {
  const root = createProject("redraw");
  const outputPath = "目标资产/场景/场景定义.json";
  const initial = {
    scenes: [
      {
        name: "Old House",
        sourceName: "老宅",
        description: "墨西哥殖民风格旧宅",
      },
    ],
  };
  writeJson(root, outputPath, initial);
  assert.throws(
    () =>
      saveArtifact({
        projectRoot: root,
        outputPath,
        content: JSON.stringify({ assets: initial.scenes }),
        baseSha256: sha256(`${JSON.stringify(initial, null, 2)}\n`),
      }),
    /scenes 必须是数组/,
  );

  const missingName = structuredClone(initial);
  delete missingName.scenes[0].name;
  assert.throws(
    () =>
      saveArtifact({
        projectRoot: root,
        outputPath,
        content: JSON.stringify(missingName),
        baseSha256: sha256(`${JSON.stringify(initial, null, 2)}\n`),
      }),
    /name 必须是非空字符串/,
  );

  const duplicateNames = {
    props: [{ name: "信件" }, { name: "信件" }],
  };
  const validation = validateRedrawTargetAssetDefinition(duplicateNames, {
    assetKind: "prop",
    listKey: "props",
    label: "道具",
  });
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((error) => error.includes("名称重复")));
});

test("storyboard schema requires only the five configured scene fields", () => {
  const payload = {
    use_default_clothing: "true",
    change_clothing_reason: "无",
    estimated_total_duration_seconds: 12,
    chapters: [
      {
        chapter_number: 1,
        chapter_title: "第1集 最小分镜",
        scenes: [
          {
            narrator_instructions: "无",
            voice_content: "无",
            characters: [],
            set: "无",
            props: [],
          },
        ],
      },
    ],
  };

  assert.equal(
    validateStoryboardArtifact(payload, { episode: "EP01" }).ok,
    true,
  );
  for (const field of [
    "narrator_instructions",
    "voice_content",
    "characters",
    "set",
    "props",
  ]) {
    const missing = structuredClone(payload);
    delete missing.chapters[0].scenes[0][field];
    const result = validateStoryboardArtifact(missing, { episode: "EP01" });
    assert.equal(result.ok, false, `${field} should remain required`);
    assert.ok(
      result.errors.some((error) => error.includes(`${field} 为必填字段`)),
    );
  }
});

test("storyboard schema validates optional fields only when present", () => {
  const payload = canonicalStoryboard();
  delete payload.chapters[0].scenes[0].video_description;
  payload.chapters[0].scenes[0].scene_type = "其他场面";
  payload.chapters[0].scenes[0].camera = { movement: "slow push" };
  payload.chapters[0].scenes[1].scene_number = "EP01_SC09";
  payload.chapters[0].chapter_number = 1.5;
  payload.estimated_total_duration_seconds = 999;
  const result = validateStoryboardArtifact(payload, { episode: "EP01" });

  assert.equal(result.ok, false);
  assert.equal(
    result.errors.some((error) =>
      error.includes("video_description 为必填字段"),
    ),
    false,
  );
  assert.ok(
    result.errors.some((error) =>
      error.includes("scene_type 必须是允许值之一"),
    ),
  );
  assert.ok(
    result.errors.some((error) => error.includes("camera 是不允许的字段")),
  );
  assert.ok(result.errors.some((error) => error.includes("必须是 EP01_SC02")));
  assert.ok(result.errors.some((error) => error.includes("必须是整数")));
  assert.ok(
    result.errors.some((error) => error.includes("必须等于镜头时长合计")),
  );
});

test("legacy-shape character edits pass schema before video impact confirmation", () => {
  const root = createProject("drama-gen");
  const outputPath = "分镜/storyboard-EP01.json";
  const initial = canonicalStoryboard();
  for (const scene of initial.chapters[0].scenes) {
    delete scene.scene_type;
    delete scene.sound_effects;
    delete scene.voice_type;
    delete scene.end_state_action;
  }
  const updated = structuredClone(initial);
  updated.chapters[0].scenes[0].characters = ["孙悟空（小猴子状态）"];
  writeJson(root, outputPath, initial);
  writeText(root, "视频片段/视频/EP01/GROUP_01.mp4", "old-video");

  const request = {
    projectRoot: root,
    outputPath,
    content: JSON.stringify(updated),
    baseSha256: sha256(`${JSON.stringify(initial, null, 2)}\n`),
  };
  const warning = saveArtifact(request);

  assert.equal(warning.status, "requires_confirmation");
  assert.deepEqual(warning.existingVideoPaths, [
    "视频片段/视频/EP01/GROUP_01.mp4",
  ]);
  assert.deepEqual(readJson(root, outputPath), initial);

  const saved = saveArtifact(
    { ...request, confirmVideoImpact: true },
    { now: new Date("2026-08-07T08:09:10.000Z") },
  );

  assert.equal(saved.status, "saved");
  assert.deepEqual(
    readJson(root, outputPath).chapters[0].scenes[0].characters,
    ["孙悟空（小猴子状态）"],
  );
});

test("storyboard edits require a base hash and confirmation before archiving downstream videos", () => {
  const root = createProject("drama-gen");
  const outputPath = "分镜/storyboard-EP01.json";
  const initial = canonicalStoryboard();
  const updated = structuredClone(initial);
  updated.chapters[0].scenes[0].scene_description = "更新后的可见动作。";
  writeJson(root, outputPath, initial);
  writeJson(root, OUTPUT_PATH, INITIAL_GROUPING);
  writeJson(root, "视频片段/视频提示词/EP01 视频提示词.json", {
    第一组: { prompt: "old" },
  });
  writeText(root, "视频片段/视频/EP01/GROUP_01.mp4", "old-video");

  assert.throws(
    () =>
      saveArtifact({
        projectRoot: root,
        outputPath,
        content: JSON.stringify(updated),
      }),
    /必须提供 baseSha256 或 baseContent/,
  );

  const request = {
    projectRoot: root,
    outputPath,
    content: JSON.stringify(updated),
    baseSha256: sha256(`${JSON.stringify(initial, null, 2)}\n`),
  };
  const warning = saveArtifact(request);
  assert.equal(warning.status, "requires_confirmation");
  assert.deepEqual(readJson(root, outputPath), initial);

  const saved = saveArtifact(
    { ...request, confirmVideoImpact: true },
    { now: new Date("2026-07-21T10:11:12.000Z") },
  );
  assert.equal(saved.status, "saved");
  assert.equal(existsSync(path.join(root, OUTPUT_PATH)), false);
  assert.equal(
    existsSync(path.join(root, "视频片段/视频提示词/EP01 视频提示词.json")),
    false,
  );
  assert.equal(
    existsSync(path.join(root, "视频片段/视频/history/EP01_GROUP1_v1.mp4")),
    true,
  );
  assert.ok(saved.invalidatedArtifacts.includes("storyboard-grouping"));
});

test("storyboard saver refuses missing, legacy, and wrong-workflow paths", () => {
  const root = createProject("drama-gen");
  const payload = canonicalStoryboard();

  assert.throws(
    () =>
      saveArtifact({
        projectRoot: root,
        outputPath: "分镜/storyboard-EP01.json",
        content: JSON.stringify(payload),
        baseSha256: sha256(""),
      }),
    /只允许修改已存在的规范文件/,
  );

  writeJson(root, "分镜/EP01.json", payload);
  assert.throws(
    () =>
      saveArtifact({
        projectRoot: root,
        outputPath: "分镜/EP01.json",
        content: JSON.stringify(payload),
        baseSha256: sha256(`${JSON.stringify(payload, null, 2)}\n`),
      }),
    /只允许写入规范路径/,
  );

  writeJson(root, "目标分镜/storyboard-EP01.json", payload);
  assert.throws(
    () =>
      saveArtifact({
        projectRoot: root,
        outputPath: "目标分镜/storyboard-EP01.json",
        content: JSON.stringify(payload),
        baseSha256: sha256(`${JSON.stringify(payload, null, 2)}\n`),
      }),
    /只允许写入规范路径/,
  );
});

test("grouping schema rejects video-prompt reference metadata", () => {
  const groupingWithReferences = structuredClone(INITIAL_GROUPING);
  groupingWithReferences.第二组.reference_asset_infos = [
    {
      kind: "character",
      name: "KENTA",
      path: "目标资产/角色/图片/KENTA.png",
      media_type: "image",
    },
  ];
  groupingWithReferences.第二组.updated_at = 1784522177217;
  const result = validateGroupingPlan(
    groupingWithReferences,
    storyboard().scenes.map((shot) => ({
      id: shot.scene_number,
      durationSeconds: shot.duration,
    })),
  );

  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) =>
      error.includes("$.第二组.reference_asset_infos 是不允许的字段"),
    ),
  );
  assert.ok(
    result.errors.some((error) =>
      error.includes("$.第二组.updated_at 是不允许的字段"),
    ),
  );
});

test("reason-only edits do not invalidate existing video artifacts", () => {
  const root = createProject("drama-gen");
  writeJson(root, "分镜/storyboard-EP01.json", storyboard());
  writeJson(root, OUTPUT_PATH, INITIAL_GROUPING);
  writeJson(root, "视频片段/视频提示词/EP01 视频提示词.json", {
    第一组: { prompt: "keep" },
  });
  writeText(root, "视频片段/视频/EP01/GROUP_01.mp4", "keep-video");
  const reasonOnly = structuredClone(INITIAL_GROUPING);
  reasonOnly.第一组.reason = "同一连续场景，节奏更紧凑，总时长 8 秒。";

  const result = saveArtifact({
    projectRoot: root,
    outputPath: OUTPUT_PATH,
    content: JSON.stringify(reasonOnly),
  });

  assert.equal(result.status, "saved");
  assert.deepEqual(result.invalidatedArtifacts, []);
  assert.equal(result.invalidationPath, null);
  assert.equal(
    existsSync(path.join(root, "视频片段/视频/EP01/GROUP_01.mp4")),
    true,
  );
  assert.equal(
    existsSync(path.join(root, "视频片段/视频提示词/EP01 视频提示词.json")),
    true,
  );
});

test("semantic validation rejects missing, out-of-order, and invalid-duration shots", () => {
  const result = validateGroupingPlan(
    {
      第一组: {
        group: ["EP01_SC02", "EP01_SC01"],
        reason: "顺序错误。",
      },
    },
    storyboard().scenes.map((shot) => ({
      id: shot.scene_number,
      durationSeconds: shot.duration,
    })),
  );

  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes("EP01_SC03 未被纳入")),
  );
  assert.ok(
    result.errors.some((error) => error.includes("顺序必须与源分镜一致")),
  );
});

test("grouping saver preserves Seedance 2.5 historical duration limits", () => {
  const root = createProject("drama-gen");
  writeJson(root, "分镜/storyboard-EP01.json", {
    scenes: [
      { scene_number: "EP01_SC01", duration: 8 },
      { scene_number: "EP01_SC02", duration: 7.5 },
    ],
  });
  const grouping = {
    第一组: {
      group: ["EP01_SC01", "EP01_SC02"],
      reason: "连续场景，总时长15.5秒。",
    },
  };

  assert.throws(
    () =>
      saveArtifact({
        projectRoot: root,
        outputPath: OUTPUT_PATH,
        content: JSON.stringify(grouping),
        videoModel: "sd2_mini_720p_discount",
      }),
    /4–15 秒范围/,
  );
  const saved = saveArtifact({
    projectRoot: root,
    outputPath: OUTPUT_PATH,
    content: JSON.stringify(grouping),
    videoModel: "sd2.5-720p",
  });
  assert.equal(saved.status, "saved");

  const cheapRoot = createProject("drama-gen");
  writeJson(cheapRoot, "分镜/storyboard-EP01.json", {
    scenes: [
      { scene_number: "EP01_SC01", duration: 8 },
      { scene_number: "EP01_SC02", duration: 7.5 },
    ],
  });
  const cheapSaved = saveArtifact({
    projectRoot: cheapRoot,
    outputPath: OUTPUT_PATH,
    content: JSON.stringify(grouping),
    videoModel: "sd2.5-720p-cheap",
  });
  assert.equal(cheapSaved.status, "saved");
});

test("grouping saver supports 30-second Wanx groups and rejects longer groups", () => {
  for (const videoModel of ["wanx-3.0", "wanx-3.0-discount-720p"]) {
    const root = createProject("drama-gen");
    const sourcePath = "分镜/storyboard-EP01.json";
    const content = JSON.stringify({
      第一组: { group: ["EP01_SC01", "EP01_SC02"], reason: "连续场景，总时长30秒。" },
    });
    writeJson(root, sourcePath, { scenes: [
      { scene_number: "EP01_SC01", duration: 15 },
      { scene_number: "EP01_SC02", duration: 15 },
    ] });
    assert.equal(saveArtifact({ projectRoot: root, outputPath: OUTPUT_PATH, content, videoModel }).status, "saved");
    writeJson(root, sourcePath, { scenes: [
      { scene_number: "EP01_SC01", duration: 15 },
      { scene_number: "EP01_SC02", duration: 16 },
    ] });
    assert.throws(() => saveArtifact({ projectRoot: root, outputPath: OUTPUT_PATH, content, videoModel }), /4–30 秒范围/);
  }
});

test("grouping saver rejects partial or unverified candidate provenance", () => {
  const root = createProject("drama-gen");
  writeJson(root, "分镜/storyboard-EP01.json", storyboard());
  const baseRequest = {
    projectRoot: root,
    outputPath: OUTPUT_PATH,
    content: JSON.stringify(INITIAL_GROUPING),
    videoModel: "sd2.5-720p",
  };
  const candidateRequestId = `storyboard-grouping-${"a".repeat(24)}`;
  const digest = "b".repeat(64);

  assert.throws(
    () => saveArtifact({ ...baseRequest, candidateRequestId }),
    /候选来源字段必须完整且格式有效/,
  );
  assert.throws(
    () =>
      saveArtifact({
        ...baseRequest,
        candidateRequestId,
        promptSha256: digest,
        taskPromptSha256: digest,
        candidateSha256: digest,
      }),
    /未通过 wrapper 候选请求校验/,
  );
});

test("grouping saver records new candidate provenance even when grouping content is unchanged", () => {
  const root = createProject("drama-gen");
  writeJson(root, "分镜/storyboard-EP01.json", storyboard());
  writeJson(root, OUTPUT_PATH, INITIAL_GROUPING);
  writeJson(root, "视频片段/分组方案/分组确认记录.json", {
    schemaVersion: 2,
    episodes: { EP01: { videoModel: "sd2.5-720p" } },
  });
  const candidateRequestId = `storyboard-grouping-${"a".repeat(24)}`;
  const promptSha256 = "b".repeat(64);
  const taskPromptSha256 = "c".repeat(64);
  const candidateSha256 = sha256(JSON.stringify(INITIAL_GROUPING));

  const saved = saveArtifact(
    {
      projectRoot: root,
      outputPath: OUTPUT_PATH,
      content: JSON.stringify(INITIAL_GROUPING),
      videoModel: "sd2.5-720p",
      candidateRequestId,
      promptSha256,
      taskPromptSha256,
      candidateSha256,
    },
    {
      verifiedGroupingCandidateRequest: {
        status: "awaiting_candidate",
        candidateRequestId,
        promptSha256,
        taskPromptSha256,
      },
    },
  );

  assert.equal(saved.status, "saved");
  assert.equal(saved.unchanged, false);
  assert.equal(
    readJson(root, saved.promptTracePath).candidateRequestId,
    candidateRequestId,
  );
  assert.equal(
    readJson(root, "视频片段/分组方案/分组确认记录.json").episodes.EP01
      .candidateRequestId,
    candidateRequestId,
  );
});

test("stale base content is rejected before saving", () => {
  const root = createProject("drama-gen");
  writeJson(root, "分镜/storyboard-EP01.json", storyboard());
  writeJson(root, OUTPUT_PATH, INITIAL_GROUPING);

  assert.throws(
    () =>
      saveArtifact({
        projectRoot: root,
        outputPath: OUTPUT_PATH,
        content: JSON.stringify(UPDATED_GROUPING),
        baseContent: "{}\n",
      }),
    /已被其他操作修改/,
  );
});

function createProject(projectType) {
  const root = mkdtempSync(path.join(os.tmpdir(), "shotfun-artifact-store-"));
  writeJson(root, ".shotfun/project_manifest.json", { projectType });
  return root;
}

function writeEnglishRedrawPathContract(root) {
  writeJson(root, ".shotfun/project_manifest.json", {
    projectType: "redraw",
    structureContract: {
      id: "redraw-project-structure/v3",
      pathLanguage: "en-US",
    },
    paths: {
      videoOutputs: "video-clips/videos",
    },
    pathRules: {
      characterDefinitionPath:
        "target-assets/characters/character-definitions.json",
      sceneDefinitionPath: "target-assets/scenes/scene-definitions.json",
      propDefinitionPath: "target-assets/props/prop-definitions.json",
      targetStoryboardPattern: "target-storyboards/storyboard-EPXX.json",
      groupingPattern: "video-clips/grouping-plans/EPXX-grouping-plan.json",
      groupingConfirmationPath:
        "video-clips/grouping-plans/grouping-confirmation.json",
      videoPromptsPattern: "video-clips/video-prompts/EPXX-video-prompts.json",
    },
  });
}

function storyboard() {
  return {
    scenes: [1, 2, 3].map((number) => ({
      scene_number: `EP01_SC0${number}`,
      duration: 4,
    })),
  };
}

function canonicalStoryboard({ useBooleanClothing = false } = {}) {
  return {
    use_default_clothing: useBooleanClothing ? true : "true",
    change_clothing_reason: "无",
    chapters: [
      {
        chapter_number: 1,
        chapter_title: "第1集 测试",
        scenes: [1, 2, 3].map((number) => ({
          scene_number: `EP01_SC0${number}`,
          scene_title: `镜头${number}`,
          scene_type: number === 1 ? "环境场面" : "动作场面",
          duration: 4,
          sound_effects: "环境声",
          narrator_instructions: "无",
          voice_type: "无",
          emotion: "平静",
          voice_content: "无",
          spatial_anchor: "角色位于画面中央的中景层，正对镜头，背靠石门。",
          scene_description: "角色完成准备、执行和收力动作。",
          end_state_action: "角色站稳并保持可由下一镜承接的姿态。",
          video_description: "中景平视，缓慢推进并轻微横移，冷色侧光。",
          characters: ["角色甲"],
          set: "石门前",
          props: [],
          ...(useBooleanClothing ? { use_new_set: false } : {}),
        })),
      },
    ],
  };
}

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function writeJson(root, relativePath, payload) {
  writeText(root, relativePath, `${JSON.stringify(payload, null, 2)}\n`);
}

function readJson(root, relativePath) {
  return JSON.parse(readFileSync(path.join(root, relativePath), "utf8"));
}

function writeText(root, relativePath, content) {
  const absolutePath = path.join(root, relativePath);
  mkdirSync(path.dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, content, "utf8");
}
