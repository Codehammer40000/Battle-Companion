/**
 * Stratagem deck button + panel UI for Battle Map.
 */

import { parseStratagemHtml } from './stratagemParser.js';

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
}

export function renderStratagemsBtn(state, playerKey) {
  const count = state.stratagems?.[playerKey]?.length || 0;
  const open = state.stratagemPanel?.player === playerKey;
  const label = count ? `Strat (${count})` : 'Strat';
  return `<button type="button" class="ui-btn ui-btn-ghost stratagems-btn ${open ? 'active' : ''} ${count ? 'has-deck' : ''}" data-action="open-stratagems" data-player="${playerKey}" title="Stratagems">${esc(label)}</button>`;
}

function renderPhasePips(phases) {
  if (!phases?.length) return '';
  return phases.map((p) => `<span class="strat-phase-pip" title="${esc(p)}">${esc(p[0] || '?')}</span>`).join('');
}

function renderStratagemCard(s, playerKey, state) {
  const prefix=(state.flow[state.stepIndex]?.instance||'setup')+':';
  const usage=state.stratagemSpent?.[playerKey]||{};
  const spent=usage[prefix+'core:'+s.name.trim().toLowerCase()] || usage[prefix+s.id];
  const cp = state[playerKey]?.score?.cp ?? 0;
  const cost = Math.max(0, Number(s.cp) || 0);
  const canAfford = cp >= cost;
  const phases = s.phases?.length
    ? `<div class="strat-card-phases">${s.phases.map((p) => `<span class="strat-phase-tag">${esc(p)}</span>`).join('')}</div>`
    : '';
  const body = `<div class="strat-card-body">${esc(s.descriptionText)}</div>`;

  const reactive=/^(fire overwatch|heroic intervention)$/i.test(s.name.trim());
  const spendBtn = spent?.reaction ? '<span>Reaction used</span>' : reactive && !spent ?
    `<button class="btn-small" data-reaction-side="${playerKey}">Out-of-phase actions</button>` : spent
    ? `<button type="button" class="btn-small strat-spend-btn used" data-action="unspend-stratagem" data-player="${playerKey}" data-stratagem-id="${esc(s.id)}">Used · Undo (+${spent.cost ?? cost} CP)</button>`
    : `<button type="button" class="btn-small strat-spend-btn" data-action="spend-stratagem" data-player="${playerKey}" data-stratagem-id="${esc(s.id)}" ${canAfford ? '' : 'disabled'} title="${canAfford ? `Spend ${cost} CP` : 'Not enough CP'}">Spend ${cost} CP</button>`;

  return `
    <article class="strat-card turn-${esc(s.turn)} ${spent ? 'is-spent' : ''}">
      <div class="strat-card-head">
        <div class="strat-card-icon" aria-hidden="true">
          <div class="strat-card-pips">${renderPhasePips(s.phases)}</div>
          <div class="strat-card-cp"><span>${esc(s.cp)}</span></div>
        </div>
        <div class="strat-card-titles">
          <h3 class="strat-card-name">${esc(s.name)}</h3>
          <p class="strat-card-meta">${esc(s.turnLabel)}${s.phases?.length ? ` · ${esc(s.phases.join(', '))}` : ''}</p>
        </div>
      </div>
      ${phases}
      ${body}
      <div class="strat-card-actions">${spendBtn}
        ${!reactive && !spent && cost>0 && cp>=cost-1 ? `<button class="btn-small" data-action="spend-stratagem" data-discount="1" data-player="${playerKey}" data-stratagem-id="${esc(s.id)}" title="Apply an eligible 1CP discount, including an unnamed free-use ability">−1 CP rule · pay ${cost-1}</button>`:''}</div>
    </article>`;
}

