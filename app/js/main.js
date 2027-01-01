import { acceptWindowLink, linkedViewer, linkTable, shareTurn, peerAction, publishTable } from './battleSim/peer.js';
import { moveWarning, incoherentUnits } from './battleSim/checks.js';
import { createInitialGuideState, guideReducer } from './guide/guideState.js';
import { renderGuide } from './guideRender.js';
import {
  applyMapCamera,
  patchSimChrome,
  syncMapInteractionRuntime,
} from './battleSim/battleSimRender.js';

function showBootError(err) {
  const root = document.getElementById('root');
  const msg = err && err.message ? err.message : String(err);
  const stack = err && err.stack ? '<pre style="font-size:11px;margin-top:1rem;white-space:pre-wrap;color:#a8a29e">' + err.stack + '</pre>' : '';
  if (root) {
    root.innerHTML =
      '<div style="padding:2rem;font-family:monospace;color:#f87171;min-height:100vh">' +
      '<h2 style="color:#fbbf24">Battle Map failed to start</h2>' +
      '<p>' + msg + '</p>' + stack +
      '<p style="color:#a8a29e;margin-top:1rem">Try running build.bat, then launch-offline.bat again.</p></div>';
  }
}

/** Camera-only actions: update SVG transform without remounting the app. */
const CAMERA_ACTIONS = new Set(['MAP_ZOOM', 'MAP_SET_CAMERA', 'MAP_RESET_CAMERA']);

/** Frequent chrome updates that can patch the DOM instead of full remount. */
const PATCH_ACTIONS = new Set([
  'SHOW_REMINDER',
  'CLOSE_REMINDER',
  'SPEND_STRATAGEM',
  'UNSPEND_STRATAGEM',
  'SHOW_TOAST',
  'CLEAR_TOAST',
]);

