/**
 * Interactive 40k attack sequence — hit → wound → save (AP/invuln) → FNP → apply.
 * Damage does not spill across models within a single attack's D characteristic.
 */

import {
  annotatePool,
  countPoolResults,
  createDicePool,
  createDie,
  extraAttacksFromAbilities,
  gatherAttackDiceCount,
  parseAttackStatExpr,
  parseSkillValue,
  parseStatNumber,
  parseWeaponAbilities,
  removeDieById,
  removeSelectedDice,
  requiredWoundRoll,
  resolveAntiNeed,
  resolveDamageStat,
  resolveSaveProfile,
  rerollSelectedDice,
  rollDamageCharacteristic,
  rollD6,
  selectAllDice,
  toggleDieSelected,
  totalFromGatherPool,
} from '../dice.js';

export function createEmptyDicePanel() {
  return null;
}

function skillForWeapon(weapon, kind) {
  if (kind === 'melee') return parseSkillValue(weapon?.ws) || 4;
  return parseSkillValue(weapon?.bs) || 4;
}

function evalModeForStage(stage) {
  if (stage === 'save' || stage === 'fnp') return 'save';
  return 'test';
}

export function buildAttackContext({
  attackerPlayer,
  attackerUnit,
  targetPlayer,
  targetUnit,
  weapon,
  weaponIndex,
  weapons,
  modelCount,
  kind = 'ranged',
  deferWeaponPick = false,
  damageTargets = null,
  targetKeywords = null,
  targetModelCount = null,
  halfRange = false,
}) {
  const attacksStat = weapon?.a || '1';
  const strength = parseStatNumber(weapon?.s, 4);
  const toughness = parseStatNumber(targetUnit?.stats?.T, 4);
  const needWound = requiredWoundRoll(strength, toughness);
  const rawSv = targetUnit?.stats?.Sv || '';
  const rawInv = targetUnit?.stats?.InSv || '';
  const saveProfile = resolveSaveProfile(rawSv, weapon?.ap, rawInv);
  const fnp = parseSkillValue(targetUnit?.stats?.FNP);
  const firers = Math.max(
    1,
    Number(weapon?.firers) || Number(modelCount) || Number(weapon?.count) || 1,
  );
  const weaponAbilities = parseWeaponAbilities(weapon?.keywords);
  const keywords = Array.isArray(targetKeywords)
    ? targetKeywords
    : targetUnit?.keywords || [];
  const modelsInTarget = Math.max(
    0,
    Number(targetModelCount) ||
      damageTargets?.reduce((s, t) => {
        const rem = Math.max(0, (t.woundCapacity || 0) - (t.woundsTaken || 0));
        const wpm = Math.max(1, t.woundsPerModel || 1);
        return s + Math.ceil(rem / wpm);
      }, 0) ||
      0,
  );
  const targets =
    Array.isArray(damageTargets) && damageTargets.length
      ? damageTargets
      : [
          {
            unitId: targetUnit?.id || null,
            name: targetUnit?.name || 'Target',
            woundsPerModel:
              targetUnit?.woundsPerModel || parseStatNumber(targetUnit?.stats?.W, 1) || 1,
            woundCapacity: null,
            woundsTaken: 0,
          },
        ];
  const antiNeed = resolveAntiNeed(weaponAbilities, keywords);
  return {
    mode: 'attack',
    kind,
    attackerPlayer,
    attackerUnitId: attackerUnit?.id || weapon?.unitId || null,
    attackerName: attackerUnit?.name || weapon?.unitName || 'Attacker',
    targetPlayer,
    targetUnitId: targetUnit?.id || null,
    targetName: targetUnit?.name || 'Target',
    targetKeywords: keywords,
    targetModelCount: modelsInTarget,
    weaponIndex,
    weaponName: weapon?.displayName || weapon?.name || 'Weapon',
    weapon,
    weapons: weapons || [],
    weaponAbilities,
    attacksStat,
    modelCount: firers,
    attackCount: 0,
    strength,
    toughness,
    needHit: skillForWeapon(weapon, kind),
    needWound,
    antiNeed,
    ap: parseStatNumber(weapon?.ap, 0) || 0,
    damage: weapon?.d || '1',
    rawSv,
    rawInv,
    save: parseSkillValue(rawSv) || 4,
    invuln: parseSkillValue(rawInv),
    fnp: fnp || null,
    saveProfile,
    deferWeaponPick: !!deferWeaponPick,
    targetWoundsPerModel: targets[0]?.woundsPerModel || targetUnit?.woundsPerModel || parseStatNumber(targetUnit?.stats?.W, 1) || 1,
    damageTargets: targets,
    pendingLethalWounds: 0,
    pendingDevastating: 0,
    sustainedExtraHits: 0,
    // Player toggles for situational keywords
    halfRange: !!halfRange,
    heavyBonus: false,
    coverBonus: false,
    precisionTarget: false,
    lanceBonus: false,
  };
}

/** Build remaining model wound buckets: bodyguard models first, then leaders. */
export function buildGroupWoundBuckets(damageTargets) {
  const models = [];
  for (const t of damageTargets || []) {
    if (!t?.unitId) continue;
    const wpm = Math.max(1, Number(t.woundsPerModel) || 1);
    let remaining =
      t.woundCapacity != null
        ? Math.max(0, Number(t.woundCapacity) - (Number(t.woundsTaken) || 0))
        : wpm * 40;
    const pools = (t.composition || []).flatMap(c => Array(c.count).fill(c.wounds)).sort((a,b)=>a-b);
    if (pools.length && pools.reduce((a,b)=>a+b,0) === t.woundCapacity) {
      let taken = t.woundsTaken || 0;
      for (const capacity of pools) {
        const wounds = capacity - Math.min(capacity,taken);
        taken = Math.max(0,taken-capacity);
        if (wounds) models.push({unitId:t.unitId, name:t.name, wounds});
      }
      continue;
    }
    while (remaining > 0) {
      const w = Math.min(wpm, remaining);
      models.push({ unitId: t.unitId, name: t.name || t.unitId, wounds: w });
      remaining -= w;
    }
  }
  return models;
}

/**
 * Allocate felt damage per unsaved attack with no spill within an attack's D.
 * After bodyguard models are gone, further attacks go to leaders in damageTargets order.
 */
