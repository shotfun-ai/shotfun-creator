const AVAILABLE_CREDIT_KEYS = [
  'effectiveAvailableCredits',
  'effectiveAvailableCredit',
  'availableTotalBalance',
  'availableTotalCredits',
  'availableCredits',
  'availableCredit',
  'availableBalance',
];

const BALANCE_CREDIT_KEYS = [
  'credits',
  'credit',
  'balance',
  'totalBalance',
];

const FROZEN_CREDIT_KEYS = [
  'frozenCredits',
  'frozenCredit',
  'frozenBalance',
  'frozenAmount',
  'frozen',
];

const PARENT_FROZEN_CREDIT_KEYS = [
  'parentFrozenCredits',
  'parentFrozenCredit',
  'parentFrozenBalance',
  'parentFrozenAmount',
];

export function normalizeCredits(balance) {
  const availableCredits = findNumericField(balance, AVAILABLE_CREDIT_KEYS, new Set());
  if (availableCredits !== null) return availableCredits;

  const balanceCredits = findNumericField(balance, BALANCE_CREDIT_KEYS, new Set());
  const frozenCredits = normalizeFrozenCredits(balance);
  if (balanceCredits !== null && frozenCredits !== null) return balanceCredits - frozenCredits;

  return balanceCredits;
}

export function normalizeFrozenCredits(balance) {
  return findNumericField(balance, FROZEN_CREDIT_KEYS, new Set());
}

export function normalizeParentFrozenCredits(balance) {
  return findNumericField(balance, PARENT_FROZEN_CREDIT_KEYS, new Set());
}

export function buildBalanceOutput(balance) {
  const frozenCredits = normalizeFrozenCredits(balance);
  const parentFrozenCredits = normalizeParentFrozenCredits(balance);
  const output = {
    ok: true,
    source: 'shotfun-openapi',
    auth: 'SHOTFUN_API_KEY',
    endpoint: '/open-api/v1/account/balance',
    credits: normalizeCredits(balance),
    balance,
  };
  if (frozenCredits !== null) output.frozenCredits = frozenCredits;
  if (parentFrozenCredits !== null) output.parentFrozenCredits = parentFrozenCredits;
  return output;
}

function findNumericField(value, keys, seen) {
  if (!value || typeof value !== 'object') return null;
  if (seen.has(value)) return null;
  seen.add(value);

  for (const key of keys) {
    const number = toFiniteNumber(value[key]);
    if (number !== null) return number;
  }

  for (const key of ['data', 'account', 'wallet', 'quota', 'balance']) {
    const nested = value[key];
    if (nested && typeof nested === 'object') {
      const number = findNumericField(nested, keys, seen);
      if (number !== null) return number;
    }
  }

  return null;
}

function toFiniteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}
