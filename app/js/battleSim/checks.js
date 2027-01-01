import { getActiveBattleLayout } from './layouts.js';
import { computeBattleLos, sampleModelPerimeter, modelTouchesArea, losEntry } from './battleLos.js';

// Perimeter to perimeter, in board inches. Curved hulls use a polygon approximation.
function boundary(m) {
  if (m.shape !== 'rect') return sampleModelPerimeter(m, 48);
  const a = (m.rotation||0) * Math.PI/180;
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y]) => ({
    x:m.x+(x*m.widthIn*Math.cos(a)-y*m.lengthIn*Math.sin(a))/2,
    y:m.y+(x*m.widthIn*Math.sin(a)+y*m.lengthIn*Math.cos(a))/2,
  }));
}

function nearest(points, polygon) {
  let d = Infinity;
  for (const p of points) {
    let inside = false;
    for (let i=0;i<polygon.length;i++) {
      const a=polygon[i], b=polygon[(i+1)%polygon.length];
      const dx=b.x-a.x, dy=b.y-a.y;
      const t=Math.min(1,Math.max(0,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));
      d=Math.min(d,Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy));
      if ((a.y>p.y)!==(b.y>p.y) && p.x<a.x+dx*(p.y-a.y)/dy) inside=!inside;
    }
    if (inside) return 0;
  }
  return d;
}

export function gapInches(a,b) {
  const round = m => !m.widthIn;
  if (round(a) && round(b)) return Math.max(0,Math.hypot(a.x-b.x,a.y-b.y)-a.radiusIn-b.radiusIn);
  if (round(a)) return Math.max(0,nearest([a],boundary(b))-a.radiusIn);
  if (round(b)) return gapInches(b,a);
  const x=boundary(a), y=boundary(b);
  return Math.min(nearest(x,y),nearest(y,x));
}

function groupOnBoard(state,player,id) {
  const map=state.battleMap.unitsOnMap;
  return map[player+':'+id] || Object.values(map).find(e=>e.player===player && e.models.some(m=>m.unitId===id));
}

export function synapseSources(state,player) {
  const army=state[player].army;
  if (!army?.armyRules?.some(r=>r.name==='Synapse')) return [];
  const ids=new Set(army.units.filter(u=>u.keywords.some(k=>/^synapse$/i.test(k))).map(u=>u.id));
  const l=getActiveBattleLayout(state.battleMap);
  return Object.values(state.battleMap.unitsOnMap).filter(e=>e.player===player)
    .flatMap(e=>e.models).filter(m=>ids.has(m.unitId) && m.x>=0 && m.x<=l.width && m.y>=0 && m.y<=l.height);
}

export function inSynapse(state,player,id) {
  const group=groupOnBoard(state,player,id);
  return !!group && synapseSources(state,player).some(a=>group.models.some(b=>gapInches(a,b)<=6.00001));
}

export function checkAttack(state) {
  const {active,target}=state.combat || {};
  if (!active || !target) return null;
  const a=groupOnBoard(state,active.player,active.unitId);
  const t=groupOnBoard(state,target.player,target.unitId);
  if (!a || !t) return null;
  const melee=(state.battleMap.reaction?.phase||state.flow[state.stepIndex]?.phase)==='fight';
  const los=melee ? null : computeBattleLos(state,a.player+':'+a.unitId,t.player+':'+t.unitId);
  const layout=getActiveBattleLayout(state.battleMap);
  const inside=m=>m.x>=0 && m.x<=layout.width && m.y>=0 && m.y<=layout.height;
  const enemies=t.models.filter(inside);
  // 13.08: only preselect cover when every target qualifies from its footprint.
  // Partial visibility, other sources and exceptions stay with the players.
  const areaCover=!melee && !layout.diagram && enemies.length>0 && enemies.length===t.models.length &&
    enemies.every(m=>{
      const u=state[target.player].army?.units.find(u=>u.id===m.unitId);
      return u?.keywords?.some(k=>/^(infantry|beasts|swarm)$/i.test(k)) &&
        layout.terrainAreas.some(area=>modelTouchesArea(m,area));
    });
  const overwatch=state.battleMap.reaction?.mode==='overwatch';
  const restricted=overwatch && (chargeDistances(state,t)[0]?.distance<=2.00001?'Engaged target':
    !chargeDistances(state,a).some(e=>e.key===t.player+':'+t.unitId && e.distance<=24.00001)?'Beyond Overwatch range':'');
  const rows=a.models.filter(inside).map(m=>({
    id:m.unitId,visible:melee || los?.canSeeModelIds.includes(m.id),
    distance:Math.min(...enemies.map(b=>gapInches(m,b))),
  }));
  return (id,weapon)=>{
    const range=melee?2:parseFloat(weapon.range);
    if(restricted)return {count:0,reason:restricted,range};
    const pool=rows.filter(r=>r.id===id);
    const nearest=Math.min(...pool.map(r=>r.distance));
    const candidates=pool.filter(r=>r.distance<=range+0.00001 && r.visible);
    const indirect=state.battleMap.reaction?.mode!=='overwatch' && !melee && !candidates.length && /indirect fire/i.test(weapon.keywords||'') && nearest<=range;
    const reason=candidates.length ? '' : !Number.isFinite(nearest)?'Check placement on the board':
      !Number.isFinite(range)?'Unknown range':nearest>range+0.00001?'Out of range':layout.diagram?'Diagram only — confirm line of sight manually':'No clear line in range';
    return {areaCover,count:indirect?pool.filter(r=>r.distance<=range).length:candidates.length,indirect,reason,nearest,range};
  };
}

