/**
 * SVG map rendering for Battle Sim — grid, terrain, models, radii, LOS.
 */

import { diagramBackdrop } from './layoutData/diagrams.js';
import { getLayoutById, getActiveBattleLayout } from './layouts.js';
import { boardSizeForLayout } from './battleMapState.js';

const PPI = 12; // pixels per inch in SVG user space

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
}

function toPx(inches) {
  return inches * PPI;
}

export function getPixelsPerInch() {
  return PPI;
}

function renderGrid(width, height) {
  const lines = [];
  for (let x = 0; x <= width; x++) {
    const bold = x === 0 || x === width || x % 6 === 0;
    lines.push(
      `<line x1="${toPx(x)}" y1="0" x2="${toPx(x)}" y2="${toPx(height)}" stroke="${bold ? '#354e5b' : '#1e323e'}" stroke-width="${bold ? 2 : 1}" />`,
    );
  }
  for (let y = 0; y <= height; y++) {
    const bold = y === 0 || y === height || y % 6 === 0;
    lines.push(
      `<line x1="0" y1="${toPx(y)}" x2="${toPx(width)}" y2="${toPx(y)}" stroke="${bold ? '#354e5b' : '#1e323e'}" stroke-width="${bold ? 2 : 1}" />`,
    );
  }
  return `<g class="map-grid">${lines.join('')}</g>`;
}

function polyPoints(polygon) {
  return polygon.map((p) => `${toPx(p.x)},${toPx(p.y)}`).join(' ');
}

function renderDeploymentZones(zones) {
  return (zones || [])
    .map((zone) => {
      const color = zone.color === 'red' ? '#dc2626' : '#2563eb';
      const fill = zone.color === 'red' ? 'rgba(220, 38, 38, 0.14)' : 'rgba(37, 99, 235, 0.14)';
      if (zone.polygon?.length >= 3) {
        return `<polygon points="${polyPoints(zone.polygon)}" fill="${fill}" stroke="${color}" stroke-width="3" stroke-opacity="0.95" />`;
      }
      const b = zone.bounds;
      if (!b) return '';
      return `<rect x="${toPx(b.x)}" y="${toPx(b.y)}" width="${toPx(b.w)}" height="${toPx(b.h)}" fill="${fill}" stroke="${color}" stroke-width="3" stroke-opacity="0.95" />`;
    })
    .join('');
}

function renderTerrainAreas(areas) {
  return (areas || [])
    .map((area) => {
      const fill = area.isObjective ? 'rgba(249, 115, 22, 0.42)' : 'rgba(130, 159, 177, 0.32)';
      const stroke = area.isObjective ? 'rgba(249, 115, 22, 0.95)' : 'rgba(184, 202, 214, 0.79)';
      const width = area.isObjective ? '2.5' : '1.5';
      if (area.polygon?.length >= 3) {
        return `<polygon points="${polyPoints(area.polygon)}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" />`;
      }
      const b = area.bounds;
      if (!b) return '';
      return `<rect x="${toPx(b.x)}" y="${toPx(b.y)}" width="${toPx(b.w)}" height="${toPx(b.h)}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" />`;
    })
    .join('');
}

function renderTerrainFeatures(features) {
  return (features || [])
    .map((f) => {
      const fill = f.color === 'green' ? 'rgb(55, 212, 141)' : 'rgb(255, 219, 83)';
      const stroke = f.color === 'green' ? '#15803d' : '#a16207';
      const attrs = `fill="${fill}" stroke="${stroke}" stroke-width="1" data-feature-id="${esc(f.id)}" data-solid="${f.solid ? '1' : '0'}"`;
      if (f.polygon?.length >= 3) {
        return `<polygon points="${polyPoints(f.polygon)}" ${attrs} />`;
      }
      const b = f.bounds;
      if (!b) return '';
      return `<rect x="${toPx(b.x)}" y="${toPx(b.y)}" width="${toPx(b.w)}" height="${toPx(b.h)}" ${attrs} />`;
    })
    .join('');
}

