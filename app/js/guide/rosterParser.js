/**
 * Parses BattleScribe / New Recruit roster export JSON.
 */

import { cleanRuleText } from './abilityMapper.js';
import { getCoreKeywordRuleIndex } from './coreKeywordRules.js';

const CONFIG_NAMES = new Set(['Battle Size', 'Detachment', 'Force Disposition', 'Show/Hide Options']);

function selectionPoints(sel) {
  return getPoints(sel.costs) + (sel.selections || []).reduce((n, child) => n + selectionPoints(child), 0);
}

function getPoints(costs) {
  const pts = (costs || []).find((c) => c.name === 'pts');
  return pts?.value ?? 0;
}

function getCategories(sel) {
  return (sel.categories || []).map((c) => c.name).filter(Boolean);
}

function isUnitEntry(sel) {
  if (CONFIG_NAMES.has(sel.name)) return false;
  if (sel.type === 'unit') return true;
  if (sel.type === 'model') {
    const cats = getCategories(sel);
    if (cats.includes('Configuration')) return false;
    if (cats.some((c) => ['Character', 'Epic Hero', 'Battleline', 'Infantry', 'Vehicle', 'Monster'].includes(c))) {
      return true;
    }
  }
  return false;
}

function countModels(sel) {
  let count = 0;
  for (const child of sel.selections || []) {
    if (child.type === 'model') {
      count += Math.max(1, child.number || 1);
    } else if (child.selections?.length) {
      count += countModels(child);
    }
  }
  if (count > 0) return count;
  if (sel.type === 'model') return Math.max(1, sel.number || 1);
  return 1;
}

function getProfileDescription(profile) {
  for (const c of profile.characteristics || []) {
    const name = (c.name || '').toLowerCase();
    if (name === 'description' || name === 'abilities' || name === 'ability') {
      const text = c.$text ?? c.value ?? '';
      if (text) return cleanRuleText(text);
    }
  }
  return '';
}

function isAbilityProfile(profile) {
  const type = (profile.typeName || '').toLowerCase();
  return type === 'abilities' || type === 'ability';
}

function collectProfileAbilities(sel, out = [], unitName = sel.name) {
  for (const profile of sel.profiles || []) {
    if (!isAbilityProfile(profile)) continue;
    const description = getProfileDescription(profile);
    if (!description && !profile.name) continue;
    out.push({
      id: profile.id || `${sel.id}-${profile.name}`,
      name: profile.name || 'Ability',
      description: description || profile.name,
      sourceSelection: unitName,
    });
  }
  for (const child of sel.selections || []) {
    collectProfileAbilities(child, out, unitName);
  }
  return out;
}

function collectRulesRecursive(sel, rules = []) {
  for (const r of sel.rules || []) {
    if (!r.description) continue;
    rules.push({
      id: r.id,
      name: r.name,
      description: cleanRuleText(r.description),
    });
  }
  for (const child of sel.selections || []) {
    collectRulesRecursive(child, rules);
  }
  return rules;
}

function dedupeByKey(items, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/** Merge weapons that share the same profile key, summing equipped model counts. */
function mergeWeaponsByKey(items, keyFn) {
  const map = new Map();
  for (const item of items || []) {
    const key = keyFn(item);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...item, count: Math.max(1, Number(item.count) || 1) });
      continue;
    }
    existing.count = (Number(existing.count) || 0) + Math.max(1, Number(item.count) || 1);
    if (!existing.sourceModel && item.sourceModel) existing.sourceModel = item.sourceModel;
  }
  return [...map.values()];
}

function weaponProfileKey(w, kind) {
  if (kind === 'melee') {
    return `${w.name}::${w.a}::${w.ws}::${w.s}::${w.ap}::${w.d}::${w.keywords || ''}`;
  }
  return `${w.name}::${w.range}::${w.a}::${w.bs}::${w.s}::${w.ap}::${w.d}::${w.keywords || ''}`;
}

function ruleIdentityKey(rule) {
  if (!rule) return '';
  if (rule.id) return `id:${rule.id}`;
  return `name:${String(rule.name || '').toLowerCase()}::${String(rule.description || '').slice(0, 80)}`;
}

