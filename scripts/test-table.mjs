import assert from 'node:assert/strict';
import { createInitialGuideState, guideReducer, rebuildFlow } from '../app/js/guide/guideState.js';
import { buildBattleSnapshot } from '../app/js/battleSim/battleSession.js';
import { getModelFootprint } from '../app/js/battleSim/battleMapState.js';
import { buildGroupWoundBuckets, openBattleShockDicePanel, dicePanelReducer } from '../app/js/battleSim/attackSequence.js';
import { checkAttack, gapInches, inSynapse } from '../app/js/battleSim/checks.js';
import { newDeck, primaryReference } from '../app/js/battleSim/mission.js';
import { remapMapEntities } from '../app/js/battleSim/layoutTransform.js';

const store=new Map();
globalThis.localStorage={getItem:k=>store.get(k), setItem:(k,v)=>store.set(k,v)};
const restore=snapshot=>guideReducer(createInitialGuideState(),{type:'IMPORT_BATTLE_SNAPSHOT',snapshot});
let checks=0;
for (const firstPlayer of ['player1','player2']) {
  const state={...createInitialGuideState(),firstPlayer,started:true,
    mission:{player1:newDeck('A\nB\nC','tactical')},
    dicePanel:openBattleShockDicePanel({unit:{name:'Test'},count:3})};
  state.flow=rebuildFlow(state);
  assert.equal(state.flow.length,86);
  for (const [i,step] of state.flow.entries()) {
    state.stepIndex=i;
    const snap=buildBattleSnapshot(state);
    assert.equal(guideReducer(state,{type:'SAVE'}).saveFailed,false);
    for (const result of [restore(JSON.stringify(snap)),guideReducer(createInitialGuideState(),{type:'RESTORE'})]) {
      assert.equal(result.stepIndex,i);
      assert.equal(result.flow[i].instance,step.instance);
      assert.deepEqual(result.mission,state.mission);
      assert.deepEqual(result.dicePanel.pool,state.dicePanel.pool);
      checks++;
    }
    delete snap.phaseKey;
    assert.equal(restore(snap).stepIndex,i);
  }
  assert.equal(dicePanelReducer(state.dicePanel,{type:'DICE_REROLL_LD'}).pool.length,3);
}
assert.equal(checks,344);
const oval=getModelFootprint({baseLabel:'120x92mm'});
assert.equal(oval.shape,'oval');
assert.equal(oval.lengthIn,120/25.4);
const model={x:10,y:10,radiusIn:1,unitId:'a',id:'m'};
const other={...model,x:14,unitId:'b',id:'n'};
assert.equal(gapInches(model,other),2);
assert.equal(remapMapEntities({u:{models:[{...model,...oval}]}},[],60,44,'rotate90').unitsOnMap.u.models[0].rotation,90);
const board=createInitialGuideState();
board.flow=[{phase:'shooting'}];
board.combat={active:{player:'player1',unitId:'a'},target:{player:'player2',unitId:'b'}};
board.battleMap.unitsOnMap={'player1:a':{player:'player1',unitId:'a',models:[model]},'player2:b':{player:'player2',unitId:'b',models:[other]}};
board.player1.army={armyRules:[{name:'Synapse'}],units:[{id:'a',keywords:['Synapse']}]};
assert.ok(inSynapse(board,'player1','a'));
assert.equal(checkAttack(board)('a',{range:'2"'}).count,1);
other.x+=0.01;
assert.equal(checkAttack(board)('a',{range:'2"'}).count,0);
const target={unitId:'a',composition:[{count:4,wounds:3},{count:1,wounds:6}],woundCapacity:18,woundsPerModel:3};
assert.deepEqual(buildGroupWoundBuckets([target]).map(m=>m.wounds),[3,3,3,3,6]);
assert.deepEqual(buildGroupWoundBuckets([{...target,woundsTaken:4}]).map(m=>m.wounds),[2,3,3,6]);
globalThis.localStorage.setItem=()=>{throw Error('quota')};
assert.equal(guideReducer(board,{type:'SAVE'}).saveFailed,true);
console.log(checks+' recovery cases passed, plus legacy saves, geometry, combat and storage checks');

