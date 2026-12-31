// Traced from scripts/layout-previews/hi-01..12. Coordinates are in a 264 × 360
// crop (6 units per inch). Opposite objectives are rotationally symmetric.
// These are archival references, not verified current tournament terrain.
const archivalPages=[
  ['PF','RE',3,[42,30,111,73],[165,94,222,51,246,86,189,127],[96,144,136,118,174,174,163,182]],
  ['PF','RE',2,[18,92,60,161],[138,26,180,95],[85,141,155,118,168,128,118,172]],
  ['PF','RE',1,[78,49,147,91],[204,114,246,183],[108,127,177,127,177,139,108,175]],
  ['PF','PF',3,[30,26,72,95],[192,104,226,46,237,52,237,126],[102,122,171,164]],
  ['PF','PF',2,[30,65,108,47,97,94,30,77],[183,85,252,127],[40,162,109,204]],
  ['PF','PF',1,[30,25,72,94],[98,86,138,18,162,59,104,94],[138,106,180,175]],
  ['TH','PA',1,[30,30,99,72],[165,94,222,52,246,86,189,128],[87,149,156,112,156,162,87,162]],
  ['TH','TH',2,[24,149,66,218],[117,44,186,86],[102,147,162,216]],
  ['TH','TH',1,[84,36,126,105],[204,78,246,147],[98,151,166,210]],
  ['TH','PF',1,[30,38,72,107],[162,32,204,101],[102,148,162,217]],
  ['TH','PF',2,[30,31,72,100],[171,43,240,85],[102,146,162,215]],
  ['TH','PF',3,[30,43,99,85],[183,114,252,156],[98,151,166,210]],
];
const archiveNames={PF:'Purge the Foe',RE:'Reconnaissance',TH:'Take and Hold',PA:'Priority Assets'};

export const DIAGRAM_BOARDS=archivalPages.map(([a,b,num,home,expansion,centre],index)=>{
  const diagram=index+1,id='archive-'+diagram,terrainAreas=[];
  for(const [type,coords] of Object.entries({home,expansion,centre})){
    const [x,y,r,d]=coords;
    const flat=coords.length===4?[x,y,r,y,r,d,x,d]:coords;
    for(const opposite of [false,true]){
      if(opposite && type==='centre' && diagram>=8)continue;
      const polygon=[];
      for(let i=0;i<flat.length;i+=2){
        const x=flat[i]/6,y=flat[i+1]/6;
        polygon.push(opposite?{x:44-x,y:60-y}:{x,y});
      }
      const xs=polygon.map(p=>p.x),ys=polygon.map(p=>p.y);
      const left=Math.min(...xs),top=Math.min(...ys);
      terrainAreas.push({id:id+'-'+terrainAreas.length,polygon,isObjective:true,objectiveType:type,
        bounds:{x:left,y:top,w:Math.max(...xs)-left,h:Math.max(...ys)-top}});
    }
  }
  return {id,diagram,width:44,height:60,terrainAreas,terrainFeatures:[],deploymentZones:[],
    name:archiveNames[a]+' vs '+archiveNames[b]+' · '+num+' (diagram)',
    pair:[archiveNames[a],archiveNames[b]],objectives:[],measurements:{lines:[],labels:[]}};
});

// The source is fixed to checked-in images. Never render a URL from a save.
export function diagramBackdrop(layout,scale=1){
  const page=layout.diagram;
  if(!Number.isInteger(page)||page<1||page>archivalPages.length)return '';
  const file='scripts/layout-previews/hi-'+String(page).padStart(2,'0')+'.png';
  return `<g pointer-events="none" transform="scale(${scale}) matrix(${diagramMatrix(layout.diagramOps)})">
    <svg width="44" height="60" viewBox="393 549 744 1014" overflow="hidden" preserveAspectRatio="none">
      <image width="1530" height="1980" href="${file}" opacity=".85"/>
    </svg></g>`;
}

function diagramMatrix(ops=[]){
  let w=44,h=60;
  let a=1,b=0,c=0,d=1,e=0,f=0;
  for(const op of ops){
    if(op==='flipH')[a,c,e]=[-a,-c,w-e];
    if(op==='rotate90'){
      [a,b,c,d,e,f]=[-b,a,-d,c,h-f,e];
      [w,h]=[h,w];
    }
  }
  return [a,b,c,d,e,f].join(' ');
}