/** Heuristic for army-wide rules embedded on unit entries (when force.rules is missing). */
export function isArmyWideRule(rule) {
  const name = String(rule?.name || '');
  const text = String(rule?.description || '');
  if (/^army rule$/i.test(name)) return true;
  return (
    /if your army faction/i.test(text) ||
    /if your army includes/i.test(text) ||
    /models in your army have/i.test(text) ||
    // e.g. Combat Doctrines: "friendly ADEPTUS ASTARTES units with this ability"
    /friendly [\w '-]+ units with this ability/i.test(text)
  );
}

/** Drop force/army-level rules that New Recruit also copies onto every datasheet. */
export function stripArmyRulesFromUnit(unit, armyRuleKeys) {
  if (!unit) return unit;
  const keys = armyRuleKeys instanceof Set ? armyRuleKeys : new Set(armyRuleKeys || []);
  const rules = (unit.rules || []).filter((r) => {
    if (keys.has(ruleIdentityKey(r))) return false;
    if (isArmyWideRule(r)) return false;
    return true;
  });
  const abilities = (unit.abilities || []).filter((a) => {
    if (keys.has(ruleIdentityKey(a))) return false;
    if (isArmyWideRule(a)) return false;
    return true;
  });
  return {
    ...unit,
    rules,
    abilities,
    keywordRules: indexKeywordRules(rules),
  };
}

const KEYWORD_SKIP = new Set([
  'Configuration',
  'Melee Weapon',
  'Ranged Weapon',
  'Extra Attacks Weapon',
  'Attacks Dx Weapon',
  'Torrent Weapon',
  'Imperium',
]);

function getProfileChars(profile) {
  const out = {};
  for (const c of profile.characteristics || []) {
    out[c.name] = String(c.$text ?? c.value ?? '').trim();
  }
  return out;
}

function isEmptyStat(value) {
  const v = String(value ?? '').trim();
  return !v || v === '-' || v === 'N/A';
}

function collectUnitStatProfiles(sel, out = []) {
  for (const profile of sel.profiles || []) {
    if (profile.typeName === 'Unit') {
      out.push({ name: profile.name, chars: getProfileChars(profile) });
    }
  }
  for (const child of sel.selections || []) {
    collectUnitStatProfiles(child, out);
  }
  return out;
}

function pickPrimaryStats(profiles, unitName) {
  if (!profiles.length) return {};
  const exact = profiles.find((p) => p.name === unitName);
  if (exact) return exact.chars;
  const squad = profiles.find((p) => p.name.includes(unitName) && !/sergeant|champion|leader/i.test(p.name));
  if (squad) return squad.chars;
  const nonSergeant = profiles.find((p) => !/sergeant|champion/i.test(p.name));
  return (nonSergeant || profiles[0]).chars;
}

/**
 * Collect weapon profiles with equipped model counts from New Recruit / BSData.
 * Prefer selection.number; for upgrades under a multi-model entry, never under-count
 * below the parent model.number (some exports leave upgrade.number at 1).
 */
function collectWeapons(sel, typeName, out = [], sourceModel = '', parentModelCount = null) {
  const modelName =
    sel.type === 'model' ? sel.name || sourceModel : sourceModel;
  const modelCountForChildren =
    sel.type === 'model' ? Math.max(1, Number(sel.number) || 1) : parentModelCount;
  const ownCount = Math.max(1, Number(sel.number) || 1);
  const equippedCount =
    sel.type === 'upgrade' && parentModelCount && parentModelCount > ownCount
      ? parentModelCount
      : ownCount;

  for (const profile of sel.profiles || []) {
    if (profile.typeName !== typeName) continue;
    const chars = getProfileChars(profile);
    out.push({
      name: profile.name,
      range: chars.Range || '',
      a: chars.A || '',
      bs: chars.BS || '',
      ws: chars.WS || '',
      s: chars.S || '',
      ap: chars.AP || '',
      d: chars.D || '',
      keywords: isEmptyStat(chars.Keywords) ? '' : chars.Keywords,
      count: equippedCount,
      sourceModel: modelName || sel.name || '',
    });
  }
  for (const child of sel.selections || []) {
    collectWeapons(child, typeName, out, modelName, modelCountForChildren);
  }
  return out;
}

/** Repair missing/stale weapon counts using modelComposition source rows. */
export function backfillWeaponCounts(unit) {
  if (!unit) return unit;
  const comp = Array.isArray(unit.modelComposition) ? unit.modelComposition : [];
  const fixList = (weapons) =>
    (weapons || []).map((w) => {
      const current = Math.max(0, Number(w.count) || 0);
      if (current > 1) return { ...w, count: current };
      let next = current > 0 ? current : 1;
      if (w.sourceModel && comp.length) {
        const row = comp.find(
          (c) =>
            c.name === w.sourceModel ||
            c.name?.includes(w.sourceModel) ||
            w.sourceModel.includes(c.name),
        );
        if (row && Number(row.count) > next) next = Number(row.count);
      }
      return { ...w, count: Math.max(1, next) };
    });
  return {
    ...unit,
    rangedWeapons: fixList(unit.rangedWeapons),
    meleeWeapons: fixList(unit.meleeWeapons),
  };
}

function collectAllKeywords(sel, out = new Set()) {
  for (const cat of sel.categories || []) {
    const name = cat.name || '';
    if (!name || name.startsWith('Faction:') || KEYWORD_SKIP.has(name)) continue;
    out.add(name);
  }
  for (const child of sel.selections || []) {
    collectAllKeywords(child, out);
  }
  return [...out];
}

function extractFnp(rules, abilities) {
  for (const rule of rules) {
    const m = rule.name?.match(/Feel No Pain\s*(\d+\+)/i);
    if (m) return m[1];
  }
  for (const ability of abilities) {
    if (/feel no pain/i.test(ability.name || '')) {
      const m = (ability.name + ' ' + ability.description).match(/(\d+\+)/);
      if (m) return m[1];
    }
    const m = (ability.description || '').match(/Feel No Pain\s*(\d+\+)/i);
    if (m) return m[1];
  }
  return '';
}

function buildUnitStats(charStats, rules, abilities) {
  const invulnAbility = abilities.find((a) => a.name === 'Invulnerable Save');
  let invuln = isEmptyStat(charStats.InSv) ? '' : charStats.InSv;
  if (!invuln && invulnAbility && !isEmptyStat(invulnAbility.description)) {
    invuln = invulnAbility.description;
  }

  const fnp = extractFnp(rules, abilities);
  const base = parseBaseSize(charStats.Base);

  return {
    M: charStats.M || '',
    T: charStats.T || '',
    Sv: charStats.Sv || '',
    W: charStats.W || charStats.Wounds || '',
    LD: charStats.LD || '',
    OC: charStats.OC || '',
    InSv: invuln,
    FNP: fnp,
    Base: base.label || '',
  };
}

export function formatUnitStatsLine(stats) {
  if (!stats) return '';
  const parts = [];
  if (!isEmptyStat(stats.M)) parts.push(`M ${stats.M}`);
  if (!isEmptyStat(stats.T)) parts.push(`T ${stats.T}`);
  if (!isEmptyStat(stats.Sv)) parts.push(`Sv ${stats.Sv}`);
  if (!isEmptyStat(stats.W)) parts.push(`W ${stats.W}`);
  if (!isEmptyStat(stats.LD)) parts.push(`LD ${stats.LD}`);
  if (!isEmptyStat(stats.OC)) parts.push(`OC ${stats.OC}`);
  if (!isEmptyStat(stats.InSv)) parts.push(`InSv ${stats.InSv}`);
  if (!isEmptyStat(stats.FNP)) parts.push(`FNP ${stats.FNP}`);
  if (!isEmptyStat(stats.Base)) parts.push(`Base ${stats.Base}`);
  return parts.join(' · ');
}

/** Parse New Recruit / datasheet Base characteristic (e.g. 40mm, ~40mm, Hull). */
export function parseBaseSize(raw) {
  if (raw == null) return { label: '', mm: 0, kind: '' };
  const label = String(raw).trim();
  if (!label || label === '-' || label.toUpperCase() === 'N/A') {
    return { label: '', mm: 0, kind: '' };
  }
  if (/hull/i.test(label)) return { label, mm: 0, kind: 'hull' };
  const oval = label.match(/([\d.]+)\s*(?:mm)?\s*[x×]\s*([\d.]+)\s*mm/i);
  if (oval) return { label, kind: 'oval', mm: Number(oval[2]) };
  const m = label.match(/~?\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (m) {
    const mm = Number(m[1]);
    return { label, mm: Number.isFinite(mm) && mm > 0 ? mm : 0, kind: 'round' };
  }
  const n = parseFloat(label);
  if (Number.isFinite(n) && n > 0) return { label: `${n}mm`, mm: n, kind: 'round' };
  return { label, mm: 0, kind: 'other' };
}

function majorityCompositionBase(comp) {
  if (!Array.isArray(comp) || !comp.length) return { label: '', mm: 0, kind: '' };
  const majority = [...comp].sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))[0];
  if (majority?.baseMm > 0 || majority?.baseLabel || majority?.baseKind === 'hull') {
    return {
      label: majority.baseLabel || (majority.baseMm ? `${majority.baseMm}mm` : ''),
      mm: Number(majority.baseMm) || 0,
      kind: majority.baseKind || (majority.baseMm > 0 ? 'round' : ''),
    };
  }
  return parseBaseSize(majority?.base);
}