import {readBoardFile} from '../app/js/battleSim/editor.js';
import {getAllLayouts} from '../app/js/battleSim/layouts.js';
import {moveWarning,incoherentUnits} from '../app/js/battleSim/checks.js';
import {resolveSaveProfile,createDie} from '../app/js/dice.js';
import {buildAttackContext,openAttackDicePanel} from '../app/js/battleSim/attackSequence.js';
for(const layout of getAllLayouts()) {
  const copy=readBoardFile(JSON.parse(JSON.stringify(layout)));
  assert.equal(copy.terrainAreas.length,layout.terrainAreas.length);
  assert.equal(copy.terrainFeatures.length,layout.terrainFeatures.length);
  for(const feature of copy.terrainFeatures)assert.ok(copy.terrainAreas.some(a=>a.id===feature.areaId));
}
assert.equal(resolveSaveProfile('5+','-3','6+').using,'invuln');
const weapon={name:'Test',bs:'3+',s:'4',d:'1',a:'1',ap:0,keywords:''};
const ctx=buildAttackContext({attackerUnit:{id:'a'},targetUnit:{id:'b',stats:{Sv:'4+'}},weapon});
const hit=openAttackDicePanel(ctx,{deferRoll:false});
const covered=dicePanelReducer(hit,{type:'DICE_SET_ATTACK_OPTION',key:'coverBonus',value:true});
assert.equal(covered.context.needHit,4);
assert.equal(covered.context.saveProfile.modifier,0);
const damageTargets=[
  {unitId:'b',stats:{Sv:'5+'},name:'Guard',woundsPerModel:1,woundCapacity:1},
  {unitId:'c',stats:{Sv:'2+'},name:'Leader',woundsPerModel:3,woundCapacity:3,isCharacter:true}
];
const saves={...hit,stage:'save',pool:[createDie(3),createDie(1)],context:{...ctx,damageTargets}};
const advance=panel=>dicePanelReducer(panel,{type:'DICE_ADVANCE_STAGE'});
const result=advance(saves);
assert.equal(result.summary.saved,1);
assert.equal(result.applyResult.woundsApplied,1);
assert.equal(result.applyResult.allocations[0].unitId,'b');
damageTargets[0].stats.FNP='5+';
const prevent=advance(saves);
assert.equal(prevent.stage,'fnp');
assert.equal(advance({...prevent,pool:[createDie(1)]}).summary.saved,1);
const movement={...board,flow:[{instance:'r1/p1-mov',phase:'movement',player:'p1'}]};
movement.player1.army.units[0].stats={M:'6"'};
const move=x=>({type:'MAP_MOVE_MODELS',unitKey:'player1:a',moves:[{id:'m',x,y:10}]});
const moved=guideReducer(movement,move(14));
assert.equal(moveWarning(moved,move(12)),'');
assert.ok(moveWarning(moved,move(11)));
assert.deepEqual(incoherentUnits(moved),[]);
const missionScore=guideReducer(board,{type:'SET_MISSION',mission:{},awards:[{player:'player1',field:'secondary',delta:4}]});
assert.equal(missionScore.player1.score.secondary,4);
const strat={...board,stratagems:{player1:[{id:'x',cp:2}]}};
strat.player1.score.cp=2;
const use={type:'SPEND_STRATAGEM',player:'player1',stratagemId:'x',discount:true};
const spent=guideReducer(strat,use);
assert.equal(spent.player1.score.cp,1);
assert.equal(guideReducer(spent,{...use,type:'UNSPEND_STRATAGEM'}).player1.score.cp,2);
console.log('Layout round trips, cover, ordered saves, FNP, movement, mission and CP tests passed');

const options=['Take and Hold','Purge the Foe','Reconnaissance','Priority Assets','Disruption'];
const paths=new Set();
for(const player1 of options)for(const player2 of options){
  const [title,path]=primaryReference({player1,player2},'player1');
  assert.ok(title);
  assert.match(path,/^[a-z-]+\/[a-z-]+$/);
  assert.deepEqual(primaryReference({player1:player2,player2:player1},'player2'),[title,path]);
  paths.add(path);
}
assert.equal(paths.size,25);
assert.equal(primaryReference({},'player1'),undefined);
assert.equal(primaryReference({player1:'Take and Hold',player2:'Disruption'},'player1')[0],'Determined Acquisition');

