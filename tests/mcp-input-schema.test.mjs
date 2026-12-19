import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const {compileInputSchema}=require('../desktop/mcp/inputSchema.cjs');
const {TOOLS}=require('../desktop/mcp/server.cjs');
const validators=new Map(TOOLS.map(tool=>[tool.name,compileInputSchema(tool.inputSchema)]));
const check=(name,value)=>validators.get(name)(value);
const path='tab:7';
const frozen=value=>{if(value&&typeof value==='object'){for(const item of Object.values(value))frozen(item);Object.freeze(value);}return value;};

test('MCP의 공개 도구 스키마 전체가 컴파일되고 각 도구의 정상 입력을 보존한다',()=>{
  const samples={
    use_skill:{name:'gongmun-draft',page:1},check_document:{path,style:'official'},
    list_documents:{},request_folder_access:{path},get_open_documents:{},open_document:{path},
    read_document:{path,offset:0,include_format:false},document_info:{path},find_text:{query:'한글😀'},list_fields:{path},
    replace_text:{path,find:'원문',replace:'',all:false,match_case:false},set_paragraph_text:{path,block:1,text:''},
    insert_content:{path,markdown:'',after:0,plain:false},delete_blocks:{path,from:1},
    set_table_cells:{path,table:'1-1',cells:[{row:1,col:1,text:'',format:{bold:false}}]},
    format_table:{path,table:1,format:{bold:false,padding_mm:{top:0}}},
    insert_table_rows:{path,table:1,after_row:0,rows:[['한글😀','']]},delete_table_rows:{path,table:'1-1',from:1},
    insert_table:{path,rows:[['','한글']],header:false},insert_image:{path,image_path:'image.png',width_mm:0},
    insert_design:{path,kind:'schedule',after:0,columns:['1월','2월'],rows:[{title:'',from:1}]},
    insert_chart:{path,type:'pie',title:'한글😀',labels:['가'],series:[{name:'',values:[0]}],width_mm:0},
    list_pictures:{path},set_picture:{path,picture:1,width_mm:10,wrap:'front',x_mm:-5},delete_picture:{path,picture:1},
    fill_fields:{path,values:{'#1':'','안내문':'내용'}},format_text:{path,find:'한글',bold:false},
    format_paragraphs:{path,from:1,left:0,indent:-10,page_break:false},
    create_document:{title:'새 문서😀',markdown:'',format:'docx'},save_document:{path},undo_last_edit:{path,steps:1},
  };
  assert.deepEqual([...validators.keys()].sort(),Object.keys(samples).sort());
  for(const [name,args]of Object.entries(samples)){
    const before=structuredClone(args);
    assert.equal(check(name,frozen(args)),null,name);
    assert.deepEqual(args,before,name);
  }
});

test('실제 굵게 문자열 반례를 거절하고 false인 글자 모양은 그대로 허용한다',()=>{
  for(const field of ['bold','italic','underline','strike','all']){
    for(const invalid of ['false','true',0,1,null,{},[]]){
      assert.equal(check('format_text',{path,find:'표시', [field]:invalid}),`arguments.${field} must be boolean.`);
    }
    const args=frozen({path,find:'표시',[field]:false});
    assert.equal(check('format_text',args),null);
    assert.equal(args[field],false);
  }
});

test('필수 입력과 object/string/array/null 형식을 강제하며 빈 글과 false/0은 생략하지 않는다',()=>{
  for(const invalid of [undefined,null,false,0,'',[]])assert.match(check('open_document',invalid),/^arguments must be object/);
  assert.equal(check('open_document',{}),'arguments.path is required.');
  for(const invalid of [undefined,null,false,0,{},[]])assert.equal(check('open_document',{path:invalid}),'arguments.path must be string.');
  assert.equal(check('open_document',{path:''}),null);
  assert.equal(check('insert_content',{path,markdown:'',after:0}),null);
  assert.equal(check('insert_table',{path,rows:[['']],header:false}),null);
  assert.match(check('set_paragraph_text',{path,block:0,text:''}),/arguments\.block/);
});

