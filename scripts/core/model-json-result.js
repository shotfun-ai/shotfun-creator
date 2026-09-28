import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { jsonrepair } from "../vendor/jsonrepair/regular/jsonrepair.js";

export const MODEL_JSON_RECOVERY_SCHEMA_VERSION = 1;
export const DEFAULT_MODEL_JSON_MAX_BYTES = 10 * 1024 * 1024;

export class ModelJsonResultError extends Error {
  constructor(message, { code, jsonRecovery, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "ModelJsonResultError";
    this.code = code || "MODEL_JSON_RESULT_ERROR";
    this.jsonRecovery = jsonRecovery || null;
  }
}

export function parseModelJsonResult(rawText, options = {}) {
  const raw = String(rawText ?? "");
  const label = normalizeText(options.label) || "模型 JSON 结果";
  const maxBytes = positiveInteger(
    options.maxBytes,
    DEFAULT_MODEL_JSON_MAX_BYTES,
  );
  const rawBytes = Buffer.byteLength(raw, "utf8");
  const extracted = extractModelJsonCandidate(raw);
  const baseReport = {
    schemaVersion: MODEL_JSON_RECOVERY_SCHEMA_VERSION,
    operation: normalizeText(options.operation) || "model-json",
    artifactKind: normalizeText(options.artifactKind) || "generic",
    taskNo: normalizeText(options.taskNo),
    taskCode: normalizeText(options.taskCode),
    sourcePath: normalizeText(options.sourcePath),
    outputPath: normalizeText(options.outputPath),
    promptFile: normalizeText(options.promptFile),
    extraction: extracted.extraction,
    rawBytes,
    rawSha256: sha256(raw),
    candidateSha256: sha256(extracted.candidate),
    createdAt: (options.now instanceof Date
      ? options.now
      : new Date()
    ).toISOString(),
  };

  if (!extracted.candidate) {
    return failModelJsonResult({
      label,
      code: "MODEL_JSON_NOT_FOUND",
      message: `${label}未包含可识别的 JSON`,
      raw,
      candidate: extracted.candidate,
      report: {
        ...baseReport,
        status: "failed",
        risk: "high",
        repairs: [],
        autoApplicable: false,
        parseError: "JSON candidate is empty",
        validation: { ok: false, errors: ["JSON candidate is empty"] },
      },
      options,
    });
  }

  if (rawBytes > maxBytes) {
    return failModelJsonResult({
      label,
      code: "MODEL_JSON_TOO_LARGE",
      message: `${label}超过安全解析上限 ${maxBytes} bytes`,
      raw,
      candidate: extracted.candidate,
      report: {
        ...baseReport,
        status: "failed",
        risk: "high",
        repairs: [],
        autoApplicable: false,
        parseError: `Payload exceeds ${maxBytes} bytes`,
        validation: { ok: false, errors: ["payload_too_large"] },
      },
      options,
    });
  }

  let strictParseError = null;
  try {
    const parsed = JSON.parse(extracted.candidate);
    const prepared = prepareAndValidatePayload(parsed, options);
    if (!prepared.validation.ok) {
      return failModelJsonResult({
        label,
        code: "MODEL_JSON_VALIDATION_FAILED",
        message: `${label}可以解析，但未通过结构校验: ${prepared.validation.errors
          .slice(0, 4)
          .join("; ")}`,
        raw,
        candidate: extracted.candidate,
        repaired: "",
        report: {
          ...baseReport,
          status: "validation_failed",
          risk: "high",
          repairs: [],
          autoApplicable: false,
          parseError: "",
          validation: prepared.validation,
        },
        options,
      });
    }
    return {
      ok: true,
      payload: prepared.payload,
      jsonRecovery: {
        status: "strict",
        risk: "none",
        repairs: [],
        autoApplied: false,
        tracePath: "",
        extraction: extracted.extraction,
      },
    };
  } catch (error) {
    strictParseError = error;
  }

  if (options.allowRepair === false) {
    return failModelJsonResult({
      label,
      code: "MODEL_JSON_PARSE_FAILED",
      message: `${label}不是有效 JSON: ${errorMessage(strictParseError)}`,
      raw,
      candidate: extracted.candidate,
      report: {
        ...baseReport,
        status: "failed",
        risk: "high",
        repairs: [],
        autoApplicable: false,
        parseError: errorMessage(strictParseError),
        validation: { ok: false, errors: [] },
      },
      options,
      cause: strictParseError,
    });
  }

  let repaired;
  let repairedPayload;
  try {
    repaired = jsonrepair(extracted.candidate);
    repairedPayload = JSON.parse(repaired);
  } catch (error) {
    return failModelJsonResult({
      label,
      code: "MODEL_JSON_REPAIR_FAILED",
      message: `${label}格式损坏且无法安全修复: ${errorMessage(error)}`,
      raw,
      candidate: extracted.candidate,
      report: {
        ...baseReport,
        status: "failed",
        risk: "high",
        repairs: [],
        autoApplicable: false,
        parseError: errorMessage(strictParseError),
        repairError: errorMessage(error),
        validation: { ok: false, errors: [] },
      },
      options,
      cause: error,
    });
  }

  const classification = classifyJsonRepair(extracted.candidate, repaired);
  const prepared = prepareAndValidatePayload(repairedPayload, options);
  const report = {
    ...baseReport,
    status:
      classification.risk === "low" && prepared.validation.ok
        ? "repaired"
        : prepared.validation.ok
          ? "review_required"
          : "validation_failed",
    risk: prepared.validation.ok ? classification.risk : "high",
    repairs: classification.repairs,
    autoApplicable: classification.risk === "low" && prepared.validation.ok,
    parseError: errorMessage(strictParseError),
    repairedSha256: sha256(repaired),
    repairedPayloadSha256: sha256(canonicalJson(prepared.payload)),
    validation: prepared.validation,
    classification: classification.details,
  };

  const trace = writeModelJsonRecoveryTrace({
    projectRoot: options.projectRoot,
    raw,
    candidate: extracted.candidate,
    repaired,
    report,
  });
  const jsonRecovery = recoverySummary(report, trace.relativePath);

  if (!report.autoApplicable) {
    const reason = prepared.validation.ok
      ? "修复涉及内容 token 或非末尾结构变化，需要复核"
      : `修复候选未通过结构校验: ${prepared.validation.errors
          .slice(0, 4)
          .join("; ")}`;
    throw new ModelJsonResultError(`${label}${reason}`, {
      code: prepared.validation.ok
        ? "MODEL_JSON_REPAIR_REVIEW_REQUIRED"
        : "MODEL_JSON_VALIDATION_FAILED",
      jsonRecovery,
      cause: strictParseError,
    });
  }

  return {
    ok: true,
    payload: prepared.payload,
    jsonRecovery: {
      ...jsonRecovery,
      autoApplied: true,
    },
  };
}

export function extractModelJsonCandidate(rawText) {
  const raw = String(rawText ?? "");
  const withoutBom = raw.replace(/^\uFEFF/, "");
  const fences = Array.from(
    withoutBom.matchAll(/```(?:json)?\s*([\s\S]*?)(?:```|$)/gi),
  );
  const fenced = fences.find((match) => /[{[]/.test(match[1]));
  if (fenced) {
    return {
      candidate: trimLikelyJson(fenced[1]),
      extraction: "code_fence",
    };
  }

  const firstObject = withoutBom.indexOf("{");
  const firstArray = withoutBom.indexOf("[");
  const first =
    firstObject < 0
      ? firstArray
      : firstArray < 0
        ? firstObject
        : Math.min(firstObject, firstArray);
  if (first < 0) {
    return {
      candidate: withoutBom.trim(),
      extraction: withoutBom === raw ? "raw" : "bom_removed",
    };
  }

  const candidate = trimLikelyJson(withoutBom.slice(first));
  const exact = first === 0 && candidate === withoutBom.trim();
  return {
    candidate,
    extraction: exact
      ? withoutBom === raw
        ? "raw"
        : "bom_removed"
      : "surrounding_text",
  };
}

export function classifyJsonRepair(original, repaired) {
  const before = tokenizeJsonLike(original);
  const after = tokenizeJsonLike(repaired);
  const sameSemanticTokens = equalTokenLists(before.semantic, after.semantic);
  const beforeWithoutCommas = before.structural.filter(
    (token) => token !== ",",
  );
  const afterWithoutCommas = after.structural.filter((token) => token !== ",");
  const expectedClosers = expectedTerminalClosers(before.structural);
  const sharedStructuralPrefix = startsWithTokens(
    afterWithoutCommas,
    beforeWithoutCommas,
  );
  const addedStructuralSuffix = sharedStructuralPrefix
    ? afterWithoutCommas.slice(beforeWithoutCommas.length)
    : [];
  const safeTerminalClosers =
    sharedStructuralPrefix &&
    addedStructuralSuffix.join("") === expectedClosers.join("");
  const commaDelta =
    countToken(after.structural, ",") - countToken(before.structural, ",");
  const addedCommaSlots = multisetDifference(
    after.commaSlots,
    before.commaSlots,
  );
  const removedCommaSlots = multisetDifference(
    before.commaSlots,
    after.commaSlots,
  );
  const nonRepairStructuralTokensEqual = equalTokenLists(
    before.structural.filter((token) => ![",", "}", "]"].includes(token)),
    after.structural.filter((token) => ![",", "}", "]"].includes(token)),
  );
  const removedClosingBraces = Math.max(
    0,
    countToken(before.structural, "}") - countToken(after.structural, "}"),
  );
  const removedClosingBrackets = Math.max(
    0,
    countToken(before.structural, "]") - countToken(after.structural, "]"),
  );
  const safeStructuralRepair =
    sameSemanticTokens &&
    !before.unterminatedString &&
    nonRepairStructuralTokensEqual;
  const lowRisk =
    safeStructuralRepair &&
    (safeTerminalClosers || removedClosingBraces > 0 || removedClosingBrackets > 0);
  const repairs = [];
  if (addedCommaSlots.length) repairs.push("missing_comma");
  if (removedCommaSlots.length) repairs.push("trailing_or_redundant_comma");
  if (removedClosingBraces) repairs.push("redundant_closing_brace");
  if (removedClosingBrackets) repairs.push("redundant_closing_bracket");
  for (const closer of addedStructuralSuffix) {
    repairs.push(
      closer === "}" ? "missing_closing_brace" : "missing_closing_bracket",
    );
  }
  if (!sameSemanticTokens) repairs.push("content_token_changed");
  if (!safeTerminalClosers) repairs.push("non_terminal_structure_changed");
  if (before.unterminatedString) repairs.push("unterminated_string");
  if (!repairs.length && original !== repaired)
    repairs.push("other_syntax_change");

  return {
    risk: lowRisk ? "low" : "high",
    repairs: [...new Set(repairs)],
    details: {
      sameSemanticTokens,
      safeStructuralRepair,
      nonRepairStructuralTokensEqual,
      removedClosingBraces,
      removedClosingBrackets,
      semanticTokenCount: before.semantic.length,
      structuralTokenCountBefore: before.structural.length,
      structuralTokenCountAfter: after.structural.length,
      commaDelta,
      addedCommaCount: addedCommaSlots.length,
      removedCommaCount: removedCommaSlots.length,
      expectedTerminalClosers: expectedClosers.join(""),
      addedStructuralSuffix: addedStructuralSuffix.join(""),
      unterminatedString: before.unterminatedString,
      mismatchedClosingToken: before.mismatchedClosingToken,
    },
  };
}

export function modelJsonErrorDetails(error) {
  if (!(error instanceof ModelJsonResultError) || !error.jsonRecovery) {
    return {};
  }
  return {
    errorCode: error.code,
    jsonRecovery: error.jsonRecovery,
  };
}

export function atomicWriteJson(file, payload) {
  const absolutePath = path.resolve(file);
  mkdirSync(path.dirname(absolutePath), { recursive: true });
  const temporaryPath = path.join(
    path.dirname(absolutePath),
    `.${path.basename(absolutePath)}.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    writeFileSync(temporaryPath, canonicalJson(payload), "utf8");
    renameSync(temporaryPath, absolutePath);
  } finally {
    try {
      unlinkSync(temporaryPath);
    } catch {
      // The successful rename already removed the temporary path.
    }
  }
  return absolutePath;
}

function prepareAndValidatePayload(payload, options) {
  let prepared = payload;
  try {
    if (typeof options.normalize === "function") {
      prepared = options.normalize(payload);
    }
  } catch (error) {
    return {
      payload,
      validation: { ok: false, errors: [errorMessage(error)] },
    };
  }

  if (typeof options.validate !== "function") {
    return { payload: prepared, validation: { ok: true, errors: [] } };
  }
  try {
    const result = options.validate(prepared);
    if (result === false) {
      return {
        payload: prepared,
        validation: { ok: false, errors: ["validator returned false"] },
      };
    }
    if (Array.isArray(result)) {
      const errors = result.map(errorMessage).filter(Boolean);
      return { payload: prepared, validation: { ok: !errors.length, errors } };
    }
    if (result && typeof result === "object") {
      const errors = Array.isArray(result.errors)
        ? result.errors.map(errorMessage).filter(Boolean)
        : [];
      const ok = result.ok !== false && !errors.length;
      return { payload: prepared, validation: { ok, errors } };
    }
    return { payload: prepared, validation: { ok: true, errors: [] } };
  } catch (error) {
    return {
      payload: prepared,
      validation: { ok: false, errors: [errorMessage(error)] },
    };
  }
}

function failModelJsonResult({
  label,
  code,
  message,
  raw,
  candidate,
  repaired = "",
  report,
  options,
  cause,
}) {
  const trace = writeModelJsonRecoveryTrace({
    projectRoot: options.projectRoot,
    raw,
    candidate,
    repaired,
    report,
  });
  throw new ModelJsonResultError(message || `${label}处理失败`, {
    code,
    jsonRecovery: recoverySummary(report, trace.relativePath),
    cause,
  });
}

function writeModelJsonRecoveryTrace({
  projectRoot,
  raw,
  candidate,
  repaired,
  report,
}) {
  const root = normalizeText(projectRoot);
  if (!root) return { absolutePath: "", relativePath: "" };
  const absoluteRoot = path.resolve(root);
  const operation = safeSegment(report.operation || "model-json");
  const suffix = safeSegment(report.taskNo) || report.rawSha256.slice(0, 10);
  const stamp = compactTimestamp(new Date(report.createdAt));
  const traceDir = path.join(
    absoluteRoot,
    ".shotfun/runs/json_recovery",
    operation,
    `${stamp}-${suffix}-${report.rawSha256.slice(0, 10)}-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(traceDir, { recursive: true });
  writeFileSync(path.join(traceDir, "raw.txt"), raw, "utf8");
  writeFileSync(path.join(traceDir, "candidate.txt"), candidate, "utf8");
  if (repaired) {
    writeFileSync(
      path.join(traceDir, "repaired.json"),
      repaired.endsWith("\n") ? repaired : `${repaired}\n`,
      "utf8",
    );
  }
  const relativePath = normalizePath(path.relative(absoluteRoot, traceDir));
  const reportWithAction = {
    ...report,
    tracePath: relativePath,
    nextAction: report.autoApplicable
      ? { action: "continue_with_validated_repair" }
      : {
          action: "review_json_repair",
          scriptId: "repair-json-artifact",
          tracePath: relativePath,
          artifactKind: report.artifactKind,
          outputPath: report.outputPath,
        },
  };
  writeFileSync(
    path.join(traceDir, "report.json"),
    canonicalJson(reportWithAction),
    "utf8",
  );
  return { absolutePath: traceDir, relativePath };
}

function recoverySummary(report, tracePath) {
  return {
    status: report.status,
    risk: report.risk,
    repairs: report.repairs,
    autoApplied: false,
    tracePath,
    extraction: report.extraction,
    validation: report.validation,
    nextAction: report.autoApplicable
      ? { action: "continue_with_validated_repair" }
      : {
          action: "review_json_repair",
          scriptId: "repair-json-artifact",
          tracePath,
          artifactKind: report.artifactKind,
          outputPath: report.outputPath,
        },
  };
}

function trimLikelyJson(value) {
  const trimmed = String(value ?? "").trim();
  const firstObject = trimmed.indexOf("{");
  const firstArray = trimmed.indexOf("[");
  const first =
    firstObject < 0
      ? firstArray
      : firstArray < 0
        ? firstObject
        : Math.min(firstObject, firstArray);
  if (first < 0) return trimmed;
  const afterStart = trimmed.slice(first);
  const last = Math.max(
    afterStart.lastIndexOf("}"),
    afterStart.lastIndexOf("]"),
  );
  return last >= 0 ? afterStart.slice(0, last + 1).trim() : afterStart.trim();
}

function tokenizeJsonLike(value) {
  const text = String(value ?? "");
  const semantic = [];
  const structural = [];
  const commaSlots = [];
  const stack = [];
  let unterminatedString = false;
  let mismatchedClosingToken = false;
  let structuralWithoutCommaCount = 0;

  for (let index = 0; index < text.length; ) {
    const char = text[index];
    if (/\s/u.test(char)) {
      index += 1;
      continue;
    }
    if (char === '"') {
      const start = index;
      index += 1;
      let escaped = false;
      let closed = false;
      while (index < text.length) {
        const current = text[index];
        index += 1;
        if (escaped) {
          escaped = false;
        } else if (current === "\\") {
          escaped = true;
        } else if (current === '"') {
          closed = true;
          break;
        }
      }
      semantic.push({ type: "string", raw: text.slice(start, index) });
      if (!closed) unterminatedString = true;
      continue;
    }
    if ("{}[],:".includes(char)) {
      if (char === ",") {
        commaSlots.push(`${semantic.length}:${structuralWithoutCommaCount}`);
      } else {
        structuralWithoutCommaCount += 1;
      }
      structural.push(char);
      if (char === "{" || char === "[") {
        stack.push(char);
      } else if (char === "}" || char === "]") {
        const expected = char === "}" ? "{" : "[";
        if (stack.at(-1) === expected) stack.pop();
        else mismatchedClosingToken = true;
      }
      index += 1;
      continue;
    }
    const start = index;
    while (
      index < text.length &&
      !/\s/u.test(text[index]) &&
      !'"{}[],:'.includes(text[index])
    ) {
      index += 1;
    }
    semantic.push({ type: "bare", raw: text.slice(start, index) });
  }

  return {
    semantic,
    structural,
    commaSlots,
    stack,
    unterminatedString,
    mismatchedClosingToken,
  };
}

function expectedTerminalClosers(structuralTokens) {
  const stack = [];
  for (const token of structuralTokens) {
    if (token === "{" || token === "[") {
      stack.push(token);
    } else if (token === "}" && stack.at(-1) === "{") {
      stack.pop();
    } else if (token === "]" && stack.at(-1) === "[") {
      stack.pop();
    }
  }
  return stack.reverse().map((token) => (token === "{" ? "}" : "]"));
}

function equalTokenLists(left, right) {
  return (
    left.length === right.length &&
    left.every(
      (token, index) =>
        token.type === right[index].type && token.raw === right[index].raw,
    )
  );
}

function startsWithTokens(value, prefix) {
  return (
    value.length >= prefix.length &&
    prefix.every((token, index) => value[index] === token)
  );
}

function countToken(tokens, expected) {
  return tokens.filter((token) => token === expected).length;
}

function multisetDifference(values, subtractedValues) {
  const remaining = new Map();
  for (const value of subtractedValues) {
    remaining.set(value, (remaining.get(value) || 0) + 1);
  }
  return values.filter((value) => {
    const count = remaining.get(value) || 0;
    if (!count) return true;
    remaining.set(value, count - 1);
    return false;
  });
}

function canonicalJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function compactTimestamp(date) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

function safeSegment(value) {
  return normalizeText(value)
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
}

function sha256(value) {
  return createHash("sha256")
    .update(String(value ?? ""))
    .digest("hex");
}

function errorMessage(error) {
  return normalizeText(error?.message ?? error);
}

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizePath(value) {
  return String(value ?? "").replace(/\\/g, "/");
}

function normalizeText(value) {
  return String(value ?? "").trim();
}
