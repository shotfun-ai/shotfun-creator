import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CORE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const GROUPING_CONTRACT_RELATIVE_PATH =
  "references/artifact-contracts/storyboard-grouping-plan.v1.json";
const GROUPING_CONTRACT_PATH = path.join(
  CORE_ROOT,
  GROUPING_CONTRACT_RELATIVE_PATH,
);
const STORYBOARD_CONTRACT_RELATIVE_PATH =
  "references/artifact-contracts/storyboard.v1.json";
const STORYBOARD_CONTRACT_PATH = path.join(
  CORE_ROOT,
  STORYBOARD_CONTRACT_RELATIVE_PATH,
);
const REDRAW_TARGET_ASSET_DEFINITION_RULES = [
  [
    "characterDefinitionPath",
    { assetKind: "character", listKey: "characters", label: "角色" },
  ],
  [
    "sceneDefinitionPath",
    { assetKind: "scene", listKey: "scenes", label: "场景" },
  ],
  [
    "propDefinitionPath",
    {
      assetKind: "prop",
      listKey: "props",
      label: "道具",
      forbiddenTopLevelFields: [
        "prop_assets",
        "scope",
        "excluded_objects",
        "excludedCandidates",
      ],
    },
  ],
];
const FORBIDDEN_TARGET_ASSET_TOP_LEVEL_FIELDS = new Set([
  "schemaVersion",
  "episode",
  "projectConfig",
  "projectName",
  "source",
  "sourcePath",
  "sourceGroupingPlan",
  "visualStyle",
  "aspectRatio",
  "scriptLanguage",
  "reviewStatus",
  "summary",
  "style",
  "runId",
  "generatedAt",
  "status",
  "audit",
]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".mkv"]);

