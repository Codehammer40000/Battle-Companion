/**
 * Battle session helpers — local-first online play foundation.
 * Room codes + snapshot export/import enable shared table play until a live host exists.
 */

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function createEmptySession() {
  return {
    roomCode: null,
    role: 'solo', // solo | host | guest
    panelOpen: false,
    label: '',
    lastExportAt: null,
    lastImportAt: null,
    liveConnected: false,
  };
}

export function generateRoomCode(length = 6) {
  let out = '';
  const cryptoObj = typeof crypto !== 'undefined' ? crypto : null;
  for (let i = 0; i < length; i++) {
    if (cryptoObj?.getRandomValues) {
      const buf = new Uint32Array(1);
      cryptoObj.getRandomValues(buf);
      out += ROOM_ALPHABET[buf[0] % ROOM_ALPHABET.length];
    } else {
      out += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
    }
  }
  return out;
}

/** Build a shareable battle snapshot (no UI-only panels). */
export function buildBattleSnapshot(state) {
  return {
    format: 'wh40k-battle-map-snapshot',
    version: 2,
    phaseKey: state.flow?.[state.stepIndex]?.instance,
    dicePanel: state.dicePanel,
    mission: state.mission,
    history: state.history,
    exportedAt: new Date().toISOString(),
    session: {
      roomCode: state.session?.roomCode || null,
      role: state.session?.role || 'solo',
      label: state.session?.label || '',
    },
    player1: state.player1,
    player2: state.player2,
    firstPlayer: state.firstPlayer,
    battleReady: state.battleReady,
    stratagems: state.stratagems,
    stratagemSpent: state.stratagemSpent,
    deadUnits: state.deadUnits,
    unitWounds: state.unitWounds,
    leaderAttachments: state.leaderAttachments,
    woundKilledUnits: state.woundKilledUnits,
    battleShocked: state.battleShocked,
    roundSnapshots: state.roundSnapshots,
    combat: state.combat,
    stepIndex: state.stepIndex,
    completedSteps: state.completedSteps,
    cpAwarded: state.cpAwarded,
    unitPhaseUsed: state.unitPhaseUsed,
    started: state.started,
    battleMap: state.battleMap,
    currentStepId: state.flow?.[state.stepIndex]?.id || null,
  };
}

export function parseBattleSnapshot(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!data || typeof data !== 'object') throw new Error('Invalid snapshot file.');
  if (data.format && data.format !== 'wh40k-battle-map-snapshot') {
    throw new Error('Not a Battle Map snapshot.');
  }
  if (!data.player1 || !data.player2) throw new Error('Snapshot missing armies/scores.');
  return data;
}

export function downloadSnapshotJson(snapshot, filename) {
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `battle-map-${snapshot.session?.roomCode || 'table'}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function sessionStatusLabel(session) {
  if (!session || session.role === 'solo') return 'Local table';
  const room = session.roomCode ? `Room ${session.roomCode}` : 'Room';
  const live = session.liveConnected ? ' · Live' : '';
  if (session.role === 'host') return `Host · ${room}${live}`;
  if (session.role === 'guest') return `Guest · ${room}${live}`;
  return `${room}${live}`;
}

/**
 * Same-browser live channel foundation (BroadcastChannel).
 * Two tabs with the same room code can exchange snapshots until WebRTC peer hosting lands.
 */
export function createLiveChannel(roomCode) {
  if (!roomCode || typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(`wh40k-battle-live-${String(roomCode).toUpperCase()}`);
  } catch (_) {
    return null;
  }
}

export function postLiveSnapshot(channel, snapshot) {
  if (!channel || !snapshot) return false;
  try {
    channel.postMessage({ type: 'battle-snapshot', snapshot });
    return true;
  } catch (_) {
    return false;
  }
}
