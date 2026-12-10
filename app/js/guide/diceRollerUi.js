/**
 * Visual 40k dice roller panel — select, reroll, remove, modifiers, hit→wound flow.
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
  if (d.value === 1) parts.push('is-one');
  if (d.value === 6) parts.push('is-six');
  return parts.join(' ');
}

function stageTitle(panel) {
  if (panel.mode === 'battleshock') return 'Battle-shock test';
  if (panel.mode === 'generic') return panel.context?.label || 'Dice roll';
  if (panel.stage === 'hit') return 'Roll to hit';
  if (panel.stage === 'wound') return 'Roll to wound';
  if (panel.stage === 'done') return 'Attack resolved';
  return 'Dice';
}

function stageNeed(panel) {
  if (panel.mode === 'battleshock') return panel.context?.need;
  if (panel.stage === 'hit') return panel.context?.needHit;
  if (panel.stage === 'wound') return panel.context?.needWound;
  return panel.context?.need;
}

export function renderDiceRollerPanel(state) {
  const panel = state.dicePanel;
  if (!panel?.open) return '';
  const live = panel.live || {};
  const need = stageNeed(panel);
  const mod = Number(panel.modifier) || 0;
  const ctx = panel.context || {};

  const diceHtml = (panel.pool || [])
    .map(
      (d) => `
      <button type="button" class="${dieClass(d)}" data-action="dice-toggle" data-die-id="${esc(d.id)}" ${d.removed ? 'disabled' : ''} title="${d.removed ? 'Removed' : `Select die (${d.value})`}">
        <span class="dice-value">${esc(d.value)}</span>
        ${d.critical && !d.removed ? '<span class="dice-tag">CRIT</span>' : ''}
        ${!d.critical && d.success && !d.removed ? '<span class="dice-tag">OK</span>' : ''}
        ${d.success === false && !d.removed ? '<span class="dice-tag">FAIL</span>' : ''}
      </button>`,
    )
    .join('');

  const summaryBits = [];
  if (panel.mode === 'attack') {
    summaryBits.push(`Gathered ${panel.summary?.gathered ?? 0}`);
    if (panel.stage !== 'hit') summaryBits.push(`Hits ${panel.summary?.hits ?? 0} (${panel.summary?.critHits ?? 0} crit)`);
    if (panel.stage === 'done') summaryBits.push(`Wounds ${panel.summary?.wounds ?? 0} (${panel.summary?.critWounds ?? 0} crit)`);
  }
  if (panel.mode === 'battleshock') {
    summaryBits.push(`2D6 = ${panel.summary?.total ?? '—'} vs ${panel.summary?.need}+`);
    summaryBits.push(panel.summary?.success ? 'PASSED' : 'FAILED');
  }

  const advanceLabel =
    panel.mode === 'attack' && panel.stage === 'hit'
      ? 'Keep hits → Wound'
      : panel.mode === 'attack' && panel.stage === 'wound'
        ? 'Confirm wounds'
        : '';

  return `
    <div class="dice-panel-backdrop" data-action="dice-close">
      <div class="dice-panel" role="dialog" aria-modal="true" aria-labelledby="dice-panel-title">
        <div class="dice-panel-header">
          <div>
            <h2 id="dice-panel-title">${esc(stageTitle(panel))}</h2>
            <p class="dice-panel-meta">
              ${panel.mode === 'attack' ? `${esc(ctx.attackerName)} → ${esc(ctx.targetName)} · ${esc(ctx.weaponName)}` : esc(ctx.unitName || ctx.label || '')}
              ${need != null ? ` · Need <strong>${esc(need)}+</strong>` : ''}
              ${mod ? ` · Mod <strong>${mod > 0 ? '+' : ''}${esc(mod)}</strong>` : ''}
            </p>
          </div>
          <button type="button" class="unit-modal-close" data-action="dice-close" aria-label="Close">×</button>
        </div>
        <div class="dice-panel-body">
          <div class="dice-rules-strip">
            <span>1s always fail</span>
            <span>6s always critical</span>
            <span>Click dice to select · reroll or remove</span>
          </div>
          <div class="dice-mod-row" role="group" aria-label="Modifier">
            <span class="dice-mod-label">Modifier</span>
            ${[-2, -1, 0, 1, 2]
              .map(
                (n) =>
                  `<button type="button" class="ui-btn ui-btn-tiny ${mod === n ? 'is-active' : ''}" data-action="dice-set-mod" data-mod="${n}">${n > 0 ? '+' : ''}${n}</button>`,
              )
              .join('')}
          </div>
          <div class="dice-tray" data-dice-tray="1">${diceHtml || '<p class="dice-empty">No dice left in the pool.</p>'}</div>
          <div class="dice-live-stats">
            ${
              panel.mode === 'battleshock'
                ? `<span class="${panel.summary?.success ? 'tone-good' : 'tone-bad'}">${panel.summary?.success ? 'Test passed' : 'Test failed'}</span>`
                : `<span>Active ${live.active ?? 0}</span>
                   <span class="tone-good">Success ${live.success ?? 0}</span>
                   <span class="tone-crit">Crit ${live.critical ?? 0}</span>
                   <span class="tone-bad">Fail ${live.fail ?? 0}</span>`
            }
          </div>
          ${summaryBits.length ? `<div class="dice-summary">${summaryBits.map((b) => `<span>${esc(b)}</span>`).join('')}</div>` : ''}
          <div class="dice-actions">
            <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="dice-select-all">Select all</button>
            <button type="button" class="ui-btn ui-btn-ghost ui-btn-tiny" data-action="dice-clear-select">Clear select</button>
            <button type="button" class="ui-btn ui-btn-ghost" data-action="dice-reroll-selected">Reroll selected</button>
            <button type="button" class="ui-btn ui-btn-ghost" data-action="dice-remove-selected">Remove selected</button>
            <button type="button" class="ui-btn ui-btn-ghost" data-action="dice-reroll-all">Reroll all</button>
            ${
              panel.mode === 'battleshock'
                ? `<button type="button" class="ui-btn ui-btn-primary" data-action="dice-reroll-ld">Reroll 2D6</button>
                   <button type="button" class="ui-btn ${panel.summary?.success ? 'ui-btn-ghost' : 'ui-btn-danger'}" data-action="dice-apply-ld">${panel.summary?.success ? 'Clear shock (passed)' : 'Mark shocked (failed)'}</button>`
                : ''
            }
            ${advanceLabel ? `<button type="button" class="ui-btn ui-btn-primary" data-action="dice-advance">${esc(advanceLabel)}</button>` : ''}
            ${panel.stage === 'done' ? `<button type="button" class="ui-btn ui-btn-primary" data-action="dice-close">Done</button>` : ''}
          </div>
          ${
            panel.log?.length
              ? `<details class="dice-log"><summary>Roll log</summary><ul>${panel.log.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></details>`
              : ''
          }
        </div>
      </div>
    </div>`;
}

export function bindDiceRollerEvents(root, state, dispatch) {
  if (!root.querySelector('.dice-panel')) return;

  root.querySelectorAll('[data-action="dice-close"]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (el.classList.contains('dice-panel-backdrop') && e.target !== el) return;
      dispatch({ type: 'DICE_CLOSE' });
    });
  });
  root.querySelector('.dice-panel')?.addEventListener('click', (e) => e.stopPropagation());

  root.querySelectorAll('[data-action="dice-toggle"]').forEach((btn) => {
    btn.addEventListener('click', () => dispatch({ type: 'DICE_TOGGLE_DIE', dieId: btn.dataset.dieId }));
  });
  root.querySelectorAll('[data-action="dice-set-mod"]').forEach((btn) => {
    btn.addEventListener('click', () => dispatch({ type: 'DICE_SET_MODIFIER', modifier: Number(btn.dataset.mod) }));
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
  root.querySelector('[data-action="dice-remove-selected"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_REMOVE_SELECTED' }),
  );
  root.querySelector('[data-action="dice-reroll-all"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_REROLL_ALL' }),
  );
  root.querySelector('[data-action="dice-advance"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_ADVANCE_STAGE' }),
  );
  root.querySelector('[data-action="dice-reroll-ld"]')?.addEventListener('click', () =>
    dispatch({ type: 'DICE_REROLL_LD' }),
  );
  root.querySelector('[data-action="dice-apply-ld"]')?.addEventListener('click', () => {
    const panel = state.dicePanel;
    if (!panel || panel.mode !== 'battleshock') return;
    const player = panel.context.player;
    const unitId = panel.context.unitId;
    const passed = !!panel.summary?.success;
    // Failed → ensure shocked; passed → clear shock
    const shocked = new Set(state.battleShocked?.[player] || []);
    const isShocked = shocked.has(unitId);
    if (passed && isShocked) {
      dispatch({ type: 'TOGGLE_BATTLE_SHOCK', player, unitId });
    } else if (!passed && !isShocked) {
      dispatch({ type: 'TOGGLE_BATTLE_SHOCK', player, unitId });
    }
    dispatch({
      type: 'SHOW_TOAST',
      message: passed ? `${panel.context.unitName} passed battle-shock.` : `${panel.context.unitName} failed battle-shock.`,
      tone: passed ? 'good' : 'warn',
    });
    dispatch({ type: 'DICE_CLOSE' });
  });
}