export function moveWarning(state,action) {
  const phase=state.battleMap.reaction?.phase||state.flow[state.stepIndex]?.phase;
  if (!['movement','charge','fight'].includes(phase)) return '';
  const e=state.battleMap.unitsOnMap[action.unitKey];
  if (!e) return '';
  let excess=0,wall=false;
  const walls=getActiveBattleLayout(state.battleMap).terrainFeatures.filter(f=>
    (f.solid||f.color==='green'||f.category==='dense') && (!f.heightIn||f.heightIn>2));
  for (const to of action.moves) {
    const m=e.models.find(x=>x.id===to.id);
    if (!m) continue;
    const u=state[e.player].army.units.find(x=>x.id===m.unitId);
    if(walls.length && !wall && !u?.keywords?.some(k=>/^(infantry|beasts|swarm|mobile)$/i.test(k))){
      const dx=to.x-m.x,dy=to.y-m.y;
      if(Math.hypot(dx,dy)>.005){
        const rays=[m,...sampleModelPerimeter(m,32)];
        wall=walls.some(f=>rays.some(p=>losEntry(p,{x:p.x+dx,y:p.y+dy},f)<=1));
      }
    }
    if(phase!=='movement')continue;
    const limit=parseFloat(u?.stats.M)+(e.advanceRound===state.flow[state.stepIndex].round?e.advanceInches||0:0);
    const used=m.moveKey===state.flow[state.stepIndex].instance ? m.moved : 0;
    if (Number.isFinite(limit)) excess=Math.max(excess, used+Math.hypot(to.x-m.x,to.y-m.y)-limit);
  }
  const warnings=[];
  if(wall)warnings.push('This path crosses a dense wall. Check the 2″ height limit, vertical travel or an applicable ability (13.06).');
  if(excess>0.005)warnings.push('This path exceeds normal movement by '+excess.toFixed(2)+'″.');
  return warnings.length?warnings.join(' ')+' Allow this move?':'';
}

// Check the whole unit on phase exit so individual drags may separate models temporarily.
export function incoherentUnits(state) {
  const step=state.flow[state.stepIndex];
  if (!['movement','charge','fight'].includes(step?.phase)) return [];
  const problems=[];
  for (const e of Object.values(state.battleMap.unitsOnMap)) {
    if (e.models.length<2 || (step.phase!=='fight' && e.player!==(step.player==='p1'?'player1':'player2'))) continue;
    if (e.models.some(m=>{
      const gaps=e.models.filter(other=>other!==m).map(other=>gapInches(m,other));
      return Math.min(...gaps)>2.00001 || Math.max(...gaps)>9.00001;
    })) problems.push(state[e.player].army?.units.find(u=>u.id===e.unitId)?.name || e.unitId);
  }
  return problems;
}

// The roll is a budget. A charge only takes effect after the player finishes moving.
export function chargeDistances(state,entry) {
  if(!entry)return [];
  const l=getActiveBattleLayout(state.battleMap);
  const on=m=>m.x>=0&&m.x<=l.width&&m.y>=0&&m.y<=l.height;
  const friendly=entry.models.filter(on);
  return Object.entries(state.battleMap.unitsOnMap).filter(([,e])=>e.player!==entry.player)
    .map(([key,e])=>{
      const models=e.models.filter(on);
      const distance=Math.min(...friendly.flatMap(m=>models.map(n=>gapInches(m,n))));
      const name=state[e.player].army.units.find(u=>u.id===e.unitId)?.name||e.unitId;
      return {key,name,distance,models};
    }).filter(t=>Number.isFinite(t.distance)).sort((a,b)=>a.distance-b.distance);
}

export function eligibleChargeTargets(state,entry){
  const map=state.battleMap,mode=map.reaction?.mode;
  const phaseKey=state.flow[state.stepIndex]?.instance;
  return chargeDistances(state,entry).filter(t=>t.distance<=(mode==='fray'?6:12)+.00001 &&
    (mode!=='leap'||(map.unitsOnMap[t.key].chargedThisTurn && map.declared?.[t.key]===phaseKey)));
}

export function chargeFinishProblem(state) {
  const map=state.battleMap,c=map.pendingCharge;
  if(!c)return 'No charge in progress.';
  const e=map.unitsOnMap[c.key];
  if(!e)return 'The charging unit is missing.';
  const enemies=chargeDistances(state,e);
  const targets=enemies.filter(t=>c.targets.includes(t.key));
  if(targets.length!==c.targets.length || targets.some(t=>t.distance>2.00001))return 'End within 2″ of every chosen target.';
  if(enemies.some(t=>t.distance<=2.00001&&!c.targets.includes(t.key)))return 'An unselected enemy is engaged.';
  const models=targets.flatMap(t=>t.models);
  for(const m of e.models){
    const before=c.origin.find(o=>o.id===m.id);
    if(!before || !models.some(n=>gapInches(m,n)<gapInches(before,n)-.00001))
      return 'Each model must finish closer to a chosen enemy.';
  }
  return '';
}