export function saveArtifact(
  request,
  {
    now = new Date(),
    groupingMutationHook,
    verifiedGroupingCandidateRequest,
  } = {},
) {
  const projectRoot = path.resolve(
    requiredText(request.projectRoot, "projectRoot"),
  );
  const outputPath = normalizeProjectPath(
    requiredText(request.outputPath, "outputPath"),
  );
  const groupingContract = readJson(GROUPING_CONTRACT_PATH);
  const workflow = resolveWorkflow(
    projectRoot,
    groupingContract,
    outputPath,
    request.workflow,
  );
  const projectPaths = resolveProjectArtifactPaths(projectRoot, workflow);
  const targetAssetDefinition =
    workflow === "redraw"
      ? redrawTargetAssetDefinitions(projectPaths).get(outputPath)
      : null;
  if (targetAssetDefinition) {
    return saveRedrawTargetAssetDefinition({
      request,
      projectRoot,
      outputPath,
      definition: targetAssetDefinition,
      now,
    });
  }
  const storyboardEpisode = episodeFromPathRule(
    outputPath,
    projectPaths.targetStoryboardPattern,
  );
  if (storyboardEpisode) {
    return saveStoryboardArtifact({
      request,
      projectRoot,
      outputPath,
      workflow,
      episode: storyboardEpisode,
      projectPaths,
      now,
    });
  }
  const episode = episodeFromPathRule(outputPath, projectPaths.groupingPattern);
  if (!episode) {
    throw new Error(
      `当前保存器只允许写入规范路径；请使用项目契约中的目标分镜、目标资产定义或视频分组方案：${outputPath}`,
    );
  }
  const contract = groupingContract;
  const binding = contract.workflowBindings[workflow];
  const storyboard = loadStoryboard(
    projectRoot,
    binding,
    episode,
    projectPaths,
    request.storyboardPath,
  );
  const outputAbsolutePath = resolveInsideProject(projectRoot, outputPath);
  const currentContent = existsSync(outputAbsolutePath)
    ? readFileSync(outputAbsolutePath, "utf8")
    : "";

  verifyBaseContent(request, currentContent);
  const currentPayload = currentContent
    ? normalizeGroupingPayload(parseJson(currentContent, outputPath))
    : null;
  const currentConfirmation = readJsonIfExists(
    resolveInsideProject(projectRoot, projectPaths.groupingConfirmationPath),
  );
  const currentGroupingVideoModel = String(
    currentConfirmation?.episodes?.[episode]?.videoModel || "",
  ).trim();
  const requestedGroupingVideoModel = String(request.videoModel || "").trim();
  const groupingVideoModel =
    requestedGroupingVideoModel ||
    currentGroupingVideoModel ||
    "非 minimax-h3-2k-cheap";
  const maxGroupDurationSeconds =
    groupingMaxDurationSecondsForModel(groupingVideoModel);
  const payload = normalizeGroupingPayload(
    resolveRequestedPayload(request, currentPayload, storyboard.shots, {
      maxGroupDurationSeconds,
    }),
  );
  const validation = validateGroupingPlan(
    payload,
    storyboard.shots,
    contract.jsonSchema,
    { maxGroupDurationSeconds },
  );
  if (!validation.ok) {
    throw new Error(
      `视频分组方案未通过保存校验：${validation.errors.join("；")}`,
    );
  }

  const candidateProvenance = validateGroupingCandidateProvenance({
    request,
    payload,
    verifiedGroupingCandidateRequest,
  });

  const canonicalContent = canonicalJson(payload);
  const requestedCandidateRequestId = candidateProvenance.candidateRequestId;
  const currentCandidateRequestId = String(
    currentConfirmation?.episodes?.[episode]?.candidateRequestId || "",
  ).trim();
  const candidateProvenanceChanged = Boolean(
    requestedCandidateRequestId &&
    requestedCandidateRequestId !== currentCandidateRequestId,
  );
  const groupingModelChanged = Boolean(
    requestedGroupingVideoModel &&
    requestedGroupingVideoModel !==
      (currentGroupingVideoModel || "非 minimax-h3-2k-cheap"),
  );
  if (
    currentPayload &&
    canonicalJson(currentPayload) === canonicalContent &&
    !groupingModelChanged &&
    !candidateProvenanceChanged
  ) {
    return {
      ok: true,
      status: "saved",
      artifactKind: contract.artifactKind,
      workflow,
      episode,
      outputPath,
      storyboardPath: storyboard.path,
      unchanged: true,
      existingVideoPaths: [],
      invalidatedArtifacts: [],
      archivedPaths: [],
    };
  }

  const groupingChanged =
    !currentPayload ||
    groupingTopology(currentPayload) !== groupingTopology(payload) ||
    groupingModelChanged;
  const existingVideoPaths = groupingChanged
    ? findEpisodeVideoPaths(projectRoot, episode, projectPaths.videoOutputs)
    : [];
  if (existingVideoPaths.length > 0 && !request.confirmVideoImpact) {
    return {
      ok: false,
      status: "requires_confirmation",
      artifactKind: contract.artifactKind,
      workflow,
      episode,
      outputPath,
      storyboardPath: storyboard.path,
      unchanged: false,
      existingVideoPaths,
      invalidatedArtifacts: groupingChanged ? contract.invalidates : [],
      archivedPaths: [],
    };
  }

  const historyDirectory = `.shotfun/artifact-history/${contract.artifactKind}/${episode}/${compactTimestamp(now)}`;
  const videoHistoryDirectory = normalizeProjectPath(
    `${projectPaths.videoOutputs}/history`,
  );
  const archivedPaths = [];
  const transaction = createProjectFileTransaction({
    projectRoot,
    mutationHook: groupingMutationHook,
  });
  try {
    if (currentContent) {
      const backupPath = `${historyDirectory}/grouping/${path.basename(outputPath)}`;
      transaction.copyProjectFile(outputPath, backupPath, "archive-grouping");
      archivedPaths.push(backupPath);
    }

    if (groupingChanged) {
      const videoPromptPath = renderPathRule(
        projectPaths.videoPromptsPattern,
        episode,
      );
      if (existsSync(resolveInsideProject(projectRoot, videoPromptPath))) {
        const archivedPromptPath = `${historyDirectory}/video-prompts/${path.basename(videoPromptPath)}`;
        transaction.moveProjectFile(
          videoPromptPath,
          archivedPromptPath,
          "archive-video-prompt",
        );
        archivedPaths.push(archivedPromptPath);
      }
      for (const videoPath of existingVideoPaths) {
        const archivedVideoPath = nextVideoHistoryPath(
          projectRoot,
          videoHistoryDirectory,
          episode,
          videoPath,
        );
        transaction.moveProjectFile(
          videoPath,
          archivedVideoPath,
          "archive-video",
        );
        archivedPaths.push(archivedVideoPath);
      }
    }

    transaction.atomicWriteText(
      outputAbsolutePath,
      canonicalContent,
      "write-grouping",
    );
    if (request.writeLegacy !== false) {
      transaction.atomicWriteJson(
        resolveInsideProject(
          projectRoot,
          interpolate(binding.groupingMirror, episode),
        ),
        payload,
        "write-grouping-mirror",
      );
    }

    const confirmationPath = projectPaths.groupingConfirmationPath;
    const confirmation = currentConfirmation || {
      schemaVersion: 2,
      episodes: {},
    };
    if (!isPlainObject(confirmation.episodes)) confirmation.episodes = {};
    confirmation.schemaVersion = Math.max(
      Number(confirmation.schemaVersion) || 1,
      2,
    );
    for (const record of Object.values(confirmation.episodes)) {
      if (isPlainObject(record) && !String(record.videoModel || "").trim()) {
        record.videoModel = "非 minimax-h3-2k-cheap";
      }
    }
    confirmation.updatedAt = now.toISOString();
    confirmation.episodes[episode] = {
      status: "needs_confirmation",
      groupingPath: outputPath,
      storyboardPath: storyboard.path,
      groupCount: Object.keys(payload).length,
      totalDurationSeconds: validation.totalDurationSeconds,
      videoModel: groupingVideoModel,
      ...(requestedCandidateRequestId
        ? {
            candidateRequestId: requestedCandidateRequestId,
            promptSha256: candidateProvenance.promptSha256,
            taskPromptSha256: candidateProvenance.taskPromptSha256,
            candidateSha256: candidateProvenance.candidateSha256,
          }
        : {}),
      updatedAt: now.toISOString(),
      writer: "shotfun-creator/scripts/cli/save-artifact.js",
    };
    transaction.atomicWriteJson(
      resolveInsideProject(projectRoot, confirmationPath),
      confirmation,
      "write-confirmation",
    );
    if (request.writeLegacy !== false) {
      transaction.atomicWriteJson(
        resolveInsideProject(
          projectRoot,
          interpolate(binding.confirmationMirror, episode),
        ),
        confirmation,
        "write-confirmation-mirror",
      );
    }

    const invalidationPath = groupingChanged
      ? `.shotfun/artifact-invalidations/${contract.artifactKind}-${episode}.json`
      : null;
    if (invalidationPath) {
      transaction.atomicWriteJson(
        resolveInsideProject(projectRoot, invalidationPath),
        {
          schemaVersion: 1,
          artifactKind: contract.artifactKind,
          episode,
          groupingPath: outputPath,
          groupingSha256: sha256(canonicalContent),
          invalidatedArtifacts: contract.invalidates,
          archivedPaths,
          invalidatedAt: now.toISOString(),
          reason: "storyboard-grouping-plan-changed",
        },
        "write-invalidation",
      );
    }

    const tracePath = `.shotfun/runs/artifact_writes/${compactTimestamp(now)}-${episode}-storyboard-grouping-plan.json`;
    transaction.atomicWriteJson(
      resolveInsideProject(projectRoot, tracePath),
      {
        schemaVersion: 1,
        artifactKind: contract.artifactKind,
        contractPath: `shotfun-creator/${GROUPING_CONTRACT_RELATIVE_PATH}`,
        outputPath,
        payloadSha256: sha256(canonicalContent),
        videoModel: groupingVideoModel,
        promptSha256: candidateProvenance.promptSha256,
        ...(candidateProvenance.candidateRequestId
          ? {
              candidateRequestId: candidateProvenance.candidateRequestId,
              taskPromptSha256: candidateProvenance.taskPromptSha256,
              candidateSha256: candidateProvenance.candidateSha256,
            }
          : {}),
        actor: request.actor || "agent",
        wroteAt: now.toISOString(),
      },
      "write-artifact-trace",
    );
    const promptTracePath = `.shotfun/runs/prompt_json_writes/${compactTimestamp(now)}-${episode}-storyboard-grouping-plan.json`;
    transaction.atomicWriteJson(
      resolveInsideProject(projectRoot, promptTracePath),
      {
        schemaVersion: 1,
        outputPath,
        videoModel: groupingVideoModel,
        promptSha256: candidateProvenance.promptSha256,
        ...(candidateProvenance.candidateRequestId
          ? {
              candidateRequestId: candidateProvenance.candidateRequestId,
              taskPromptSha256: candidateProvenance.taskPromptSha256,
              candidateSha256: candidateProvenance.candidateSha256,
            }
          : {}),
        payloadSha256: sha256(canonicalContent),
        wroteAt: now.toISOString(),
        writer: request.actor || "shotfun-creator/scripts/cli/save-artifact.js",
        note: "Safely saved storyboard grouping plan",
      },
      "write-prompt-trace",
    );

    transaction.commit();
    return {
      ok: true,
      status: "saved",
      artifactKind: contract.artifactKind,
      workflow,
      episode,
      outputPath,
      storyboardPath: storyboard.path,
      tracePath,
      invalidationPath,
      unchanged: false,
      existingVideoPaths,
      promptTracePath,
      invalidatedArtifacts: groupingChanged ? contract.invalidates : [],
      archivedPaths,
    };
  } catch (error) {
    transaction.rollback(error);
  }
}

