#!/usr/bin/env node
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { ShotFunOpenApiError } from '../core/api-client.js';
import { takeOption, writeJson } from '../core/shotfun-service.js';
import { runAsrTranscription } from '../services/asr-transcription-service.js';

function printUsage() {
  console.log(`ShotFun ASR transcription

Usage:
  node asr-transcribe.js --audio-file <local-audio> [options]
  node asr-transcribe.js --audio-url <url> [options]
  node asr-transcribe.js --video-file <local-video> [options]
  node asr-transcribe.js --video-url <url> [options]

Options:
  --audio-url <url>       Remote audio URL for ASR. Submitted as inputParams.audioUrls[0].
  --audio-file <path>     Local audio file. Uploaded first, then submitted to ASR.
  --video-url <url>       Remote video URL for ASR. Submitted as inputParams.audioUrls[0].
  --video-file <path>     Local video file. Uploaded first, then submitted to ASR.
  --project-code <name>   ShotFun project name passed as OpenAPI projectCode. Default: default.
  --project-name <name>   Local project folder name for grouping multiple runs.
  --project-slug <slug>   Optional local project folder slug.
  --run-id <id>           Create or dry-run with a fixed run id.
  --output-dir <path>     Overrides SHOTFUN_OUTPUT_DIR for this run.
  --upload-path <path>    Optional remote upload path for local audio/video.
  --dry-run               Write manifest and planned ASR request without calling API.
`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }
  const result = await runAsrTranscription(options);
  writeJson(result);
}

export function parseArgs(args) {
  const options = {
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--audio-url') options.audioUrl = takeOption(args, i++, arg);
    else if (arg === '--audio-file') options.audioFile = takeOption(args, i++, arg);
    else if (arg === '--video-url') options.videoUrl = takeOption(args, i++, arg);
    else if (arg === '--video-file') options.videoFile = takeOption(args, i++, arg);
    else if (arg === '--project-code') options.projectCode = takeOption(args, i++, arg);
    else if (arg === '--project-name') options.projectName = takeOption(args, i++, arg);
    else if (arg === '--project-slug') options.projectSlug = takeOption(args, i++, arg);
    else if (arg === '--run-id') options.runId = takeOption(args, i++, arg);
    else if (arg === '--output-dir') options.outputDir = takeOption(args, i++, arg);
    else if (arg === '--upload-path') options.uploadPath = takeOption(args, i++, arg);
    else throw new ShotFunOpenApiError(`Unknown option: ${arg}`);
  }

  return options;
}

const isMainModule = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMainModule) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error.message, details: error.details }, null, 2));
    process.exit(1);
  });
}
