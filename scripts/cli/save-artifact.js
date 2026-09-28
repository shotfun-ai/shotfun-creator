#!/usr/bin/env node
import { readFileSync } from "node:fs";

import { saveArtifact } from "../core/artifact-store.js";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  const request = args.stdin
    ? JSON.parse(await readStdin())
    : buildRequest(args);
  const result = saveArtifact(request);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

function buildRequest(args) {
  const request = {
    projectRoot: requiredArg(args, "project-root"),
    outputPath: requiredArg(args, "output-path"),
    actor: args.actor || "agent",
    confirmVideoImpact: Boolean(args["confirm-video-impact"]),
  };
  if (args["content-file"]) {
    request.content = readFileSync(args["content-file"], "utf8");
  }
  if (args["base-sha256"]) request.baseSha256 = args["base-sha256"];
  if (args["move-shots"]) {
    request.operation = {
      type: "moveShots",
      shotIds: splitList(args["move-shots"]),
      fromGroup: args["from-group"] || "",
      toGroup: requiredArg(args, "to-group"),
      sourceReason: args["source-reason"] || "",
      targetReason: args["target-reason"] || "",
    };
  }
  return request;
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) throw new Error(`未知参数：${item}`);
    const key = item.slice(2);
    if (["help", "stdin", "confirm-video-impact"].includes(key)) {
      args[key] = true;
      continue;
    }
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) throw new Error(`--${key} 缺少值`);
    args[key] = next;
    index += 1;
  }
  return args;
}

function requiredArg(args, key) {
  if (!args[key]) throw new Error(`缺少 --${key}`);
  return args[key];
}

function splitList(value) {
  return String(value)
    .split(/[，,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function readStdin() {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  if (!input.trim()) throw new Error("stdin 没有保存请求");
  return input;
}

function printHelp() {
  process.stdout.write(
    `ShotFun artifact saver\n\nUsage:\n  node save-artifact.js --project-root <project> --output-path <path> --content-file <json> [--base-sha256 <hash>]\n  node save-artifact.js --project-root <project> --output-path <path> --move-shots <ids> --from-group <group> --to-group <group>\n  node save-artifact.js --stdin\n\nAllowed output paths:\n  The canonical storyboard, Redraw target-asset definitions, or grouping plan resolved from .shotfun/project_manifest.json paths/pathRules. Legacy projects use their existing Chinese defaults.\n\nOptions:\n  --confirm-video-impact  Archive existing group videos and invalidate downstream artifacts.\n  --base-sha256 <hash>    Reject the save if the current file changed; required for storyboard and target-asset definition edits.\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
});
