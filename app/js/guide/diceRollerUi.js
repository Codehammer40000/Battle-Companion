import { eligibleChargeTargets } from '../battleSim/checks.js';
let rollerMinimized=false;

function rollProgress(panel){
  if(panel.mode!=='attack')return '';
  const stages=[['weapon','Profile'],['gather','Attacks'],['hit','Hit'],['wound','Wound'],['save','Save'],['fnp','FNP'],['done','Result']];
  const current=stages.findIndex(([key])=>key===panel.stage);
  return '<div class="roll-progress">'+stages.map(([key,name],i)=>
    `<span class="${i<current?'past':i===current?'now':''}" ${i===current?'aria-current="step"':''}>${name}</span>`).join('')+'</div>';
}

function faceTotals(active,faces){
  if(!active.length || faces>12)return '';
  const bins=Array.from({length:faces},(_,i)=>active.filter(d=>d.value===i+1));
  return '<div class="roll-bins" aria-label="Select dice by value">'+bins.map((dice,i)=>
    `<button type="button" data-face="${i+1}" aria-label="Select ${dice.length} dice showing ${i+1}" aria-pressed="${!!dice.length&&dice.every(d=>d.selected)}" ${dice.length?'':'disabled'}><b>${i+1}</b><span>×${dice.length}</span></button>`).join('')+'</div>';
}

/**
 * Floating 40k dice tray — tap to select, add dice, drag to move.
 */

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
}

function dieClass(d) {
  const parts = ['dice-face'];
  if (d.removed) parts.push('is-removed');
  if (d.selected) parts.push('is-selected');
  if (!d.removed && d.critical) parts.push('is-crit');
  else if (!d.removed && d.success) parts.push('is-success');
  else if (!d.removed && d.success === false) parts.push('is-fail');
  return parts.join(' ');
}

function stageTitle(panel) {
  if (panel.mode === 'battleshock') return 'Battle-shock test';
  if (panel.mode === 'advance') return 'Advance roll';
  if (panel.mode === 'charge') return panel.context?.cap ? 'Into the Fray · 2D6' : 'Charge roll (2D6)';
  if (panel.mode === 'generic') return panel.context?.label || 'Ad hoc dice';
  if (panel.stage === 'weapon') return 'Select weapon';
  if (panel.stage === 'gather') {
    const label = panel.context?.attackExpr?.label || panel.context?.attacksStat || 'A';
    return `Roll attacks (A ${label})`;
  }
  if (panel.stage === 'hit') return 'Roll to hit';
  if (panel.stage === 'wound') return 'Roll to wound';
  if (panel.stage === 'save') return 'Armor / invuln save';
  if (panel.stage === 'fnp') return 'Feel No Pain';
  if (panel.stage === 'done') return 'Attack resolved';
  return 'Dice';
}

function trayStageNeed(panel) {
  if (panel.mode === 'battleshock') return panel.context?.need;
  if (panel.stage === 'gather') return null;
  if (panel.stage === 'hit') return panel.context?.needHit;
  if (panel.stage === 'wound') return panel.context?.needWound;
  if (panel.stage === 'save') return panel.context?.saveProfile?.need;
  if (panel.stage === 'fnp') return panel.context?.fnp;
  if (panel.mode === 'advance' || panel.mode === 'charge') return null;
  return panel.context?.need;
}

function rulesStrip(panel) {
  if (panel.mode === 'charge') {
    return `<span>2D6 charge roll</span><span>${panel.context.cap?'6″ maximum after modifiers':'Apply any charge modifier'}</span><span>Must end in Engagement Range</span><span>Tap dice to select</span>`;
  }
  if (panel.stage === 'gather') {
    const expr = panel.context?.attackExpr;
    const mod = expr?.mod
      ? expr.mod > 0
        ? `+${expr.mod} per firer`
        : `${expr.mod} per firer`
      : 'no modifier';
    return `<span>A is ${esc(expr?.label || 'random')}</span><span>${esc(mod)}</span><span>Total = dice sum + mod</span><span>Tap dice to select</span>`;
  }
  if (panel.stage === 'save') {
    return `<span>1s always fail</span><span>AP modifies armor</span><span>Invuln ignores AP</span><span>Tap dice to select</span>`;
  }
  if (panel.stage === 'fnp') {
    return `<span>Per damage point</span><span>Success ignores that point</span><span>Tap dice to select</span>`;
  }
  if (panel.mode === 'advance') {
    return `<span>1D6 added to Move</span><span>Tap dice to select</span>`;
  }
  if (panel.stage === 'hit') {
    const ab = panel.context?.weaponAbilities;
    const bits = ['<span>1s always fail</span>', '<span>6s always critical</span>'];
    if (ab?.sustainedHits) bits.push(`<span>Sustained Hits ${esc(ab.sustainedHits)}</span>`);
    if (ab?.lethalHits) bits.push('<span>Lethal Hits (crit → auto-wound)</span>');
    bits.push('<span>Tap dice to select</span>');
    return bits.join('');
  }
  if (panel.stage === 'wound') {
    const ab = panel.context?.weaponAbilities;
    const bits = ['<span>1s always fail</span>', '<span>6s always critical</span>'];
    if (ab?.devastatingWounds) bits.push('<span>Devastating Wounds (crit → skip save)</span>');
    bits.push('<span>Tap dice to select</span>');
    return bits.join('');
  }
  return `<span>Tap dice to select them for rerolls</span>`;
}