test('실제 정수 및 수 한계를 finite 값으로 검사하고 숫자 문자열을 변환하지 않는다',()=>{
  for(const value of [NaN,Infinity,-Infinity,'1',false,null,1.5])assert.notEqual(check('undo_last_edit',{path,steps:value}),null);
  for(const value of [0,-1,51])assert.match(check('undo_last_edit',{path,steps:value}),/arguments\.steps/);
  for(const value of [1,50])assert.equal(check('undo_last_edit',{path,steps:value}),null);
  assert.equal(check('undo_last_edit',{path}),null);
  for(const value of [NaN,Infinity,-Infinity,'2',false,null])assert.match(check('format_text',{path,find:'x',size:value}),/arguments\.size/);
  for(const value of [0,-1,201])assert.match(check('format_text',{path,find:'x',size:value}),/arguments\.size/);
  for(const value of [1,1.5,200])assert.equal(check('format_text',{path,find:'x',size:value}),null);
  for(const value of [0,255,18001,256.5])assert.notEqual(check('read_document',{path,max_chars:value}),null);
  for(const value of [256,18000])assert.equal(check('read_document',{path,max_chars:value,offset:0}),null);
});

test('현재 integer|string 표 번호 union은 선언된 형식만 허용한다',()=>{
  for(const value of [1,0,-1,'1','1-1',''])assert.equal(check('read_document',{path,table:value}),null);
  for(const value of [null,false,[],{},1.5,NaN,Infinity])assert.equal(check('read_document',{path,table:value}),'arguments.table must be integer or string.');
});

test('enum은 대소문자와 자료형을 구별하고 입력 값을 오류로 되돌려 보내지 않는다',()=>{
  for(const format of ['hwpx','docx'])assert.equal(check('create_document',{title:'제목',markdown:'',format}),null);
  const privateValue='PRIVATE-FORMAT-SECRET';
  assert.equal(check('create_document',{title:'제목',markdown:'',format:privateValue}),'arguments.format must match an allowed enum value.');
  for(const align of ['LEFT','middle',''])assert.notEqual(check('format_table',{path,table:1,format:{align}}),null);
  assert.equal(check('format_table',{path,table:1,format:{align:'left',vertical_align:'center'}}),null);
});

test('중첩 cells와 padding의 필수 좌표·숫자·빈객체·명시적 unknown 금지를 검사한다',()=>{
  const args=cell=>({path,table:'1-1',cells:[cell]});
  assert.match(check('set_table_cells',args({row:1,col:1,format:{padding_mm:{top:'0'}}})),/^arguments\.cells\[\*\]\.format\.padding_mm\.top/);
  assert.match(check('set_table_cells',args({row:1,col:1,format:{padding_mm:{top:-0.1}}})),/padding_mm\.top/);
  assert.match(check('set_table_cells',args({row:1,col:1,format:{padding_mm:{top:30.1}}})),/padding_mm\.top/);
  assert.match(check('set_table_cells',args({row:1,col:1,format:{line_spacing:0}})),/line_spacing/);
  assert.match(check('set_table_cells',args({row:1,col:1,format:{}})),/format must contain at least 1 properties/);
  assert.match(check('set_table_cells',args({row:1,col:1,format:{padding_mm:{}}})),/padding_mm must contain at least 1 properties/);
  assert.equal(check('set_table_cells',args({row:1,col:1,format:{padding_mm:{privateSide:0}}})),'arguments.cells[*].format.padding_mm.* is not allowed.');
  assert.equal(check('set_table_cells',args({row:1,text:'x'})),'arguments.cells[*].col is required.');
  assert.notEqual(check('set_table_cells',{path,table:1,cells:[]}),null);
  assert.equal(check('set_table_cells',args({row:1,col:1,format:{size:1,bold:false,line_spacing:0.1,padding_mm:{top:0,bottom:30}}})),null);
});

test('실제 rows의 중첩 배열과 1000행 상한을 검사하고 빈 배열의 기존 스키마 차이를 지킨다',()=>{
  assert.equal(check('insert_table',{path,rows:[['한글😀','']]}),null);
  assert.equal(check('insert_table',{path,rows:['개인 문장']}),'arguments.rows[*] must be array.');
  assert.equal(check('insert_table',{path,rows:[['정상',false]]}),'arguments.rows[*][*] must be string.');
  assert.notEqual(check('insert_table',{path,rows:[]}),null);
  assert.equal(check('insert_table_rows',{path,table:1,rows:[]}),null);
  assert.equal(check('insert_table_rows',{path,table:1,rows:Array.from({length:1000},()=>[''])}),null);
  assert.match(check('insert_table_rows',{path,table:1,rows:Array.from({length:1001},()=>[''])}),/^arguments\.rows must contain at most 1000 items/);
});

test('fill_fields의 동적 이름은 추가속성 스키마로 검사하되 진단에는 wildcard만 남긴다',()=>{
  const privateKey='사용자_개인_필드_이름',privateValue='개인내용_비공개';
  assert.equal(check('fill_fields',{path,values:{[privateKey]:privateValue}}),null);
  const error=check('fill_fields',{path,values:{[privateKey]:{privateValue}}});
  assert.equal(error,'arguments.values.* must be string.');
  assert.ok(!error.includes(privateKey)&&!error.includes(privateValue));
  assert.equal(check('fill_fields',{path,values:{}}),null);
});