function renderMeasurements(measurements) {
  if (!measurements) return '';
  const lines = (measurements.lines || [])
    .map(
      (l) =>
        `<line x1="${toPx(l.x1)}" y1="${toPx(l.y1)}" x2="${toPx(l.x2)}" y2="${toPx(l.y2)}" stroke="#60a5fa" stroke-width="1.5" stroke-opacity="0.85" pointer-events="none" />`,
    )
    .join('');
  const labels = (measurements.labels || [])
    .map((lab) => {
      const x = toPx(lab.x);
      const y = toPx(lab.y);
      return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle" fill="#3b82f6" stroke="#fff" stroke-width="3" paint-order="stroke" font-size="11" font-weight="700" pointer-events="none">${esc(lab.text)}</text>`;
    })
    .join('');
  return `<g class="map-measurements">${lines}${labels}</g>`;
}

function radiusStroke(kind) {
  if (kind === 'move') return '#38bdf8';
  if (kind === 'charge') return '#fb923c';
  if (kind === 'synapse') return '#c084fc';
  if (kind === 'engagement') return '#f87171';
  if (kind === 'pile') return '#c084fc';
  return '#fbbf24';
}

function renderRadii(radii) {
  return (radii || [])
    .map((r) => {
      const stroke = radiusStroke(r.kind);
      const dash = r.kind === 'engagement' ? '2 3' : '6 4';
      return `<circle cx="${toPx(r.x)}" cy="${toPx(r.y)}" r="${toPx(r.radius)}" fill="${stroke}" fill-opacity="0.08" stroke="${stroke}" stroke-width="2" stroke-dasharray="${dash}" pointer-events="none" />`;
    })
    .join('');
}

function formatInches(n) {
  const v = Math.round(Number(n) * 10) / 10;
  if (!Number.isFinite(v)) return '';
  return Number.isInteger(v) ? `${v}"` : `${v.toFixed(1)}"`;
}

function renderLos(los) {
  if (!los) return '';
  const lines = Array.isArray(los.lines) ? los.lines : los.from && los.to ? [los] : [];
  if (!lines.length) return '';
  return `<g class="map-los" pointer-events="none">${lines
    .map((line) => {
      const blocked = !!line.blocked;
      // Thin, vibrant red; blocked rays slightly dimmer / dashed
      const stroke = blocked ? '#ff2a2a' : '#ff1a1a';
      const width = blocked ? '1.25' : '1.75';
      const dash = blocked ? 'stroke-dasharray="5 4"' : '';
      const opacity = blocked ? '0.85' : '1';
      const seg = `<line x1="${toPx(line.from.x)}" y1="${toPx(line.from.y)}" x2="${toPx(line.to.x)}" y2="${toPx(line.to.y)}" stroke="${stroke}" stroke-width="${width}" stroke-opacity="${opacity}" ${dash} />`;
      // Distance label only when LoS connects (grid units = inches)
      if (blocked || line.distanceIn == null) return seg;
      const midX = toPx((line.from.x + line.to.x) / 2);
      const midY = toPx((line.from.y + line.to.y) / 2);
      const text = 'LoS '+formatInches(line.distanceIn);
      if (!text) return seg;
      return `${seg}<text x="${midX}" y="${midY}" text-anchor="middle" dominant-baseline="middle" fill="#ff1a1a" stroke="#fff" stroke-width="3.5" paint-order="stroke" font-size="12" font-weight="700">${esc(text)}</text>`;
    })
    .join('')}</g>`;
}

function renderRectRing(hw, hl, pad, stroke, opts = {}) {
  const w = (hw + pad) * 2;
  const h = (hl + pad) * 2;
  const dash = opts.dash ? ` stroke-dasharray="${opts.dash}"` : '';
  const fill = opts.fill || 'none';
  const sw = opts.strokeWidth ?? 1.5;
  return `<rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash} pointer-events="none" />`;
}

