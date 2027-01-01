import { actionStep, beginReaction, endReaction } from '../battleSim/reactions.js';
import { eligibleChargeTargets, chargeDistances, chargeFinishProblem, checkAttack, inSynapse } from '../battleSim/checks.js';
import { buildFullGuideFlow } from './phaseFlow.js';
import {
  parseRosterJson,
  normalizeArmy,
  getUnitInitialModelCount,
  getUnitWoundCapacityFromUnit,
  getUnitWoundsPerModel,
  getRemainingModelsFromUnit,
  getUnitDisplayKeywords,
  findKeywordRule,
  buildKeywordRuleIndex,
} from './rosterParser.js';
import { normalizeStratagemDeck } from './stratagemParser.js';
import {
  createEmptyBattleMap,
  mapUnitKey,
  buildDeployedModels,
  getStagingOrigin,
  boardSizeForLayout,
  getModelFootprint,
  ensureUniqueModelIds,
  migrateBattleMapModelIds,
  modelBelongsToUnit,
  unitIsFrame,
} from '../battleSim/battleMapState.js';
import { getLayoutById, getActiveBattleLayout } from '../battleSim/layouts.js';
import {
  identityLayoutTransform,
  nextTransformAfterOp,
  remapMapEntities,
  normalizeLayoutTransform,
} from '../battleSim/layoutTransform.js';
import { clearImportSession } from '../battleSim/layoutImport.js';
import { computeLosFromCombat } from '../battleSim/battleLos.js';
import {
  createEmptySession,
  generateRoomCode,
  parseBattleSnapshot,
} from '../battleSim/battleSession.js';
import {
  buildAttackContext,
  dicePanelReducer,
  openAttackDicePanel,
  openAdvanceDicePanel,
  openChargeDicePanel,
  openBattleShockDicePanel,
  openGenericDicePanel,
  refineDicePanel,
} from '../battleSim/attackSequence.js';

function recoverPosition(flow, data) {
  const i = data.stepIndex;
  const exact = flow.findIndex(s => s.instance && s.instance === data.phaseKey);
  if (exact >= 0) return exact;
  if (Number.isInteger(i) && flow[i] && (!data.currentStepId || flow[i].id === data.currentStepId)) return i;
  const matches = flow.filter(s => s.id === data.currentStepId);
  if (matches.length === 1) return flow.indexOf(matches[0]);
  if (data.started && data.currentStepId) throw Error('Ambiguous phase. Check the saved round before importing.');
  return 0;
}

function recoverBoard(map) {
  const board = migrateBattleMapModelIds({ ...createEmptyBattleMap(), ...map });
  const layout = board.embedded?.id === board.layoutId ? board.embedded : getLayoutById(board.layoutId);
  if (!layout || layout.id !== board.layoutId || !Array.isArray(layout.terrainAreas) ||
      !Array.isArray(layout.terrainFeatures) || !(layout.width > 0 && layout.height > 0)) {
    throw Error('Missing or invalid layout. Import the original layout first.');
  }
  return { ...board, embedded: layout.custom ? layout : null };
}

const STORAGE_KEY = 'wh40k-battle-guide-v2';

function emptyScore() {
  return { cp: 0, secondary: 0, primary: 0 };
}

function totalScore(s) {
  return s.secondary + s.primary + (s.ready || 0);
}

export function createInitialGuideState() {
  return {
    player1: { name: 'Player 1', army: null, score: emptyScore() },
    player2: { name: 'Player 2', army: null, score: emptyScore() },
    firstPlayer: 'player1',
    battleReady: { player1: false, player2: false },
    stratagems: { player1: [], player2: [] },
    stratagemSpent: { player1: {}, player2: {} },
    stratagemPanel: null,
    armyRulesPanel: null,
    helpGuide: { open: false, query: '', sectionId: null },
    deadUnits: { player1: [], player2: [] },
    unitWounds: { player1: {}, player2: {} },
    leaderAttachments: { player1: {}, player2: {} },
    woundKilledUnits: { player1: [], player2: [] },
    battleShocked: { player1: [], player2: [] },
    roundSnapshots: {},
    combat: null,
    flow: [],
    stepIndex: 0,
    completedSteps: {},
    cpAwarded: {},
    unitPhaseUsed: {},
    unitDetail: null,
    keywordRulePopup: null,
    started: false,
    viewMode: 'battleSim',
    battleMap: createEmptyBattleMap(),
    layoutImport: null,
    session: createEmptySession(),
    toast: null,
    dicePanel: null,
    appEdition: 'pro-v1',
  };
}

function clearMapLos(state) {
  if (!state.battleMap) return state;
  if (!state.battleMap.losPreview) return state;
  return {
    ...state,
    battleMap: { ...state.battleMap, losPreview: null },
  };
}

export function getDeadUnitIds(state, playerKey) {
  return new Set(state.deadUnits?.[playerKey] || []);
}

export function isUnitDead(state, playerKey, unitId) {
  return getDeadUnitIds(state, playerKey).has(unitId);
}

export function getUnitWoundsTaken(state, playerKey, unitId) {
  return state.unitWounds?.[playerKey]?.[unitId] ?? 0;
}

export function getUnitWoundCapacity(unit) {
  return getUnitWoundCapacityFromUnit(unit);
}

export function getRemainingModels(unit, woundsTaken) {
  return getRemainingModelsFromUnit(unit, woundsTaken);
}

/** Leader + bodyguard share one group when attached. Multiple leaders (e.g. Leader + Support) can attach to one bodyguard. */
export function unitIsSupport(unit) {
  if (unit?.isSupport) return true;
  if ((unit?.keywords || []).some((k) => /^support$/i.test(k))) return true;
  if ((unit?.abilities || []).some((a) => /^support$/i.test(a.name))) return true;
  return (unit?.rules || []).some((r) => /^support$/i.test(r.name));
}

export function unitCanLead(unit) {
  return !!unit?.isLeader || unitIsSupport(unit);
}

export function getLeadersOnBodyguard(leaderAttachments, bodyguardId) {
  const leaders = [];
  for (const [leaderId, attachedId] of Object.entries(leaderAttachments || {})) {
    if (attachedId === bodyguardId) leaders.push(leaderId);
  }
  return leaders;
}

export function canLeaderAttachTo(army, leaderAttachments, leaderId, bodyguardId) {
  if (!bodyguardId || !leaderId) return true;
  const leader = army?.units?.find((u) => u.id === leaderId);
  if (!leader) return false;
  if (unitIsSupport(leader)) return true;

  const otherOnBodyguard = getLeadersOnBodyguard(leaderAttachments, bodyguardId).filter((id) => id !== leaderId);
  const otherNonSupport = otherOnBodyguard.filter((id) => {
    const u = army.units.find((x) => x.id === id);
    return u && !unitIsSupport(u);
  });
  return otherNonSupport.length === 0;
}

export function getUnitGroupInfo(army, leaderAttachments, unitId) {
  const attachments = leaderAttachments || {};

  for (const [leaderId, attachedId] of Object.entries(attachments)) {
    if (attachedId === unitId && leaderId !== unitId) {
      const allLeaders = getLeadersOnBodyguard(attachments, unitId);
      return { groupId: unitId, unitIds: [unitId, ...allLeaders] };
    }
  }

  if (attachments[unitId]) {
    const bodyguardId = attachments[unitId];
    const allLeaders = getLeadersOnBodyguard(attachments, bodyguardId);
    return { groupId: bodyguardId, unitIds: [bodyguardId, ...allLeaders] };
  }

  const leadersHere = getLeadersOnBodyguard(attachments, unitId);
  if (leadersHere.length) {
    return { groupId: unitId, unitIds: [unitId, ...leadersHere] };
  }

  return { groupId: unitId, unitIds: [unitId] };
}

export function getCombatDisplayUnits(army, leaderAttachments, unitId) {
  const group = getUnitGroupInfo(army, leaderAttachments, unitId);
  return group.unitIds.map((id) => army?.units?.find((u) => u.id === id)).filter(Boolean);
}

export function isCombatActionStep(step) {
  if (!step?.player) return false;
  return step.id === `${step.player}-shoot` || step.id === `${step.player}-fight`;
}

export function getGroupStrengthStats(state, playerKey, groupInfo, army) {
  let totalInitialModels = 0;
  let totalRemainingModels = 0;
  let totalWoundCapacity = 0;
  let totalWoundsTaken = 0;
  let allDead = true;

  for (const id of groupInfo.unitIds) {
    const unit = army?.units?.find((u) => u.id === id);
    if (!unit) continue;
    const woundsTaken = getUnitWoundsTaken(state, playerKey, id);
    totalInitialModels += getUnitInitialModelCount(unit);
    totalRemainingModels += getRemainingModels(unit, woundsTaken);
    totalWoundCapacity += getUnitWoundCapacity(unit);
    totalWoundsTaken += woundsTaken;
    if (!isUnitDead(state, playerKey, id)) allDead = false;
  }

  return { totalInitialModels, totalRemainingModels, totalWoundCapacity, totalWoundsTaken, allDead };
}

export function isGroupBattleShockEligible(state, playerKey, groupInfo, army) {
  const stats = getGroupStrengthStats(state, playerKey, groupInfo, army);
  if (stats.allDead) return false;

  const startingModels = Math.max(0, stats.totalInitialModels);
  const capacity = Math.max(0, stats.totalWoundCapacity);
  if (startingModels <= 0 && capacity <= 0) return false;

  // Single-model units (Knights, vehicles, monsters, etc.): below half-strength by wounds.
  // Prefer this whenever the group starts as one model — including cases where an old
  // saved initialModelCount over-counted nested roster entries but composition is 1×NW.
  if (startingModels <= 1) {
    if (capacity <= 1) {
      // True 1W single model: destroyed when the wound is gone (handled as dead), not half-strength
      return false;
    }
    const remainingWounds = Math.max(0, capacity - stats.totalWoundsTaken);
    // At or below half starting wounds remaining
    return remainingWounds <= capacity / 2;
  }

  // Multi-model groups: at or below half starting model count (combined for leader + bodyguard)
  const halfStrength = Math.floor(startingModels / 2);
  return stats.totalRemainingModels <= halfStrength;
}

export function isGroupBattleShocked(state, playerKey, groupId) {
  return (state.battleShocked?.[playerKey] || []).includes(groupId);
}

export function groupMustTakeBattleShockTest(state, playerKey, groupInfo, army) {
  const stats = getGroupStrengthStats(state, playerKey, groupInfo, army);
  if (stats.allDead) return false;
  if (isGroupBattleShocked(state, playerKey, groupInfo.groupId)) return true;
  return isGroupBattleShockEligible(state, playerKey, groupInfo, army);
}

export function getBattleShockActivePlayer(state) {
  const step = state.flow[state.stepIndex];
  if (!step?.player) return null;
  // Coarse Command Phase (or legacy *-cmd-shock micro-step)
  if (step.phase === 'command' || step.id?.endsWith('-cmd-shock') || step.id?.endsWith('-cmd')) {
    return step.player === 'p1' ? 'player1' : 'player2';
  }
  return null;
}

function reorderForLeaderAttachment(units, leaderId, attachedId) {
  if (!attachedId) return units;
  const arr = [...units];
  const leaderIdx = arr.findIndex((u) => u.id === leaderId);
  const attachIdx = arr.findIndex((u) => u.id === attachedId);
  if (leaderIdx < 0 || attachIdx < 0) return arr;
  const [attached] = arr.splice(attachIdx, 1);
  const newLeaderIdx = arr.findIndex((u) => u.id === leaderId);
  arr.splice(newLeaderIdx + 1, 0, attached);
  return arr;
}

function applyWoundDeadState(state, playerKey, unitId, woundsTaken, capacity) {
  const deadSet = new Set(state.deadUnits?.[playerKey] || []);
  const woundKilled = new Set(state.woundKilledUnits?.[playerKey] || []);

  if (woundsTaken >= capacity) {
    deadSet.add(unitId);
    woundKilled.add(unitId);
  } else if (woundKilled.has(unitId)) {
    deadSet.delete(unitId);
    woundKilled.delete(unitId);
  }

  return {
    deadUnits: { ...(state.deadUnits || { player1: [], player2: [] }), [playerKey]: [...deadSet] },
    woundKilledUnits: { ...(state.woundKilledUnits || { player1: [], player2: [] }), [playerKey]: [...woundKilled] },
  };
}

