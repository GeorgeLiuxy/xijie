import {SceneGraph} from '@open-pencil/scene-graph'
import {exportFigFile,parseFigFile} from '@open-pencil/core/io/formats/fig'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const g=new SceneGraph(), page=g.getPages()[0]
const screens=JSON.parse(fs.readFileSync('layers/layers.json','utf8').replace(/^\uFEFF/,''))
const rowHeight=Math.max(...screens.map(screen=>screen.height))+120
g.updateNode(page.id,{name:'Elynear Console · 西界运营中心'})
const color=(r,g,b,a=1)=>({r:r/255,g:g/255,b:b/255,a})
const solid=(r,g,b,a)=>[{type:'SOLID',color:color(r,g,b),visible:true,opacity:a??1}]
let texts=0
for(const [i,v] of screens.entries()){
 const img=fs.readFileSync('layers/'+i+'.png')
 assert.equal(img.readUInt32BE(16),v.width)
 assert.equal(img.readUInt32BE(20),v.height)
 const hash=createHash('sha1').update(img).digest('hex')
 g.images.set(hash,new Uint8Array(img))
 const frame=g.createNode('FRAME',page.id,{name:String(i+1).padStart(2,'0')+' · '+v.name,x:i%3*1560,y:Math.floor(i/3)*rowHeight,width:v.width,height:v.height,clipsContent:true,fills:solid(246,247,252)})
 g.createNode('RECTANGLE',frame.id,{name:'组件外观 · 图像与图表',x:0,y:0,width:v.width,height:v.height,locked:true,fills:[{type:'IMAGE',imageHash:hash,imageScaleMode:'FILL',color:color(255,255,255),opacity:1,visible:true}]})
 const buckets=Map.groupBy(v.text,t=>t.group)
 for(const [name,items] of buckets){
  const x=Math.floor(Math.min(...items.map(t=>t.x))),y=Math.floor(Math.min(...items.map(t=>t.y)))
  const w=Math.ceil(Math.max(...items.map(t=>t.x+t.width)))-x,h=Math.ceil(Math.max(...items.map(t=>t.y+t.height)))-y
  const group=g.createNode('FRAME',frame.id,{name,x,y,width:w,height:h,clipsContent:false,fills:[]})
  for(const t of items){
   const spec={name:t.txt.slice(0,45),text:t.txt,x:t.x-x,y:t.y-y,width:t.width+.5,height:t.height,fontFamily:t.fontFamily,fontWeight:t.weight>=650?700:t.weight>=550&&t.fontFamily==='Segoe UI'?600:400,fontSize:t.size,textAutoResize:'WIDTH_AND_HEIGHT',textAlignVertical:'CENTER',letterSpacing:{unit:'PIXELS',value:t.spacing},lineHeight:{unit:'PIXELS',value:t.height},fills:solid(...t.color)}
   g.createNode('TEXT',group.id,spec)
   texts++
  }
 }
}
const bytes=await exportFigFile(g,{documentName:'Elynear Console · 西界运营中心',renderHeadlessThumbnail:false})
const dest='../../docs/elynear-console/Elynear-Console.fig'
fs.writeFileSync(dest,bytes)
let back=await parseFigFile(new Uint8Array(fs.readFileSync(dest)).buffer)
const loaded=back.getChildren(back.getPages()[0].id)
assert.equal(loaded.length,screens.length)
let count=0
for(const [i,f] of loaded.entries()){
 const [base,...groups]=back.getChildren(f.id)
 assert.equal(f.width,screens[i].width)
 assert.equal(f.height,screens[i].height)
 if(i>=3)assert(f.y>=loaded[i-3].y+loaded[i-3].height+120)
 assert(back.images.get(base.fills[0].imageHash).length>1000)
 const expected=screens[i].text.map(t=>t.txt).sort()
 const live=groups.flatMap(group=>back.getChildren(group.id)).filter(n=>n.type==='TEXT')
 assert.deepEqual(live.map(n=>n.text).sort(),expected)
 count+=live.length
}
assert.equal(count,texts)
console.log('PASS .fig readback',loaded.length,'frames',count,'editable text nodes',back.images.size,'images',bytes.length,'bytes')