function renderModels(unitsOnMap, selectedUnitKey, selectedModelId, highlights = {}) {
  const mustTest = highlights.mustTestKeys || new Set();
  const shocked = highlights.shockedKeys || new Set();
  const losCanSee = highlights.losCanSeeIds || new Set();
  return Object.entries(unitsOnMap || {})
    .flatMap(([key, entry]) =>
      (entry.models || []).map((m) => {
        const isUnitSel = key === selectedUnitKey;
        const isModelSel = key === selectedUnitKey && m.id === selectedModelId;
        const fill = entry.player === 'player1' ? '#3b82f6' : '#22c55e';
        const isRect = ['oval','rect'].includes(m.shape) && m.widthIn > 0 && m.lengthIn > 0;
        const r = toPx(m.radiusIn);
        const cx = toPx(m.x);
        const cy = toPx(m.y);
        const rot = Number(m.rotation) || 0;
        const hw = toPx((m.widthIn || 0) / 2);
        const hl = toPx((m.lengthIn || 0) / 2);
        let body;
        let rings;
        if (isRect) {
          body = `<rect x="${-hw}" y="${-hl}" width="${hw * 2}" height="${hl * 2}" fill="${fill}" stroke="#0a0a0a" stroke-width="1.5" />`;
          if (m.shape === 'oval') body = `<ellipse rx="${hw}" ry="${hl}" fill="${fill}" stroke="#060b11" stroke-width="1.5"/>`;
          // Nose mark so facing is obvious when rotating
          body += `<line x1="0" y1="${-hl}" x2="0" y2="${-hl + Math.min(hl * 0.35, toPx(0.45))}" stroke="#0a0a0a" stroke-width="2" pointer-events="none" />`;
          rings = [
            mustTest.has(key) ? renderRectRing(hw, hl, 5, '#5a8fd0', { dash: '5 3', strokeWidth: 2.5 }) : '',
            shocked.has(key)
              ? renderRectRing(hw, hl, 3.5, '#5a8fd0', { fill: 'rgba(45, 75, 130, 0.4)', strokeWidth: 2.5 })
              : '',
            losCanSee.has(m.id) ? renderRectRing(hw, hl, 4, '#ff1a1a', { strokeWidth: 2.25 }) : '',
            isUnitSel ? renderRectRing(hw, hl, 2, '#f8fafc') : '',
            isModelSel ? renderRectRing(hw, hl, 3.5, '#fbbf24', { dash: '3 2' }) : '',
          ].join('');
          // Drag handle: line from center to a point ahead of the nose (selected Frame only)
          if (isModelSel) {
            const handleY = -(hl + toPx(1.05));
            const hitR = Math.max(18, toPx(0.6));
            const knobR = Math.max(8, toPx(0.34));
            body += `<g class="map-rotate-handle" data-rotate-handle="1">
              <line x1="0" y1="0" x2="0" y2="${handleY}" stroke="#fbbf24" stroke-width="2.5" pointer-events="none" />
              <circle class="map-rotate-handle-hit" cx="0" cy="${handleY}" r="${hitR}" fill="transparent" stroke="none" />
              <circle cx="0" cy="${handleY}" r="${knobR}" fill="#fbbf24" stroke="#0a0a0a" stroke-width="1.5" />
            </g>`;
          }
        } else {
          body = `<circle cx="0" cy="0" r="${r}" fill="${fill}" stroke="#0a0a0a" stroke-width="1.5" />`;
          rings = [
            mustTest.has(key)
              ? `<circle cx="0" cy="0" r="${r + 5}" fill="none" stroke="#5a8fd0" stroke-width="2.5" stroke-dasharray="5 3" pointer-events="none" />`
              : '',
            shocked.has(key)
              ? `<circle cx="0" cy="0" r="${r + 3.5}" fill="rgba(45, 75, 130, 0.4)" stroke="#5a8fd0" stroke-width="2.5" pointer-events="none" />`
              : '',
            losCanSee.has(m.id)
              ? `<circle cx="0" cy="0" r="${r + 4}" fill="none" stroke="#ff1a1a" stroke-width="2.25" pointer-events="none" />`
              : '',
            isUnitSel
              ? `<circle cx="0" cy="0" r="${r + 2}" fill="none" stroke="#f8fafc" stroke-width="1.5" pointer-events="none" />`
              : '',
            isModelSel
              ? `<circle cx="0" cy="0" r="${r + 3.5}" fill="none" stroke="#fbbf24" stroke-width="1.5" stroke-dasharray="3 2" pointer-events="none" />`
              : '',
          ].join('');
        }
        const transform = isRect
          ? `translate(${cx} ${cy}) rotate(${rot})`
          : `translate(${cx} ${cy})`;
        return `
          <g class="map-model" data-unit-key="${esc(key)}" data-model-id="${esc(m.id)}" data-player="${esc(entry.player)}" data-unit-id="${esc(entry.unitId)}" data-shape="${isRect ? 'rect' : 'circle'}" data-rotation="${rot}" style="cursor:grab" transform="${transform}">
            ${rings}${body}
          </g>`;
      }),
    )
    .join('');
}

