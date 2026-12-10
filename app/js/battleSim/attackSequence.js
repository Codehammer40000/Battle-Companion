/**
 * Interactive 40k attack sequence — hit → wound → save (AP/invuln) → FNP → apply.
 * Damage does not spill across models within a single attack's D characteristic.
 */

import {
  addDieToPool,
  annotatePool,
  countPoolResults,
  createDicePool,
  createDie,
  gatherAttackDiceCount,
  parseAttackStatExpr,
  parseSkillValue,
  parseStatNumber,
  removeDieById,
  removeSelectedDice,
  requiredWoundRoll,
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
  return {
    mode: 'attack',
    kind,
    attackerPlayer,
    attackerUnitId: attackerUnit?.id || weapon?.unitId || null,
    attackerName: attackerUnit?.name || weapon?.unitName || 'Attacker',
    targetPlayer,
    targetUnitId: targetUnit?.id || null,
    targetName: targetUnit?.name || 'Target',
    weaponIndex,
    weaponName: weapon?.displayName || weapon?.name || 'Weapon',
    weapon,
    weapons: weapons || [],
    attacksStat,
    modelCount: firers,
    attackCount: 0,
    strength,
    toughness,
    needHit: skillForWeapon(weapon, kind),
    needWound,
    ap: parseStatNumber(weapon?.ap, 0) || 0,
    damage: weapon?.d || '1',
    rawSv,
    rawInv,
    save: parseSkillValue(rawSv) || 4,
    invuln: parseSkillValue(rawInv),
    fnp: fnp || null,
    saveProfile,
    deferWeaponPick: !!deferWeaponPick,
    targetWoundsPerModel: targetUnit?.woundsPerModel || parseStatNumber(targetUnit?.stats?.W, 1) || 1,
  };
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
        `Choose which weapon profile is firing at ${context.targetName}. Counts are models equipped (e.g. Neo-volkite ×1, Heavy Bolt Pistol ×5).`,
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

/** Fixed A → hit stage. Random A (D6+3, etc.) → gather stage first. */
function beginWeaponAttacks(context) {
  const firers = resolveFirers(context);
  const attackExpr = parseAttackStatExpr(context.attacksStat || context.weapon?.a || '1');
  const ctx = { ...context, modelCount: firers, attackExpr };
  if (attackExpr.kind === 'random') return startGatherStage(ctx);
  return startHitStage(ctx);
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
  const firers = resolveFirers(context);
  const attackCount =
    attackCountOverride != null
      ? Math.max(0, Number(attackCountOverride) || 0)
      : gatherAttackDiceCount(context.attacksStat, firers);
  const ctx = { ...context, modelCount: firers, attackCount };
  const save = ctx.saveProfile;
  return refineDicePanel({
    open: true,
    mode: 'attack',
    stage: 'hit',
    modifier: 0,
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
      ...(context._gatherLog || []),
      `Gathered ${attackCount} attack dice (${firers} model${firers === 1 ? '' : 's'} with ${ctx.weapon?.name || ctx.weaponName} · A ${ctx.attacksStat}).`,
      `Hit on ${ctx.needHit}+ · Wound on ${ctx.needWound}+ (S${ctx.strength} vs T${ctx.toughness}).`,
      `Saves: ${save.label}${ctx.fnp ? ` · FNP ${ctx.fnp}+` : ''} · D ${ctx.damage}.`,
    ],
  });
}

export function openBattleShockDicePanel({ player, unit, need }) {
  const ldNeed = need || parseSkillValue(unit?.stats?.LD) || 7;
  const a = rollD6();
  const b = rollD6();
  const total = a + b;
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
      need: ldNeed,
    },
    pool: [createDie(a), createDie(b)],
    pos: { x: 24, y: 120 },
    summary: { total, success, need: ldNeed },
    log: [
      `Battle-shock test for ${unit?.name || 'unit'}: need ${ldNeed}+ on 2D6.`,
      `Rolled ${a}+${b}=${total} → ${success ? 'PASSED' : 'FAILED'}.`,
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
          : [`${label}: add dice as needed. Click a die to remove · right-click to select for reroll.`],
  });
}

export function openAdvanceDicePanel() {
  return openGenericDicePanel({ count: 1, need: 1, label: 'Advance move', mode: 'advance' });
}