import { firstObstructionAlongRay, modelTouchesArea, buildMergedCentreAreaGroups } from '../app/js/battleSim/battleLos.js';
import { BUILTIN_LAYOUTS } from '../app/js/battleSim/layouts.js';
import { pointInArea } from '../app/js/geometry.js';
import { applyLayoutTransform } from '../app/js/battleSim/layoutTransform.js';
const footprint={id:'base',bounds:{x:10,y:3,w:10,h:6}};
const wall={id:'wall',areaId:'base',bounds:{x:15.123,y:4,w:.02,h:4},category:'dense'};
const shot=(x,end,y,category='dense',targetModel)=>firstObstructionAlongRay(
  {x,y},{x:end,y},{terrainAreas:[footprint],terrainFeatures:[{...wall,category}]},
  {x,y,radiusIn:.25},null,{targetModel});
assert.equal(shot(0,60,5).kind,'area');
assert.equal(shot(12,60,5).kind,'feature');
assert.equal(shot(60,12,5).kind,'feature');
assert.equal(shot(12,60,5,'light'),null);
assert.equal(shot(0,60,5,'light').kind,'area');
assert.equal(shot(0,12,5),null);
assert.equal(shot(0,60,10),null);
assert.equal(shot(0,21,3.5,'light',{x:20.5,y:3.5,radiusIn:.6}),null);
assert.ok(modelTouchesArea({x:9,y:4,radiusIn:1},footprint));
let checked=0;
for(const board of BUILTIN_LAYOUTS.slice(1)){
  for(const ops of [[],['rotate90','flipH']]){
    const l=applyLayoutTransform(board,{ops});
    if(l.diagram){
      assert.equal(l.terrainAreas.length,l.diagram<=7?6:5);
      assert.ok([...buildMergedCentreAreaGroups(l.terrainAreas).values()].every(set=>set.size===1),l.name);
    }
    for(const f of l.terrainFeatures){
      const center=f.polygon.reduce((r,p)=>({x:r.x+p.x/f.polygon.length,y:r.y+p.y/f.polygon.length}),{x:0,y:0});
      assert.deepEqual(l.terrainAreas.filter(a=>pointInArea(center,a)).map(a=>a.id),[f.areaId]);
      if(!ops.length)checked++;
    }
  }
}
assert.equal(checked,1488);
console.log('1488 feature links, transformed boards, 12 diagrams and footprint vs wall tests passed');

let free=guideReducer(createInitialGuideState(),{type:'DICE_OPEN_GENERIC'});
const freeAction=action=>{free=guideReducer(free,action);return free.dicePanel};
const quick=freeAction({type:'DICE_FREE_ROLL',count:120,faces:3,need:3});
assert.equal(quick.pool.length,120);
assert.ok(quick.pool.every(d=>d.value>=1 && d.value<=3 && d.faces===3));
assert.deepEqual(freeAction({type:'DICE_SET_TARGET',need:2}).pool.map(d=>d.value),quick.pool.map(d=>d.value));
assert.ok(freeAction({type:'DICE_SELECT_GROUP',group:'fails'}).pool.every(d=>d.selected===(d.value===1)));
const left=freeAction({type:'DICE_REMOVE_SELECTED'});
assert.equal(left.live.active,quick.pool.filter(d=>d.value!==1).length);
assert.equal(freeAction({type:'DICE_FREE_ROLL',count:9999,faces:6,need:4}).pool.length,200);
const ld=openBattleShockDicePanel({unit:{name:'Test'},need:7,count:2});
const changed=dicePanelReducer({...ld,summary:{success:false,total:2},pool:ld.pool.map(d=>({...d,value:5}))},{type:'DICE_SELECT_ALL'});
assert.equal(changed.summary.total,10);
assert.equal(changed.summary.success,true);
console.log('Dice pools, selection, target changes and Battle-shock totals passed');

import { extraAttacksFromAbilities, countPoolResults } from '../app/js/dice.js';
import { backfillWeaponCounts } from '../app/js/guide/rosterParser.js';
import { renderWeaponTable } from '../app/js/guide/weaponUi.js';
const bearer={player:'player1',unitId:'captain'};
const meleeRow=renderWeaponTable([{name:'Hammer',ws:'2+'}],'melee',{},bearer,{selectableRange:true});
assert.match(meleeRow,/data-action="map-select-weapon" data-player="player1" data-unit-id="captain"/);
const weapons=backfillWeaponCounts({modelComposition:[{name:'Marine',count:5}],
  rangedWeapons:[{sourceModel:'Marine',count:1},{sourceModel:'Marine'}]});