function renderSpecialMarkers(markers, selectedModelId) {
  return (markers || [])
    .map((m) => {
      const r = toPx(m.radiusIn || 0.5);
      const sel =
        selectedModelId === m.id
          ? `<circle cx="${toPx(m.x)}" cy="${toPx(m.y)}" r="${r + 3}" fill="none" stroke="#fbbf24" stroke-width="1.5" />`
          : '';
      return `
        <g class="map-special" data-special-id="${esc(m.id)}" style="cursor:grab">
          ${sel}
          <circle cx="${toPx(m.x)}" cy="${toPx(m.y)}" r="${r}" fill="#a855f7" stroke="#fff" stroke-width="1.5" />
          <text x="${toPx(m.x)}" y="${toPx(m.y) - r - 4}" text-anchor="middle" fill="#e9d5ff" font-size="10">${esc(m.name || 'Marker')}</text>
        </g>`;
    })
    .join('');
}

export function renderMapSvg(state, options = {}) {
  const layout = getActiveBattleLayout(state.battleMap);
  const board = boardSizeForLayout(layout);
  const cam = state.battleMap?.camera || { x: 0, y: 0, zoom: 1 };
  const staging = Object.values(state.battleMap.unitsOnMap || {}).some(e => e.models.some(m =>
    m.x < 0 || m.y < 0 || m.x > board.width || m.y > board.height));
  const pad = !state.started || staging || state.flow[state.stepIndex]?.section === 'setup' ? 8 : 1; // inches of off-board staging visible
  const svgW = toPx(board.width + pad * 2);
  const svgH = toPx(board.height + pad * 2);
  const transform = `translate(${toPx(pad + (cam.x || 0))} ${toPx(pad + (cam.y || 0))}) scale(${cam.zoom || 1})`;
  const selectedSpecial = (state.battleMap?.specialMarkers || []).find(
    (m) => m.id === state.battleMap?.selectedModelId,
  );
  const selectedEntry = state.battleMap?.selectedUnitKey
    ? state.battleMap?.unitsOnMap?.[state.battleMap.selectedUnitKey]
    : null;
  const hull=selectedEntry?.models.find(m=>m.id===state.battleMap.selectedModelId && m.shape==="rect");
  const selectedUnitName = (() => {
    if (!selectedEntry) return '';
    const army = state[selectedEntry.player]?.army;
    const unit = army?.units?.find((u) => u.id === selectedEntry.unitId);
    return unit?.name || 'Unit';
  })();
  const orient = state.battleMap?.layoutTransform?.ops?.length
    ? `<span class="battle-map-orient-badge" title="Layout orientation applied">Oriented</span>`
    : '';

  return `
    <div class="battle-map-viewport" data-map-viewport="1">
      <div class="battle-map-toolbar pro-map-rail">
        <div class="pro-map-rail-group" data-rail="layout">
          <button class="ui-btn" data-action="edit-board">Edit board</button>
          <label class="battle-map-layout-label">
            <select data-action="set-map-layout" aria-label="Battle layout">
              ${(options.layouts || []).map((l) => `<option value="${esc(l.id)}" ${l.id === (state.battleMap?.layoutId || layout.id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}
              <option value="__add_new__">Add new…</option>
            </select>
          </label>
          ${orient}
          ${layout.number && layout.pair ? '<span class="pro-map-rail-label" title="Image-derived geometry. Verify tight calls against the diagram.">Traced · 60 × 44″</span>':''}
          ${layout.diagram?'<strong style="color:#ffca82">Archive · estimated objectives · manual LoS</strong>':''}
        </div>
        <div class="pro-map-rail-group" data-rail="view">
          <span class="pro-map-rail-label">View</span>
          <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="map-zoom" data-delta="0.15" title="Zoom in">+</button>
          <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="map-zoom" data-delta="-0.15" title="Zoom out">−</button>
          <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="map-reset-camera" title="Reset camera">Reset</button>
        </div>
        <div class="pro-map-rail-group" data-rail="tools">
          ${hull?`<button class="ui-btn" data-action="calibrate">${hull.calibrated?'Hull':'Est. hull'} ${Number(hull.widthIn).toFixed(2)} × ${Number(hull.lengthIn).toFixed(2)}″</button>`:'<span class="pro-map-rail-label">Tools</span>'}
          <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="map-flip-horizontal" title="Mirror layout left/right">Flip</button>
          <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="map-rotate-90" title="Rotate layout 90° clockwise">Rotate</button>
          <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="map-reset-orientation" title="Reset flip/rotate" ${state.battleMap?.layoutTransform?.ops?.length ? '' : 'disabled'}>Orient</button>
          <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="add-special-marker" title="Place a special marker">Marker</button>
          ${
            selectedSpecial
              ? `<button type="button" class="ui-btn ui-btn-danger ui-btn-tiny remove-special-btn" data-action="remove-special-marker" data-special-id="${esc(selectedSpecial.id)}">Remove</button>`
              : ''
          }
          ${
            selectedUnitName
              ? `<span class="pro-map-selection" title="Selected unit on map">${esc(selectedUnitName)} selected</span>`
              : ''
          }
        </div>
      </div>
      ${options.reminderHtml || ''}
      <div class="battle-map-body">
        <div class="battle-map-canvas-wrap">
          <svg class="battle-map-svg" width="100%" height="100%" viewBox="0 0 ${svgW} ${svgH}" data-board-w="${board.width}" data-board-h="${board.height}" data-ppi="${PPI}" data-pad="${pad}">
            <rect x="0" y="0" width="${svgW}" height="${svgH}" fill="#09121b" />
            <g class="battle-map-world" transform="${transform}">
              <rect x="0" y="0" width="${toPx(board.width)}" height="${toPx(board.height)}" fill="#12212b" stroke="#63808c" stroke-width="2" />
              ${diagramBackdrop(layout,PPI)}
              ${renderGrid(board.width, board.height)}
              ${renderDeploymentZones(layout.deploymentZones)}
              ${layout.centreLine?.length===2 ? `<polyline class="table-divider" points="${polyPoints(layout.centreLine)}" fill="none" stroke="#eefaff" stroke-opacity=".8" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="1 7" pointer-events="none"/>` : ''}
              ${renderTerrainAreas(layout.terrainAreas)}
              ${renderTerrainFeatures(layout.terrainFeatures)}
              ${renderRadii(options.radii)}
              ${renderModels(
                state.battleMap?.unitsOnMap,
                state.battleMap?.selectedUnitKey,
                state.battleMap?.selectedModelId,
                {
                  ...(options.modelHighlights || {}),
                  losCanSeeIds: new Set(state.battleMap?.losPreview?.canSeeModelIds || []),
                },
              )}
              ${renderSpecialMarkers(state.battleMap?.specialMarkers, state.battleMap?.selectedModelId)}
              ${renderLos(state.battleMap?.losPreview)}
              ${(options.control || []).map((o,i)=>`<g pointer-events="none" transform="translate(${toPx(o.x)} ${toPx(o.y)})">
                <rect x="-33" y="-11" width="66" height="22" rx="5" fill="#071019" stroke="#a8b7c4"/>
                <text text-anchor="middle" y="4" font-size="12" font-weight="bold" fill="white">O${i+1} <tspan fill="#86bfff">${o.player1}</tspan> / <tspan fill="#73efaa">${o.player2}</tspan></text></g>`).join('')}
            </g>
          </svg>
        </div>
        ${options.bodyExtras || ''}
      </div>
    </div>`;
}

/** Client pixels → SVG user units (respects viewBox letterboxing / non-uniform fit). */
export function clientToSvgUser(svgEl, clientX, clientY) {
  if (!svgEl) return { x: 0, y: 0 };
  const ctm = svgEl.getScreenCTM?.();
  if (!ctm) {
    const rect = svgEl.getBoundingClientRect();
    const vb = svgEl.viewBox?.baseVal;
    if (!rect.width || !rect.height || !vb) return { x: 0, y: 0 };
    return {
      x: ((clientX - rect.left) / rect.width) * vb.width,
      y: ((clientY - rect.top) / rect.height) * vb.height,
    };
  }
  const pt = svgEl.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const sp = pt.matrixTransform(ctm.inverse());
  return { x: sp.x, y: sp.y };
}

export function clientToBoardInches(svgEl, clientX, clientY, camera) {
  const pad = Number(svgEl?.dataset?.pad || 8);
  const ppi = Number(svgEl?.dataset?.ppi || PPI);
  const zoom = camera?.zoom || 1;
  const svgPt = clientToSvgUser(svgEl, clientX, clientY);
  const x = (svgPt.x / ppi - pad - (camera?.x || 0)) / zoom;
  const y = (svgPt.y / ppi - pad - (camera?.y || 0)) / zoom;
  return { x, y };
}
