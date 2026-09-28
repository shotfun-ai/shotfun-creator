#!/usr/bin/env node
import process from 'node:process';

import { parseCliArgs, printCliUsage } from '../core/schema-runtime.js';
import { formatAgentFailureOutput, formatAgentTaskOutput, writeJson } from '../core/shotfun-service.js';
import { analyzeVideo } from '../services/video-analysis-service.js';

const CAPABILITY = 'video-analysis';

async function main() {
  const { options, help } = parseCliArgs(CAPABILITY, process.argv.slice(2));
  if (help) {
    printCliUsage(CAPABILITY);
    return;
  }
  const result = await analyzeVideo(options);
  writeJson(options.agentOutput ? formatAgentTaskOutput(result) : result);
}

main().catch((error) => {
  writeJson(formatAgentFailureOutput(error, { task: true }));
  process.exitCode = 1;
});
