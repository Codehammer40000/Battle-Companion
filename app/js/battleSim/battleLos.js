/**
 * Battle Sim shooting LoS — edge-to-edge rays with terrain area/feature rules.
 *
 * Preview (shoot phase):
 * - One ray if any attacker model has clear LoS (distance labeled); otherwise one clipped blocked ray.
 * - Attacking models that can see the target are bordered — not one line per model.
 *
 * Rules:
 * - Measure from any point on attacker base to any point on target base.
 * - Both models' own footprints are exempt from obscuring (13.10).
 * - Dense physical walls still block ground-level shots (13.11).
 * - Light features contribute to obscuring. Check actual height and gaps manually.
 * - Touching centre-objective halves (objectiveType centre) merge into one LoS area:
 *   inside either half counts as inside both. Non-touching centre pieces stay separate.
 */

import { distance, pointInArea, pointInPolygon, pointInRect } from '../geometry.js';
import { getActiveBattleLayout } from './layouts.js';

function lerp(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function edgePointToward(center, radius, toward) {
  const r = Math.max(0, Number(radius) || 0);
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: center.x + (dx / len) * r, y: center.y + (dy / len) * r };
}

function sampleCircle(cx, cy, r, n) {
  const pts = [];
  const rad = Math.max(0, Number(r) || 0);
  if (rad <= 0.01) {
    pts.push({ x: cx, y: cy });
    return pts;
  }
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad });
  }
  return pts;
}