export function allocateDamageAcrossGroup({
  unsavedCount,
  damageStat,
  feltFlags,
  perAttack,
  damageTargets,
}) {
  const models = buildGroupWoundBuckets(damageTargets);
  const byUnit = new Map();
  const logLines = [];
  let woundsApplied = 0;
  let feltIndex = 0;

  for (let a = 0; a < unsavedCount; a++) {
    const rawD = perAttack?.[a] != null ? perAttack[a] : rollDamageCharacteristic(damageStat);
    let felt = rawD;
    if (feltFlags) {
      felt = 0;
      for (let p = 0; p < rawD; p++) {
        if (feltFlags[feltIndex++]) felt += 1;
      }
    }
    if (!models.length) {
      logLines.push(`Attack ${a + 1}: D${rawD} — no models left (excess lost).`);
      continue;
    }
    const target = models[0];
    const applied = Math.min(target.wounds, felt);
    target.wounds -= applied;
    woundsApplied += applied;
    byUnit.set(target.unitId, (byUnit.get(target.unitId) || 0) + applied);
    const lost = felt - applied;
    logLines.push(
      `Attack ${a + 1}: D${rawD}${feltFlags ? ` → ${felt} felt` : ''} → ${applied} to ${target.name}${lost ? ` (${lost} lost, no spill)` : ''}${target.wounds <= 0 ? ' — model destroyed' : ` (${target.wounds}W left)`}.`,
    );
    if (target.wounds <= 0) models.shift();
  }

  const allocations = [...byUnit.entries()].map(([unitId, wounds]) => ({
    unitId,
    woundsApplied: wounds,
    name: (damageTargets || []).find((t) => t.unitId === unitId)?.name || unitId,
  }));
  return { woundsApplied, allocations, logLines, modelsLeft: models.length };
}

export function openAttackDicePanel(context, { deferRoll = true } = {}) {
  if (deferRoll || context.deferWeaponPick || !context.weapon) {
    return refineDicePanel({
      open: true,
      mode: 'attack',
      stage: 'weapon',
      modifier: 0,
      context,
      pool: [],
      pos: { x: 24, y: 120 },
      summary: {},
      pendingDamage: 0,
      allocationLog: [],
      log: [
        `Select a weapon against ${context.targetName}. Counts are eligible weapon copies.`,
      ],
    });
  }
  return beginWeaponAttacks(context);
}

function resolveFirers(context) {
  return Math.max(
    1,
    Number(context.weapon?.firers) ||
      Number(context.weapon?.count) ||
      Number(context.modelCount) ||
      1,
  );
}

function applySituationalContext(context) {
  const firers = resolveFirers(context);
  const abilities = context.weaponAbilities || parseWeaponAbilities(context.weapon?.keywords);
  const damage = resolveDamageStat(context.weapon?.d || context.damage || '1', abilities, !!context.halfRange);
  const antiNeed = resolveAntiNeed(abilities, context.targetKeywords || []);
  let damageTargets = context.damageTargets || [];
  if (context.precisionTarget && abilities.precision && damageTargets.length > 1) {
    // Characters / leaders first when Precision is on
    const leaders = damageTargets.filter((t) => t.isLeader || t.isCharacter);
    const rest = damageTargets.filter((t) => !t.isLeader && !t.isCharacter);
    if (leaders.length) damageTargets = [...leaders, ...rest];
  } else if (!context.precisionTarget && damageTargets.length > 1) {
    // Restore bodyguard-first order (group order from open)
    damageTargets = [...damageTargets].sort((a, b) => (a.isLeader || a.isCharacter ? 1 : 0) - (b.isLeader || b.isCharacter ? 1 : 0));
  }
  return {
    ...context,
    needHit: context.snapShot?6:skillForWeapon(context.weapon,context.kind) + ((context.indirect||context.coverBonus) && context.kind==='ranged' && !abilities.ignoresCover ? 1 : 0),
    modelCount: firers,
    weaponAbilities: abilities,
    damage,
    antiNeed,
    damageTargets,
  };
}

function computeExtraAttackNotes(context, baseCount) {
  const abilities = context.weaponAbilities || parseWeaponAbilities(context.weapon?.keywords);
  const { extra, notes } = extraAttacksFromAbilities(abilities, {
    firers: resolveFirers(context),
    targetModels: context.targetModelCount || 0,
    halfRange: !!context.halfRange,
    singleTarget: true,
  });
  return { total: Math.max(0, baseCount + extra), extra, notes };
}

/** Fixed A → hit (or auto-wound for Torrent). Random A → gather first. */
function beginWeaponAttacks(context) {
  const ctx = applySituationalContext(context);
  const attackExpr = parseAttackStatExpr(ctx.attacksStat || ctx.weapon?.a || '1');
  const next = { ...ctx, attackExpr };
  if (attackExpr.kind === 'random') return startGatherStage(next);
  return startHitStage(next);
}

function startGatherStage(context) {
  const firers = resolveFirers(context);
  const attackExpr = context.attackExpr || parseAttackStatExpr(context.attacksStat || '1');
  const dicePerFirer = Math.max(1, Number(attackExpr.dice) || 1);
  const faces = Math.max(2, Number(attackExpr.faces) || 6);
  const pool = createDicePool(firers * dicePerFirer, faces);
  const attacksNow = totalFromGatherPool(pool, attackExpr, firers);
  const modLabel = attackExpr.mod
    ? attackExpr.mod > 0
      ? `+${attackExpr.mod}`
      : `${attackExpr.mod}`
    : '';
  return refineDicePanel({
    open: true,
    mode: 'attack',
    stage: 'gather',
    modifier: 0,
    context: { ...context, modelCount: firers, attackExpr, attackCount: attacksNow },
    pool,
    pos: context.pos || { x: 24, y: 120 },
    summary: {
      gathered: attacksNow,
      hits: 0,
      critHits: 0,
      wounds: 0,
      critWounds: 0,
      saved: 0,
      unsaved: 0,
      damageRaw: 0,
      damageFelt: 0,
    },
    pendingDamage: 0,
    allocationLog: [],
    log: [
      `A ${attackExpr.label}: roll ${firers * dicePerFirer}D${faces}${modLabel ? ` then apply ${modLabel} per firer` : ''} for ${firers} firer${firers === 1 ? '' : 's'} (${context.weapon?.name || context.weaponName}).`,
      `Current total attacks: ${attacksNow}. Confirm to roll that many hit dice.`,
    ],
  });
}