function successLabel(panel) {
  if (panel.stage === 'save') return 'Saved';
  if (panel.stage === 'fnp') return 'Ignored';
  return 'Success';
}

function failLabel(panel) {
  if (panel.stage === 'save') return 'Unsaved';
  if (panel.stage === 'fnp') return 'Felt';
  return 'Fail';
}

export function renderDiceRollerPanel(state) {
  const panel = state.dicePanel;
  if (!panel?.open){rollerMinimized=false;return '';}
  const live = panel.live || {};
  const need = trayStageNeed(panel);
  const mod = Number(panel.modifier) || 0;
  const saveMod = panel.stage === 'save' ? (panel.context?.saveProfile?.modifier || 0) + mod : mod;
  const ctx = panel.context || {};
  const pos = panel.pos || { x: 24, y: 120 };

  const free=panel.mode==='generic';
  const charge=panel.mode==='charge';
  const targets=charge?eligibleChargeTargets(state,state.battleMap.unitsOnMap[ctx.unitKey]).filter(t=>t.distance<=12.00001):[];
  const reachable=targets.filter(t=>t.distance<=live.chargeInches+.00001);
  const chargeList=charge?`<fieldset class="charge-targets"><legend>Choose charge targets · ${live.chargeInches}″ maximum</legend>
    ${targets.map(t=>`<label><input type="checkbox" data-charge-to value="${esc(t.key)}" ${reachable.includes(t)?(t===reachable[0]?'checked':''):'disabled'}>
      ${esc(t.name)} <span>${t.distance.toFixed(1)}″</span></label>`).join('')}
    ${!reachable.length?'<p>No reachable enemy. Reroll if allowed or end the attempt.</p>':''}</fieldset>`:'';
  const fixed=['charge','advance','battleshock'].includes(panel.mode);
  const editable=!['weapon','done','apply'].includes(panel.stage);
  const active=(panel.pool||[]).filter(d=>!d.removed);
  const selected=active.filter(d=>d.selected).length;
  const faces=active[0]?.faces||ctx.faces||6;
  const sum=active.reduce((n,d)=>n+d.value,0);
  const targetOptions=n=>Array.from({length:n-1},(_,i)=>'<option value="'+(i+2)+'" '+(need===i+2?'selected':'')+'>'+(i+2)+'+</option>').join('');
  const builder=free?`<form class="pool-builder">
    <label>Dice<input type="number" min="1" max="200" value="${Math.min(200,active.length||1)}" required name="count"></label>
    <label>Type<select name="faces"><option value="6">D6</option><option value="3" ${faces===3?'selected':''}>D3</option></select></label>
    <label>Target<select name="need">${targetOptions(faces)}</select></label>
    <button type="submit" class="ui-btn ui-btn-primary">Roll pool</button>
    <div>${[1,2,5,10,20,40].map(n=>`<button class="ui-btn" type="submit" value="${n}" formnovalidate>${n}×</button>`).join('')}</div>
    </form>`:'';
  const diceHtml = (panel.pool || [])
    .filter((d) => !d.removed)
    .map(
      (d) => `
      <button type="button" class="${dieClass(d)}" data-action="dice-die" data-die-id="${esc(d.id)}" aria-pressed="${!!d.selected}" title="Toggle selection (${d.value})" ${editable?'':'disabled'}>
        <span class="dice-value">${esc(d.value)}</span>
        ${d.critical ? '<span class="dice-tag">CRIT</span>' : ''}
        ${!d.critical && d.success ? `<span class="dice-tag">${panel.stage === 'save' ? 'SV' : panel.stage === 'fnp' ? 'FNP' : 'OK'}</span>` : ''}
        ${d.success === false ? `<span class="dice-tag">${panel.stage === 'save' ? 'GOES' : panel.stage === 'fnp' ? 'HURT' : 'FAIL'}</span>` : ''}
      </button>`,
    )
    .join('');

  const weapons = ctx.weapons || [];
  const selectedWeapon = ctx.weapon || null;
  const selectedKey = `${selectedWeapon?.unitId || ctx.attackerUnitId || ''}::${selectedWeapon?.weaponIndex ?? ctx.weaponIndex}`;
  const selectedLabel = selectedWeapon
    ? selectedWeapon.displayName ||
      `${selectedWeapon.name}${selectedWeapon.count > 1 ? ` ×${selectedWeapon.count}` : ''}`
    : '';
  const abilityLabels =
    ctx.weaponAbilities?.labels ||
    (selectedWeapon?.keywords
      ? String(selectedWeapon.keywords)
          .split(/[,;]/)
          .map((s) => s.trim())
          .filter((s) => /sustained|lethal|devastating/i.test(s))
      : []);
  const canPickWeapon = panel.mode === 'attack' && panel.stage === 'weapon';
  const weaponPicker = canPickWeapon
    ? `<div class="dice-weapon-block">
        ${
          selectedWeapon
            ? `<div class="dice-weapon-selected" aria-live="polite">
                <span class="dice-weapon-selected-label">Selected</span>
                <strong>${esc(selectedLabel)}</strong>
                <span class="dice-weapon-selected-stats">A ${esc(selectedWeapon.a)} · ${panel.context?.kind === 'melee' ? 'WS' : 'BS'} ${esc(selectedWeapon.ws || selectedWeapon.bs || '—')} · S ${esc(selectedWeapon.s)} · AP ${esc(selectedWeapon.ap)} · D ${esc(selectedWeapon.d)} · ${esc(String(selectedWeapon.firers || selectedWeapon.count || 1))} firer${Number(selectedWeapon.firers || selectedWeapon.count || 1) === 1 ? '' : 's'}</span>
                ${
                  abilityLabels.length
                    ? `<span class="dice-weapon-abilities">${abilityLabels.map((l) => `<span class="dice-ability-chip">${esc(l)}</span>`).join('')}</span>`
                    : ''
                }
              </div>`
            : `<div class="dice-weapon-selected is-empty">Select a weapon profile below</div>`
        }
        <div class="dice-weapon-picker" role="listbox" aria-label="Weapon profiles">
          <span class="dice-mod-label">Choose profile · ${weapons.length} available</span>
          ${weapons
            .map((w, i) => {
              const key = `${w.unitId || ''}::${w.weaponIndex ?? i}`;
              const active =
                !!selectedWeapon &&
                (key === selectedKey ||
                  (w.unitId === selectedWeapon.unitId &&
                    Number(w.weaponIndex) === Number(selectedWeapon.weaponIndex)) ||
                  (w.name === selectedWeapon.name &&
                    w.unitId === selectedWeapon.unitId &&
                    Number(w.count) === Number(selectedWeapon.count)));
              const label = w.displayName || `${w.name}${w.count > 1 ? ` ×${w.count}` : ''}`;
              return `<button type="button" class="dice-weapon-btn ${active ? 'is-weapon-selected' : ''}" data-action="dice-pick-weapon" data-list-index="${i}" data-unit-id="${esc(w.unitId || '')}" data-weapon-index="${w.weaponIndex ?? i}" role="option" aria-selected="${active ? 'true' : 'false'}" title="A ${esc(w.a)} · S ${esc(w.s)} · AP ${esc(w.ap)} · D ${esc(w.d)} · ${w.firers || w.count || 1} firer(s)">${active ? '<span class="dice-weapon-check" aria-hidden="true">✓</span> ' : ''}<span class="dice-weapon-btn-name">${esc(w.name)} ×${esc(w.firers||1)}<small>${esc(w.unitName)} · A ${esc(w.a)} · S ${esc(w.s)} · AP ${esc(w.ap)} · D ${esc(w.d)}</small></span></button>`;
            })
            .join('') || '<span class="dice-empty">No weapons</span>'}
        </div>
        ${(ctx.unavailable||[]).map(w=>`<div class="blocked-profile"><b>${esc(w.name)}</b> · ${esc(w.unit)}<br>${esc(w.reason)}</div>`).join('')}
      </div>`
    : panel.mode === 'attack' && selectedWeapon
      ? `<div class="dice-weapon-selected dice-weapon-selected-sticky" aria-live="polite">
          <span class="dice-weapon-selected-label">Weapon</span>
          <strong>${esc(selectedLabel)}</strong>
          ${
            abilityLabels.length
              ? `<span class="dice-weapon-abilities">${abilityLabels.map((l) => `<span class="dice-ability-chip">${esc(l)}</span>`).join('')}</span>`
              : ''
          }
        </div>`
      : '';

  const summaryBits = [];
  if (panel.mode === 'attack') {
    if (panel.summary?.gathered) summaryBits.push(`Atk ${panel.summary.gathered}`);
    if (panel.summary?.hits != null && panel.stage !== 'hit' && panel.stage !== 'weapon') {
      summaryBits.push(`Hits ${panel.summary.hits}`);
    }
    if (panel.summary?.wounds != null && !['hit', 'wound', 'weapon'].includes(panel.stage)) {
      summaryBits.push(`Wounds ${panel.summary.wounds}`);
    }
    if (panel.summary?.unsaved != null && ['fnp', 'done'].includes(panel.stage)) {
      summaryBits.push(`Unsaved ${panel.summary.unsaved}`);
    }
    if (panel.stage === 'done') {
      summaryBits.push(`Damage ${panel.summary?.damageFelt ?? 0}`);
      const allocs = panel.applyResult?.allocations || [];
      for (const a of allocs) {
        if (a.woundsApplied > 0) summaryBits.push(`${a.woundsApplied}W → ${a.name}`);
      }
    }
  }
  if (panel.mode === 'battleshock') {
    summaryBits.push(`${panel.context.count || 2}D6 = ${panel.summary?.total ?? '—'} vs ${panel.summary?.need}+`);
    summaryBits.push(panel.summary?.success ? 'PASSED' : 'FAILED');
  }
  if (panel.mode === 'advance') {
    summaryBits.push(`Advance +${live.advanceInches ?? panel.pool?.find((d) => !d.removed)?.value ?? 0}"`);
  }
  if (panel.mode === 'charge') {
    summaryBits.push(`Charge move ${live.chargeInches ?? panel.summary?.chargeInches ?? 0}"`);
  }

  let advanceLabel = '';
  if (panel.mode === 'attack') {
    if (panel.stage === 'weapon') advanceLabel = ctx.weapon?.shotKey?'Fire One Shot':ctx.weaponAbilities?.torrent?'Resolve automatic hits':'Roll attacks';
    else if (panel.stage === 'gather') {
      const n = live.gatherAttacks ?? panel.summary?.gathered ?? 0;
      advanceLabel = `Confirm ${n} base attacks → ${ctx.weaponAbilities?.torrent?'Wound':'Hit'}`;
    } else if (panel.stage === 'hit') advanceLabel = 'Keep hits → Wound';
    else if (panel.stage === 'wound') advanceLabel = 'Keep wounds → Save';
    else if (panel.stage === 'save' && ctx.damageTargets?.length>1) advanceLabel='Resolve saves in order';
    else if (panel.stage === 'save') advanceLabel = ctx.fnp ? 'Failed saves → FNP' : 'Failed saves → Damage';
    else if (panel.stage === 'fnp') advanceLabel = 'Apply damage';
  }

  const showMods = editable &&
    panel.stage !== 'weapon' &&
    panel.stage !== 'gather' &&
    panel.mode !== 'battleshock' &&
    panel.mode !== 'advance';

  const ab = ctx.weaponAbilities || {};
  const optionBtns = [];
  if(ctx.indirect && panel.stage==='weapon')optionBtns.push({key:'spotted',label:'Stationary + spotted',active:ctx.spotted,title:'Remained stationary and target visible to a friendly unit'});
  if (panel.stage==='weapon' && panel.mode === 'attack' && (ab.rapidFire > 0 || ab.melta > 0)) {
    optionBtns.push({
      key: 'halfRange',
      label: ctx.halfRange ? 'Half range ON' : 'Half range',
      active: !!ctx.halfRange,
      title: ab.rapidFire
        ? `Rapid Fire ${ab.rapidFire}${ab.melta ? ` · Melta ${ab.melta}` : ''} — set before rolling attacks`
        : `Melta ${ab.melta} — set before rolling attacks`,
    });
  }
  if (panel.mode === 'attack' && !ctx.snapShot && ab.heavy) {
    optionBtns.push({
      key: 'heavyBonus',
      label: ctx.heavyBonus ? 'Heavy +1 ON' : 'Heavy +1',
      active: !!ctx.heavyBonus,
      title: 'Heavy: +1 to hit if eligible (unengaged, not set up this turn and moved at most 3 inches)',
    });
  }
  if (panel.mode === 'attack' && ctx.kind==='ranged' && !ctx.snapShot && !ctx.indirect && !ab.ignoresCover && ['hit','gather','weapon'].includes(panel.stage)) {
    optionBtns.push({
      key: 'coverBonus',
      label: ctx.coverBonus ? (ctx.weapon?.areaCover?'Area cover ON':'Cover ON') : 'Cover',
      active: !!ctx.coverBonus,
      title: 'Cover worsens BS by 1 (13.08). Area cover is preselected for eligible models. Check partial visibility and special rules.',
    });
  }
  if (panel.mode === 'attack' && ab.ignoresCover) {
    optionBtns.push({
      key: 'coverBonus',
      label: 'Ignores Cover',
      active: true,
      title: 'Ignores Cover — target cannot benefit from cover',
      locked: true,
    });
  }
  if (panel.mode === 'attack' && ab.precision) {
    optionBtns.push({
      key: 'precisionTarget',
      label: ctx.precisionTarget ? 'Precision ON' : 'Precision',
      active: !!ctx.precisionTarget,
      title: 'Allocate to CHARACTER / leader models first',
    });
  }
  if (panel.mode === 'attack' && ab.lance && panel.context?.kind === 'melee') {
    optionBtns.push({
      key: 'lanceBonus',
      label: ctx.lanceBonus ? 'Lance +1 ON' : 'Lance +1',
      active: !!ctx.lanceBonus,
      title: 'Lance: +1 to wound if charged this turn',
    });
  }
  const optionsHtml =
    optionBtns.length && ['weapon', 'gather', 'hit', 'wound', 'save'].includes(panel.stage)
      ? `<div class="dice-mod-row dice-keyword-options" role="group" aria-label="Weapon keyword options">
          <span class="dice-mod-label">Rules</span>
          ${optionBtns
            .map(
              (b) =>
                `<button type="button" class="ui-btn ui-btn-tiny ${b.active ? 'is-active' : ''}" data-action="dice-attack-option" data-key="${esc(b.key)}" ${b.locked ? 'disabled' : ''} title="${esc(b.title)}">${esc(b.label)}</button>`,
            )
            .join('')}
          ${ab.blast ? `<span class="dice-option-note">Blast ${esc(ab.blast)} vs ${esc(ctx.targetModelCount || 0)} models</span>` : ''}
          ${ab.torrent ? `<span class="dice-option-note">Torrent: auto-hit</span>` : ''}
          ${ctx.antiNeed ? `<span class="dice-option-note">Anti ${esc(ctx.antiNeed)}+</span>` : ''}
        </div>`
      : '';

  return `
    <div class="dice-float roll-console ${rollerMinimized?'is-mini':''}" data-dice-float="1" style="left:${Number(pos.x) || 0}px;top:${Number(pos.y) || 0}px" role="dialog" aria-labelledby="dice-panel-title">
      <div class="dice-panel-header" data-dice-drag="1">
        <div>
          <small class="roll-owner">${panel.mode==='attack'?(ctx.kind==='melee'?'FIGHT':'SHOOTING')+' / '+(['save','fnp'].includes(panel.stage)?'DEFENDER':'ATTACKER'):'DICE TRAY'}</small>
          <h2 id="dice-panel-title">${esc(stageTitle(panel))}</h2>
          <p class="dice-panel-meta">
            ${
              panel.mode === 'attack'
                ? `${esc(ctx.attackerName)} → ${esc(ctx.targetName)}${ctx.weaponName ? ` · ${esc(ctx.weaponName)}` : ''}`
                : free ? active.length+'D'+faces : esc(ctx.unitName || ctx.label || '')
            }
            ${need != null ? ` · Need <strong>${esc(need)}+</strong>` : ''}
            ${panel.stage === 'save' && saveMod ? ` · Mod <strong>${saveMod > 0 ? '+' : ''}${esc(saveMod)}</strong>` : ''}
            ${panel.stage !== 'save' && mod ? ` · Mod <strong>${mod > 0 ? '+' : ''}${esc(mod)}</strong>` : ''}
            ${panel.stage === 'save' && ctx.saveProfile ? ` · ${esc(ctx.saveProfile.label)}` : ''}
          </p>
        </div>
        <button type="button" class="ui-btn" data-fold>${rollerMinimized?'Resume':'Minimize'}</button>
        <button type="button" class="unit-modal-close" data-action="dice-close" aria-label="Close">×</button>
      </div>
      ${rollProgress(panel)}
      <div class="dice-panel-body">
        ${builder}
        ${editable?'<div class="dice-rules-strip">'+rulesStrip(panel)+'</div>':''}
        ${panel.stage==='save' && ctx.damageTargets?.length>1 ? '<p>Rolls resolve lowest first. Preview uses the first group. Remaining saves follow the current model.</p>' : ''}
        ${weaponPicker}
        ${optionsHtml}
        ${ctx.snapShot?`<p class="blocked-profile">Fire Overwatch · ${ab.torrent?'Torrent hits automatically':'Unmodified 6s hit · No hit rerolls'} · One target</p>`:''}
        ${ctx.indirect?`<p class="blocked-profile">Indirect fire · Cover applies · No hit rerolls · Unmodified ${ctx.spotted?'1–3':'1–5'} fail</p>`:''}
        ${
          showMods && !(ctx.snapShot && panel.stage==='hit')
            ? `<div class="dice-mod-row" role="group" aria-label="Modifier">
            <span class="dice-mod-label">${panel.stage === 'save' ? 'Extra mod' : 'Modifier'}</span>
            ${[-2, -1, 0, 1, 2]
              .map(
                (n) =>
                  `<button type="button" class="ui-btn ui-btn-tiny ${mod === n ? 'is-active' : ''}" data-action="dice-set-mod" data-mod="${n}">${n > 0 ? '+' : ''}${n}</button>`,
              )
              .join('')}
          </div>`
            : ''
        }
        ${
          editable
            ? `<div class="dice-tray" data-dice-tray="1">${diceHtml || '<p class="dice-empty">No dice — add some.</p>'}</div>`
            : ''
        }
        ${
          editable
            ? `<div class="dice-live-stats" aria-live="polite">
            ${free?'<span>Total '+sum+'</span>':''}
            ${
              panel.mode === 'battleshock'
                ? `<span class="${panel.summary?.success ? 'tone-good' : 'tone-bad'}">${panel.summary?.success ? 'Test passed' : 'Test failed'}</span>`
                : panel.mode === 'advance'
                  ? `<span class="tone-good">Move +${live.advanceInches ?? 0}"</span>`
                  : panel.mode === 'charge'
                    ? `<span>Dice ${live.active ?? 0}</span>
                       <span class="tone-good">Charge move ${live.chargeInches ?? 0}"</span>
                       <span>Choose targets below</span>`
                  : panel.stage === 'gather'
                    ? `<span>Dice ${live.active ?? 0}</span>
                       <span class="tone-crit">A ${esc(live.gatherLabel || ctx.attackExpr?.label || '')}</span>
                       ${live.gatherMod ? `<span>Mod ${live.gatherMod > 0 ? '+' : ''}${esc(live.gatherMod)} / firer</span>` : ''}
                       <span class="tone-good">Attacks ${live.gatherAttacks ?? 0}</span>`
                    : `<span>Active ${live.active ?? 0}</span>
                     <span class="tone-good">${successLabel(panel)} ${live.success ?? 0}</span>
                     ${panel.stage === 'hit' || panel.stage === 'wound' ? `<span class="tone-crit">Crit ${live.critical ?? 0}</span>` : ''}
                     <span class="tone-bad">${failLabel(panel)} ${live.fail ?? 0}</span>`
            }
          </div>`
            : ''
        }
        ${editable&&!fixed?faceTotals(active,faces):''}
        ${chargeList}
        ${panel.stage==='done'?`<div class="roll-result"><b>${panel.applyResult?.woundsApplied||0}</b> wounds to apply · ${esc(ctx.targetName)}</div>`:''}
        ${summaryBits.length ? `<div class="dice-summary">${summaryBits.map((b) => `<span>${esc(b)}</span>`).join('')}</div>` : ''}
        <div class="dice-actions roll-edit">
          ${editable?`
            <button type="button" class="ui-btn" data-action="dice-reroll-selected" ${selected?'':'disabled'}>Reroll selected (${selected})</button>
            <button type="button" class="ui-btn" data-action="dice-select-all">Select all</button>
            <button type="button" class="ui-btn" data-action="dice-clear-select" ${selected?'':'disabled'}>Clear</button>
            <button type="button" class="ui-btn" data-group="ones">Select 1s</button>
            ${!fixed && panel.stage!=='gather'?'<button type="button" class="ui-btn" data-group="fails">Select failures</button>':''}
            ${panel.mode!=='battleshock'?'<button type="button" class="ui-btn" data-action="dice-reroll-all">Reroll all</button>':''}
            ${!fixed?`<button type="button" class="ui-btn" data-action="dice-add-die">+ Die</button>
              <button type="button" class="ui-btn" data-action="dice-add-die" data-count="5">+5</button>
              <button type="button" class="ui-btn ui-btn-danger" data-action="dice-remove-selected" ${selected?'':'disabled'}>Remove selected</button>`:''}
          `:''}
          ${
            panel.mode === 'attack' &&
            panel.stage === 'hit' &&
            (ctx.weaponAbilities?.sustainedHits || 0) > 0 &&
            !ctx.sustainedResolved
              ? `<button type="button" class="ui-btn ui-btn-ghost" data-action="dice-resolve-sustained" title="Add Sustained Hits dice for each critical hit">Add Sustained Hits ${esc(ctx.weaponAbilities.sustainedHits)}</button>`
              : ''
          }
          ${
            panel.mode === 'attack' &&
            panel.stage === 'wound' &&
            ctx.weaponAbilities?.twinLinked
              ? `<button type="button" class="ui-btn ui-btn-ghost" data-action="dice-reroll-failed" title="Twin-linked: reroll failed wound rolls">Twin-linked reroll fails</button>`
              : ''
          }
          ${
            panel.mode === 'attack' && panel.stage === 'done' && ctx.weaponAbilities?.hazardous
              ? `<button type="button" class="ui-btn ui-btn-ghost" data-action="dice-hazard-roll" title="Hazardous: roll after resolving attacks">Hazard roll</button>`
              : ''
          }
        </div>
        ${
          panel.log?.length
            ? `<details class="dice-log"><summary>Roll log</summary><ul>${panel.log.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></details>`
            : ''
        }
      </div>
      <div class="roll-footer">
          ${
            panel.mode === 'battleshock'
              ? `<button type="button" class="ui-btn ui-btn-primary" data-action="dice-reroll-ld">Reroll ${panel.context.count || 2}D6</button>
                 <button type="button" class="ui-btn ${panel.summary?.success ? 'ui-btn-ghost' : 'ui-btn-danger'}" data-action="dice-apply-ld">${panel.summary?.success ? 'Clear shock' : 'Mark shocked'}</button>`
              : ''
          }
          ${
            panel.mode === 'charge'
              ? `<button type="button" class="ui-btn ui-btn-primary" data-action="dice-apply-charge">${reachable.length?'Move up to '+live.chargeInches+'″':'End attempt'}</button>`
              : ''
          }
          ${
            panel.stage === 'weapon'
              ? `<button type="button" class="ui-btn ui-btn-primary" data-action="dice-start-hits" ${ctx.weapon ? '' : 'disabled'}>${esc(advanceLabel)}</button>`
              : ''
          }
          ${advanceLabel && panel.stage !== 'weapon' ? `<button type="button" class="ui-btn ui-btn-primary" data-action="dice-advance">${esc(advanceLabel)}</button>` : ''}
          ${
            panel.stage === 'done' && panel.applyResult?.woundsApplied > 0
              ? `<button type="button" class="ui-btn ui-btn-primary" data-action="dice-apply-wounds">Apply ${panel.applyResult.woundsApplied}W to target</button>`
              : ''
          }
          ${panel.stage === 'done' ? `<button type="button" class="ui-btn ui-btn-ghost" data-action="dice-close">${panel.applyResult?.woundsApplied?'Discard':'Done'}</button>` : ''}
        ${panel.mode==='advance'&&ctx.unitKey?'<button class="ui-btn ui-btn-primary" data-advance-unit>Use +'+live.advanceInches+'″ move</button>':''}
        ${free||panel.mode==='advance'?'<button class="ui-btn ui-btn-primary" data-action="dice-close">Done</button>':''}
      </div>
    </div>`;
}

export function bindDiceRollerEvents(root, state, dispatch) {
  const panelEl = root.querySelector('[data-dice-float]');
  if (!panelEl) return;

  const fit=(x,y)=>{
    panelEl.style.left=Math.max(0,Math.min(x,innerWidth-panelEl.offsetWidth-4))+'px';
    panelEl.style.top=Math.max(0,Math.min(y,innerHeight-panelEl.offsetHeight-4))+'px';
  };
  panelEl.querySelector('[data-fold]').onclick=()=>{
    rollerMinimized=!rollerMinimized;
    panelEl.classList.toggle('is-mini',rollerMinimized);
    panelEl.querySelector('[data-fold]').textContent=rollerMinimized?'Resume':'Minimize';
    fit(parseFloat(panelEl.style.left),parseFloat(panelEl.style.top));
  };
  panelEl.querySelectorAll('[data-face]').forEach(b=>b.onclick=()=>dispatch({type:'DICE_SELECT_GROUP',group:'face',face:Number(b.dataset.face)}));
  fit(parseFloat(panelEl.style.left),parseFloat(panelEl.style.top));
  panelEl.querySelectorAll('[data-action="dice-close"]').forEach(el=>el.onclick=()=>dispatch({type:'DICE_CLOSE'}));
  const form=panelEl.querySelector('.pool-builder');
  if(form){
    const {count,faces,need}=form.elements;
    faces.onchange=()=>{
      const n=Number(faces.value),value=Math.min(n,Number(need.value));
      need.replaceChildren(...Array.from({length:n-1},(_,i)=>new Option((i+2)+'+',i+2)));
      need.value=value;
    };
    need.onchange=()=>{
      const current=state.dicePanel;
      if(Number(faces.value)===(current.context.faces||6)){
        const draft=count.value;
        dispatch({type:'DICE_SET_TARGET',need:Number(need.value)});
        const updated=root.querySelector('.pool-builder input');
        if(updated)updated.value=draft;
      }
    };
    form.onsubmit=e=>{
      e.preventDefault();
      dispatch({type:'DICE_FREE_ROLL',count:Number(e.submitter?.value||count.value),faces:Number(faces.value),need:Number(need.value)});
    };
  }
  panelEl.querySelectorAll('[data-group]').forEach(el=>el.onclick=()=>dispatch({type:'DICE_SELECT_GROUP',group:el.dataset.group}));
  panelEl.querySelector('[data-action=dice-remove-selected]')?.addEventListener('click',()=>dispatch({type:'DICE_REMOVE_SELECTED'}));

  // Drag from header — does not lock the board
  const handle = panelEl.querySelector('[data-dice-drag]');
  if (handle) {
    let dragging = false;
    let ox = 0;
    let oy = 0;
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = panelEl.getBoundingClientRect();
      ox = e.clientX - rect.left;
      oy = e.clientY - rect.top;
      handle.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const x = Math.max(0, e.clientX - ox);
      const y = Math.max(0, e.clientY - oy);
      fit(x,y);
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      const x = parseFloat(panelEl.style.left) || 0;
      const y = parseFloat(panelEl.style.top) || 0;
      dispatch({ type: 'DICE_SET_POS', x, y });
      try {
        handle.releasePointerCapture?.(e.pointerId);
      } catch (_) {
        /* ignore */
      }
    };
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
  }

  root.querySelectorAll('[data-action="dice-die"]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      dispatch({ type: 'DICE_TOGGLE_DIE', dieId: btn.dataset.dieId });
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      dispatch({ type: 'DICE_TOGGLE_DIE', dieId: btn.dataset.dieId });
    });
  });

  root.querySelectorAll('[data-action="dice-set-mod"]').forEach((btn) => {
    btn.addEventListener('click', () => dispatch({ type: 'DICE_SET_MODIFIER', modifier: Number(btn.dataset.mod) }));
  });
  root.querySelectorAll('[data-action="dice-pick-weapon"]').forEach((btn) => {
    btn.addEventListener('click', () =>
      dispatch({
        type: 'DICE_PICK_WEAPON',
        listIndex: Number(btn.dataset.listIndex),
        unitId: btn.dataset.unitId || null,
        weaponIndex: Number(btn.dataset.weaponIndex),
      }),
    );
  });
  root.querySelectorAll('[data-action="dice-add-die"]').forEach((btn) => {
    btn.addEventListener('click', () =>
      dispatch({ type: 'DICE_ADD_DIE', count: Number(btn.dataset.count) || 1 }),
    );
  });
  root.querySelector('[data-action="dice-select-all"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_SELECT_ALL', selected: true }),
  );
  root.querySelector('[data-action="dice-clear-select"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_SELECT_ALL', selected: false }),
  );
  root.querySelector('[data-action="dice-reroll-selected"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_REROLL_SELECTED' }),
  );
  root.querySelector('[data-action="dice-reroll-all"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_REROLL_ALL' }),
  );
  root.querySelector('[data-action="dice-start-hits"]')?.addEventListener('click',()=>{
    if(state.dicePanel.context.indirect&&!confirm('Confirm the firing unit is unengaged, did not advance and can target this unit indirectly. It cannot start an action after shooting.'))return;
    dispatch({type:'DICE_START_HITS',confirmIndirect:true});
  });
  if(state.dicePanel.stage==='hit' && (state.dicePanel.context.indirect||state.dicePanel.context.snapShot))
    panelEl.querySelectorAll('[data-action^="dice-reroll"]').forEach(el=>el.disabled=true);
  panelEl.querySelector('[data-advance-unit]')?.addEventListener('click',()=>dispatch({type:'APPLY_ADVANCE'}));
  root.querySelector('[data-action="dice-advance"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_ADVANCE_STAGE' }),
  );
  root.querySelector('[data-action="dice-reroll-ld"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_REROLL_LD' }),
  );
  root.querySelector('[data-action="dice-apply-wounds"]')?.addEventListener('click', () => {
    const panel = state.dicePanel;
    const r = panel?.applyResult;
    if (!r?.targetPlayer || !r.woundsApplied) return;
    const allocations =
      Array.isArray(r.allocations) && r.allocations.length
        ? r.allocations.filter((a) => a.unitId && a.woundsApplied > 0)
        : r.targetUnitId
          ? [{ unitId: r.targetUnitId, woundsApplied: r.woundsApplied, name: panel.context?.targetName }]
          : [];
    if (!allocations.length) return;
    dispatch({type:'APPLY_ALLOCATION'});
    const detail = allocations.map((a) => `${a.woundsApplied}W → ${a.name || a.unitId}`).join('; ');
    dispatch({
      type: 'SHOW_TOAST',
      message: `Applied ${r.woundsApplied}W (${detail}).`,
      tone: 'warn',
    });
  });
  root.querySelector('[data-action="dice-resolve-sustained"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_RESOLVE_SUSTAINED' }),
  );
  root.querySelector('[data-action="dice-apply-ld"]')?.addEventListener('click', () => {
    const panel = state.dicePanel;
    if (!panel || panel.mode !== 'battleshock') return;
    const player = panel.context.player;
    const unitId = panel.context.unitId;
    const passed = !!panel.summary?.success;
    const shocked = new Set(state.battleShocked?.[player] || []);
    const isShocked = shocked.has(unitId);
    if (passed && isShocked) dispatch({ type: 'TOGGLE_BATTLE_SHOCK', player, groupId: unitId });
    else if (!passed && !isShocked) dispatch({ type: 'TOGGLE_BATTLE_SHOCK', player, groupId: unitId });
    dispatch({
      type: 'SHOW_TOAST',
      message: passed ? `${panel.context.unitName} passed battle-shock.` : `${panel.context.unitName} failed battle-shock.`,
      tone: passed ? 'good' : 'warn',
    });
    dispatch({ type: 'DICE_CLOSE' });
  });
  const chargeButton=panelEl.querySelector('[data-action=dice-apply-charge]');
  if(chargeButton)chargeButton.onclick=()=>{
    if(!panelEl.querySelector('[data-charge-to]:enabled'))return dispatch({type:'DICE_CLOSE',declined:true});
    const targets=[...panelEl.querySelectorAll('[data-charge-to]:checked')].map(el=>el.value);
    dispatch({type:'APPLY_CHARGE_ROLL',targets});
  };
  root.querySelectorAll('[data-action="dice-attack-option"]').forEach((btn) => {
    btn.addEventListener('click', () =>
      dispatch({ type: 'DICE_SET_ATTACK_OPTION', key: btn.dataset.key }),
    );
  });
  root.querySelector('[data-action="dice-reroll-failed"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_REROLL_FAILED' }),
  );
  root.querySelector('[data-action="dice-hazard-roll"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_OPEN_GENERIC', count: 1, need: 1, label: 'Hazardous' }),
  );
}
