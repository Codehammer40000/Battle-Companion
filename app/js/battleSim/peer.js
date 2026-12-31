import { buildBattleSnapshot } from './battleSession.js';

// One writer at a time. An ordered WebRTC stream carries the resulting dice and
// match state, so the viewer never rolls independently. Signalling is manual.
let connection=null;
export function linkedViewer(){return !!connection?.child;}
export function acceptWindowLink(dispatch) {
  if (!window.opener || !location.hash.startsWith('#board-'))return;
  const opener=window.opener;
  const key=location.hash.slice(1);
  const receive=e=>{
    if (e.source!==opener || e.origin!==location.origin || e.data!==key || !e.ports[0]) return;
    window.removeEventListener('message',receive);
    dispatch({type:'LINK_TABLE',port:e.ports[0]});
  };
  window.addEventListener('message',receive);
  opener.postMessage(key,location.origin==='null'?'*':location.origin);
}

export function peerLabel(){
  if (!connection) return 'Link';
  if (!connection.ready) return 'Connecting…';
  return connection.write?'Pass control':'Viewing • Link';
}
export function peerAction(action) {
  if (!connection?.ready) return 'local';
  if (/^(MAP_ZOOM|MAP_RESET_CAMERA|MAP_SET_CAMERA|REFRESH_VIEW|SHOW_|CLEAR_TOAST|OPEN_|CLOSE_|SAVE$|SET_HELP|MARK_SESSION_EXPORT|SET_SESSION_LABEL|DICE_SET_POS)/.test(action.type)) return 'local';
  if (!connection.write || /^(RESET_GAME|IMPORT_BATTLE_SNAPSHOT|HOST_SESSION|JOIN_SESSION|LEAVE_SESSION)$/.test(action.type)) return 'deny';
  return 'sync';
}
export function shareTurn(){
  if (connection?.write && connection.ready) {
    if (confirm('Pass control to the other player? You can still pan and zoom.')) connection.send(true);
    return true;
  }
  return false;
}
export function publishTable(){if (connection?.ready && connection.write) connection.send(false);}