function startHitStage(context, attackCountOverride = null) {
  const ctx0 = applySituationalContext(context);
  const firers = resolveFirers(ctx0);
  const base =
    attackCountOverride != null
      ? Math.max(0, Number(attackCountOverride) || 0)
      : gatherAttackDiceCount(ctx0.attacksStat, firers);
  const { total: attackCount, notes: extraNotes } = computeExtraAttackNotes(ctx0, base);
  const abilities = ctx0.weaponAbilities;
  const hitMod = !ctx0.snapShot && abilities.heavy && ctx0.heavyBonus ? 1 : 0;
  const ctx = { ...ctx0, modelCount: firers, attackCount };
  const save = ctx.saveProfile;
  const abilityLine = abilities.labels?.length ? `Keywords: ${abilities.labels.join(', ')}.` : '';
  const log = [
    ...(context._gatherLog || []),
    `Gathered ${attackCount} attack dice (${firers} firer${firers === 1 ? '' : 's'} · A ${ctx.attacksStat}${extraNotes.length ? ` · ${extraNotes.join(' · ')}` : ''}).`,
  ];
  if (abilityLine) log.push(abilityLine);
  if (ctx.halfRange && (abilities.rapidFire || abilities.melta)) {
    log.push(`Half range ON${abilities.melta ? ` · Melta → D ${ctx.damage}` : ''}.`);
  }
  if (ctx.antiNeed) log.push(`Anti active: unmodified ${ctx.antiNeed}+ wounds are critical.`);

  // Torrent: auto-hit — skip straight to wound rolls
  if (abilities.torrent) {
    log.push(`Torrent: ${attackCount} attack${attackCount === 1 ? '' : 's'} auto-hit. Rolling to wound on ${ctx.needWound}+.`);
    return refineDicePanel({
      open: true,
      mode: 'attack',
      stage: 'wound',
      modifier: abilities.lance && ctx.lanceBonus ? 1 : 0,
      context: { ...ctx, pendingLethalWounds: 0, sustainedExtraHits: 0 },
      pool: createDicePool(attackCount),
      pos: context.pos || { x: 24, y: 120 },
      summary: {
        gathered: attackCount,
        hits: attackCount,
        critHits: 0,
        wounds: 0,
        critWounds: 0,
        saved: 0,
        unsaved: 0,
        damageRaw: 0,
        damageFelt: 0,
      },
      pendingDamage: 0,
      allocationLog: [],
      log: [
        ...log,
        `Wound on ${ctx.needWound}+ (S${ctx.strength} vs T${ctx.toughness}). Saves: ${save.label}${ctx.fnp ? ` · FNP ${ctx.fnp}+` : ''} · D ${ctx.damage}.`,
      ],
    });
  }

  return refineDicePanel({
    open: true,
    mode: 'attack',
    stage: 'hit',
    modifier: hitMod,
    context: ctx,
    pool: createDicePool(attackCount),
    pos: context.pos || { x: 24, y: 120 },
    summary: {
      gathered: attackCount,
      hits: 0,
      critHits: 0,
      wounds: 0,
      critWounds: 0,
      saved: 0,
      unsaved: 0,
      damageRaw: 0,
      damageFelt: 0,
    },
    pendingDamage: 0,
    allocationLog: [],
    log: [
      ...log,
      `Hit on ${ctx.needHit}+${hitMod ? ` with Heavy +${hitMod}` : ''} · Wound on ${ctx.needWound}+ (S${ctx.strength} vs T${ctx.toughness}).`,
      `Saves: ${save.label}${ctx.fnp ? ` · FNP ${ctx.fnp}+` : ''} · D ${ctx.damage}.`,
    ],
  });
}

export function openBattleShockDicePanel({ player, unit, need, count = 2 }) {
  const ldNeed = need || parseSkillValue(unit?.stats?.LD) || 7;
  const rolls = Array.from({length: count}, () => rollD6());
  const total = rolls.reduce((n,v)=>n+v,0);
  const success = total >= ldNeed;
  return refineDicePanel({
    open: true,
    mode: 'battleshock',
    stage: 'ld',
    modifier: 0,
    context: {
      player,
      unitId: unit?.id,
      unitName: unit?.name || 'Unit',
      need: ldNeed, count,
    },
    pool: rolls.map(n=>createDie(n)),
    pos: { x: 24, y: 120 },
    summary: { total, success, need: ldNeed },
    log: [
      `Battle-shock test for ${unit?.name || 'unit'}: need ${ldNeed}+ on ${count}D6${count===3?" (Synapse)":""}.`,
      `Rolled ${rolls.join('+')}=${total} → ${success ? 'PASSED' : 'FAILED'}.`,
    ],
  });
}

export function openGenericDicePanel({ count = 1, need = 4, label = 'Ad hoc roll', mode = 'generic' } = {}) {
  const resolvedMode = mode === 'advance' || mode === 'charge' ? mode : 'generic';
  return refineDicePanel({
    open: true,
    mode: resolvedMode,
    stage: resolvedMode === 'generic' ? 'test' : resolvedMode,
    modifier: 0,
    context: { need, label, mode: resolvedMode },
    pool: createDicePool(Math.max(1, count)),
    pos: { x: 24, y: 120 },
    summary: {},
    log:
      resolvedMode === 'advance'
        ? ['Advance: roll 1D6 and add that many inches to the unit’s Move.']
        : resolvedMode === 'charge'
          ? ['Charge: roll 2D6. That total is this unit’s charge move (M) for the Charge phase.']
          : [`${label}: add dice as needed. Select dice to reroll or remove.`],
  });
}

export function openAdvanceDicePanel() {
  return openGenericDicePanel({ count: 1, need: 1, label: 'Advance move', mode: 'advance' });
}

/** 2D6 charge roll for a selected unit — total becomes charge move inches. */
export function openChargeDicePanel({ player, unitId, unitName, unitKey, cap } = {}) {
  const a = rollD6();
  const b = rollD6();
  const total = a + b;
  return refineDicePanel({
    open: true,
    mode: 'charge',
    stage: 'charge',
    modifier: 0,
    context: {
      player,
      unitId,
      unitName: unitName || 'Unit',
      unitKey,
      cap, label: cap?'Into the Fray · max 6″':'Charge roll',
      need: null,
    },
    pool: [createDie(a), createDie(b)],
    pos: { x: 24, y: 120 },
    summary: { chargeInches: total },
    log: [
      `Charge roll for ${unitName || 'unit'}: 2D6.`,
      `Rolled ${a}+${b}=${total}" — ${cap?'capped at 6″ for Into the Fray':'charge distance'}.`,
    ],
  });
}