assert.deepEqual(weapons.rangedWeapons.map(w=>w.count),[1,5]);
assert.equal(extraAttacksFromAbilities({blast:2},{firers:2,targetModels:11}).extra,8);
assert.equal(countPoolResults([1,2,3,4,5,6].map(n=>createDie(n)),2,1,'test',null,6).success,1);
console.log('Melee selection, equipment counts, Blast and indirect hit floor passed');

const season=BUILTIN_LAYOUTS.filter(l=>l.number && l.pair);
assert.equal(season.length,45);
assert.equal(new Set(season.map(l=>l.id)).size,45);
for(const l of season){
  assert.deepEqual(season.filter(x=>x.pair.join()===l.pair.join()).map(x=>x.number),[1,2,3]);
  const objectives=l.terrainAreas.filter(a=>a.isObjective);
  for(const type of ['home','expansion'])assert.equal(objectives.filter(a=>a.objectiveType===type).length,2);
  assert.ok([1,2].includes(objectives.filter(a=>a.objectiveType==='centre').length));
  assert.ok([...buildMergedCentreAreaGroups(objectives).values()].every(s=>s.size===1));
  assert.deepEqual(l.deploymentZones.map(z=>z.role),['attacker','defender']);
  for(const area of l.terrainAreas)assert.ok(l.terrainFeatures.some(f=>f.areaId===area.id));
  for(const item of [...l.terrainAreas,...l.terrainFeatures])assert.ok(item.polygon.every(p=>p.x>=0 && p.y>=0 && p.x<=44 && p.y<=60));
  const copy=readBoardFile(applyLayoutTransform(l,{ops:['rotate90','flipH']}));
  assert.deepEqual(copy.centreLine,l.centreLine.map(({x,y})=>({x:y,y:x})));
}
const probe=structuredClone(board);
probe.player2.army={units:[{id:'b',keywords:['Infantry']}]};
probe.battleMap.layoutId='test-area';
const barrier={color:'green',bounds:{x:12,y:8,w:.5,h:4},areaId:'ruin'};
probe.battleMap.embedded={id:'test-area',width:44,height:60,
  terrainAreas:[{id:'ruin',bounds:{x:11,y:8,w:6,h:4}}],terrainFeatures:[barrier]};
assert.equal(checkAttack(probe)('a',{range:'6"'}).areaCover,true);
probe.player2.army.units[0].keywords=['Vehicle'];
assert.equal(checkAttack(probe)('a',{range:'6"'}).areaCover,false);
probe.flow=movement.flow;
assert.match(moveWarning(probe,move(14)),/dense wall/);
probe.player1.army.units[0].keywords=['Infantry'];
assert.equal(moveWarning(probe,move(14)),'');
probe.player1.army.units[0].keywords=['Vehicle'];
barrier.color='yellow';
assert.equal(moveWarning(probe,move(14)),'');
console.log('15 matchup sets, objective footprints, editor transforms, movement and area cover passed');