export function linkTable(getState,receive,refresh,port) {
  const dlg=document.createElement('dialog');
  dlg.className='mission-sheet peer';
  dlg.innerHTML=`<header><h2>Direct table • beta</h2><button data-dismiss>Close</button></header>
    <button data-screen>Open second window</button>
    <p>Open a linked view on another monitor, or use the invitation below for a different device. Only the original window autosaves a two-window game.</p>
    <p>Link two trusted players. Both see the armies, rolls, mission hands and deck order. Joining replaces this table and its autosave. Export your current game first. Only share connection text privately. It can contain network addresses.</p>
    <p>Host creates an invitation. Guest pastes it below and creates a reply. Host pastes the reply and connects. Use Pass control for reactions or at a handoff.</p>
    <p>Direct connection works best on the same network. For other networks, both players can enter a trusted STUN server. There is no relay.</p>
    <input data-stun placeholder="Optional stun:hostname:port" aria-label="STUN server">
    <textarea data-in placeholder="Paste the other player’s invitation or reply"></textarea>
    <button data-host>Create invitation</button><button data-guest>Create reply</button><button data-connect>Connect reply</button>
    <textarea data-out readonly placeholder="Your connection text"></textarea>
    <button data-copy>Copy text</button><button data-end>Disconnect</button>
    <p role="status"></p>`;
  document.body.append(dlg);
  const q=s=>dlg.querySelector(s);
  const status=t=>q('[role=status]').textContent=t;
  const update=()=>{
    q('[data-out]').value=connection?.code || '';
    q('[data-screen]').disabled=q('[data-host]').disabled=q('[data-guest]').disabled=!!connection;
    q('[data-connect]').disabled=!connection?.host || connection.ready || connection.screen;
    q('[data-end]').disabled=!connection;
    q('[data-copy]').disabled=!connection?.code;
    status(connection?.ready?'Connected • '+(connection.write?'your control':'viewing'):connection?'Waiting for the other player…':'Offline');
  };
  const stop=(link,message)=>{
    if (!link || connection!==link) return;
    connection=null;
    link.pc.close();
    if (link.child) {window.close();return;}
    update();status(message);refresh(message);
  };
  const wire=(link,channel)=>{
    if (connection!==link) return;
    let chunks='',revision=0;
    const fail=()=>stop(link,'Link ended. Check the last shared action before reconnecting.');
    channel.onclose=channel.onerror=fail;
    link.send=pass=>{
      if (!link.write || channel.readyState!=='open') return;
      try {
        const snapshot=buildBattleSnapshot(getState());
        const msg=JSON.stringify({snapshot,revision:revision+1,pass},(key,value)=>key==='raw'?undefined:value);
        if (msg.length>6000000 || channel.bufferedAmount>12000000) throw Error('Table too large');
        for (let i=0;i<msg.length;i+=8000) channel.send('+'+msg.slice(i,i+8000));
        channel.send('.');
        revision++;
        if (pass){link.write=false;refresh('Control passed');}
      } catch {fail();}
    };
    channel.onopen=()=>{
      if (connection!==link)return;
      link.ready=true;link.write=link.host;
      if (link.host) link.send(false);
      update();refresh('Table connected');
    };
    channel.onmessage=e=>{
      if(connection!==link)return;
      try {
        if(link.write || typeof e.data!=='string')throw Error();
        if(e.data.startsWith('+') && chunks.length<6000000){chunks+=e.data.slice(1);return;}
        if(e.data!=='.')throw Error();
        const msg=JSON.parse(chunks);chunks='';
        if(msg.revision!==revision+1 || msg.snapshot?.format!=='wh40k-battle-map-snapshot') throw Error();
        revision=msg.revision;
        link.write=msg.pass===true;
        receive(msg.snapshot,link.write);
        update();
      } catch {fail();}
    };
  };
  function attachScreen(port,host){
    const channel={readyState:'open',bufferedAmount:0,send:text=>port.postMessage(text)};
    const close=()=>{
      if(channel.readyState==='closed')return;
      channel.readyState='closed';port.postMessage('end');port.close();
      window.removeEventListener('pagehide',close);
    };
    const link=connection={screen:true,child:!host,host,pc:{close}};
    window.addEventListener('pagehide',close);
    wire(link,channel);
    port.onmessage=e=>e.data==='end'?channel.onclose():channel.onmessage(e);
    port.onmessageerror=channel.onerror;
    channel.onopen();
  }
  if(port){dlg.remove();attachScreen(port,false);return;}
  q('[data-screen]').onclick=()=>{
    const key='board-'+crypto.randomUUID();
    const url=new URL(location.href);url.hash=key;
    const child=window.open(url.href,'_blank','popup,width=1280,height=800');
    if (!child) return status('Allow a second window for this site.');
    const startScreen=e=>{
      if (e.source!==child || e.data!==key || e.origin!==location.origin || connection) return;
      window.removeEventListener('message',startScreen);
      const pair=new MessageChannel();
      child.postMessage(key,location.origin==='null'?'*':location.origin,[pair.port2]);
      attachScreen(pair.port1,true);
      dlg.close();
    };
    window.addEventListener('message',startScreen);
    setTimeout(()=>window.removeEventListener('message',startScreen),30000);
  };
  const read=type=>{
    const desc=JSON.parse(q('[data-in]').value.trim());
    if(desc.type!==type || typeof desc.sdp!=='string')throw Error('Incorrect connection text');
    return {type,sdp:desc.sdp};
  };
  async function start(host){
    if (connection) return;
    if (!host && !confirm('Replace this local table and save with the host’s match on connection?')) return;
    const stun=q('[data-stun]').value.trim();
    if(stun && !/^stun:[\w.-]+(:\d+)?$/.test(stun))return status('Use stun:hostname:port or leave blank.');
    let link;
    try {
      const offer=host?null:read('offer');
      const pc=new RTCPeerConnection({iceServers:stun?[{urls:stun}]:[]});
      link=connection={pc,host,ready:false,write:false};
      update();status('Preparing connection…');
      pc.onconnectionstatechange=()=>{if(['failed','closed'].includes(pc.connectionState))stop(link,'Connection failed. Reconnect or exchange snapshots.');};
      if(host)wire(link,pc.createDataChannel('table',{ordered:true}));
      else {
        pc.ondatachannel=e=>wire(link,e.channel);
        await pc.setRemoteDescription(offer);
      }
      await pc.setLocalDescription(host?await pc.createOffer():await pc.createAnswer());
      if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{
        pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')resolve();};
        setTimeout(resolve,8000);
      });
      if(connection!==link)return;
      if (!pc.localDescription.sdp.includes('a=candidate:')) throw Error('No network candidates. Try a different network or use snapshots.');
      link.code=JSON.stringify(pc.localDescription);
      update();refresh();
    } catch(err) {stop(link,'Connection setup failed');status('Check connection text and browser support. '+err.message);}
  }
  q('[data-host]').onclick=()=>start(true);
  q('[data-guest]').onclick=()=>start(false);
  q('[data-connect]').onclick=async()=>{
    try {await connection.pc.setRemoteDescription(read('answer'));status('Connecting…');}
    catch{status('Paste the matching guest reply.');}
  };
  q('[data-copy]').onclick=async()=>{
    q('[data-out]').select();
    try{await navigator.clipboard.writeText(q('[data-out]').value);status('Copied.');}
    catch{status('Copy the selected text manually.');}
  };
  q('[data-end]').onclick=()=>stop(connection,'Disconnected. Continuing locally.');
  q('[data-dismiss]').onclick=()=>dlg.close();
  dlg.onclose=()=>dlg.remove();
  update();dlg.showModal();
}
