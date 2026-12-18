const assert=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),vm=require('node:vm'),cp=require('node:child_process')
const root=p.resolve(process.argv[2] || '.'), here=p.join(root,'mobile/miniapp'), home=p.join(here,'miniprogram')
const compiler=require(p.resolve(process.env.MINI_COMPILER || '.tmp/mini-ux-tools/node_modules/miniprogram-compiler'))
const compiled=compiler.wxmlToJs(home), styles=compiler.wxssToJs(home);assert.ok(styles.includes('app.wxss'))
const make=vm.runInNewContext('(function(global){'+compiled+'})({})',{window:{__wcc_version_info__:{}},console})
const pages=JSON.parse(fs.readFileSync(p.join(home,'app.json'))).pages
const engine={};let def
const runFile=(file,globals={})=>vm.runInNewContext(fs.readFileSync(file,'utf8'),globals,{filename:file})
runFile(p.join(home,'app.js'),{App:v=>Object.assign(engine,v)})
const defs={},storage=new Map(),stack=[],steps=[];let quota=false,confirmed=false
const wx={
 getStorageSync:k=>structuredClone(storage.get(k)??''),setStorageSync:(k,v)=>{if(quota)throw Error('quota');storage.set(k,structuredClone(v))},
 canIUse:()=>true,showToast:()=>{},showModal:o=>o.success({confirm:confirmed}),navigateTo:({url})=>open(url),
 navigateBack:({success})=>{stack.pop();stack.at(-1).page.onShow?.();success?.()},reLaunch:({url})=>{stack.length=0;open(url)}
}
for(const path of pages) {
 const f=p.join(home,path+'.js');runFile(f,{Page:v=>{defs[path]=v},getApp:()=>engine,wx,require:s=>require(p.resolve(p.dirname(f),s))})
 assert.equal(typeof make(path+'.wxml'),'function')
}
function open(url){const [path,query]=url.replace(/^\//,'').split('?'), page={...defs[path],data:structuredClone(defs[path].data),setData(v,cb){Object.assign(this.data,v);cb?.()}}
 stack.push({path,page});page.onLoad?.(Object.fromEntries(new URLSearchParams(query)));page.onShow?.()
}
const current=()=>stack.at(-1)
const tree=()=>make(current().path+'.wxml')(current().page.data)
function nodes(t){return typeof t==='string'?[]:[t,...(t.children||[]).flatMap(nodes)]}
function label(t){return typeof t==='string'?t:(t.children||[]).map(label).join('')}
function tap(text,exact=true){const n=nodes(tree()).find(x=>x.tag==='wx-button'&&(exact?label(x)===text:label(x).includes(text)));assert.ok(n,text);current().page[n.attr.bindtap]({currentTarget:{dataset:{id:n.attr['data-id']}}})}
function input(text){const n=nodes(tree()).find(x=>x.attr?.bindinput);assert.ok(n);current().page[n.attr.bindinput]({detail:{value:text}})}
open('/pages/journal/index');assert.ok(!label(tree()).includes('进入西界账号空间'))
tap('写一段手记');input('周末花市');tap('返回手记列表');tap('继续写上次的手记');assert.equal(current().page.data.text,'周末花市');steps.push('返回恢复尚未保存的编辑')
tap('保存到此设备');assert.ok(label(tree()).includes('周末花市'));tap('写一段手记');input('另一条');quota=true;tap('保存到此设备');assert.equal(current().page.data.text,'另一条');assert.ok(label(tree()).includes('未能保存'));assert.equal(storage.values().next().value.length,1);quota=false;tap('保存到此设备');steps.push('容量失败保旧记录与输入，重试后恰有两篇')
engine.globalData.draft='';wx.reLaunch({url:'/pages/journal/index'});input('花市');assert.ok(!label(tree()).includes('另一条'))
tap('周末花市',false);assert.equal(current().page.data.record.text,'周末花市');tap('删除这篇手记');assert.equal(storage.values().next().value.length,2);confirmed=true;tap('删除这篇手记');assert.equal(storage.values().next().value.length,1);steps.push('重建页面后检索和打开正确原文，删除取消/确认')
input('');assert.ok(label(tree()).includes('另一条'));const originalGet=wx.getStorageSync;wx.getStorageSync=()=>{throw Error('unreadable')};current().page.onShow();assert.equal(current().page.data.records.length,0);assert.equal(current().page.data.hasMore,false);assert.ok(!label(tree()).includes('另一条'));wx.getStorageSync=originalGet;steps.push('重返时读取失败不残留旧列表');
open('/pages/account/index');assert.ok(label(tree()).includes('账号空间暂时打不开'));steps.push('缺业务域名时主页无空入口，直接进入有返回')
const prepared=cp.execFileSync(process.execPath,[p.join(here,'prepare.mjs'),'wx0000000000000000','https://audit.invalid']).toString().trim()
assert.equal(JSON.parse(fs.readFileSync(p.join(prepared,'project.config.json'))).appid,'wx0000000000000000')
assert.ok(fs.readFileSync(p.join(prepared,'miniprogram/config.js'),'utf8').includes('https://audit.invalid/mini/records'))
assert.equal(cp.spawnSync(process.execPath,[p.join(here,'prepare.mjs'),'wx0000000000000000','http://audit.invalid']).status,1)
console.log(JSON.stringify({date:'2026-11-30',scope:'WeChat WCC/WCSC compiler and rendered virtual tree; Page lifecycle, storage and navigation emulated; no phone, login, domain approval or upload',pages,steps,wxssCompiled:true,packageChecks:true},null,2))