export function getUnitBaseInfo(unit) {
  if (unit?.baseKind === 'hull' || (unit?.baseLabel && /hull/i.test(unit.baseLabel))) {
    return { label: unit.baseLabel || 'Hull', mm: 0, kind: 'hull' };
  }
  if (unit?.baseMm > 0) {
    return { label: unit.baseLabel || `${unit.baseMm}mm`, mm: unit.baseMm, kind: unit.baseKind || 'round' };
  }
  const fromComp = majorityCompositionBase(unit?.modelComposition);
  if (fromComp.mm > 0 || fromComp.kind === 'hull') return fromComp;
  return parseBaseSize(unit?.stats?.Base || unit?.baseLabel);
}

function parseWoundCharacteristic(w) {
  if (w == null) return 0;
  const raw = String(w).trim();
  if (!raw || raw === '-' || raw.toUpperCase() === 'N/A') return 0;
  const n = parseInt(raw.replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseWoundValue(w) {
  return parseWoundCharacteristic(w) || 1;
}

export { parseWoundValue };

function majorityCompositionWounds(comp) {
  if (!Array.isArray(comp) || !comp.length) return 0;
  const majority = [...comp].sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))[0];
  return parseWoundCharacteristic(majority?.wounds);
}

export function getUnitWoundsPerModel(unit) {
  const fromComp = majorityCompositionWounds(
    repairModelCompositionWounds(unit, unit?.modelComposition),
  );
  if (fromComp > 1) return fromComp;
  const fromStats = parseWoundCharacteristic(unit?.stats?.W ?? unit?.stats?.Wounds);
  if (fromStats > 0) return fromStats;
  if (fromComp > 0) return fromComp;
  if (unit?.woundsPerModel > 0) return unit.woundsPerModel;
  return 1;
}

