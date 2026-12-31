// Portable equivalent of build.ps1 for previewing and testing the same modules.
import { copyFileSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const read = p => readFileSync(p, 'utf8');
const order = read('scripts/bundle-order.txt').trim().split(/\r?\n/).filter(x=>x && !x.startsWith('#'));
const modules = order.map(name => {
  const js = read('app/js/'+name.replaceAll('\\','/'))
    .replace(/^import\s+[^;]+;\s*/gm,'').replace(/^export\s+\{[^}]+\};\s*/gm,'')
    .replace(/\bexport\s+(function|const)\s+/g,'$1 ');
  return '/* --- '+name+' --- */\n'+js;
});
const js = "(function () {\n'use strict';\n"+modules.join('\n')+'\n})();';
new Function(js);
const template=read('scripts/build.ps1').split('$html = @"')[1].split('"@')[0].trim();
const html=template.replace('$css',()=>read('app/css/app.css')).replace('$js',()=>js);
mkdirSync('dist',{recursive:true});
writeFileSync('dist/index.html',html);
mkdirSync('dist/scripts/layout-previews',{recursive:true});
for(let i=1;i<=12;i++){
  const path='scripts/layout-previews/hi-'+String(i).padStart(2,'0')+'.png';
  copyFileSync(path,'dist/'+path);
}
writeFileSync('app/play.html',html);
