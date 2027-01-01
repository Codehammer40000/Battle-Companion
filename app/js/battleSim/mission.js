import {downloadSnapshotJson} from './battleSession.js';
import { getActiveBattleLayout, BUILTIN_LAYOUTS } from './layouts.js';
import { modelTouchesArea, buildMergedCentreAreaGroups } from './battleLos.js';

// External reference directory only. Rows are the player's choice, columns the opponent's.
const primaryChoices = ["Take and Hold","Purge the Foe","Reconnaissance","Priority Assets","Disruption"];
const matchupLinks = [
  [["Battlefield Dominance","take-and-hold/battlefield-dominance"],["Immovable Object","take-and-hold/immovable-object"],["Purge and Secure","take-and-hold/purge-and-secure"],["Inescapable Dominion","take-and-hold/inescapable-dominion"],["Determined Acquisition","take-and-hold/determined-acquisition"]],
  [["Unstoppable Force","purge-the-foe/unstoppable-force"],["Meatgrinder","purge-the-foe/meatgrinder"],["Consecrate","purge-the-foe/consecrate"],["Destroyer's Wrath","purge-the-foe/destroyers-wrath"],["Punishment","purge-the-foe/punishment"]],
  [["Reconnaissance Sweep","reconnaissance/reconnaissance-sweep"],["Triangulation","reconnaissance/triangulation"],["Gather Intel","reconnaissance/gather-intel"],["Search and Scour","reconnaissance/search-and-scour"],["Surveil the Foe","reconnaissance/surveil-the-foe"]],
  [["Secure Asset","priority-assets/secure-asset"],["Vital Link","priority-assets/vital-link"],["Vanguard Operation","priority-assets/vanguard-operation"],["Sabotage","priority-assets/sabotage"],["Extract Relic","priority-assets/extract-relic"]],
  [["Death Trap","disruption/death-trap"],["Delaying Action","disruption/delaying-action"],["Smoke and Mirrors","disruption/smoke-and-mirrors"],["Locate and Deny","disruption/locate-and-deny"],["Outmanoeuvre","disruption/outmanoeuvre"]]
];
const secondaryLinks = new Map([
  ["A Grievous Blow",{"path":"secondary-missions/a-grievous-blow-defender","fixed":true}],
  ["A Tempting Target",{"path":"secondary-missions/a-tempting-target-defender","fixed":false}],
  ["Assassination",{"path":"secondary-missions/assassination-defender","fixed":true}],
  ["Beacon",{"path":"secondary-missions/beacon-defender","fixed":false}],
  ["Behind Enemy Lines",{"path":"secondary-missions/behind-enemy-lines-defender","fixed":false}],
  ["Bring it Down",{"path":"secondary-missions/bring-it-down-defender","fixed":true}],
  ["Burden of Trust",{"path":"secondary-missions/burden-of-trust-defender","fixed":false}],
  ["Centre Ground",{"path":"secondary-missions/centre-ground-defender","fixed":false}],
  ["Cleanse",{"path":"secondary-missions/cleanse-defender","fixed":false}],
  ["Defend Stronghold",{"path":"secondary-missions/defend-stronghold-defender","fixed":false}],
  ["Display of Might",{"path":"secondary-missions/display-of-might-defender","fixed":false}],
  ["Engage on All Fronts",{"path":"secondary-missions/engage-on-all-fronts-defender","fixed":true}],
  ["Forward Position",{"path":"secondary-missions/forward-position-defender","fixed":false}],
  ["No Prisoners",{"path":"secondary-missions/no-prisoners-defender","fixed":false}],
  ["Outflank",{"path":"secondary-missions/outflank-defender","fixed":false}],
  ["Overwhelming Force",{"path":"secondary-missions/overwhelming-force-defender","fixed":false}],
  ["Plunder",{"path":"secondary-missions/plunder-defender","fixed":false}],
  ["Secure No Man's Land",{"path":"secondary-missions/secure-no-man-s-land-defender","fixed":false}]
]);