export function getUnitInitialModelCount(unit) {
  const comp = repairModelCompositionWounds(unit, unit?.modelComposition);
  if (comp.length) {
    const n = comp.reduce((sum, c) => sum + Math.max(0, Number(c.count) || 0), 0);
    if (n > 0) return n;
  }
  if (unit?.initialModelCount > 0) return unit.initialModelCount;
  return Math.max(1, unit?.modelCount ?? 1);
}

/** Total wound capacity across mixed profiles (e.g. 4×3W + 1×6W). */
export function getUnitWoundCapacityFromUnit(unit) {
  const comp = repairModelCompositionWounds(unit, unit?.modelComposition);
  if (comp.length) {
    return comp.reduce(
      (sum, c) => sum + Math.max(0, Number(c.count) || 0) * Math.max(1, Number(c.wounds) || 1),
      0,
    );
  }
  return getUnitWoundsPerModel(unit) * getUnitInitialModelCount(unit);
}

/**
 * Models still alive given wounds taken against the unit.
 * Mixed profiles remove weakest models first when a model's full W is spent.
 */
export function getRemainingModelsFromUnit(unit, woundsTaken) {
  const dmg = Math.max(0, Number(woundsTaken) || 0);
  const comp = repairModelCompositionWounds(unit, unit?.modelComposition);
  if (comp.length) {
    const pools = [];
    for (const c of comp) {
      const w = Math.max(1, Number(c.wounds) || 1);
      const n = Math.max(0, Number(c.count) || 0);
      for (let i = 0; i < n; i++) pools.push(w);
    }
    if (!pools.length) return 0;
    pools.sort((a, b) => a - b);
    let remaining = dmg;
    let alive = pools.length;
    for (const w of pools) {
      if (remaining >= w) {
        remaining -= w;
        alive -= 1;
      } else {
        break;
      }
    }
    return Math.max(0, alive);
  }
  const w = getUnitWoundsPerModel(unit);
  const initial = getUnitInitialModelCount(unit);
  return Math.max(0, initial - Math.floor(dmg / w));
}

function getOwnUnitProfileChars(sel) {
  const profiles = [];
  for (const profile of sel.profiles || []) {
    if (profile.typeName === 'Unit') {
      profiles.push({ name: profile.name, chars: getProfileChars(profile) });
    }
  }
  if (!profiles.length) return {};
  return pickPrimaryStats(profiles, sel.name);
}

function getOwnUnitProfileWounds(sel) {
  const chars = getOwnUnitProfileChars(sel);
  return parseWoundCharacteristic(chars.W || chars.Wounds);
}

function getOwnUnitProfileBase(sel) {
  return parseBaseSize(getOwnUnitProfileChars(sel).Base);
}

function getModelWounds(sel, inheritedWounds) {
  const own = getOwnUnitProfileWounds(sel);
  if (own > 0) return own;
  const nestedProfiles = collectUnitStatProfiles(sel);
  if (nestedProfiles.length) {
    const chars = pickPrimaryStats(nestedProfiles, sel.name);
    const nested = parseWoundCharacteristic(chars.W || chars.Wounds);
    if (nested > 0) return nested;
  }
  if (inheritedWounds > 0) return inheritedWounds;
  return 1;
}

function getModelBase(sel, inheritedBase) {
  const own = getOwnUnitProfileBase(sel);
  if (own.mm > 0 || own.kind === 'hull') return own;
  const nestedProfiles = collectUnitStatProfiles(sel);
  if (nestedProfiles.length) {
    const chars = pickPrimaryStats(nestedProfiles, sel.name);
    const nested = parseBaseSize(chars.Base);
    if (nested.mm > 0 || nested.kind === 'hull') return nested;
  }
  if (inheritedBase?.mm > 0 || inheritedBase?.kind === 'hull') return inheritedBase;
  return { label: '', mm: 0, kind: '' };
}

