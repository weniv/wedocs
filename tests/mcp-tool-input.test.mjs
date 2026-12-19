// MCP dispatch + real HWPX/DOCX files, using isolated offline working copies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {FORMATS} from '../desktop/formats.js';
const {createServer}=createRequire(import.meta.url)('../desktop/mcp/server.cjs');
const privateKey='PRIVATE_SCHEMA_FIELD_NAME';
const badRequests=[
 ['format boolean string','format_text',{find:'CURRENT',all:true,bold:'false'}],
 ['replace all string','replace_text',{find:'CURRENT',replace:'MUST_NOT_APPEAR',all:'false'}],
 ['page break string','format_paragraphs',{from:1,page_break:'false'}],
 ['cell boolean string','set_table_cells',{table:1,cells:[{row:1,col:1,text:'value',format:{bold:'false'}}]}],
 ['cell empty array','set_table_cells',{table:1,cells:[]}],
 ['font size minimum','format_table',{table:1,format:{size:0}}],
 ['spacing exclusive minimum','format_table',{table:1,format:{line_spacing:0}}],
 ['padding minimum','format_table',{table:1,format:{padding_mm:{left:-1}}}],
 ['unknown nested property','format_table',{table:1,format:{bold:false,[privateKey]:true}}],
 ['invalid alignment','format_paragraphs',{from:1,align:'diagonal'}],
 ['table nested text type','insert_table',{rows:[[1]]}],
 ['table empty array','insert_table',{rows:[]}],
 ['table row maximum','insert_table_rows',{table:1,rows:Array.from({length:1001},()=>[])}],
 ['negative row position','insert_table_rows',{table:1,after_row:-1,count:1}],
 ['fractional delete row','delete_table_rows',{table:1,from:1.25}],
 ['negative insertion block','insert_content',{after:-1,markdown:'MUST_NOT_APPEAR'}],
 ['fractional paragraph','set_paragraph_text',{block:1.5,text:'MUST_NOT_APPEAR'}],
 ['field value type','fill_fields',{values:{[privateKey]:2}}],
 ['title type','create_document',{title:1,markdown:'MUST_NOT_APPEAR'}],
 ['save path type','save_document',{save_as:2}],
 ['read budget minimum','read_document',{max_chars:255}],
 ['read format string','read_document',{include_format:'false'}],
 ['missing required replacement','replace_text',{find:'CURRENT'}],
 ['format size negative','format_text',{find:'CURRENT',size:-5}],
 ['format size huge','format_text',{find:'CURRENT',size:1e9}],
 ['format color name','format_text',{find:'CURRENT',color:'red'}],
 ['paragraph typo argument','format_paragraphs',{from:1,indent_pt:10}],
 ['read typo argument','read_document',{path2:'x'}],
];

for(const format of ['hwpx','docx'])for(const modern of [false,true])test(`MCP ${format} ${modern?'modern':'legacy'}: 스키마 밖 입력은 기존 AI 사본·원본·파일 목록을 바꾸지 않는다`,async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'wenote-tool-input-')));
 const source=path.join(root,`input.${format}`),copy=path.join(root,`input (AI 수정).${format}`);
 const document=FORMATS[format].createBlank();FORMATS[format].fillBlank(document,'SOURCE SOURCE');
 const original=Buffer.from(document.toBytes());fs.writeFileSync(source,original);
 fs.writeFileSync(path.join(root,'settings.json'),JSON.stringify({aiFolders:[root]}));
 const messages=[],server=createServer({userDataDir:root,live:false,write:message=>messages.push(message)});let serial=0;
 t.after(async()=>{server.close();await server.drained();assert.deepEqual(fs.readFileSync(source),original);assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));fs.rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:50});});
 const request=async(method,params={})=>{
  const id=++serial;
  if(modern)params={...params,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'tool-input-regression',version:'1'}}};
  await server.handle({jsonrpc:'2.0',id,method,params});const response=messages.find(message=>message.id===id);assert.ok(response);assert.equal(response.error,undefined);if(modern)assert.equal(response.result.resultType,'complete');return response.result;
 };
 if(!modern)await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'tool-input-regression',version:'1'}});
 const tool=(name,args)=>request('tools/call',{name,arguments:args});
 const first=await tool('replace_text',{path:source,find:'SOURCE',replace:'CURRENT',all:true});assert.notEqual(first.isError,true);
 const baseline=fs.readFileSync(copy),beforeNames=fs.readdirSync(root).sort(),outcomes=[];
 for(const [label,name,args]of badRequests){
  fs.writeFileSync(copy,baseline);
  const result=await tool(name,{path:copy,...args}),text=result.content[0].text;
  outcomes.push({label,rejected:result.isError===true,schemaError:/도구 인자/.test(text),copyUnchanged:fs.readFileSync(copy).equals(baseline),sourceUnchanged:fs.readFileSync(source).equals(original),namesUnchanged:JSON.stringify(fs.readdirSync(root).sort())===JSON.stringify(beforeNames),privateKeyHidden:!text.includes(privateKey)});
 }
 assert.deepEqual(outcomes.filter(value=>Object.entries(value).some(([key,good])=>key!=='label'&&!good)),[], 'Invalid argument types, enums and bounds must fail before working-copy changes.');
 for(const [name,args]of [
  ['format_text',{find:'CURRENT',all:true,bold:false}],
  ['format_paragraphs',{from:1,align:'left',page_break:false}],
  ['read_document',{include_format:false,offset:0,max_chars:256}],
  ['insert_table',{after:1,rows:[['A','B'],['C','D']],header:false}],
  ['format_table',{table:'1',format:{bold:false,size:1,line_spacing:100,padding_mm:{left:0}}}],
 ]){const result=await tool(name,{path:copy,...args});assert.notEqual(result.isError,true,result.content[0].text);}
 assert.match(FORMATS[format].load(fs.readFileSync(copy)).text(),/CURRENT CURRENT/);
});
