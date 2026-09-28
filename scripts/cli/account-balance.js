#!/usr/bin/env node
import process from 'node:process';

import {
  buildBalanceOutput,
} from '../core/account-balance.js';
import {
  createClient,
  writeJson,
} from '../core/shotfun-service.js';

async function main() {
  const balance = await createClient().getBalance();
  writeJson(buildBalanceOutput(balance));
}

main().catch((error) => {
  console.error(JSON.stringify({
    ok: false,
    source: 'shotfun-openapi',
    auth: 'SHOTFUN_API_KEY',
    endpoint: '/open-api/v1/account/balance',
    error: error.message,
    details: error.details,
  }, null, 2));
  process.exit(1);
});