export function snapshotScoreSlice(score) {
  return {
    secondary: score.secondary,
    primary: score.primary,
    total: totalScore(score),
  };
}

function captureRoundSnapshot(state, leavingStep) {
  const snapshots = { ...(state.roundSnapshots || {}) };
  const match = leavingStep?.id?.match(/^br(\d+)-end$/);
  if (match) {
    const round = parseInt(match[1], 10);
    snapshots[round] = {
      player1: snapshotScoreSlice(state.player1.score),
      player2: snapshotScoreSlice(state.player2.score),
    };
  }
  if (leavingStep?.id === 'battle-end' && !snapshots[5]) {
    snapshots[5] = {
      player1: snapshotScoreSlice(state.player1.score),
      player2: snapshotScoreSlice(state.player2.score),
    };
  }
  return snapshots;
}

function pruneSnapshotsAfterIndex(state, stepIndex) {
  const snapshots = { ...(state.roundSnapshots || {}) };
  for (const step of state.flow) {
    const match = step.id?.match(/^br(\d+)-end$/);
    if (!match) continue;
    const idx = state.flow.findIndex((s) => s.id === step.id);
    if (idx > stepIndex) delete snapshots[parseInt(match[1], 10)];
  }
  return snapshots;
}

function navigateSteps(state, nextIndex, fromIndex) {
  const leavingStep = state.flow[fromIndex];
  let roundSnapshots = captureRoundSnapshot(state, leavingStep);
  if (nextIndex < fromIndex) {
    roundSnapshots = pruneSnapshotsAfterIndex({ ...state, roundSnapshots }, nextIndex);
  }
  return roundSnapshots;
}

export function findUnitInArmy(army, unitId) {
  return army?.units?.find((u) => u.id === unitId) || null;
}

export function getUnitPhaseKey(step) {
  if (!step?.player || !step?.phase || !step?.round) return null;
  return `${step.player}-${step.phase}-${step.round}`;
}

export function isUnitChecklistStep(step) {
  return step?.player && ['movement', 'charge', 'shooting', 'fight'].includes(step.phase);
}

function flowPlayerToKey(player) {
  if (player === 'p1') return 'player1';
  if (player === 'p2') return 'player2';
  return null;
}

/** Clear charge move / chargedThisTurn at end of that player's turn (after Fight). */
function clearChargeFlagsForPlayer(battleMap, playerKey) {
  if (!battleMap?.unitsOnMap || !playerKey) return battleMap;
  let changed = false;
  const unitsOnMap = { ...battleMap.unitsOnMap };
  for (const [key, entry] of Object.entries(unitsOnMap)) {
    if (entry.player !== playerKey) continue;
    if (entry.chargeRoll == null && !entry.chargedThisTurn && !entry.chargeTarget) continue;
    unitsOnMap[key] = {
      ...entry,
      chargeRoll: null,
      chargedThisTurn: false,
      chargeTarget: null,chargeTargets:[],
    };
    changed = true;
  }
  return changed ? { ...battleMap, unitsOnMap } : battleMap;
}

function clearChargeFlagsIfNeeded(state, fromIndex, toIndex) {
  const nextStep = state.flow[toIndex];
  // End of that player's turn: flags no longer needed for Lance / charge move.
  if (nextStep?.id?.endsWith('-turn-end')) {
    const playerKey = flowPlayerToKey(nextStep.player);
    const battleMap = clearChargeFlagsForPlayer(clearChargeFlagsForPlayer(state.battleMap, playerKey),playerKey==='player1'?'player2':'player1');
    if (battleMap !== state.battleMap) return { ...state, battleMap };
  }
  return state;
}

function preserveStepIndex(state, flow) {
  const currentId = state.flow[state.stepIndex]?.instance;
  if (!currentId) return state.stepIndex;
  const idx = flow.findIndex((s) => s.instance === currentId);
  return idx >= 0 ? idx : state.stepIndex;
}

function isGainCoreCpStep(step) {
  if (!step) return false;
  if (step.id?.endsWith('-cmd-cp')) return true;
  // Coarse Command Phase step (map-first clock)
  return step.phase === 'command' && (step.id?.endsWith('-cmd') || /cmd-cp/.test(step.id || ''));
}

function awardCpForStepIndex(state, index) {
  const step = state.flow[index];
  if (!isGainCoreCpStep(step)) return state;
  const awardKey = String(index);
  if (state.cpAwarded?.[awardKey]) return state;

  // Both players gain 1 Core CP — reactive currency for the player whose turn it is not
  return {
    ...state,
    player1: {
      ...state.player1,
      score: { ...state.player1.score, cp: state.player1.score.cp + 1 },
    },
    player2: {
      ...state.player2,
      score: { ...state.player2.score, cp: state.player2.score.cp + 1 },
    },
    cpAwarded: { ...(state.cpAwarded || {}), [awardKey]: true },
  };
}

export function rebuildFlow(state) {
  const p1Name = state.player1.army?.name || state.player1.name;
  const p2Name = state.player2.army?.name || state.player2.name;
  const firstPlayer = state.firstPlayer || 'player1';
  // Reminder! uses getAllAbilitiesForStep at render time (no inject into flow steps)
  return buildFullGuideFlow(p1Name, p2Name, firstPlayer);
}

function syncBattleMapModels(state) {
  const battleMap = state.battleMap || createEmptyBattleMap();
  const unitsOnMap = { ...battleMap.unitsOnMap };
  let attachmentsByPlayer = {
    player1: { ...(state.leaderAttachments?.player1 || {}) },
    player2: { ...(state.leaderAttachments?.player2 || {}) },
  };
  let attachmentsChanged = false;
  let changed = false;

  const detachLeadersFromBodyguard = (player, bodyguardId) => {
    const attachments = attachmentsByPlayer[player] || {};
    let localChanged = false;
    for (const [leaderId, attachedId] of Object.entries(attachments)) {
      if (attachedId === bodyguardId) {
        delete attachments[leaderId];
        localChanged = true;
      }
    }
    if (localChanged) {
      attachmentsByPlayer = { ...attachmentsByPlayer, [player]: attachments };
      attachmentsChanged = true;
    }
  };

  /** Only when the bodyguard datasheet is gone from the army — not wound-killed. */
  const promoteSurvivingLeaders = (entry, bodyguardId) => {
    const army = state[entry.player]?.army;
    const byLeader = new Map();
    for (const m of entry.models || []) {
      const uid = m.unitId || bodyguardId;
      if (uid === bodyguardId) continue;
      const unit = army?.units?.find((u) => u.id === uid);
      if (!unit || isUnitDead(state, entry.player, uid)) continue;
      if (!byLeader.has(uid)) byLeader.set(uid, []);
      byLeader.get(uid).push({ ...m, unitId: uid });
    }

    for (const [leaderId, leaderModels] of byLeader.entries()) {
      const leaderKey = mapUnitKey(entry.player, leaderId);
      const existing = unitsOnMap[leaderKey];
      unitsOnMap[leaderKey] = {
        player: entry.player,
        unitId: leaderId,
        models: existing?.models?.length
          ? [...existing.models, ...leaderModels.filter((m) => !(existing.models || []).some((e) => e.id === m.id))]
          : leaderModels,
        anchor: existing?.anchor || entry.anchor || null,
      };
      changed = true;
    }
    detachLeadersFromBodyguard(entry.player, bodyguardId);
  };

  for (const [key, entry] of Object.entries(unitsOnMap)) {
    const army = state[entry.player]?.army;
    const bodyguard = army?.units?.find((u) => u.id === entry.unitId);
    // Datasheet removed from roster — split leaders off. Wound-killed bodyguards stay
    // on the map group with attachments intact so healing can restore models in place.
    if (!bodyguard) {
      promoteSurvivingLeaders(entry, entry.unitId);
      delete unitsOnMap[key];
      changed = true;
      continue;
    }

    let models = [...(entry.models || [])];
    let entryChanged = false;
    let anchor = entry.anchor || null;
    const rememberAnchorFrom = (list) => {
      const m = list?.[list.length - 1] || list?.[0];
      if (m && Number.isFinite(m.x) && Number.isFinite(m.y)) {
        anchor = { x: m.x, y: m.y };
      }
    };
    if (!anchor && models.length) rememberAnchorFrom(models);

    const group = getUnitGroupInfo(army, attachmentsByPlayer[entry.player], entry.unitId);
    const unitIds = [
      ...new Set([
        entry.unitId,
        ...(group.unitIds || []),
        ...models.map((m) => m.unitId).filter(Boolean),
      ]),
    ];

    for (const uid of unitIds) {
      const unit = army.units.find((u) => u.id === uid);
      const isOwn = (m) => (m.unitId || entry.unitId) === uid;
      const own = () => models.filter(isOwn);
      const others = () => models.filter((m) => !isOwn(m));

      // Leader models left on this blob after manual detach → promote to own map entry
      if (uid !== entry.unitId) {
        const attachedTo = attachmentsByPlayer[entry.player]?.[uid];
        if (attachedTo !== entry.unitId) {
          const leaderModels = own();
          if (leaderModels.length) {
            rememberAnchorFrom(leaderModels);
            models = others();
            entryChanged = true;
            const leaderKey = mapUnitKey(entry.player, uid);
            const existing = unitsOnMap[leaderKey];
            unitsOnMap[leaderKey] = {
              player: entry.player,
              unitId: uid,
              models: existing?.models?.length
                ? [
                    ...existing.models,
                    ...leaderModels.filter(
                      (m) => !(existing.models || []).some((e) => e.id === m.id),
                    ),
                  ]
                : leaderModels,
              anchor: existing?.anchor || anchor,
            };
            changed = true;
          }
          continue;
        }
      }

      // Unit missing from army: strip models; clear attachment only if leader datasheet gone
      if (!unit) {
        if (own().length) {
          rememberAnchorFrom(own());
          models = others();
          entryChanged = true;
        }
        if (uid !== entry.unitId) {
          const attachments = attachmentsByPlayer[entry.player] || {};
          if (attachments[uid] === entry.unitId) {
            delete attachments[uid];
            attachmentsByPlayer = { ...attachmentsByPlayer, [entry.player]: attachments };
            attachmentsChanged = true;
          }
        }
        continue;
      }

      // Wound-killed (0 wounds): hide models but KEEP leader↔bodyguard attachment
      if (isUnitDead(state, entry.player, uid)) {
        if (own().length) {
          rememberAnchorFrom(own());
          models = others();
          entryChanged = true;
        }
        continue;
      }

      const remaining = getRemainingModels(unit, getUnitWoundsTaken(state, entry.player, uid));
      const mine = own();

      if (mine.length > remaining) {
        if (remaining === 0) rememberAnchorFrom(mine);
        else rememberAnchorFrom(mine.slice(0, remaining));
        models = [...mine.slice(0, remaining), ...others()];
        entryChanged = true;
        continue;
      }

      if (mine.length < remaining) {
        const layout = getActiveBattleLayout(battleMap);
        const board = boardSizeForLayout(layout);
        const staging = getStagingOrigin(entry.player, board);
        const ref = mine[mine.length - 1] || others()[0];
        const ax = ref?.x ?? anchor?.x ?? staging.x;
        const ay = ref?.y ?? anchor?.y ?? staging.y;
        const added = [];
        for (let i = mine.length; i < remaining; i++) {
          // Attached multi-model leaders: index 0 is leader/support-sized
          let role = 'standard';
          if (uid !== entry.unitId) {
            role =
              i === 0
                ? unitIsSupport(unit)
                  ? 'support'
                  : 'leader'
                : 'standard';
          } else if (mine[0]?.role) {
            role = mine[0].role;
          }
          const footprint = getModelFootprint(unit, role);
          const step =
            Math.max(
              footprint.widthIn || 0,
              footprint.lengthIn || 0,
              (ref?.radiusIn || footprint.radiusIn) * 2,
            ) + 0.4;
          const n = i - mine.length + 1;
          const angle = n * 1.2;
          added.push({
            id: `${entry.player}:${uid}-m${i}`,
            unitId: uid,
            player: entry.player,
            role,
            ...footprint,
            x: ax + Math.cos(angle) * step,
            y: ay + Math.sin(angle) * step,
          });
        }
        models = [...mine, ...added, ...others()];
        rememberAnchorFrom(models);
        entryChanged = true;
      }
    }

    if (!anchor && models.length) rememberAnchorFrom(models);
    if (entryChanged || anchor !== entry.anchor) {
      unitsOnMap[key] = { ...entry, models, anchor: anchor || entry.anchor || null };
      changed = true;
    }
  }

  if (!changed && !attachmentsChanged) return state;
  const selectedGone = battleMap.selectedUnitKey && !unitsOnMap[battleMap.selectedUnitKey];
  return {
    ...state,
    leaderAttachments: attachmentsChanged
      ? {
          ...(state.leaderAttachments || { player1: {}, player2: {} }),
          player1: attachmentsByPlayer.player1,
          player2: attachmentsByPlayer.player2,
        }
      : state.leaderAttachments,
    battleMap: {
      ...battleMap,
      unitsOnMap,
      selectedUnitKey: selectedGone ? null : battleMap.selectedUnitKey,
      selectedModelId: selectedGone ? null : battleMap.selectedModelId,
    },
  };
}