function saveRedrawTargetAssetDefinition({
  request,
  projectRoot,
  outputPath,
  definition,
  now,
}) {
  const outputAbsolutePath = resolveInsideProject(projectRoot, outputPath);
  if (!existsSync(outputAbsolutePath)) {
    throw new Error(
      `目标资产定义安全保存只允许修改已存在的正式文件：${outputPath}`,
    );
  }
  const currentContent = readFileSync(outputAbsolutePath, "utf8");
  if (
    typeof request.baseContent !== "string" &&
    !(typeof request.baseSha256 === "string" && request.baseSha256.trim())
  ) {
    throw new Error(
      "修改目标资产定义必须提供 baseSha256 或 baseContent，防止覆盖其他操作刚写入的内容",
    );
  }
  verifyBaseContent(request, currentContent);
  const currentPayload = parseJson(currentContent, outputPath);
  const payload = resolveTargetAssetDefinitionPayload(request);
  const currentValidation = validateRedrawTargetAssetDefinition(
    currentPayload,
    definition,
  );
  if (!currentValidation.ok) {
    throw new Error(
      `当前${definition.label}定义未通过保存校验：${currentValidation.errors.join("；")}`,
    );
  }
  const validation = validateRedrawTargetAssetDefinition(payload, definition);
  if (!validation.ok) {
    throw new Error(
      `${definition.label}定义未通过保存校验：${validation.errors.join("；")}`,
    );
  }
  const canonicalContent = canonicalJson(payload);
  if (jsonEquivalent(currentPayload, payload)) {
    return {
      ok: true,
      status: "saved",
      artifactKind: "redraw-target-asset-definition",
      assetKind: definition.assetKind,
      workflow: "redraw",
      episode: "",
      outputPath,
      storyboardPath: "",
      tracePath: null,
      invalidationPath: null,
      unchanged: true,
      recordCount: validation.recordCount,
      existingVideoPaths: [],
      invalidatedArtifacts: [],
      archivedPaths: [],
    };
  }

  const timestamp = uniqueTargetAssetWriteTimestamp(
    projectRoot,
    compactTimestamp(now),
    definition.assetKind,
  );
  const historyDirectory =
    `.shotfun/artifact-history/redraw-target-asset-definition/` +
    `${definition.assetKind}/${timestamp}`;
  const backupPath = `${historyDirectory}/${path.basename(outputPath)}`;
  copyProjectFile(projectRoot, outputPath, backupPath);
  atomicWriteText(outputAbsolutePath, canonicalContent);

  const tracePath =
    `.shotfun/runs/artifact_writes/${timestamp}-` +
    `${definition.assetKind}-target-asset-definition.json`;
  atomicWriteJson(resolveInsideProject(projectRoot, tracePath), {
    schemaVersion: 1,
    artifactKind: "redraw-target-asset-definition",
    assetKind: definition.assetKind,
    operation: "edit-target-assets",
    contractPath:
      "shotfun-creator/scripts/core/artifact-store.js#redraw-target-asset-definition",
    outputPath,
    previousPayloadSha256: sha256(canonicalJson(currentPayload)),
    payloadSha256: sha256(canonicalContent),
    previousRecordCount: currentValidation.recordCount,
    recordCount: validation.recordCount,
    actor: request.actor || "agent",
    wroteAt: now.toISOString(),
  });

  return {
    ok: true,
    status: "saved",
    artifactKind: "redraw-target-asset-definition",
    assetKind: definition.assetKind,
    workflow: "redraw",
    episode: "",
    outputPath,
    storyboardPath: "",
    tracePath,
    invalidationPath: null,
    unchanged: false,
    recordCount: validation.recordCount,
    existingVideoPaths: [],
    invalidatedArtifacts: [],
    archivedPaths: [backupPath],
  };
}

function uniqueTargetAssetWriteTimestamp(projectRoot, timestamp, assetKind) {
  for (let index = 1; index < 1000; index += 1) {
    const candidate = index === 1 ? timestamp : `${timestamp}-${index}`;
    const tracePath =
      `.shotfun/runs/artifact_writes/${candidate}-` +
      `${assetKind}-target-asset-definition.json`;
    if (!existsSync(resolveInsideProject(projectRoot, tracePath))) {
      return candidate;
    }
  }
  throw new Error("无法为目标资产定义分配唯一的保存记录路径");
}

export function validateRedrawTargetAssetDefinition(payload, definition) {
  const errors = [];
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      errors: ["JSON 顶层必须是对象"],
      recordCount: 0,
    };
  }
  for (const field of FORBIDDEN_TARGET_ASSET_TOP_LEVEL_FIELDS) {
    if (field in payload) errors.push(`顶层字段 ${field} 不允许写入资产定义`);
  }
  for (const field of definition.forbiddenTopLevelFields || []) {
    if (field in payload) errors.push(`顶层字段 ${field} 不允许写入资产定义`);
  }
  const records = payload[definition.listKey];
  if (!Array.isArray(records)) {
    errors.push(`${definition.listKey} 必须是数组`);
    return { ok: false, errors, recordCount: 0 };
  }
  const names = new Set();
  records.forEach((record, index) => {
    const location = `${definition.listKey}[${index}]`;
    if (!isPlainObject(record)) {
      errors.push(`${location} 必须是对象`);
      return;
    }
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!name) {
      errors.push(`${location}.name 必须是非空字符串`);
      return;
    }
    if (record.name !== name) {
      errors.push(`${location}.name 不能包含首尾空格`);
    }
    if (names.has(name)) errors.push(`${definition.label}名称重复：${name}`);
    names.add(name);
  });
  return {
    ok: errors.length === 0,
    errors,
    recordCount: records.length,
  };
}

function resolveTargetAssetDefinitionPayload(request) {
  if (typeof request.content === "string") {
    return parseJson(request.content, "content");
  }
  if (isPlainObject(request.payload)) return request.payload;
  throw new Error(
    "修改目标资产定义必须通过 content 或 payload 提供完整的定义 JSON",
  );
}

