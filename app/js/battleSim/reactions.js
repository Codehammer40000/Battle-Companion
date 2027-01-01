import { chargeDistances } from './checks.js';
import { getActiveBattleLayout } from './layouts.js';

// The real flow index stays fixed. Only combat controls see this temporary step.
const reactionModes={
  overwatch:{label:'Fire Overwatch',phase:'shooting',when:'movement',cost:1,
    help:'End of enemy Movement · Pick one unengaged, non-Titanic unit. Shoot one visible enemy within 24″. Unmodified sixes hit, no hit rerolls. No actions afterwards this phase.'},
  leap:{label:'Heroic Intervention · Leap to Defend',phase:'charge',when:'charge',cost:1,
    help:'End of enemy Charge · Charge only enemies that completed a charge move this phase. Choose targets after rolling.'},
  fray:{label:'Heroic Intervention · Into the Fray',phase:'charge',when:'charge',cost:2,
    help:'End of enemy Charge · Includes the extra 1 CP. Choose enemies within 6″. Final charge distance is capped at 6″.'},
  shoot:{label:'Other rule · Shoot',phase:'shooting'},
  charge:{label:'Other rule · Charge',phase:'charge'},
  fight:{label:'Other rule · Fight',phase:'fight'}
};

export function actionStep(state){
  const step=state.flow[state.stepIndex],r=state.battleMap?.reaction;
  if(!r || !step)return step;
  const player=r.player==='player1'?'p1':'p2';
  return {...step,player,phase:r.phase,id:player+'-'+(r.phase==='shooting'?'shoot':r.phase)};
}

function reactionOptions(state,mode,player,discount){
  const step=state.flow[state.stepIndex],spec=reactionModes[mode],map=state.battleMap;
  const army=state[player]?.army;
  const enemy=step?.player==='p1'?'player2':'player1';
  const core=!!spec?.when;
  const name=mode==='overwatch'?'fire overwatch':'heroic intervention';
  const usage=step?.instance+':core:'+name;
  const prior=state.stratagemSpent?.[player]?.[usage];
  const cost=core?Math.max(0,spec.cost-(discount?1:0)):0;
  const problem=!step?.player||!spec||!army?'Choose a player with a loaded army.':
    core && (step.phase!==spec.when || player!==enemy)?'Outside this stratagem’s timing window.':
    core && prior?'Already spent this phase.':
    cost>state[player].score.cp?'Not enough CP.':'';
  const layout=getActiveBattleLayout(map);
  const units=[];
  for(const [key,e] of Object.entries(map.unitsOnMap)){
    if(e.player!==player || !e.models.length)continue;
    const ids=new Set([e.unitId,...e.models.map(m=>m.unitId)]);
    const members=army?.units.filter(u=>ids.has(u.id))||[];
    const words=new Set(members.flatMap(u=>u.keywords||[]).map(w=>w.toLowerCase()));
    const unit=members.find(u=>u.id===e.unitId);
    if(!unit)continue;
    const targets=chargeDistances(state,e);
    const nearby=targets.filter(t=>t.distance<=12.00001);
    const reason=!e.models.some(m=>m.x>=0&&m.y>=0&&m.x<=layout.width&&m.y<=layout.height)?'Off board':
      core && state.battleShocked[player].some(id=>ids.has(id))?'Battle-shocked':
      (core||spec.phase==='charge') && targets[0]?.distance<=2.00001?'Engaged':
      mode==='overwatch' && words.has('titanic')?'Titanic':
      mode==='overwatch' && !targets.some(t=>t.distance<=24.00001)?'No enemy within 24″':
      spec.phase==='shooting' && !members.some(u=>u.rangedWeapons?.length)?'No ranged weapons':
      spec.phase==='charge' && map.declared?.[key]===step.instance?'Already declared':
      spec.phase==='charge' && !nearby.length?'No enemy within 12″':
      core && spec.phase==='charge' && words.has('vehicle') && !words.has('character') && !words.has('walker')?'Vehicle needs Character or Walker':
      mode==='leap' && !nearby.some(t=>map.unitsOnMap[t.key].chargedThisTurn && map.declared?.[t.key]===step.instance)?'No enemy charged within 12″':
      mode==='fray' && !nearby.some(t=>t.distance<=6.00001)?'No enemy within 6″':'';
    const m=e.models[0];
    units.push({key,reason,name:unit.name+' · ('+Math.round(m.x)+', '+Math.round(m.y)+')'});
  }
  return {units,cost,usage,problem};
}