function clearPlayerArmyExtras(state, playerKey) {
  const battleReady = { ...(state.battleReady || { player1: false, player2: false }), [playerKey]: false };
  const deadUnits = { ...(state.deadUnits || { player1: [], player2: [] }), [playerKey]: [] };
  const unitWounds = { ...(state.unitWounds || { player1: {}, player2: {} }), [playerKey]: {} };
  const leaderAttachments = { ...(state.leaderAttachments || { player1: {}, player2: {} }), [playerKey]: {} };
  const woundKilledUnits = { ...(state.woundKilledUnits || { player1: [], player2: [] }), [playerKey]: [] };
  const battleShocked = { ...(state.battleShocked || { player1: [], player2: [] }), [playerKey]: [] };
  let score = state[playerKey].score;
  if (state.battleReady?.[playerKey]) {
    score = { ...score, ready: 0 };
  }
  return { battleReady, deadUnits, unitWounds, leaderAttachments, woundKilledUnits, battleShocked, score };
}

function chargeNotice(state,message){
  return {...state,toast:{id:'charge-'+Date.now(),message,tone:'warn'}};
}

export function guideReducer(state, action) {
  const reaction=state.battleMap?.reaction;
  if(reaction){
    if(/^(NEXT_STEP|PREV_STEP|GOTO_STEP|FIGHT_CHOICE|SET_MAP_LAYOUT|MAP_WITHDRAW_UNIT|MAP_DEPLOY_UNIT|LOAD_ARMY|CLEAR_ARMY|SET_LEADER_ATTACHMENT|DICE_OPEN_ADVANCE|COMBAT_SELECT_ACTIVE|COMBAT_SELECT_TARGET)$/.test(action.type))
      return chargeNotice(state,'End the reaction before changing the table or phase.');
    if(action.type==='MAP_MOVE_MODELS' && (reaction.phase==='shooting'||reaction.key!==action.unitKey))
      return chargeNotice(state,'Only the reacting unit may move during a charge or fight.');
    if(action.type==='END_REACTION' && state.battleMap.pendingCharge)return chargeNotice(state,'Finish or cancel the charge move first.');
    if(action.type==='DICE_OPEN_ATTACK' && (reaction.phase==='charge' || reaction.key!==state.combat?.active?.player+':'+state.combat?.active?.unitId))return state;
    if(action.type==='DICE_OPEN_CHARGE' && (reaction.rolled||reaction.key!==(action.unitKey||state.battleMap.selectedUnitKey)))return state;
  }
  if(action.type==='BEGIN_REACTION')return beginReaction(state,action);
  if(action.type==='END_REACTION'){
    const next=endReaction(state);
    if(next===state)return state;
    return {...next,battleMap:{...next.battleMap,losPreview:computeLosFromCombat(next)}};
  }
  if(state.battleMap?.pendingCharge && /^(NEXT_STEP|PREV_STEP|GOTO_STEP|SET_MAP_LAYOUT|MAP_FLIP_HORIZONTAL|MAP_ROTATE_90|MAP_RESET_ORIENTATION|MAP_WITHDRAW_UNIT|MAP_ROTATE_MODEL|LOAD_ARMY|CLEAR_ARMY)$/.test(action.type))
    return chargeNotice(state,'Finish or cancel the pending charge first.');
  switch (action.type) {
    case 'LOAD_ARMY': {
      const army = normalizeArmy(parseRosterJson(action.json));
      const key = action.player;
      const extras = clearPlayerArmyExtras(state, key);
      // Seed Leader/Support attachments from New Recruit associations when present.
      const seededAttachments = { ...(army.defaultAttachments || {}) };
      const next = {
        ...state,
        battleReady: extras.battleReady,
        // Keep stratagem deck when replacing army roster — decks are uploaded separately.
        deadUnits: extras.deadUnits,
        unitWounds: extras.unitWounds,
        leaderAttachments: {
          ...extras.leaderAttachments,
          [key]: seededAttachments,
        },
        woundKilledUnits: extras.woundKilledUnits,
        battleShocked: extras.battleShocked,
        [key]: {
          ...state[key],
          army,
          name: army.name,
          score: extras.score,
        },
      };
      const flow = rebuildFlow(next);
      const battleMap = next.battleMap || createEmptyBattleMap();
      const unitsOnMap = { ...battleMap.unitsOnMap };
      for (const k of Object.keys(unitsOnMap)) {
        if (k.startsWith(`${key}:`)) delete unitsOnMap[k];
      }
      return {
        ...next,
        flow,
        stepIndex: preserveStepIndex(state, flow),
        battleMap: { ...battleMap, unitsOnMap, losPreview: null,
          spentShots:(battleMap.spentShots||[]).filter(id=>!id.startsWith(key+':')) },
      };
    }

    case 'CLEAR_ARMY': {
      const extras = clearPlayerArmyExtras(state, action.player);
      const next = {
        ...state,
        battleReady: extras.battleReady,
        deadUnits: extras.deadUnits,
        unitWounds: extras.unitWounds,
        leaderAttachments: extras.leaderAttachments,
        woundKilledUnits: extras.woundKilledUnits,
        battleShocked: extras.battleShocked,
        [action.player]: {
          ...state[action.player],
          army: null,
          name: action.player === 'player1' ? 'Player 1' : 'Player 2',
          score: extras.score,
        },
      };
      const flow = rebuildFlow(next);
      const battleMap = next.battleMap || createEmptyBattleMap();
      const unitsOnMap = { ...battleMap.unitsOnMap };
      for (const k of Object.keys(unitsOnMap)) {
        if (k.startsWith(`${action.player}:`)) delete unitsOnMap[k];
      }
      return {
        ...next,
        flow,
        stepIndex: preserveStepIndex(state, flow),
        battleMap: { ...battleMap, unitsOnMap, losPreview: null },
      };
    }

    case 'SET_PLAYER_NAME': {
      const next = { ...state, [action.player]: { ...state[action.player], name: action.value } };
      const flow = rebuildFlow(next);
      return { ...next, flow, stepIndex: preserveStepIndex(state, flow) };
    }

    case 'SET_FIRST_PLAYER': {
      if (action.player !== 'player1' && action.player !== 'player2') return state;
      const next = { ...state, firstPlayer: action.player };
      const flow = rebuildFlow(next);
      return { ...next, flow, stepIndex: preserveStepIndex(state, flow), cpAwarded: {} };
    }

    case 'SET_MISSION': {
      let next={...state,mission:action.mission};
      for(const award of action.awards||[]) {
        next=guideReducer(next,{type:'ADJUST_SCORE',...award});
      }
      return next;
    }
    case 'FIGHT_CHOICE': {
      const step=state.flow[state.stepIndex];
      if(step?.phase!=='fight')return state;
      const fight={key:step.instance,side:action.side,stage:action.stage};
      return {...state,combat:null,dicePanel:null,battleMap:{...state.battleMap,fight,selectedWeapon:null,selectedUnitKey:null,selectedModelId:null}};
    }
    case 'START_GAME': {
      const flow = rebuildFlow(state);
      let next = {
        ...state,
        flow,
        started: true,
        stepIndex: 0,
        completedSteps: {},
        cpAwarded: {},
        unitPhaseUsed: {},
        roundSnapshots: {},
      };
      next = awardCpForStepIndex(next, 0);
      return next;
    }

    case 'NEXT_STEP': {
      const step = state.flow[state.stepIndex];
      const completed = { ...state.completedSteps, [step?.instance || step?.id]: true };
      const nextIndex = Math.min(state.stepIndex + 1, state.flow.length - 1);
      const roundSnapshots = navigateSteps(state, nextIndex, state.stepIndex);
      let next = clearMapLos({
        ...state,
        stepIndex: nextIndex,
        completedSteps: completed,
        roundSnapshots,
        combat: null,
        dicePanel: null,
        battleMap:{...state.battleMap,selectedWeapon:null},
      });
      next = clearChargeFlagsIfNeeded(next, state.stepIndex, nextIndex);
      next = awardCpForStepIndex(next, nextIndex);
      return next;
    }

    case 'PREV_STEP': {
      const prevIndex = Math.max(0, state.stepIndex - 1);
      const roundSnapshots = navigateSteps(state, prevIndex, state.stepIndex);
      let next = clearMapLos({
        ...state,
        stepIndex: prevIndex,
        roundSnapshots,
        combat: null,
        dicePanel: null,
        battleMap:{...state.battleMap,selectedWeapon:null},
      });
      next = clearChargeFlagsIfNeeded(next, state.stepIndex, prevIndex);
      next = awardCpForStepIndex(next, prevIndex);
      return next;
    }

    case 'GOTO_STEP': {
      const gotoIndex = Math.max(0, Math.min(action.index, state.flow.length - 1));
      const roundSnapshots = navigateSteps(state, gotoIndex, state.stepIndex);
      let next = clearMapLos({
        ...state,
        stepIndex: gotoIndex,
        roundSnapshots,
        combat: null,
        dicePanel: null,
        battleMap:{...state.battleMap,selectedWeapon:null},
      });
      next = clearChargeFlagsIfNeeded(next, state.stepIndex, gotoIndex);
      next = awardCpForStepIndex(next, gotoIndex);
      return next;
    }

    case 'ADJUST_SCORE': {
      const { player, field, delta } = action;
      const score = { ...state[player].score };
      score[field] = Math.max(0, score[field] + delta);
      return { ...state, [player]: { ...state[player], score } };
    }

    case 'TOGGLE_BATTLE_READY': {
      const { player } = action;
      if (player !== 'player1' && player !== 'player2') return state;
      const wasReady = !!state.battleReady?.[player];
      const nextReady = !wasReady;
      const score = { ...state[player].score };
      score.ready = nextReady ? 10 : 0;
      return {
        ...state,
        battleReady: { ...(state.battleReady || { player1: false, player2: false }), [player]: nextReady },
        [player]: { ...state[player], score },
      };
    }

    case 'LOAD_STRATAGEMS': {
      const { player, deck } = action;
      if (player !== 'player1' && player !== 'player2') return state;
      const normalized = normalizeStratagemDeck(deck);
      return {
        ...state,
        stratagems: {
          ...(state.stratagems || { player1: [], player2: [] }),
          [player]: normalized,
        },
        stratagemSpent: {
          player1: { ...(state.stratagemSpent?.player1 || {}) },
          player2: { ...(state.stratagemSpent?.player2 || {}) },
          [player]: Object.fromEntries(Object.entries(state.stratagemSpent[player]).filter(([,v])=>v?.reaction)),
        },
        stratagemPanel: { player },
      };
    }

    case 'CLEAR_STRATAGEMS': {
      const { player } = action;
      if (player !== 'player1' && player !== 'player2') return state;
      return {
        ...state,
        stratagems: {
          ...(state.stratagems || { player1: [], player2: [] }),
          [player]: [],
        },
        stratagemSpent: {
          player1: { ...(state.stratagemSpent?.player1 || {}) },
          player2: { ...(state.stratagemSpent?.player2 || {}) },
          [player]: Object.fromEntries(Object.entries(state.stratagemSpent[player]).filter(([,v])=>v?.reaction)),
        },
      };
    }

    case 'OPEN_STRATAGEMS': {
      const { player } = action;
      if (player !== 'player1' && player !== 'player2') return state;
      return { ...state, stratagemPanel: { player }, armyRulesPanel: null };
    }

    case 'CLOSE_STRATAGEMS':
      return { ...state, stratagemPanel: null };

    case 'OPEN_ARMY_RULES': {
      const { player } = action;
      if (player !== 'player1' && player !== 'player2') return state;
      if (!state[player]?.army) return state;
      return { ...state, armyRulesPanel: { player }, stratagemPanel: null };
    }

    case 'CLOSE_ARMY_RULES':
      return { ...state, armyRulesPanel: null };

    case 'SHOW_TOAST': {
      const message = String(action.message || '').trim();
      if (!message) return state;
      return {
        ...state,
        toast: {
          id: `toast-${Date.now()}`,
          message,
          tone: action.tone === 'warn' || action.tone === 'good' ? action.tone : 'info',
        },
      };
    }

    case 'CLEAR_TOAST':
      if (action.expectId && state.toast?.id && state.toast.id !== action.expectId) return state;
      return { ...state, toast: null };

    case 'DICE_OPEN_ATTACK': {
      const active = state.combat?.active;
      const target = state.combat?.target;
      if (!active?.player || !active.unitId || !target?.player || !target.unitId) {
        return {
          ...state,
          toast: {
            id: `toast-${Date.now()}`,
            message: 'Select attacker and target on the map first.',
            tone: 'warn',
          },
        };
      }
      if(reaction?.mode==='overwatch'){
        const targetKey=target.player+':'+target.unitId;
        const enemy=chargeDistances(state,state.battleMap.unitsOnMap[reaction.key]).find(t=>t.key===targetKey);
        if(chargeDistances(state,state.battleMap.unitsOnMap[targetKey])[0]?.distance<=2.00001)
          return chargeNotice(state,'Select an unengaged target for Overwatch.');
        if(!enemy || enemy.distance>24.00001 || (reaction.targetKey && reaction.targetKey!==targetKey))
          return chargeNotice(state,'Overwatch requires one visible target within 24″.');
      }
      const army = state[active.player]?.army;
      const attachments = state.leaderAttachments?.[active.player] || {};
      const groupUnits = getCombatDisplayUnits(army, attachments, active.unitId);
      const targetUnit = findUnitInArmy(state[target.player]?.army, target.unitId);
      if (!groupUnits.length || !targetUnit) return state;

      const step = actionStep(state);
      const isFight = String(step?.id || '').endsWith('-fight') || step?.phase === 'fight';
      const kind = isFight ? 'melee' : 'ranged';

      // All weapons in the attached group (bodyguard + leaders), each with firer count
      const weapons = [];
      const check = action.override && reaction?.mode!=='overwatch' ? null : checkAttack(state);
      const boosted = isFight && inSynapse(state,active.player,active.unitId);
      const blocked = [];
      for (const u of groupUnits) {
        const list = isFight ? u.meleeWeapons || [] : u.rangedWeapons || [];
        const remaining = getRemainingModels(u, getUnitWoundsTaken(state, active.player, u.id));
        if (remaining <= 0 || isUnitDead(state, active.player, u.id)) continue;
        list.forEach((w, i) => {
          const equipped=Math.max(1,Number(w.count)||1);
          const test=check?.(u.id,w);
          const single=getUnitInitialModelCount(u)===1;
          const shotKey=/\bone[ -]shot\b/i.test(w.keywords||'') ? active.player+':'+u.id+':'+kind+':'+i : null;
          const fired=reaction?.mode==='overwatch' && reaction.fired?.includes(u.id+':'+i);
          const spent=fired || (shotKey && state.battleMap.spentShots?.includes(shotKey));
          if(spent || (test && !test.count)){
            const distance=Number.isFinite(test?.nearest)?' · '+test.nearest.toFixed(1)+'″ away':'';
            const reason=fired?'Already fired in this reaction':spent?'One Shot already spent':test.reason+distance;
            blocked.push({id:u.id,index:i,name:w.name,unit:u.name,reason,spent:!!spent});
            return;
          }
          const firers=single?equipped:Math.min(equipped,remaining,test?.count??Infinity);
          weapons.push({
            ...w,shotKey,indirect:!!test?.indirect,areaCover:!!test?.areaCover,
            s: boosted && Number(w.s) ? String(Number(w.s)+1) : w.s,
            count: firers,
            firers,
            unitId: u.id,
            unitName: u.name,
            weaponIndex: i,
            displayName: `${w.name} ×${firers} (${u.name})${boosted ? " · Synapse" : ""}`,
          });
        });
      }
      const choice = action.unitId ? action : state.battleMap.selectedWeapon;
      const failed = blocked.find(b=>b.id===choice?.unitId && b.index===Number(choice.weaponIndex)) ||
        (!weapons.length && blocked[0]);
      if(failed?.spent && choice?.unitId===failed.id && Number(choice.weaponIndex)===failed.index)
        return {...state,toast:{id:'spent-'+Date.now(),message:failed.name+' · '+failed.reason,tone:'warn'}};
      if(failed && !failed.spent && reaction?.mode==='overwatch')return chargeNotice(state,failed.reason+' · Overwatch needs direct visibility and weapon range.');
      if(failed && !failed.spent)return {...state,attackWarning:failed.reason};
      if (!weapons.length) {
        return {
          ...state,
          toast: {
            id: `toast-${Date.now()}`,
            message: blocked[0]?.reason || `No ${isFight ? 'melee' : 'ranged'} weapons on that unit.`,
            tone: 'warn',
          },
        };
      }

      const selected = state.battleMap?.selectedWeapon;
      let picked =
        Number.isInteger(Number(action.weaponIndex)) && action.unitId
          ? weapons.find(
              (w) => w.unitId === action.unitId && w.weaponIndex === Number(action.weaponIndex),
            )
          : null;
      if (!picked && selected?.unitId != null && Number.isInteger(selected.weaponIndex)) {
        picked = weapons.find(
          (w) => w.unitId === selected.unitId && w.weaponIndex === Number(selected.weaponIndex),
        );
      }

      const attackerUnit =
        findUnitInArmy(army, picked?.unitId) ||
        findUnitInArmy(army, active.unitId) ||
        groupUnits[0];
      const weapon = picked || null;
      const modelCount = weapon
        ? Math.max(1, Number(weapon.firers) || Number(weapon.count) || 1)
        : 1;

      const targetArmy = state[target.player]?.army;
      const targetAttachments = state.leaderAttachments?.[target.player] || {};
      const targetGroup = getUnitGroupInfo(targetArmy, targetAttachments, target.unitId);
      // Bodyguard first, then leaders — damage spills to leaders only after bodyguard models are gone
      const bodyguardId = targetGroup.groupId;
      const damageTargets = [];
      let targetModelCount = 0;
      const keywordSet = new Set();
      for (const id of targetGroup.unitIds) {
        const u = findUnitInArmy(targetArmy, id);
        if (!u) continue;
        for (const k of getUnitDisplayKeywords(u)) keywordSet.add(k);
        const capacity = getUnitWoundCapacity(u);
        const taken = getUnitWoundsTaken(state, target.player, id);
        const remainingModels = getRemainingModels(u, taken);
        if (remainingModels > 0) targetModelCount += remainingModels;
        if (isUnitDead(state, target.player, id) || capacity - taken <= 0) continue;
        const isLeader = id !== bodyguardId;
        damageTargets.push({
          unitId: id,
          name: u.name,
          woundsPerModel: getUnitWoundsPerModel(u),
          composition: u.modelComposition,
          stats: u.stats,
          woundCapacity: capacity,
          woundsTaken: taken,
          isLeader,
          isCharacter:
            isLeader ||
            !!u.isLeader ||
            (u.keywords || []).some((k) => /^character$/i.test(k)),
        });
      }
      if (!damageTargets.length) {
        damageTargets.push({
          unitId: targetUnit.id,
          name: targetUnit.name,
          woundsPerModel: getUnitWoundsPerModel(targetUnit),
          woundCapacity: getUnitWoundCapacity(targetUnit),
          woundsTaken: getUnitWoundsTaken(state, target.player, targetUnit.id),
          isLeader: false,
          isCharacter: false,
        });
        targetModelCount = Math.max(
          1,
          getRemainingModels(targetUnit, getUnitWoundsTaken(state, target.player, targetUnit.id)),
        );
        for (const k of getUnitDisplayKeywords(targetUnit)) keywordSet.add(k);
      }

      const context = buildAttackContext({
        attackerPlayer: active.player,
        attackerUnit,
        targetPlayer: target.player,
        targetUnit,
        weapon: weapon || weapons[0],
        weaponIndex: weapon?.weaponIndex ?? 0,
        weapons,
        modelCount: weapon ? modelCount : weapons[0]?.firers || 1,
        kind,
        deferWeaponPick: !weapon,
        damageTargets,
        targetKeywords: [...keywordSet],
        targetModelCount,
      });
      context.snapShot=reaction?.mode==='overwatch';
      if(context.snapShot)context.needHit=6;
      context.unavailable=blocked;
      context.coverBonus=!!context.weapon.areaCover && !context.weaponAbilities?.ignoresCover;
      context.indirect=!!context.weapon.indirect;
      return {...state,dicePanel:openAttackDicePanel(context,{deferRoll:true})};
    }

    case 'DICE_OPEN_LD': {
      const player = action.player;
      const unitId = action.unitId;
      const unit = findUnitInArmy(state[player]?.army, unitId);
      if (!unit) return state;
      return { ...state, dicePanel: refineDicePanel(openBattleShockDicePanel({ player, unit, count: inSynapse(state,player,unitId) ? 3 : 2 })) };
    }

    case 'DICE_OPEN_GENERIC': {
      return {
        ...state,
        dicePanel: refineDicePanel(
          openGenericDicePanel({
            count: action.count || 1,
            need: action.need || 4,
            label: action.label || 'Ad hoc roll',
          }),
        ),
      };
    }

    case 'DICE_OPEN_ADVANCE': {
      const panel=openAdvanceDicePanel(),key=state.battleMap.selectedUnitKey;
      const e=state.battleMap.unitsOnMap[key],step=state.flow[state.stepIndex];
      if(e && step?.phase==='movement' && combatSide(state)===e.player){
        panel.context.unitKey=key;
        panel.context.unitName=findUnitInArmy(state[e.player].army,e.unitId)?.name;
      }
      return {...state,dicePanel:panel};
    }
    case 'APPLY_ADVANCE':{
      const panel=state.dicePanel,map=state.battleMap,step=state.flow[state.stepIndex];
      const key=panel?.context.unitKey,e=map.unitsOnMap[key];
      if(!e||panel?.mode!=='advance'||step?.phase!=='movement')return state;
      return {...state,dicePanel:null,battleMap:{...map,unitsOnMap:{...map.unitsOnMap,[key]:{
        ...e,advanceRound:step.round,advanceInches:panel.live.advanceInches}}}};
    }

    case 'DICE_OPEN_CHARGE': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const unitKey = action.unitKey || battleMap.selectedUnitKey;
      const entry = unitKey ? battleMap.unitsOnMap?.[unitKey] : null;
      const player = action.player || entry?.player;
      const unitId = action.unitId || entry?.unitId;
      if (!player || !unitId) {
        return {
          ...state,
          toast: {
            id: `toast-${Date.now()}`,
            message: 'Select a unit on the map to roll a charge.',
            tone: 'warn',
          },
        };
      }
      const step=actionStep(state);
      if(!entry || step?.phase!=='charge' || entry.player!==combatSide(state))return chargeNotice(state,'Select a deployed unit from the acting army.');
      if(battleMap.pendingCharge)return chargeNotice(state,'Finish or cancel the pending charge first.');
      if(battleMap.declared?.[unitKey]===step.instance)return chargeNotice(state,'This unit already declared a charge.');
      if(!reaction && entry.advanceRound===step.round)return chargeNotice(state,'This unit advanced this turn.');
      const enemies=chargeDistances(state,entry);
      if(!enemies.length || enemies[0].distance>12.00001)return chargeNotice(state,'No enemy within 12″.');
      if(enemies[0].distance<=2.00001)return chargeNotice(state,'Already engaged. Select a different unit.');
      const unit=findUnitInArmy(state[player]?.army,unitId);
      const targets=eligibleChargeTargets(state,entry);
      if(!targets.length)return chargeNotice(state,'No eligible charge targets for this mode.');
      return {...state,battleMap:{...battleMap,...(reaction?{reaction:{...reaction,rolled:true}}:{}),declared:{...battleMap.declared,[unitKey]:step.instance}},
        dicePanel:openChargeDicePanel({player,unitId,unitName:unit.name,unitKey,cap:reaction?.mode==='fray'?6:null})};
    }
    case 'APPLY_CHARGE_ROLL': {
      const panel=state.dicePanel,map=state.battleMap;
      if(panel?.mode!=='charge'||map.pendingCharge)return state;
      const key=panel.context.unitKey,entry=map.unitsOnMap[key],roll=panel.live.chargeInches;
      if(!entry||entry.player!==combatSide(state))return state;
      const eligible=eligibleChargeTargets(state,entry).filter(t=>t.distance<=Math.min(12,roll)+.00001);
      const targets=[...new Set(action.targets||[])];
      if(!targets.length||targets.some(k=>!eligible.some(t=>t.key===k)))return chargeNotice(state,'Choose a reachable target first.');
      const pendingCharge={key,targets,origin:entry.models,roll};
      const models=entry.models.map(m=>({...m,chargeTravel:0}));
      return {...state,dicePanel:null,battleMap:{...map,pendingCharge,selectedUnitKey:key,
        unitsOnMap:{...map.unitsOnMap,[key]:{...entry,models,chargeRoll:roll,chargedThisTurn:false}}}};
    }
    case 'FINISH_CHARGE':
    case 'CANCEL_CHARGE': {
      const map=state.battleMap,c=map.pendingCharge;
      if(!c)return state;
      const entry=map.unitsOnMap[c.key],finish=action.type==='FINISH_CHARGE';
      const issue=finish&&chargeFinishProblem(state);
      if(issue)return chargeNotice(state,issue);
      const updated={...entry,models:finish?entry.models:c.origin,chargedThisTurn:finish,
        chargeTargets:finish?c.targets:[],chargeRoll:finish?c.roll:null};
      return {...state,battleMap:{...map,pendingCharge:null,unitsOnMap:{...map.unitsOnMap,[c.key]:updated}}};
    }

    case 'DICE_START_HITS': {
      const panel=state.dicePanel;
      if(panel?.stage!=='weapon')return state;
      const key=panel.context.weapon?.shotKey;
      const spent=state.battleMap.spentShots||[];
      if(key && spent.includes(key))return {...state,toast:{id:'spent-'+Date.now(),message:'One Shot already spent',tone:'warn'}};
      if(panel.context.indirect && !action.confirmIndirect)return chargeNotice(state,'Confirm eligibility for indirect fire.');
      const dicePanel=dicePanelReducer(panel,action);
      const map=state.battleMap;
      const updated=reaction?{...map,selectedWeapon:null,reaction:{...reaction,rolled:true,
        fired:[...(reaction.fired||[]),panel.context.weapon.unitId+':'+panel.context.weapon.weaponIndex],
        targetKey:panel.context.targetPlayer+':'+panel.context.targetUnitId}}:map;
      return {...state,dicePanel,battleMap:key?{...updated,spentShots:[...spent,key]}:updated};
    }
    case 'DICE_CLOSE':
    case 'DICE_FREE_ROLL':
    case 'DICE_SET_TARGET':
    case 'DICE_SELECT_GROUP':
    case 'DICE_SET_MODIFIER':
    case 'DICE_SET_POS':
    case 'DICE_TOGGLE_DIE':
    case 'DICE_REMOVE_DIE':
    case 'DICE_ADD_DIE':
    case 'DICE_SELECT_ALL':
    case 'DICE_REROLL_SELECTED':
    case 'DICE_REMOVE_SELECTED':
    case 'DICE_REROLL_ALL':
    case 'DICE_PICK_WEAPON':
    case 'DICE_RESOLVE_SUSTAINED':
    case 'DICE_SET_ATTACK_OPTION':
    case 'DICE_REROLL_FAILED':
    case 'DICE_ADVANCE_STAGE':
    case 'DICE_REROLL_LD':
      return { ...state, dicePanel: dicePanelReducer(state.dicePanel, action) };

    case 'OPEN_SESSION_PANEL':
      return {
        ...state,
        session: { ...(state.session || createEmptySession()), panelOpen: true },
        stratagemPanel: null,
        armyRulesPanel: null,
      };

    case 'CLOSE_SESSION_PANEL':
      return {
        ...state,
        session: { ...(state.session || createEmptySession()), panelOpen: false },
      };

    case 'HOST_SESSION': {
      const code = generateRoomCode(6);
      return {
        ...state,
        session: {
          ...(state.session || createEmptySession()),
          roomCode: code,
          role: 'host',
          panelOpen: true,
          label: action.label || state.session?.label || '',
        },
        toast: {
          id: `toast-${Date.now()}`,
          message: `Hosting room ${code}. Export a snapshot for your opponent.`,
          tone: 'good',
        },
      };
    }

    case 'JOIN_SESSION': {
      const code = String(action.roomCode || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 8);
      if (code.length < 4) {
        return {
          ...state,
          toast: {
            id: `toast-${Date.now()}`,
            message: 'Enter a valid room code (at least 4 characters).',
            tone: 'warn',
          },
        };
      }
      return {
        ...state,
        session: {
          ...(state.session || createEmptySession()),
          roomCode: code,
          role: 'guest',
          panelOpen: true,
          label: action.label || state.session?.label || '',
        },
        toast: {
          id: `toast-${Date.now()}`,
          message: `Joined room ${code}. Import the host snapshot to sync the table.`,
          tone: 'good',
        },
      };
    }

    case 'LEAVE_SESSION':
      return {
        ...state,
        session: createEmptySession(),
        toast: {
          id: `toast-${Date.now()}`,
          message: 'Back to local table.',
          tone: 'info',
        },
      };

    case 'SET_SESSION_LABEL':
      return {
        ...state,
        session: {
          ...(state.session || createEmptySession()),
          label: String(action.label || '').slice(0, 80),
        },
      };

    case 'MARK_SESSION_EXPORT':
      return {
        ...state,
        session: {
          ...(state.session || createEmptySession()),
          lastExportAt: new Date().toISOString(),
        },
      };

    case 'IMPORT_BATTLE_SNAPSHOT': {
      let snap;
      try {
        snap = parseBattleSnapshot(action.snapshot);
      } catch (err) {
        return {
          ...state,
          toast: {
            id: `toast-${Date.now()}`,
            message: err?.message || 'Could not import snapshot.',
            tone: 'warn',
          },
        };
      }
      try {
        const base = createInitialGuideState();
        const merged = {
          ...base,
          player1: {
            ...base.player1,
            ...snap.player1,
            score: { ...base.player1.score, ...(snap.player1?.score || {}) },
          },
          player2: {
            ...base.player2,
            ...snap.player2,
            score: { ...base.player2.score, ...(snap.player2?.score || {}) },
          },
          firstPlayer: snap.firstPlayer === 'player2' ? 'player2' : 'player1',
          battleReady: {
            player1: !!snap.battleReady?.player1,
            player2: !!snap.battleReady?.player2,
          },
          stratagems: {
            player1: normalizeStratagemDeck(snap.stratagems?.player1),
            player2: normalizeStratagemDeck(snap.stratagems?.player2),
          },
          stratagemSpent: {
            player1: snap.stratagemSpent?.player1 && typeof snap.stratagemSpent.player1 === 'object' ? snap.stratagemSpent.player1 : {},
            player2: snap.stratagemSpent?.player2 && typeof snap.stratagemSpent.player2 === 'object' ? snap.stratagemSpent.player2 : {},
          },
          deadUnits: {
            player1: Array.isArray(snap.deadUnits?.player1) ? snap.deadUnits.player1 : [],
            player2: Array.isArray(snap.deadUnits?.player2) ? snap.deadUnits.player2 : [],
          },
          unitWounds: {
            player1: snap.unitWounds?.player1 && typeof snap.unitWounds.player1 === 'object' ? snap.unitWounds.player1 : {},
            player2: snap.unitWounds?.player2 && typeof snap.unitWounds.player2 === 'object' ? snap.unitWounds.player2 : {},
          },
          leaderAttachments: {
            player1: snap.leaderAttachments?.player1 && typeof snap.leaderAttachments.player1 === 'object' ? snap.leaderAttachments.player1 : {},
            player2: snap.leaderAttachments?.player2 && typeof snap.leaderAttachments.player2 === 'object' ? snap.leaderAttachments.player2 : {},
          },
          woundKilledUnits: {
            player1: Array.isArray(snap.woundKilledUnits?.player1) ? snap.woundKilledUnits.player1 : [],
            player2: Array.isArray(snap.woundKilledUnits?.player2) ? snap.woundKilledUnits.player2 : [],
          },
          battleShocked: {
            player1: Array.isArray(snap.battleShocked?.player1) ? snap.battleShocked.player1 : [],
            player2: Array.isArray(snap.battleShocked?.player2) ? snap.battleShocked.player2 : [],
          },
          roundSnapshots: snap.roundSnapshots && typeof snap.roundSnapshots === 'object' ? snap.roundSnapshots : {},
          dicePanel: snap.dicePanel || null,
            history: Array.isArray(snap.history) ? snap.history : [],
            mission: snap.mission || null,
            combat: snap.combat && typeof snap.combat === 'object' ? snap.combat : null,
          stepIndex: typeof snap.stepIndex === 'number' ? snap.stepIndex : 0,
          completedSteps: snap.completedSteps || {},
          cpAwarded: snap.cpAwarded || {},
          unitPhaseUsed: snap.unitPhaseUsed || {},
          started: !!snap.started,
          battleMap:
            snap.battleMap && typeof snap.battleMap === 'object'
              ? recoverBoard(snap.battleMap)
              : createEmptyBattleMap(),
          session: {
            ...(state.session || createEmptySession()),
            roomCode: snap.session?.roomCode || state.session?.roomCode || null,
            role: state.session?.role === 'host' ? 'host' : snap.session?.role || state.session?.role || 'guest',
            panelOpen: false,
            label: snap.session?.label || state.session?.label || '',
            lastImportAt: new Date().toISOString(),
          },
          toast: {
            id: `toast-${Date.now()}`,
            message: 'Table synced from snapshot.',
            tone: 'good',
          },
        };
        for (const side of ['player1','player2']) {
          const score=merged[side].score;
          if (merged.battleReady[side] && score.ready == null) {
            score.ready = Math.min(10,score.primary);
            score.primary -= score.ready;
          }
        }
        merged.player1.army = normalizeArmy(merged.player1.army);
        merged.player2.army = normalizeArmy(merged.player2.army);
        merged.flow = rebuildFlow(merged);
        merged.stepIndex = recoverPosition(merged.flow, snap);
        return merged;
      } catch (error) {
        return { ...state, toast: { id: 'import-'+Date.now(), tone:'warn', message: error.message } };
      }
    }

    case 'SPEND_STRATAGEM': {
      const { player, stratagemId } = action;
      if (player !== 'player1' && player !== 'player2') return state;
      const id = String(stratagemId || '');
      const usageKey = (state.flow[state.stepIndex]?.instance || 'setup') + ':' + id;
      const strat = (state.stratagems?.[player] || []).find((s) => s.id === id);
      if (!strat) return state;
      const spentMap = state.stratagemSpent?.[player] || {};
      if (spentMap[usageKey]) return state;
      const cost = Math.max(0,(Number(strat.cp)||0)-(action.discount?1:0));
      const cp = state[player].score.cp;
      if (cp < cost) return state;
      return {
        ...state,
        [player]: {
          ...state[player],
          score: { ...state[player].score, cp: cp - cost },
        },
        stratagemSpent: {
          player1: { ...(state.stratagemSpent?.player1 || {}) },
          player2: { ...(state.stratagemSpent?.player2 || {}) },
          [player]: { ...spentMap, [usageKey]: {cost} },
        },
      };
    }

    case 'UNSPEND_STRATAGEM': {
      const { player, stratagemId } = action;
      if (player !== 'player1' && player !== 'player2') return state;
      const id = String(stratagemId || '');
      const usageKey = (state.flow[state.stepIndex]?.instance || 'setup') + ':' + id;
      const strat = (state.stratagems?.[player] || []).find((s) => s.id === id);
      if (!strat) return state;
      const spentMap = { ...(state.stratagemSpent?.[player] || {}) };
      if (!spentMap[usageKey] || spentMap[usageKey].reaction) return state;
      const cost = spentMap[usageKey].cost ?? Math.max(0, Number(strat.cp) || 0);
      delete spentMap[usageKey];
      return {
        ...state,
        [player]: {
          ...state[player],
          score: { ...state[player].score, cp: state[player].score.cp + cost },
        },
        stratagemSpent: {
          player1: { ...(state.stratagemSpent?.player1 || {}) },
          player2: { ...(state.stratagemSpent?.player2 || {}) },
          [player]: spentMap,
        },
      };
    }

    case 'OPEN_HELP_GUIDE':
      return {
        ...state,
        helpGuide: {
          open: true,
          query: state.helpGuide?.query || '',
          sectionId: state.helpGuide?.sectionId || null,
        },
      };

    case 'CLOSE_HELP_GUIDE':
      return {
        ...state,
        helpGuide: {
          open: false,
          query: state.helpGuide?.query || '',
          sectionId: state.helpGuide?.sectionId || null,
        },
      };

    case 'SET_HELP_GUIDE_QUERY':
      return {
        ...state,
        helpGuide: {
          open: true,
          query: String(action.query ?? ''),
          sectionId: state.helpGuide?.sectionId || null,
        },
      };

    case 'SET_HELP_GUIDE_SECTION':
      return {
        ...state,
        helpGuide: {
          open: true,
          query: state.helpGuide?.query || '',
          sectionId: action.sectionId || null,
        },
      };

    case 'REORDER_UNIT': {
      const { player, unitId, direction } = action;
      const army = state[player]?.army;
      if (!army?.units?.length || !unitId) return state;
      const units = [...army.units];
      const idx = units.findIndex((u) => u.id === unitId);
      if (idx < 0) return state;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= units.length) return state;
      [units[idx], units[swapIdx]] = [units[swapIdx], units[idx]];
      return {
        ...state,
        [player]: { ...state[player], army: { ...army, units } },
      };
    }

    case 'SET_LEADER_ATTACHMENT': {
      const { player, leaderId, attachedUnitId } = action;
      const army = state[player]?.army;
      if (!army || !leaderId) return state;

      const attachments = { ...(state.leaderAttachments?.[player] || {}) };
      if (attachedUnitId) {
        if (!canLeaderAttachTo(army, attachments, leaderId, attachedUnitId)) return state;
        attachments[leaderId] = attachedUnitId;
      } else {
        delete attachments[leaderId];
      }

      let units = [...army.units];
      if (attachedUnitId) units = reorderForLeaderAttachment(units, leaderId, attachedUnitId);

      let next = {
        ...state,
        leaderAttachments: { ...(state.leaderAttachments || { player1: {}, player2: {} }), [player]: attachments },
        [player]: { ...state[player], army: { ...army, units } },
      };

      // Attaching: drop standalone leader map entry so sync merges onto bodyguard only
      if (attachedUnitId && next.battleMap?.unitsOnMap) {
        const leaderKey = mapUnitKey(player, leaderId);
        const bodyKey = mapUnitKey(player, attachedUnitId);
        const unitsOnMap = { ...next.battleMap.unitsOnMap };
        delete unitsOnMap[leaderKey];
        next = {
          ...next,
          battleMap: {
            ...next.battleMap,
            unitsOnMap,
            selectedUnitKey:
              next.battleMap.selectedUnitKey === leaderKey ? bodyKey : next.battleMap.selectedUnitKey,
            selectedModelId:
              next.battleMap.selectedUnitKey === leaderKey ? null : next.battleMap.selectedModelId,
          },
        };
      }

      // If the bodyguard is already on the map, add/remove attached leader models
      return syncBattleMapModels(next);
    }

    case 'COMBAT_SELECT_ACTIVE': {
      const step = actionStep(state);
      if (!isCombatActionStep(step)) return state;
      const player = combatSide(state);
      const unitId = action.unitId;
      if (!unitId) return state;
      const wasActive = state.combat?.active?.unitId;
      const nextActive = wasActive === unitId ? null : unitId;
      const target = nextActive && wasActive === nextActive ? state.combat?.target : null;
      return {
        ...state,
        combat: {
          active: nextActive ? { player, unitId: nextActive } : null,
          target: target || null,
        },
      };
    }

    case 'COMBAT_SELECT_TARGET': {
      const step = actionStep(state);
      if (!isCombatActionStep(step)) return state;
      const activePlayer = combatSide(state);
      const enemyPlayer = activePlayer === 'player1' ? 'player2' : 'player1';
      const unitId = action.unitId;
      if (!unitId) return state;
      const current = state.combat?.target?.unitId;
      const nextTarget = current === unitId ? null : unitId;
      return {
        ...state,
        combat: {
          active: state.combat?.active || null,
          target: nextTarget ? { player: enemyPlayer, unitId: nextTarget } : null,
        },
      };
    }

    case 'APPLY_ALLOCATION': {
      const result=state.dicePanel?.applyResult;
      if (!result?.targetPlayer || !result.allocations?.length) return state;
      let next=state;
      for (const a of result.allocations) {
        if (a.woundsApplied>0) next=guideReducer(next,{type:'ADJUST_UNIT_WOUNDS',exact:true,player:result.targetPlayer,unitId:a.unitId,delta:a.woundsApplied});
      }
      return {...next,dicePanel:null};
    }

    case 'ADJUST_UNIT_WOUNDS': {
      const { player, unitId, delta } = action;
      const army = state[player]?.army;
      const unit = findUnitInArmy(army, unitId);
      if (!unit) return state;

      const deltaN = Number(delta) || 0;
      const attachments = state.leaderAttachments?.[player] || {};
      const group = getUnitGroupInfo(army, attachments, unitId);
      // Bodyguard first in group.unitIds; spill remaining positive damage to leaders after bodyguard is full
      const order =
        deltaN > 0 && !action.exact
          ? group.unitIds
          : [unitId];

      let remaining = deltaN;
      const woundsMap = { ...(state.unitWounds?.[player] || {}) };
      let deadUnits = state.deadUnits;
      let woundKilledUnits = state.woundKilledUnits;

      for (const id of order) {
        if (remaining === 0) break;
        const u = findUnitInArmy(army, id);
        if (!u) continue;
        const capacity = getUnitWoundCapacity(u);
        const current = woundsMap[id] ?? 0;
        if (remaining > 0) {
          const room = Math.max(0, capacity - current);
          if (room <= 0) continue;
          const apply = Math.min(room, remaining);
          const nextWounds = current + apply;
          woundsMap[id] = nextWounds;
          remaining -= apply;
          const dead = applyWoundDeadState(
            { ...state, deadUnits, woundKilledUnits },
            player,
            id,
            nextWounds,
            capacity,
          );
          deadUnits = dead.deadUnits;
          woundKilledUnits = dead.woundKilledUnits;
        } else {
          const nextWounds = Math.max(0, current + remaining);
          woundsMap[id] = nextWounds;
          remaining = 0;
          const dead = applyWoundDeadState(
            { ...state, deadUnits, woundKilledUnits },
            player,
            id,
            nextWounds,
            capacity,
          );
          deadUnits = dead.deadUnits;
          woundKilledUnits = dead.woundKilledUnits;
        }
      }

      return syncBattleMapModels({
        ...state,
        unitWounds: {
          ...(state.unitWounds || { player1: {}, player2: {} }),
          [player]: woundsMap,
        },
        deadUnits,
        woundKilledUnits,
      });
    }

    case 'TOGGLE_BATTLE_SHOCK': {
      const { player, groupId } = action;
      if (!player || !groupId) return state;
      const current = new Set(state.battleShocked?.[player] || []);
      if (current.has(groupId)) current.delete(groupId);
      else current.add(groupId);
      return {
        ...state,
        battleShocked: { ...(state.battleShocked || { player1: [], player2: [] }), [player]: [...current] },
      };
    }

    case 'TOGGLE_UNIT_DEAD': {
      const { player, unitId } = action;
      if (!player || !unitId) return state;
      const current = new Set(state.deadUnits?.[player] || []);
      const woundKilled = new Set(state.woundKilledUnits?.[player] || []);
      if (current.has(unitId)) {
        current.delete(unitId);
        woundKilled.delete(unitId);
      } else {
        current.add(unitId);
      }
      return syncBattleMapModels({
        ...state,
        deadUnits: { ...(state.deadUnits || { player1: [], player2: [] }), [player]: [...current] },
        woundKilledUnits: { ...(state.woundKilledUnits || { player1: [], player2: [] }), [player]: [...woundKilled] },
      });
    }

    case 'TOGGLE_UNIT_USED': {
      const step = state.flow[state.stepIndex];
      const phaseKey = getUnitPhaseKey(step);
      if (!phaseKey || !action.unitId) return state;
      const used = new Set(state.unitPhaseUsed?.[phaseKey] || []);
      if (used.has(action.unitId)) used.delete(action.unitId);
      else used.add(action.unitId);
      return {
        ...state,
        unitPhaseUsed: { ...(state.unitPhaseUsed || {}), [phaseKey]: [...used] },
      };
    }

    case 'OPEN_UNIT_DETAIL': {
      if (!action.player || !action.unitId) return state;
      return { ...state, unitDetail: { player: action.player, unitId: action.unitId }, keywordRulePopup: null };
    }

    case 'CLOSE_UNIT_DETAIL':
      return { ...state, unitDetail: null, keywordRulePopup: null };

    case 'SHOW_KEYWORD_RULE': {
      const { player, unitId, ruleName } = action;
      if (!player || !unitId || !ruleName) return state;
      const army = state[player]?.army;
      const unit = findUnitInArmy(army, unitId);
      if (!unit) return state;
      const rule = findKeywordRule(ruleName, buildKeywordRuleIndex(unit, army));
      if (!rule) return state;
      return { ...state, keywordRulePopup: { name: rule.name, description: rule.description } };
    }

    case 'CLOSE_KEYWORD_RULE':
      return { ...state, keywordRulePopup: null };

    case 'SET_VIEW_MODE': {
      // Map-only shell — ignore companion requests
      const battleMap = migrateBattleMapModelIds(state.battleMap || createEmptyBattleMap());
      return { ...state, viewMode: 'battleSim', battleMap };
    }

    case 'MAP_MIGRATE_MODEL_IDS': {
      const battleMap = migrateBattleMapModelIds(state.battleMap || createEmptyBattleMap());
      if (battleMap === state.battleMap) return state;
      return { ...state, battleMap };
    }

    case 'SET_MAP_LAYOUT': {
      const layout = getLayoutById(action.layoutId);
      const battleMap = {
        ...(state.battleMap || createEmptyBattleMap()),
        layoutId: layout.id,
        embedded: layout.custom ? layout : null,
        layoutTransform: identityLayoutTransform(),
        camera: { x: 0, y: 0, zoom: 1 },
        losPreview: null,
      };
      return { ...state, battleMap };
    }

    case 'OPEN_LAYOUT_IMPORT':
      clearImportSession();
      return {
        ...state,
        layoutImport: {
          open: true,
          riList: [],
          selectedRiId: '',
          title: '',
          error: null,
          status: null,
        },
      };

    case 'CLOSE_LAYOUT_IMPORT':
      clearImportSession();
      return { ...state, layoutImport: null };

    case 'LAYOUT_IMPORT_PARSED':
      return {
        ...state,
        layoutImport: {
          open: true,
          riList: action.riList || [],
          selectedRiId: action.selectedRiId || '',
          title: action.title || '',
          error: action.error || null,
          status: action.status || null,
        },
      };

    case 'CUSTOM_LAYOUT_DELETED': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const nextId = action.nextLayoutId || battleMap.layoutId;
      const layout = getLayoutById(nextId);
      return {
        ...state,
        battleMap: {
          ...battleMap,
          layoutId: layout.id,
        embedded: layout.custom ? layout : null,
          ...(battleMap.layoutId !== layout.id
            ? {
                layoutTransform: identityLayoutTransform(),
                camera: { x: 0, y: 0, zoom: 1 },
                losPreview: null,
              }
            : {}),
        },
        layoutImport: state.layoutImport?.open
          ? { ...state.layoutImport, status: 'Removed imported layout.' }
          : state.layoutImport,
      };
    }

    case 'MAP_ZOOM': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const zoom = Math.min(3, Math.max(0.35, (battleMap.camera?.zoom || 1) + (action.delta || 0)));
      return { ...state, battleMap: { ...battleMap, camera: { ...battleMap.camera, zoom } } };
    }

    case 'MAP_SET_CAMERA': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      return { ...state, battleMap: { ...battleMap, camera: { ...battleMap.camera, ...(action.camera || {}) } } };
    }

    case 'MAP_RESET_CAMERA': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      return { ...state, battleMap: { ...battleMap, camera: { x: 0, y: 0, zoom: 1 } } };
    }

    case 'MAP_FLIP_HORIZONTAL':
    case 'MAP_ROTATE_90': {
      const op = action.type === 'MAP_FLIP_HORIZONTAL' ? 'flipH' : 'rotate90';
      const battleMap = state.battleMap || createEmptyBattleMap();
      const active = getActiveBattleLayout(battleMap);
      const board = boardSizeForLayout(active);
      const remapped = remapMapEntities(
        battleMap.unitsOnMap,
        battleMap.specialMarkers,
        board.width,
        board.height,
        op,
      );
      const layoutTransform = nextTransformAfterOp(battleMap.layoutTransform, op);
      let next = {
        ...state,
        battleMap: {
          ...battleMap,
          layoutTransform,
          unitsOnMap: remapped.unitsOnMap,
          specialMarkers: remapped.specialMarkers,
          camera: { x: 0, y: 0, zoom: battleMap.camera?.zoom || 1 },
          losPreview: null,
        },
      };
      const step = actionStep(state);
      const isShoot =
        step && (step.phase === 'shooting' || String(step.id || '').includes('-shoot'));
      if (isShoot && state.combat?.active && state.combat?.target) {
        const los = computeLosFromCombat(next);
        next = { ...next, battleMap: { ...next.battleMap, losPreview: los } };
      }
      return next;
    }

    case 'MAP_RESET_ORIENTATION': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const ops = normalizeLayoutTransform(battleMap.layoutTransform).ops;
      if (!ops.length) return state;
      // Undo by remapping through inverse of each op in reverse... easier: re-apply
      // inverse ops. Inverse of rotate90 CW is rotate90 x3; inverse of flipH is flipH.
      let unitsOnMap = battleMap.unitsOnMap;
      let specialMarkers = battleMap.specialMarkers;
      let width = getActiveBattleLayout(battleMap).width ?? 60;
      let height = getActiveBattleLayout(battleMap).height ?? 44;
      for (let i = ops.length - 1; i >= 0; i--) {
        const op = ops[i];
        if (op === 'flipH') {
          const remapped = remapMapEntities(unitsOnMap, specialMarkers, width, height, 'flipH');
          unitsOnMap = remapped.unitsOnMap;
          specialMarkers = remapped.specialMarkers;
        } else if (op === 'rotate90') {
          // Inverse of 90 CW is 90 CCW = (x,y)->(y, W-x) with size swap, equiv three CW on current board
          for (let k = 0; k < 3; k++) {
            const remapped = remapMapEntities(unitsOnMap, specialMarkers, width, height, 'rotate90');
            unitsOnMap = remapped.unitsOnMap;
            specialMarkers = remapped.specialMarkers;
            const tmp = width;
            width = height;
            height = tmp;
          }
        }
      }
      return {
        ...state,
        battleMap: {
          ...battleMap,
          layoutTransform: identityLayoutTransform(),
          unitsOnMap,
          specialMarkers,
          camera: { x: 0, y: 0, zoom: 1 },
          losPreview: null,
        },
      };
    }

    case 'MAP_DEPLOY_UNIT': {
      const { player, unitId } = action;
      const army = state[player]?.army;
      const unit = army?.units?.find((u) => u.id === unitId);
      if (!unit || isUnitDead(state, player, unitId)) return state;

      const attachments = state.leaderAttachments?.[player] || {};
      const group = getUnitGroupInfo(army, attachments, unitId);
      const bodyguardId = group.groupId;
      const bodyguard = army.units.find((u) => u.id === bodyguardId);
      if (!bodyguard || isUnitDead(state, player, bodyguardId)) return state;

      const key = mapUnitKey(player, bodyguardId);
      const battleMap = state.battleMap || createEmptyBattleMap();
      if (battleMap.unitsOnMap?.[key]) return state;

      const layout = getActiveBattleLayout(battleMap);
      const board = boardSizeForLayout(layout);
      const staging = getStagingOrigin(player, board);
      const remaining = getRemainingModels(bodyguard, getUnitWoundsTaken(state, player, bodyguardId));
      const attachedLeaders = group.unitIds
        .filter((id) => id !== bodyguardId)
        .map((id) => army.units.find((u) => u.id === id))
        .filter((u) => u && !isUnitDead(state, player, u.id))
        .map((u) => ({
          ...u,
          _remainingModels: getRemainingModels(u, getUnitWoundsTaken(state, player, u.id)),
        }));

      const models = buildDeployedModels(bodyguard, player, remaining, staging, attachedLeaders);
      const preferredModel =
        models.find((m) => modelBelongsToUnit(m, unitId)) || models[0] || null;
      return {
        ...state,
        battleMap: {
          ...battleMap,
          unitsOnMap: {
            ...battleMap.unitsOnMap,
            [key]: { player, unitId: bodyguardId, models },
          },
          selectedUnitKey: key,
          selectedModelId: preferredModel?.id || null,
          selectedWeapon: null,
        },
      };
    }

    case 'MAP_WITHDRAW_UNIT': {
      const { player, unitId } = action;
      const army = state[player]?.army;
      const attachments = state.leaderAttachments?.[player] || {};
      const group = getUnitGroupInfo(army, attachments, unitId);
      const key = mapUnitKey(player, group.groupId);
      const battleMap = state.battleMap || createEmptyBattleMap();
      const unitsOnMap = { ...battleMap.unitsOnMap };
      delete unitsOnMap[key];
      return {
        ...state,
        battleMap: {
          ...battleMap,
          unitsOnMap,
          selectedUnitKey: battleMap.selectedUnitKey === key ? null : battleMap.selectedUnitKey,
          selectedModelId: battleMap.selectedUnitKey === key ? null : battleMap.selectedModelId,
          selectedWeapon: battleMap.selectedUnitKey === key ? null : battleMap.selectedWeapon,
          losPreview: null,
        },
      };
    }

    case 'MAP_SELECT_UNIT': {
      const { player, unitId } = action;
      const army = state[player]?.army;
      const attachments = state.leaderAttachments?.[player] || {};
      const group = getUnitGroupInfo(army, attachments, unitId);
      const key = mapUnitKey(player, group.groupId);
      const battleMap = state.battleMap || createEmptyBattleMap();
      if(reaction){
        if(key!==reaction.key && (player===reaction.player||reaction.phase==='charge'))return chargeNotice(state,'Finish the current reaction to switch units.');
        if(player!==reaction.player && reaction.mode==='overwatch' && reaction.targetKey && key!==reaction.targetKey)
          return chargeNotice(state,'Overwatch is locked to the first target.');
        if(state.dicePanel?.mode==='attack' && player!==reaction.player && group.groupId!==state.combat?.target?.unitId)
          return chargeNotice(state,'Close the attack tray before changing targets.');
      }
      let entry = battleMap.unitsOnMap?.[key];
      // Upgrade legacy Hull/vehicle circles to Frame rectangles when datasheet has Frame.
      if (entry?.models?.length && army?.units) {
        let footprintChanged = false;
        const models = entry.models.map((m) => {
          const u = army.units.find((x) => x.id === m.unitId);
          if (!u || m.shape !== 'circle' || (!unitIsFrame(u) && getModelFootprint(u).shape !== 'oval')) return m;
          footprintChanged = true;
          return {
            ...m,
            ...getModelFootprint(u, m.role || 'vehicle'),
            rotation: Number(m.rotation) || 0,
          };
        });
        if (footprintChanged) {
          entry = { ...entry, models };
        }
      }
      let modelId = action.modelId || null;
      if (!modelId && entry?.models?.length) {
        modelId =
          entry.models.find((m) => modelBelongsToUnit(m, unitId))?.id ||
          entry.models[0]?.id ||
          null;
      }

      const step = actionStep(state);
      const isCombat = isCombatActionStep(step) && entry;
      const stepPlayer = combatSide(state);
      const combat = isCombat
        ? {
            active:
              stepPlayer === player
                ? { player, unitId: group.groupId }
                : state.combat?.active || null,
            target:
              stepPlayer !== player
                ? { player, unitId: group.groupId }
                : state.combat?.target || null,
          }
        : state.combat;

      // Keep shooter's weapon-range pick when clicking enemies as targets (shoot/fight)
      const selectingTarget = isCombat && stepPlayer !== player;
      const sameUnitReselect = entry && battleMap.selectedUnitKey === key;
      const selectedWeapon = selectingTarget
        ? battleMap.selectedWeapon
        : sameUnitReselect
          ? battleMap.selectedWeapon
          : null;

      const unitsOnMap = entry
        ? { ...battleMap.unitsOnMap, [key]: entry }
        : battleMap.unitsOnMap;

      const next = {
        ...state,
        battleMap: {
          ...battleMap,
          unitsOnMap,
          selectedUnitKey: entry ? key : null,
          selectedModelId: entry ? modelId : null,
          selectedWeapon,
          losPreview: null,
        },
        combat,
      };

      const isShoot =
        step && (step.phase === 'shooting' || String(step.id || '').includes('-shoot'));
      if (isShoot && combat?.active && combat?.target) {
        const los = computeLosFromCombat(next);
        if (los) {
          next.battleMap = { ...next.battleMap, losPreview: los };
        }
      }
      return next;
    }

    case 'MAP_CLEAR_SELECTION': {
      if(reaction)return state;
      const battleMap = state.battleMap || createEmptyBattleMap();
      return {
        ...state,
        battleMap: {
          ...battleMap,
          selectedUnitKey: null,
          selectedModelId: null,
          selectedWeapon: null,
          losPreview: null,
        },
      };
    }

    case 'MAP_SELECT_WEAPON': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const next =
        action.weaponIndex == null
          ? null
          : {
              unitId: action.unitId,
              weaponIndex: Number(action.weaponIndex),
              player: action.player || null,
            };
      // Toggle off if same weapon clicked again
      const cur = battleMap.selectedWeapon;
      const same =
        cur &&
        next &&
        cur.player === next.player && cur.unitId === next.unitId &&
        cur.weaponIndex === next.weaponIndex;
      const selectedWeapon = same ? null : next;

      // Selecting a weapon during shoot/fight also sets that model group as the attacker
      let combat = state.combat;
      const step = actionStep(state);
      if (selectedWeapon && isCombatActionStep(step) && action.player && action.unitId) {
        const stepPlayer = combatSide(state);
        if (!stepPlayer || action.player === stepPlayer) {
          combat = {
            active: { player: action.player, unitId: getUnitGroupInfo(state[action.player]?.army, state.leaderAttachments?.[action.player] || {}, action.unitId).groupId },
            target: combat?.target || null,
          };
        }
      }

      return {
        ...state,
        combat,
        battleMap: {
          ...battleMap,
          selectedWeapon,
        },
      };
    }

    case 'SET_HULL': {
      const map=state.battleMap;
      const key=map.selectedUnitKey;
      const entry=map.unitsOnMap[key];
      if (!entry || ![action.widthIn,action.lengthIn].every(n=>Number.isFinite(n) && n>0 && n<=60)) return state;
      const models=entry.models.map(m=>m.id===map.selectedModelId && m.shape==='rect'
        ? {...m,widthIn:action.widthIn,lengthIn:action.lengthIn,radiusIn:Math.hypot(action.widthIn,action.lengthIn)/2,calibrated:true}
        : m);
      const next={...state,battleMap:{...map,unitsOnMap:{...map.unitsOnMap,[key]:{...entry,models}}}};
      next.battleMap.losPreview=computeLosFromCombat(next);
      return next;
    }

    case 'MAP_MOVE_MODELS': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const entry = battleMap.unitsOnMap?.[action.unitKey];
      if (!entry) return state;
      const moveMap = new Map((action.moves || []).map((m) => [m.id, m]));
      const charging=actionStep(state)?.phase==='charge';
      if(charging){
        const c=battleMap.pendingCharge;
        if(!c || c.key!==action.unitKey)return chargeNotice(state,'Roll and select charge targets before moving this unit.');
        for(const m of entry.models){
          const to=moveMap.get(m.id);
          if(to && (m.chargeTravel||0)+Math.hypot(m.x-to.x,m.y-to.y)>c.roll+.00001)
            return chargeNotice(state,'Move exceeds the '+c.roll+'″ charge budget.');
        }
      }
      const models = entry.models.map((m) => {
        const next = moveMap.get(m.id);
        if (!next) return m;
        const step=actionStep(state);
        const travelled=charging?{chargeTravel:(m.chargeTravel||0)+Math.hypot(m.x-next.x,m.y-next.y)}:step?.phase==='movement' ? {
          moveKey:step.instance,
          moved:(m.moveKey===step.instance?m.moved:0)+Math.hypot(m.x-next.x,m.y-next.y)
        } : {};
        return {...m,...travelled,x:next.x,y:next.y};
      });
      const next = {
        ...state,
        battleMap: {
          ...battleMap,
          unitsOnMap: { ...battleMap.unitsOnMap, [action.unitKey]: { ...entry, models } },
        },
      };
      const step = actionStep(state);
      const isShoot =
        step && (step.phase === 'shooting' || String(step.id || '').includes('-shoot'));
      if (isShoot && state.combat?.active && state.combat?.target) {
        const los = computeLosFromCombat(next);
        next.battleMap = { ...next.battleMap, losPreview: los };
      }
      return next;
    }

    case 'MAP_ROTATE_MODEL': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const unitKey = action.unitKey || battleMap.selectedUnitKey;
      const modelId = action.modelId || battleMap.selectedModelId;
      const entry = battleMap.unitsOnMap?.[unitKey];
      if (!entry || !modelId) return state;
      const army = state[entry.player]?.army;
      const absolute = Number(action.rotation);
      const delta = Number(action.delta);
      let changed = false;
      const models = entry.models.map((m) => {
        if (m.id !== modelId) return m;
        const unit = army?.units?.find((u) => u.id === m.unitId);
        let next = m;
        if (unitIsFrame(unit) && m.shape !== 'rect') {
          const footprint = getModelFootprint(unit, m.role || 'vehicle');
          next = { ...m, ...footprint, rotation: Number(m.rotation) || 0 };
          changed = true;
        }
        if (next.shape !== 'rect' && next.shape !== 'oval') return m;
        let rotation;
        if (Number.isFinite(absolute)) {
          rotation = ((absolute % 360) + 360) % 360;
        } else {
          const turn = Number.isFinite(delta) ? delta : 90;
          rotation = (((Number(next.rotation) || 0) + turn) % 360 + 360) % 360;
        }
        changed = true;
        return { ...next, rotation };
      });
      if (!changed) return state;
      const next = {
        ...state,
        battleMap: {
          ...battleMap,
          unitsOnMap: { ...battleMap.unitsOnMap, [unitKey]: { ...entry, models } },
          selectedUnitKey: unitKey,
          selectedModelId: modelId,
        },
      };
      const step = actionStep(state);
      const isShoot =
        step && (step.phase === 'shooting' || String(step.id || '').includes('-shoot'));
      if (isShoot && state.combat?.active && state.combat?.target) {
        const los = computeLosFromCombat(next);
        next.battleMap = { ...next.battleMap, losPreview: los };
      }
      return next;
    }

    case 'MAP_SET_LOS':
      return {
        ...state,
        battleMap: { ...(state.battleMap || createEmptyBattleMap()), losPreview: action.los || null },
      };

    case 'MAP_ADD_SPECIAL_MARKER': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const layout = getActiveBattleLayout(battleMap);
      const board = boardSizeForLayout(layout);
      const id = `special-${Date.now()}`;
      const marker = {
        id,
        name: action.name || 'Marker',
        x: board.width / 2,
        y: board.height / 2,
        radiusIn: 0.5,
      };
      return {
        ...state,
        battleMap: {
          ...battleMap,
          specialMarkers: [...(battleMap.specialMarkers || []), marker],
          selectedUnitKey: null,
          selectedModelId: id,
        },
      };
    }

    case 'MAP_SELECT_SPECIAL': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const id = action.id;
      if (!(battleMap.specialMarkers || []).some((m) => m.id === id)) return state;
      return {
        ...state,
        battleMap: {
          ...battleMap,
          selectedUnitKey: null,
          selectedModelId: id,
        },
      };
    }

    case 'MAP_MOVE_SPECIAL': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const specialMarkers = (battleMap.specialMarkers || []).map((m) =>
        m.id === action.id ? { ...m, x: action.x, y: action.y } : m,
      );
      return { ...state, battleMap: { ...battleMap, specialMarkers } };
    }

    case 'MAP_REMOVE_SPECIAL_MARKER': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      const id = action.id;
      const specialMarkers = (battleMap.specialMarkers || []).filter((m) => m.id !== id);
      return {
        ...state,
        battleMap: {
          ...battleMap,
          specialMarkers,
          selectedModelId: battleMap.selectedModelId === id ? null : battleMap.selectedModelId,
        },
      };
    }

    case 'SHOW_REMINDER': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      return {
        ...state,
        battleMap: {
          ...battleMap,
          reminderPopup: {
            name: action.name,
            description: action.description,
            unitName: action.unitName,
          },
        },
      };
    }

    case 'CLOSE_REMINDER': {
      const battleMap = state.battleMap || createEmptyBattleMap();
      return { ...state, battleMap: { ...battleMap, reminderPopup: null } };
    }

    case 'RESET_GAME':
      return createInitialGuideState();

    case 'RESTORE': {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return state;
        const saved = JSON.parse(raw);
        if (!saved?.player1 || !saved?.player2) return state;
        const base = createInitialGuideState();
        const merged = {
          ...base,
          player1: {
            ...base.player1,
            ...saved.player1,
            score: { ...base.player1.score, ...(saved.player1.score || {}) },
          },
          player2: {
            ...base.player2,
            ...saved.player2,
            score: { ...base.player2.score, ...(saved.player2.score || {}) },
          },
          firstPlayer: saved.firstPlayer === 'player2' ? 'player2' : 'player1',
          stepIndex: typeof saved.stepIndex === 'number' ? saved.stepIndex : 0,
          completedSteps: saved.completedSteps || {},
          cpAwarded: saved.cpAwarded || {},
          unitPhaseUsed: saved.unitPhaseUsed || {},
          battleReady: {
            player1: !!saved.battleReady?.player1,
            player2: !!saved.battleReady?.player2,
          },
          stratagems: {
            player1: normalizeStratagemDeck(saved.stratagems?.player1),
            player2: normalizeStratagemDeck(saved.stratagems?.player2),
          },
          stratagemSpent: {
            player1:
              saved.stratagemSpent?.player1 && typeof saved.stratagemSpent.player1 === 'object'
                ? saved.stratagemSpent.player1
                : {},
            player2:
              saved.stratagemSpent?.player2 && typeof saved.stratagemSpent.player2 === 'object'
                ? saved.stratagemSpent.player2
                : {},
          },
          stratagemPanel: null,
          armyRulesPanel: null,
          helpGuide: {
            open: false,
            query: '',
            sectionId: null,
          },
          deadUnits: {
            player1: Array.isArray(saved.deadUnits?.player1) ? saved.deadUnits.player1 : [],
            player2: Array.isArray(saved.deadUnits?.player2) ? saved.deadUnits.player2 : [],
          },
          unitWounds: {
            player1: saved.unitWounds?.player1 && typeof saved.unitWounds.player1 === 'object' ? saved.unitWounds.player1 : {},
            player2: saved.unitWounds?.player2 && typeof saved.unitWounds.player2 === 'object' ? saved.unitWounds.player2 : {},
          },
          leaderAttachments: {
            player1: saved.leaderAttachments?.player1 && typeof saved.leaderAttachments.player1 === 'object' ? saved.leaderAttachments.player1 : {},
            player2: saved.leaderAttachments?.player2 && typeof saved.leaderAttachments.player2 === 'object' ? saved.leaderAttachments.player2 : {},
          },
          woundKilledUnits: {
            player1: Array.isArray(saved.woundKilledUnits?.player1) ? saved.woundKilledUnits.player1 : [],
            player2: Array.isArray(saved.woundKilledUnits?.player2) ? saved.woundKilledUnits.player2 : [],
          },
          battleShocked: {
            player1: Array.isArray(saved.battleShocked?.player1) ? saved.battleShocked.player1 : [],
            player2: Array.isArray(saved.battleShocked?.player2) ? saved.battleShocked.player2 : [],
          },
          roundSnapshots:
            saved.roundSnapshots && typeof saved.roundSnapshots === 'object' ? saved.roundSnapshots : {},
          dicePanel: saved.dicePanel || null,
          history: Array.isArray(saved.history) ? saved.history : [],
          mission: saved.mission || null,
          combat: saved.combat && typeof saved.combat === 'object' ? saved.combat : null,
          started: !!saved.started,
          viewMode: 'battleSim',
          battleMap:
            saved.battleMap && typeof saved.battleMap === 'object'
              ? recoverBoard(saved.battleMap)
              : createEmptyBattleMap(),
          session: {
            ...createEmptySession(),
            roomCode: saved.session?.roomCode || null,
            role: ['solo', 'host', 'guest'].includes(saved.session?.role) ? saved.session.role : 'solo',
            label: saved.session?.label || '',
            panelOpen: false,
            lastExportAt: saved.session?.lastExportAt || null,
            lastImportAt: saved.session?.lastImportAt || null,
          },
          toast: null,
          appEdition: 'pro-v1',
        };
        for (const side of ['player1','player2']) {
          const score=merged[side].score;
          if (merged.battleReady[side] && score.ready == null) {
            score.ready = Math.min(10,score.primary);
            score.primary -= score.ready;
          }
        }
        merged.player1.army = normalizeArmy(merged.player1.army);
        merged.player2.army = normalizeArmy(merged.player2.army);
        merged.flow = rebuildFlow(merged);
        merged.stepIndex = recoverPosition(merged.flow, saved);
        return merged;
      } catch (_) {
        return state;
      }
    }

    case 'SAVE':
      try {
        const toSave = {
          ...state,
          player1: { ...state.player1, army: normalizeArmy(state.player1.army) },
          player2: { ...state.player2, army: normalizeArmy(state.player2.army) },
          flow: [],
          unitDetail: null,
          stratagemPanel: null,
          armyRulesPanel: null,
          toast: null,
          helpGuide: { open: false, query: '', sectionId: null },
          session: {
            ...(state.session || createEmptySession()),
            panelOpen: false,
          },
          phaseKey: state.flow[state.stepIndex]?.instance,
          currentStepId: state.flow[state.stepIndex]?.id || null,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
        return { ...state, saveFailed: false };
      } catch (_) {
        return { ...state, saveFailed: true };
      }

    default:
      return state;
  }
}

export function combatSide(state){
  if(state.battleMap?.reaction)return state.battleMap.reaction.player;
  const step=state.flow[state.stepIndex];
  const fight=state.battleMap?.fight;
  return step?.phase==='fight' && fight?.key===step.instance ? fight.side : flowPlayerToKey(step?.player);
}

export function getCurrentStep(state) {
  return state.flow[state.stepIndex] || null;
}

export function getProgress(state) {
  if (!state.flow.length) return 0;
  return Math.round((state.stepIndex / (state.flow.length - 1)) * 100);
}

export { totalScore };