function saveStoryboardArtifact({
  request,
  projectRoot,
  outputPath,
  workflow,
  episode,
  projectPaths,
  now,
}) {
  const contract = readJson(STORYBOARD_CONTRACT_PATH);
  const binding = contract.workflowBindings[workflow];
  if (!binding) throw new Error(`分镜保存契约不支持工作流：${workflow}`);
  const outputAbsolutePath = resolveInsideProject(projectRoot, outputPath);
  if (!existsSync(outputAbsolutePath)) {
    throw new Error(
      `分镜安全保存只允许修改已存在的规范文件：${outputPath}；缺失分镜仍须通过 ShotFun 分镜任务生成`,
    );
  }
  const currentContent = readFileSync(outputAbsolutePath, "utf8");
  if (
    typeof request.baseContent !== "string" &&
    !(typeof request.baseSha256 === "string" && request.baseSha256.trim())
  ) {
    throw new Error(
      "修改分镜必须提供 baseSha256 或 baseContent，防止覆盖其他操作刚写入的内容",
    );
  }
  verifyBaseContent(request, currentContent);
  const currentPayload = parseJson(currentContent, outputPath);
  const payload = resolveStoryboardPayload(request);
  const validation = validateStoryboardArtifact(payload, {
    episode,
    schema: contract.jsonSchema,
  });
  if (!validation.ok) {
    throw new Error(`分镜未通过保存校验：${validation.errors.join("；")}`);
  }

  const canonicalContent = canonicalJson(payload);
  if (canonicalJson(currentPayload) === canonicalContent) {
    return {
      ok: true,
      status: "saved",
      artifactKind: contract.artifactKind,
      workflow,
      episode,
      outputPath,
      storyboardPath: outputPath,
      unchanged: true,
      sceneCount: validation.sceneCount,
      totalDurationSeconds: validation.totalDurationSeconds,
      existingVideoPaths: [],
      affectedPaths: [],
      invalidatedArtifacts: [],
      archivedPaths: [],
    };
  }

  const downstreamPaths = existingProjectPaths(
    projectRoot,
    [
      renderPathRule(projectPaths.groupingPattern, episode),
      renderPathRule(projectPaths.videoPromptsPattern, episode),
      ...(binding.groupingCandidates || []),
      ...(binding.videoPromptCandidates || []),
    ].map((candidate) => interpolate(candidate, episode)),
  );
  const existingVideoPaths = findEpisodeVideoPaths(
    projectRoot,
    episode,
    projectPaths.videoOutputs,
  );
  const affectedPaths = [...downstreamPaths, ...existingVideoPaths];
  if (existingVideoPaths.length > 0 && !request.confirmVideoImpact) {
    return {
      ok: false,
      status: "requires_confirmation",
      artifactKind: contract.artifactKind,
      workflow,
      episode,
      outputPath,
      storyboardPath: outputPath,
      unchanged: false,
      sceneCount: validation.sceneCount,
      totalDurationSeconds: validation.totalDurationSeconds,
      existingVideoPaths,
      affectedPaths,
      invalidatedArtifacts: contract.invalidates,
      archivedPaths: [],
    };
  }

  const historyDirectory = `.shotfun/artifact-history/${contract.artifactKind}/${episode}/${compactTimestamp(now)}`;
  const archivedPaths = [];
  const storyboardBackupPath = `${historyDirectory}/storyboard/${path.basename(outputPath)}`;
  copyProjectFile(projectRoot, outputPath, storyboardBackupPath);
  archivedPaths.push(storyboardBackupPath);

  for (const downstreamPath of downstreamPaths) {
    const archivedPath = `${historyDirectory}/downstream/${downstreamPath}`;
    moveProjectFile(projectRoot, downstreamPath, archivedPath);
    archivedPaths.push(archivedPath);
  }
  for (const videoPath of existingVideoPaths) {
    const archivedVideoPath = nextVideoHistoryPath(
      projectRoot,
      `${projectPaths.videoOutputs}/history`,
      episode,
      videoPath,
    );
    moveProjectFile(projectRoot, videoPath, archivedVideoPath);
    archivedPaths.push(archivedVideoPath);
  }

  atomicWriteText(outputAbsolutePath, canonicalContent);
  writeStoryboardGroupingInvalidation({
    projectRoot,
    binding,
    episode,
    outputPath,
    sceneCount: validation.sceneCount,
    totalDurationSeconds: validation.totalDurationSeconds,
    groupingConfirmationPath: projectPaths.groupingConfirmationPath,
    now,
  });

  const invalidationPath = `.shotfun/artifact-invalidations/${contract.artifactKind}-${episode}.json`;
  atomicWriteJson(resolveInsideProject(projectRoot, invalidationPath), {
    schemaVersion: 1,
    artifactKind: contract.artifactKind,
    episode,
    storyboardPath: outputPath,
    storyboardSha256: sha256(canonicalContent),
    invalidatedArtifacts: contract.invalidates,
    affectedPaths,
    archivedPaths,
    invalidatedAt: now.toISOString(),
    reason: "storyboard-changed-by-safe-artifact-save",
  });

  const tracePath = `.shotfun/runs/artifact_writes/${compactTimestamp(now)}-${episode}-storyboard.json`;
  atomicWriteJson(resolveInsideProject(projectRoot, tracePath), {
    schemaVersion: 1,
    artifactKind: contract.artifactKind,
    contractPath: `shotfun-creator/${STORYBOARD_CONTRACT_RELATIVE_PATH}`,
    outputPath,
    previousPayloadSha256: sha256(canonicalJson(currentPayload)),
    payloadSha256: sha256(canonicalContent),
    actor: request.actor || "agent",
    wroteAt: now.toISOString(),
  });

  return {
    ok: true,
    status: "saved",
    artifactKind: contract.artifactKind,
    workflow,
    episode,
    outputPath,
    storyboardPath: outputPath,
    tracePath,
    invalidationPath,
    unchanged: false,
    sceneCount: validation.sceneCount,
    totalDurationSeconds: validation.totalDurationSeconds,
    existingVideoPaths,
    affectedPaths,
    invalidatedArtifacts: contract.invalidates,
    archivedPaths,
  };
}

export function validateStoryboardArtifact(
  payload,
  { episode, schema = undefined } = {},
) {
  const contractSchema =
    schema || readJson(STORYBOARD_CONTRACT_PATH).jsonSchema;
  const errors = validateSchema(payload, contractSchema, "$", []);
  const canonicalEpisode = String(episode || "").toUpperCase();
  const episodeNumber = Number.parseInt(canonicalEpisode.slice(2), 10);
  const chapter = Array.isArray(payload?.chapters) ? payload.chapters[0] : null;
  const scenes = Array.isArray(chapter?.scenes) ? chapter.scenes : [];
  if (
    Number.isInteger(episodeNumber) &&
    Number(chapter?.chapter_number) !== episodeNumber
  ) {
    errors.push(
      `$.chapters[0].chapter_number 必须与文件集数 ${episodeNumber} 一致`,
    );
  }

  const seen = new Set();
  let totalDurationSeconds = 0;
  const hasCompleteDurations =
    scenes.length > 0 &&
    scenes.every(
      (scene) =>
        typeof scene?.duration === "number" && Number.isFinite(scene.duration),
    );
  scenes.forEach((scene, index) => {
    const sceneNumber = String(scene?.scene_number || "").trim();
    const expected = `${canonicalEpisode}_SC${String(index + 1).padStart(2, "0")}`;
    if (sceneNumber && sceneNumber !== expected) {
      errors.push(
        `$.chapters[0].scenes[${index}].scene_number 必须是 ${expected}`,
      );
    }
    if (sceneNumber && seen.has(sceneNumber)) {
      errors.push(`${sceneNumber} 在同一分镜文件中重复`);
    }
    if (sceneNumber) seen.add(sceneNumber);
    if (
      typeof scene?.duration === "number" &&
      Number.isFinite(scene.duration)
    ) {
      totalDurationSeconds += scene.duration;
    }
  });
  if (
    hasCompleteDurations &&
    typeof payload?.estimated_total_duration_seconds === "number" &&
    Number.isFinite(payload.estimated_total_duration_seconds) &&
    Math.abs(payload.estimated_total_duration_seconds - totalDurationSeconds) >
      0.000001
  ) {
    errors.push(
      `$.estimated_total_duration_seconds 必须等于镜头时长合计 ${totalDurationSeconds}`,
    );
  }
  return {
    ok: errors.length === 0,
    errors,
    sceneCount: scenes.length,
    totalDurationSeconds,
  };
}

