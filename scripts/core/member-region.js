import { readFileSync } from 'node:fs';
import { loadRuntimeEnvironment } from './env-loader.js';

function normalizeRegion(value, name) {
  const region = String(value || '').trim().toUpperCase();
  if (region !== 'CN' && region !== 'EN') {
    throw new Error(`${name} must be CN or EN; received ${region || '(empty)'}.`);
  }
  return region;
}

export function resolveCurrentMemberRegion({ environment, readAuthState = readFileSync } = {}) {
  if (!environment) loadRuntimeEnvironment();
  const env = environment || process.env;
  const authPath = String(env.SHOTFUN_AUTH_STATE_PATH || '').trim();
  const expected = String(env.SHOTFUN_EXPECTED_REGION || '').trim();
  const configured = String(env.SHOTFUN_REGION || '').trim();

  // Host-managed sessions must still validate the authenticated account's region.
  if (authPath || expected) {
    if (!authPath || !expected) {
      throw new Error('Host authentication requires SHOTFUN_AUTH_STATE_PATH and SHOTFUN_EXPECTED_REGION.');
    }
    const expectedRegion = normalizeRegion(expected, 'SHOTFUN_EXPECTED_REGION');
    let authState;
    try {
      authState = JSON.parse(readAuthState(authPath, 'utf8'));
    } catch {
      throw new Error('Cannot read host authentication state; sign in again.');
    }
    const region = normalizeRegion(authState?.userInfo?.region, 'Authenticated account region');
    if (region !== expectedRegion || (configured && normalizeRegion(configured, 'SHOTFUN_REGION') !== region)) {
      throw new Error(`Authenticated account region ${region} does not match the configured region.`);
    }
    return region;
  }
  return configured ? normalizeRegion(configured, 'SHOTFUN_REGION') : 'CN';
}