function stageNeed(panel) {
  if (!panel) return 4;
  if (panel.mode === 'battleshock') return panel.context?.need;
  if (panel.stage === 'hit') return panel.context?.needHit;
  if (panel.stage === 'wound') return panel.context?.needWound;
  if (panel.stage === 'save') return panel.context?.saveProfile?.need ?? panel.context?.save;
  if (panel.stage === 'fnp') return panel.context?.fnp || 5;
  if (panel.mode === 'advance' || panel.mode === 'charge') return null;
  return panel.context?.need || 4;
}

function stageModifier(panel) {
  if (panel.stage === 'save') {
    // AP baked as profile modifier for armor; user can still nudge via panel.modifier overlay
    const base = panel.context?.saveProfile?.modifier || 0;
    return base + (Number(panel.modifier) || 0);
  }
  if (panel.stage === 'fnp') return Number(panel.modifier) || 0;
  return Number(panel.modifier) || 0;
}

function indirectFloor(panel){
  if(panel.stage==='hit' && panel.context?.snapShot)return 6;
  return panel.stage==='hit' && panel.context?.indirect ? (panel.context.spotted?4:6) : 0;
}

function withAnnotated(panel) {
  if (!panel) return null;
  if (panel.stage === 'weapon' || panel.stage === 'apply' || panel.stage === 'done') {
    return { ...panel, live: panel.live || {} };
  }
  if (panel.stage === 'gather') {
    const expr = panel.context?.attackExpr || parseAttackStatExpr(panel.context?.attacksStat || '1');
    const firers = resolveFirers(panel.context || {});
    const attacks = totalFromGatherPool(panel.pool, expr, firers);
    const active = (panel.pool || []).filter((d) => !d.removed).length;
    return {
      ...panel,
      context: { ...panel.context, attackCount: attacks, attackExpr: expr },
      summary: { ...panel.summary, gathered: attacks },
      live: {
        need: null,
        success: attacks,
        critical: 0,
        fail: 0,
        active,
        modifier: expr.mod || 0,
        gatherAttacks: attacks,
        gatherMod: expr.mod || 0,
        gatherLabel: expr.label,
      },
    };
  }
  if(panel.mode==='battleshock'){
    const active=panel.pool.filter(d=>!d.removed);
    const total=active.reduce((n,d)=>n+d.value,0),need=panel.context.need;
    return {...panel,summary:{total,need,success:total>=need},live:{active:active.length,need}};
  }
  if (panel.mode === 'charge') {
    const activeDice = (panel.pool || []).filter((d) => !d.removed);
    const modifier=Number(panel.modifier)||0;
    const total=activeDice.reduce((s,d)=>s+Number(d.value||0),0)+modifier;
    const chargeInches=Math.max(0,Math.min(panel.context.cap||Infinity,total));
    return {
      ...panel,
      summary: { ...panel.summary, chargeInches },
      live: {
        need: null,
        success: chargeInches,
        critical: 0,
        fail: 0,
        active: activeDice.length,
        modifier,
        chargeInches,
      },
    };
  }
  if (panel.mode === 'advance') {
    const activeDice = (panel.pool || []).filter((d) => !d.removed);
    const face = activeDice[0]?.value || 0;
    return {
      ...panel,
      live: {
        need: null,
        success: face,
        critical: 0,
        fail: 0,
        active: activeDice.length,
        modifier: 0,
        advanceInches: face,
      },
    };
  }
  const need = stageNeed(panel);
  const mod = stageModifier(panel);
  const mode = evalModeForStage(panel.stage);
  const antiNeed = panel.stage === 'wound' ? panel.context?.antiNeed : null;
  const { annotated, success, critical, fail, active } = countPoolResults(
    panel.pool,
    need,
    mod,
    mode,
    antiNeed,
    indirectFloor(panel),
  );
  return {
    ...panel,
    pool: annotated,
    live: {
      need,
      success,
      critical,
      fail,
      active,
      modifier: mod,
      antiNeed,
      coverBonus: !!panel.context?.coverBonus && !panel.context?.weaponAbilities?.ignoresCover,
    },
  };
}

export function refineDicePanel(panel) {
  return withAnnotated(panel);
}

/**
 * Allocate unsaved attacks' damage with no spill within each attack's D.
 * Returns { woundsApplied, logLines }.
 */
export function allocateUnsavedDamage({
  unsavedCount,
  damageStat,
  fnpNeed,
  fnpResultsFelt,
  woundsPerModel,
  woundsTaken,
  woundCapacity,
}) {
  const wpm = Math.max(1, Number(woundsPerModel) || 1);
  let remainingCapacity = Math.max(0, (Number(woundCapacity) || 0) - (Number(woundsTaken) || 0));
  // Build model wound buckets from remaining capacity (weakest-first approximation for uniform W)
  const models = [];
  let left = remainingCapacity;
  while (left > 0) {
    const w = Math.min(wpm, left);
    models.push(w);
    left -= w;
  }

  const logLines = [];
  let woundsApplied = 0;
  let feltIndex = 0;
  const feltQueue = Array.isArray(fnpResultsFelt) ? [...fnpResultsFelt] : null;

  for (let i = 0; i < unsavedCount; i++) {
    if (!models.length) {
      logLines.push(`Attack ${i + 1}: no models left — excess lost.`);
      continue;
    }
    const rawD = rollDamageCharacteristic(damageStat);
    let felt = rawD;
    if (fnpNeed && feltQueue) {
      felt = 0;
      for (let p = 0; p < rawD; p++) {
        const pointFelt = feltQueue[feltIndex++];
        if (pointFelt) felt += 1;
      }
    } else if (fnpNeed && !feltQueue) {
      // FNP resolved later — caller should not use this path
      felt = rawD;
    }

    const modelW = models[0];
    const applied = Math.min(modelW, felt);
    models[0] = modelW - applied;
    woundsApplied += applied;
    if (felt > applied) {
      logLines.push(
        `Attack ${i + 1}: D${rawD}${fnpNeed ? ` → ${felt} after FNP` : ''} into ${modelW}W model — ${applied} applied, ${felt - applied} lost (no spill).`,
      );
    } else {
      logLines.push(
        `Attack ${i + 1}: D${rawD}${fnpNeed ? ` → ${felt} after FNP` : ''} → ${applied} damage to model (${models[0]}W left).`,
      );
    }
    if (models[0] <= 0) models.shift();
  }

  return { woundsApplied, logLines, modelsLeft: models.length };
}

