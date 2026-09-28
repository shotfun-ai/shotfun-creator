import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBalanceOutput,
  normalizeCredits,
  normalizeFrozenCredits,
  normalizeParentFrozenCredits,
} from '../../scripts/core/account-balance.js';

describe('account balance helpers', () => {
  it('normalizes common ShotFun credit balance response fields into credits', () => {
    assert.equal(normalizeCredits({ credits: '274087.38' }), 274087.38);
    assert.equal(normalizeCredits({ data: { availableCredits: 42 } }), 42);
    assert.equal(normalizeCredits({ balance: { availableBalance: '19.5' } }), 19.5);
  });

  it('prefers effective task-available credits over own account balance', () => {
    assert.equal(normalizeCredits({
      balance: '0',
      availableCredits: '0',
      parentAvailableCredits: '88.5',
      effectiveAvailableCredits: '88.5',
    }), 88.5);
  });

  it('subtracts frozen credits when only account balance and frozen amount are returned', () => {
    assert.equal(normalizeCredits({
      balance: '100',
      frozenCredits: '27.5',
    }), 72.5);
  });

  it('normalizes frozen credit fields for account diagnostics', () => {
    const balance = {
      data: {
        frozenCredits: '12.25',
        parentFrozenCredits: '8',
      },
    };

    assert.equal(normalizeFrozenCredits(balance), 12.25);
    assert.equal(normalizeParentFrozenCredits(balance), 8);
  });

  it('marks ShotFun OpenAPI with SHOTFUN_API_KEY as the source of truth', () => {
    assert.deepEqual(buildBalanceOutput({ credits: '12.5' }), {
      ok: true,
      source: 'shotfun-openapi',
      auth: 'SHOTFUN_API_KEY',
      endpoint: '/open-api/v1/account/balance',
      credits: 12.5,
      balance: { credits: '12.5' },
    });
  });

  it('includes frozen credit fields in account balance output when backend returns them', () => {
    assert.deepEqual(buildBalanceOutput({
      balance: '100',
      frozenCredits: '20',
      parentFrozenCredits: '5',
    }), {
      ok: true,
      source: 'shotfun-openapi',
      auth: 'SHOTFUN_API_KEY',
      endpoint: '/open-api/v1/account/balance',
      credits: 80,
      balance: {
        balance: '100',
        frozenCredits: '20',
        parentFrozenCredits: '5',
      },
      frozenCredits: 20,
      parentFrozenCredits: 5,
    });
  });
});
