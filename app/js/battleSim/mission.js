import {downloadSnapshotJson} from './battleSession.js';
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
  const awards=[];
  function award(side,field,reason){
    const n=Number(prompt('Victory points for '+reason,'1'));
    if(!Number.isInteger(n)||n<=0||n>100)return false;
    awards.push({player:side,field,delta:n,reason});
    node(pending,'p',(side==='player1'?'P1':'P2')+' +'+n+' VP • '+reason);
    return true;
  }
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
  const file=node(dlg,'input');
  file.type='file';file.accept='.json';file.hidden=true;
  const repaint=[];
  button(dlg,'Import mission pack',()=>file.click());
  button(dlg,'Export mission pack',()=>{
    const pack={format:'companion-missions-v1',primary:primary.value};
    for(const side of players){
      const d=mission[side];
      pack[side]={mode:d?.mode || 'tactical',cards:d?[...d.hand,...d.pile,...d.discard]:(mission[side+'Draft']||'').split('\n').filter(Boolean)};
    }
    downloadSnapshotJson(pack,'mission-pack.json');
  });
  file.onchange=async()=>{
    if(!file.files.length)return;
    try{
      const pack=JSON.parse(await file.files[0].text());
      if(pack.format!=='companion-missions-v1'||typeof pack.primary!=='string'||players.some(side=>{
        const d=pack[side];
        return !['fixed','tactical'].includes(d?.mode)||!Array.isArray(d.cards)||!d.cards.every(c=>typeof c==='string');
      }))throw Error('Use a mission pack exported by Battle Companion.');
      if(!confirm('Replace both decks and primary rules? Tactical cards will be shuffled.'))return;
      primary.value=pack.primary;
      for(const side of players){
        const d=pack[side],text=d.cards.join('\n');
        mission[side+'Draft']=text;
        mission[side]=text?newDeck(text,d.mode):null;
      }
      repaint.forEach(fn=>fn());
    }catch(err){alert(err.message);}
    file.value='';
  };
  const pending=node(dlg,'div');
  const columns=node(dlg,'section');
  for (const side of players) {
    const col=node(columns,'div');
    node(col,'h3',state[side].army?.name || state[side].name);
    button(col,'Score primary',()=>award(side,'primary',primary.value.trim().slice(0,80)||'Primary'));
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
        button(row,'Score',()=>{
          if (!award(side,'secondary',name))return;
          if(deck.mode==='tactical'){deck.discard.push(...deck.hand.splice(i,1));paint();}
        });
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
      if(deck.mode==='tactical' && deck.discard.length)button(box,'Shuffle discards back',()=>{
        deck.pile=newDeck([...deck.pile,...deck.discard].join('\n'),'tactical').pile;
        deck.discard=[];paint();
      });
      button(box,'Replace',()=>{if(confirm('Replace this player’s choices and discard history?')){delete mission[side];paint();}});
    }
    repaint.push(paint);paint();
  }
  node(dlg,'h3','Terrain objectives • base OC');
  node(dlg,'p','Blue / green. Check modifiers and secured objectives before scoring. Use the score controls to award VP.');
  const counts=objectiveReadout(state);
  if(!counts.length)node(dlg,'p','No terrain objectives on this layout');
  const boardKey=state.battleMap.layoutId;
  if(mission.control?.board!==boardKey)mission.control={board:boardKey,secured:{}};
  counts.forEach((o,i)=>{
    const row=node(dlg,'article');
    const text=node(row,'strong');
    const select=node(row,'select');
    for(const label of ['Unsecured','Secured by P1','Secured by P2'])select.add(new Option(label));
    select.selectedIndex=mission.control.secured[i]||0;
    function describe(){
      mission.control.secured[i]=select.selectedIndex;
      const owner=o.player1>o.player2?1:o.player2>o.player1?2:select.selectedIndex;
      text.textContent='O'+(i+1)+'   '+o.player1+' / '+o.player2+'   •   '+(owner?'P'+owner:'Tied');
    }
    select.onchange=describe;describe();
  });
  node(dlg,'h3','Formations and actions');
  const notes=node(dlg,'textarea');
  notes.placeholder='Reserves, embarked units, action timing and exceptions';
  notes.value=mission.notes||'';
  node(dlg,'h3','Battle log');
  for (const line of [...(state.history || [])].reverse()) node(dlg,'p',line);
  dlg.onclose=()=>{
    mission.primary=primary.value;mission.notes=notes.value;
    dlg.remove();
    if (awards.length || JSON.stringify(mission)!==JSON.stringify(state.mission)) dispatch({type:'SET_MISSION',mission,awards});
  };
  dlg.showModal();
}