export function validateGroupingPlan(
  payload,
  shots,
  schema = undefined,
  { maxGroupDurationSeconds = 15 } = {},
) {
  const contractSchema = schema || readJson(GROUPING_CONTRACT_PATH).jsonSchema;
  const errors = validateSchema(payload, contractSchema, "$", []);
  if (errors.length > 0) {
    return { ok: false, errors, totalDurationSeconds: 0 };
  }

  const storyboardIds = shots.map((shot) => shot.id);
  const shotById = new Map(shots.map((shot) => [shot.id, shot]));
  const seen = new Set();
  const flattenedIds = [];
  let totalDurationSeconds = 0;
  for (const [groupName, group] of Object.entries(payload)) {
    let groupDuration = 0;
    for (const rawShotId of group.group) {
      const shotId = String(rawShotId).trim();
      flattenedIds.push(shotId);
      if (!shotById.has(shotId)) {
        errors.push(`${groupName} 引用了不存在的分镜 ${shotId}`);
        continue;
      }
      if (seen.has(shotId)) {
        errors.push(`${shotId} 被重复分组`);
        continue;
      }
      seen.add(shotId);
      groupDuration += shotById.get(shotId).durationSeconds;
    }
    if (groupDuration < 4 || groupDuration > maxGroupDurationSeconds) {
      errors.push(
        `${groupName} 总时长 ${formatDuration(groupDuration)} 秒，不在 4–${maxGroupDurationSeconds} 秒范围内`,
      );
    }
    totalDurationSeconds += groupDuration;
  }

  for (const shotId of storyboardIds) {
    if (!seen.has(shotId)) errors.push(`${shotId} 未被纳入任何分组`);
  }
  const knownFlattenedIds = flattenedIds.filter((shotId) =>
    shotById.has(shotId),
  );
  const storyboardOrder = new Map(
    storyboardIds.map((shotId, index) => [shotId, index]),
  );
  if (
    knownFlattenedIds.some(
      (shotId, index) =>
        index > 0 &&
        storyboardOrder.get(shotId) <
          storyboardOrder.get(knownFlattenedIds[index - 1]),
    )
  ) {
    errors.push("分组内及分组之间的分镜顺序必须与源分镜一致");
  }
  return { ok: errors.length === 0, errors, totalDurationSeconds };
}

function resolveRequestedPayload(
  request,
  currentPayload,
  shots,
  { maxGroupDurationSeconds = 15 } = {},
) {
  if (typeof request.content === "string") {
    return parseJson(request.content, "content");
  }
  if (isPlainObject(request.payload)) return request.payload;
  const operations = Array.isArray(request.operations)
    ? request.operations
    : request.operation
      ? [request.operation]
      : [];
  if (operations.length === 0) {
    throw new Error("保存请求必须提供 content、payload 或 operations");
  }
  if (!currentPayload) throw new Error("使用局部操作前必须已有视频分组方案");
  const payload = structuredClone(currentPayload);
  for (const operation of operations) {
    applyOperation(payload, operation, shots, { maxGroupDurationSeconds });
  }
  return payload;
}

function resolveStoryboardPayload(request) {
  if (typeof request.content === "string") {
    return parseJson(request.content, "content");
  }
  if (isPlainObject(request.payload)) return request.payload;
  throw new Error(
    "修改分镜必须通过 content 或 payload 提供完整的分镜 JSON；分组局部操作不能用于分镜",
  );
}

function applyOperation(
  payload,
  operation,
  shots,
  { maxGroupDurationSeconds = 15 } = {},
) {
  if (operation?.type !== "moveShots") {
    throw new Error(`不支持的分组修改操作：${operation?.type || "unknown"}`);
  }
  const shotIds = Array.isArray(operation.shotIds)
    ? operation.shotIds.map((value) => String(value).trim()).filter(Boolean)
    : [];
  if (shotIds.length === 0) throw new Error("moveShots 必须提供 shotIds");
  const targetGroup = requiredText(operation.toGroup, "toGroup");
  if (!isPlainObject(payload[targetGroup])) {
    throw new Error(`目标分组不存在：${targetGroup}`);
  }
  const sourceGroup = operation.fromGroup ? String(operation.fromGroup) : "";
  for (const shotId of shotIds) {
    const owner = Object.entries(payload).find(([, group]) =>
      group.group.includes(shotId),
    )?.[0];
    if (!owner) throw new Error(`当前分组方案中没有分镜 ${shotId}`);
    if (sourceGroup && owner !== sourceGroup) {
      throw new Error(`${shotId} 当前位于 ${owner}，不是 ${sourceGroup}`);
    }
  }
  for (const group of Object.values(payload)) {
    group.group = group.group.filter((shotId) => !shotIds.includes(shotId));
  }
  payload[targetGroup].group.push(...shotIds);
  if (operation.targetReason)
    payload[targetGroup].reason = operation.targetReason;
  if (sourceGroup && operation.sourceReason) {
    payload[sourceGroup].reason = operation.sourceReason;
  }
  const shotOrder = new Map(shots.map((shot, index) => [shot.id, index]));
  const durationByShot = new Map(
    shots.map((shot) => [shot.id, shot.durationSeconds]),
  );
  for (const [groupName, group] of Object.entries(payload)) {
    if (group.group.length === 0) {
      throw new Error(
        `${groupName} 在移动后为空；请提交完整分组方案来调整组数`,
      );
    }
    group.group.sort(
      (left, right) =>
        (shotOrder.get(left) ?? Number.MAX_SAFE_INTEGER) -
        (shotOrder.get(right) ?? Number.MAX_SAFE_INTEGER),
    );
    if (
      (groupName === targetGroup && !operation.targetReason) ||
      (groupName === sourceGroup && !operation.sourceReason)
    ) {
      const duration = group.group.reduce(
        (total, shotId) => total + (durationByShot.get(shotId) || 0),
        0,
      );
      group.reason = reasonWithUpdatedDuration(
        group.reason,
        duration,
        maxGroupDurationSeconds,
      );
    }
  }
}

function normalizeGroupingPayload(payload) {
  if (!isPlainObject(payload)) return payload;
  return Object.fromEntries(
    Object.entries(payload).map(([groupName, group]) => {
      if (!isPlainObject(group)) return [groupName, group];
      return [
        groupName,
        {
          ...group,
          ...(Array.isArray(group.group)
            ? {
                group: group.group.map((shotId) =>
                  typeof shotId === "string" ? shotId.trim() : shotId,
                ),
              }
            : {}),
          ...(typeof group.reason === "string"
            ? { reason: group.reason.trim() }
            : {}),
        },
      ];
    }),
  );
}

function groupingTopology(payload) {
  return JSON.stringify(
    Object.entries(payload).map(([groupName, group]) => [
      groupName,
      Array.isArray(group?.group) ? group.group : null,
    ]),
  );
}

function reasonWithUpdatedDuration(
  reason,
  duration,
  maxGroupDurationSeconds = 15,
) {
  const formatted = formatDuration(duration);
  const text = typeof reason === "string" ? reason.trim() : "";
  if (/总时长(?:为)?\s*\d+(?:\.\d+)?\s*秒/.test(text)) {
    return text.replace(
      /总时长(?:为)?\s*\d+(?:\.\d+)?\s*秒/,
      `总时长为 ${formatted} 秒`,
    );
  }
  return `${text}${text && !/[。.!！?？]$/.test(text) ? "。" : ""}总时长为 ${formatted} 秒（符合4~${maxGroupDurationSeconds}秒限制）。`;
}

function groupingMaxDurationSecondsForModel(videoModel) {
  const model = String(videoModel || "").trim();
  // Historical grouping records retain their original duration limits.
  return [
    "sd2.5-720p",
    "wanx-3.0",
    "wanx-3.0-discount-720p",
    "sd2.5-720p-cheap",
    "sd2.5-720p-new",
  ].includes(model)
    ? 30
    : 15;
}

