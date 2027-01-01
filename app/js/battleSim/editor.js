import { diagramBackdrop } from './layoutData/diagrams.js';
import { getActiveBattleLayout } from './layouts.js';
import { saveCustomLayout } from './layoutImport.js';
import { downloadSnapshotJson } from './battleSession.js';

function extent(poly) {
  const xs=poly.map(p=>p.x), ys=poly.map(p=>p.y);
  const x=Math.min(...xs),y=Math.min(...ys);
  return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
}
function rectangle({x,y,w,h}) {
  return [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
}
function editPolygon(item,points) {
  item.polygon=points;
  item.bounds=extent(points);
}
const layers=['deploymentZones','terrainAreas','terrainFeatures'];
const uid=()=> 'piece-'+crypto.randomUUID();
export function readBoardFile(data) {
  if (!data || ![data.width,data.height].every(v=>Number.isFinite(v)&&v>=6&&v<=240)) throw Error('Choose dimensions between 6 and 240 inches.');
  const board={width:data.width,height:data.height,name:String(data.name||'Battlefield'),custom:true,objectives:[],measurements:{lines:[],labels:[]}};
  if(Number.isInteger(data.diagram)&&data.diagram>=1&&data.diagram<=12){
    board.diagram=data.diagram;
    board.diagramOps=Array.isArray(data.diagramOps)?data.diagramOps.filter(op=>['flipH','rotate90'].includes(op)):[];
  }
  if(Array.isArray(data.centreLine)&&data.centreLine.length===2&&data.centreLine.every(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y)))
    board.centreLine=data.centreLine.map(({x,y})=>({x,y}));
  const ids=new Map();
  for (const layer of layers) {
    if (!Array.isArray(data[layer]) || data[layer].length>500) throw Error('Invalid board layer.');
    board[layer]=data[layer].map(item=>{
      const pts=item.polygon?.length ? item.polygon : rectangle(item.bounds);
      if (pts.length<3 || pts.length>2000 || pts.some(p=>![p.x,p.y].every(Number.isFinite))) throw Error('Invalid polygon.');
      const shape={id:uid()};
      ids.set(item.id,shape.id);
      editPolygon(shape,pts.map(({x,y})=>({x,y})));
      if (layer==='terrainFeatures') {
        shape.areaId=ids.get(item.areaId);
        shape.solid=item.color==='green';
        shape.category=shape.solid?'dense':'light';
        shape.color=shape.solid?'green':'yellow';
      } else if (layer==='deploymentZones') {
        shape.color=item.color==='red'?'red':'blue';
        shape.role=shape.color==='red'?'attacker':'defender';
      } else {
        shape.isObjective=!!item.isObjective;
        shape.objectiveType=['home','centre','central','neutral','expansion'].includes(item.objectiveType)?item.objectiveType:null;
        shape.obscuring=!!item.obscuring;
      }
      if (Number.isFinite(item.heightIn)) shape.heightIn=item.heightIn;
      return shape;
    });
  }
  return board;
}