export function primaryReference(choices,side) {
  const own=primaryChoices.indexOf(choices?.[side]);
  const other=primaryChoices.indexOf(choices?.[side==='player1'?'player2':'player1']);
  return matchupLinks[own]?.[other];
}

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
    b.type='button'; b.onclick=fn; return b;
  }
  const header=node(dlg,'header');
  node(header,'h2','Mission control');
  button(header,'Done',()=>dlg.close());
  function reference(parent,label,path){
    const link=node(parent,'a',label+' ↗');
    link.href='https://gdmissions.app/11th/'+path;
    link.target='_blank';
    link.rel='noopener noreferrer';
  }
  const guide=node(dlg,'article');
  node(guide,'strong','11th edition · Mission references');
  reference(guide,'Primaries','primary-missions');
  reference(guide,'Secondaries','secondary-missions');
  node(dlg,'p','Choose both primaries to see each player’s mission. References open in a new tab. Check the card side and scoring limits there.');
  const matchup=node(dlg,'section');
  const layoutTools=node(dlg,'div');
  function showPair(){
    layoutTools.replaceChildren();
    matchup.replaceChildren();
    players.forEach((side,i)=>{
      const pane=node(matchup,'div');
      const label=node(pane,'label','P'+(i+1)+' primary ');
      const choice=node(label,'select');
      choice.add(new Option('Custom / unset',''));
      primaryChoices.forEach(name=>choice.add(new Option(name,name)));
      choice.value=mission.choices?.[side]||'';
      choice.onchange=()=>{
        mission.choices={...mission.choices,[side]:choice.value};
        showPair();
        matchup.querySelectorAll('select')[i].focus();
      };
      const result=primaryReference(mission.choices,side);
      if(result)reference(pane,result[0],'primary-missions/'+result[1]);
    });
    const pair=players.map(side=>mission.choices?.[side]);
    if(pair.every(n=>primaryChoices.includes(n))){
      const route=pair.map(v=>v.toLowerCase().replaceAll(' ','-')).join('/');
      reference(layoutTools,'View layouts 1–3','layouts/'+route);
      const matches=BUILTIN_LAYOUTS.filter(l=>l.number && l.pair && [...l.pair].sort().join('|')===[...pair].sort().join('|'));
      node(layoutTools,'p','Choose a battlefield · 44 × 60″ · traced from diagrams. Verify close measurements.');
      const row=node(layoutTools,'div');row.className='terrain-choices';
      for(const l of matches){
        const active=l.id===state.battleMap.layoutId;
        const choice=button(row,(active?'Selected · ':'Layout ')+l.number+' · '+l.terrainAreas.filter(p=>p.isObjective).length+' objectives',()=>{
          if(!active && Object.keys(state.battleMap.unitsOnMap).length && !confirm('Switch board? Existing models keep their coordinates.'))return;
          if(!active)dlg.addEventListener('close',()=>dispatch({type:'SET_MAP_LAYOUT',layoutId:l.id}),{once:true});
          dlg.close();
        });
        choice.setAttribute('aria-pressed',String(active));
        choice.title=l.name;
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
        svg.setAttribute('viewBox','0 0 44 60');
        svg.setAttribute('aria-hidden','true');
        for(const p of [...l.deploymentZones,{polygon:l.centreLine},...l.terrainAreas,...l.terrainFeatures]){
          const shape=document.createElementNS(svg.namespaceURI,p.id?'polygon':'polyline');
          shape.setAttribute('points',p.polygon.map(v=>v.x+','+v.y).join(' '));
          const color=({red:'#75383e',blue:'#214d80',green:'#37d48d',yellow:'#ffdb53'})[p.color]||(p.isObjective?'#c96928':'#576b79');
          shape.setAttribute('fill',p.id?color:'none');
          shape.setAttribute('stroke',p.id?color:'#fff');
          shape.setAttribute('stroke-width',p.id?'.18':'.28');
          if(!p.id)shape.setAttribute('stroke-dasharray','.5 .7');
          svg.append(shape);
        }
        choice.prepend(svg);
      }
      node(layoutTools,'p','Red attacker · Blue defender · Orange objective · Grey footprint · Green dense wall · Yellow light obstacle · Dotted midline');
    }else reference(layoutTools,'Browse layouts','layouts');
  }
  showPair();
  node(dlg,'p','Primary notes and custom scoring conditions');
  const primary=node(dlg,'textarea');
  primary.value=mission.primary||'';
  primary.placeholder='Enter your mission, timing, limits and actions…';
  const file=node(dlg,'input');
  file.type='file';file.accept='.json';file.hidden=true;
  const repaint=[];
  button(dlg,'Import mission pack',()=>file.click());
  button(dlg,'Export mission pack',()=>{
    const pack={format:'companion-missions-v1',primary:primary.value,choices:mission.choices};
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
      if(!confirm('Replace both decks and primary rules? Tactical cards will be shuffled.')){file.value='';return;}
      mission.choices=Object.fromEntries(players.map(side=>[side,primaryChoices.includes(pack.choices?.[side])?pack.choices[side]:'']));
      showPair();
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
    node(col,'h3','P'+(players.indexOf(side)+1)+' · '+(state[side].army?.name || state[side].name));
    button(col,'Score primary',()=>award(side,'primary',primaryReference(mission.choices,side)?.[0]||mission.choices?.[side]||primary.value.trim().slice(0,80)||'Primary'));
    const box=node(col,'div');
    function paint() {
      box.replaceChildren();
      const deck=mission[side];
      if (!deck) {
        const picker=node(box,'select');
        picker.setAttribute('aria-label','Secondary reference for '+side);
        picker.add(new Option('Select a secondary…',''));
        for(const [name,info] of secondaryLinks){
          picker.add(new Option(name+(info.fixed?' · Fixed':''),name));
        }
        const tools=node(box,'article');
        picker.onchange=()=>{
          tools.replaceChildren();
          const name=picker.value, info=secondaryLinks.get(name);
          if(!info)return;
          reference(tools,'View defender card',info.path);
          button(tools,'Add title',()=>{
            const lines=input.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
            if(!lines.includes(name))lines.push(name);
            input.value=lines.join('\n');
            input.oninput();
            picker.selectedIndex=0;
            tools.replaceChildren();
          });
        };
        const input=node(box,'textarea');
        input.placeholder='One secondary per line. Enter your fixed choices or a complete tactical deck.';
        input.value=mission[side+'Draft'] || '';
        input.oninput=()=>mission[side+'Draft']=input.value;
        for (const mode of ['fixed','tactical']) button(box,mode==='fixed'?'Set fixed':'Shuffle tactical',()=>{
          if (!input.value.trim()) return input.focus();
          const list=input.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
          const conflicts=list.filter(x=>secondaryLinks.get(x)?.fixed===false);
          if(mode==='fixed' && conflicts.length && !confirm('These missions are not marked fixed: '+conflicts.join(', ')+'. Use custom choices anyway?'))return;
          mission[side+'Draft']=input.value;
          mission[side]=newDeck(input.value,mode);
          paint();
        });
        return;
      }
      node(box,'p',deck.mode==='fixed'?'Fixed secondaries':'Tactical • '+deck.pile.length+' remaining');
      deck.hand.forEach((name,i)=>{
        const row=node(box,'article');
        const info=secondaryLinks.get(name);
        if(info)reference(row,name+' · Defender',info.path);
        else node(row,'strong',name);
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