function validateGroupingCandidateProvenance({
  request,
  payload,
  verifiedGroupingCandidateRequest,
}) {
  const provenance = {
    candidateRequestId: String(request.candidateRequestId || "").trim(),
    promptSha256: String(request.promptSha256 || "").trim(),
    taskPromptSha256: String(request.taskPromptSha256 || "").trim(),
    candidateSha256: String(request.candidateSha256 || "").trim(),
  };
  const shaPattern = /^[a-f0-9]{64}$/u;
  if (provenance.promptSha256 && !shaPattern.test(provenance.promptSha256)) {
    throw new Error("视频分组 promptSha256 必须是 64 位小写十六进制哈希");
  }
  const candidateFields = [
    provenance.candidateRequestId,
    provenance.taskPromptSha256,
    provenance.candidateSha256,
  ];
  if (candidateFields.every((value) => !value)) return provenance;
  if (
    !/^storyboard-grouping-[a-f0-9]{24}$/u.test(
      provenance.candidateRequestId,
    ) ||
    !shaPattern.test(provenance.promptSha256) ||
    !shaPattern.test(provenance.taskPromptSha256) ||
    !shaPattern.test(provenance.candidateSha256)
  ) {
    throw new Error(
      "视频分组候选来源字段必须完整且格式有效：candidateRequestId、promptSha256、taskPromptSha256、candidateSha256",
    );
  }
  const verified = verifiedGroupingCandidateRequest;
  if (
    verified?.status !== "awaiting_candidate" ||
    verified?.candidateRequestId !== provenance.candidateRequestId ||
    verified?.promptSha256 !== provenance.promptSha256 ||
    verified?.taskPromptSha256 !== provenance.taskPromptSha256
  ) {
    throw new Error(
      "视频分组候选来源未通过 wrapper 候选请求校验，不会写入确认记录或 trace",
    );
  }
  const expectedCandidateSha256 = sha256(JSON.stringify(payload));
  if (provenance.candidateSha256 !== expectedCandidateSha256) {
    throw new Error("视频分组候选内容与 candidateSha256 不一致");
  }
  return provenance;
}

function resolveProjectArtifactPaths(projectRoot, workflow) {
  const manifest =
    readJsonIfExists(
      path.join(projectRoot, ".shotfun/project_manifest.json"),
    ) || {};
  const paths = isPlainObject(manifest.paths) ? manifest.paths : {};
  const pathRules = isPlainObject(manifest.pathRules) ? manifest.pathRules : {};

  if (workflow === "redraw") {
    return {
      targetStoryboardPattern: projectPathValue(
        pathRules.targetStoryboardPattern,
        "目标分镜/storyboard-EPXX.json",
      ),
      groupingPattern: projectPathValue(
        pathRules.groupingPattern,
        "视频片段/分组方案/EPXX 视频分组方案.json",
      ),
      videoPromptsPattern: projectPathValue(
        pathRules.videoPromptsPattern,
        "视频片段/视频提示词/EPXX 视频提示词.json",
      ),
      groupingConfirmationPath: projectPathValue(
        pathRules.groupingConfirmationPath,
        "视频片段/分组方案/分组确认记录.json",
      ),
      videoOutputs: projectPathValue(paths.videoOutputs, "视频片段/视频"),
      characterDefinitionPath: projectPathValue(
        pathRules.characterDefinitionPath,
        "目标资产/角色/角色定义.json",
      ),
      sceneDefinitionPath: projectPathValue(
        pathRules.sceneDefinitionPath,
        "目标资产/场景/场景定义.json",
      ),
      propDefinitionPath: projectPathValue(
        pathRules.propDefinitionPath,
        "目标资产/道具/道具定义.json",
      ),
    };
  }

  const storyboardRoot = projectPathValue(paths.storyboardParts, "分镜");
  return {
    targetStoryboardPattern: `${storyboardRoot}/storyboard-EPXX.json`,
    groupingPattern: projectPathValue(
      pathRules.sceneGroupPattern,
      "视频片段/分组方案/EPXX 视频分组方案.json",
    ),
    videoPromptsPattern: projectPathValue(
      pathRules.videoGroupPromptPattern,
      "视频片段/视频提示词/EPXX 视频提示词.json",
    ),
    groupingConfirmationPath: projectPathValue(
      pathRules.videoGroupConfirmationPath || paths.videoGroupConfirmation,
      "视频片段/分组方案/分组确认记录.json",
    ),
    videoOutputs: projectPathValue(paths.generatedVideos, "视频片段/视频"),
  };
}

function redrawTargetAssetDefinitions(projectPaths) {
  return new Map(
    REDRAW_TARGET_ASSET_DEFINITION_RULES.map(([pathKey, definition]) => [
      projectPaths[pathKey],
      definition,
    ]),
  );
}

function projectPathValue(value, fallback) {
  if (typeof value !== "string" || !value.trim()) return fallback;
  return normalizeProjectPath(value);
}

function episodeFromPathRule(outputPath, pathRule) {
  const normalizedRule = normalizeProjectPath(pathRule);
  const token = /EPXX|\{episode\}/i.exec(normalizedRule);
  if (!token) return null;
  const prefix = normalizedRule.slice(0, token.index);
  const suffix = normalizedRule.slice(token.index + token[0].length);
  const match = new RegExp(
    `^${escapeRegExp(prefix)}(EP\\d+)${escapeRegExp(suffix)}$`,
    "i",
  ).exec(outputPath);
  if (!match) return null;
  const episodeNumber = Number.parseInt(match[1].slice(2), 10);
  if (!Number.isInteger(episodeNumber)) return null;
  const canonicalEpisode = `EP${String(episodeNumber).padStart(2, "0")}`;
  return match[1].toUpperCase() === canonicalEpisode ? canonicalEpisode : null;
}

