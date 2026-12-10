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
 * Parse weapon keyword string for attack-sequence abilities.
 * e.g. "Lethal Hits, Sustained Hits 2, Devastating Wounds"
 */
export function parseWeaponAbilities(keywords) {
  const text = String(keywords || '');
  const sustainedMatch = text.match(/sustained\s*hits\s*(\d+)/i);
  const sustainedHits = sustainedMatch
    ? Math.max(0, Number(sustainedMatch[1]) || 0)
    : /sustained\s*hits/i.test(text)
      ? 1
      : 0;
  return {
    lethalHits: /lethal\s*hits/i.test(text),
    devastatingWounds: /devastating\s*wounds/i.test(text),
    sustainedHits,
    raw: text.trim(),
    labels: [
      sustainedHits > 0 ? `Sustained Hits ${sustainedHits}` : null,
      /lethal\s*hits/i.test(text) ? 'Lethal Hits' : null,
      /devastating\s*wounds/i.test(text) ? 'Devastating Wounds' : null,
    ].filter(Boolean),
  };
}

/**
 * Parse Attacks characteristic.
 * Fixed "4" → fixed. "D6" / "D3" / "2D6" / "D6+3" → random expression.
 */
export function parseAttackStatExpr(aStat) {
  const s = String(aStat ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return { kind: 'fixed', value: 1, label: '1' };
  const fixed = s.match(/^(\d+)$/);
  if (fixed) {
    return { kind: 'fixed', value: Number(fixed[1]), label: fixed[1] };
  }
  const dicePart = s.match(/^(\d*)D(\d+)([+-]\d+)?$/);
  if (dicePart) {
    const dice = dicePart[1] ? Number(dicePart[1]) : 1;
    const faces = Number(dicePart[2]);
    const mod = dicePart[3] ? Number(dicePart[3]) : 0;
    return {
      kind: 'random',
      dice,
      faces,
      mod,
      label: `${dice > 1 ? dice : ''}D${faces}${mod ? (mod > 0 ? `+${mod}` : `${mod}`) : ''}`,
    };
  }
  const n = parseStatNumber(s, 1);
  return { kind: 'fixed', value: Math.max(0, n ?? 1), label: String(n ?? 1) };
}

export function isRandomAttackStat(aStat) {
  return parseAttackStatExpr(aStat).kind === 'random';
}

/**
 * Resolve an Attacks characteristic into a concrete count.
 * Fixed "4" → 4. "D6" / "D3" / "2D6" / "D6+3" rolled once per call.
 */
export function rollAttackCharacteristic(aStat) {
  const expr = parseAttackStatExpr(aStat);
  if (expr.kind === 'fixed') return Math.max(0, expr.value);
  let total = 0;
  for (let i = 0; i < expr.dice; i++) {
    total += Math.floor(Math.random() * expr.faces) + 1;
  }
  return Math.max(0, total + expr.mod);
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

export function rollDie(faces = 6) {
  const f = Math.max(2, Math.floor(Number(faces) || 6));
  return Math.floor(Math.random() * f) + 1;
}

export function createDie(value = null, faces = 6) {
  const f = Math.max(2, Math.floor(Number(faces) || 6));
  const face = value == null ? rollDie(f) : Number(value);
  return {
    id: nextDieId(),
    value: face,
    faces: f,
    selected: false,
    removed: false,
  };
}

export function createDicePool(count, faces = 6) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const dice = [];
  for (let i = 0; i < n; i++) dice.push(createDie(null, faces));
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
    const faces = d.faces || 6;
    return { ...d, value: rollDie(faces), selected: false, faces };
  });
}

export function removeSelectedDice(dice) {
  return (dice || []).map((d) => (d.selected ? { ...d, selected: false, removed: true } : d));
}

export function removeDieById(dice, dieId) {
  return (dice || []).map((d) => (d.id === dieId ? { ...d, selected: false, removed: true } : d));
}

export function addDieToPool(dice, value = null, faces = 6) {
  return [...(dice || []), createDie(value, faces)];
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
  const expr = parseAttackStatExpr(attacksStat);
  if (expr.kind === 'fixed') return models * expr.value;
  let total = 0;
  for (let i = 0; i < models; i++) total += rollAttackCharacteristic(attacksStat);
  return total;
}

/**
 * Total attacks from a gather-stage pool.
 * One expression per firer: sum(faces) + mod × firers.
 */
export function totalFromGatherPool(dice, attackExpr, firers = 1) {
  const active = (dice || []).filter((d) => !d.removed);
  const sum = active.reduce((s, d) => s + Number(d.value || 0), 0);
  const mod = Number(attackExpr?.mod) || 0;
  const n = Math.max(1, Math.floor(Number(firers) || 1));
  return Math.max(0, sum + mod * n);
}