try {
  let state = createInitialGuideState();
  state = guideReducer(state, { type: 'RESTORE' });

  const undo = [];
  const tracked = /^(BEGIN_REACTION|END_REACTION|ADJUST_SCORE|FIGHT_CHOICE|TOGGLE_BATTLE_READY|ADJUST_UNIT_WOUNDS|TOGGLE_BATTLE_SHOCK|SET_MISSION|MAP_MOVE_MODELS|MAP_ROTATE_MODEL|MAP_DEPLOY_UNIT|MAP_WITHDRAW_UNIT|MAP_FLIP_HORIZONTAL|MAP_ROTATE_90|MAP_RESET_ORIENTATION|MAP_ADD_SPECIAL_MARKER|MAP_MOVE_SPECIAL|MAP_REMOVE_SPECIAL_MARKER|SPEND_STRATAGEM|UNSPEND_STRATAGEM|NEXT_STEP|PREV_STEP|GOTO_STEP|SET_MAP_LAYOUT|SET_LEADER_ATTACHMENT|TOGGLE_UNIT_DEAD|TOGGLE_UNIT_USED|SET_HULL|APPLY_ADVANCE|APPLY_CHARGE_ROLL|FINISH_CHARGE|CANCEL_CHARGE)$/;
  let saveTimer = null;

  function flushSave() {
    if (linkedViewer())return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    state = guideReducer(state, { type: 'SAVE' });
  }

  function scheduleSave() {
    if (linkedViewer())return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const failed=state.saveFailed;
      flushSave();
      if (!failed && state.saveFailed) dispatch({type:'SHOW_TOAST',tone:'warn',message:'Autosave failed. Export a snapshot from Table.'});
    }, 400);
  }

  window.addEventListener('beforeunload', () => {
    if (saveTimer) flushSave();
  });

  function dispatch(action) {
    if (action.type === 'SAVE') {
      if (linkedViewer())return dispatch({type:'SHOW_TOAST',message:'The original window saves this table.',tone:'info'});
      flushSave();
      dispatch({type:'SHOW_TOAST',tone:state.saveFailed?'warn':'good',message:state.saveFailed?'Save failed. Export a snapshot from Table.':'Battle saved locally.'});
      return;
    }

    if(action.type==='LINK_TABLE') {
      if(action.pass && shareTurn())return;
      linkTable(()=>state,(snapshot,write)=>{
        // A draft from the previous handoff must not overwrite the next player's table.
        for(const draft of document.querySelectorAll('dialog.mission-sheet:not(.peer)')){
          draft.onclose=null;draft.remove();
        }
        const next=guideReducer(state,{type:'IMPORT_BATTLE_SNAPSHOT',snapshot});
        if(next.toast?.tone==='warn')throw Error('Snapshot rejected');
        next.battleMap.camera=state.battleMap.camera;
        next.session=state.session;
        next.toast=null;
        state=next;
        undo.length=0;
        scheduleSave();
        renderGuide(document.getElementById('root'),state,dispatch);
        if(write)dispatch({type:'SHOW_TOAST',message:'You have control.',tone:'good'});
      },message=>{
        dispatch({type:'REFRESH_VIEW'});
        if(message)dispatch({type:'SHOW_TOAST',message,tone:'info'});
      },action.port);
      return;
    }
    const route=peerAction(action);
    if(route==='deny'){
      renderGuide(document.getElementById('root'),state,dispatch);
      dispatch({type:'SHOW_TOAST',message:'Ask for control or disconnect before changing this table.',tone:'warn'});
      return;
    }
    if(state.dicePanel?.open && /^DICE_OPEN_/.test(action.type) &&
      !confirm('Replace the open dice tray and its current results?'))return;
    if(state.battleMap.reaction && /^(NEXT_STEP|PREV_STEP|GOTO_STEP|FIGHT_CHOICE|SET_MAP_LAYOUT|MAP_WITHDRAW_UNIT|LOAD_ARMY|CLEAR_ARMY)$/.test(action.type))
      return dispatch({type:'SHOW_TOAST',message:'End the reaction before changing the phase or table.',tone:'warn'});
    const pending=state.dicePanel;
    const leaving=/^(END_REACTION|NEXT_STEP|PREV_STEP|GOTO_STEP|FIGHT_CHOICE|DICE_CLOSE|SET_MAP_LAYOUT|MAP_WITHDRAW_UNIT|LOAD_ARMY|CLEAR_ARMY)$/.test(action.type);
    if(leaving && !action.declined && pending?.open && (pending.mode==='charge' || (pending.mode==='attack' &&
       pending.stage!=='weapon' && (pending.stage!=='done'||pending.applyResult?.woundsApplied)))){
      if(!confirm(pending.mode==='charge'?'Abandon this charge? The declaration stays spent.':'Discard these dice and any unapplied damage? Cancel to resume.'))return;
      if(!/^(NEXT_STEP|PREV_STEP|GOTO_STEP|FIGHT_CHOICE|DICE_CLOSE)$/.test(action.type))state={...state,dicePanel:null};
    }
    const previous=state;
    let exception='';
    if (action.type==='NEXT_STEP') {
      const units=incoherentUnits(state);
      if (units.length) {
        if (!confirm('Check horizontal coherency for '+units.join(', ')+'. Continue with an exception?')) return;
        exception='Coherency exception • '+units.join(', ');
      }
    }
    if (action.type==='MAP_MOVE_MODELS') {
      const warning=moveWarning(state,action);
      if (warning && !confirm(warning)) {
        renderGuide(document.getElementById('root'),state,dispatch);
        return;
      }
      if (warning) exception='Movement exception';
    }
    if (action.type==='UNDO_ACTION') {
      if (!undo.length) return dispatch({type:'SHOW_TOAST',message:'No recorded actions to undo.',tone:'info'});
      state={...undo.pop(),toast:null};
    } else {
      state=guideReducer(previous,action);
      if (state.attackWarning) {
        const reason=state.attackWarning;
        state=previous;
        if (!confirm(reason+'. No eligible models for this profile. Override the board checks for this attack?')) return;
        exception='Attack exception • '+reason;
        state=guideReducer(previous,{...action,override:true});
      }
      if (/^(LOAD_ARMY|CLEAR_ARMY|START_GAME|RESET_GAME|IMPORT_BATTLE_SNAPSHOT)$/.test(action.type)) undo.length=0;
      if (tracked.test(action.type) && state!==previous) {
        undo.push(previous);
        if (undo.length>50) undo.shift();
      } else if (/^(DICE_|APPLY_|SET_UNIT|TOGGLE_UNIT)/.test(action.type) && state!==previous) {
        // Avoid reverting a later combat result with a stale movement snapshot.
        if (state.unitWounds!==previous.unitWounds || state.deadUnits!==previous.deadUnits) undo.push(previous);
      }
      const changes=[];
      if (exception) changes.push(exception);
      if(action.type==='BEGIN_REACTION' && state.battleMap.reaction && !previous.battleMap.reaction)changes.push(state.battleMap.reaction.label+' · '+action.player);
      if(action.type==='END_REACTION' && !state.battleMap.reaction && previous.battleMap.reaction)changes.push(previous.battleMap.reaction.rolled?'Reaction ended':'Reaction cancelled');
      if (action.type==='SET_MISSION') for (const a of action.awards||[]) changes.push(a.reason);
      if (action.type==='FIGHT_CHOICE') changes.push(action.stage+' • '+action.side);
      if(action.type==='FINISH_CHARGE' && !state.battleMap.pendingCharge)changes.push('Charge completed');
      if(action.type==='DICE_START_HITS' && previous.dicePanel?.context?.weapon?.shotKey)changes.push(previous.dicePanel.context.weapon.name+' spent');
      if (action.type==='APPLY_ALLOCATION') changes.push('Damage • '+previous.dicePanel?.applyResult?.woundsApplied+'W');
      for (const side of ['player1','player2']) {
        for (const k of ['cp','primary','secondary','ready']) {
          const delta=(state[side].score[k]||0)-(previous[side].score[k]||0);
          if (delta) changes.push((side==='player1'?'P1 ':'P2 ')+k+' '+(delta>0?'+':'')+delta);
        }
      }
      if (action.type==='RESET_GAME') document.body.classList.remove('board-focus');
      if (changes.length && !/^(RESET_GAME|IMPORT_BATTLE_SNAPSHOT)$/.test(action.type)) {
        const step=state.flow[state.stepIndex];
        const where=step?.round?'R'+step.round+' '+(step.player || '')+' '+step.label:'Setup';
        state={...state,history:[...(state.history||[]),where+'  ·  '+changes.join(' / ')]};
      }
    }

    if(route==='sync' && state!==previous)publishTable();
    if (action.type !== 'RESTORE' && action.type !== 'CLEAR_TOAST' && action.type !== 'SHOW_TOAST') {
      scheduleSave();
    }

    const root = document.getElementById('root');
    if (!root) return;

    if (CAMERA_ACTIONS.has(action.type)) {
      applyMapCamera(root, state);
      syncMapInteractionRuntime(state, dispatch);
      return;
    }

    if (PATCH_ACTIONS.has(action.type) && !(action.type==='ADJUST_SCORE'&&state.stepIndex===state.flow.length-1) && patchSimChrome(root, state, dispatch, action)) {
      syncMapInteractionRuntime(state, dispatch);
      return;
    }

    const oldTray=root.querySelector('.dice-tray');
    const oldPanel=root.querySelector('.dice-panel-body');
    const panelScroll=oldPanel?.scrollTop, trayScroll=oldTray?.scrollTop;
    const draft=oldPanel?.querySelector('.pool-builder');
    const previousCount=previous.dicePanel?.live?.active;
    const preserveDraft=draft && (Number(draft.elements.count.value)!==previousCount ||
      Number(draft.elements.faces.value)!==(previous.dicePanel?.context?.faces||6));
    const sameStage=state.dicePanel?.stage===previous.dicePanel?.stage && !/^DICE_OPEN_/.test(action.type);
    renderGuide(root, state, dispatch);
    if(oldPanel && sameStage){
      const tray=root.querySelector('.dice-tray'), panel=root.querySelector('.dice-panel-body');
      const form=panel?.querySelector('.pool-builder');
      if(form && preserveDraft && action.type!=='DICE_FREE_ROLL'){
        form.elements.count.value=draft.elements.count.value;
        form.elements.faces.value=draft.elements.faces.value;
        form.elements.faces.onchange();
        form.elements.need.value=draft.elements.need.value;
      }
      if(panel)panel.scrollTop=panelScroll;
      if(tray && oldTray)tray.scrollTop=trayScroll;
    }
  }

  function isTypingTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || isTypingTarget(e.target)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if(e.key==='Escape' && state.dicePanel?.open){
      e.preventDefault();dispatch({type:'DICE_CLOSE'});return;
    }
    if (e.key === ']' || e.key === 'ArrowRight') {
      if (!state.started) return;
      e.preventDefault();
      dispatch({ type: 'NEXT_STEP' });
      return;
    }
    if (e.key === '[' || e.key === 'ArrowLeft') {
      if (!state.started) return;
      e.preventDefault();
      dispatch({ type: 'PREV_STEP' });
      return;
    }
    if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      dispatch({type:'SAVE'});
      return;
    }
    if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      dispatch({ type: state.session?.panelOpen ? 'CLOSE_SESSION_PANEL' : 'OPEN_SESSION_PANEL' });
      return;
    }
    if (e.key === '1') {
      e.preventDefault();
      const btn = document.querySelector('[data-action="toggle-army-drawer"][data-player="player1"].army-drawer-toggle');
      btn?.click();
      return;
    }
    if (e.key === '2') {
      e.preventDefault();
      const btn = document.querySelector('[data-action="toggle-army-drawer"][data-player="player2"].army-drawer-toggle');
      btn?.click();
      return;
    }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      if (state.combat?.active?.unitId && state.combat?.target?.unitId) {
        dispatch({ type: 'DICE_OPEN_ATTACK' });
      } else {
        dispatch({ type: 'DICE_OPEN_GENERIC', count: 1, need: 4, label: 'Free roll' });
      }
    }
  });

  acceptWindowLink(dispatch);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => renderGuide(document.getElementById('root'), state, dispatch));
  } else {
    renderGuide(document.getElementById('root'), state, dispatch);
  }
} catch (err) {
  showBootError(err);
}