export function editBattlefield(state,dispatch) {
  let board=readBoardFile(getActiveBattleLayout(state.battleMap));
  let selected=null, drag=null;
  const undo=[];
  const dialog=document.createElement('dialog');
  dialog.className='mission-sheet cartography';
  dialog.innerHTML=`<header><h2>Battlefield editor</h2><button data-close>Cancel</button></header>
    <div class="editor-tools"><input aria-label="Layout name" maxlength="80" data-name>
      <label>Width <input data-width type="number" min="6" max="240"></label>
      <label>Depth <input data-height type="number" min="6" max="240"></label>
      <label>Snap <select data-snap><option value="0.25">¼″</option><option value="0.5">½″</option><option value="1">1″</option><option value="0.01">Off</option></select></label>
      <button data-detach>Remove diagram</button><button data-undo>Undo</button><button data-import>Import JSON</button><input type="file" accept=".json" hidden>
      <button data-export>Export JSON</button><button data-use>Save &amp; use copy</button></div>
    <main><svg aria-label="Terrain canvas"></svg><aside>
      <h3>Add a piece</h3><div data-palette></div><h3>Selection</h3>
      <select data-list aria-label="Selected piece"></select><div data-inspector></div>
      <p>Drag a piece or one of its corners. Moving an area carries linked walls. Add walls with an area selected to link them.</p>
      <p>Height is a reference for manual visibility checks.</p></aside></main>
    <output role="status"></output>`;
  document.body.append(dialog);
  const q=selector=>dialog.querySelector(selector), svg=q('svg'), list=q('[data-list]');
  const status=msg=>q('output').textContent=msg;
  const items=()=>layers.flatMap(key=>board[key]);
  const current=()=>items().find(p=>p.id===selected);
  const save=()=>{undo.push(structuredClone({board,selected}));if(undo.length>40)undo.shift();};
  const label=p=>board.deploymentZones.includes(p)?p.color+' zone':board.terrainFeatures.includes(p)?p.category+' wall':p.isObjective?'Objective':'Area';
  const addBtn=(el,text,fn)=>{const b=document.createElement('button');b.textContent=text;b.onclick=fn;el.append(b);};
  const snap=v=>Math.round(v/Number(q('[data-snap]').value))*Number(q('[data-snap]').value);
  const affected=p=>[p,...board.terrainFeatures.filter(f=>f.areaId===p.id)];
  function draw() {
    svg.setAttribute('viewBox',[-1,-1,board.width+2,board.height+2].join(' '));
    const grid=`<defs><pattern id="edit-grid" width="1" height="1" patternUnits="userSpaceOnUse"><path d="M1 0H0V1" fill="none" stroke="#294353" stroke-width=".07"/></pattern></defs>
    <rect width="${board.width}" height="${board.height}" fill="url(#edit-grid)" stroke="#668399" stroke-width=".12"/>`;
    svg.innerHTML=diagramBackdrop(board)+grid+(board.centreLine?`<polyline points="${board.centreLine.map(v=>v.x+','+v.y).join(' ')}" stroke="#ccdeea" stroke-width=".16" stroke-dasharray=".2 .6" pointer-events="none"/>`:'')+items().map(p=>{
      const color=({red:'#ee6a59',blue:'#599fff',green:'#42ce93',yellow:'#ffd174'})[p.color] || (p.isObjective?'#ff964a':'#8094a1');
      return `<polygon data-id="${p.id}" points="${p.polygon.map(v=>v.x+','+v.y).join(' ')}" fill="${color}" fill-opacity="${p.areaId?.length || p.category ? .78 : .24}" stroke="${selected===p.id?'#fff':color}" stroke-width=".14"/>`;
    }).join('')+(current()?.polygon.map((v,i)=>`<circle data-index="${i}" cx="${v.x}" cy="${v.y}" r=".24" fill="#fff" stroke="#16324a" stroke-width=".07"/>`).join('')||'');
  }
  function refresh() {
    q('[data-detach]').hidden=!board.diagram;
    for(const dim of ['width','height'])q('[data-'+dim+']').disabled=!!board.diagram;
    q('[data-name]').value=board.name;
    q('[data-width]').value=board.width;q('[data-height]').value=board.height;
    q('[data-undo]').disabled=!undo.length;
    list.replaceChildren(new Option('Select a piece',''),...items().map((p,i)=>new Option((i+1)+' · '+label(p),p.id)));
    list.value=selected||'';
    const side=q('[data-inspector]');side.replaceChildren();
    const p=current();draw();
    if (!p) return;
    const bounds=p.bounds;
    for (const [k,title] of Object.entries({x:'X',y:'Y',w:'Width',h:'Depth',z:'Height'})) {
      const field=document.createElement('label'),input=document.createElement('input');
      field.textContent=title+' ″ ';input.type='number';input.step='.25';input.value=Number((k==='z'?p.heightIn||0:bounds[k]).toFixed(3));
      field.append(input);side.append(field);
      input.onchange=()=>{
        const v=input.valueAsNumber;
        if (!Number.isFinite(v)||v<0||v>240||(['w','h'].includes(k)&&v<.05)) return refresh();
        save();
        if (k==='z') p.heightIn=v;
        else {
          const b={...bounds,[k]:v};
          for(const item of affected(p)) editPolygon(item,item.polygon.map(t=>({x:b.x+(t.x-bounds.x)*b.w/(bounds.w||1),y:b.y+(t.y-bounds.y)*b.h/(bounds.h||1)})));
        }
        refresh();
      };
    }
    if (board.terrainAreas.includes(p)) addBtn(side,p.isObjective?'Clear objective':'Mark objective',()=>{save();p.isObjective=!p.isObjective;p.objectiveType=null;refresh();});
    addBtn(side,'Rotate 90°',()=>{
      save();const x=bounds.x+bounds.w/2,y=bounds.y+bounds.h/2;
      for(const item of affected(p))editPolygon(item,item.polygon.map(t=>({x:x+y-t.y,y:y+t.x-x})));
      refresh();
    });
    addBtn(side,'Duplicate',()=>{
      save();const id=uid();
      for(const item of affected(p)){
        const clone=structuredClone(item);
        clone.id=item===p?id:uid();if(item!==p)clone.areaId=id;
        editPolygon(clone,clone.polygon.map(v=>({x:v.x+1,y:v.y+1})));
        board[layers.find(k=>board[k].includes(item))].push(clone);
      }
      selected=id;refresh();
    });
    addBtn(side,'Delete',()=>{save();const remove=affected(p);for(const k of layers)board[k]=board[k].filter(i=>!remove.includes(i));selected=null;refresh();});
  }
  for(const kind of ['Area','Objective','Dense','Light','Red zone','Blue zone'])addBtn(q('[data-palette]'),kind,()=>{
    save();const p={id:uid()},wall=['Dense','Light'].includes(kind),zone=kind.endsWith('zone');
    const parent=board.terrainAreas.find(a=>a.id===selected || a.id===current()?.areaId);
    const w=Math.min(board.width,wall?5:zone?12:6), h=Math.min(board.height,wall ? 0.5:zone?8:4);
    editPolygon(p,rectangle({x:wall&&parent?parent.bounds.x:(board.width-w)/2,y:wall&&parent?parent.bounds.y:(board.height-h)/2,w,h}));
    if (wall) {
      Object.assign(p,{areaId:parent?.id,color:kind==='Dense'?'green':'yellow',category:kind.toLowerCase(),solid:kind==='Dense'});
      board.terrainFeatures.push(p);
    } else if (zone) {
      p.color=kind.startsWith('Red')?'red':'blue';p.role=p.color==='red'?'attacker':'defender';board.deploymentZones.push(p);
    } else {p.isObjective=kind==='Objective';board.terrainAreas.push(p);}
    selected=p.id;refresh();
  });
  const point=e=>new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse());
  svg.onpointerdown=e=>{
    if (e.button!==0) return;
    const index=e.target.dataset.index;
    if(index==null)selected=e.target.dataset.id||null;
    refresh();if(!current())return;
    svg.setPointerCapture(e.pointerId);
    drag={start:point(e),index,parts:structuredClone(affected(current())),moved:false};
  };
  svg.onpointermove=e=>{
    if (!drag)return;
    const v=point(e),dx=snap(v.x-drag.start.x),dy=snap(v.y-drag.start.y);
    if(!drag.moved && !dx && !dy)return;
    if(!drag.moved)save();
    drag.moved=true;
    affected(current()).forEach((item,j)=>editPolygon(item,drag.parts[j].polygon.map((p,i)=>
      drag.index!=null && (j!==0||i!==Number(drag.index))?p:{x:p.x+dx,y:p.y+dy})));
    draw();
  };
  svg.onpointerup=svg.onpointercancel=()=>{drag=null;refresh();};
  list.onchange=()=>{selected=list.value;refresh();};
  q('[data-detach]').onclick=()=>{
    if(!confirm('Remove the image and use only traced geometry for line of sight? Check that walls and areas have been added first.'))return;
    save();delete board.diagram;delete board.diagramOps;refresh();
  };
  q('[data-undo]').onclick=()=>{if(undo.length){({board,selected}=undo.pop());refresh();}};
  q('[data-name]').oninput=e=>board.name=e.target.value;
  for(const k of ['width','height'])q('[data-'+k+']').onchange=e=>{save();
    const old=board[k],axis=k==='width'?'x':'y';
    board[k]=Math.min(240,Math.max(6,Number(e.target.value)));
    for(const p of board.centreLine||[])p[axis]*=board[k]/old;
    refresh();};
  q('[data-close]').onclick=()=>dialog.close();
  q('[data-import]').onclick=()=>q('[type=file]').click();
  q('[type=file]').onchange=async e=>{
    try {const incoming=readBoardFile(JSON.parse(await e.target.files[0].text()));save();board=incoming;selected=null;refresh();status('Board imported.');}
    catch(err){status(err.message);}
  };
  q('[data-export]').onclick=()=>downloadSnapshotJson(board,'battlefield.json');
  q('[data-use]').onclick=()=>{
    if(items().some(p=>p.bounds.w<.001||p.bounds.h<.001||p.polygon.some(v=>v.x<-.01||v.y<-.01||v.x>board.width+.01||v.y>board.height+.01)))return status('Move pieces inside the board and check their dimensions.');
    try {
      board.id='custom-'+crypto.randomUUID();board.name=(board.name.trim()||'Battlefield')+' • '+new Date().toLocaleTimeString();
      saveCustomLayout(board);dispatch({type:'SET_MAP_LAYOUT',layoutId:board.id});dialog.close();
    } catch(e){status(e.message);}
  };
  dialog.onclose=()=>dialog.remove();
  refresh();dialog.showModal();
}