/** 2D6 charge roll for a selected unit — total becomes charge move inches. */
export function openChargeDicePanel({ player, unitId, unitName, unitKey } = {}) {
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
      label: 'Charge roll',
      need: null,
    },
    pool: [createDie(a), createDie(b)],
    pos: { x: 24, y: 120 },
    summary: { chargeInches: total },
    log: [
      `Charge roll for ${unitName || 'unit'}: 2D6.`,
      `Rolled ${a}+${b}=${total}" — that is this unit’s charge move this phase.`,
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
  if (panel.mode === 'charge') {
    const activeDice = (panel.pool || []).filter((d) => !d.removed);
    const chargeInches = activeDice.reduce((s, d) => s + Number(d.value || 0), 0);
    return {
      ...panel,
      summary: { ...panel.summary, chargeInches },
      live: {
        need: null,
        success: chargeInches,
        critical: 0,
        fail: 0,
        active: activeDice.length,
        modifier: 0,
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
  const { annotated, success, critical, fail, active } = countPoolResults(panel.pool, need, mod, mode);
  return {
    ...panel,
    pool: annotated,
    live: { need, success, critical, fail, active, modifier: mod },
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

export function dicePanelReducer(panel, action) {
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
          : panel.pool?.find((d) => !d.removed)?.faces || 6;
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
      if (panel.mode !== 'attack') return panel;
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
      const ctx = {
        ...panel.context,
        attackerUnitId: weapon.unitId || panel.context.attackerUnitId,
        attackerName: weapon.unitName || panel.context.attackerName,
        weaponIndex: weapon.weaponIndex ?? Number(action.weaponIndex) ?? 0,
        weapon,
        weaponName: weapon.displayName || weapon.name,
        attacksStat: weapon.a || '1',
        modelCount: firers,
        strength,
        needHit: skillForWeapon(weapon, kind),
        needWound,
        ap: parseStatNumber(weapon.ap, 0) || 0,
        damage: weapon.d || '1',
        saveProfile,
        deferWeaponPick: false,
      };
      return withAnnotated({
        ...panel,
        context: ctx,
        log: [
          ...(panel.log || []),
          `Weapon selected: ${weapon.name} ×${weapon.count || firers} (A ${weapon.a}, ${kind === 'melee' ? 'WS' : 'BS'} ${weapon.ws || weapon.bs}, S ${weapon.s}, AP ${weapon.ap}, D ${weapon.d}) — ${firers} firer${firers === 1 ? '' : 's'}.`,
        ],
      });
    }

    case 'DICE_START_HITS': {
      if (panel.mode !== 'attack' || panel.stage !== 'weapon') return panel;
      if (!panel.context?.weapon) return panel;
      return beginWeaponAttacks({ ...panel.context, deferWeaponPick: false, pos: panel.pos });
    }

    case 'DICE_ADVANCE_STAGE': {
      if (panel.mode !== 'attack') return panel;

      if (panel.stage === 'gather') {
        const expr = panel.context?.attackExpr || parseAttackStatExpr(panel.context?.attacksStat || '1');
        const firers = resolveFirers(panel.context || {});
        const attacks = totalFromGatherPool(panel.pool, expr, firers);
        return startHitStage(
          {
            ...panel.context,
            modelCount: firers,
            attackCount: attacks,
            pos: panel.pos,
            _gatherLog: [
              ...(panel.log || []),
              `A ${expr.label} = ${attacks} attack${attacks === 1 ? '' : 's'}. Re-rolling ${attacks} hit dice.`,
            ],
          },
          attacks,
        );
      }

      if (panel.stage === 'hit') {
        const need = panel.context.needHit;
        const mod = Number(panel.modifier) || 0;
        const { success, critical } = countPoolResults(panel.pool, need, mod, 'test');
        // Fresh roll for each hit — do not carry hit faces into wound
        const pool = createDicePool(success);
        return withAnnotated({
          ...panel,
          stage: 'wound',
          modifier: 0,
          pool,
          summary: { ...panel.summary, hits: success, critHits: critical },
          log: [
            ...(panel.log || []),
            `${success} hit${success === 1 ? '' : 's'} (${critical} crit). Re-rolled ${success} dice to wound on ${panel.context.needWound}+.`,
          ],
        });
      }

      if (panel.stage === 'wound') {
        const need = panel.context.needWound;
        const mod = Number(panel.modifier) || 0;
        const { success, critical } = countPoolResults(panel.pool, need, mod, 'test');
        const save = panel.context.saveProfile;
        // Fresh roll for each wound — defender save dice
        const pool = createDicePool(success);
        return withAnnotated({
          ...panel,
          stage: 'save',
          modifier: 0,
          pool,
          summary: { ...panel.summary, wounds: success, critWounds: critical },
          log: [
            ...(panel.log || []),
            `${success} wound${success === 1 ? '' : 's'} (${critical} crit). Re-rolled ${success} save dice — ${save.label}.`,
          ],
        });
      }

      if (panel.stage === 'save') {
        const need = panel.context.saveProfile?.need ?? panel.context.save;
        const mod = stageModifier(panel);
        const { success, fail } = countPoolResults(panel.pool, need, mod, 'save');
        const unsaved = fail;

        if (!unsaved) {
          return withAnnotated({
            ...panel,
            stage: 'done',
            pool: [],
            summary: { ...panel.summary, saved: success, unsaved: 0, damageRaw: 0, damageFelt: 0 },
            applyResult: { woundsApplied: 0 },
            log: [...(panel.log || []), `All ${success} wounds saved. No damage.`],
          });
        }

        if (panel.context.fnp) {
          // New D rolls + new FNP dice per damage point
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
              unsaved,
              damageRaw: rawDamage,
            },
            log: [
              ...(panel.log || []),
              `${unsaved} unsaved wound${unsaved === 1 ? '' : 's'} → re-rolled ${rawDamage} FNP dice (${panel.context.fnp}+ per damage point).`,
            ],
          });
        }

        // No FNP — allocate damage now
        return finalizeDamage(panel, unsaved, success, null);
      }

      if (panel.stage === 'fnp') {
        const need = panel.context.fnp;
        const mod = Number(panel.modifier) || 0;
        const { fail, success, annotated } = countPoolResults(panel.pool, need, mod, 'fnp');
        // FNP success = ignore; fail = felt. Build felt flags in tray order.
        const feltFlags = annotated.filter((d) => !d.removed).map((d) => !d.success);
        return finalizeDamage(panel, panel.summary?.unsaved || 0, panel.summary?.saved || 0, feltFlags, {
          fnpIgnored: success,
          fnpFelt: fail,
        });
      }

      return panel;
    }

    case 'DICE_REROLL_LD': {
      if (panel.mode !== 'battleshock') return panel;
      const a = rollD6();
      const b = rollD6();
      const total = a + b;
      const need = panel.context.need;
      const success = total >= need;
      return withAnnotated({
        ...panel,
        pool: [createDie(a), createDie(b)],
        summary: { total, success, need },
        log: [...(panel.log || []), `Rerolled LD: ${a}+${b}=${total} → ${success ? 'PASSED' : 'FAILED'}.`],
      });
    }

    default:
      return panel;
  }
}