/**
 * Repair composition that defaulted every model to 1W while the unit profile has W > 1.
 * New Recruit often puts the Unit W profile on the parent unit, not each child model.
 */
export function repairModelCompositionWounds(unit, composition) {
  const comp = Array.isArray(composition) ? composition : [];
  if (!comp.length) return comp;
  const unitW = parseWoundCharacteristic(unit?.stats?.W ?? unit?.stats?.Wounds);
  if (unitW <= 1) return comp;
  const allMissingOrOne = comp.every((c) => parseWoundCharacteristic(c.wounds) <= 1);
  if (!allMissingOrOne) return comp;
  return comp.map((c) => ({ ...c, wounds: unitW }));
}

/**
 * Per model-type composition under a unit selection (count + wounds + base each).
 * Used for multi-profile leader units like Hyperadapted Raveners.
 * Child models without their own Unit profile inherit W/Base from the parent unit.
 */
function collectModelComposition(sel, out = [], inheritedWounds = 0, inheritedBase = null) {
  const fallbackWounds = getOwnUnitProfileWounds(sel) || inheritedWounds;
  const ownBase = getOwnUnitProfileBase(sel);
  const fallbackBase =
    ownBase.mm > 0 || ownBase.kind === 'hull' ? ownBase : inheritedBase || { label: '', mm: 0, kind: '' };
  let found = false;
  for (const child of sel.selections || []) {
    if (child.type === 'model') {
      found = true;
      const count = Math.max(1, child.number || 1);
      const wounds = getModelWounds(child, fallbackWounds);
      const base = getModelBase(child, fallbackBase);
      const existing = out.find(
        (c) => c.name === child.name && c.wounds === wounds && (c.baseMm || 0) === (base.mm || 0),
      );
      if (existing) existing.count += count;
      else {
        out.push({
          name: child.name,
          count,
          wounds,
          baseLabel: base.label || '',
          baseMm: base.mm || 0,
          baseKind: base.kind || '',
        });
      }
    } else if (child.selections?.length) {
      const before = out.length;
      collectModelComposition(child, out, fallbackWounds, fallbackBase);
      if (out.length > before) found = true;
    }
  }
  if (!found && (sel.type === 'model' || sel.type === 'unit')) {
    const wounds = getModelWounds(sel, fallbackWounds);
    const base = getModelBase(sel, fallbackBase);
    const count =
      sel.type === 'model' ? Math.max(1, sel.number || 1) : Math.max(1, countModels(sel));
    out.push({
      name: sel.name,
      count,
      wounds,
      baseLabel: base.label || '',
      baseMm: base.mm || 0,
      baseKind: base.kind || '',
    });
  }
  return out;
}

export function indexKeywordRules(rules) {
  const index = {};
  for (const rule of rules || []) {
    if (!rule?.name || !rule.description) continue;
    index[rule.name] = { id: rule.id, name: rule.name, description: rule.description };
  }
  return index;
}