function renderPathRule(pathRule, episode) {
  return normalizeProjectPath(pathRule)
    .replace(/EPXX/gi, episode)
    .replaceAll("{episode}", episode);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveWorkflow(
  projectRoot,
  contract,
  outputPath = "",
  requestedWorkflow = "",
) {
  if (requestedWorkflow) {
    if (!contract.workflowBindings[requestedWorkflow]) {
      throw new Error(`不支持的工作流：${requestedWorkflow}`);
    }
    return requestedWorkflow;
  }
  const manifest = readJsonIfExists(
    path.join(projectRoot, ".shotfun/project_manifest.json"),
  );
  const projectType = String(manifest?.projectType || "");
  for (const [workflow, binding] of Object.entries(contract.workflowBindings)) {
    if (binding.projectTypes.includes(projectType)) return workflow;
  }
  if (
    outputPath.startsWith("目标资产/") ||
    outputPath.startsWith("target-assets/") ||
    outputPath.startsWith("目标分镜/") ||
    outputPath.startsWith("target-storyboards/")
  ) {
    return "redraw";
  }
  if (existsSync(path.join(projectRoot, "目标分镜"))) return "redraw";
  if (existsSync(path.join(projectRoot, "分镜"))) return "drama-gen";
  throw new Error("无法判断项目属于 drama-gen 还是 redraw");
}

function loadStoryboard(
  projectRoot,
  binding,
  episode,
  projectPaths,
  requestedStoryboardPath = "",
) {
  const episodeNumber = episode.slice(2);
  const storyboardCandidates = [
    ...(requestedStoryboardPath
      ? [normalizeProjectPath(requestedStoryboardPath)]
      : []),
    renderPathRule(projectPaths.targetStoryboardPattern, episode),
    ...binding.storyboardCandidates,
  ];
  for (const template of new Set(storyboardCandidates)) {
    const relativePath = interpolate(template, episode, episodeNumber);
    const absolutePath = resolveInsideProject(projectRoot, relativePath);
    if (!existsSync(absolutePath)) continue;
    const records = storyboardRecords(readJson(absolutePath));
    const shots = records.map((shot, index) => {
      const id = firstText(
        shot?.scene_number,
        shot?.sceneNumber,
        shot?.shot_id,
        shot?.shotId,
        shot?.id,
        shot?.分镜编号,
      );
      const durationSeconds = numberOrNull(
        shot?.duration ??
          shot?.durationSeconds ??
          shot?.duration_seconds ??
          shot?.时长,
      );
      if (!id)
        throw new Error(`${relativePath} 第 ${index + 1} 条分镜缺少编号`);
      if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
        throw new Error(`${relativePath} 的 ${id} 缺少有效时长`);
      }
      return { id, durationSeconds };
    });
    if (shots.length === 0) throw new Error(`${relativePath} 没有可用分镜`);
    return { path: relativePath, shots };
  }
  throw new Error(`未找到 ${episode} 对应的源分镜 JSON`);
}

function storyboardRecords(value) {
  if (Array.isArray(value)) return value.flatMap(storyboardRecords);
  if (!isPlainObject(value)) return [];
  if (Array.isArray(value.scenes)) return value.scenes;
  if (Array.isArray(value.shots)) return value.shots;
  if (Array.isArray(value.chapters))
    return value.chapters.flatMap(storyboardRecords);
  return [];
}

function validateSchema(value, schema, location, errors) {
  if (schema === true || !schema || Object.keys(schema).length === 0) {
    return errors;
  }
  const allowedTypes = Array.isArray(schema.type)
    ? schema.type
    : schema.type
      ? [schema.type]
      : [];
  if (
    allowedTypes.length > 0 &&
    !allowedTypes.some((type) => schemaTypeMatches(value, type))
  ) {
    errors.push(
      `${location} 必须是${allowedTypes.map(schemaTypeLabel).join("或")}`,
    );
    return errors;
  }
  if (
    Array.isArray(schema.enum) &&
    !schema.enum.some((candidate) => Object.is(candidate, value))
  ) {
    errors.push(`${location} 必须是允许值之一：${schema.enum.join("、")}`);
  }

  if (allowedTypes.includes("object")) {
    const keys = Object.keys(value);
    if (schema.minProperties && keys.length < schema.minProperties) {
      errors.push(`${location} 至少需要 ${schema.minProperties} 个字段`);
    }
    for (const required of schema.required || []) {
      if (!(required in value))
        errors.push(`${location}.${required} 为必填字段`);
    }
    for (const key of keys) {
      const childSchema =
        schema.properties?.[key] || schema.additionalProperties;
      if (childSchema === false || childSchema === undefined) {
        errors.push(`${location}.${key} 是不允许的字段`);
      } else if (childSchema !== true) {
        validateSchema(value[key], childSchema, `${location}.${key}`, errors);
      }
    }
  } else if (allowedTypes.includes("array")) {
    if (schema.minItems && value.length < schema.minItems) {
      errors.push(`${location} 至少需要 ${schema.minItems} 项`);
    }
    if (schema.maxItems && value.length > schema.maxItems) {
      errors.push(`${location} 最多允许 ${schema.maxItems} 项`);
    }
    if (
      schema.uniqueItems &&
      new Set(value.map((item) => JSON.stringify(item))).size !== value.length
    ) {
      errors.push(`${location} 不能包含重复项`);
    }
    value.forEach((item, index) =>
      validateSchema(item, schema.items || {}, `${location}[${index}]`, errors),
    );
  } else if (allowedTypes.includes("string") && typeof value === "string") {
    if (schema.minLength && value.trim().length < schema.minLength) {
      errors.push(`${location} 不能为空`);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${location} 格式不符合 ${schema.pattern}`);
    }
  } else if (
    (allowedTypes.includes("number") || allowedTypes.includes("integer")) &&
    typeof value === "number"
  ) {
    if (!Number.isFinite(value)) {
      errors.push(`${location} 必须是有限数字`);
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${location} 不能小于 ${schema.minimum}`);
    }
    if (
      schema.exclusiveMinimum !== undefined &&
      value <= schema.exclusiveMinimum
    ) {
      errors.push(`${location} 必须大于 ${schema.exclusiveMinimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${location} 不能大于 ${schema.maximum}`);
    }
  }
  return errors;
}

function schemaTypeMatches(value, type) {
  if (type === "object") return isPlainObject(value);
  if (type === "array") return Array.isArray(value);
  if (type === "number")
    return typeof value === "number" && Number.isFinite(value);
  if (type === "integer") return Number.isInteger(value);
  if (type === "null") return value === null;
  return typeof value === type;
}

function schemaTypeLabel(type) {
  return (
    {
      object: "对象",
      array: "数组",
      string: "字符串",
      number: "数字",
      integer: "整数",
      boolean: "布尔值",
      null: "null",
    }[type] || type
  );
}

function verifyBaseContent(request, currentContent) {
  if (typeof request.baseContent === "string") {
    if (sha256(request.baseContent) !== sha256(currentContent)) {
      throw new Error("文件已被其他操作修改，请重新打开后再保存");
    }
  } else if (
    request.baseSha256 &&
    request.baseSha256 !== sha256(currentContent)
  ) {
    throw new Error("文件已被其他操作修改，请重新读取后再保存");
  }
}

function findEpisodeVideoPaths(projectRoot, episode, videoOutputsRoot) {
  const relativeDirectory = `${videoOutputsRoot}/${episode}`;
  const absoluteDirectory = resolveInsideProject(
    projectRoot,
    relativeDirectory,
  );
  if (!existsSync(absoluteDirectory)) return [];
  const result = [];
  const walk = (absolutePath, relativePath) => {
    for (const entry of readdirSync(absolutePath, { withFileTypes: true })) {
      const childAbsolutePath = path.join(absolutePath, entry.name);
      const childRelativePath = normalizeProjectPath(
        path.join(relativePath, entry.name),
      );
      if (entry.isDirectory()) walk(childAbsolutePath, childRelativePath);
      else if (VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        result.push(childRelativePath);
      }
    }
  };
  walk(absoluteDirectory, relativeDirectory);
  return result.sort();
}

function nextVideoHistoryPath(
  projectRoot,
  historyDirectory,
  episode,
  videoPath,
) {
  const extension = path.extname(videoPath);
  const sourceStem = path.basename(videoPath, extension);
  const groupNumber = /GROUP[_\s-]*0*(\d+)/i.exec(sourceStem)?.[1];
  const historyStem = groupNumber
    ? `${episode}_GROUP${Number.parseInt(groupNumber, 10)}`
    : `${episode}_${sourceStem.replace(/\s+/g, "_")}`;
  for (let version = 1; ; version += 1) {
    const candidate = `${historyDirectory}/${historyStem}_v${version}${extension}`;
    if (!existsSync(resolveInsideProject(projectRoot, candidate))) {
      return candidate;
    }
  }
}