test('unknown 속성은 JSON Schema 기본대로 허용하며 명시된 false에만 거절한다',()=>{
  const defaultAllowed=compileInputSchema({type:'object',properties:{known:{type:'boolean'}}});
  const explicitAllowed=compileInputSchema({type:'object',additionalProperties:true});
  const extra=JSON.parse('{"unknown-secret":{"nested":false},"constructor":0,"__proto__":{"secret":"value"}}');
  assert.equal(defaultAllowed(extra),null);
  assert.equal(explicitAllowed(extra),null);
  assert.equal(check('format_text',{path,find:'x',unknownOption:{nested:0}}),'arguments.* is not allowed.','공개 도구는 모르는 인자를 거절한다');
  assert.equal(compileInputSchema({type:'object',additionalProperties:false})(extra),'arguments.* is not allowed.');
  assert.equal(check('format_table',{path,table:1,format:{unknownOption:false}}),'arguments.format.* is not allowed.');
});

test('0인 한계와 exclusiveMinimum을 생략처럼 취급하지 않는다',()=>{
  assert.equal(compileInputSchema({type:'number',minimum:0,maximum:0})(0),null);
  assert.notEqual(compileInputSchema({type:'number',minimum:0,maximum:0})(-1),null);
  assert.notEqual(compileInputSchema({type:'number',minimum:0,maximum:0})(1),null);
  assert.equal(compileInputSchema({type:'number',exclusiveMinimum:0})(Number.MIN_VALUE),null);
  assert.notEqual(compileInputSchema({type:'number',exclusiveMinimum:0})(-0),null);
  assert.equal(compileInputSchema({type:'array',minItems:0,maxItems:0})([]),null);
  assert.notEqual(compileInputSchema({type:'array',minItems:0,maxItems:0})([0]),null);
  assert.equal(compileInputSchema({type:'object',minProperties:0})({}),null);
  assert.notEqual(compileInputSchema({type:'object',minProperties:1})({}),null);
});

test('union 및 형식 없는 제약은 각 JSON 자료형에 해당할 때만 적용된다',()=>{
  const validate=compileInputSchema({type:['number','string','null'],minimum:1});
  for(const value of [1,1.5,'0',null])assert.equal(validate(value),null);
  for(const value of [0,false,[],{},Infinity])assert.notEqual(validate(value),null);
  assert.equal(compileInputSchema({minimum:1})('0'),null);
  assert.notEqual(compileInputSchema({minimum:1})(0),null);
  assert.notEqual(compileInputSchema({minimum:1})(NaN),null);
  assert.equal(compileInputSchema({minItems:1})({}),null);
  assert.equal(compileInputSchema({required:['key']})([]),null);
  assert.equal(compileInputSchema({})({any:'JSON value'}),null);
});

test('필수 속성은 자신의 키로 확인하고 __proto__/constructor도 일반 스키마 키로 검사한다',()=>{
  const inherited=Object.create({path:'tab:1'});
  assert.equal(check('open_document',inherited),'arguments.path is required.');
  const schema=JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"boolean"}},"required":["__proto__","constructor"],"additionalProperties":false}');
  const validate=compileInputSchema(schema);
  assert.equal(validate(JSON.parse('{"__proto__":"plain","constructor":false}')),null);
  assert.equal(validate(JSON.parse('{"__proto__":0,"constructor":false}')),'arguments.__proto__ must be string.');
  assert.equal(validate({}),'arguments.__proto__ is required.');
  assert.equal({}.plain,undefined);
});

test('enum의 false/0/null 및 객체·배열을 JSON 값으로 비교하고 객체 키 순서에 의존하지 않는다',()=>{
  const validate=compileInputSchema({enum:[false,0,null,'',{a:1,b:[false,null]}]});
  for(const value of [false,0,-0,null,'',{b:[false,null],a:1}])assert.equal(validate(value),null);
  for(const value of [true,'0',[],{a:1,b:[0,null]}])assert.notEqual(validate(value),null);
  assert.equal(compileInputSchema({enum:[false]})(0),'arguments must match an allowed enum value.');
  const empty=compileInputSchema({enum:[]});
  for(const value of [false,0,null,'',[],{}])assert.equal(empty(value),'arguments must match an allowed enum value.');
  const duplicates=compileInputSchema({enum:[0,-0,false,false,{a:1,b:2},{b:2,a:1}]});
  for(const value of [0,-0,false,{a:1,b:2}])assert.equal(duplicates(value),null);
  for(const value of [true,'0',null,{},[]])assert.notEqual(duplicates(value),null);
});