function buildFnpPoolFromUnsaved(unsavedCount, damageStat) {
  const dice = [];
  const perAttack = [];
  for (let i = 0; i < unsavedCount; i++) {
    const d = rollDamageCharacteristic(damageStat);
    perAttack.push(d);
    for (let p = 0; p < d; p++) dice.push(createDie());
  }
  return { dice, perAttack, rawDamage: dice.length };
}

// Core 05.03–04. Keep the defender's remaining dice when changing save profiles.
// Finish a model's damage prevention before checking the next result.
function orderedSaves(panel, previous) {
  const ctx=panel.context;
  const work=previous ? structuredClone(previous) : {
    queue:panel.pool.filter(d=>!d.removed).map(d=>d.value).sort((a,b)=>a-b),
    models:buildGroupWoundBuckets(ctx.damageTargets), saved:0, failed:0,
    modifier:panel.modifier||0, allocations:[], log:[]
  };
  if (!previous) for (let i=0;i<(ctx.pendingDevastating||0);i++)work.queue.push(null);
  function damage(amount){
    const m=work.models[0];
    const applied=Math.min(m.wounds,amount);
    m.wounds-=applied;
    const found=work.allocations.find(a=>a.unitId===m.unitId);
    if(found)found.woundsApplied+=applied;
    else work.allocations.push({unitId:m.unitId,name:m.name,woundsApplied:applied});
    work.log.push(m.name+' lost '+applied+'W ('+m.wounds+' left on model).');
    if (!m.wounds) work.models.shift();
  }
  if(previous) damage(countPoolResults(panel.pool,ctx.fnp,panel.modifier||0,'fnp').fail);
  while(work.models.length && work.queue.length){
    const model=work.models[0];
    const group=ctx.damageTargets.find(t=>t.unitId===model.unitId);
    const stats=group.stats;
    const face=work.queue.shift();
    const save=resolveSaveProfile(stats.Sv,ctx.ap,stats.InSv);
    const passed=face!==null && face>1 && ((face+save.ap+work.modifier>=save.sv) || (save.inv && face>=save.inv));
    work.log.push(model.name+' • '+(face===null?'Devastating':face+' vs '+save.label)+(passed?' saved':' unsaved'));
    if(passed){work.saved++;continue;}
    work.failed++;
    const points=rollDamageCharacteristic(ctx.damage);
    const fnp=parseSkillValue(stats.FNP);
    if(fnp && points) return withAnnotated({...panel,stage:'fnp',modifier:0,ordered:work,
      context:{...ctx,fnp,targetName:model.name},pool:createDicePool(points),
      log:[...panel.log.slice(0,previous ? -1 : undefined),model.name+' • prevent '+points+' damage on '+fnp+'+']});
    damage(points);
  }
  const woundsApplied=work.allocations.reduce((s,a)=>s+a.woundsApplied,0);
  return withAnnotated({...panel,ordered:null,stage:'done',pool:[],
    summary:{...panel.summary,saved:work.saved,unsaved:work.failed,damageFelt:woundsApplied},
    log:[...panel.log,...work.log],allocationLog:work.log,
    applyResult:{woundsApplied,allocations:work.allocations,targetPlayer:ctx.targetPlayer,targetUnitId:ctx.targetUnitId}});
}

