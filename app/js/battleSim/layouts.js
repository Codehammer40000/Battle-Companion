/**
 * Terrain layouts for Battle Sim.
 */

import { pointInArea } from '../geometry.js';
import { SEASON_LAYOUTS } from './layoutData/season.js';
import { DIAGRAM_BOARDS } from './layoutData/diagrams.js';
import { SEARCH_AND_DESTROY_LAYOUT } from './layoutData/searchAndDestroy.js';
import { MEATGRINDER_1_LAYOUT } from './layoutData/meatgrinder1.js';
import { UNSTOPPABLE_FORCE_LAYOUT } from './layoutData/unstoppableForce.js';
import { PURGE_VS_TAKE_AND_HOLD_C_LAYOUT } from './layoutData/purgeVsTakeAndHoldC.js';
import { PRIORITY_ASSETS_VS_PRIORITY_ASSETS_B_LAYOUT } from './layoutData/priorityAssetsVsPriorityAssetsB.js';
import { PRIORITY_ASSETS_VS_TAKE_AND_HOLD_B_LAYOUT } from './layoutData/priorityAssetsVsTakeAndHoldB.js';
import { PRIORITY_ASSETS_VS_PURGE_THE_FOE_A_LAYOUT } from './layoutData/priorityAssetsVsPurgeTheFoeA.js';
import { loadCustomLayouts } from './layoutImport.js';
import { applyLayoutTransform, identityLayoutTransform } from './layoutTransform.js';

export const BLANK_LAYOUT = {
  id: 'blank',
  name: 'Blank Grid (60×44)',
  page: 0,
  width: 60,
  height: 44,
  deploymentZones: [],
  terrainAreas: [],
  terrainFeatures: [],
  objectives: [],
  measurements: { lines: [], labels: [] },
};

// Legacy converters sometimes assigned nearby walls to the same footprint.
// Restrict repair to the audited seven boards. Leave custom links alone.
function linkLegacyFeatures(layout) {
  const terrainFeatures=layout.terrainFeatures.map(f=>{
    const n=f.polygon.length;
    const centre=f.polygon.reduce((p,v)=>({x:p.x+v.x/n,y:p.y+v.y/n}),{x:0,y:0});
    const matches=layout.terrainAreas.filter(a=>pointInArea(centre,a));
    return matches.length===1?{...f,areaId:matches[0].id}:f;
  });
  const code=layout.source.match(/Rapid Ingress ([A-Z]{2}-[A-Z]{2}-[ABC])/)[1];
  const [x,y]=({'DI-PF-A':[60,0],'PF-PF-B':[34,0],'PF-TH-A':[0,25],'PF-TH-C':[30,0],
    'PA-PA-B':[45,0],'PA-TH-B':[30,0],'PA-PF-A':[0,22]})[code]||[30,0];
  return {...layout,terrainFeatures,centreLine:[{x,y},{x:60-x,y:44-y}],name:code+' · '+layout.name+' (legacy)'};
}

export const BUILTIN_LAYOUTS = [
  BLANK_LAYOUT,
  ...SEASON_LAYOUTS,
  ...[SEARCH_AND_DESTROY_LAYOUT,
  MEATGRINDER_1_LAYOUT,
  UNSTOPPABLE_FORCE_LAYOUT,
  PURGE_VS_TAKE_AND_HOLD_C_LAYOUT,
  PRIORITY_ASSETS_VS_PRIORITY_ASSETS_B_LAYOUT,
  PRIORITY_ASSETS_VS_TAKE_AND_HOLD_B_LAYOUT,
  PRIORITY_ASSETS_VS_PURGE_THE_FOE_A_LAYOUT].map(linkLegacyFeatures),
  ...DIAGRAM_BOARDS,
];

/** Built-in layouts only (no custom). Prefer getAllLayouts() for UI. */
export const BATTLE_LAYOUTS = BUILTIN_LAYOUTS;

export function getAllLayouts() {
  const customs = loadCustomLayouts();
  return [...BUILTIN_LAYOUTS, ...customs];
}

export function getLayoutById(id) {
  if (!id) return BLANK_LAYOUT;
  const customs = loadCustomLayouts();
  return (
    BUILTIN_LAYOUTS.find((l) => l.id === id) ||
    customs.find((l) => l.id === id) ||
    BLANK_LAYOUT
  );
}

/** Base layout + current flip/rotate orientation for map display & LoS. */
export function getActiveBattleLayout(battleMap) {
  const base = battleMap?.embedded?.id && battleMap.embedded.id === battleMap.layoutId
    ? battleMap.embedded : getLayoutById(battleMap?.layoutId || 'blank');
  return applyLayoutTransform(base, battleMap?.layoutTransform || identityLayoutTransform());
}
