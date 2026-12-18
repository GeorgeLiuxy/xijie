import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {renderToStaticMarkup} from 'react-dom/server';
const base=fileURLToPath(new URL('.',import.meta.url))
const get=f=>fs.readFileSync(path.resolve(base,f),'utf8')
const names=['console','ops','clients','tools','worlds']
const grab=ext=>names.filter(n=>fs.existsSync(path.join(base,n+ext))).map(n=>get(n+ext)).join(ext==='.js'?'\n;\n':'\n')
const js=grab('.js'),css=grab('.css')+'\n'+get('shell.css')
const icons={}
const folder=path.resolve(base,'../../node_modules/@phosphor-icons/react/dist/defs')
for (const name of new Set([...js.matchAll(/['"`]([A-Z][A-Za-z0-9]*)['"`]/g)].map(m=>m[1]))) {
  const target=path.join(folder,name+'.es.js')
  if(!fs.existsSync(target))continue
  const def=(await import(pathToFileURL(target).href)).default
  icons[name]=renderToStaticMarkup(def.get('regular'))
}
const images={}
const img=(name,file,mime)=>images[name]='data:image/'+mime+';base64,'+fs.readFileSync(path.resolve(base,'../../'+file)).toString('base64')
img('logo','frontend/public/elynear.png','png')
for(const n of ['courtyard','cabin','isles','tide']) for(const t of ['day','sunset','night']){
 const id=n+'-'+t;img(id,'frontend/public/world-themes/builtin/'+id+'.webp','webp')
}
const html=`<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'">
<title>Elynear · 西界运营中心</title><link rel="icon" href="${images.logo}"><style>${css}</style></head>
<body><div id="root"></div><div id="layer"></div><div id="toasts" role="status" aria-live="polite"></div>
<script>window.ASSETS=${JSON.stringify(images)};window.ICONS=${JSON.stringify(icons)};</script>
<script>${js.replaceAll('</script>', '<\\/script>')}
;window.C.start()
</script><!-- Phosphor Icons
${get('../../node_modules/@phosphor-icons/react/LICENSE')} --></body></html>`
fs.writeFileSync(path.join(base,'index.html'),html)
console.log('Elynear Console: '+Object.keys(icons).length+' icons · '+Math.round(html.length/1024)+' KB')
const run=(exe,args,cwd=base)=>execFileSync(exe,args,{cwd,stdio:'inherit'})
if(process.argv.includes('--check'))run('python',['cli/check.py'])
if(process.argv.includes('--fig')){
  const temp=path.resolve(base,'../../.tmp/console-preview')
  if(!fs.existsSync(path.join(temp,'node_modules/@open-pencil/core/package.json'))) {
    throw Error('Install the isolated .fig export dependencies as described in README.md')
  }
  run('python',['cli/frames.py'])
  fs.copyFileSync(path.join(base,'cli/write.mjs'),path.join(temp,'write.mjs'))
  run(process.execPath,['write.mjs'],temp)
  fs.mkdirSync(path.join(base,'preview'),{recursive:true})
  for(const name of ['overview','worlds','orders-drawer','review-drawer','versions','campaigns-drawer','campaigns-edit','versions-drawer','ios-preview']){
    fs.copyFileSync(path.join(temp,name+'.png'),path.join(base,'preview',name+'.png'))
  }
}