export function beginReaction(state,action){
  const {mode,player,key,discount}=action,map=state.battleMap,spec=reactionModes[mode];
  if(!spec || !['player1','player2'].includes(player) || map.reaction || map.pendingCharge || state.dicePanel?.open)return state;
  const {units,cost,usage,problem}=reactionOptions(state,mode,player,discount);
  if(problem || !units.some(u=>u.key===key&&!u.reason))return state;
  const e=map.unitsOnMap[key],side=state[player];
  const {selectedUnitKey,selectedModelId,selectedWeapon}=map;
  const reaction={mode,phase:spec.phase,label:spec.label,player,key,cost,usage:spec.when?usage:null,
    previous:{selectedUnitKey,selectedModelId,selectedWeapon,combat:state.combat}};
  const spent={...state.stratagemSpent[player]};
  if(spec.when)spent[usage]={cost,reaction:true};
  return {...state,stratagemPanel:null,[player]:{...side,score:{...side.score,cp:side.score.cp-cost}},
    stratagemSpent:{...state.stratagemSpent,[player]:spent},
    combat:spec.phase==='charge'?null:{active:{player,unitId:e.unitId},target:null},
    battleMap:{...map,reaction,selectedUnitKey:key,selectedModelId:e.models[0].id,selectedWeapon:null,losPreview:null}};
}

export function endReaction(state){
  const map=state.battleMap,r=map.reaction;
  if(!r || map.pendingCharge)return state;
  const {combat,...selection}=r.previous;
  const selected=map.unitsOnMap[selection.selectedUnitKey];
  if(!selected)selection.selectedUnitKey=selection.selectedModelId=null;
  else if(!selected.models.some(m=>m.id===selection.selectedModelId))selection.selectedModelId=selected.models[0]?.id;
  const present=unit=>!unit || !!map.unitsOnMap[unit.player+':'+unit.unitId];
  const spent={...state.stratagemSpent[r.player]},side=state[r.player];
  if(!r.rolled && r.usage)delete spent[r.usage];
  return {...state,combat:present(combat?.active)&&present(combat?.target)?combat:null,dicePanel:null,
    [r.player]:{...side,score:{...side.score,cp:side.score.cp+(r.rolled?0:r.cost)}},
    stratagemSpent:{...state.stratagemSpent,[r.player]:spent},
    battleMap:{...map,...selection,reaction:null,losPreview:null}};
}

export function openReactions(state,dispatch,side){
  const step=state.flow[state.stepIndex];
  if(state.battleMap.reaction || !state.started || !step?.player)return;
  if(state.dicePanel?.open||state.battleMap.pendingCharge){
    dispatch({type:'SHOW_TOAST',message:'Close the dice tray or finish the charge before reacting.',tone:'warn'});return;
  }
  const dialog=document.createElement('dialog');
  dialog.className='mission-sheet reaction-sheet';
  dialog.innerHTML=`<header><h2>Out-of-phase action</h2><button data-close>Cancel</button></header>
    <label>Acting army<select data-side></select></label>
    <label>Rule or ability<select data-mode></select></label>
    <p data-help></p><label>Unit · board coordinates in inches<select data-unit></select></label>
    <label data-discount><input type="checkbox"> Apply eligible 1 CP discount</label>
    <p data-status></p><button class="ui-btn ui-btn-primary" data-begin></button>`;
  const q=s=>dialog.querySelector(s);
  const army=q('[data-side]'),mode=q('[data-mode]'),unit=q('[data-unit]'),discount=q('input'),begin=q('[data-begin]');
  const opponent=step.player==='p1'?'player2':'player1';
  for(const player of ['player1','player2'])army.add(new Option('P'+player.at(-1)+' · '+state[player].army?.name+' · '+state[player].score.cp+' CP',player));
  army.value=side||opponent;
  function refresh(){
    const spec=reactionModes[mode.value];
    const {units,cost,problem}=reactionOptions(state,mode.value,army.value,discount.checked);
    q('[data-help]').textContent=spec.help||'Use only when another rule permits this action. Check timing, restrictions and CP manually.';
    q('[data-discount]').hidden=!spec.when;
    const previous=unit.value||state.battleMap.selectedUnitKey;
    unit.replaceChildren();
    for(const u of units.sort((a,b)=>Number(!!a.reason)-Number(!!b.reason))){
      const opt=new Option(u.name+(u.reason?' — '+u.reason:''),u.key);
      opt.disabled=!!u.reason;unit.add(opt);
    }
    if(!units.length)unit.add(new Option('No deployed units',''));
    if(units.some(u=>u.key===previous&&!u.reason))unit.value=previous;
    begin.disabled=!!problem||!units.some(u=>!u.reason);
    q('[data-status]').textContent=problem||(begin.disabled?'No eligible unit. Check the list for restrictions.':'The current phase stays open. Cancel before rolling to restore CP.');
    begin.textContent=spec.when?'Activate · '+cost+' CP':'Begin action';
  }
  army.onchange=()=>{
    mode.replaceChildren();
    for(const [key,spec] of Object.entries(reactionModes)){
      if(!spec.when || (army.value===opponent&&spec.when===step.phase))mode.add(new Option(spec.label+(spec.cost?' · '+spec.cost+' CP':''),key));
    }
    discount.checked=false;refresh();
  };
  mode.onchange=()=>{discount.checked=false;refresh();};discount.onchange=refresh;
  q('[data-close]').onclick=()=>dialog.close();
  begin.onclick=()=>{
    dialog.close();
    dispatch({type:'BEGIN_REACTION',mode:mode.value,player:army.value,key:unit.value,discount:discount.checked});
  };
  dialog.onclose=()=>dialog.remove();
  army.onchange();document.body.append(dialog);dialog.showModal();
}
