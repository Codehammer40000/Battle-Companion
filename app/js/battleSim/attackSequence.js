/**
 * Interactive 40k attack sequence for Battle Map Pro — hit → wound (+ save later).
 * Works with guide roster weapons (a/bs/ws/s/ap/d) and unit stats (T/Sv/InSv).
 */

import {
  annotatePool,
  countPoolResults,
  createDicePool,
  createDie,
  gatherAttackDiceCount,
  keepSuccessfulDice,
  parseSkillValue,
  parseStatNumber,
  removeSelectedDice,
  requiredWoundRoll,
  rerollSelectedDice,
  roll2D6,
  rollD6,
  selectAllDice,
  toggleDieSelected,
} from '../dice.js';

export function createEmptyDicePanel() {
  return null;
}

function skillForWeapon(weapon, kind) {
  if (kind === 'melee') return parseSkillValue(weapon?.ws) || 4;
  return parseSkillValue(weapon?.bs) || 4;
}

export function buildAttackContext({
  attackerPlayer,
  attackerUnit,
  targetPlayer,
  targetUnit,
  weapon,
  weaponIndex,
  modelCount,
  kind = 'ranged',
}) {
  const attacksStat = weapon?.a || '1';
  const attackCount = gatherAttackDiceCount(attacksStat, modelCount);
  const needHit = skillForWeapon(weapon, kind);
  const strength = parseStatNumber(weapon?.s, 4);
  const toughness = parseStatNumber(targetUnit?.stats?.T, 4);
  const needWound = requiredWoundRoll(strength, toughness);
  return {
    mode: 'attack',
    kind,
    attackerPlayer,
    attackerUnitId: attackerUnit?.id || null,
    attackerName: attackerUnit?.name || 'Attacker',
    targetPlayer,
    targetUnitId: targetUnit?.id || null,
    targetName: targetUnit?.name || 'Target',
    weaponIndex,
    weaponName: weapon?.name || 'Weapon',
    weapon,
    attacksStat,
    modelCount,
    attackCount,
    strength,
    toughness,
    needHit,
    needWound,
    ap: parseStatNumber(weapon?.ap, 0) || 0,
    damage: weapon?.d || '1',
    save: parseSkillValue(targetUnit?.stats?.Sv) || 4,
    invuln: parseSkillValue(targetUnit?.stats?.InSv),
  };
}

export function openAttackDicePanel(context) {
  const pool = createDicePool(context.attackCount);
  return {
    open: true,
    mode: 'attack',
    stage: 'hit',
    modifier: 0,
    context,
    pool,
    summary: {
      gathered: context.attackCount,
      hits: 0,
      critHits: 0,
      wounds: 0,
      critWounds: 0,
    },
    log: [
      `Gathered ${context.attackCount} attack dice (${context.modelCount} models × A ${context.attacksStat}).`,
      `Hit on ${context.needHit}+ · ${context.attackerName} → ${context.targetName} with ${context.weaponName}.`,
    ],
  };
}

export function openBattleShockDicePanel({ player, unit, need }) {
  const ldNeed = need || parseSkillValue(unit?.stats?.LD) || 7;
  const a = rollD6();
  const b = rollD6();
  const total = a + b;
  const success = total >= ldNeed;
  return {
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
    pool: [
      { ...createDie(a), label: 'D6' },
      { ...createDie(b), label: 'D6' },
    ],
    summary: { total, success, need: ldNeed },
    log: [
      `Battle-shock test for ${unit?.name || 'unit'}: need ${ldNeed}+ on 2D6.`,
      `Rolled ${a}+${b}=${total} → ${success ? 'PASSED' : 'FAILED'}.`,
    ],
  };
}

export function openGenericDicePanel({ count = 1, need = 4, label = 'Roll' } = {}) {
  return {
    open: true,
    mode: 'generic',
    stage: 'test',
    modifier: 0,
    context: { need, label },
    pool: createDicePool(count),
    summary: {},
    log: [`${label}: ${count}D6, succeed on ${need}+ (mod applies; 1 fail / 6 crit).`],
  };
}

function withAnnotated(panel) {
  if (!panel) return null;
  const need =
    panel.stage === 'hit'
      ? panel.context.needHit
      : panel.stage === 'wound'
        ? panel.context.needWound
        : panel.context.need || 4;
  const { annotated, success, critical, fail, active } = countPoolResults(
    panel.pool,
    need,
    panel.modifier,
  );
  return {
    ...panel,
    pool: annotated,
    live: { need, success, critical, fail, active },
  };
}

export function refineDicePanel(panel) {
  return withAnnotated(panel);
}

export function dicePanelReducer(panel, action) {
  if (!panel && action.type !== 'DICE_OPEN_ATTACK' && action.type !== 'DICE_OPEN_LD' && action.type !== 'DICE_OPEN_GENERIC') {
    return panel;
  }

  switch (action.type) {
    case 'DICE_CLOSE':
      return null;

    case 'DICE_SET_MODIFIER': {
      const next = { ...panel, modifier: Number(action.modifier) || 0 };
      return withAnnotated(next);
    }

    case 'DICE_TOGGLE_DIE': {
      const next = { ...panel, pool: toggleDieSelected(panel.pool, action.dieId) };
      return withAnnotated(next);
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
        log: [...(panel.log || []), 'Removed selected dice from the pool.'],
      };
      return withAnnotated(next);
    }

    case 'DICE_REROLL_ALL': {
      const active = (panel.pool || []).filter((d) => !d.removed).length;
      const next = {
        ...panel,
        pool: createDicePool(active),
        log: [...(panel.log || []), `Rerolled all ${active} active dice.`],
      };
      return withAnnotated(next);
    }

    case 'DICE_ADVANCE_STAGE': {
      if (panel.mode === 'attack' && panel.stage === 'hit') {
        const need = panel.context.needHit;
        const { success, critical, annotated } = countPoolResults(panel.pool, need, panel.modifier);
        const kept = keepSuccessfulDice(annotated, need, panel.modifier);
        const next = {
          ...panel,
          stage: 'wound',
          modifier: 0,
          pool: kept.length ? kept : [],
          summary: {
            ...panel.summary,
            hits: success,
            critHits: critical,
          },
          log: [
            ...(panel.log || []),
            `${success} hit${success === 1 ? '' : 's'} (${critical} critical). Rolling to wound: S${panel.context.strength} vs T${panel.context.toughness} → ${panel.context.needWound}+.`,
          ],
        };
        return withAnnotated(next);
      }
      if (panel.mode === 'attack' && panel.stage === 'wound') {
        const need = panel.context.needWound;
        const { success, critical } = countPoolResults(panel.pool, need, panel.modifier);
        const next = {
          ...panel,
          stage: 'done',
          summary: {
            ...panel.summary,
            wounds: success,
            critWounds: critical,
          },
          log: [
            ...(panel.log || []),
            `${success} wound${success === 1 ? '' : 's'} (${critical} critical). Apply saves/damage on the table (Sv ${panel.context.save}+${panel.context.invuln ? ` / Inv ${panel.context.invuln}+` : ''}, AP ${panel.context.ap}, D ${panel.context.damage}).`,
          ],
        };
        return withAnnotated(next);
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

export { annotatePool, roll2D6 };