test('스키마를 컴파일한 뒤 원래 스키마의 변경으로 검증 규칙이 바뀌지 않는다',()=>{
  const schema={type:['object'],properties:{flag:{type:'boolean'},n:{type:'number',maximum:2},choice:{enum:[{a:1}]}},required:['flag'],additionalProperties:false};
  const validate=compileInputSchema(schema);
  schema.type[0]='string';schema.properties.flag.type='string';schema.properties.n.maximum=100;
  schema.properties.choice.enum[0].a=2;schema.required.length=0;schema.additionalProperties=true;
  assert.equal(validate({flag:false,n:2,choice:{a:1}}),null);
  for(const args of [{},{flag:'false'},{flag:false,n:3},{flag:false,choice:{a:2}},{flag:false,extra:1}])assert.notEqual(validate(args),null);
});

test('지원하지 않는 keyword는 루트·properties·items·동적 키 스키마 어디서든 컴파일 실패한다',()=>{
  for(const schema of [
    {type:'string',minLength:1},{type:'string',format:'uri'},{allOf:[]},
    {properties:{known:{type:'string',format:'email'}}},
    {items:{type:'string',default:'x'}},{additionalProperties:{type:'string',const:'x'}},
  ])assert.throws(()=>compileInputSchema(schema),/Invalid input schema .*unsupported keyword/);
});

test('지원 keyword의 잘못된 선언과 순환 스키마는 조용히 허용하지 않는다',()=>{
  for(const schema of [
    null,[],true,{type:[]},{type:['string','string']},{type:'unknown'},{type:1},
    {minimum:'0'},{maximum:Infinity},{exclusiveMinimum:NaN},{minItems:-1},{maxItems:1.5},{minProperties:Infinity},
    {description:false},{properties:[]},{required:'path'},{required:[false]},{required:Array(1)},{required:['path','path']},
    {additionalProperties:null},{items:[]},{enum:false},{enum:[NaN]},{enum:[undefined]},
  ])assert.throws(()=>compileInputSchema(schema),/Invalid input schema/);
  const cyclic={type:'object',properties:{}};cyclic.properties.child=cyclic;
  assert.throws(()=>compileInputSchema(cyclic),/cyclic schema/);
  const cyclicEnum={};cyclicEnum.self=cyclicEnum;
  assert.throws(()=>compileInputSchema({enum:[cyclicEnum]}),/cyclic enum value/);
  const shared={type:'boolean'};
  assert.equal(compileInputSchema({properties:{a:shared,b:shared}})({a:false,b:true}),null);
});

test('진단에는 알려진 스키마 경로와 wildcard만 있고 사용자 글·동적 key·배열 위치는 없다',()=>{
  const validate=compileInputSchema({type:'object',properties:{known:{type:'array',items:{type:'object',additionalProperties:{type:'boolean'}}}}});
  const key='PRIVATE_USER_KEY',value='PRIVATE_USER_VALUE';
  const error=validate({known:[{}, {[key]:value}]});
  assert.equal(error,'arguments.known[*].* must be boolean.');
  assert.ok(!error.includes(key)&&!error.includes(value)&&!error.includes('[1]'));
  const named=compileInputSchema({properties:{'known.name':{type:'boolean'}}});
  assert.equal(named({'known.name':'false'}),'arguments["known.name"] must be boolean.');
  const schema=frozen({type:'object',properties:{enabled:{type:'boolean'}},required:['enabled']});
  const input=frozen({enabled:false});
  assert.equal(compileInputSchema(schema)(input),null);
  assert.deepEqual(input,{enabled:false});
});

test('format_text·format_paragraphs는 크기·색·간격의 범위를 스키마에서 거절한다',()=>{
  for(const bad of [{size:-5},{size:1e9},{color:'red'}])assert.match(check('format_text',{path,find:'가',bold:true,...bad})??'', /size|color/);
  for(const bad of [{line_spacing:-1},{space_after:-1},{indent:1e9}])assert.match(check('format_paragraphs',{path,from:1,...bad})??'', /line_spacing|space_after|indent/);
  assert.equal(check('format_text',{path,find:'가',size:12,color:'#C00000'}),null);
});

test('모든 도구는 스키마에 없는 인자를 거절한다 (오타가 성공처럼 보이지 않게)',()=>{
  for(const tool of TOOLS)assert.equal(tool.inputSchema.additionalProperties,false,tool.name);
  assert.match(check('read_document',{path,path2:'x'}),/not allowed/);
});
