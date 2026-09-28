import { ShotFunOpenApiError } from "../core/api-client.js";
import {
  createClient,
  resolveProjectCode,
  runTask,
} from "../core/shotfun-service.js";

/**
 * ShotFun 文本/聊天任务服务。
 *
 * 兼容 Tauri 精品流水线文本任务协议：
 * inputParams.userMessage 是 UTF-8 base64 文本，inputParams.type 固定为 chat。
 */
export const SERVICE_VERSION = "2026.06.22";

export async function runChatTask(options, deps = {}) {
  const normalized = normalizeChatTaskOptions(options);
  const client = normalized.dryRun ? undefined : deps.client || createClient();
  const inputParams = buildChatInputParams(normalized.content);

  const result = await (deps.runTask || runTask)({
    client,
    projectCode: normalized.projectCode,
    taskCode: normalized.taskCode,
    inputParams,
    onTaskSubmitted: options.onTaskSubmitted || deps.onTaskSubmitted,
    resumeTaskNo: options.resumeTaskNo || deps.resumeTaskNo,
    wait: normalized.wait,
    dryRun: normalized.dryRun,
    meta: {
      category: "text",
      operation: normalized.operation,
    },
  });

  return {
    ...result,
    text: result.dryRun ? "" : extractChatResponse(result),
  };
}

export function buildChatInputParams(content) {
  return {
    userMessage: Buffer.from(String(content || "").trim(), "utf8").toString(
      "base64",
    ),
    type: "chat",
  };
}

export function extractChatResponse(result = {}) {
  const candidates = [
    result.result?.content,
    result.resultPayload,
    result.task?.resultData,
    result.task?.data?.resultData,
    result.task?.result,
    result.task?.data?.result,
    result.task?.data,
    result.task,
  ];
  for (const candidate of candidates) {
    const text = normalizeChatText(candidate);
    if (text) return text;
  }
  return "";
}

export function normalizeChatText(payload) {
  if (payload == null) return "";
  if (typeof payload === "string") return payload.trim();
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const text = normalizeChatText(item);
      if (text) return text;
    }
    return payload.length ? JSON.stringify(payload) : "";
  }
  if (typeof payload === "object") {
    for (const key of [
      "response",
      "content",
      "text",
      "result",
      "output",
      "message",
      "rawResponse",
      "data",
    ]) {
      if (Object.prototype.hasOwnProperty.call(payload, key)) {
        const text = normalizeChatText(payload[key]);
        if (text) return text;
      }
    }
    return "";
  }
  return String(payload).trim();
}

function normalizeChatTaskOptions(options = {}) {
  const projectCode = resolveProjectCode(options.projectCode);
  const taskCode = String(options.taskCode || "").trim();
  const content = String(options.content || "").trim();
  if (!taskCode)
    throw new ShotFunOpenApiError("runChatTask requires taskCode.");
  if (!content) throw new ShotFunOpenApiError("runChatTask requires content.");

  return {
    projectCode,
    taskCode,
    content,
    wait: options.wait !== false,
    dryRun: Boolean(options.dryRun),
    operation: options.operation || "chat",
  };
}