function finalizeDamage(panel, unsaved, saved, feltFlags, fnpMeta = {}) {
  const perAttack = panel.fnpPerAttack;
  const logLines = [];
  let woundsApplied = 0;

  // Rebuild per-attack felt damage
  if (feltFlags && perAttack?.length) {
    let idx = 0;
    const wpm = panel.context.targetWoundsPerModel || 1;
    // Approximate remaining as large pool; actual apply uses ADJUST with computed total
    // Simulate allocation
    const models = [];
    // Use a generous model strip from unsaved * maxD — real capacity applied in reducer
    for (let i = 0; i < unsaved * 4 + 8; i++) models.push(wpm);

    for (let a = 0; a < unsaved; a++) {
      const rawD = perAttack[a] || 1;
      let felt = 0;
      for (let p = 0; p < rawD; p++) {
        if (feltFlags[idx++]) felt += 1;
      }
      if (!models.length) {
        logLines.push(`Attack ${a + 1}: excess lost.`);
        continue;
      }
      const applied = Math.min(models[0], felt);
      models[0] -= applied;
      woundsApplied += applied;
      logLines.push(
        `Attack ${a + 1}: D${rawD} → ${felt} after FNP → ${applied} applied${felt > applied ? `, ${felt - applied} lost (no spill)` : ''}.`,
      );
      if (models[0] <= 0) models.shift();
    }
  } else {
    // No FNP — roll D per unsaved and allocate with no spill
    const wpm = panel.context.targetWoundsPerModel || 1;
    const models = [];
    for (let i = 0; i < unsaved * 4 + 8; i++) models.push(wpm);
    for (let a = 0; a < unsaved; a++) {
      const rawD = rollDamageCharacteristic(panel.context.damage);
      if (!models.length) {
        logLines.push(`Attack ${a + 1}: D${rawD} excess lost.`);
        continue;
      }
      const applied = Math.min(models[0], rawD);
      models[0] -= applied;
      woundsApplied += applied;
      logLines.push(
        `Attack ${a + 1}: D${rawD} → ${applied} applied${rawD > applied ? `, ${rawD - applied} lost (no spill)` : ''}.`,
      );
      if (models[0] <= 0) models.shift();
    }
  }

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
      targetPlayer: panel.context.targetPlayer,
      targetUnitId: panel.context.targetUnitId,
    },
    allocationLog: logLines,
    log: [
      ...(panel.log || []),
      ...logLines,
      `Total wounds to apply: ${woundsApplied}.`,
    ],
  });
}

export { annotatePool, stageNeed, stageModifier };