export function renderStratagemPanel(state) {
  const panel = state.stratagemPanel;
  if (!panel?.player) return '';

  const playerKey = panel.player;
  const player = state[playerKey];
  const deck = state.stratagems?.[playerKey] || [];
  const armyName = player?.army?.name || player?.name || (playerKey === 'player1' ? 'Player 1' : 'Player 2');
  const sideLabel = playerKey === 'player1' ? 'Player 1' : 'Player 2';
  const cp = player?.score?.cp ?? 0;

  const cards = deck.length
    ? `<div class="strat-card-list">${deck.map((s) => renderStratagemCard(s, playerKey, state)).join('')}</div>`
    : `<div class="strat-empty">
        <p>No stratagem deck loaded for ${esc(sideLabel)}.</p>
        <p class="hint">Export your stratagems as HTML from your army builder, then upload the file here.</p>
      </div>`;

  return `
    <div class="strat-panel-backdrop" data-action="close-stratagems">
      <div class="strat-panel" role="dialog" aria-modal="true" aria-labelledby="strat-panel-title">
        <div class="strat-panel-header">
          <div>
            <h2 id="strat-panel-title">Stratagems</h2>
            <p class="strat-panel-meta">${esc(armyName)} · ${deck.length} stratagem${deck.length === 1 ? '' : 's'} · ${cp} CP</p>
          </div>
          <button type="button" class="unit-modal-close" data-action="close-stratagems" aria-label="Close">×</button>
        </div>
        <div class="strat-panel-toolbar">
          <label class="file-btn btn-small">
            ${deck.length ? 'Replace deck (.html)' : 'Upload deck (.html)'}
            <input type="file" accept=".html,.htm,text/html" data-action="load-stratagems" data-player="${playerKey}" hidden />
          </label>
          ${deck.length ? `<button type="button" class="btn-small" data-action="clear-stratagems" data-player="${playerKey}">Clear</button>` : ''}
        </div>
        <div class="strat-panel-body">
          ${state.started&&state.flow[state.stepIndex]?.player&&!state.battleMap.reaction?`<button class="ui-btn reaction-trigger" data-reaction-side="${playerKey}">Out-of-phase actions · P${playerKey.at(-1)}</button>`:''}
          ${cards}
        </div>
      </div>
    </div>`;
}

export function bindStratagemEvents(root, dispatch) {
  root.querySelectorAll('[data-action="open-stratagems"]').forEach((btn) => {
    btn.addEventListener('click', () => dispatch({ type: 'OPEN_STRATAGEMS', player: btn.dataset.player }));
  });

  root.querySelectorAll('[data-action="close-stratagems"]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (el.classList.contains('strat-panel-backdrop') && e.target !== el) return;
      dispatch({ type: 'CLOSE_STRATAGEMS' });
    });
  });

  root.querySelector('.strat-panel')?.addEventListener('click', (e) => e.stopPropagation());

  root.querySelectorAll('[data-action="clear-stratagems"]').forEach((btn) => {
    btn.addEventListener('click', () => dispatch({ type: 'CLEAR_STRATAGEMS', player: btn.dataset.player }));
  });

  root.querySelectorAll('[data-action="spend-stratagem"]').forEach((btn) => {
    btn.addEventListener('click', () =>
      dispatch({ type: 'SPEND_STRATAGEM', discount:btn.dataset.discount==='1', player: btn.dataset.player, stratagemId: btn.dataset.stratagemId }),
    );
  });

  root.querySelectorAll('[data-action="unspend-stratagem"]').forEach((btn) => {
    btn.addEventListener('click', () =>
      dispatch({ type: 'UNSPEND_STRATAGEM', player: btn.dataset.player, stratagemId: btn.dataset.stratagemId }),
    );
  });

  root.querySelectorAll('input[data-action="load-stratagems"]').forEach((input) => {
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const deck = parseStratagemHtml(String(reader.result || ''));
          dispatch({ type: 'LOAD_STRATAGEMS', player: input.dataset.player, deck });
        } catch (err) {
          alert(err?.message || 'Could not read stratagem HTML.');
        }
        input.value = '';
      };
      reader.onerror = () => {
        alert('Could not read that file.');
        input.value = '';
      };
      reader.readAsText(file);
    });
  });
}