function existingProjectPaths(projectRoot, candidates) {
  return [...new Set(candidates)].filter((candidate) =>
    existsSync(resolveInsideProject(projectRoot, candidate)),
  );
}

function writeStoryboardGroupingInvalidation({
  projectRoot,
  binding,
  episode,
  outputPath,
  sceneCount,
  totalDurationSeconds,
  groupingConfirmationPath,
  now,
}) {
  const confirmationPath = groupingConfirmationPath;
  const confirmation = readJsonIfExists(
    resolveInsideProject(projectRoot, confirmationPath),
  ) || {
    schemaVersion: 1,
    episodes: {},
  };
  if (!isPlainObject(confirmation.episodes)) confirmation.episodes = {};
  confirmation.schemaVersion = confirmation.schemaVersion || 1;
  confirmation.updatedAt = now.toISOString();
  confirmation.episodes[episode] = {
    status: "needs_regenerate_groups",
    storyboardPath: outputPath,
    sceneCount,
    totalDurationSeconds,
    updatedAt: now.toISOString(),
    writer: "shotfun-creator/scripts/cli/save-artifact.js",
    reason: "storyboard_changed_groups_are_stale",
  };
  atomicWriteJson(
    resolveInsideProject(projectRoot, confirmationPath),
    confirmation,
  );
  atomicWriteJson(
    resolveInsideProject(projectRoot, binding.confirmationMirror),
    confirmation,
  );
}

function interpolate(template, episode, episodeNumber = episode.slice(2)) {
  return template
    .replaceAll("{episode}", episode)
    .replaceAll("{episodeNumber}", episodeNumber);
}

function copyProjectFile(projectRoot, from, to) {
  const source = resolveInsideProject(projectRoot, from);
  const target = resolveInsideProject(projectRoot, to);
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
}

function moveProjectFile(projectRoot, from, to) {
  const source = resolveInsideProject(projectRoot, from);
  const target = resolveInsideProject(projectRoot, to);
  mkdirSync(path.dirname(target), { recursive: true });
  renameSync(source, target);
}

function createProjectFileTransaction({ projectRoot, mutationHook }) {
  const rollbackActions = [];

  function notify(step, filePath) {
    if (typeof mutationHook === "function") {
      mutationHook({ step, filePath: normalizeProjectPath(filePath) });
    }
  }

  function rememberMutation(step, filePath, mutate, rollback) {
    mutate();
    rollbackActions.push(rollback);
    notify(step, filePath);
  }

  return {
    copyProjectFile(from, to, step) {
      const target = resolveInsideProject(projectRoot, to);
      const targetSnapshot = snapshotFile(target);
      rememberMutation(
        step,
        to,
        () => copyProjectFile(projectRoot, from, to),
        () => restoreFileSnapshot(target, targetSnapshot),
      );
    },
    moveProjectFile(from, to, step) {
      const source = resolveInsideProject(projectRoot, from);
      const target = resolveInsideProject(projectRoot, to);
      const targetSnapshot = snapshotFile(target);
      rememberMutation(
        step,
        to,
        () => moveProjectFile(projectRoot, from, to),
        () => {
          if (!existsSync(target)) {
            throw new Error(`回滚归档时缺少文件：${to}`);
          }
          if (existsSync(source)) {
            throw new Error(`回滚归档时原路径已被占用：${from}`);
          }
          mkdirSync(path.dirname(source), { recursive: true });
          renameSync(target, source);
          restoreFileSnapshot(target, targetSnapshot);
        },
      );
    },
    atomicWriteJson(filePath, payload, step) {
      this.atomicWriteText(filePath, canonicalJson(payload), step);
    },
    atomicWriteText(filePath, content, step) {
      const snapshot = snapshotFile(filePath);
      rememberMutation(
        step,
        path.relative(projectRoot, filePath),
        () => atomicWriteText(filePath, content),
        () => restoreFileSnapshot(filePath, snapshot),
      );
    },
    commit() {
      rollbackActions.length = 0;
    },
    rollback(originalError) {
      const rollbackErrors = [];
      for (const rollback of rollbackActions.reverse()) {
        try {
          rollback();
        } catch (error) {
          rollbackErrors.push(error);
        }
      }
      if (rollbackErrors.length) {
        const rollbackMessage = rollbackErrors
          .map((error) => error?.message || String(error))
          .join("；");
        throw new Error(
          `${originalError?.message || originalError}；分组保存回滚失败：${rollbackMessage}`,
          { cause: originalError },
        );
      }
      throw originalError;
    },
  };
}

function snapshotFile(filePath) {
  return existsSync(filePath)
    ? { existed: true, content: readFileSync(filePath) }
    : { existed: false, content: null };
}

function restoreFileSnapshot(filePath, snapshot) {
  if (!snapshot.existed) {
    if (existsSync(filePath)) unlinkSync(filePath);
    return;
  }
  atomicWriteFile(filePath, snapshot.content);
}

function resolveInsideProject(projectRoot, relativePath) {
  const normalized = normalizeProjectPath(relativePath);
  const resolved = path.resolve(projectRoot, normalized);
  if (
    resolved !== projectRoot &&
    !resolved.startsWith(`${projectRoot}${path.sep}`)
  ) {
    throw new Error(`路径不在项目目录内：${relativePath}`);
  }
  return resolved;
}

function normalizeProjectPath(value) {
  const normalized = String(value || "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").includes("..")
  ) {
    throw new Error(`无效的项目相对路径：${value}`);
  }
  return normalized;
}

function parseJson(content, label) {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`${label} 不是有效 JSON：${error.message}`);
  }
}

function readJson(filePath) {
  return parseJson(readFileSync(filePath, "utf8"), filePath);
}

function readJsonIfExists(filePath) {
  return existsSync(filePath) ? readJson(filePath) : null;
}

function atomicWriteJson(filePath, payload) {
  atomicWriteText(filePath, canonicalJson(payload));
}

function atomicWriteText(filePath, content) {
  atomicWriteFile(filePath, content, "utf8");
}

function atomicWriteFile(filePath, content, encoding) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temporaryPath, content, encoding);
  try {
    renameSync(temporaryPath, filePath);
  } finally {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
  }
}

function canonicalJson(payload) {
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function jsonEquivalent(left, right) {
  return (
    JSON.stringify(sortJsonValue(left)) === JSON.stringify(sortJsonValue(right))
  );
}

function sortJsonValue(value) {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortJsonValue(value[key])]),
  );
}

function compactTimestamp(date) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function formatDuration(value) {
  return Number(value.toFixed(3)).toString();
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value))
      return String(value);
  }
  return "";
}

function numberOrNull(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const match = /-?\d+(?:\.\d+)?/.exec(String(value ?? ""));
  if (!match) return null;
  const parsed = Number.parseFloat(match[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

function requiredText(value, label) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`缺少 ${label}`);
  return text;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
