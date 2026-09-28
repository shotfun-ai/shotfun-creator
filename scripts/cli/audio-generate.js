#!/usr/bin/env node
/**
 * 音频生成 CLI：从 capability-schema 派生参数解析与 --help。
 */
import process from 'node:process';

import { parseCliArgs, printCliUsage } from '../core/schema-runtime.js';
import { formatAgentFailureOutput, formatAgentTaskOutput, writeJson } from '../core/shotfun-service.js';
import { generateAudio } from '../services/audio-generation-service.js';

const CAPABILITY = 'audio-generation';

async function main() {
  const { options, help } = parseCliArgs(CAPABILITY, process.argv.slice(2));
  if (help) {
    printCliUsage(CAPABILITY);
    return;
  }
  const result = await generateAudio(options);
  writeJson(options.agentOutput ? formatAgentTaskOutput(result) : result);
}

main().catch((error) => {
  writeJson(formatAgentFailureOutput(error, { task: true }));
  process.exitCode = 1;
});
