// Real stdio requests with a controlled app bridge. Invalid undo counts must
// fail before resolving a tab or changing that bridge's history position.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {FORMATS} from '../desktop/formats.js';
const {startBridge}=createRequire(import.meta.url)('../desktop/main/aiBridge.cjs');
const server=fileURLToPath(new URL('../desktop/mcp/server.cjs',import.meta.url));
const badSteps=[null,0,-1,1.5,50.5,51,Number.MAX_SAFE_INTEGER,'2','','wrong',true,false,{},[]];

for(const modern of [false,true])test(`MCP ${modern?'modern':'legacy'}: 잘못된 Undo 횟수는 두 형식의 기록과 탭 조회를 바꾸지 않는다`,{timeout:20000},async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'wenote-undo-arguments-')));
  fs.writeFileSync(path.join(root,'settings.json'),JSON.stringify({aiFolders:[root]}));
  const tabs=new Map(),originals=new Map();
  for(const [index,format]of ['hwpx','docx'].entries()){
    const doc=FORMATS[format].createBlank();FORMATS[format].fillBlank(doc,'UNDO_ARGUMENT_FIXTURE');
    const file=path.join(root,`fixture.${format}`),bytes=Buffer.from(doc.toBytes());
    fs.writeFileSync(file,bytes);originals.set(file,bytes);tabs.set(index+1,{file,format,index:64,redo:0});
  }
  let lookups=0,undoCalls=0,child,lines;
  const bridge=startBridge({userDataDir:root,version:'undo-argument-fixture',handlers:{
    ping:async()=>({}),
    list:async()=>{lookups++;return[...tabs].map(([tab,value])=>({tab,path:value.file,title:path.basename(value.file),format:value.format,loadId:tab+100,dirty:true,active:tab===1}));},
    undo:async({tab,steps,expectedLoadId})=>{
      assert.equal(expectedLoadId,tab+100);undoCalls++;
      const current=tabs.get(tab);let count=0;
      for(let i=0;i<steps&&current.index>0;i++){current.index--;current.redo++;count++;}
      return{count,loadId:tab+100};
    },
  }});
  const waiting=new Map();let serial=0,exited;
  t.after(async()=>{
    if(child){child.stdin.end();let timer;const result=await Promise.race([exited,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),3000);})]).finally(()=>clearTimeout(timer));if(result===null){child.kill();await exited;}else assert.equal(result,0);}
    for(const value of waiting.values()){clearTimeout(value.timer);value.reject(new Error('Undo argument fixture closed.'));}
    lines?.close();bridge.stop();
    for(const [file,bytes]of originals)assert.deepEqual(fs.readFileSync(file),bytes);
    assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));fs.rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:50});
  });
  const until=Date.now()+5000;while(!fs.existsSync(path.join(root,'ai-session.json'))){assert.ok(Date.now()<until);await new Promise(resolve=>setTimeout(resolve,10));}
  child=spawn(process.execPath,[server,'--user-data',root],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stderr.resume();exited=new Promise(resolve=>child.once('close',resolve));
  lines=readline.createInterface({input:child.stdout});
  lines.on('line',line=>{const message=JSON.parse(line),pending=waiting.get(message.id);if(pending){clearTimeout(pending.timer);waiting.delete(message.id);pending.resolve(message);}});
  const request=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++serial,timer=setTimeout(()=>{waiting.delete(id);reject(new Error(`Undo argument request timeout: ${method}`));},5000);waiting.set(id,{resolve,reject,timer});
    if(modern)params={...params,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'undo-arguments',version:'1'}}};
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });
  const ready=await request(modern?'server/discover':'initialize',modern?{}:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'undo-arguments',version:'1'}});assert.equal(ready.error,undefined);
  const rejected=[];
  for(const [tab,current]of tabs)for(const steps of badSteps){
    current.index=64;current.redo=0;lookups=0;undoCalls=0;
    const response=await request('tools/call',{name:'undo_last_edit',arguments:{path:`tab:${tab}`,steps}});
    assert.equal(response.error,undefined);
    rejected.push({format:current.format,steps,isError:response.result.isError===true,historyUnchanged:current.index===64&&current.redo===0,lookups,undoCalls});
  }
  assert.deepEqual(rejected.filter(value=>!value.isError||!value.historyUnchanged||value.lookups!==0||value.undoCalls!==0),[], 'Invalid steps must be rejected before tab resolution or undo.');
  for(const [tab,current]of tabs)for(const steps of [undefined,1,2,50]){
    current.index=64;current.redo=0;undoCalls=0;
    const response=await request('tools/call',{name:'undo_last_edit',arguments:{path:`tab:${tab}`,...(steps===undefined?{}:{steps})}});
    assert.equal(response.error,undefined);assert.notEqual(response.result.isError,true);
    assert.match(response.result.content[0].text,new RegExp(`^${steps??1}번`));assert.equal(current.index,64-(steps??1));assert.equal(current.redo,steps??1);assert.equal(undoCalls,1);
  }
  assert.equal(waiting.size,0);
});
