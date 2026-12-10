/**
 * 40k dice helpers — pools, modifiers, crit/fail evaluation, attack counts.
 * Unmodified 1 always fails; unmodified 6 is always a critical success on hit/wound.
 */

export function rollD6() {
  return Math.floor(Math.random() * 6) + 1;
}

export function roll2D6() {
  return rollD6() + rollD6();
}

/** Strength vs Toughness wound chart (core rules). */
export function requiredWoundRoll(strength, toughness) {
  const s = Number(strength);
  const t = Number(toughness);
  if (!Number.isFinite(s) || !Number.isFinite(t) || s <= 0 || t <= 0) return 4;
  if (s >= t * 2) return 2;
  if (s > t) return 3;
  if (s === t) return 4;
  if (s * 2 > t) return 5;
  return 6;
}

export function leadershipRoll(leadership) {
  const rolls = [rollD6(), rollD6()];
  const total = rolls[0] + rolls[1];
  const need = parseSkillValue(leadership) || Number(leadership) || 7;
  return { rolls, total, success: total >= need, need };
}

/** Parse "4+", "3+", "4" → number needed. */
export function parseSkillValue(raw) {
  const m = String(raw ?? '').match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

/** Parse S/T/AP/D numeric-ish stats. */
export function parseStatNumber(raw, fallback = null) {
  const m = String(raw ?? '').match(/-?\d+/);
  if (!m) return fallback;
  return Number(m[0]);
}

/**
 * Resolve an Attacks characteristic into a concrete count.
 * Fixed "4" → 4. "D6" / "D3" / "2D6" / "D6+3" rolled once per call.
 */
export function rollAttackCharacteristic(aStat) {
  const s = String(aStat ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return 1;
  const fixed = s.match(/^(\d+)$/);
  if (fixed) return Number(fixed[1]);

  let total = 0;
  const dicePart = s.match(/^(\d*)D(\d+)([+-]\d+)?$/);
  if (dicePart) {
    const n = dicePart[1] ? Number(dicePart[1]) : 1;
    const faces = Number(dicePart[2]);
    const mod = dicePart[3] ? Number(dicePart[3]) : 0;
    for (let i = 0; i < n; i++) {
      total += Math.floor(Math.random() * faces) + 1;
    }
    return Math.max(0, total + mod);
  }
  // Fallback: first integer in the string
  const n = parseStatNumber(s, 1);
  return Math.max(0, n ?? 1);
}

/**
 * Evaluate one D6 for hit/wound style tests.
 * Unmodified 1 always fails; unmodified 6 always critical success.
 */
export function evaluateTestDie(face, need, modifier = 0) {
  const unmodified = Number(face);
  const mod = Number(modifier) || 0;
  const target = Math.max(2, Number(need) || 4);
  if (unmodified === 1) {
    return { success: false, critical: false, modified: unmodified + mod, reason: 'unmodified-1' };
  }
  if (unmodified === 6) {
    return { success: true, critical: true, modified: unmodified + mod, reason: 'unmodified-6' };
  }
  const modified = unmodified + mod;
  const success = modified >= target;
  return { success, critical: false, modified, reason: success ? 'pass' : 'fail' };
}

/**
 * Armor / invulnerable saves — unmodified 1 always fails.
 * No auto-success on 6 (AP and modifiers apply to 6s).
 */
export function evaluateSaveDie(face, need, modifier = 0) {
  const unmodified = Number(face);
  const mod = Number(modifier) || 0;
  const target = Math.max(2, Number(need) || 4);
  if (unmodified === 1) {
    return { success: false, critical: false, modified: unmodified + mod, reason: 'unmodified-1' };
  }
  const modified = unmodified + mod;
  const success = modified >= target;
  return { success, critical: false, modified, reason: success ? 'saved' : 'failed-save' };
}

/**
 * Pick armor (with AP) vs invulnerable (AP ignored).
 * AP is negative (e.g. -1). Better = lower effective unmodified need.
 */
export function resolveSaveProfile(svRaw, apRaw, invRaw) {
  const sv = parseSkillValue(svRaw) || 4;
  const ap = parseStatNumber(apRaw, 0) || 0;
  const inv = invRaw ? parseSkillValue(invRaw) : null;
  const armorEffectiveNeed = Math.min(6, Math.max(2, sv - ap));
  if (inv != null && inv > 0 && inv < armorEffectiveNeed) {
    return {
      using: 'invuln',
      need: inv,
      modifier: 0,
      sv,
      ap,
      inv,
      armorEffectiveNeed,
      label: `Invulnerable ${inv}+ (AP ignored)`,
    };
  }
  return {
    using: 'armor',
    need: sv,
    modifier: ap,
    sv,
    ap,
    inv,
    armorEffectiveNeed,
    label: `Armor ${sv}+${ap ? ` with AP${ap}` : ''}`,
  };
}

/** Roll a Damage characteristic (1, 2, D3, D6, D6+2, …). */
export function rollDamageCharacteristic(dStat) {
  return Math.max(1, rollAttackCharacteristic(dStat || '1') || 1);
}

let dieSeq = 0;
function nextDieId() {
  dieSeq += 1;
  return `d${Date.now().toString(36)}-${dieSeq}`;
}

export function createDie(value = null) {
  const face = value == null ? rollD6() : Number(value);
  return {
    id: nextDieId(),
    value: face,
    selected: false,
    removed: false,
  };
}

export function createDicePool(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const dice = [];
  for (let i = 0; i < n; i++) dice.push(createDie());
  return dice;
}

export function annotatePool(dice, need, modifier = 0, mode = 'test') {
  const evalFn = mode === 'save' || mode === 'fnp' ? evaluateSaveDie : evaluateTestDie;
  return (dice || []).map((d) => {
    if (d.removed) {
      return { ...d, success: false, critical: false, modified: d.value, reason: 'removed' };
    }
    const ev = evalFn(d.value, need, modifier);
    return { ...d, ...ev };
  });
}

export function toggleDieSelected(dice, dieId) {
  return (dice || []).map((d) => (d.id === dieId && !d.removed ? { ...d, selected: !d.selected } : d));
}

export function selectAllDice(dice, selected = true) {
  return (dice || []).map((d) => (d.removed ? d : { ...d, selected: !!selected }));
}

export function rerollSelectedDice(dice) {
  return (dice || []).map((d) => {
    if (d.removed || !d.selected) return d;
    return { ...d, value: rollD6(), selected: false };
  });
}

export function removeSelectedDice(dice) {
  return (dice || []).map((d) => (d.selected ? { ...d, selected: false, removed: true } : d));
}

export function removeDieById(dice, dieId) {
  return (dice || []).map((d) => (d.id === dieId ? { ...d, selected: false, removed: true } : d));
}

export function addDieToPool(dice, value = null) {
  return [...(dice || []), createDie(value)];
}

export function keepSuccessfulDice(dice, need, modifier = 0, mode = 'test') {
  const annotated = annotatePool(dice, need, modifier, mode);
  return annotated
    .filter((d) => !d.removed && d.success)
    .map((d) => createDie(d.value));
}

export function keepFailedDice(dice, need, modifier = 0, mode = 'test') {
  const annotated = annotatePool(dice, need, modifier, mode);
  return annotated
    .filter((d) => !d.removed && !d.success)
    .map((d) => createDie(d.value));
}

export function countPoolResults(dice, need, modifier = 0, mode = 'test') {
  const annotated = annotatePool(dice, need, modifier, mode);
  let success = 0;
  let critical = 0;
  let fail = 0;
  let active = 0;
  for (const d of annotated) {
    if (d.removed) continue;
    active += 1;
    if (d.critical) {
      critical += 1;
      success += 1;
    } else if (d.success) {
      success += 1;
    } else {
      fail += 1;
    }
  }
  return { success, critical, fail, active, annotated };
}

/**
 * Gather attack dice for a unit firing one weapon profile.
 * modelCount × A (rolling random A per model when needed).
 */
export function gatherAttackDiceCount(attacksStat, modelCount) {
  const models = Math.max(0, Math.floor(Number(modelCount) || 0));
  if (!models) return 0;
  const aStr = String(attacksStat ?? '').trim();
  // Fixed A: multiply once
  if (/^\d+$/.test(aStr)) return models * Number(aStr);
  // Random A: roll per model
  let total = 0;
  for (let i = 0; i < models; i++) total += rollAttackCharacteristic(aStr || '1');
  return total;
}