function normalizeKeywordLookupKey(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/:.*$/, '')
    .replace(/\s+\d+\+?\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findKeywordRule(keyword, ruleIndex) {
  if (!keyword || !ruleIndex) return null;
  const text = String(keyword).trim();
  if (!text) return null;
  if (ruleIndex[text]) return ruleIndex[text];

  const lower = text.toLowerCase();
  for (const [name, rule] of Object.entries(ruleIndex)) {
    if (name.toLowerCase() === lower) return rule;
  }

  const stripped = normalizeKeywordLookupKey(text);
  if (stripped) {
    for (const [name, rule] of Object.entries(ruleIndex)) {
      if (normalizeKeywordLookupKey(name) === stripped) return rule;
    }
  }

  let best = null;
  let bestLen = 0;
  for (const [name, rule] of Object.entries(ruleIndex)) {
    const nameLower = name.toLowerCase();
    const nameNorm = normalizeKeywordLookupKey(name);
    if (!nameLower) continue;
    // "Blast 1" / "Anti-fly 2+" / "Lethal Hits: non-Vehicle" → Blast / Anti / Lethal Hits
    if (
      (lower.startsWith(nameLower) || (stripped && stripped.startsWith(nameNorm))) &&
      name.length > bestLen
    ) {
      best = rule;
      bestLen = name.length;
    }
  }
  return best;
}

export function getUnitKeywordRules(unit) {
  if (unit?.keywordRules && typeof unit.keywordRules === 'object') return unit.keywordRules;
  return indexKeywordRules(unit?.rules);
}

/** Merge core glossary + army-wide + unit rules so keyword chips resolve even if roster omits text. */
export function buildKeywordRuleIndex(unit, army) {
  const core = {};
  for (const [name, rule] of Object.entries(getCoreKeywordRuleIndex())) {
    if (!rule?.name || !rule.description) continue;
    core[name] = {
      id: rule.id,
      name: rule.name,
      description: cleanRuleText(rule.description),
    };
  }
  return {
    ...core,
    ...indexKeywordRules(army?.armyRules || army?.forceRules || []),
    ...indexKeywordRules(army?.detachmentRules || []),
    ...getUnitKeywordRules(unit),
  };
}

const UNIT_ABILITY_RULE_PATTERNS = [/^feel no pain/i, /^deadly demise/i, /^deep strike/i];

const UNIT_DISPLAY_KEYWORD_PATTERNS = [/^deep strike/i];

export function isPromotedUnitAbilityRule(rule) {
  const name = rule?.name || '';
  if (!name || !rule?.description) return false;
  if (name === 'Leader' || name === 'Oath of Moment') return false;
  return UNIT_ABILITY_RULE_PATTERNS.some((pattern) => pattern.test(name));
}

/** Profile abilities plus unit-level rules like Feel No Pain and Deadly Demise. */
export function getUnitDisplayAbilities(unit) {
  const seen = new Set();
  const out = [];

  for (const item of [...(unit?.abilities || []), ...(unit?.rules || []).filter(isPromotedUnitAbilityRule)]) {
    const key = `${item.name}::${(item.description || '').slice(0, 80)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }

  return out;
}

export function unitHasDeepStrike(unit) {
  if ((unit?.keywords || []).some((k) => /^deep strike$/i.test(k))) return true;
  if ((unit?.rules || []).some((r) => /^deep strike/i.test(r.name))) return true;
  if ((unit?.abilities || []).some((a) => /^deep strike/i.test(a.name))) return true;
  return getUnitDisplayAbilities(unit).some((a) => /^deep strike/i.test(a.name));
}

/** Unit keywords plus ability keywords like Deep Strike from rules/abilities. */
export function getUnitDisplayKeywords(unit) {
  const keywords = new Set(unit?.keywords || []);

  for (const rule of unit?.rules || []) {
    if (UNIT_DISPLAY_KEYWORD_PATTERNS.some((pattern) => pattern.test(rule.name))) {
      keywords.add(rule.name);
    }
  }

  for (const ability of getUnitDisplayAbilities(unit)) {
    if (UNIT_DISPLAY_KEYWORD_PATTERNS.some((pattern) => pattern.test(ability.name))) {
      keywords.add(ability.name);
    }
  }

  return [...keywords];
}

function parseDetachmentEntry(detachmentChild) {
  let rules = (detachmentChild.rules || []).map((r) => ({
    id: r.id,
    name: r.name,
    description: cleanRuleText(r.description),
  }));

  const profileRules = collectProfileAbilities(detachmentChild, [], detachmentChild.name).map((a) => ({
    id: a.id,
    name: a.name,
    description: a.description,
  }));
  rules.push(...profileRules);

  for (const child of detachmentChild.selections || []) {
    rules.push(
      ...collectRulesRecursive(child).map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
      })),
    );
    rules.push(
      ...collectProfileAbilities(child, [], detachmentChild.name).map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
      })),
    );
  }

  rules = dedupeByKey(rules, (r) => r.id || `${r.name}::${r.description.slice(0, 80)}`);

  return {
    id: detachmentChild.id || '',
    name: detachmentChild.name || 'Detachment',
    entryId: detachmentChild.entryId || '',
    rules,
  };
}

function parseDetachmentsFromForce(force) {
  const detachments = [];

  for (const sel of force.selections || []) {
    if (sel.name === 'Detachment') {
      for (const child of sel.selections || []) {
        if (!child?.name) continue;
        detachments.push(parseDetachmentEntry(child));
      }
      continue;
    }

    const categories = getCategories(sel);
    if (categories.includes('Detachment') && sel.name !== 'Detachment') {
      detachments.push(parseDetachmentEntry(sel));
    }
  }

  return dedupeByKey(detachments, (d) => d.entryId || d.id || d.name);
}

export function normalizeArmyDetachments(army) {
  if (!army) return army;
  if (army.detachments?.length) return army;

  if (army.detachment || army.detachmentRules?.length) {
    return {
      ...army,
      detachments: [
        {
          id: 'legacy-detachment',
          name: army.detachment || 'Detachment',
          entryId: '',
          rules: army.detachmentRules || [],
        },
      ],
    };
  }

  return { ...army, detachments: [] };
}

export function normalizeArmy(army) {
  if (!army) return army;
  return normalizeArmyDetachments(normalizeArmyUnits(army));
}

export function normalizeArmyUnits(army) {
  if (!army?.units) return army;
  const existingArmyRules = [...(army.armyRules || army.forceRules || [])];
  const armyRuleKeys = new Set(existingArmyRules.map(ruleIdentityKey).filter(Boolean));
  // Promote army-wide rules still stuck on datasheets (older saved armies)
  const promoted = [];
  for (const u of army.units) {
    for (const r of [...(u.rules || []), ...(u.abilities || [])]) {
      if (!isArmyWideRule(r)) continue;
      const key = ruleIdentityKey(r);
      if (!key || armyRuleKeys.has(key)) continue;
      armyRuleKeys.add(key);
      promoted.push({ id: r.id, name: r.name, description: r.description });
    }
  }
  const armyRules = dedupeByKey(
    [...existingArmyRules, ...promoted],
    (r) => r.id || `${r.name}::${String(r.description || '').slice(0, 80)}`,
  );

  return {
    ...army,
    armyRules,
    forceRules: armyRules,
    defaultAttachments:
      army.defaultAttachments && typeof army.defaultAttachments === 'object'
        ? army.defaultAttachments
        : {},
    attachmentRoles:
      army.attachmentRoles && typeof army.attachmentRoles === 'object' ? army.attachmentRoles : {},
    units: army.units.map((u) => {
      const rawComp = Array.isArray(u.modelComposition) ? u.modelComposition : undefined;
      const modelComposition = rawComp ? repairModelCompositionWounds(u, rawComp) : undefined;
      const withComp = modelComposition ? { ...u, modelComposition } : { ...u };
      const stripped = stripArmyRulesFromUnit(withComp, armyRuleKeys);
      const initialModelCount = getUnitInitialModelCount(stripped);
      const baseInfo = getUnitBaseInfo(stripped);
      const withCounts = backfillWeaponCounts({
        ...stripped,
        modelComposition,
      });
      return {
        ...withCounts,
        woundsPerModel: getUnitWoundsPerModel(withCounts),
        initialModelCount,
        modelCount: initialModelCount,
        modelComposition,
        baseLabel: baseInfo.label || withCounts.baseLabel || '',
        baseMm: baseInfo.mm || withCounts.baseMm || 0,
        baseKind: baseInfo.kind || withCounts.baseKind || '',
        totalWounds: getUnitWoundCapacityFromUnit({ ...withCounts, initialModelCount }),
        keywordRules: withCounts.keywordRules || indexKeywordRules(withCounts.rules),
      };
    }),
  };
}

/**
 * New Recruit encodes Leader/Support attachments as associations on selections.
 * Leading / Supporting + action=group → leaderId attaches to bodyguardId.
 */
export function extractDefaultAttachments(force, units) {
  const unitIds = new Set((units || []).map((u) => u.id));
  const attachments = {};
  const roles = {};

  for (const sel of force?.selections || []) {
    if (!unitIds.has(sel.id)) continue;
    for (const assoc of sel.associations || []) {
      if ((assoc.action || '').toLowerCase() !== 'group') continue;
      const role = String(assoc.name || '').toLowerCase();
      if (role !== 'leading' && role !== 'supporting') continue;
      const bodyguardId = assoc.to;
      if (!bodyguardId || !unitIds.has(bodyguardId)) continue;
      attachments[sel.id] = bodyguardId;
      roles[sel.id] = role;
    }
  }

  return { attachments, roles };
}

function unitHasLeaderAbility(abilities, unitRules) {
  return abilities.some((a) => a.name === 'Leader') || unitRules.some((r) => r.name === 'Leader');
}

function unitHasSupport(abilities, unitRules, keywords) {
  if (keywords.some((k) => /^support$/i.test(k))) return true;
  if (abilities.some((a) => /^support$/i.test(a.name))) return true;
  return unitRules.some((r) => /^support$/i.test(r.name));
}

function parseUnit(sel) {
  const allRules = dedupeByKey(collectRulesRecursive(sel), (r) => r.id || `${r.name}::${r.description.slice(0, 80)}`);
  const abilities = dedupeByKey(collectProfileAbilities(sel, [], sel.name), (a) => `${a.name}::${a.description.slice(0, 80)}`);
  const allKeywords = collectAllKeywords(sel);
  const keywords = allKeywords.filter((c) => !c.startsWith('Faction:'));

  const armyWideRules = allRules.filter(isArmyWideRule);
  const unitRules = allRules.filter((r) => !isArmyWideRule(r));

  const statProfiles = collectUnitStatProfiles(sel);
  const charStats = pickPrimaryStats(statProfiles, sel.name);
  const stats = buildUnitStats(charStats, unitRules, abilities);
  const modelComposition = repairModelCompositionWounds(
    { stats },
    collectModelComposition(sel),
  );
  const compositionModels = modelComposition.reduce(
    (sum, c) => sum + Math.max(0, c.count),
    0,
  );
  const compositionWounds = modelComposition.reduce(
    (sum, c) => sum + Math.max(0, c.count) * Math.max(1, c.wounds),
    0,
  );
  // Prefer majority-profile W for "wounds per model" display helpers; capacity uses composition
  const majorityWounds =
    majorityCompositionWounds(modelComposition) || parseWoundValue(stats.W);
  // Prefer composition counts when present so single multi-wound models (Knights, etc.)
  // are not over-counted from nested roster selections.
  const modelCount = compositionModels > 0 ? compositionModels : countModels(sel);
  const baseInfo = (() => {
    const fromStats = parseBaseSize(stats.Base);
    if (fromStats.mm > 0 || fromStats.kind === 'hull') return fromStats;
    return majorityCompositionBase(modelComposition);
  })();

  const rangedWeapons = mergeWeaponsByKey(
    collectWeapons(sel, 'Ranged Weapons'),
    (w) => weaponProfileKey(w, 'ranged'),
  );
  const meleeWeapons = mergeWeaponsByKey(
    collectWeapons(sel, 'Melee Weapons'),
    (w) => weaponProfileKey(w, 'melee'),
  );

  const isLeader =
    unitHasLeaderAbility(abilities, unitRules) || keywords.some((k) => /^leader$/i.test(k));
  const isSupport = unitHasSupport(abilities, unitRules, keywords);

  return {
    id: sel.id,
    name: sel.name,
    type: sel.type,
    points: selectionPoints(sel),
    modelCount,
    initialModelCount: modelCount,
    woundsPerModel: majorityWounds || parseWoundValue(stats.W),
    modelComposition,
    baseLabel: baseInfo.label || '',
    baseMm: baseInfo.mm || 0,
    baseKind: baseInfo.kind || '',
    totalWounds: compositionWounds || majorityWounds * modelCount,
    keywords,
    stats,
    statsLine: formatUnitStatsLine(stats),
    rangedWeapons,
    meleeWeapons,
    abilities,
    rules: unitRules,
    keywordRules: indexKeywordRules(unitRules),
    armyWideRules,
    isWarlord: (sel.selections || []).some((s) => s.name === 'Warlord'),
    isLeader,
    isSupport,
    isAttached: isLeader || isSupport || keywords.includes('Captain'),
  };
}

export function parseRosterJson(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  const roster = data.roster;
  if (!roster?.forces?.[0]) {
    throw new Error('Invalid roster file: expected roster.forces[0]');
  }

  const force = roster.forces[0];
  const units = [];
  let battleSize = '';
  let forceDisposition = '';

  for (const sel of force.selections || []) {
    if (sel.name === 'Battle Size') {
      battleSize = sel.selections?.[0]?.name || '';
    }
    if (sel.name === 'Force Disposition') {
      forceDisposition = sel.selections?.[0]?.name || '';
    }
    if (isUnitEntry(sel)) {
      units.push(parseUnit(sel));
    }
  }

  const detachments = parseDetachmentsFromForce(force);
  const detachmentName = detachments[0]?.name || '';
  const detachmentRules = detachments.flatMap((d) => d.rules);

  const forceRules = (force.rules || []).map((r) => ({
    id: r.id,
    name: r.name,
    description: cleanRuleText(r.description),
  }));

  const armyRules = dedupeByKey(
    [...forceRules, ...units.flatMap((u) => u.armyWideRules || [])],
    (r) => r.id || `${r.name}::${r.description.slice(0, 80)}`,
  );
  const armyRuleKeys = new Set(armyRules.map(ruleIdentityKey));

  for (let i = 0; i < units.length; i++) {
    delete units[i].armyWideRules;
    // Keep Army Rule text under armyRules only — not once per unit in Reminder!
    units[i] = stripArmyRulesFromUnit(units[i], armyRuleKeys);
  }

  const { attachments: defaultAttachments, roles: attachmentRoles } = extractDefaultAttachments(
    force,
    units,
  );
  for (const unit of units) {
    const bodyguardId = defaultAttachments[unit.id];
    if (!bodyguardId) continue;
    unit.rosterAttachedTo = bodyguardId;
    unit.rosterAttachmentRole = attachmentRoles[unit.id] || null;
  }

  return {
    name: roster.name || force.name || 'Unnamed Army',
    faction: force.catalogueName || '',
    battleSize,
    detachment: detachmentName,
    detachments,
    forceDisposition,
    points: getPoints(roster.costs),
    pointsLimit: roster.costLimits?.[0]?.value ?? 0,
    units,
    defaultAttachments,
    attachmentRoles,
    armyRules,
    forceRules: armyRules,
    detachmentRules,
    raw: data,
  };
}