/** Sample perimeter of a Frame rect (SVG rotate: +degrees clockwise with y-down). */
function sampleRotatedRect(model, n = 24) {
  const hw = Math.max(0, Number(model.widthIn) || 0) / 2;
  const hl = Math.max(0, Number(model.lengthIn) || 0) / 2;
  if (hw <= 0.01 && hl <= 0.01) {
    return [{ x: model.x, y: model.y }];
  }
  const rot = ((Number(model.rotation) || 0) * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const toWorld = (lx, ly) => ({
    x: model.x + lx * cos - ly * sin,
    y: model.y + lx * sin + ly * cos,
  });
  const peri = 2 * (hw * 2 + hl * 2);
  const pts = [];
  const count = Math.max(8, n);
  for (let i = 0; i < count; i++) {
    let d = (i / count) * peri;
    let lx;
    let ly;
    const w = hw * 2;
    const h = hl * 2;
    if (d < w) {
      lx = -hw + d;
      ly = -hl;
    } else if (d < w + h) {
      lx = hw;
      ly = -hl + (d - w);
    } else if (d < w + h + w) {
      lx = hw - (d - w - h);
      ly = hl;
    } else {
      lx = -hw;
      ly = hl - (d - w - h - w);
    }
    pts.push(toWorld(lx, ly));
  }
  return pts;
}

export function sampleModelPerimeter(model, n = 28) {
  if (model?.shape === 'oval') {
    const a = model.rotation * Math.PI/180;
    return sampleCircle(0,0,1,n).map(({x,y}) => ({
      x:model.x+(x*model.widthIn*Math.cos(a)-y*model.lengthIn*Math.sin(a))/2,
      y:model.y+(x*model.widthIn*Math.sin(a)+y*model.lengthIn*Math.cos(a))/2
    }));
  }
  if (model?.shape === 'rect' && model.widthIn > 0 && model.lengthIn > 0) {
    return sampleRotatedRect(model, n);
  }
  return sampleCircle(model.x, model.y, model.radiusIn, n);
}

function edgePointOnModel(model, toward) {
  if (['rect','oval'].includes(model?.shape) && model.widthIn > 0 && model.lengthIn > 0) {
    const hw = model.widthIn / 2;
    const hl = model.lengthIn / 2;
    const rot = ((Number(model.rotation) || 0) * Math.PI) / 180;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const dx = toward.x - model.x;
    const dy = toward.y - model.y;
    const lx = dx * cos + dy * sin;
    const ly = -dx * sin + dy * cos;
    const sx = Math.abs(lx) > 1e-9 ? hw / Math.abs(lx) : Infinity;
    const sy = Math.abs(ly) > 1e-9 ? hl / Math.abs(ly) : Infinity;
    const s = model.shape === 'oval' ? 1 / Math.hypot(lx/hw,ly/hl) : Math.min(sx, sy);
    if (!Number.isFinite(s) || s <= 0) return { x: model.x, y: model.y };
    const elx = lx * s;
    const ely = ly * s;
    return {
      x: model.x + elx * cos - ely * sin,
      y: model.y + elx * sin + ely * cos,
    };
  }
  return edgePointToward({ x: model.x, y: model.y }, model.radiusIn || 0, toward);
}

function pointInFeature(point, feature) {
  if (feature?.polygon?.length >= 3) return pointInPolygon(point, feature.polygon);
  if (feature?.bounds) return pointInRect(point, feature.bounds);
  return false;
}

export function modelTouchesArea(model, area) {
  if (!model || !area) return false;
  if (pointInArea({ x: model.x, y: model.y }, area)) return true;
  if(!['oval','rect'].includes(model.shape) && model.radiusIn>0){
    const poly=losBoundary(area);
    for(let i=0,j=poly.length-1;i<poly.length;j=i++){
      const a=poly[j],b=poly[i],dx=b.x-a.x,dy=b.y-a.y;
      const t=Math.min(1,Math.max(0,((model.x-a.x)*dx+(model.y-a.y)*dy)/(dx*dx+dy*dy||1)));
      if(Math.hypot(model.x-a.x-t*dx,model.y-a.y-t*dy)<=model.radiusIn+1e-8)return true;
    }
    return false;
  }
  for (const p of sampleModelPerimeter(model, 32)) {
    if (pointInArea(p, area)) return true;
  }
  return false;
}

export function unitTouchesArea(models, area) {
  return (models || []).some((m) => modelTouchesArea(m, area));
}

function isYellowFeature(f) {
  return f?.color === 'yellow' || f?.category === 'light';
}

function isGreenFeature(f) {
  if (isYellowFeature(f)) return false;
  return f?.color === 'green' || f?.solid === true || f?.category === 'dense';
}

function areaIsSolidBuilding(area, features) {
  return (features || []).some(
    (f) => f.areaId === area.id && (isYellowFeature(f) || isGreenFeature(f)),
  );
}

function aabbTouch(a, b, gap = 0.35) {
  if (!a || !b) return false;
  return !(
    a.x + a.w + gap < b.x ||
    b.x + b.w + gap < a.x ||
    a.y + a.h + gap < b.y ||
    b.y + b.h + gap < a.y
  );
}

function isCentreObjectiveArea(area) {
  const t = area?.objectiveType;
  return !!area?.isObjective && (t === 'centre' || t === 'central' || t === 'center');
}

/**
 * Touching centre-objective halves count as one combined terrain area for LoS.
 * Separate (non-touching) centre pieces stay independent.
 * Returns Map<areaId, Set<areaId>> of full linked groups.
 */
export function buildMergedCentreAreaGroups(areas) {
  const list = areas || [];
  const centrals = list.filter(isCentreObjectiveArea);
  const parent = new Map();

  const find = (id) => {
    if (!parent.has(id)) parent.set(id, id);
    let cur = id;
    while (parent.get(cur) !== cur) cur = parent.get(cur);
    let walk = id;
    while (parent.get(walk) !== cur) {
      const next = parent.get(walk);
      parent.set(walk, cur);
      walk = next;
    }
    return cur;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  for (const c of centrals) parent.set(c.id, c.id);
  for (let i = 0; i < centrals.length; i++) {
    for (let j = i + 1; j < centrals.length; j++) {
      const a=centrals[i], b=centrals[j];
      // Rotated, separated objectives can have overlapping bounding boxes.
      if (aabbTouch(a.bounds,b.bounds) && (losBoundary(a).some(p=>modelTouchesArea({...p,radiusIn:.35},b)) ||
          losBoundary(b).some(p=>modelTouchesArea({...p,radiusIn:.35},a)))) {
        union(centrals[i].id, centrals[j].id);
      }
    }
  }

  const groupsByRoot = new Map();
  for (const c of centrals) {
    const root = find(c.id);
    if (!groupsByRoot.has(root)) groupsByRoot.set(root, new Set());
    groupsByRoot.get(root).add(c.id);
  }

  const byArea = new Map();
  for (const a of list) {
    if (parent.has(a.id)) {
      byArea.set(a.id, groupsByRoot.get(find(a.id)));
    } else {
      byArea.set(a.id, new Set([a.id]));
    }
  }
  return byArea;
}

function expandInsideIds(seeds, areaGroups) {
  const out = new Set();
  for (const id of seeds) {
    const group = areaGroups.get(id) || new Set([id]);
    for (const g of group) out.add(g);
  }
  return out;
}

// Segment/polygon intersections avoid stepping over thin walls on long shots.
function losBoundary(shape) {
  if(shape.polygon?.length>=3)return shape.polygon;
  if(!shape.bounds)return [];
  const {x,y,w,h}=shape.bounds;
  return [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
}

export function losEntry(from,to,shape) {
  const b=shape.bounds;
  if(b && (Math.max(from.x,to.x)<b.x-.02 || Math.min(from.x,to.x)>b.x+b.w+.02 ||
    Math.max(from.y,to.y)<b.y-.02 || Math.min(from.y,to.y)>b.y+b.h+.02))return Infinity;
  if(pointInFeature(from,shape))return 0;
  const dx=to.x-from.x,dy=to.y-from.y,points=losBoundary(shape);
  let best=Infinity;
  for(let i=0,j=points.length-1;i<points.length;j=i++) {
    const a=points[j],b=points[i],sx=b.x-a.x,sy=b.y-a.y;
    const cross=dx*sy-dy*sx;
    if(Math.abs(cross)<1e-10)continue;
    const x=a.x-from.x,y=a.y-from.y;
    const t=(x*sy-y*sx)/cross,u=(x*dy-y*dx)/cross;
    if(t>=0 && t<=1 && u>=0 && u<=1 && t<best)best=t;
  }
  return best;
}

function getLosLayoutContext(layout) {
  const features=layout.terrainFeatures||[], areas=layout.terrainAreas||[];
  return {
    walls:features.filter(isGreenFeature),
    areas,areaGroups:buildMergedCentreAreaGroups(areas),
    obscuring:areas.filter(a=>areaIsSolidBuilding(a,features)),
    membership:new WeakMap(),
  };
}

function occupiedAreas(ctx,model){
  if(!ctx.membership.has(model)){
    const touched=ctx.areas.filter(a=>{
      const b=a.bounds, r=Math.max(model.radiusIn||0, Math.hypot(model.widthIn||0,model.lengthIn||0)/2);
      if(b && (model.x+r<b.x-.02 || model.y+r<b.y-.02 || model.x-r>b.x+b.w+.02 || model.y-r>b.y+b.h+.02))return false;
      return modelTouchesArea(model,a);
    }).map(a=>a.id);
    ctx.membership.set(model,expandInsideIds(touched,ctx.areaGroups));
  }
  return ctx.membership.get(model);
}

export function firstObstructionAlongRay(from,to,layout,attackerModel,losCtx=null,opts={}) {
  const ctx=losCtx||getLosLayoutContext(layout);
  const origin=occupiedAreas(ctx,attackerModel||from);
  const destination=occupiedAreas(ctx,opts.targetModel||to);
  let hit=null;
  function test(shape,kind){
    const t=losEntry(from,to,shape);
    if(t<(hit?.t??Infinity))hit={t,point:lerp(from,to,t),kind,id:shape.id};
  }
  for(const wall of ctx.walls)test(wall,'feature');
  for(const area of ctx.obscuring){
    if(!origin.has(area.id)&&!destination.has(area.id))test(area,'area');
  }
  return hit;
}

function rayBetweenModels(attacker, targetModel, layout, losCtx, opts = {}) {
  const samples = opts.perimeterSamples || 16;
  const tSamples = sampleModelPerimeter(targetModel, samples);
  // Also try toward center for peeking edges
  tSamples.push({ x: targetModel.x, y: targetModel.y });

  let bestClear = null;
  let bestBlocked = null;

  for (const to of tSamples) {
    const from = edgePointOnModel(attacker, to);
    const hit = firstObstructionAlongRay(from, to, layout, attacker, losCtx, {targetModel});
    const dist = distance(from, to);
    if (!hit) {
      if (!bestClear || dist < bestClear.dist) {
        bestClear = { from, to, dist, blocked: false, targetModelId: targetModel.id };
      }
    } else {
      const travel = hit.t * dist;
      if (!bestBlocked || travel > bestBlocked.travel) {
        bestBlocked = {
          from,
          to: hit.point,
          blocked: true,
          travel,
          targetModelId: targetModel.id,
        };
      }
    }
  }

  return bestClear || bestBlocked;
}

/**
 * Compute shoot-phase LoS preview: one ray + which attacker models can see.
 * Uses a layout terrain cache and cheaper sampling for live map preview.
 * @returns {{
 *   lines: Array<{from,to,blocked,distanceIn?:number,attackerModelId?}>,
 *   anyClear: boolean,
 *   canSeeModelIds: string[],
 * } | null}
 */
export function computeBattleLos(state, shooterKey, targetKey) {
  const shooter = state.battleMap?.unitsOnMap?.[shooterKey];
  const target = state.battleMap?.unitsOnMap?.[targetKey];
  if (!shooter?.models?.length || !target?.models?.length) return null;

  const layout = getActiveBattleLayout(state.battleMap);
  if (layout.diagram) return null;
  const losCtx = getLosLayoutContext(layout);
  const previewOpts = { perimeterSamples: 12 };
  const attackerModels = shooter.models;
  const targetModels = target.models;

  const canSeeModelIds = [];
  let bestClear = null;
  let bestBlocked = null;

  for (const atk of attackerModels) {
    let modelClear = null;
    let modelBlocked = null;
    for (const tgt of targetModels) {
      const ray = rayBetweenModels(atk, tgt, layout, losCtx, previewOpts);
      if (!ray) continue;
      if (!ray.blocked) {
        if (!modelClear || ray.dist < modelClear.dist) {
          modelClear = { ...ray, attackerModelId: atk.id };
        }
      } else if (!modelBlocked || ray.travel > modelBlocked.travel) {
        modelBlocked = { ...ray, attackerModelId: atk.id };
      }
    }
    if (modelClear) {
      canSeeModelIds.push(atk.id);
      if (!bestClear || modelClear.dist < bestClear.dist) bestClear = modelClear;
    } else if (modelBlocked) {
      if (!bestBlocked || modelBlocked.travel > bestBlocked.travel) bestBlocked = modelBlocked;
    }
  }

  const anyClear = canSeeModelIds.length > 0;
  const lines = [];

  if (bestClear) {
    const distIn =
      typeof bestClear.dist === 'number' ? bestClear.dist : distance(bestClear.from, bestClear.to);
    lines.push({
      from: bestClear.from,
      to: bestClear.to,
      blocked: false,
      distanceIn: distIn,
      attackerModelId: bestClear.attackerModelId,
    });
  } else if (bestBlocked) {
    // Single clipped ray so blocked LoS is still visible without flooding the map
    lines.push({
      from: bestBlocked.from,
      to: bestBlocked.to,
      blocked: true,
      attackerModelId: bestBlocked.attackerModelId,
    });
  }

  return { lines, anyClear, canSeeModelIds };
}

/** Convenience: LoS from combat.active → combat.target during shooting. */
export function computeLosFromCombat(state) {
  const step = state.flow?.[state.stepIndex];
  const isShoot =
    step && (step.phase === 'shooting' || String(step.id || '').includes('-shoot'));
  if (!isShoot) return null;
  const active = state.combat?.active;
  const target = state.combat?.target;
  if (!active || !target) return null;
  const shooterKey = `${active.player}:${active.unitId}`;
  const targetKey = `${target.player}:${target.unitId}`;
  return computeBattleLos(state, shooterKey, targetKey);
}