import {computeBattleLos} from '../app/js/battleSim/battleLos.js';
const peek=structuredClone(board);
const raider={...model,shape:'rect',widthIn:4.43,lengthIn:6.64,rotation:0,radiusIn:3.993};
const defender={...other,x:20,y:10,radiusIn:.56};
const shooterKey='player1:a',enemyKey='player2:b';
peek.battleMap.unitsOnMap[shooterKey].models=[raider];
peek.battleMap.unitsOnMap[enemyKey].models=[defender];
peek.battleMap.layoutId='corner';
const corner={id:'wall',color:'green',bounds:{x:13,y:7.45,w:.5,h:10}};
const cornerMap={id:'corner',width:60,height:44,terrainAreas:[],terrainFeatures:[corner]};
peek.battleMap.embedded=cornerMap;
const sight=()=>computeBattleLos(peek,shooterKey,enemyKey);
function expectSight(visible){
  assert.equal(sight().anyClear,visible);
  assert.equal(computeBattleLos(peek,enemyKey,shooterKey).anyClear,visible);
  assert.equal(checkAttack(peek)('a',{range:'12"'}).count,Number(visible));
}
expectSight(true);
assert.ok(sight().lines[0].from.y<7.45);
assert.equal(checkAttack(peek)('a',{range:'7"'}).count,0);
corner.bounds.y=6;
expectSight(false);
raider.rotation=90;
corner.bounds.x=14;corner.bounds.y=7.99;
expectSight(false);
raider.rotation=35;
expectSight(true);
raider.rotation=0;
Object.assign(defender,{shape:'oval',widthIn:1.4,lengthIn:2.2,rotation:40});
// A long, offset slot requires points between the initial hull samples.
cornerMap.terrainFeatures=[
  {id:'north',solid:true,bounds:{x:13,y:1,w:5,h:9.35}},
  {id:'south',solid:true,bounds:{x:13,y:10.43,w:5,h:9}},
];
expectSight(true);
cornerMap.terrainFeatures[1].bounds.y=10.38;
expectSight(false);
console.log('Independent hull corners, reverse shots, rotated vehicles, oval bases and 1 mm clearance passed');

import {actionStep} from '../app/js/battleSim/reactions.js';
import {eligibleChargeTargets} from '../app/js/battleSim/checks.js';
const response=structuredClone(movement);
response.started=true;
response.player2.army={units:[{id:'b',name:'Guard',keywords:['Infantry'],rangedWeapons:[weapon]}]};
response.player2.score.cp=2;
response.combat=null;
response.battleMap.unitsOnMap[enemyKey].models[0].x=16;
const react=(s,mode)=>guideReducer(s,{type:'BEGIN_REACTION',mode,player:'player2',key:enemyKey});
const resume=s=>guideReducer(s,{type:'END_REACTION'});
const ow=react(response,'overwatch');
assert.equal(actionStep(ow).phase,'shooting');
assert.equal(actionStep(ow).player,'p2');
assert.equal(ow.flow[0].phase,'movement');
assert.equal(ow.player2.score.cp,1);
assert.equal(resume(ow).player2.score.cp,2);
assert.equal(react(ow,'overwatch'),ow);
assert.equal(react(response,'fray'),response);
const snapPanel=openAttackDicePanel({...ctx,snapShot:true},{deferRoll:false});
assert.equal(snapPanel.context.needHit,6);
assert.equal(dicePanelReducer(snapPanel,{type:'DICE_REROLL_ALL'}),snapPanel);
assert.equal(dicePanelReducer(snapPanel,{type:'DICE_SET_MODIFIER',modifier:1}),snapPanel);
assert.equal(advance({...snapPanel,pool:[createDie(5),createDie(6)]}).summary.hits,1);
response.battleShocked.player2=['b'];
assert.equal(react(response,'overwatch'),response);
response.battleShocked.player2=[];
response.player2.army.units[0].keywords=['Titanic'];
assert.equal(react(response,'overwatch'),response);
response.flow=[{player:'p1',phase:'charge',instance:'r1/p1-charge',round:1}];
response.player2.army.units[0].keywords=['Vehicle'];
assert.equal(react(response,'fray'),response);
response.player2.army.units[0].keywords.push('Walker');
assert.equal(react(response,'leap'),response);
response.battleMap.unitsOnMap[shooterKey].chargedThisTurn=true;
response.battleMap.declared={[shooterKey]:'r1/p1-charge'};
const leap=react(response,'leap');
assert.equal(leap.player2.score.cp,1);
assert.deepEqual(eligibleChargeTargets(leap,leap.battleMap.unitsOnMap[enemyKey]).map(t=>t.key),[shooterKey]);
const into=guideReducer(react(response,'fray'),{type:'DICE_OPEN_CHARGE'});
assert.equal(into.player2.score.cp,0);
assert.equal(dicePanelReducer({...into.dicePanel,pool:[createDie(3),createDie(3)]},{type:'DICE_SET_MODIFIER',modifier:2}).live.chargeInches,6);
const after=resume(into);
after.player2.score.cp=3;
assert.equal(react(after,'leap'),after);
console.log('Reaction timing, hit rolls, CP, eligibility, intervention targets and charge cap passed');
