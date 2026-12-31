import { getActiveBattleLayout } from './layouts.js';
import { modelTouchesArea, buildMergedCentreAreaGroups } from './battleLos.js';

export function objectiveReadout(state) {
  const areas=getActiveBattleLayout(state.battleMap).terrainAreas.filter(a=>a.isObjective);
  const groups=buildMergedCentreAreaGroups(areas);
  const seen=new Set(), result=[];
  for (const area of areas) {
    if (seen.has(area.id)) continue;
    const ids=groups.get(area.id) || new Set([area.id]);
    const parts=areas.filter(p=>ids.has(p.id));
    parts.forEach(p=>seen.add(p.id));
    const tally={player1:0,player2:0};
    for (const entry of Object.values(state.battleMap.unitsOnMap)) {
      const shock=state.battleShocked[entry.player];
      if (shock.includes(entry.unitId)) continue;
      for (const m of entry.models) {
        if (shock.includes(m.unitId) || !parts.some(p=>modelTouchesArea(m,p))) continue;
        const unit=state[entry.player].army?.units.find(u=>u.id===m.unitId);
        tally[entry.player]+=parseInt(unit?.stats.OC,10)||0;
      }
    }
    const mid=axis=>parts.reduce((s,p)=>s+p.bounds[axis]+p.bounds[axis==='x'?'w':'h']/2,0)/parts.length;
    result.push({...tally,x:mid('x'),y:mid('y')});
  }
  return result;
}

// Keep the draw pile in the match so closing the dialog never reshuffles it.
export function newDeck(text,mode) {
  const cards=text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if (mode==='fixed') return {mode,hand:cards,pile:[],discard:[]};
  for (let i=cards.length-1;i>0;i--) {
    const j=Math.floor(Math.random()*(i+1));
    [cards[i],cards[j]]=[cards[j],cards[i]];
  }
  return {mode,hand:[],pile:cards,discard:[]};
}

export function openMission(state,dispatch) {
  const dlg=document.createElement('dialog');
  dlg.className='mission-sheet';
  document.body.append(dlg);
  const mission=structuredClone(state.mission || {});
  const players=['player1','player2'];
  function node(parent,tag,label) {
    const e=document.createElement(tag);
    if (label!=null) e.textContent=label;
    parent.append(e);
    return e;
  }
  function button(parent,label,fn) {
    const b=node(parent,'button',label);
    b.type='button'; b.onclick=fn;
  }
  const header=node(dlg,'header');
  node(header,'h2','Mission control');
  button(header,'Done',()=>dlg.close());
  node(dlg,'p','Primary mission and scoring conditions');
  const primary=node(dlg,'textarea');
  primary.value=mission.primary||'';
  primary.placeholder='Enter your mission, timing, limits and actions…';
  const columns=node(dlg,'section');
  for (const side of players) {
    const col=node(columns,'div');
    node(col,'h3',state[side].army?.name || state[side].name);
    const box=node(col,'div');
    function paint() {
      box.replaceChildren();
      const deck=mission[side];
      if (!deck) {
        const input=node(box,'textarea');
        input.placeholder='One secondary per line. Enter your fixed choices or a complete tactical deck.';
        input.value=mission[side+'Draft'] || '';
        input.oninput=()=>mission[side+'Draft']=input.value;
        for (const mode of ['fixed','tactical']) button(box,mode==='fixed'?'Set fixed':'Shuffle tactical',()=>{
          if (!input.value.trim()) return input.focus();
          mission[side]=newDeck(input.value,mode);
          paint();
        });
        return;
      }
      node(box,'p',deck.mode==='fixed'?'Fixed secondaries':'Tactical • '+deck.pile.length+' remaining');
      deck.hand.forEach((name,i)=>{
        const row=node(box,'article');
        node(row,'strong',name);
        if (deck.mode==='tactical') button(row,'Discard',()=>{
          deck.discard.push(...deck.hand.splice(i,1));paint();
        });
      });
      if (deck.pile.length) button(box,'Draw card',()=>{deck.hand.push(deck.pile.pop());paint();});
      if (deck.discard.length) {
        const details=node(box,'details');
        node(details,'summary','Discards ('+deck.discard.length+')');
        deck.discard.forEach(n=>node(details,'p',n));
      }
      button(box,'Replace',()=>{if(confirm('Replace this player’s choices and discard history?')){delete mission[side];paint();}});
    }
    paint();
  }
  node(dlg,'h3','Terrain objectives • base OC');
  node(dlg,'p','Blue / green. Check modifiers and secured objectives before scoring. Use the score controls to award VP.');
  const counts=objectiveReadout(state);
  node(dlg,'strong',counts.map((o,i)=>'O'+(i+1)+'   '+o.player1+' / '+o.player2).join('     •     ') || 'No terrain objectives on this layout');
  node(dlg,'h3','Battle log');
  for (const line of [...(state.history || [])].reverse()) node(dlg,'p',line);
  dlg.onclose=()=>{
    mission.primary=primary.value;
    dlg.remove();
    if (JSON.stringify(mission)!==JSON.stringify(state.mission)) dispatch({type:'SET_MISSION',mission});
  };
  dlg.showModal();
}
