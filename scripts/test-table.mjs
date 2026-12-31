import assert from 'node:assert/strict';
import { createInitialGuideState, guideReducer, rebuildFlow } from '../app/js/guide/guideState.js';
import { buildBattleSnapshot } from '../app/js/battleSim/battleSession.js';
import { getModelFootprint } from '../app/js/battleSim/battleMapState.js';
import { buildGroupWoundBuckets, openBattleShockDicePanel, dicePanelReducer } from '../app/js/battleSim/attackSequence.js';
import { checkAttack, gapInches, inSynapse } from '../app/js/battleSim/checks.js';
import { newDeck } from '../app/js/battleSim/mission.js';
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