export function dicePanelReducer(panel, action) {
  if(panel?.context?.snapShot && ((panel.stage==='hit' && action.type==='DICE_SET_MODIFIER')||
     (action.type==='DICE_SET_ATTACK_OPTION'&&['heavyBonus','coverBonus'].includes(action.key))))return panel;
  if(panel && indirectFloor(panel) && action.type.startsWith('DICE_REROLL'))return panel;
  if (
    !panel &&
    action.type !== 'DICE_OPEN_ATTACK' &&
    action.type !== 'DICE_OPEN_LD' &&
    action.type !== 'DICE_OPEN_GENERIC' &&
    action.type !== 'DICE_OPEN_ADVANCE' &&
    action.type !== 'DICE_OPEN_CHARGE'
  ) {
    return panel;
  }

  switch (action.type) {
    case 'DICE_CLOSE':
      return null;

    case 'DICE_FREE_ROLL': {
      if(panel.mode!=='generic')return panel;
      const count=Math.max(1,Math.min(200,Math.trunc(Number(action.count))||1));
      const faces=action.faces===3?3:6;
      const need=Math.max(2,Math.min(faces,Math.trunc(Number(action.need))||4));
      const pool=createDicePool(count,faces);
      const next=withAnnotated({...panel,pool,context:{...panel.context,need,faces}});
      const result=count+'D'+faces+' · '+need+'+ · '+next.live.success+' passed · total '+pool.reduce((n,d)=>n+d.value,0);
      return {...next,log:[...(panel.log||[]).slice(-49),result]};
    }
    case 'DICE_SET_TARGET': {
      if(panel.mode!=='generic')return panel;
      const need=Number(action.need);
      if(!Number.isInteger(need)||need<2||need>(panel.context.faces||6))return panel;
      return withAnnotated({...panel,context:{...panel.context,need}});
    }
    case 'DICE_SELECT_GROUP': {
      const toggle=panel.pool.some(d=>!d.removed&&d.value===action.face&&!d.selected);
      const pool=panel.pool.map(d=>({...d,selected:!d.removed && (action.group==='face'
        ?(d.value===action.face?toggle:d.selected):action.group==='fails'?d.success===false:d.value===1)}));
      return {...panel,pool};
    }
    case 'DICE_SET_POS': {
      const x = Number(action.x);
      const y = Number(action.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return panel;
      return { ...panel, pos: { x, y } };
    }

    case 'DICE_SET_MODIFIER': {
      const next = { ...panel, modifier: Number(action.modifier) || 0 };
      return withAnnotated(next);
    }

    case 'DICE_TOGGLE_DIE': {
      const next = { ...panel, pool: toggleDieSelected(panel.pool, action.dieId) };
      return withAnnotated(next);
    }

    case 'DICE_REMOVE_DIE': {
      const next = {
        ...panel,
        pool: removeDieById(panel.pool, action.dieId),
        log: [...(panel.log || []), 'Removed a die.'],
      };
      return withAnnotated(next);
    }

    case 'DICE_ADD_DIE': {
      const n = Math.max(1, Math.min(20, Number(action.count) || 1));
      const faces =
        panel.stage === 'gather'
          ? panel.context?.attackExpr?.faces || 6
          : panel.pool?.find((d) => !d.removed)?.faces || panel.context?.faces || 6;
      let pool = panel.pool || [];
      for (let i = 0; i < n; i++) pool = [...pool, createDie(null, faces)];
      return withAnnotated({
        ...panel,
        pool,
        log: [...(panel.log || []), `Added ${n} die${n === 1 ? '' : 's'}.`],
      });
    }

    case 'DICE_SELECT_ALL': {
      const next = { ...panel, pool: selectAllDice(panel.pool, action.selected !== false) };
      return withAnnotated(next);
    }

    case 'DICE_REROLL_SELECTED': {
      const next = {
        ...panel,
        pool: rerollSelectedDice(panel.pool),
        log: [...(panel.log || []), 'Rerolled selected dice.'],
      };
      return withAnnotated(next);
    }

    case 'DICE_REMOVE_SELECTED': {
      const next = {
        ...panel,
        pool: removeSelectedDice(panel.pool),
        log: [...(panel.log || []), 'Removed selected dice.'],
      };
      return withAnnotated(next);
    }

    case 'DICE_REROLL_ALL': {
      const activeDice = (panel.pool || []).filter((d) => !d.removed);
      const active = activeDice.length;
      const faces = activeDice[0]?.faces || 6;
      const next = {
        ...panel,
        pool: createDicePool(
          active || (panel.mode === 'advance' ? 1 : panel.mode === 'charge' ? 2 : 0),
          faces,
        ),
        log: [...(panel.log || []), `Rerolled all ${active} active dice.`],
      };
      return withAnnotated(next);
    }

    case 'DICE_PICK_WEAPON': {
      if (panel.stage!=='weapon' || panel.mode !== 'attack') return panel;
      const weapons = panel.context.weapons || [];
      // Prefer group list index; also accept unitId+weaponIndex
      let weapon =
        Number.isInteger(Number(action.listIndex)) && weapons[Number(action.listIndex)]
          ? weapons[Number(action.listIndex)]
          : null;
      if (!weapon && action.unitId != null && Number.isInteger(Number(action.weaponIndex))) {
        weapon = weapons.find(
          (w) => w.unitId === action.unitId && w.weaponIndex === Number(action.weaponIndex),
        );
      }
      if (!weapon && Number.isInteger(Number(action.weaponIndex))) {
        weapon = weapons[Number(action.weaponIndex)];
      }
      if (!weapon) return panel;
      const kind = panel.context.kind;
      const strength = parseStatNumber(weapon?.s, 4);
      const needWound = requiredWoundRoll(strength, panel.context.toughness);
      const saveProfile = resolveSaveProfile(panel.context.rawSv, weapon?.ap, panel.context.rawInv);
      const firers = Math.max(1, Number(weapon.firers) || Number(weapon.count) || 1);
      const weaponAbilities = parseWeaponAbilities(weapon.keywords);
      const ctx = {
        ...panel.context,
        indirect:!!weapon.indirect,spotted:false,halfRange:false,heavyBonus:false,lanceBonus:false,precisionTarget:false,coverBonus:!!weapon.areaCover && !weaponAbilities.ignoresCover,
        attackerUnitId: weapon.unitId || panel.context.attackerUnitId,
        attackerName: weapon.unitName || panel.context.attackerName,
        weaponIndex: weapon.weaponIndex ?? Number(action.weaponIndex) ?? 0,
        weapon,
        weaponName: weapon.displayName || weapon.name,
        weaponAbilities,
        attacksStat: weapon.a || '1',
        modelCount: firers,
        strength,
        needHit: panel.context.snapShot?6:skillForWeapon(weapon, kind),
        needWound,
        ap: parseStatNumber(weapon.ap, 0) || 0,
        damage: weapon.d || '1',
        saveProfile,
        deferWeaponPick: false,
        pendingLethalWounds: 0,
        pendingDevastating: 0,
        sustainedExtraHits: 0,
      };
      const abilityNote = weaponAbilities.labels.length
        ? ` · ${weaponAbilities.labels.join(', ')}`
        : '';
      return withAnnotated({
        ...panel,
        context: ctx,
        log: [
          ...(panel.log || []),
          `Weapon selected: ${weapon.name} ×${weapon.count || firers} (A ${weapon.a}, ${kind === 'melee' ? 'WS' : 'BS'} ${weapon.ws || weapon.bs}, S ${weapon.s}, AP ${weapon.ap}, D ${weapon.d}) — ${firers} firer${firers === 1 ? '' : 's'}${abilityNote}.`,
        ],
      });
    }

    case 'DICE_START_HITS': {
      if (panel.mode !== 'attack' || panel.stage !== 'weapon') return panel;
      if (!panel.context?.weapon) return panel;
      return beginWeaponAttacks({ ...panel.context, deferWeaponPick: false, pos: panel.pos });
    }

    case 'DICE_SET_ATTACK_OPTION': {
      if (panel.mode !== 'attack') return panel;
      const key = action.key;
      const allowed = ['spotted','halfRange', 'heavyBonus', 'coverBonus', 'precisionTarget', 'lanceBonus'];
      if (!allowed.includes(key)) return panel;
      const value = action.value != null ? !!action.value : !panel.context?.[key];
      let ctx = { ...panel.context, [key]: value };
      ctx = applySituationalContext(ctx);
      // Rebuilding attack pool only while still gathering / about to hit with fixed A
      if (panel.stage === 'weapon') {
        return withAnnotated({
          ...panel,
          context: ctx,
          log: [...(panel.log || []), `Option ${key} → ${value ? 'ON' : 'OFF'}.`],
        });
      }
      if (panel.stage === 'hit' || panel.stage === 'wound' || panel.stage === 'gather') {
        // Update modifiers in place; hit/wound dice stay. Heavy/cover/lance change modifier.
        let modifier = Number(panel.modifier) || 0;
        if (key === 'heavyBonus' && panel.stage === 'hit') {
          modifier = value ? Math.max(modifier, 1) : modifier === 1 ? 0 : modifier;
        }
        if (key === 'lanceBonus' && panel.stage === 'wound') {
          modifier = value ? Math.max(modifier, 1) : modifier === 1 ? 0 : modifier;
        }
        return withAnnotated({
          ...panel,
          context: ctx,
          modifier,
          log: [...(panel.log || []), `Option ${key} → ${value ? 'ON' : 'OFF'}.`],
        });
      }
      return withAnnotated({
        ...panel,
        context: ctx,
        log: [...(panel.log || []), `Option ${key} → ${value ? 'ON' : 'OFF'}.`],
      });
    }

    case 'DICE_REROLL_FAILED': {
      if (panel.mode !== 'attack') return panel;
      if (panel.stage !== 'wound' && panel.stage !== 'hit') return panel;
      const need = panel.stage === 'hit' ? panel.context.needHit : panel.context.needWound;
      const mod = stageModifier(panel);
      const antiNeed = panel.stage === 'wound' ? panel.context?.antiNeed : null;
      const annotated = annotatePool(panel.pool, need, mod, 'test', antiNeed);
      const pool = annotated.map((d) => {
        if (d.removed || d.success) return d;
        return { ...d, value: rollD6(), selected: false };
      });
      return withAnnotated({
        ...panel,
        pool,
        log: [
          ...(panel.log || []),
          panel.context?.weaponAbilities?.twinLinked && panel.stage === 'wound'
            ? 'Twin-linked: rerolled failed wound rolls.'
            : 'Rerolled failed dice.',
        ],
      });
    }

    case 'DICE_RESOLVE_SUSTAINED': {
      if (panel.mode !== 'attack' || panel.stage !== 'hit') return panel;
      if (panel.context?.sustainedResolved) return panel;
      const abilities =
        panel.context.weaponAbilities || parseWeaponAbilities(panel.context.weapon?.keywords);
      const x = Number(abilities.sustainedHits) || 0;
      if (x <= 0) return panel;
      const need = panel.context.needHit;
      const mod = Number(panel.modifier) || 0;
      const { critical } = countPoolResults(panel.pool, need, mod, 'test',null,indirectFloor(panel));
      const extra = critical * x;
      if (!extra) {
        return withAnnotated({
          ...panel,
          context: { ...panel.context, sustainedResolved: true, weaponAbilities: abilities },
          log: [...(panel.log || []), 'No critical hits — Sustained Hits adds nothing.'],
        });
      }
      // Face 5 = successful hit that is not a critical (unmodified 6)
      let pool = panel.pool || [];
      for (let i = 0; i < extra; i++) {
        pool = [...pool, { ...createDie(5), sustained: true }];
      }
      return withAnnotated({
        ...panel,
        pool,
        context: {
          ...panel.context,
          sustainedResolved: true,
          sustainedExtraHits: extra,
          weaponAbilities: abilities,
        },
        log: [
          ...(panel.log || []),
          `Sustained Hits ${x}: ${critical} crit${critical === 1 ? '' : 's'} → +${extra} hit die${extra === 1 ? '' : 's'} added to tray.`,
        ],
      });
    }

    case 'DICE_ADVANCE_STAGE': {
      if (panel.mode !== 'attack') return panel;

      if (panel.stage === 'gather') {
        const expr = panel.context?.attackExpr || parseAttackStatExpr(panel.context?.attacksStat || '1');
        const firers = resolveFirers(panel.context || {});
        const baseAttacks = totalFromGatherPool(panel.pool, expr, firers);
        const ctx = applySituationalContext({ ...panel.context, modelCount: firers, pos: panel.pos });
        const { notes } = computeExtraAttackNotes(ctx, baseAttacks);
        return startHitStage(
          {
            ...ctx,
            attackCount: baseAttacks,
            _gatherLog: [
              ...(panel.log || []),
              `A ${expr.label} = ${baseAttacks}${notes.length ? ` · ${notes.join(' · ')}` : ''} before bonuses.`,
            ],
          },
          baseAttacks,
        );
      }

      if (panel.stage === 'hit') {
        const need = panel.context.needHit;
        const mod = Number(panel.modifier) || 0;
        const abilities = panel.context.weaponAbilities || parseWeaponAbilities(panel.context.weapon?.keywords);
        const { success, critical } = countPoolResults(panel.pool, need, mod, 'test',null,indirectFloor(panel));
        const sustainedX = Number(abilities.sustainedHits) || 0;
        // If player already added sustained dice to tray, they're in `success` — don't double-count
        const sustainedExtra =
          sustainedX > 0 && !panel.context.sustainedResolved ? critical * sustainedX : 0;
        const lethalAuto = abilities.lethalHits ? critical : 0;
        // Crits with Lethal skip wound rolls; Sustained extras are extra hits that still wound-roll
        const woundRolls = Math.max(0, success - lethalAuto) + sustainedExtra;
        const pool = createDicePool(woundRolls);
        const logBits = [
          `${success} hit${success === 1 ? '' : 's'} (${critical} crit).`,
        ];
        if (sustainedExtra) {
          logBits.push(
            `Sustained Hits ${sustainedX}: +${sustainedExtra} hit${sustainedExtra === 1 ? '' : 's'} from ${critical} crit${critical === 1 ? '' : 's'}.`,
          );
        }
        if (lethalAuto) {
          logBits.push(
            `Lethal Hits: ${lethalAuto} crit hit${lethalAuto === 1 ? '' : 's'} auto-wound (skip wound roll).`,
          );
        }
        logBits.push(
          woundRolls
            ? `Re-rolled ${woundRolls} dice to wound on ${panel.context.needWound}+.`
            : 'No wound rolls needed.',
        );
        return withAnnotated({
          ...panel,
          stage: 'wound',
          modifier: 0,
          pool,
          context: {
            ...panel.context,
            weaponAbilities: abilities,
            pendingLethalWounds: lethalAuto,
            sustainedExtraHits: sustainedExtra,
          },
          summary: {
            ...panel.summary,
            hits: success + sustainedExtra,
            critHits: critical,
            sustainedExtra,
            lethalAutoWounds: lethalAuto,
          },
          log: [...(panel.log || []), logBits.join(' ')],
        });
      }

      if (panel.stage === 'wound') {
        const need = panel.context.needWound;
        const mod = Number(panel.modifier) || 0;
        const abilities = panel.context.weaponAbilities || parseWeaponAbilities(panel.context.weapon?.keywords);
        const antiNeed = panel.context.antiNeed;
        const { success, critical } = countPoolResults(panel.pool, need, mod, 'test', antiNeed);
        const lethalAuto = Number(panel.context.pendingLethalWounds) || 0;
        // Lethal auto-wounds are not critical wounds (cannot trigger Devastating)
        const devastatingCount = abilities.devastatingWounds ? critical : 0;
        const normalWounds = Math.max(0, success - devastatingCount) + lethalAuto;
        const save = panel.context.saveProfile;
        const logBits = [
          `${success} wound${success === 1 ? '' : 's'} from rolls (${critical} crit)${lethalAuto ? ` + ${lethalAuto} Lethal auto-wound${lethalAuto === 1 ? '' : 's'}` : ''}.`,
        ];
        if (devastatingCount) {
          logBits.push(
            `Devastating Wounds: ${devastatingCount} crit wound${devastatingCount === 1 ? '' : 's'} skip save (mortal D each).`,
          );
        }
        const nextBase = {
          ...panel,
          modifier: 0,
          context: {
            ...panel.context,
            weaponAbilities: abilities,
            pendingDevastating: devastatingCount,
            pendingLethalWounds: 0,
          },
          summary: {
            ...panel.summary,
            wounds: success + lethalAuto,
            critWounds: critical,
            devastatingWounds: devastatingCount,
          },
          log: [...(panel.log || []), logBits.join(' ')],
        };

        if (normalWounds > 0) {
          return withAnnotated({
            ...nextBase,
            stage: 'save',
            pool: createDicePool(normalWounds),
            log: [
              ...nextBase.log.slice(0, -1),
              `${logBits.join(' ')} Re-rolled ${normalWounds} save dice — ${save.label}.`,
            ],
          });
        }

        // No armor saves — only Devastating mortals (if any)
        const unsaved = devastatingCount;
        if (!unsaved) {
          return withAnnotated({
            ...nextBase,
            stage: 'done',
            pool: [],
            applyResult: { woundsApplied: 0, allocations: [] },
            log: [...nextBase.log, 'No wounds remaining. No damage.'],
          });
        }
        if (panel.context.damageTargets?.length>1 && panel.context.damageTargets.every(t=>t.stats)) return orderedSaves({...nextBase,pool:[]});
        if (panel.context.fnp) {
          const { dice, perAttack, rawDamage } = buildFnpPoolFromUnsaved(unsaved, panel.context.damage);
          return withAnnotated({
            ...nextBase,
            stage: 'fnp',
            pool: dice,
            fnpPerAttack: perAttack,
            summary: { ...nextBase.summary, saved: 0, unsaved: 0, damageRaw: rawDamage },
            log: [
              ...nextBase.log,
              `${unsaved} Devastating → re-rolled ${rawDamage} FNP dice (${panel.context.fnp}+).`,
            ],
          });
        }
        return finalizeDamage(nextBase, unsaved, 0, null);
      }

      if (panel.stage === 'save') {
        if (panel.context.damageTargets?.length>1 && panel.context.damageTargets.every(t=>t.stats)) return orderedSaves(panel);
        const need = panel.context.saveProfile?.need ?? panel.context.save;
        const mod = stageModifier(panel);
        const { success, fail } = countPoolResults(panel.pool, need, mod, 'save');
        const devastating = Number(panel.context.pendingDevastating) || 0;
        const unsaved = fail + devastating;

        if (!unsaved) {
          return withAnnotated({
            ...panel,
            stage: 'done',
            pool: [],
            summary: { ...panel.summary, saved: success, unsaved: 0, damageRaw: 0, damageFelt: 0 },
            applyResult: { woundsApplied: 0, allocations: [] },
            log: [...(panel.log || []), `All ${success} wounds saved. No damage.`],
          });
        }

        if (panel.context.fnp) {
          const { dice, perAttack, rawDamage } = buildFnpPoolFromUnsaved(unsaved, panel.context.damage);
          return withAnnotated({
            ...panel,
            stage: 'fnp',
            modifier: 0,
            pool: dice,
            fnpPerAttack: perAttack,
            summary: {
              ...panel.summary,
              saved: success,
              unsaved: fail,
              devastatingWounds: devastating,
              damageRaw: rawDamage,
            },
            log: [
              ...(panel.log || []),
              `${fail} unsaved${devastating ? ` + ${devastating} Devastating` : ''} → ${unsaved} damage attack${unsaved === 1 ? '' : 's'} → re-rolled ${rawDamage} FNP dice (${panel.context.fnp}+ per damage point).`,
            ],
          });
        }

        return finalizeDamage(panel, unsaved, success, null);
      }

      if (panel.stage === 'fnp') {
        if (panel.ordered) return orderedSaves(panel,panel.ordered);
        const need = panel.context.fnp;
        const mod = Number(panel.modifier) || 0;
        const { fail, success, annotated } = countPoolResults(panel.pool, need, mod, 'fnp');
        const feltFlags = annotated.filter((d) => !d.removed).map((d) => !d.success);
        const attackCount =
          panel.fnpPerAttack?.length ||
          (Number(panel.summary?.unsaved) || 0) + (Number(panel.context?.pendingDevastating) || 0);
        return finalizeDamage(panel, attackCount, panel.summary?.saved || 0, feltFlags, {
          fnpIgnored: success,
          fnpFelt: fail,
        });
      }

      return panel;
    }

    case 'DICE_REROLL_LD': {
      if (panel.mode !== 'battleshock') return panel;
      const rolls = Array.from({length: panel.context.count || 2}, () => rollD6());
      const total = rolls.reduce((n,v)=>n+v,0);
      const need = panel.context.need;
      const success = total >= need;
      return withAnnotated({
        ...panel,
        pool: rolls.map(n=>createDie(n)),
        summary: { total, success, need },
        log: [...(panel.log || []), `Rerolled LD: ${rolls.join('+')}=${total} → ${success ? 'PASSED' : 'FAILED'}.`],
      });
    }

    default:
      return panel;
  }
}

function finalizeDamage(panel, unsaved, saved, feltFlags, fnpMeta = {}) {
  const perAttack = panel.fnpPerAttack;
  const { woundsApplied, allocations, logLines } = allocateDamageAcrossGroup({
    unsavedCount: unsaved,
    damageStat: panel.context.damage,
    feltFlags,
    perAttack,
    damageTargets: panel.context.damageTargets,
  });

  const allocNote = allocations
    .map((a) => `${a.woundsApplied}W → ${a.name}`)
    .join('; ');

  return withAnnotated({
    ...panel,
    stage: 'done',
    pool: [],
    summary: {
      ...panel.summary,
      saved,
      unsaved,
      damageFelt: woundsApplied,
      ...fnpMeta,
    },
    applyResult: {
      woundsApplied,
      allocations,
      targetPlayer: panel.context.targetPlayer,
      targetUnitId: panel.context.targetUnitId,
    },
    allocationLog: logLines,
    log: [
      ...(panel.log || []),
      ...logLines,
      `Total wounds to apply: ${woundsApplied}${allocNote ? ` (${allocNote})` : ''}.`,
    ],
  });
}

export { annotatePool, stageNeed, stageModifier };
