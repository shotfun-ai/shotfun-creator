import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCurrentMemberRegion } from '../../scripts/core/member-region.js';

test('standalone region defaults to CN and accepts explicit CN/EN', () => {
  assert.equal(resolveCurrentMemberRegion({ environment: {} }), 'CN');
  assert.equal(resolveCurrentMemberRegion({ environment: { SHOTFUN_REGION: ' en ' } }), 'EN');
  assert.throws(() => resolveCurrentMemberRegion({ environment: { SHOTFUN_REGION: 'US' } }), /must be CN or EN/);
});

test('host region validates auth state and does not fall back on incomplete configuration', () => {
  const environment = { SHOTFUN_AUTH_STATE_PATH: '/mock/auth.json', SHOTFUN_EXPECTED_REGION: 'EN' };
  const readAuthState = () => JSON.stringify({ userInfo: { region: 'EN' } });
  assert.equal(resolveCurrentMemberRegion({ environment, readAuthState }), 'EN');
  assert.throws(() => resolveCurrentMemberRegion({ environment: { SHOTFUN_EXPECTED_REGION: 'EN' } }), /requires/);
  assert.throws(() => resolveCurrentMemberRegion({ environment, readAuthState: () => '{' }), /Cannot read/);
  assert.throws(() => resolveCurrentMemberRegion({ environment, readAuthState: () => JSON.stringify({ userInfo: { region: 'CN' } }) }), /does not match/);
  assert.throws(() => resolveCurrentMemberRegion({ environment: { ...environment, SHOTFUN_REGION: 'CN' }, readAuthState }), /does not match/);
});
