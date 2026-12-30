"""Headless integration test: real editor, mocked parent bridge, no EDA or network writes."""
import base64
import html
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def make_minimal_pdf(first_text=b'Typical Application VIN', second_text=b'Pin 1 FB'):
    """Build a byte-accurate two-page PDF with Helvetica text, no third-party deps."""
    stream1 = b'BT /F1 18 Tf 20 320 Td (' + first_text + b') Tj ET'
    stream2 = b'BT /F1 18 Tf 20 320 Td (' + second_text + b') Tj ET'
    body = bytearray(b'%PDF-1.4\n')
    offsets = {}

    def emit(num, data):
        offsets[num] = len(body)
        body.extend(f'{num} 0 obj\n'.encode())
        body.extend(data)
        body.extend(b'\nendobj\n')

    emit(1, b'<< /Type /Catalog /Pages 2 0 R >>')
    emit(2, b'<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>')
    emit(3, b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>')
    emit(4, b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>')
    emit(5, b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    emit(6, b'<< /Length ' + str(len(stream1)).encode() + b' >>\nstream\n' + stream1 + b'\nendstream')
    emit(7, b'<< /Length ' + str(len(stream2)).encode() + b' >>\nstream\n' + stream2 + b'\nendstream')
    xref = len(body)
    body.extend(b'xref\n0 8\n0000000000 65535 f \n')
    for num in range(1, 8):
        body.extend(f'{offsets[num]:010d} 00000 n \n'.encode())
    body.extend(f'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())
    return base64.b64encode(bytes(body)).decode('ascii')


PDF_B64 = make_minimal_pdf()
PAGE = r'''<!doctype html><meta charset="utf-8"><pre id="results"></pre><iframe width="1420" height="920"></iframe><script>
const page = {projectId:'p',projectName:'test',boardName:'A',schematicUuid:'s',schematicName:'S',pageUuid:'pg',pageName:'P1'};
const PDF_B64='__PDF_B64__',LOCAL_PDF_B64='__LOCAL_PDF_B64__',FOREIGN_PDF_B64='__FOREIGN_PDF_B64__';
const choices = [{nodeId:'mcu',id:'core',label:'主控',options:[{name:'MCU1',supplierId:'C1'},{name:'MCU2',supplierId:'C2',reason:'低功耗'}]}];
choices.push({nodeId:'src',id:'core',label:'输入控制器',options:[{name:'INPUT',supplierId:'C4'}]},
 {nodeId:'src',id:'mos',label:'外置MOS',options:[{name:'MOS',supplierId:'C5'}]});
const tree = {format:'power-budget-flow-proposal',version:1,title:'测试树',layout:'auto',coreChoices:choices,graph:{nodes:[
 {id:'src',role:'positive',title:'电池',power:{outputVoltage:3.3,outputCurrent:1}},
 {id:'mcu',role:'process',title:'主控',power:{processLoad:true,maxPower:0.5}}, {id:'ret',role:'negative',title:'负极'}],edges:[{from:'src',to:'mcu'},{from:'mcu',to:'ret'}]}};
const modulePlan = {nodeId:'mcu',parts:[{id:'core',role:'primary',name:'MCU2',supplierId:'C2'},{id:'cin',role:'support',name:'CAP',supplierId:'C3'}],nets:[{name:'GND',kind:'ground',pins:['core.1','cin.1']},{name:'VCC',kind:'power',pins:['core.2','cin.2']}]};
const circuit = {format:'power-budget-schematic-action',version:1,action:'circuit',modules:[modulePlan]};
const retry={format:'power-budget-schematic-action',version:1,action:'cores',coreChoices:[
 {nodeId:'mcu',id:'core',options:[{name:'STM32G474CBT6',supplierId:'C474'}]},
 {nodeId:'src',id:'core',options:[{name:'WRONG',supplierId:'C100'}]},
 {nodeId:'src',id:'mos',options:[{name:'NEW-MOS',supplierId:'C6'}]}]};
const replies = [['flow',tree],['schematic-action',circuit],['schematic-action',{...circuit,modules:[{...modulePlan,nodeId:'src'}]}],['schematic-action',{...retry,coreChoices:choices}],['schematic-action',retry]];
const searches=[];
const calls=[],previews=[],discards=[],chats=[],snapshots=[],checks=[],locations=[],planChecks=[],capturePoints=[],restoreRequests=[],writeEvents=[],applyFailures=[],previewFailures=[];let confirmed=false,reads=0,planValidationError='',activeSchematicContext={...page};
const dsDocs=new Map(),dsFigures=new Map(),dsSaved=[],dsAccess=[],dsCalls=[],dsOpenManuals=[],sentPages=[];let dsVision={baseUrl:'',model:'',configured:false,hasApiKey:false};
let dsDelayAction='',dsPending=null;
const dsKey=p=>JSON.stringify([p.projectId,p.model||'',p.supplierId||'',p.id]);
const dsMeta=v=>{const {pages,base64,...meta}=v;return {...meta,figurePages:Object.keys(dsFigures.get(dsKey(v))||{}).map(Number)}};
const dsList=p=>[...dsDocs.values()].filter(v=>p?v.projectId===p.projectId&&v.model===p.model&&(v.supplierId||'')===(p.supplierId||''):!v.temporary).map(dsMeta).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
const dsReply=(action,value)=>{if(dsDelayAction!==action)return value;dsDelayAction='';return new Promise(resolve=>{dsPending={action,value:clone(value),resolve}})};
const dsStore=p=>{const meta={projectId:p.projectId,model:p.model,supplierId:p.supplierId||'',id:p.id||('doc-'+dsDocs.size),title:p.title,pageCount:p.pages.length,readablePages:p.pages.filter(t=>String(t).trim()).length,allowAi:p.allowAi!==false,updatedAt:p.updatedAt||new Date().toISOString(),figurePages:[],sizeBytes:Math.round(p.base64.length*3/4),indexedChars:p.pages.join('').length,source:p.url?'url':'local',url:p.url,revision:p.revision,...(p.temporary?{temporary:true}:{})};dsDocs.set(dsKey(meta),{...meta,pages:[...p.pages],base64:p.base64});return meta;};
const dsQuery=(document,request={})=>{const v=dsDocs.get(dsKey(document)),id=document.id;if(!v)return {id,title:'',pageCount:0,pages:[]};
 const tool=request.tool,base={id,title:v.title,pageCount:v.pageCount};
 if(tool==='readDatasheetFigure')return {...base,pages:[{page:request.page,figure:dsFigures.get(dsKey(document))?.[request.page]}]};
 if(tool==='searchDatasheetContent')return {...base,pages:v.pages.map((text,i)=>({page:i+1,text,source:'text'})).filter(r=>(request.keywords||[]).every(word=>r.text.toLowerCase().includes(word.toLowerCase())))};
 if(tool==='readDatasheet'||tool==='readDatasheetPages')return {...base,pages:v.pages.map((t,i)=>({page:i+1,text:String(t).slice(0,1400),source:String(t).trim()?'text':'none'})).filter(r=>tool==='readDatasheet'?r.page<=3:(request.pages||[]).includes(r.page)),note:''};
 if(tool==='getDeviceKnowledge'){const items=[];v.pages.forEach((t,i)=>{if(/typical/i.test(String(t)))items.push({topic:'典型应用',page:i+1,text:String(t),source:'text'});});return {...base,pages:items.map(i=>({page:i.page,text:i.text,source:'text'})),knowledge:items,note:'以下为原文节选'};}
 return {...base,pages:[],note:'no match'};};
const dsHost=p=>{dsCalls.push(clone(p));
 if(p.projectId!==page.projectId)throw Error('missing active project scope');
 if(p.action==='listSaved'){check(Object.keys(p).sort().join(',')==='action,projectId','listSaved takes only active projectId');return dsReply(p.action,dsList().map(meta=>({...meta,projectName:meta.projectId==='p'?'Power-Budget-Management':'Foreign Project'})));}
 if(p.action==='savedPdf'||p.action==='savedQuery'){
  check(Object.keys(p).sort().join(',')===(p.action==='savedPdf'?'action,document,projectId':'action,document,projectId,request'),'saved reads use document reference, not current device');
  const ref=p.document;check(ref&&Object.keys(ref).sort().join(',')==='id,model,projectId,supplierId'&&ref.projectId&&ref.model&&ref.id,'saved document has full owner/device/id identity');
  const v=dsDocs.get(dsKey(ref));check(v&&!v.temporary,'saved reads resolve persisted owner document');
  return dsReply(p.action,p.action==='savedPdf'?v.base64:dsQuery(ref,p.request));}
 if(p.action==='deleteSaved'){
  check(Object.keys(p).sort().join(',')==='action,document,projectId','saved delete uses owner document and projectId');
  const ref=p.document;check(ref&&Object.keys(ref).sort().join(',')==='id,model,projectId,supplierId'&&ref.projectId&&ref.model&&ref.id,'saved delete document has full owner/device/id identity');
  const v=dsDocs.get(dsKey(ref));check(v&&!v.temporary,'saved delete resolves persisted owner document');
  dsDocs.delete(dsKey(ref));dsFigures.delete(dsKey(ref));return true;}
 if(p.action==='librarySearch'){
  const query=String(p.query||'').trim();
  if(query==='C115962'||query.toUpperCase()==='LM74700QDBVTQ1')return {results:[{name:'LM74700QDBVTQ1',supplierId:'C115962',manufacturer:'TI',links:['https://example.org/lm74700.pdf']}],note:''};
  if(query==='CH340N')return {results:[{name:'CH340N',supplierId:'C999',manufacturer:'WCH',links:['https://example.org/ch340.pdf']}],note:''};
  if(query==='C115963')return {results:[{name:'X50328MSB2GI',supplierId:'C115963',manufacturer:'YXC',links:['https://item.szlcsc.com/datasheet/X50328MSB2GI/117214.html']}],note:''};
  if(query==='无手册'||query==='NODOC')return {results:[{name:'NO-DOC-CHIP',supplierId:'C7777',manufacturer:'X',links:[]}],note:''};
  if(query.toLowerCase().replaceAll(' ','')==='8mhz晶振')return {results:[{name:'NO-DOC-8MHz',supplierId:'C7778',manufacturer:'X',links:[]},{name:'8MHz 晶振',supplierId:'C7779',manufacturer:'YXC',links:['https://example.org/crystal.pdf']}],note:''};
  return {results:[],note:'未找到匹配的嘉立创器件。'};
 }
 if(p.action==='openManual'){dsOpenManuals.push(p.url);return true;}
 if(p.action==='download'){
  if(String(p.url||'').includes('X50328MSB2GI'))throw Error('未在立创预览页找到可验证的公开 PDF 地址。可在浏览器打开立创原页，下载 PDF 后本地导入。');
  return {base64:PDF_B64,title:'tps-download.pdf',url:'https://example.org/tps.pdf'};
 }
 if(p.action==='visionConfig')return dsVision;
 if(p.action==='saveVisionConfig'){dsVision={baseUrl:p.baseUrl||'',model:p.model||'',configured:false,hasApiKey:false};return dsVision;}
 check(Boolean(p.model),'normal datasheet operations require current device');
 if(p.action==='search')return {results:[{title:'候选',url:'https://example.org/tps.pdf',snippet:'测试'},{title:'IRRELEVANT_CANDIDATE_NOT_SAVED',url:'https://example.org/unrelated.pdf',snippet:'未保存的其他器件候选'}]};
 if(p.action==='list')return dsReply(p.action,dsList(p));
 if(p.action==='save'){const meta=dsStore(p);dsFigures.delete(dsKey(meta));dsSaved.push(meta);return meta;}
 if(p.action==='pdf')return dsReply(p.action,dsDocs.get(dsKey(p))?.base64||'');
 if(p.action==='access'){const v=dsDocs.get(dsKey(p));check(Boolean(v),'access stays within active project/device');v.allowAi=p.allowAi===true;dsAccess.push({projectId:p.projectId,model:p.model,supplierId:p.supplierId,id:p.id,allowAi:p.allowAi});return dsMeta(v);}
 if(p.action==='delete'){check(dsDocs.delete(dsKey(p)),'delete stays within active project/device');dsFigures.delete(dsKey(p));return true;}
 if(p.action==='library')return {links:['https://example.org/tps.pdf'],note:'已找到入口，尚未读取 PDF 正文。'};
 if(p.action==='figure'){sentPages.push(p);const k=dsKey(p),fig=dsFigures.get(k)||{},summary='典型应用电路 VIN→VOUT';fig[p.page]=summary;dsFigures.set(k,fig);return {summary,meta:dsMeta(dsDocs.get(k))};}
 if(p.action==='query')return dsReply(p.action,dsQuery(p,p.request));
 return {};};
 let selectionIds=[], selectionPage='pg', collapsedCount=0, restoredCount=0, readerRestoreCount=0, readerMode=false;
 const clone=x=>JSON.parse(JSON.stringify(x));
  const bridgeCalls=[],connectionChecks=[],configSaves=[],configModels=[],configPayloads=[],reasoningSaves=[],traceWidthCalls=[],pdfExports=[],saveFlowCalls=[],readerWindowCalls=[];
  let saveFlowCancel=false,saveFlowPickCount=0;
  let historyFixture=null;
  let mcpConfig={mode:'prefer',enabled:true,url:'http://127.0.0.1:3030',hasToken:false},lastRoute=null,delayedCheck;
  let reasoningPresets=[{id:'max',label:'Max',value:'max'},{id:'high',label:'High',value:'high'},{id:'medium',label:'Medium',value:'medium'}],selectedReasoningPresetId='max';
  let edaDoc={projectId:'pcb-project',documentUuid:'pcb-id',documentType:3,documentName:'PCB-A'};
  let locateTest=false,locateFail=false,locateCalls=0,streamTest=false,finishStream,progressCount=0;
  const aiConfig=()=>({configured:true,hasApiKey:true,model:'mock',baseUrl:'https://example.test',capabilities:{},mcp:clone(mcpConfig),reasoningPresets:clone(reasoningPresets),selectedReasoningPresetId});
window.powerBudgetHost={async invoke(m,p){bridgeCalls.push(m);switch(m){
 case 'startupLoad':return {projectId:'p',projectName:'test',bound:false,flowcharts:[]};
 case 'status':return {context:clone(page),revision:1};
 case 'context':return clone(activeSchematicContext);
 case 'load':return {revision:1};
 case 'aiGetConfig':return aiConfig();
  case 'aiSaveConfig':{configPayloads.push(clone(p));configModels.push(p.model);if(p.mcp){configSaves.push(clone(p.mcp));const {token,...saved}=p.mcp;mcpConfig={...saved,hasToken:!!token||mcpConfig.hasToken};}
   if(p.reasoningPresets){reasoningPresets=clone(p.reasoningPresets);selectedReasoningPresetId=p.selectedReasoningPresetId||reasoningPresets[0].id;reasoningSaves.push({reasoningPresets:clone(reasoningPresets),selectedReasoningPresetId});}return aiConfig();}
 case 'edaConnection':{
  const {mode,token,url}=p.mcp;connectionChecks.push(clone(p.mcp));
  if(mode==='cli'&&url.endsWith(':4040'))return new Promise(resolve=>{delayedCheck=resolve});
  if(mode==='cli'&&!token&&!mcpConfig.hasToken)return {ok:false,mode,route:'blocked',message:'缺少 Token'};
  if(mode==='native'||!token&&!mcpConfig.hasToken)return {ok:true,mode,route:'native',message:'使用原生接口'};
  return {ok:true,mode,route:'cli',message:'已连接 '+token,version:'3.2.1',sessionId:'session-id',projectName:'工程 A',documentName:'PCB-A',documentType:3};}
 case 'edaLastRoute':return lastRoute;
 case 'edaDocument':return clone(edaDoc);
 case 'aiGetSkills':case 'getFlowSamples': return [];
 case 'aiGetHistory':return clone(historyFixture||[]);
 case 'aiSaveHistory':return p.conversations;
 case 'aiChatProgress':if(streamTest){progressCount++;return {status:'生成中',reasoning:'step\n'.repeat(80+progressCount*5),content:'line\n'.repeat(100+progressCount*5)}}return null;
 case 'aiChat':{chats.push(p);if(streamTest)return new Promise(resolve=>{finishStream=resolve});const [kind,reply]=replies.shift();return {content:'```powerbudget-'+kind+'\n'+JSON.stringify(reply)+'\n```'};}
 case 'readSchematicSnapshot':reads++;return {components:[],wires:[{primitiveId:'wire',line:[[0,0],[4,0]],net:'OLD_LONG'}],netFlags:[],netPortCount:0,netPorts:[]};
 case 'renameSchematicNets':check(p.wires[0].net==='OLD_LONG'&&p.renames[0].to==='NEW','rename input');return {applied:p.renames,warnings:[],summary:'改名后网表核对一致，全图 DRC：0 个错误'};
 case 'validateCircuitBindings':return {results:[]};
 case 'flowchartSchematicState':return p.scope.projectId==='p'&&p.scope.boardName==='A'?{opened:edaDoc?.documentUuid==='pg'&&edaDoc?.documentType===1,target:clone(page)}:{opened:false};
 case 'openFlowchartBoardSchematic':{
   if(locateTest){locateCalls++;check(p.scope.boardName==='A'&&p.scope.projectId==='p','owner scope');if(locateFail)return {opened:false,reason:'定位测试失败'};edaDoc={projectId:'p',documentUuid:'pg',documentType:1};}
   activeSchematicContext=clone(page);
   return {opened:true,context:clone(activeSchematicContext),target:clone(activeSchematicContext)};}
 case 'captureSchematicRestorePoint':{
   const context=clone(p.context||activeSchematicContext);
   // 1.3.3：恢复点必须同时记录 netPorts 基线与快照计数，避免恢复前后各类图元计数不一致。
   const primitiveIds={components:['existing-part'],wires:['existing-wire'],netFlags:[],netPorts:['existing-netport'],rectangles:[],texts:[]};
   const snapshot={...context,capturedAt:new Date().toISOString(),componentCount:1,wireCount:1,netFlagCount:0,netPortCount:1,components:[],wires:[],netFlags:[],netPorts:[{primitiveId:'existing-netport',name:'SPI_CS',net:'SPI_CS',x:30,y:40,rotation:180}]};
   capturePoints.push({context,primitiveIds:clone(primitiveIds),netPortCount:snapshot.netPortCount});writeEvents.push('capture');
   return {version:1,context,capturedAt:new Date().toISOString(),primitiveIds,snapshot};}
 case 'restoreSchematicRestorePoint':{
   restoreRequests.push({restorePoint:clone(p.restorePoint)});writeEvents.push('restore');
   const restorePoint=p.restorePoint||{},context=clone(restorePoint.context||activeSchematicContext);
   check(['components','wires','netFlags','netPorts','rectangles','texts'].every(kind=>Array.isArray(restorePoint.primitiveIds?.[kind])),'restore point must include the netPorts baseline for every primitive kind');
   check(Array.isArray(restorePoint.snapshot?.netPorts)&&restorePoint.snapshot.netPortCount===restorePoint.snapshot.netPorts.length,'restore point snapshot must carry netPorts and a matching netPortCount');
   return {restored:true,context,removed:{components:0,wires:0,netFlags:0,netPorts:0,rectangles:0,texts:0},remainingAdded:{components:0,wires:0,netFlags:0,netPorts:0,rectangles:0,texts:0},warnings:[]};}
 case 'save':snapshots.push(clone(p.graph));return true;
  case 'saveFlowFile':{const call={requestedPath:p.path||null,title:p.title||'',content:p.content||''};saveFlowCalls.push(call);
   if(!call.requestedPath){if(saveFlowCancel)return {ok:false,cancelled:true};return {ok:true,path:`C:\\mock-docs\\picked-${++saveFlowPickCount}-${call.title||'flow'}.powerbudget.json`};}
   return {ok:true,path:call.requestedPath};}
  case 'exportPdf':pdfExports.push(clone(p));return {ok:true,fileName:p.fileName,flowchartPages:p.flow?1:0,schematicPages:0,totalBoundPages:0,nodeLinks:0,skipped:[],warnings:[]};
 case 'search':{searches.push(p.keyword);const names={C1:'MCU1',C2:'MCU2',C4:'INPUT',C5:'MOS',C6:'NEW-MOS',C474:'STM32G474CBT6'};const id=p.keyword==='STM32G474'?'C474':p.keyword;return names[id]?[{libraryUuid:'lib',symbolUuid:'sym',supplierId:id,name:names[id]}]:[];}
 case 'confirm':return confirmed;
 case 'validateNodeCircuitPlan':{planChecks.push(clone(p));if(!p.allowIncomplete&&planValidationError)throw new Error(planValidationError);return true;}
 case 'designBrief':return {format:'power-tree-ir',tasks:[{node:{title:'主控'},ports:{inputs:[{net:'VCC'}],outputs:[],signals:[],ground:{net:'GND'}},unresolved:[]}]};
 case 'validatePorts':return true;
 case 'collapseWindow':collapsedCount++;return true;
 case 'restoreWindow':{if(readerMode){readerMode=false;readerRestoreCount++;frame.style.width='1420px';frame.style.height='920px';return true;}restoredCount++;return true;}
 case 'enterReaderWindow':{readerWindowCalls.push(clone(p||{}));readerMode=true;frame.style.width='600px';frame.style.height='425px';return true;}
 case 'readSelectionState':return {...page,pageUuid:selectionPage,primitiveIds:[...selectionIds]};
 case 'captureSelection':return {...page,pageUuid:selectionPage,primitiveIds:[...selectionIds],count:selectionIds.length,selectedPartCount:selectionIds.length,selectedDevices:selectionIds.map(id=>id==='p2'?{primitiveId:id,designator:'U2',name:'CAP2',supplierId:'C2'}:{primitiveId:id,designator:'R1',name:'RES',supplierId:'C3'})};
 case 'datasheet':return dsHost(p);
 case 'previewNodeCircuits':{
   previews.push(clone(p));const failure=previewFailures.shift();
   const modules=p.modules.map(m=>({nodeId:m.nodeId,title:'STM32数字控制',frame:{primitiveId:m.nodeId==='mcu'?'box':('frame-'+m.nodeId),x:20,y:300,width:100,height:150},bbox:{minX:20,minY:150,maxX:120,maxY:300},conflicts:m.nodeId==='mcu'?[{primitiveId:'oldcap',designator:'C9',name:'CAP'}]:[],wireCount:0,createdFrame:true,createdLabel:true,frameLabel:{primitiveId:'label-'+m.nodeId,text:'STM32数字控制 · 处理'}}));
   if(failure==='partial')return {warnings:['模拟预画框部分失败'],modules:[{...modules[0],frame:{...modules[0].frame,primitiveId:'preview-box'},frameLabel:{...modules[0].frameLabel,primitiveId:'preview-label'}},...(modules.length>1?modules.slice(1):[{nodeId:'ghost',title:'ghost',frame:null,bbox:null}])]};
   return {warnings:[],modules};}
 case 'discardNodeCircuitFrames':{discards.push(clone(p));return {removed:[],warnings:[]};}
 case 'applyNodeCircuits':{
   calls.push(clone(p));writeEvents.push('apply');const full=p.phase==='circuit';const failure=applyFailures.shift();
   const modules=p.modules.map(m=>{
    const parts=m.parts.map((o,i)=>({...o,designator:(i?'C':'U')+(m.nodeId==='mcu'?1:2),primitiveId:(m.nodeId==='mcu'?'p':'src')+i,libraryUuid:'lib'}));
    const ids=parts.map(o=>o.primitiveId);if(full)ids.push('box','wire');
    return {nodeId:m.nodeId,complete:true,parts,circuit:{...page,primitiveIds:ids,designators:parts.map(o=>o.designator),count:ids.length,moduleParts:parts,moduleComplete:full,layoutTemplate:m.template,routing:{direct:2,stubs:1,reused:0},frames:full?[{primitiveId:'box',x:20,y:300,width:100,height:150}]:[],frameLabels:full?[{primitiveId:'label-'+m.nodeId,text:'STM32数字控制 · 处理'}]:[]}};
   });
   if(failure==='throw')throw new Error('模拟原理图写入中断');
   if(failure==='partial')return {warnings:['模拟首次写入未完整完成'],modules:modules.map((m,i)=>i===0?{...m,complete:false,circuit:{...m.circuit,moduleComplete:false}}:m)};
   return {warnings:[],modules};}
 case 'focusCircuit':locations.push(p);return true;
 case 'checkNodeCircuits':{
  checks.push(clone(p));const status=['error','unknown','pass'][checks.length-1]||'pass';
  return p.nodes.map(n=>({nodeId:n.id,checkedAt:new Date().toISOString(),status,parts:{matched:2,total:2},nets:{matched:1,total:2},pins:{matched:3,total:4},
   issues:status==='error'?[{severity:'error',message:'错连',designator:'U1',primitiveId:'p0',pin:'2',expected:'VCC',actual:'GND'}]:[],
   drc:{available:true,errors:1,warnings:2,items:[{message:'无关模块',primitiveId:'other',severity:'error'}]}}));}
 case 'traceWidth':{traceWidthCalls.push(clone(p));const I=Number(p.currentA)||0,pc=p.pcbInfo||{};const def=I<=5?10:I<=30?20:I<=40?30:I<=50?40:I<=100?50:60;const rise=Number(p.tempRiseC)||def;return {standard:p.standard||'ipc2221',currentA:I,tempRiseC:rise,tempRiseAuto:p.tempRiseC===undefined,defaultTempRiseC:def,outerMil:Math.round(I*100/rise*1000)/1000,innerMil:Math.round(I*200/rise*1000)/1000,innerApplicable:(pc.layers||2)>=4,pcbInfo:pc};}
 default:return {};
}}};
const frame=document.querySelector('iframe');frame.src='/iframe/index.html';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const check=(ok,label)=>{if(!ok)throw Error(label)};
async function wait(test,label){for(let i=0;i<180;i++){if(test())return;await sleep(100)}throw Error('timeout: '+label)}
(async()=>{const res={};let doc;try{
 await wait(()=>frame.contentWindow.powerBudgetDebug,'app');await sleep(700);
 const w=frame.contentWindow;doc=w.document;const q=s=>doc.querySelector(s);const debug=w.powerBudgetDebug;
 if(q('#ai-panel').hidden)q('#toggle-ai').click();await sleep(300);
 const openConfig=async()=>{q('#ai-config-button').click();await wait(()=>!q('#ai-config-modal').hidden,'open AI config')};
 const saveConfig=async()=>{q('#ai-config-form button[type=submit]').click();await wait(()=>q('#ai-config-modal').hidden,'save AI config')};
 const engine=q('#ai-mcp-mode'),lab=q('#ai-mcp-routing-lab'),token=q('#ai-mcp-token'),url=q('#ai-mcp-url'),testConnection=q('#ai-mcp-test'),status=q('#ai-mcp-status');
 const changeEngine=value=>{engine.value=value;engine.dispatchEvent(new w.Event('change',{bubbles:true}))};
 const detect=async()=>{testConnection.click();await wait(()=>!testConnection.disabled&&!status.hidden,'connection check');return status.textContent};
  await openConfig();check(engine.value==='prefer'&&!lab.checked&&!q('#ai-mcp-details').hidden,'fresh engine defaults');
  check(q('#ai-model-concurrency').value==='3','default local model concurrency is 3');
  check(q('#ai-device-search-rounds').value==='15'&&q('#ai-web-search-rounds').value==='25','default search rounds must be 15 device searches and 25 web rounds');
  check(q('#ai-config-form').textContent.includes('默认元件库搜索 15 轮、联网搜索 25 轮')&&!q('#ai-config-form').textContent.includes('默认各 15 轮'),'config hint explains the split 15/25 search defaults');
  check(q('#ai-reasoning-presets').children.length===3&&[...q('#ai-reasoning-presets').querySelectorAll('[data-reasoning-field="label"]')].map(i=>i.value).join(',')==='Max,High,Medium','default reasoning presets');
  q('#ai-reasoning-presets [data-reasoning-field="label"]').value='Maximum';q('#ai-reasoning-presets [data-reasoning-field="label"]').dispatchEvent(new w.Event('input',{bubbles:true}));
  q('#ai-reasoning-add').click();check(q('#ai-reasoning-presets').children.length===4,'add reasoning preset');
  q('#ai-reasoning-presets [data-reasoning-delete="high"]').click();check(q('#ai-reasoning-presets').children.length===3,'delete reasoning preset');
  {const guide=q('#ai-mcp-details .ai-mcp-guide'),codes=guide?[...guide.querySelectorAll('pre code')]:[];
   check(guide&&guide.textContent.includes('使用命令 · PowerShell')&&codes.length===2&&codes[0].textContent==='powershell\n$token = [guid]::NewGuid().ToString("N")\n$token'&&codes[1].textContent==='lceda-pro --mcp http --host 127.0.0.1 --port 3030 --token $token --cors https://pro.lceda.cn','manual CLI usage commands');
   check(!q('#ai-mcp-details').textContent.includes('插件不会启动 Shell')&&!q('#ai-mcp-details').textContent.includes('<token>')&&!q('#ai-mcp-details').textContent.includes('<origin>')&&q('#ai-mcp-hint').textContent.includes('未配置 Token'),'obsolete placeholder CLI instructions removed');}
 check((await detect()).includes('原生')&&connectionChecks[0].mode==='prefer'&&connectionChecks[0].enabled,'native fallback');
 changeEngine('cli');check(status.hidden&&(await detect()).includes('缺少 Token')&&status.classList.contains('is-error'),'CLI blocked without token');
 token.value='test-only-secret';url.value='http://127.0.0.1:3031';const connected=await detect();
 check(['CLI','3.2.1','session-id','工程 A','PCB-A','类型 3'].every(s=>connected.includes(s))&&!connected.includes(token.value),'connection fields or echoed secret');
 check(connectionChecks.at(-1).url===url.value&&connectionChecks.at(-1).token===token.value&&connectionChecks.at(-1).mode==='cli'&&!configSaves.length,'unsaved settings used for detection only');
  lab.click();await saveConfig();check(configSaves[0].mode==='cli'&&configSaves[0].enabled&&configSaves[0].routingLab&&configSaves[0].token==='test-only-secret'&&!token.value,'save CLI and routing opt-in');
  check(configPayloads[0].searchRoundLimits?.deviceSearch===15&&configPayloads[0].searchRoundLimits?.webAccess===25,'saved config payload must submit the default 15/25 search round limits');
  check(reasoningSaves[0].reasoningPresets.length===3&&reasoningSaves[0].reasoningPresets[0].label==='Maximum'&&!reasoningSaves[0].reasoningPresets.some(p=>p.id==='high'),'save renamed/added/deleted reasoning presets');
 await openConfig();check(engine.value==='cli'&&lab.checked&&!token.value&&token.placeholder.includes('已保存')&&url.value.endsWith(':3031'),'reopen saved config');
 url.value='http://127.0.0.1:4040';testConnection.click();await wait(()=>delayedCheck,'delayed detection');
 changeEngine('native');check(q('#ai-mcp-details').hidden&&(await detect()).includes('原生')&&!connectionChecks.at(-1).enabled,'native test without CLI');
 delayedCheck({ok:true,route:'cli',message:'stale'});await sleep(50);check(!status.textContent.includes('stale'),'ignore stale test result');
 lab.click();await saveConfig();check(!configSaves[1].enabled&&configSaves[1].mode==='native'&&!configSaves[1].routingLab&&!configSaves[1].token,'save native and opt out');
  mcpConfig={enabled:false,hasToken:false};await openConfig();check(engine.value==='native'&&!lab.checked,'legacy disabled stays native');
   changeEngine('prefer');await saveConfig();check(configSaves.at(-1).mode==='prefer'&&configSaves.at(-1).enabled,'save preferred CLI');
  {
   // 配置页有未保存更改时点击 ×/取消/ESC 要先询问；保存、放弃、继续编辑三条路径都要正确。
   const promptOpen=()=>!q('#ai-config-unsaved-modal').hidden;
   const savesBefore=configSaves.length,savedModelsBefore=configModels.length;
   await openConfig();check(q('#ai-config-model').value==='mock'&&!promptOpen(),'config reopens with saved values');
   q('#ai-config-close').click();await wait(()=>q('#ai-config-modal').hidden,'clean close');
   check(!promptOpen()&&configSaves.length===savesBefore,'unchanged config closes without save prompt');
   await openConfig();q('#ai-config-model').value='mock-unsaved';q('#ai-config-close').click();
   await wait(()=>promptOpen(),'dirty close shows unsaved prompt');
   check(!q('#ai-config-modal').hidden&&q('#ai-config-unsaved-modal').textContent.includes('尚未保存')&&q('#ai-config-unsaved-save').textContent==='保存并关闭'&&q('#ai-config-unsaved-discard').textContent==='不保存'&&q('#ai-config-unsaved-cancel').textContent==='取消','unsaved prompt offers save/discard/cancel');
   q('#ai-config-unsaved-cancel').click();await wait(()=>!promptOpen(),'cancel unsaved prompt');
   check(!q('#ai-config-modal').hidden&&q('#ai-config-model').value==='mock-unsaved'&&configSaves.length===savesBefore,'cancel keeps editing and does not save');
   q('#ai-config-close').click();await wait(()=>promptOpen(),'unsaved prompt after second close');
   q('#ai-config-unsaved-discard').click();await wait(()=>q('#ai-config-modal').hidden&&!promptOpen(),'discard unsaved close');
   check(configSaves.length===savesBefore,'discard does not save');
   await openConfig();check(q('#ai-config-model').value==='mock','discard restores saved config on reopen');
   q('#ai-config-model').value='mock-esc';doc.body.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
   await wait(()=>promptOpen(),'Escape shows unsaved prompt');
   check(!q('#ai-config-modal').hidden,'Escape keeps config visible while asking');
   doc.body.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await wait(()=>!promptOpen(),'Escape cancels unsaved prompt');
   check(!q('#ai-config-modal').hidden&&q('#ai-config-model').value==='mock-esc'&&configSaves.length===savesBefore,'Escape cancel keeps draft and does not save');
   q('#ai-config-model').value='mock-invalid';q('#ai-model-concurrency').value='9';q('#ai-config-close').click();await wait(()=>promptOpen(),'invalid draft prompt');
   q('#ai-config-unsaved-save').click();await wait(()=>!promptOpen()&&!q('#ai-config-error').hidden,'invalid save reports error');
   check(!q('#ai-config-modal').hidden&&q('#ai-config-error').textContent.includes('本地模型并发')&&configSaves.length===savesBefore&&configModels.length===savedModelsBefore,'failed save stays on config page and does not write');
   q('#ai-model-concurrency').value='3';q('#ai-config-model').value='mock';q('#ai-config-close').click();await wait(()=>q('#ai-config-modal').hidden,'restored draft closes cleanly');
   await openConfig();q('#ai-config-model').value='mock-save-close';q('#ai-config-close').click();await wait(()=>promptOpen(),'save prompt for dirty draft');
   q('#ai-config-unsaved-save').click();await wait(()=>q('#ai-config-modal').hidden&&!promptOpen(),'save and close');
   check(configSaves.length===savesBefore+1&&configModels.at(-1)==='mock-save-close','save-and-close persists the edited config');
   await openConfig();check(q('#ai-config-model').value==='mock','after save the host config reloads');q('#ai-config-close').click();await wait(()=>q('#ai-config-modal').hidden,'close after save');
   res.unsavedConfig='dirty X/Cancel/Escape prompts save/discard/cancel; failed save keeps editing; save-and-close persists';
  }
   const reasoningSelect=q('#ai-reasoning-preset-select');check(q('#ai-design-scope').previousElementSibling===null&&reasoningSelect.previousElementSibling===q('#ai-design-scope')&&reasoningSelect.nextElementSibling===q('#ai-dashboard')&&q('#ai-dashboard').nextElementSibling===q('#ai-copy-conversation-button')&&!q('#chat-form').textContent.includes('AI 建议仅供参考'),'scope, reasoning select and dashboard immediately left of copy and footer hint removed');
  reasoningSelect.value='medium';reasoningSelect.dispatchEvent(new w.Event('change',{bubbles:true}));await wait(()=>reasoningSaves.at(-1).selectedReasoningPresetId==='medium'&&!reasoningSelect.disabled,'reasoning selection saved');
 check(!bridgeCalls.includes('edaLastRoute')&&!bridgeCalls.includes('edaDocument'),'no polling while idle');
 res.engine='prefer, cli, native, legacy disabled, test unsaved, no token echo, stale check, routing opt-in';
 q('#ai-context-select').value='fullAccess';q('#ai-context-select').dispatchEvent(new w.Event('change',{bubbles:true}));
 check(!q('#ai-auto-task')&&!q('#ai-design-cores')&&!q('#ai-design-circuit'),'obsolete toolbar controls removed');
 {const heading=q('.ai-panel-heading'),contextSelect=q('#ai-context-select'),dashboard=q('#ai-dashboard'),scope=q('#ai-design-scope'),rangeGroup=q('#ai-design-range-group');
  const contextOptions=[...contextSelect.options].map(option=>`${option.value}:${option.textContent}`);
  const rangeButtons=[...rangeGroup.querySelectorAll('.ai-design-range-option')];
  const highRect=reasoningSelect.getBoundingClientRect(),scopeRect=scope.getBoundingClientRect(),dashRect=dashboard.querySelector('summary').getBoundingClientRect(),actionsRect=q('.chat-compose-actions').getBoundingClientRect(),footerRect=q('.chat-compose-footer').getBoundingClientRect(),copyRect=q('#ai-copy-conversation-button').getBoundingClientRect(),sendRect=q('.send-button').getBoundingClientRect();
  check(q('.ai-panel-heading h2').textContent==='预算助手'&&!q('#ai-panel').textContent.includes('AI预算助手')&&!heading.textContent.includes('上下文：')&&q('#ai-config-button').nextElementSibling===contextSelect&&[contextSelect,q('#ai-new-chat'),q('#ai-history-button')].every(el=>heading.contains(el))&&!q('.ai-context')&&heading.scrollWidth<=heading.clientWidth+1,'compact one-row assistant header with context and chat actions');
  check(contextOptions.join('|')==='agentFlow:分析绘制电源树|fullAccess:完全权限','only analysis-drawing and full-access context modes remain');
  const scopeMid=scopeRect.top+scopeRect.height/2,highMid=highRect.top+highRect.height/2,dashMid=dashRect.top+dashRect.height/2;
  check(dashboard.closest('.chat-compose-actions')&&dashboard.previousElementSibling===reasoningSelect&&scope.previousElementSibling===null&&reasoningSelect.previousElementSibling===scope&&scopeRect.right<=highRect.left+1&&highRect.left-scopeRect.right<14&&Math.abs(scopeMid-highMid)<3&&dashRect.left>=highRect.right-1&&dashRect.left-highRect.right<24&&Math.abs(dashMid-highMid)<3&&highRect.width<=72&&highRect.width>=60&&actionsRect.left<=footerRect.left+1&&actionsRect.right<=footerRect.right+1&&!scope.hidden&&scope.textContent==='全树'&&Math.abs(scopeRect.width-72)<0.5&&w.getComputedStyle(scope).textAlign==='left'&&!q('#ai-design-bar')&&!q('#ai-design-range-mode')&&!q('#ai-design-range'),`scope has fixed 72px left-aligned space before compact High and dashboard follows High: high=${JSON.stringify(highRect)} scope=${JSON.stringify(scopeRect)} dash=${JSON.stringify(dashRect)} actions=${JSON.stringify(actionsRect)} footer=${JSON.stringify(footerRect)} hidden=${scope.hidden} text=${scope.textContent}`);
  const selectStyle=w.getComputedStyle(reasoningSelect),textCanvas=doc.createElement('canvas').getContext('2d');textCanvas.font=`${selectStyle.fontWeight} ${selectStyle.fontSize} ${selectStyle.fontFamily}`;
  const selectedReasoningLabel=reasoningSelect.options[reasoningSelect.selectedIndex]?.textContent||'',selectTextWidth=textCanvas.measureText(selectedReasoningLabel).width,selectInnerWidth=reasoningSelect.clientWidth-parseFloat(selectStyle.paddingLeft)-parseFloat(selectStyle.paddingRight)-parseFloat(selectStyle.borderLeftWidth)-parseFloat(selectStyle.borderRightWidth);
  check(selectStyle.appearance==='none'&&selectInnerWidth>=selectTextWidth+1,`compact reasoning select must fully show ${selectedReasoningLabel}: inner=${selectInnerWidth} text=${selectTextWidth}`);
  check(sendRect.right>=footerRect.right-1&&sendRect.right<=footerRect.right+1&&copyRect.right<sendRect.left&&copyRect.left>dashRect.right+6,`copy and send should be right-aligned while scope/High/dashboard stay left: copy=${JSON.stringify(copyRect)} send=${JSON.stringify(sendRect)} dash=${JSON.stringify(dashRect)} footer=${JSON.stringify(footerRect)}`);
  check(q('#ai-dashboard summary').textContent.trim()==='设计审查'&&q('.ai-dashboard-menu #ai-design-review')&&!q('#ai-design-brief')&&!q('.ai-dashboard-menu #ai-design-datasheets')&&q('#ai-design-datasheets')&&q('#ai-design-datasheets').nextElementSibling===q('#toggle-ai')&&!q('#ai-design-datasheets').closest('#ai-dashboard')&&rangeButtons.map(button=>button.textContent).join('|')==='跟随选择|全树选择'&&rangeButtons.map(button=>button.dataset.aiDesignRange).join('|')==='auto|tree'&&Boolean(rangeGroup.querySelector('.ai-dashboard-divider'))&&rangeButtons[0].getAttribute('aria-checked')==='true'&&rangeButtons[1].getAttribute('aria-checked')==='false'&&!q('#ai-dashboard').textContent.includes('仅所选节点')&&!q('#ai-dashboard').textContent.includes('整棵电源树')&&!q('#ai-dashboard').textContent.includes('读取全树'),'design-review menu and top datasheet button');}
 {const welcome=q('#chat-messages .assistant-message.ai-welcome');const logo=welcome?.querySelector('.ai-welcome-logo'),tagline=welcome?.querySelector('.ai-welcome-tagline');
  check(Boolean(welcome)&&!welcome.hidden&&logo?.getAttribute('src')==='../images/logo.png'&&tagline?.textContent==='板子设计第一步，先画电源树！'&&!welcome.querySelector('.assistant-message-head, .ai-message-text, .ai-capability-note, .suggestion-list, button')&&welcome.textContent.trim()==='板子设计第一步，先画电源树！'&&q('#chat-input').placeholder==='','welcome page shows only logo and tagline, with no suggestions or input placeholder');}
 const chooseDesignRange=async value=>{if(!q('#ai-dashboard').open)q('#ai-dashboard summary').click();await sleep(40);const button=q(`.ai-design-range-option[data-ai-design-range="${value}"]`);check(Boolean(button),'design range option');button.click();await sleep(40);};
 const send=message=>{q('#chat-input').value=message;q('#chat-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}))};
  send('设计电源树并给出核心器件候选');await wait(()=>q('.ai-flow-proposal-apply-new:not(:disabled)'),'flow');check(chats[0].selectedReasoningPresetId==='medium','aiChat selected reasoning preset');q('.ai-flow-proposal-apply-new').click();
 await wait(()=>q('.ai-module-card select'),'choices');const sel=q('.ai-module-card select');sel.value='1';sel.dispatchEvent(new w.Event('change'));
 const controls=q('.ai-core-actions');check(controls.textContent==='应用到：电源树电源树和原理图重新选型','three core actions');
 const btn=controls.querySelector('[data-ai-schematic-action="cores"]');q('.ai-module-card label input').value='GND';
 const allSelect=[...doc.querySelectorAll('.ai-module-card select')];allSelect[1].value='skip';allSelect[2].value='skip';btn.click();await sleep(300);check(!calls.length,'cancel wrote to host');
 confirmed=true;btn.click();await wait(()=>snapshots.length===1,'commit cores');await sleep(300);check(calls[0].modules[0].parts[0].supplierId==='C2','wrong candidate');
 const node=()=>debug.graph().nodes.find(n=>n.id==='mcu');check(node().binding.primitiveId==='p0'&&node().binding.gndNet==='GND','core association');
 debug.power.select('mcu');q('#ai-dashboard summary').click();await sleep(80);{const menuRect=q('.ai-dashboard-menu').getBoundingClientRect(),summaryRect=q('#ai-dashboard summary').getBoundingClientRect();check(q('#ai-dashboard').open&&menuRect.height>0&&menuRect.bottom<=summaryRect.top+1,`design-review menu opens upward: menu=${JSON.stringify(menuRect)}, trigger=${JSON.stringify(summaryRect)}`);}check(!q('#ai-design-brief')&&q('#ai-design-review')&&q('#ai-design-review').textContent==='设计审查','task brief removed from design-review menu');q('#ai-dashboard summary').click();await sleep(40);check(!q('#ai-dashboard').open,'design-review menu closes');
 send('仅预览：请给出选中节点的补绘方案，不要写入');await wait(()=>q('.ai-module-card button[data-ai-schematic-action="circuit"]:not(:disabled)'),'circuit');
 check(chats[1].context.designScope==='selected'&&!reads,'scope or full snapshot leak');const template=q('.pb-layout-template');check(template.options.length===7&&template.querySelector('[value="protection"]')&&template.querySelector('[value="buckboost"]'),'templates');template.value='mcu';const circuitBtn=()=>q('.ai-module-card button[data-ai-schematic-action="circuit"]'),frameBtn=()=>q('.ai-module-card button[data-ai-schematic-action="frame"]');
 check(Boolean(frameBtn())&&frameBtn().textContent==='手动画框'&&circuitBtn().textContent==='应用修改','circuit card offers default auto apply plus manual frame fallback');
 const previewsBeforeMain=previews.length;circuitBtn().click();
 await wait(()=>checks.length===1&&q('.ai-module-card .pb-check-link'),'auto report');await sleep(300);check(previews.length===previewsBeforeMain&&calls.length===2,'default circuit apply skips pre-frame and writes directly');
 check(calls[1].modules[0].template==='mcu'&&node().binding.circuit.frames[0].primitiveId==='box'&&node().binding.circuit.moduleParts.length===2,'module frame and template');
 check(node().status==='failed'&&node().binding.checkAutoFailed,'net error should set red');q('.ai-module-card .pb-check-link').click();await sleep(100);
 const report=q('#pb-check-dialog');check(report.open&&report.textContent.includes('预期 VCC')&&report.textContent.includes('全图 DRC')&&report.textContent.includes('直连 2 条'),'report detail');
 check(report.querySelectorAll('.pb-check-issue button').length===1,'unrelated issue must not have a location');report.querySelector('.pb-check-issue button').click();await wait(()=>!report.open,'focus');check(locations[0].primitiveIds[0]==='p0','location');
 q('#pb-check-circuit').click();await wait(()=>q('.pb-check-verdict.unknown'),'unavailable report');check(node().status==='failed','unknown must not clear an error');
 q('#pb-recheck').click();await wait(()=>q('.pb-check-verdict.pass'),'manual check');check(node().status==='pending','no automatic green');
 q('#pb-check-ai').click();await sleep(100);check(!report.open&&chats.length===2&&q('#chat-input').value.includes('全图 DRC'),'AI analysis draft');
 check(node().coreComponent==='MCU2'&&node().status==='pending'&&q('[data-node-id="mcu"] .status-badge.pending'),'support treated as core or missing pending badge');
 send('仅预览：补绘选中节点');await wait(()=>chats.length===3,'third request');await sleep(350);check(q('#chat-messages').textContent.includes('不在本次设计范围')&&calls.length===2,'scope guard');
 debug.apply({nodes:[{id:'src',title:'输入',role:'positive',x:20,y:20},{id:'mcu',role:'process',title:'主控',x:180,y:240}],edges:[{from:'src',to:'mcu'}]});
 send('请为整棵电源树做核心选型');await wait(()=>doc.querySelectorAll('.ai-core-actions').length===2,'mixed choices');await sleep(250);
 const latest=()=>[...doc.querySelectorAll('.ai-core-actions')].at(-1).parentElement;
 const mode=(card,name)=>card.querySelector(`[data-ai-schematic-action="${name}"]`);
 const set=(s,v)=>{s.value=v;s.dispatchEvent(new w.Event('change'))};
 const oldCard=latest(),fields=oldCard.querySelectorAll('select');check(fields[1].value==='skip','optional positive core defaults to skipped');set(fields[1],'0');set(fields[0],'custom');set(fields[2],'reselect');
 const custom=oldCard.querySelector('.ai-core-custom');check(!custom.hidden,'custom input not visible');
 const savedBefore=snapshots.length;mode(oldCard,'reselect').click();await sleep(200);check(chats.length===4&&snapshots.length===savedBefore,'empty custom should abort batch');
 custom.value='STM32G474';q('#chat-input').value='我的草稿';mode(oldCard,'reselect').click();await wait(()=>chats.length===5,'retry chat');await sleep(400);
 const src=()=>debug.graph().nodes.find(n=>n.id==='src');
 check(searches.includes('STM32G474')&&chats[4].context.coreReselection.length===2&&chats[4].context.coreReselection[0].matches[0].supplierId==='C474','custom search/targeting');
 check(chats[4].messages.at(-1).content.includes('STM32G474')&&q('#chat-input').value==='我的草稿','draft or prompt lost');
 check(src().binding.supplierId==='C4'&&!node().binding.primitiveId&&!src().binding.circuit&&calls.length===2,'accepted selection should only change tree');
 const fresh=latest();check(fresh!==oldCard&&fresh.textContent.includes('STM32G474CBT6')&&!fresh.textContent.includes('WRONG')&&fresh.textContent.includes('NEW-MOS'),'merge accepted/reselected choices');
 mode(fresh,'tree').click();await wait(()=>node().binding.supplierId==='C474','new tree choice');await sleep(250);
 check(src().supplierId==='C4;C6'&&src().binding.name==='INPUT'&&src().binding.coreSelections.length===2&&calls.length===2&&!node().binding.primitiveId&&!node().coreImports,'tree-only binding');
 set(fresh.querySelectorAll('select')[2],'skip');mode(fresh,'cores').click();await wait(()=>calls.length===3&&src().binding.circuit&&node().binding.circuit,'joint apply after tree-only');
 check(calls[2].modules.length===2&&src().binding.circuit.moduleParts.length===1&&src().binding.circuit.moduleParts[0].supplierId==='C4'&&node().binding.primitiveId==='p0','two distinct nodes bound');
 check(src().supplierId==='C4;C6'&&src().binding.coreSelections.length===2&&src().binding.coreSelections.some(p=>p.id==='mos'&&p.name==='NEW-MOS'),'skipped MOS stays on tree');
 // 1.2.2 数据手册面板：简化搜索、默认 Agent 可读、无原理图提示与 PDF 阅读模式
 const dsPageErrors=[];w.addEventListener('error',event=>dsPageErrors.push(String(event.message||event.error)));w.addEventListener('unhandledrejection',event=>dsPageErrors.push(String(event.reason)));
 q('#ai-design-datasheets').click();await wait(()=>q('#pb-datasheet-dialog')?.open,'datasheet dialog opens from top toolbar');
 if(dsPageErrors.length)throw Error('datasheet page errors: '+JSON.stringify(dsPageErrors));
 const dsDlg=q('#pb-datasheet-dialog');if(!(dsDlg&&dsDlg.open))throw Error(`datasheet dialog not open; panel=${typeof w.pbDatasheetPanel} open=${typeof w.pbDatasheetPanel?.open} project=${w.pbContext?.projectId} dialog=${Boolean(dsDlg)} dialogOpen=${dsDlg?.open} toast=${q('#toast')?.textContent} status=${q('#pb-ds-status')?.textContent}`);check(Boolean(dsDlg)&&dsDlg.open,'datasheet dialog opens from top toolbar');
 check(dsDlg.getAttribute('aria-label')==='数据手册'&&dsDlg.querySelector('h2').textContent==='数据手册','datasheet title');
 check(['auto-search','vision-config','vision-dialog','knowledge','analyze','search-btn','search-cancel','text','hits','figure'].every(id=>!q('#pb-ds-'+id)),'manual extraction controls removed');
 check(!dsDlg.textContent.includes('识别参考电路')&&!dsDlg.textContent.includes('自动搜索候选')&&!dsDlg.textContent.includes('知识档案')&&!dsDlg.textContent.includes('视觉模型配置'),'removed feature labels absent');
 check(!q('#pb-ds-agent-enabled')&&!q('#pb-ds-custom-model')&&!q('#pb-ds-custom-supplier')&&!q('#pb-ds-device-custom')&&!q('#pb-ds-revision')&&!q('#pb-ds-import-file')&&!q('#pb-ds-library')&&!q('#pb-ds-url')&&!q('#pb-ds-download')&&!q('#pb-ds-open-url'),'agent toggle, custom inputs, revision/import/library/url controls removed');
 check(q('#pb-ds-search-query')&&q('#pb-ds-search').textContent.trim()==='搜索'&&q('#pb-ds-import-pdf').textContent.trim()==='导入PDF'&&q('.pb-ds-toolbar').contains(q('#pb-ds-search-query'))&&q('.pb-ds-toolbar').contains(q('#pb-ds-search'))&&q('.pb-ds-toolbar').contains(q('#pb-ds-import-pdf'))&&q('.pb-ds-toolbar').children.length===3&&q('#pb-ds-import-pdf').getBoundingClientRect().left>=q('#pb-ds-search').getBoundingClientRect().right&&q('#pb-ds-import-choice').hidden&&q('#pb-ds-local-file').hidden,'datasheet list toolbar has search field, search button and import PDF button to its right');
 check(!dsDlg.textContent.includes('启用只读资料子智能体')&&!dsDlg.textContent.includes('器件型号，如 TPS54302')&&!dsDlg.textContent.includes('粘贴公网 HTTPS'),'global agent toggle and removed input labels absent');
 const dsDevOpts=[...q('#pb-ds-device').options];check(dsDevOpts.some(o=>o.value.includes('STM32G474CBT6'))&&!dsDevOpts.some(o=>o.value==='__custom'),'datasheet device options exclude custom option');
 const dsDev=q('#pb-ds-device');dsDev.value=dsDevOpts.find(o=>o.value.includes('STM32G474CBT6')).value;dsDev.dispatchEvent(new w.Event('change'));await sleep(250);
 check(q('#pb-ds-notice').textContent.includes('还没有保存的数据手册'),'empty datasheet notice');
 if(__PACKAGED__){
  const dsSavedBase=dsSaved.length,dsSearchCalls=dsCalls.filter(call=>call.action==='librarySearch').length;
  q('#pb-ds-search-query').value='无手册';q('#pb-ds-search').click();
  await wait(()=>q('#pb-ds-candidates').textContent.includes('NO-DOC-CHIP 当前无数据手册'),'list search shows no-manual message');
  check(dsSaved.length===dsSavedBase,'no-manual result does not import or authorize');
  q('#pb-ds-search-query').value='8Mhz 晶振';q('#pb-ds-search').click();
  await wait(()=>q('#pb-ds-candidates').children.length===2&&q('#pb-ds-candidates').textContent.includes('NO-DOC-8MHz 当前无数据手册')&&[...q('#pb-ds-candidates').querySelectorAll('button')].some(b=>b.textContent.includes('8MHz 晶振')),'fuzzy list search lists no-manual and importable results');
  check(dsSaved.length===dsSavedBase,'fuzzy browsing does not auto-import');
  q('#pb-ds-search-query').value='C115962';q('#pb-ds-search').click();
  await wait(()=>dsSaved.length===dsSavedBase+1&&dsSaved.at(-1).supplierId==='C115962','C-number search imports LCSC manual');
  const dsImported=dsSaved.at(-1);check(dsImported.model==='LM74700QDBVTQ1'&&dsImported.allowAi===true&&dsImported.pageCount===2&&dsImported.url==='https://example.org/tps.pdf','C115962 import is Agent-readable and parsed 2 pages');
  await wait(()=>!q('#pb-ds-doc-view').hidden,'auto doc view after C-number import');
  check([...q('#pb-ds-device').options].some(o=>o.selected&&o.textContent.includes('LM74700QDBVTQ1')&&o.textContent.includes('C115962')),'searched device becomes the active device');
  check(q('#pb-ds-doc-meta').textContent.includes('共 2 页')&&q('#pb-ds-doc-meta').textContent.includes('已允许 Agent 读取')&&!q('#pb-ds-ai-ask').disabled,'doc meta shows default Agent-readable state');
  await wait(()=>!q('#pb-ds-doc-pages img[data-page="1"]').hidden,'page render');
  check(q('#pb-ds-doc-pages').querySelectorAll('.pb-ds-doc-page').length===2&&q('.pb-ds').classList.contains('is-doc-view'),`doc viewer builds continuous pages and fills dialog height: pages=${q('#pb-ds-doc-pages').children.length} class=${q('.pb-ds').className} docPages=${q('#pb-ds-page-total').textContent}`);
  check(q('#pb-ds-prev').textContent.includes('上一页')&&q('#pb-ds-next').textContent.includes('下一页'),'page navigation controls remain without extraction buttons');
  const readerEntry=q('#pb-ds-reader-mode'),readerScope=q('.pb-ds-scope'),readerScopeRect=readerScope.getBoundingClientRect(),readerEntryRect=readerEntry.getBoundingClientRect(),allManualsRect=q('#pb-ds-all').getBoundingClientRect(),readerButtonColor=w.getComputedStyle(readerEntry).backgroundColor;
  check(readerEntry.closest('.pb-ds-scope')&&readerScope.contains(readerEntry)&&!readerEntry.disabled&&readerEntry.classList.contains('primary-button')&&readerEntryRect.left>allManualsRect.right&&Math.abs(readerScopeRect.right-readerEntryRect.right)<1&&readerButtonColor===w.getComputedStyle(q('#pb-ds-ai-ask')).backgroundColor,`PDF reader mode button sits at right of the manuals row in primary theme color: scope=${JSON.stringify(readerScopeRect)} button=${JSON.stringify(readerEntryRect)} color=${readerButtonColor}`);
  const mainPageRect=q('#pb-ds-doc-pages img[data-page="1"]').getBoundingClientRect(),mainPagesRect=q('#pb-ds-doc-pages').getBoundingClientRect(),mainViewerRect=q('.pb-ds-viewer').getBoundingClientRect(),docScroll=q('#pb-ds-doc-scroll');
  check(Math.abs(mainPageRect.width-mainPagesRect.width)<2&&Math.abs((mainPageRect.left+mainPageRect.right)/2-(mainPagesRect.left+mainPagesRect.right)/2)<2&&mainPagesRect.width<=docScroll.clientWidth+1&&docScroll.clientHeight>300,`PDF viewer fills the scroll content width, is centered and gives the PDF a large scrolling area: page=${JSON.stringify(mainPageRect)} pages=${JSON.stringify(mainPagesRect)} viewer=${JSON.stringify(mainViewerRect)} scrollHeight=${docScroll.clientHeight}`);
  docScroll.scrollTop=docScroll.scrollHeight;docScroll.dispatchEvent(new w.Event('scroll'));await wait(()=>q('#pb-ds-page-input').value==='2'&&!q('#pb-ds-doc-pages img[data-page="2"]').hidden,'scrolling doc viewer reaches and renders page 2 without clicking next');
  const docZoomImg=q('#pb-ds-doc-pages img[data-page="2"]'),docZoomBeforeRect=docZoomImg.getBoundingClientRect(),docScrollRect=docScroll.getBoundingClientRect(),docZoomX=Math.min(docScrollRect.right-12,Math.max(docScrollRect.left+12,docZoomBeforeRect.left+docZoomBeforeRect.width*0.72)),docZoomY=Math.min(docScrollRect.bottom-12,Math.max(docScrollRect.top+12,docZoomBeforeRect.top+60)),docZoomBefore=docZoomBeforeRect.width,docRatioX=(docZoomX-docZoomBeforeRect.left)/docZoomBefore,docRatioY=(docZoomY-docZoomBeforeRect.top)/docZoomBeforeRect.height;
  const docWheelCanceled=!docScroll.dispatchEvent(new w.WheelEvent('wheel',{deltaY:-100,ctrlKey:true,clientX:docZoomX,clientY:docZoomY,bubbles:true,cancelable:true}));await sleep(80);
  const docZoomAfterRect=docZoomImg.getBoundingClientRect(),docZoomAfter=docZoomAfterRect.width,docAfterRatioX=(docZoomX-docZoomAfterRect.left)/docZoomAfter,docAfterRatioY=(docZoomY-docZoomAfterRect.top)/docZoomAfterRect.height;
  check(docWheelCanceled&&parseFloat(q('#pb-ds-doc-pages').style.getPropertyValue('--pb-doc-zoom'))>1&&docZoomAfter>docZoomBefore+2&&Math.abs(docAfterRatioX-docRatioX)<0.02&&Math.abs(docAfterRatioY-docRatioY)<0.02,`Ctrl+wheel zooms doc viewer around the mouse pointer: width ${docZoomBefore}->${docZoomAfter}, x ${docRatioX}->${docAfterRatioX}, y ${docRatioY}->${docAfterRatioY}, zoom=${q('#pb-ds-doc-pages').style.getPropertyValue('--pb-doc-zoom')}`);
  check(q('#pb-ds-doc-zoom').textContent.includes('缩放'),'doc viewer shows zoom feedback');
  {docScroll.scrollLeft=0;docScroll.scrollTop=0;docScroll.dispatchEvent(new w.Event('scroll'));
   const docPan=(type,x,y,buttons)=>docScroll.dispatchEvent(new w.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:41,pointerType:'mouse',button:type==='pointerdown'?2:0,buttons,clientX:x,clientY:y}));
   const docPanDown=docPan('pointerdown',docZoomX,docZoomY,2);docPan('pointermove',docZoomX-70,docZoomY-55,2);docPan('pointerup',docZoomX-70,docZoomY-55,0);await sleep(40);
   check(docPanDown===false&&docScroll.scrollLeft>=60&&docScroll.scrollTop>=45&&docScroll.classList.contains('is-pan-ready')&&!docScroll.classList.contains('is-panning'),`right-drag pans zoomed doc view: ${docScroll.scrollLeft}/${docScroll.scrollTop}`);
   const docContext=new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true});check(docScroll.dispatchEvent(docContext)===false,'zoomed doc view suppresses context menu during right-drag');}
  docScroll.dispatchEvent(new w.WheelEvent('wheel',{deltaY:100,ctrlKey:true,clientX:docZoomX,clientY:docZoomY,bubbles:true,cancelable:true}));await sleep(60);q('#pb-ds-page-input').value='1';q('#pb-ds-page-input').dispatchEvent(new w.Event('change'));await wait(()=>q('#pb-ds-page-input').value==='1'&&!q('#pb-ds-doc-pages img[data-page="1"]').hidden,'doc viewer resets to first page');
  const readerImported=dsImported;
  const readerLocalDoc=dsStore({projectId:'p',model:'AMS1117',supplierId:'C111',id:'reader-local',title:'AMS1117.pdf',updatedAt:'2099-02-01T00:00:00.000Z',base64:LOCAL_PDF_B64,pages:['AMS1117 Typical','AMS1117 Pin'],allowAi:false});
  const readerForeignDoc=dsStore({projectId:'p-foreign',model:'FOREIGN-CHIP',supplierId:'C888',id:'reader-foreign',title:'Foreign reader.pdf',updatedAt:'2099-03-01T00:00:00.000Z',base64:FOREIGN_PDF_B64,pages:['FOREIGN READER','FOREIGN READER 2'],allowAi:false});
  q('#pb-ds-back').click();await wait(()=>!q('#pb-ds-list-view').hidden&&q('#pb-ds-doc-view').hidden,'back to datasheet list before reader mode');
  check(!q('#pb-ds-reader-mode').disabled&&q('#pb-ds-reader-mode').closest('.pb-ds-scope')&&!q('#pb-ds-list-view').hidden,'reader mode button stays enabled from list view');
  const firstCard=q('#pb-ds-docs .pb-ds-card');check(Boolean(firstCard)&&firstCard.title.includes('单击查看')&&firstCard.title.includes('双击'),'manual card advertises single-click view and double-click reader gestures');
  firstCard.querySelector('b').dispatchEvent(new w.MouseEvent('click',{bubbles:true,detail:1}));
  await wait(()=>!q('#pb-ds-doc-view').hidden&&q('#pb-ds-doc-title').textContent.includes('tps-download.pdf'),'single click on manual card opens viewer');
  q('#pb-ds-back').click();await wait(()=>!q('#pb-ds-list-view').hidden,'back after single click card');
  const dblCard=q('#pb-ds-docs .pb-ds-card'),dblTitle=dblCard.querySelector('b');
  dblTitle.dispatchEvent(new w.MouseEvent('click',{bubbles:true,detail:1}));
  await sleep(350);
  check(!q('#pb-ds-list-view').hidden&&q('#pb-ds-doc-view').hidden,'double-click first press still waits inside the 500ms window');
  dblTitle.dispatchEvent(new w.MouseEvent('click',{bubbles:true,detail:2}));
  dblTitle.dispatchEvent(new w.MouseEvent('dblclick',{bubbles:true}));
  await wait(()=>dsDlg.classList.contains('is-reading')&&w.innerWidth===600&&w.innerHeight===425,'double click on manual card enters PDF reading mode');
  await wait(()=>q('#pb-ds-reader-select').options.length===3&&q('#pb-ds-reader-select').options[q('#pb-ds-reader-select').selectedIndex]?.textContent.includes('LM74700QDBVTQ1'),'double click reader opens the clicked manual');
  const dblRestoreBefore=readerRestoreCount;q('#pb-ds-reader-expand').click();
  await wait(()=>!dsDlg.open&&w.innerWidth===1420&&w.innerHeight===920&&readerRestoreCount===dblRestoreBefore+1,'expand after double-click reader closes datasheet and restores editor');
  check(!dsDlg.open,'double-click reader expand returns directly to flowchart editor');
  w.pbDatasheetPanel.openSource({model:'LM74700QDBVTQ1',supplierId:'C115962'});await wait(()=>w.pbDatasheetPanel.isOpen()&&q('#pb-ds-docs .pb-ds-card'),'reopen datasheet for slow double click');
  {const slowCard=q('#pb-ds-docs .pb-ds-card'),slowTitle=slowCard.querySelector('b'),slowRect=slowTitle.getBoundingClientRect(),slowX=slowRect.left+Math.min(12,slowRect.width/2),slowY=slowRect.top+slowRect.height/2;
   const slowClick=(target,detail)=>target.dispatchEvent(new w.MouseEvent('click',{bubbles:true,detail,clientX:slowX,clientY:slowY}));
   slowClick(slowTitle,1);await wait(()=>!q('#pb-ds-doc-view').hidden,'slow double-click first click opens viewer');
   slowClick(q('#pb-ds-doc-view'),2);await wait(()=>dsDlg.classList.contains('is-reading')&&w.innerWidth===600&&w.innerHeight===425,'slow second click on viewer enters PDF reading mode');
   await wait(()=>q('#pb-ds-reader-select').options.length===3&&q('#pb-ds-reader-select').options[q('#pb-ds-reader-select').selectedIndex]?.textContent.includes('LM74700QDBVTQ1'),'slow double-click reader opens the clicked manual');
   q('#pb-ds-reader-expand').click();await wait(()=>!dsDlg.open&&w.innerWidth===1420&&w.innerHeight===920,'expand after slow double-click closes datasheet and restores editor');
   res.slowDoubleClick='second click landing on the opened viewer within the 900ms double-click window still enters PDF reading mode; expand returns directly to flowchart editor';}
  w.pbDatasheetPanel.openSource({model:'LM74700QDBVTQ1',supplierId:'C115962'});await wait(()=>w.pbDatasheetPanel.isOpen()&&!q('#pb-ds-list-view').hidden&&q('#pb-ds-docs .pb-ds-card'),'reopen datasheet list after slow double-click reader');
  const readerCallsBefore=readerWindowCalls.length;
  q('#pb-ds-reader-mode').click();await wait(()=>dsDlg.classList.contains('is-reading')&&w.innerWidth===600&&w.innerHeight===425,'reader window 600x425');
  check(readerWindowCalls.length===readerCallsBefore+1,'reader mode requests 600x425 window');
  await wait(()=>q('#pb-ds-reader-select').options.length===3&&q('#pb-ds-reader-page-indicator').textContent.includes('共 2 页'),'reader docs loaded');
  const readerSelect=q('#pb-ds-reader-select'),readerOpts=[...readerSelect.options],currentReaderCount=dsList().filter(meta=>meta.projectId==='p').length;
  check(readerOpts.slice(0,currentReaderCount).every(o=>o.dataset.currentProject==='true'&&o.className.includes('is-current-project'))&&readerOpts.slice(currentReaderCount).every(o=>!o.dataset.currentProject&&!o.className.includes('is-current-project'))&&readerOpts.slice(currentReaderCount).some(o=>o.textContent.includes('FOREIGN-CHIP')),'current project manuals first with current-project marker, other project after');
  const readerRect=dsDlg.getBoundingClientRect();check(Math.abs(readerRect.width-w.innerWidth)<2&&Math.abs(readerRect.height-w.innerHeight)<2,'reader fills the 600x425 window');
  check(['reader-select','reader-search','reader-page-indicator','reader-expand'].every(id=>Boolean(q('#pb-ds-'+id)))&&!q('#pb-ds-reader').hidden,'reader top bar controls present');
  check(q('#pb-ds-reader-expand').classList.contains('primary-button')&&w.getComputedStyle(q('#pb-ds-reader-expand')).backgroundColor===readerButtonColor,`reader expand uses the same yellow/coral primary theme color: ${w.getComputedStyle(q('#pb-ds-reader-expand')).backgroundColor} vs ${readerButtonColor}`);
  await wait(()=>q('#pb-ds-reader-pages img[data-page="1"]:not([hidden])'),'reader page rendered');
  check(q('#pb-ds-reader-search').textContent.trim()==='⌕','reader store search icon uses the compact glyph');
  const zoomImg=q('#pb-ds-reader-pages img[data-page="1"]'),zoomBeforeRect=zoomImg.getBoundingClientRect(),readerScrollBefore=q('#pb-ds-reader-scroll').getBoundingClientRect();
  const zoomX=Math.min(readerScrollBefore.right-12,Math.max(readerScrollBefore.left+12,zoomBeforeRect.left+zoomBeforeRect.width*0.72)),zoomY=Math.min(readerScrollBefore.bottom-12,Math.max(readerScrollBefore.top+12,zoomBeforeRect.top+60));
  const zoomRatioX=(zoomX-zoomBeforeRect.left)/zoomBeforeRect.width,zoomRatioY=(zoomY-zoomBeforeRect.top)/zoomBeforeRect.height,zoomBefore=zoomBeforeRect.width;
  const readerBackdrop=w.getComputedStyle(q('#pb-ds-reader-scroll')).backgroundColor,readerPageBackground=w.getComputedStyle(q('#pb-ds-reader-pages .pb-ds-reader-page')).backgroundColor;
  check(readerBackdrop===readerPageBackground&&readerBackdrop!=='rgb(255, 255, 255)'&&readerBackdrop!=='rgba(0, 0, 0, 0)',`reader zoom backdrop follows the current theme: ${readerBackdrop} / ${readerPageBackground}`);
  const zoomNotCanceled=q('#pb-ds-reader-scroll').dispatchEvent(new w.WheelEvent('wheel',{deltaY:-100,ctrlKey:true,clientX:zoomX,clientY:zoomY,bubbles:true,cancelable:true}));await sleep(80);
  const zoomAfterRect=zoomImg.getBoundingClientRect(),zoomAfter=zoomAfterRect.width,afterRatioX=(zoomX-zoomAfterRect.left)/zoomAfterRect.width,afterRatioY=(zoomY-zoomAfterRect.top)/zoomAfterRect.height;
  check(zoomNotCanceled===false&&parseFloat(q('#pb-ds-reader-pages').style.getPropertyValue('--pb-reader-zoom'))>1&&zoomAfter>zoomBefore+2&&Math.abs(afterRatioX-zoomRatioX)<0.02&&Math.abs(afterRatioY-zoomRatioY)<0.02,`Ctrl+wheel should zoom around the mouse point: width ${zoomBefore}->${zoomAfter}, x ${zoomRatioX}->${afterRatioX}, y ${zoomRatioY}->${afterRatioY}, zoom=${q('#pb-ds-reader-pages').style.getPropertyValue('--pb-reader-zoom')}`);
  {const panScroll=q('#pb-ds-reader-scroll');panScroll.scrollLeft=0;panScroll.scrollTop=0;panScroll.dispatchEvent(new w.Event('scroll'));
   const panEvent=(type,x,y,buttons)=>panScroll.dispatchEvent(new w.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:42,pointerType:'mouse',button:type==='pointerdown'?2:0,buttons,clientX:x,clientY:y}));
   const panDown=panEvent('pointerdown',zoomX,zoomY,2);panEvent('pointermove',zoomX-70,zoomY-55,2);panEvent('pointerup',zoomX-70,zoomY-55,0);await sleep(40);
   check(panDown===false&&panScroll.scrollLeft>=50&&panScroll.scrollTop>=45&&panScroll.classList.contains('is-pan-ready')&&!panScroll.classList.contains('is-panning'),`right-drag pans zoomed reader window: ${panScroll.scrollLeft}/${panScroll.scrollTop}`);
   const panContext=new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true});check(panScroll.dispatchEvent(panContext)===false,'zoomed reader suppresses context menu during right-drag');}
  q('#pb-ds-reader-scroll').dispatchEvent(new w.WheelEvent('wheel',{deltaY:100,ctrlKey:true,clientX:zoomX,clientY:zoomY,bubbles:true,cancelable:true}));await sleep(40);
  check(Math.abs(parseFloat(q('#pb-ds-reader-pages').style.getPropertyValue('--pb-reader-zoom'))-1)<0.01,'Ctrl+wheel zoom out returns to fit width');
  const readerScroll=q('#pb-ds-reader-scroll');readerScroll.scrollTop=readerScroll.scrollHeight;readerScroll.dispatchEvent(new w.Event('scroll'));
  await wait(()=>q('#pb-ds-reader-page-indicator').textContent.includes('第 2 页'),'reader scroll updates page indicator');
  await wait(()=>q('#pb-ds-reader-pages img[data-page="2"]:not([hidden])'),'reader page2 rendered');
  readerScroll.scrollTop=0;readerScroll.dispatchEvent(new w.Event('scroll'));await wait(()=>q('#pb-ds-reader-page-indicator').textContent.includes('第 1 页'),'reader scroll back');
  const foreignIndex=readerOpts.findIndex(o=>o.textContent.includes('FOREIGN-CHIP'));check(foreignIndex>=currentReaderCount,'foreign manual is after current project manuals');
  readerSelect.value=String(foreignIndex);readerSelect.dispatchEvent(new w.Event('change',{bubbles:true}));
  await wait(()=>q('#pb-ds-reader-select').value===String(foreignIndex)&&q('#pb-ds-reader-page-indicator').textContent.includes('共 2 页'),'reader switches to other project manual');await sleep(120);
  q('#pb-ds-reader-search').click();await sleep(30);q('#pb-ds-reader-query').value='C115962';q('#pb-ds-reader-query').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  await wait(()=>dsSaved.filter(meta=>meta.supplierId==='C115962').length>=2,'reader C-number search auto imports LCSC manual');
  await wait(()=>q('#pb-ds-reader-select').options[q('#pb-ds-reader-select').selectedIndex]?.textContent.includes('LM74700QDBVTQ1'),'reader shows C-number imported manual selected');
  check(q('#pb-ds-reader-status').textContent.includes('已导入并打开'),'reader C-number import status');
  q('#pb-ds-reader-search').click();await sleep(30);q('#pb-ds-reader-query').value='8Mhz 晶振';q('#pb-ds-reader-query').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  await wait(()=>!q('#pb-ds-reader-results').hidden&&q('#pb-ds-reader-results').textContent.includes('NO-DOC-8MHz 当前无数据手册')&&[...q('#pb-ds-reader-results').querySelectorAll('button')].some(b=>b.textContent.includes('8MHz 晶振')),'reader fuzzy search shows no-manual message and importable option');
  const fuzzyButton=[...q('#pb-ds-reader-results').querySelectorAll('button')].find(b=>b.textContent.includes('8MHz 晶振'));fuzzyButton.click();
  await wait(()=>dsSaved.some(meta=>meta.model==='8MHz 晶振'&&meta.supplierId==='C7779'),'reader fuzzy search imports chosen manual');
  await wait(()=>q('#pb-ds-reader-select').options[q('#pb-ds-reader-select').selectedIndex]?.textContent.includes('8MHz 晶振'),'reader shows fuzzy-imported manual selected');
  check(q('#pb-ds-reader-status').textContent.includes('已导入并打开'),'reader fuzzy import status');
  const readerFailSaved=dsSaved.length;
  q('#pb-ds-reader-search').click();await sleep(30);q('#pb-ds-reader-query').value='C115963';q('#pb-ds-reader-query').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  await wait(()=>!q('#pb-ds-reader-results').hidden&&q('#pb-ds-reader-results').textContent.includes('X50328MSB2GI · C115963 · 下载失败')&&q('#pb-ds-reader-results').textContent.includes('https://item.szlcsc.com/datasheet/X50328MSB2GI/117214.html')&&[...q('#pb-ds-reader-results').querySelectorAll('button')].some(b=>b.textContent==='本地导入 PDF'),'reader download failure exposes browser address and local import fallback');
  check(dsSaved.length===readerFailSaved&&q('#pb-ds-reader-results').textContent.includes('https://www.lcsc.com/product-detail/C115963.html')&&q('#pb-ds-reader-status').textContent.includes('导入失败'),'reader fallback adds LCSC product URL and keeps reader state');
  check(dsCalls.filter(call=>call.action==='librarySearch').length>=dsSearchCalls+5,'both list and reader use LCSC librarySearch');
  const readerRestoreBefore=readerRestoreCount;q('#pb-ds-reader-expand').click();
  await wait(()=>!dsDlg.classList.contains('is-reading')&&w.innerWidth===1420&&w.innerHeight===920,'expand restores editor window');
  check(readerRestoreCount===readerRestoreBefore+1&&q('#pb-ds-reader').hidden&&!q('#pb-ds-list-view').hidden&&q('#pb-ds-doc-view').hidden,'reader closes and restores the original datasheet list view');
  check(readerRect.width===600&&readerRect.height===425,'reader mode used 600x425 content window');
  const dsFallbackSaved=dsSaved.length,dsManualBefore=dsOpenManuals.length;
  q('#pb-ds-search-query').value='C115963';q('#pb-ds-search').click();
  await wait(()=>q('#pb-ds-candidates').textContent.includes('X50328MSB2GI · C115963 · 下载失败')&&q('#pb-ds-candidates').textContent.includes('https://item.szlcsc.com/datasheet/X50328MSB2GI/117214.html')&&q('#pb-ds-candidates').textContent.includes('https://www.lcsc.com/product-detail/C115963.html')&&[...q('#pb-ds-candidates').querySelectorAll('button')].some(b=>b.textContent==='本地导入 PDF'),'list download failure exposes browser addresses and local import');
  check(dsSaved.length===dsFallbackSaved,'failed download does not save a partial manual');
  [...q('#pb-ds-candidates').querySelectorAll('button')].find(b=>b.textContent==='打开浏览器页面').click();
  await wait(()=>dsOpenManuals.length===dsManualBefore+1&&dsOpenManuals.at(-1)==='https://item.szlcsc.com/datasheet/X50328MSB2GI/117214.html','fallback opens browser datasheet page');
  [...q('#pb-ds-candidates').querySelectorAll('button')].find(b=>b.textContent==='本地导入 PDF').click();await sleep(30);
  const localPdfBytes=Uint8Array.from(w.atob(PDF_B64),c=>c.charCodeAt(0)),localTransfer=new w.DataTransfer();
  localTransfer.items.add(new w.File([localPdfBytes],'X50328MSB2GI-local.pdf',{type:'application/pdf'}));
  q('#pb-ds-local-file').files=localTransfer.files;q('#pb-ds-local-file').dispatchEvent(new w.Event('change',{bubbles:true}));
  await wait(()=>dsSaved.length===dsFallbackSaved+1&&dsSaved.at(-1).supplierId==='C115963','local PDF import after download failure');
  const localSaved=dsSaved.at(-1);check(localSaved.title==='X50328MSB2GI-local.pdf'&&localSaved.allowAi===true&&localSaved.pageCount===2&&localSaved.url==='https://item.szlcsc.com/datasheet/X50328MSB2GI/117214.html','local PDF saved as Agent-readable manual');
  await wait(()=>!q('#pb-ds-doc-view').hidden&&q('#pb-ds-doc-title').textContent==='X50328MSB2GI-local.pdf','local import opens imported manual');
  await wait(()=>!q('#pb-ds-doc-pages img[data-page="1"]').hidden,'local PDF page render');
  check(q('#pb-ds-doc-meta').textContent.includes('已允许 Agent 读取'),'local import keeps default Agent access');
  q('#pb-ds-back').click();await wait(()=>!q('#pb-ds-list-view').hidden,'back for import PDF');
  const importSavedBase=dsSaved.length;
  q('#pb-ds-import-pdf').click();await sleep(40);
  const currentTransfer=new w.DataTransfer();currentTransfer.items.add(new w.File([Uint8Array.from(w.atob(PDF_B64),c=>c.charCodeAt(0))],'current-extra.pdf',{type:'application/pdf'}));
  q('#pb-ds-local-file').files=currentTransfer.files;q('#pb-ds-local-file').dispatchEvent(new w.Event('change',{bubbles:true}));
  await wait(()=>!q('#pb-ds-import-choice').hidden&&q('#pb-ds-import-picked-name').textContent==='current-extra.pdf','import PDF target chooser opens');
  check(q('#pb-ds-import-target-current').checked&&!q('#pb-ds-import-target-current').disabled&&q('#pb-ds-import-current-label').textContent.includes('X50328MSB2GI')&&q('#pb-ds-import-current-label').textContent.includes('C115963')&&q('#pb-ds-import-new-name').disabled===true,'import PDF defaults to the current device');
  q('#pb-ds-import-confirm').click();
  await wait(()=>dsSaved.length===importSavedBase+1&&dsSaved.at(-1).title==='current-extra.pdf'&&dsSaved.at(-1).model==='X50328MSB2GI','import PDF into current device');
  check(dsSaved.at(-1).allowAi===true&&dsSaved.at(-1).supplierId==='C115963','current-device import is Agent-readable and keeps supplier');
  await wait(()=>!q('#pb-ds-doc-view').hidden&&q('#pb-ds-doc-title').textContent==='current-extra.pdf','current-device import opens its PDF');
  q('#pb-ds-back').click();await wait(()=>!q('#pb-ds-list-view').hidden,'back for new-device import');
  const treeNodesBeforeNew=doc.querySelectorAll('svg .flow-node').length;
  q('#pb-ds-import-pdf').click();await sleep(40);
  const newTransfer=new w.DataTransfer();newTransfer.items.add(new w.File([Uint8Array.from(w.atob(PDF_B64),c=>c.charCodeAt(0))],'MYCUSTOM.pdf',{type:'application/pdf'}));
  q('#pb-ds-local-file').files=newTransfer.files;q('#pb-ds-local-file').dispatchEvent(new w.Event('change',{bubbles:true}));
  await wait(()=>!q('#pb-ds-import-choice').hidden&&q('#pb-ds-import-picked-name').textContent==='MYCUSTOM.pdf','import PDF chooser for a new device');
  q('#pb-ds-import-target-new').click();await sleep(20);
  check(q('#pb-ds-import-target-new').checked&&!q('#pb-ds-import-new-name').disabled&&q('#pb-ds-import-new-name').value==='MYCUSTOM','new standalone option enables editable device name');
  q('#pb-ds-import-new-name').value='MY-INDEPENDENT';q('#pb-ds-import-confirm').click();
  await wait(()=>dsSaved.some(meta=>meta.model==='MY-INDEPENDENT'&&meta.supplierId===''&&meta.title==='MYCUSTOM.pdf'),'new standalone device PDF saved');
  check(dsSaved.at(-1).allowAi===true&&dsSaved.at(-1).pageCount===2,'new standalone PDF is Agent-readable');
  await wait(()=>!q('#pb-ds-doc-view').hidden&&q('#pb-ds-doc-title').textContent==='MYCUSTOM.pdf'&&[...q('#pb-ds-device').options].some(o=>o.selected&&o.textContent.includes('MY-INDEPENDENT')),'new standalone device is selected and its PDF opens');
  check(doc.querySelectorAll('svg .flow-node').length===treeNodesBeforeNew,'new standalone device does not alter power-tree nodes');
  const storedStandalone=JSON.parse(w.localStorage.getItem('powerBudget.standaloneDatasheetDevices')||'{}');
  check(Object.values(storedStandalone).some(list=>Array.isArray(list)&&list.some(device=>device.model==='MY-INDEPENDENT')),'standalone device persisted for Agent context');
  q('#pb-ds-close').click();await wait(()=>!dsDlg.open,'close datasheet after standalone import');
  q('#ai-design-datasheets').click();await wait(()=>q('#pb-datasheet-dialog')?.open&&[...q('#pb-ds-device').options].some(o=>o.textContent.includes('独立器件')&&o.textContent.includes('MY-INDEPENDENT')),'standalone device is restored after reopening datasheet panel');
  check([...q('#pb-ds-device').options].some(o=>o.textContent.includes('独立器件')&&o.textContent.includes('MY-INDEPENDENT')),'standalone device is restored after reopening datasheet panel');
  res.datasheet='simplified LCSC search plus importPDF; import into current device or named standalone device; standalone persisted for Agent context; default Agent-readable imports; C-number exact and fuzzy search; no-manual message in list and reader; PDF reading mode; download failure exposes browser URLs and local PDF import fallback';
  res.realPdf='LCSC search C115962 + fuzzy 8MHz crystal, no-manual messages, mapped import, PDF reading mode 600x425, selector ordering, anchored zoom, theme backdrop, store search auto-import, expand restore, download-failure browser URL and local import, import PDF current vs new standalone device';
  q('#pb-ds-close').click();await wait(()=>!dsDlg.open,'close datasheet dialog');
  {const topButton=q('#ai-design-datasheets'),topRect=topButton.getBoundingClientRect(),topX=topRect.left+topRect.width/2,topY=topRect.top+topRect.height/2;
   const topClick=(target,detail)=>target.dispatchEvent(new w.MouseEvent('click',{bubbles:true,detail,clientX:topX,clientY:topY}));
   topClick(topButton,1);await sleep(80);check(!w.pbDatasheetPanel.isOpen(),'top datasheet first click waits inside the double-click window');
   topClick(topButton,2);await wait(()=>w.pbDatasheetPanel.isOpen()&&dsDlg.classList.contains('is-reading')&&w.innerWidth===600&&w.innerHeight===425,'top datasheet double click opens PDF reading mode directly');await wait(()=>q('#pb-ds-reader-select').options.length>0&&!q('#pb-ds-reader').hidden,'top datasheet double click loads a reader manual');
   q('#pb-ds-reader-expand').click();await wait(()=>!w.pbDatasheetPanel.isOpen()&&w.innerWidth===1420&&w.innerHeight===920,'expand after top datasheet double click closes datasheet');
   topClick(topButton,1);await wait(()=>w.pbDatasheetPanel.isOpen(),'top datasheet first click opens viewer');
   topClick(dsDlg,2);await wait(()=>dsDlg.classList.contains('is-reading')&&w.innerWidth===600&&w.innerHeight===425,'slow second click on opened datasheet view enters PDF reading mode');
   await wait(()=>q('#pb-ds-reader-select').options.length>0&&!q('#pb-ds-reader').hidden,'slow top datasheet double click loads a reader manual');
   q('#pb-ds-reader-expand').click();await wait(()=>!w.pbDatasheetPanel.isOpen()&&w.innerWidth===1420&&w.innerHeight===920,'expand after slow top datasheet double click closes datasheet');
   res.topDatasheetDoubleClick='top toolbar datasheet button: first click opens list after delay; quick double click enters PDF reading mode directly; a second click landing on the opened viewer within 900ms also enters it';}
  q('#ai-design-datasheets').click();await wait(()=>w.pbDatasheetPanel.isOpen(),'reopen datasheet for all-saved view');
  q('#pb-ds-all').click();await wait(()=>q('#pb-ds-all').textContent.trim()==='返回当前器件'&&q('#pb-ds-scope-note').textContent.includes('可查看或删除')&&q('#pb-ds-docs .pb-ds-card'),'all saved view shows cards');
  {const allCards=[...q('#pb-ds-docs').querySelectorAll('.pb-ds-card')],savedCard=allCards.find(card=>card.querySelector('.pb-ds-card-head b')?.textContent.includes('LM74700QDBVTQ1'));
   check(Boolean(savedCard),'saved LM74700 card present in all-saved view');
   const savedHead=savedCard.querySelector('.pb-ds-card-head').textContent,expectedFile=dsSaved.find(meta=>meta.model==='LM74700QDBVTQ1'&&meta.supplierId==='C115962')?.title;
   check(savedHead.includes('LM74700QDBVTQ1')&&savedHead.includes('C115962')&&savedHead.includes('Power-Budget-Management')&&!savedHead.includes(expectedFile)&&!savedHead.includes('5207232bdeba4f1bb6067a1dc25ccb95')&&savedCard.querySelector('.pb-ds-card-file')?.textContent===expectedFile,`all-saved card header shows device id and human project name; filename moves to the small file line: ${savedHead} / ${savedCard.querySelector('.pb-ds-card-file')?.textContent}`);
   const savedButtons=[...savedCard.querySelectorAll('.pb-ds-card-actions button')].map(button=>button.textContent);
   check(savedButtons.includes('查看')&&savedButtons.includes('删除'),'all-saved cards expose view and delete buttons');
   const docsBeforeDelete=dsDocs.size;savedCard.querySelector('.danger-button').click();
   await wait(()=>dsDocs.size===docsBeforeDelete-1&&!q('#pb-ds-docs').contains(savedCard),'delete saved manual from all-saved view');
   check(q('#pb-ds-scope-note').textContent.includes(`${allCards.length-1} 本`)&&q('#pb-ds-docs').querySelectorAll('.pb-ds-card').length===allCards.length-1,'all-saved count and cards update after delete');
   res.allSaved='all-saved cards show device · ID · human project name in the header, move the manual filename to the third small line, and support delete with exact-owner identity';}
  q('#pb-ds-all').click();await wait(()=>q('#pb-ds-all').textContent.trim()==='查看全部手册','return to current device from all-saved view');
  q('#pb-ds-close').click();await wait(()=>!dsDlg.open,'close datasheet dialog after all-saved view test');
 }
 else{q('#pb-ds-close').click();await wait(()=>!dsDlg.open,'close source datasheet dialog');}
 debug.apply({nodes:[{id:'bat2s',title:'电池正极',role:'positive',x:20,y:50},
  {id:'infilt',title:'输入保护',role:'process',x:180,y:180,binding:{gndNet:'PGND'}},
  {id:'neg',title:'电池负极',role:'negative',x:20,y:320}],edges:[{from:'bat2s',to:'infilt'}]});
 const clickNode=(id,shiftKey=false)=>q(`svg .flow-node[data-node-id="${id}"]`).dispatchEvent(new w.MouseEvent('click',{bubbles:true,shiftKey}));
 const selected=()=>Array.from(doc.querySelectorAll('svg .flow-node.selected')).map(n=>n.dataset.nodeId).sort().join(',');
 clickNode('infilt');clickNode('neg',true);check(selected()==='infilt,neg','canvas Shift add');
 q('.tree-item[data-node-id="bat2s"]').dispatchEvent(new w.MouseEvent('click',{bubbles:true,shiftKey:true}));
 check(selected()==='bat2s,infilt,neg','tree Shift add');clickNode('bat2s',true);check(selected()==='infilt,neg','canvas Shift remove');
 check(q('#ai-design-scope').textContent==='已选2个'&&q('.ai-design-range-option[data-ai-design-range="auto"]').getAttribute('aria-checked')==='true','follow-selection range follows selected nodes');
 let prior=chats.length;replies.push(['schematic-action',{action:'ports',nodeId:'infilt',returnNet:'BAT_NEG'}]);send('核对所选节点的独立回流');
 await wait(()=>chats.length===prior+1&&[...doc.querySelectorAll('.ai-module-card button')].some(b=>b.textContent==='核对端口'),'ports card');
 const scoped=chats.at(-1).context;
 check(scoped.designScope==='selected'&&scoped.selectedNodeIds.includes('neg')&&!scoped.selectedNodeIds.includes('bat2s')&&scoped.flowchart.nodes.some(n=>n.id==='bat2s'&&!n.binding?.primitiveId),'unselected and unbound read');
 clickNode('infilt');q('#pb-edit-ports').click();
 const form=q('#pb-node-dialog');check(form.open,'native port form');q('#pb-port-returnNet').value='BAT_NEG';q('#pb-node-apply').click();
 await wait(()=>q('#pb-node-message').textContent.includes('同时补充'), 'neighbor preview');
 check(!debug.graph().nodes.find(n=>n.id==='infilt').binding.returnNet,'preview only');q('#pb-node-apply').click();
 await wait(()=>!form.open,'port commit');
 const byId=id=>debug.graph().nodes.find(n=>n.id===id);
 check(byId('infilt').binding.returnNet==='BAT_NEG'&&byId('bat2s').binding.gndNet==='BAT_NEG'&&byId('infilt').binding.gndNet==='PGND'&&calls.length===3,'separate return with no schematic writes');
 clickNode('bat2s');q('#pb-edit-ports').click();
 q('#pb-port-pairedNegativeId').value='neg';q('#pb-port-pairedNegativeId').dispatchEvent(new w.Event('change',{bubbles:true}));
 q('#pb-port-pinOut').value='1';q('#pb-port-pinGnd').value='2';q('#pb-node-apply').click();
 await wait(()=>q('#pb-node-apply').textContent==='确认写回电源树','pair preview');q('#pb-node-apply').click();await wait(()=>!form.open,'pair saved');
 clickNode('neg');check(byId('bat2s').binding.pairedNegativeId==='neg'&&q('#node-core-component').disabled&&q('#node-binding-status').textContent.includes('共用')&&!byId('neg').binding.primitiveId,'negative reference, no duplicate part');
 clickNode('infilt');q('#node-core-component').value='CAP2';q('#node-core-component').dispatchEvent(new w.Event('input'));
 q('#node-supplier-id').value='C2';q('#node-supplier-id').dispatchEvent(new w.Event('input'));
 selectionIds=['old'];q('#pb-bind-circuit').click();await wait(()=>collapsedCount===1,'binding collapse');
 await sleep(750);check(!byId('infilt').binding.circuit,'old selection must not bind automatically');
 selectionIds=['r1','p2'];await wait(()=>restoredCount===1&&byId('infilt').binding.circuit?.selectedDevices?.length===2,'stable selection binding');
 check(q('#pb-all-devices').textContent.includes('CAP2')&&q('#pb-all-devices').textContent.includes('RES'),'all devices inventory');
 check(q('#pb-all-suppliers').firstElementChild.textContent==='C2'&&q('#pb-all-suppliers').firstElementChild.tagName==='STRONG'&&q('#pb-all-suppliers').lastElementChild.textContent==='C3','core code bold first');
 q('#pb-bind-circuit').click();await wait(()=>collapsedCount===2,'rebind collapse');selectionPage='other';await wait(()=>restoredCount===2,'page switch cancels');
 check(byId('infilt').binding.circuit.primitiveIds.join(',')==='r1,p2','existing association preserved');
 // 校验报错后提供“遇到问题，是否再次询问？”，由 Agent 根据报错自我修复（不把技术选择交回用户）
 planValidationError='信号接口 mcu → main_buckboost 缺少具体线网或两端命名不一致（要求 kind:"signal"、名称严格为 MCU_BUCKBOOST_<线名>；mcu 未给出匹配的 signal 网；main_buckboost 未给出匹配的 signal 网）';
 const errorPlan={nodeId:'infilt',template:'mcu',parts:[{id:'core',role:'primary',name:'CAP2',supplierId:'C2'}],nets:[{name:'PGND',kind:'ground',pins:['core.2']},{name:'BAT_NEG',kind:'return',pins:['core.1']}]};
 replies.push(['schematic-action',{format:'power-budget-schematic-action',version:1,action:'circuit',modules:[errorPlan]}]);
 const chatsBeforeError=chats.length,callsBeforeError=calls.length;
 send('仅预览：补绘选中节点');await wait(()=>chats.length===chatsBeforeError+1,'error plan request');await sleep(350);
 const errCard=[...doc.querySelectorAll('.ai-module-card')].at(-1);
 const errApply=errCard?.querySelector('button[data-ai-schematic-action="circuit"]');check(Boolean(errApply),'error plan card');
 errApply.click();await wait(()=>errCard.querySelector('.ai-error-followup'),'error followup');
 check(errCard.textContent.includes('遇到问题，是否再次询问？')&&errCard.textContent.includes('再次询问 Agent')&&calls.length===callsBeforeError,'error should offer ask-agent without writes: '+JSON.stringify({calls:calls.length,before:callsBeforeError,text:errCard.textContent.slice(-400)}));
 replies.push(['schematic-action',{format:'power-budget-schematic-action',version:1,action:'circuit',modules:[errorPlan]}]);
 errCard.querySelector('.ai-error-followup-ask').click();
 await wait(()=>chats.length===chatsBeforeError+2,'ask agent retry');await sleep(300);
 const retryText=String(chats.at(-1).messages?.at(-1)?.content||'');
 check(retryText.includes('信号接口 mcu → main_buckboost')&&retryText.includes('不要把怎么修复交给我来决定')&&retryText.includes('netPrefix')&&retryText.includes('kind:"signal"')&&Boolean(errCard.querySelector('.ai-error-followup-ask')?.disabled),'error should be forwarded for Agent self-fix: '+retryText.slice(0,240));
 planValidationError='';
 // Agent 返回新卡后先预画框，再点取消：应移除刚画的框与标注，恢复原绑定，且不写入电路。
 const retryCard=[...doc.querySelectorAll('.ai-module-card')].at(-1);
 const retryBtn=retryCard.querySelector('button[data-ai-schematic-action="circuit"]'),retryFrameBtn=retryCard.querySelector('button[data-ai-schematic-action="frame"]');
 check(Boolean(retryBtn)&&Boolean(retryFrameBtn)&&retryCard!==errCard,'self-fix should produce a fresh circuit card with manual frame fallback');
 const previewsBefore=previews.length;retryFrameBtn.click();
 await wait(()=>previews.length===previewsBefore+1&&retryFrameBtn.textContent==='继续生成','retry preview');
 check(Boolean(retryCard.querySelector('.pb-frame-cancel'))&&byId('infilt').binding?.circuit?.frames?.length===1,'preview binding and cancel button');
 retryCard.querySelector('.pb-frame-cancel').click();await wait(()=>discards.length===1,'discard pre-frame request');
 await wait(()=>retryFrameBtn.textContent!=='继续生成'&&!byId('infilt').binding?.circuit?.frames?.length,'cancel restore');
 check(calls.length===callsBeforeError&&retryCard.textContent.includes('已取消本次生成'),'cancel must not write circuit');
 check(!retryBtn.disabled&&!retryFrameBtn.disabled,'manual frame cancel re-enables auto apply and manual frame buttons');
 // 完整描述：第一行是题目（节点与属性栏摘要），换行后的全文只能在本面板看到。
 clickNode('infilt');
 const fullDesc='第一行题目\n第二行只在完整描述里显示';
 const descInput=q('#node-description-input');descInput.value=fullDesc;descInput.dispatchEvent(new w.Event('input',{bubbles:true}));await sleep(100);
 check(q('[data-node-id="infilt"]').dataset.description===fullDesc&&descInput.value===fullDesc,'full description stored');
 check(q('[data-node-id="infilt"] .node-meta').textContent==='第一行题目'&&q('#node-description').textContent==='第一行题目','node and panel summary show only first line');
 // 画布主题：1.2.8 起首次进入默认暗色；在设置中切换浅色/暗色后写入本地设置并保持。
 check(doc.documentElement.dataset.theme==='dark','first-run default dark theme');
 const firstThemeSettings=JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}');
 check(firstThemeSettings.theme===undefined||firstThemeSettings.theme==='dark','first-run theme defaults to dark without an explicit light preference');
 // 1.2.7 起选中负载会高亮路径导线，这里临时取消选中以核对导线的默认颜色，随后恢复选中供后续步骤使用。
 debug.power.select(null);await sleep(80);
 const darkWire=q('.wire:not(.connection-preview)');
 check(Boolean(darkWire)&&w.getComputedStyle(darkWire).stroke==='rgb(147, 205, 240)'&&w.getComputedStyle(darkWire).strokeWidth==='2.4px','first-run dark wires use the dark blue default');
 darkWire.classList.add('selected');check(w.getComputedStyle(darkWire).stroke==='rgb(224, 122, 95)'&&w.getComputedStyle(darkWire).strokeWidth==='3.4px','first-run dark selected wire uses coral');darkWire.classList.remove('selected');
 debug.power.select('infilt');await sleep(80);
 const themeTransitionOff=doc.createElement('style');themeTransitionOff.textContent='#pb-collapse,#pb-expand,.layer-button,.connection-mode-button,.send-button,.palette-button,.tool-button,.ai-button{transition:none!important}';doc.head.append(themeTransitionOff);
 q('#settings').click();await sleep(80);
 check(!q('#modal').hidden&&q('#theme-setting [data-theme-choice="dark"]').getAttribute('aria-pressed')==='true'&&q('#theme-setting-hint').textContent.includes('暗色'),'first-run settings control reflects dark default');
 check(w.getComputedStyle(q('#inspector')).backgroundColor==='rgb(11, 18, 32)'&&w.getComputedStyle(q('.paper')).fill==='rgb(15, 24, 37)','dark default surfaces');
 check(w.getComputedStyle(doc.documentElement).getPropertyValue('--accent').trim()==='#c97b3d'&&w.getComputedStyle(doc.documentElement).getPropertyValue('--selection').trim()==='#e07a5f'&&w.getComputedStyle(q('.ai-config-button')).color==='rgb(239, 190, 139)'&&w.getComputedStyle(q('.tree-item')).color==='rgb(220, 232, 244)','dark default copper accent, coral selection and brighter text');
 check(w.getComputedStyle(q('#pb-collapse')).backgroundColor==='rgb(201, 123, 61)'&&w.getComputedStyle(q('.layer-button.active')).backgroundColor==='rgb(51, 35, 23)'&&w.getComputedStyle(q('.connection-mode-button.active')).color==='rgb(242, 192, 142)'&&w.getComputedStyle(q('.send-button')).backgroundColor==='rgb(201, 123, 61)','dark default toolbar, layer, connection and send icons use copper');
 check([['.palette-button .node-symbol.positive','rgb(233, 185, 87)'],['.palette-button .node-symbol.negative','rgb(237, 151, 163)'],['.palette-button .node-symbol.convert','rgb(134, 174, 255)'],['.palette-button .node-symbol.process','rgb(125, 214, 186)'],['.palette-button .node-symbol.ground','rgb(182, 168, 240)']].every(([sel,color])=>w.getComputedStyle(q(sel)).color===color),'dark default node buttons keep distinct lively type colors');
 const statusNode=q('[data-node-id="infilt"]'),badge=statusNode.querySelector('.status-badge');
 badge.setAttribute('class','status-badge');check(w.getComputedStyle(badge).fill==='rgb(69, 190, 138)','dark pass marker keeps light green');
 badge.setAttribute('class','status-badge pending');check(w.getComputedStyle(badge).fill==='rgb(226, 173, 75)','dark pending marker keeps light yellow');
 badge.setAttribute('class','status-badge failed');check(w.getComputedStyle(badge).fill==='rgb(224, 90, 90)','dark fail marker keeps light red');
 badge.setAttribute('class','status-badge pending');
 check(w.getComputedStyle(q('#context-pass')).color==='rgb(47, 143, 91)'&&w.getComputedStyle(q('#context-pending')).color==='rgb(169, 122, 26)'&&w.getComputedStyle(q('#context-fail')).color==='rgb(199, 92, 104)','dark status menu keeps green/yellow/red semantics');
 // 切到浅色：原有浅色主题配色与默认/选中连线颜色必须完整保留。
 q('#theme-setting [data-theme-choice="light"]').click();await sleep(300);
 check(doc.documentElement.dataset.theme==='light'&&q('#theme-setting [data-theme-choice="light"]').getAttribute('aria-pressed')==='true'&&q('#theme-setting-hint').textContent.includes('浅色'),'light theme switch');
 check(w.getComputedStyle(q('#inspector')).backgroundColor==='rgb(251, 249, 243)'&&w.getComputedStyle(q('.paper')).fill==='rgb(255, 252, 246)','light surfaces');
 check(w.getComputedStyle(doc.documentElement).getPropertyValue('--accent').trim()==='#d6a64f'&&w.getComputedStyle(q('.send-button')).backgroundColor==='rgb(181, 129, 36)'&&w.getComputedStyle(q('.layer-button.active')).backgroundColor==='rgb(58, 50, 37)'&&w.getComputedStyle(q('.layer-button.active')).borderColor==='rgb(142, 110, 52)','light accent and layer/send colors');
 debug.power.select(null);await sleep(80);
 const lightWire=q('.wire:not(.connection-preview)');
 check(Boolean(lightWire)&&w.getComputedStyle(lightWire).stroke==='rgb(89, 97, 107)'&&w.getComputedStyle(lightWire).strokeWidth==='2.2px','light wires keep black');
 lightWire.classList.add('selected');check(w.getComputedStyle(lightWire).stroke==='rgb(25, 174, 187)'&&w.getComputedStyle(lightWire).strokeWidth==='3.2px','light selected wire keeps cyan');lightWire.classList.remove('selected');
 debug.power.select('infilt');await sleep(80);
 check(JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}').theme==='light','light theme persisted after explicit switch');
 // 再切回暗色并确认偏好持久化、重开设置仍保持。
 q('#theme-setting [data-theme-choice="dark"]').click();await sleep(300);
 check(doc.documentElement.dataset.theme==='dark'&&q('#theme-setting [data-theme-choice="dark"]').getAttribute('aria-pressed')==='true'&&q('#theme-setting-hint').textContent.includes('暗色'),'dark theme switch back');
 check(JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}').theme==='dark','dark theme persisted');
 q('#close-modal').click();await sleep(60);
 q('#settings').click();await sleep(60);
 check(doc.documentElement.dataset.theme==='dark'&&q('#theme-setting [data-theme-choice="dark"]').getAttribute('aria-pressed')==='true','saved dark preference survives reopen');
 q('#done-modal').click();await sleep(60);
 res.defaultTheme='first-run default dark; explicit light preference switches and persists; saved dark preference survives reopen';
  confirmed=false;
  planValidationError='主控：参考地 GND 未确认或与电源冲突';
  const autoDraw=['schematic-action',{...circuit,modules:[errorPlan]}];
 const autoChecks=checks.length,autoWrites=calls.length,autoPreviews=previews.length;
 replies.push(autoDraw);send('仅预览，帮我补绘电路，不要写入');await sleep(350);
 check(!chats.at(-1).autoTask&&calls.length===autoWrites,'preview must not execute');
 replies.push(autoDraw);send('请补绘选中节点的完整原理图');await wait(()=>checks.length===autoChecks+1,'direct drawing and detection');await sleep(300);
  check(chats.at(-1).autoTask==='circuit'&&calls.length===autoWrites+1&&previews.length===autoPreviews,'expected one write without preview click');
  check(calls.at(-1).allowIncomplete===true&&planChecks.some(item=>item.allowIncomplete===true),'automatic draft must not be blocked by electrical completeness');
  check(q('#chat-messages').textContent.includes('执行与检测结果')&&q('#chat-messages').textContent.includes('已绘制，检测存在问题'),'DRC before completion');
  check(q('#chat-messages').textContent.includes('电气设计核对')&&q('#chat-messages').textContent.includes('GND 未确认')&&calls.length===autoWrites+1,'electrical issues must be reported after generation, never trigger a second write');
  planValidationError='';
 const priorCount=chats.length;
 replies.push(autoDraw);[...doc.querySelectorAll('.assistant-message-regenerate')].at(-1).click();await wait(()=>chats.length===priorCount+1,'regenerate');await sleep(350);
 check(!chats.at(-1).autoTask&&calls.length===autoWrites+1,'regenerate must not replay a write');
 replies.push(autoDraw);send('上次补绘失败，帮我分析原因');await wait(()=>chats.length===priorCount+2,'diagnose only');await sleep(350);
 check(!chats.at(-1).autoTask&&calls.length===autoWrites+1,'diagnostic message must not execute');
 replies.push(['schematic-action',{...circuit,action:'modify',operations:[{op:'removeWire',primitiveId:'wire'}]}]);send('请补绘当前节点');await wait(()=>q('#chat-messages').textContent.includes('不会执行删线重画'),'unexpected modify blocked');await sleep(250);
 check(calls.length===autoWrites+1,'unexpected action type must not execute');
  // 1.3.2：等待期间修改节点标题、选区并切换原理图页，自动任务仍按请求时冻结的流程图与目标页写入并绑定原节点。
  clickNode('infilt');await sleep(80);
  const flowBaseChats=chats.length,flowBaseCalls=calls.length,flowBaseChecks=checks.length,flowBaseRestores=restoreRequests.length,flowBaseCaptures=capturePoints.length;
  const flowBefore=debug.graph(),originalInfiltTitle=flowBefore.nodes.find(n=>n.id==='infilt').title;
  streamTest=true;send('请补绘选中节点的完整原理图');
  await wait(()=>chats.length===flowBaseChats+1&&typeof finishStream==='function','hold automatic response');
  const flowBaseOpen=bridgeCalls.filter(m=>m==='openFlowchartBoardSchematic').length;
  const changedFlow=debug.graph();changedFlow.nodes.find(n=>n.id==='infilt').title='等待期间改名的输入保护';debug.apply(changedFlow);clickNode('bat2s');
  activeSchematicContext={...page,pageUuid:'other-page',pageName:'P2'};
  finishStream({content:'```powerbudget-schematic-action\n'+JSON.stringify({format:'power-budget-schematic-action',version:1,action:'circuit',modules:[errorPlan]})+'\n```'});streamTest=false;
  await wait(()=>checks.length===flowBaseChecks+1,'automatic write after flow/page change');await sleep(350);
  check(chats.at(-1).autoTask==='circuit'&&calls.length===flowBaseCalls+1&&capturePoints.length===flowBaseCaptures+1&&restoreRequests.length===flowBaseRestores,'flow/page changes must not block automatic write or trigger rollback');
  const flowOpenCount=bridgeCalls.filter(m=>m==='openFlowchartBoardSchematic').length;
  check(activeSchematicContext.pageUuid==='pg'&&flowOpenCount>=flowBaseOpen+1,'automatic task switches back to frozen target page: page='+activeSchematicContext.pageUuid+', open='+flowOpenCount+', baseline='+flowBaseOpen+', tail='+bridgeCalls.slice(-8).join(','));
  check(byId('infilt').title==='等待期间改名的输入保护'&&byId('infilt').binding?.circuit?.pageUuid==='pg'&&byId('infilt').binding?.circuit?.primitiveIds?.includes('box'),'binding written to original node without overwriting flow edits');
  check(q('#chat-messages').textContent.includes('执行与检测结果'),'successful auto report after flow/page changes');
  const flowAfter=debug.graph();flowAfter.nodes.find(n=>n.id==='infilt').title=originalInfiltTitle;debug.apply(flowAfter);clickNode('infilt');await sleep(100);
  // 1.3.2：首次仅部分写入时，恢复写入前快照并自动重试一次，最终绑定与报告均以重试结果为准。
  const retryBaseChats=chats.length,retryBaseCalls=calls.length,retryBaseChecks=checks.length,retryBaseRestores=restoreRequests.length,retryBaseCaptures=capturePoints.length,retryBaseEvents=writeEvents.length;
  applyFailures.push('partial');replies.push(['schematic-action',{format:'power-budget-schematic-action',version:1,action:'circuit',modules:[errorPlan]}]);send('请补绘选中节点的完整原理图');
  await wait(()=>checks.length===retryBaseChecks+1,'automatic retry after partial write');await sleep(350);
  const retryEvents=writeEvents.slice(retryBaseEvents).join(',');
  check(retryEvents==='capture,apply,restore,capture,apply','partial write must snapshot, restore, snapshot again and retry once: '+retryEvents);
  check(chats.length===retryBaseChats+1&&calls.length===retryBaseCalls+2&&restoreRequests.length===retryBaseRestores+1&&capturePoints.length===retryBaseCaptures+2,'partial write uses exactly one rollback and one retry');
  check(capturePoints.at(-1).primitiveIds?.netPorts?.includes('existing-netport')&&capturePoints.at(-1).netPortCount===1,'capture mock records the netPorts baseline and snapshot count');
  {const retryPoint=restoreRequests.at(-1)?.restorePoint;check(retryPoint&&['components','wires','netFlags','netPorts','rectangles','texts'].every(kind=>Array.isArray(retryPoint.primitiveIds?.[kind]))&&retryPoint.primitiveIds.netPorts.includes('existing-netport')&&retryPoint.snapshot?.netPortCount===1&&retryPoint.snapshot?.netPorts?.[0]?.primitiveId==='existing-netport'&&retryPoint.snapshot?.netPorts?.[0]?.name==='SPI_CS','rollback request must carry netPorts snapshot fields and baseline');}
  check(chats.at(-1).autoTask==='circuit'&&q('#chat-messages').textContent.includes('首次写入未完整完成，已恢复写入前原理图快照并自动重试'),'retry outcome clearly reported');
  check(byId('infilt').binding?.circuit?.primitiveIds?.includes('box'),'retry completed node binding');
  // 1.3.2：失败发生在节点绑定已部分更新之后时，也要恢复节点绑定与按钮状态；两次预画框均失败后清晰报错且不写电路。
  const previewBaseChats=chats.length,previewBaseCalls=calls.length,previewBaseRestores=restoreRequests.length,previewBaseCaptures=capturePoints.length;
  const previewBeforeBinding=JSON.stringify(byId('infilt').binding);
  previewFailures.push('partial','partial');
  replies.push(['schematic-action',{format:'power-budget-schematic-action',version:1,action:'circuit',modules:[errorPlan]}]);send('仅预览：补绘选中节点');
  await wait(()=>chats.length===previewBaseChats+1,'manual preview card for rollback');await sleep(350);
  const previewCard=[...doc.querySelectorAll('.ai-module-card')].at(-1),previewFrameBtn=previewCard?.querySelector('button[data-ai-schematic-action="frame"]');
  check(Boolean(previewFrameBtn),'manual frame button for rollback');previewFrameBtn.click();
  await wait(()=>previewCard.querySelector('.ai-error-followup'),'manual preview rollback error');await sleep(300);
  check(previewFailures.length===0&&calls.length===previewBaseCalls&&restoreRequests.length===previewBaseRestores+2&&capturePoints.length===previewBaseCaptures+2,'manual preview must restore both attempts without writing circuit');
  check(JSON.stringify(byId('infilt').binding)===previewBeforeBinding&&!byId('infilt').binding?.circuit?.frames?.some(f=>f.primitiveId==='preview-box'),'manual preview failure restores node binding to pre-write state');
  check(previewFrameBtn.textContent==='手动画框'&&!previewFrameBtn.dataset.aiSchematicDone&&!previewFrameBtn.dataset.aiFrameReady&&previewCard.textContent.includes('已自动重试 1 次仍未完成')&&previewCard.textContent.includes('已恢复写入前原理图快照'),'manual preview failure restores button and reports rollback: '+previewCard.textContent.slice(-320));
  await chooseDesignRange('tree');check(q('#ai-design-scope').textContent==='全树'&&q('.ai-design-range-option[data-ai-design-range="tree"]').getAttribute('aria-checked')==='true','tree range selection updates indicator');check(JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}').designRangeMode==='tree','design range is persisted');
 lastRoute={route:'native',method:'renameSchematicNets',message:'原生改名'};
 replies.push(['schematic-action',{format:'power-budget-schematic-action',version:1,action:'renameNets',renames:[{from:'OLD_LONG',to:'NEW'}]}]);
 send('帮我改改现在原理图中的连线的标签字段，有点长了，改短一点');await wait(()=>q('#chat-messages').textContent.includes('改名后网表核对一致'),'rename then check');
 check(chats.at(-1).autoTask==='renameNets','rename action');res.auto='no-click draw, DRC, rename, preview, regenerate, diagnosis and delete guards';
 const route=q('#ai-eda-route');check(!route.hidden&&route.textContent.includes('原生')&&route.title.includes('renameSchematicNets'),'show latest actual route');
 const beforePcb=bridgeCalls.length,priorPcbWrites=calls.length;
 lastRoute={route:'cli',method:'pcbQuery',message:'已查询 PCB'};
 replies.push(autoDraw);send('请补绘 PCB 的连线');await wait(()=>route.title.includes('pcbQuery'),'PCB route');await sleep(200);
 check(chats.at(-1).context.activeDocument.documentUuid==='pcb-id'&&chats.at(-1).context.project.projectId===edaDoc.projectId&&!chats.at(-1).context.project.pageUuid&&!chats.at(-1).context.schematic,'use active PCB, not stale schematic');
 check(!chats.at(-1).autoTask&&calls.length===priorPcbWrites&&route.textContent.includes('CLI'),'PCB must never auto-draw schematic');
 edaDoc=null;lastRoute={route:'blocked',method:'pcbQuery',message:'无活动文档'};
 replies.push(autoDraw);send('请把当前电路板的网络名改短');await wait(()=>route.textContent.includes('已阻止'),'blocked PCB route');await sleep(200);
 check(!chats.at(-1).autoTask&&chats.at(-1).context.activeDocument===null&&chats.at(-1).context.project===null,'missing PCB must not reuse old page');
 const pcbCalls=bridgeCalls.slice(beforePcb);
 check(pcbCalls.filter(m=>m==='edaDocument').length===2&&pcbCalls.filter(m=>m==='edaLastRoute').length===2&&!pcbCalls.some(m=>['openFlowchartBoardSchematic','captureSelection','readSchematicSnapshot','renameSchematicNets'].includes(m)),'PCB requests switched/read the schematic or polled status');
 edaDoc={projectId:'p',documentType:1,documentUuid:'lab-page',documentName:'PB_ROUTE_TEST'};
 const beforeLab=bridgeCalls.length;
 lastRoute={route:'blocked',method:'routingLab',message:'实验未启用'};
 replies.push(autoDraw);send('请补绘原理图，做官方自动布线实验');await wait(()=>route.title.includes('routingLab'),'isolated lab');await sleep(200);
 const labChat=chats.at(-1);check(!labChat.autoTask&&labChat.context.activeDocument.documentName==='PB_ROUTE_TEST'&&labChat.context.project.pageUuid==='lab-page'&&!labChat.context.schematic&&calls.length===priorPcbWrites&&!bridgeCalls.slice(beforeLab).includes('openFlowchartBoardSchematic'),'lab must not open or write bound schematic');
 lastRoute=null;replies.push(autoDraw);send('仅预览：比对原理图与 PCB');await wait(()=>route.hidden,'clear null route');await sleep(200);
 check(chats.at(-1).context.schematic?.snapshot&&!chats.at(-1).autoTask,'explicit schematic still gets snapshot');
 res.pcb='active PCB, missing document, isolated lab, no schematic switches or auto-task, mixed reference, last route without polling';
 // 连线颜色：暗色下亮蓝、选中变红且箭头同步；在可见线宽外点击仍能命中（命中区域左右各外扩 2px）。
 q('[data-tool="select"]').click();await sleep(60);
 q('#diagram').dispatchEvent(new w.MouseEvent('click',{bubbles:true,clientX:2,clientY:2}));await sleep(60);
 const baseWire=q('.wire:not(.selected):not(.connection-preview)');
  check(Boolean(baseWire)&&w.getComputedStyle(baseWire).stroke==='rgb(147, 205, 240)','dark wires light blue');
 const hitCandidates=[...doc.querySelectorAll('.wire:not(.connection-preview)')].filter(wire=>wire.getTotalLength()>40).sort((a,b)=>b.getTotalLength()-a.getTotalLength());
 check(hitCandidates.length>0,'long wires available for hit test');
 const hitWire=hitCandidates[0],wireLength=hitWire.getTotalLength(),wireMatrix=hitWire.getScreenCTM();
 const wireScale=(Math.hypot(wireMatrix.a,wireMatrix.b)+Math.hypot(wireMatrix.c,wireMatrix.d))/2||1;
 const midScreen=hitWire.getPointAtLength(wireLength/2).matrixTransform(wireMatrix);
 const leadA=hitWire.getPointAtLength(Math.max(0,wireLength/2-6)).matrixTransform(wireMatrix);
 const leadB=hitWire.getPointAtLength(Math.min(wireLength,wireLength/2+6)).matrixTransform(wireMatrix);
 const leadX=leadB.x-leadA.x,leadY=leadB.y-leadA.y,leadLen=Math.hypot(leadX,leadY)||1;
 const hitX=Math.round(midScreen.x-leadY/leadLen*(1.2*wireScale+1.0)),hitY=Math.round(midScreen.y+leadX/leadLen*(1.2*wireScale+1.0));
 q('#diagram').dispatchEvent(new w.MouseEvent('click',{bubbles:true,clientX:hitX,clientY:hitY}));await sleep(100);
 const selectedWire=q('.wire.selected');
  check(Boolean(selectedWire)&&w.getComputedStyle(selectedWire).stroke==='rgb(224, 122, 95)'&&w.getComputedStyle(selectedWire).strokeWidth==='3.4px','widened hit selects coral wire');
  check((selectedWire.getAttribute('marker-end')||'').includes('-selected'),'selected coral wire uses selected arrow marker');
 // 地网同名分块、地网到负极汇总线、只改参数时的拓扑保护。
 confirmed=true;
 const gNodes=[
  {id:'gbat',role:'positive',title:'电池',x:480,y:300,width:105,height:30,power:{outputVoltage:7.4}},
  {id:'ga1',role:'process',title:'负载A1',x:500,y:450,width:135,height:60,power:{processLoad:true,maxPower:1}},
  {id:'gb1',role:'process',title:'负载B1',x:650,y:450,width:135,height:60,power:{processLoad:true,maxPower:1}},
  {id:'ga2',role:'process',title:'负载A2',x:800,y:450,width:135,height:60,power:{processLoad:true,maxPower:1}},
  {id:'gneg',role:'negative',title:'负极回流',x:1180,y:750,width:105,height:30},
 ];
 const gEdges=[{from:'gbat',to:'ga1',layer:'power'},{from:'gbat',to:'gb1',layer:'power'},{from:'gbat',to:'ga2',layer:'power'},{from:'ga1',to:'gneg',layer:'power'},{from:'gb1',to:'gneg',layer:'power'},{from:'ga2',to:'gneg',layer:'power'}];
 debug.apply({nodes:gNodes,edges:gEdges});
 const groundProposal={format:'power-budget-flow-proposal',version:1,title:'地网分块与回流',graph:{nodes:gNodes,edges:gEdges},groundGroups:[{id:'pgnd',title:'PGND · 功率地',nodes:['ga1','ga2']},{id:'gnd',title:'GND · 3.3V 数字地',nodes:['gb1']}]};
 let flowCardsBefore=doc.querySelectorAll('.ai-flow-proposal').length;
 replies.push(['flow',groundProposal]);send('请调整地网布局：把 PGND 拆成多块并确保 GND 接到负极');
 await wait(()=>doc.querySelectorAll('.ai-flow-proposal').length>flowCardsBefore,'ground proposal card');await sleep(150);
 const groundCard=[...doc.querySelectorAll('.ai-flow-proposal')].at(-1);
 groundCard.querySelector('.ai-flow-proposal-apply-current').click();
 await wait(()=>debug.graph().nodes.some(n=>n.id==='pgnd-2'),'ground split applied');await sleep(200);
 const groundGraph=debug.graph();
 const groundNodes=groundGraph.nodes.filter(n=>n.role==='ground');
 const pgndBlocks=groundNodes.filter(n=>/^PGND/.test(n.title));
 check(pgndBlocks.length===2&&groundNodes.some(n=>n.id==='gnd'),'same-name ground blocks split: '+JSON.stringify(groundNodes.map(n=>[n.id,n.title])));
 const groundRects=groundNodes.map(n=>({x:n.x,y:n.y,w:n.width,h:n.height}));
 const rectHit=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;
 check(groundRects.every((a,i)=>groundRects.slice(i+1).every(b=>!rectHit(a,b))),'ground blocks must not overlap');
 check(groundNodes.every(g=>groundGraph.edges.some(e=>e.layer==='power'&&e.from===g.id&&groundGraph.nodes.find(n=>n.id===e.to)?.role==='negative')),'every ground block returns to negative');
 check(groundGraph.edges.some(e=>e.from==='gnd'&&e.to==='gneg'),'GND connected to negative');
 const stableEdgeCount=groundGraph.edges.length,stableNodeCount=groundGraph.nodes.length;
 const paramNodes=JSON.parse(JSON.stringify(groundGraph.nodes)),paramEdges=JSON.parse(JSON.stringify(groundGraph.edges)).filter(e=>!(e.from==='gb1'&&e.to==='gneg'));
 const paramNode=paramNodes.find(n=>n.id==='ga1');paramNode.power={...(paramNode.power||{}),maxPower:2};paramNode.description='参数测试';
 const paramBad={format:'power-budget-flow-proposal',version:1,title:'只改参数',graph:{nodes:paramNodes,edges:paramEdges}};
 flowCardsBefore=doc.querySelectorAll('.ai-flow-proposal').length;
 replies.push(['flow',paramBad]);send('只改参数和描述，不要改连线：把 ga1 最大功率改成 2W，描述补上参数测试');
 await wait(()=>doc.querySelectorAll('.ai-flow-proposal').length>flowCardsBefore,'param-only proposal card');await sleep(150);
 const paramCard=[...doc.querySelectorAll('.ai-flow-proposal')].at(-1);paramCard.querySelector('.ai-flow-proposal-apply-current').click();
 await wait(()=>debug.graph().nodes.find(n=>n.id==='ga1').power.maxPower===2,'param-only topology change still applies');await sleep(150);
 const afterParam=debug.graph();
 check(afterParam.nodes.length===stableNodeCount&&afterParam.edges.length===stableEdgeCount-1,'parameter-scope topology change is applied, not blocked');
 check(paramCard.querySelector('.ai-flow-proposal-warnings')?.textContent.includes('仍可继续应用')&&!paramCard.querySelector('.ai-flow-proposal-warnings.error')&&!paramCard.querySelector('.ai-error-followup'),'param-only topology change shows a non-blocking notice');
 // 现有 GND 已有回流线时，参数方案里误删该线应自动补回；仍然允许应用。
 const keepNodes=JSON.parse(JSON.stringify(afterParam.nodes)),keepEdges=JSON.parse(JSON.stringify(afterParam.edges)).filter(e=>!(e.from==='gnd'&&e.to==='gneg'));
 const keepNode=keepNodes.find(n=>n.id==='ga1');keepNode.power={...(keepNode.power||{}),maxPower:3};
 const keepProposal={format:'power-budget-flow-proposal',version:1,title:'仅参数并修复缺失回流',graph:{nodes:keepNodes,edges:keepEdges}};
 flowCardsBefore=doc.querySelectorAll('.ai-flow-proposal').length;
 replies.push(['flow',keepProposal]);send('只改参数和描述，不要改连线：把 ga1 最大功率改成 3W');
 await wait(()=>doc.querySelectorAll('.ai-flow-proposal').length>flowCardsBefore,'param keep proposal card');await sleep(150);
 const keepCard=[...doc.querySelectorAll('.ai-flow-proposal')].at(-1);keepCard.querySelector('.ai-flow-proposal-apply-current').click();
 await wait(()=>debug.graph().nodes.find(n=>n.id==='ga1').power.maxPower===3,'param-only keep applied');await sleep(120);
 const keptGraph=debug.graph();
 check(keptGraph.edges.some(e=>e.from==='gnd'&&keptGraph.nodes.find(n=>n.id===e.to)?.role==='negative'),'GND return auto-restored; param-only change applied');
 // Ctrl+C / Ctrl+V 复制流程图节点：地网络同名共享归属，其他节点不继承绑定与外部连线。
 check(Boolean(q('#context-copy-node'))&&Boolean(q('#context-paste-node')),'node context menu exposes copy/paste');
 debug.apply({nodes:[
  {id:'cbat',role:'positive',title:'电池',x:300,y:200,width:105,height:30,binding:{name:'BAT_TEST',designator:'BT1',primitiveId:'prim-copy-test'},power:{outputVoltage:7.4}},
  {id:'cgnd',role:'ground',title:'PGND · 功率地',x:300,y:420,width:330,height:210},
  {id:'cneg',role:'negative',title:'负极回流',x:900,y:420,width:105,height:30},
 ],edges:[{from:'cgnd',to:'cneg',layer:'power'}]});
 clickNode('cbat');await sleep(60);
 if(w.getSelection)w.getSelection().removeAllRanges();
 q('#diagram').dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,key:'c',ctrlKey:true}));await sleep(60);
 q('#diagram').dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,key:'v',ctrlKey:true}));await sleep(200);
 const afterNodePaste=debug.graph();
 const batCopy=afterNodePaste.nodes.find(n=>n.id!=='cbat'&&n.role==='positive');
 check(Boolean(batCopy)&&batCopy.title.includes('副本')&&Object.keys(batCopy.binding||{}).length===0,'Ctrl+C/V copies non-ground node without binding');
 check(afterNodePaste.edges.length===1,'non-ground copy must not bring external wiring');
 check(afterNodePaste.nodes.find(n=>n.id==='cbat').binding.primitiveId==='prim-copy-test','original node keeps its binding');
 clickNode('cgnd');await sleep(60);
 if(w.getSelection)w.getSelection().removeAllRanges();
 q('#diagram').dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,key:'c',ctrlKey:true}));await sleep(60);
 q('#diagram').dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,key:'v',ctrlKey:true}));await sleep(200);
 const afterGroundPaste=debug.graph();
 const groundCopies=afterGroundPaste.nodes.filter(n=>n.role==='ground'&&n.id!=='cgnd');
 check(groundCopies.length===1&&groundCopies[0].title==='PGND · 功率地','Ctrl+C/V copies ground network with shared name/ownership');
 check(afterGroundPaste.edges.some(e=>e.from===groundCopies[0].id&&e.to==='cneg'&&e.layer==='power'),'copied ground keeps return path to negative');
 check(afterGroundPaste.nodes.some(n=>n.role==='positive'&&n.id!=='cbat'),'earlier non-ground copy remains');
 // 1.1.1：PCB 信息 + 电源线载流估算
 debug.connection.select(null);
 debug.apply({nodes:[
  {id:'pw_src',role:'positive',title:'电池',x:100,y:120,power:{outputVoltage:12,outputCurrent:2,ratedPower:24}},
  {id:'pw_load',role:'process',title:'负载',x:520,y:260,power:{processLoad:true,maxPower:12}},
  {id:'pw_ret',role:'negative',title:'负极回流',x:900,y:420},
 ],edges:[{from:'pw_src',to:'pw_load',layer:'power'},{from:'pw_load',to:'pw_ret',layer:'power'}]});
 await sleep(150);debug.connection.select(null);await sleep(100);
 check(Boolean(q('#pcb-info'))&&!q('#node-tree').hidden,'PCB info visible in tree');
 check(q('#eda-tree').querySelectorAll('[data-eda-view]').length===1&&Boolean(q('#eda-tree [data-eda-view="log"]'))&&!q('#eda-tree [data-eda-view="agent"]')&&!q('#eda-tree [data-eda-view="schematic"]'),'EDA menu only keeps system log');
 check(q('#pcb-layer-count').value==='2'&&q('#pcb-outer-copper').value==='1'&&q('#pcb-inner-copper').value==='0.5'&&q('#pcb-material').value==='FR-4'&&q('#pcb-inner-copper-field').hidden&&q('#pcb-min-trace-width').value==='6'&&q('#pcb-min-trace-mil').getAttribute('aria-pressed')==='true'&&q('#pcb-min-trace-mm').getAttribute('aria-pressed')==='false','PCB info defaults including 6mil minimum trace width');
 {const minFieldRect=q('.pcb-min-trace-field').getBoundingClientRect(),minInputRect=q('#pcb-min-trace-width').getBoundingClientRect(),minToggleRect=q('.pcb-min-trace-toggle').getBoundingClientRect(),minMmRect=q('#pcb-min-trace-mm').getBoundingClientRect();check(Math.abs(minInputRect.width-80)<1&&minToggleRect.right<=minFieldRect.right+1&&minMmRect.right<=minFieldRect.right+1&&minMmRect.width>=30,'minimum trace width input is compact and mil/mm unit toggle is fully visible: '+JSON.stringify({field:minFieldRect,input:minInputRect,toggle:minToggleRect,mm:minMmRect}));}
 const changePcb=(id,value)=>{const el=q(id);el.value=value;el.dispatchEvent(new w.Event('change',{bubbles:true}));};
 changePcb('#pcb-layer-count','6');await sleep(40);check(!q('#pcb-inner-copper-field').hidden,'inner copper shown for 6 layers');
 changePcb('#pcb-outer-copper','2');changePcb('#pcb-inner-copper','1');changePcb('#pcb-material','铝基板');await sleep(60);
 const pcbMeta=debug.graph().meta.pcbInfo;check(pcbMeta.layers===6&&pcbMeta.outerCopperOz===2&&pcbMeta.innerCopperOz===1&&pcbMeta.material==='铝基板'&&pcbMeta.minTraceMil===6,'PCB info stored in graph meta');
 const pcbPayload=debug.payload();check(pcbPayload.document.pcbInfo.layers===6&&pcbPayload.document.pcbInfo.material==='铝基板'&&pcbPayload.document.pcbInfo.minTraceMil===6&&pcbPayload.graph.meta.pcbInfo.layers===6&&pcbPayload.graph.meta.pcbInfo.minTraceMil===6,'PCB info in export payload');
 const pwrEdges=debug.graph().edges.filter(e=>e.layer==='power');check(pwrEdges.length===2&&Boolean(pwrEdges[0].id),'power wires ready');
 const beforeTraceCalls=traceWidthCalls.length;
 debug.connection.select(pwrEdges[0].id);
 await wait(()=>!q('#pb-power-wire-section').hidden&&q('#pb-wire-outer-width').textContent!=='…'&&q('#pb-wire-outer-width').textContent!=='—','power wire panel');
 const firstCall=traceWidthCalls.at(-1);
 check(traceWidthCalls.length>beforeTraceCalls&&Math.abs(firstCall.currentA-1)<1e-9&&firstCall.tempRiseC===undefined&&firstCall.standard==='ipc2221'&&firstCall.pcbInfo.layers===6&&firstCall.pcbInfo.outerCopperOz===2&&firstCall.pcbInfo.innerCopperOz===1&&firstCall.pcbInfo.minTraceMil===6,'traceWidth request values '+JSON.stringify(firstCall));
 check(q('#pb-wire-outer-width').textContent==='10.0'&&q('#pb-wire-inner-width').textContent==='20.0'&&q('#pb-wire-temp').value==='10','default current/time rise/widths');
 check(q('#pb-power-wire-section').textContent.includes('外层最低线宽')&&q('#pb-power-wire-section').textContent.includes('内层最低线宽')&&!q('#pb-power-wire-section').textContent.includes('外层建议'),'width cards display minimum trace width wording');
 check(q('#pb-wire-meta').textContent.includes('6 层')&&q('#pb-wire-meta').textContent.includes('铝基板'),'PCB context in wire panel');
 check(q('#connection-direction-field').hidden&&!q('#connection-direction-hint')&&q('#connection-signal-direction-hint').hidden,'power wire hides direction field and both direction hints');
 check(Math.abs(q('#pb-wire-current').getBoundingClientRect().width-q('#pb-wire-temp').getBoundingClientRect().width)<0.5,'current and temp inputs same width (auto temp)');
 check(q('#pb-wire-unit-mil').getAttribute('aria-pressed')==='true'&&q('#pb-wire-outer-unit').textContent==='mil'&&q('#pb-wire-inner-unit').textContent==='mil','default trace width unit is mil');
 q('#pb-wire-unit-mm').click();
 await wait(()=>q('#pb-wire-outer-width').textContent==='0.254'&&q('#pb-wire-inner-width').textContent==='0.508'&&q('#pb-wire-outer-unit').textContent==='mm'&&q('#pb-wire-inner-unit').textContent==='mm','mm unit conversion');
 check(q('#pb-wire-unit-mm').getAttribute('aria-pressed')==='true'&&JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}').traceWidthUnit==='mm','trace width unit persisted to mm');
 q('#pb-wire-unit-mil').click();
 await wait(()=>q('#pb-wire-outer-width').textContent==='10.0'&&q('#pb-wire-outer-unit').textContent==='mil'&&q('#pb-wire-inner-unit').textContent==='mil','mil unit restored');
 q('#pb-wire-current').value='10';q('#pb-wire-current').dispatchEvent(new w.Event('change',{bubbles:true}));
 await wait(()=>traceWidthCalls.at(-1).currentA===10&&q('#pb-wire-outer-width').textContent==='50.0'&&q('#pb-wire-inner-width').textContent==='100.0','10A auto rise widths');
 check(q('#pb-wire-temp').value==='20'&&!q('#pb-wire-temp-reset'),'10A auto temp 20C');
 check(debug.graph().edges.find(e=>e.id===pwrEdges[0].id).power.currentA===10,'current stored on edge');
 q('#pb-wire-temp').value='35';q('#pb-wire-temp').dispatchEvent(new w.Event('change',{bubbles:true}));
 await wait(()=>traceWidthCalls.at(-1).tempRiseC===35&&q('#pb-wire-outer-width').textContent==='28.6'&&q('#pb-wire-inner-width').textContent==='57.1','manual temp widths');
 const manualEdge=debug.graph().edges.find(e=>e.id===pwrEdges[0].id);
 check(manualEdge.power.tempRiseC===35&&manualEdge.power.tempRiseManual===true&&Boolean(q('#pb-wire-temp-reset')),'manual temp stored');
 check(Math.abs(q('#pb-wire-current').getBoundingClientRect().width-q('#pb-wire-temp').getBoundingClientRect().width)<0.5,'current and temp inputs same width (manual temp reset button outside row)');
 q('#pb-wire-standard').value='ipc2152';q('#pb-wire-standard').dispatchEvent(new w.Event('change',{bubbles:true}));
 await wait(()=>traceWidthCalls.at(-1).standard==='ipc2152','IPC-2152 standard');
 check(debug.graph().edges.find(e=>e.id===pwrEdges[0].id).power.standard==='ipc2152','standard stored');
 const savedPayload=debug.payload();
 check(savedPayload.document.pcbInfo.layers===6&&savedPayload.graph.meta.pcbInfo.layers===6&&savedPayload.graph.edges.find(e=>e.id===pwrEdges[0].id).power.tempRiseC===35&&savedPayload.graph.edges.find(e=>e.id===pwrEdges[0].id).power.currentA===10,'saved payload contains PCB + wire power');
 q('#pb-wire-temp-reset').click();
 await wait(()=>traceWidthCalls.at(-1).tempRiseC===undefined&&q('#pb-wire-temp').value==='20','reset temp');
 check(debug.graph().edges.find(e=>e.id===pwrEdges[0].id).power.tempRiseC===undefined,'manual temp cleared');
 debug.connection.select(null);await sleep(80);changePcb('#pcb-layer-count','2');await sleep(80);
 check(q('#pcb-inner-copper-field').hidden,'2 layer hides inner field');
 debug.connection.select(pwrEdges[0].id);
 await wait(()=>q('#pb-wire-outer-width').textContent!=='…'&&q('#pb-wire-outer-width').textContent!=='—','2 layer wire');
 check(q('#pb-wire-meta').textContent.includes('2 层')&&q('#pb-wire-hint').textContent.includes('无内层')&&Boolean(q('.pb-trace-width-card.is-reference')),'2 layer inner reference hint');
 // 最低线宽限制：0.061A 时原计算约 0.25mil / 1.3mil，应显示 6mil；自定义最低线宽与 mm 单位同步
 q('#pb-wire-current').value='0.061';q('#pb-wire-current').dispatchEvent(new w.Event('change',{bubbles:true}));
 await wait(()=>traceWidthCalls.at(-1).currentA===0.061&&q('#pb-wire-outer-width').textContent==='6.00'&&q('#pb-wire-inner-width').textContent==='6.00','default minimum trace width clamps low current widths to 6mil');
 check(traceWidthCalls.at(-1).pcbInfo.minTraceMil===6&&q('#pb-wire-hint').textContent.includes('结果不低于最低线宽 6.00 mil'),'default 6mil minimum is applied to calculation and hint');
 debug.connection.select(null);await sleep(80);
 changePcb('#pcb-min-trace-width','8');await sleep(80);
 check(debug.graph().meta.pcbInfo.minTraceMil===8&&debug.payload().document.pcbInfo.minTraceMil===8,'edited minimum trace width stored and exported');
 debug.connection.select(pwrEdges[0].id);
 await wait(()=>traceWidthCalls.at(-1).currentA===0.061&&q('#pb-wire-outer-width').textContent==='8.00'&&q('#pb-wire-inner-width').textContent==='8.00','custom minimum trace width raises 0.061A widths to 8mil');
 debug.connection.select(null);await sleep(80);
 q('#pcb-min-trace-mm').click();await sleep(80);
 check(q('#pcb-min-trace-width').value==='0.2032'&&q('#pcb-min-trace-mm').getAttribute('aria-pressed')==='true'&&JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}').traceWidthUnit==='mm','PCB info minimum trace width switches to mm');
 debug.connection.select(pwrEdges[0].id);
 await wait(()=>q('#pb-wire-outer-width').textContent==='0.2032'&&q('#pb-wire-outer-unit').textContent==='mm'&&q('#pb-wire-inner-width').textContent==='0.2032','minimum trace width displays converted mm in wire estimate');
 check(q('#pb-wire-hint').textContent.includes('结果不低于最低线宽 0.2032 mm'),'mm minimum is shown in hint');
 debug.connection.select(null);await sleep(80);
 q('#pcb-min-trace-mil').click();await sleep(80);
 check(q('#pcb-min-trace-width').value==='8'&&q('#pcb-min-trace-mil').getAttribute('aria-pressed')==='true','PCB info minimum trace width switches back to mil');
 // 导出的工程重新打开：PCB 信息与连线电流/温升/标准/手动温升标志都应保留
 debug.open(savedPayload,null,'roundtrip');
 await sleep(200);debug.connection.select(null);await sleep(80);
 check(q('#pcb-layer-count').value==='6'&&q('#pcb-outer-copper').value==='2'&&q('#pcb-inner-copper').value==='1'&&q('#pcb-material').value==='铝基板'&&!q('#pcb-inner-copper-field').hidden&&q('#pcb-min-trace-width').value==='6','reopen restores PCB info including minimum trace width');
 const reopened=debug.graph().edges.find(e=>e.id===pwrEdges[0].id);
 check(Boolean(reopened)&&reopened.power.currentA===10&&reopened.power.tempRiseC===35&&reopened.power.tempRiseManual===true&&reopened.power.standard==='ipc2152','reopen restores edge power settings '+JSON.stringify(reopened&&reopened.power));
 debug.connection.select(pwrEdges[0].id);await wait(()=>!q('#pb-power-wire-section').hidden,'reopen wire panel');
 const layerSel=q('#connection-layer');layerSel.value='signal';layerSel.dispatchEvent(new w.Event('change',{bubbles:true}));await sleep(120);
 check(!q('#connection-direction-field').hidden&&q('#connection-direction').disabled===false&&!q('#connection-signal-direction-hint').hidden&&q('#pb-power-wire-section').hidden,'signal wire restores direction field and hides power section');
 debug.connection.select(null);await sleep(60);
 const locate=q('#pb-locate-schematic');
 check(locate.hidden&&locate.previousElementSibling===q('#pb-bind-toggle'),'unlinked tab must hide locate');
 locateTest=true;edaDoc={projectId:'p',documentUuid:'pcb',documentType:3};
 const linked=clone(savedPayload);linked.document.boardBinding={projectId:'p',boardName:'A'};
 debug.open(linked,'test-linked','linked',true);
 await wait(()=>!locate.hidden,'locate visible on PCB');
 check(locateCalls===0&&locate.title.includes('P1')&&q('#pb-bind-toggle').textContent==='断联','locate only on demand');
 locateFail=true;locate.click();await wait(()=>!locate.disabled&&q('#toast').textContent.includes('定位测试失败'),'failed locate');
 check(!locate.hidden&&locateCalls===1,'failed locate remains available');
 locateFail=false;locate.click();locate.click();await wait(()=>locate.hidden&&!locate.disabled,'hide after switch');
 check(locateCalls===2&&edaDoc.documentUuid==='pg','single jump on double click');
 edaDoc={projectId:'p',documentType:1,documentUuid:'other'};w.dispatchEvent(new w.Event('focus'));
 await wait(()=>!locate.hidden,'show on leaving bound page');
 edaDoc.documentUuid='pg';w.dispatchEvent(new w.Event('focus'));await wait(()=>locate.hidden,'hide on manual return');
 check(locateCalls===2,'polling must not open documents');locateTest=false;
 res.locate='unlinked, PCB fallback, failed and successful click, focus change';
 // 1.1.9：画布标题按节点文字区域的实测宽度自动截断；缩短的文字只是视图，完整名称不能被 SVG、复制、历史记录或 AI 上下文覆盖。
 {
  const roles=['positive','negative','convert','process'];
  const sizes={positive:[105,30,63.5,20],negative:[105,30,63.5,20],convert:[135,45,57,27],process:[135,60,67.5,35]};
  // 各节点的标题文字区域 [左, 右]（节点本地坐标）：避开端口图标、状态灯和外形斜边。
  const boxes={positive:[25,102],negative:[25,102],convert:[9,105],process:[5,130]};
  // 同一标题分别放进窄节点与宽节点，覆盖纯汉字、数字字母混合、生僻汉字和超长名称。
  const titleCases={
   short:['甲乙丙丁','甲乙丙丁戊','甲乙丙丁戊己','中文长名称电源变换处理模块','甲乙𠮷丁戊','0.8-12V开关电路','甲乙丙丁𠮷庚附加文字'],
   process:['甲乙丙丁戊己庚','甲乙丙丁戊己庚辛','甲乙丙丁戊己庚辛壬','中文长名称电源变换处理模块','甲乙丙丁戊己𠮷辛','0.8-12V开关电路','甲乙丙丁戊己庚𠮷壬附加文字'],
  };
  const el=id=>q(`#diagram .flow-node[data-node-id="${id}"]`);
  const titleOf=id=>el(id)?.querySelector('.node-title, .network-label');
  const canvasClick=(x,y)=>{const point=q('#diagram').createSVGPoint();point.x=x;point.y=y;const screen=point.matrixTransform(q('#diagram').getScreenCTM());q('#diagram').dispatchEvent(new w.MouseEvent('click',{bubbles:true,clientX:screen.x,clientY:screen.y}))};
  const submitText=value=>{q('#text-input').value=value;q('#text-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}))};
  debug.open({format:'power-budget-flow',version:2,document:{title:'v1.1.9 节点标题测试'},graph:{nodes:[],edges:[]}},null,'node titles');
  for(const [i,role] of roles.entries()){
   q(`[data-place="${role}"]`).click();canvasClick(200+i*210,150);
   const created=debug.graph().nodes.find(n=>n.role===role),[width,height,defaultX,y]=sizes[role],x=role==='convert'?67.5:defaultX;
   check(created&&created.width===width&&created.height===height,`palette ${role} default dimensions`);
   check(titleOf(created.id).textContent===created.title&&Number(titleOf(created.id).getAttribute('x'))===x&&Number(titleOf(created.id).getAttribute('y'))===y,`palette ${role} title and unchanged position`);
   if(role==='convert')check(Number(titleOf(created.id).getAttribute('x'))===67.5&&!el(created.id).querySelector('.status-badge'),'unbound palette converter title is centered without a status lamp');
   if(role==='convert')check(w.getComputedStyle(titleOf(created.id)).fontSize==='15px','default convert title keeps 15px');
  }
  const expected=new Map(),fixtures=[];
  for(const [ri,role] of roles.entries())for(const [ci,title] of titleCases[role==='process'||role==='convert'?'process':'short'].entries()){
   const id=`appearance-${role}-${ci}`,[width,height,x,y]=sizes[role];expected.set(id,{title});
   fixtures.push({id,role,title,x:100+ci*220,y:150+ri*150,status:['complete','pending','failed'][ci%3],description:'完整描述第一行\n第二行不在画布显示',binding:{circuit:{...page,primitiveIds:[`appearance-part-${ri}-${ci}`]}},
    // 旧 SVG 的文字与 graph.title 故意不一致；变换标题仍在旧的中心位置。
    ...(ci===2||ci===5?{svg:`<rect class="node-shape" width="${width}" height="${height}"${ci===5?' style="fill:#123456;stroke:#654321"':''}/><text class="node-title" x="${role==='convert'?67.5:x}" y="${y}" text-anchor="middle"${ci===5?' style="fill:#ff0000"':''}>${ci===2?'旧显示...':title}</text>`}:{})});
  }
  const groundName='PGND · 完整地网络名称不受固定字数限制𠮷';
  fixtures.push({id:'appearance-ground',role:'ground',title:groundName,x:100,y:850,width:660,height:90});expected.set('appearance-ground',{title:groundName});
  const voltageNames=['辅助通信电平完整名称 3.3V','目标通信端口完整名称 1V8'];
  voltageNames.forEach((title,i)=>{const id=`appearance-voltage-${i}`;fixtures.push({id,role:'process',title,x:900+i*240,y:850});expected.set(id,{title})});
  const shortConvert='3.3V降压';
  fixtures.push({id:'appearance-convert-short',role:'convert',title:shortConvert,x:1750,y:900,width:135,height:45,status:'pending',description:'完整描述第一行\n第二行不在画布显示',binding:{circuit:{...page,primitiveIds:['appearance-part-convert-short']}}});
  expected.set('appearance-convert-short',{title:shortConvert});
  const unboundConvert='未绑定变换';
  fixtures.push({id:'appearance-convert-unbound',role:'convert',title:unboundConvert,x:1750,y:990,width:135,height:45,status:'pending',description:'完整描述第一行\n第二行不在画布显示'});
  expected.set('appearance-convert-unbound',{title:unboundConvert});
  const titleGraph={nodes:fixtures,edges:[{id:'appearance-signal',from:'appearance-voltage-0',to:'appearance-voltage-1',layer:'signal',signal:{protocol:'uart'}}]};
  debug.apply(titleGraph);await wait(()=>[...expected.keys()].every(id=>el(id)?.dataset.title===expected.get(id).title),'auto-fitted title nodes rendered');await sleep(180);
  check(!q('#node-shadow')&&w.getComputedStyle(el('appearance-positive-0').querySelector('.node-shape')).filter==='none','node drop shadow removed from SVG and computed styles');
  const titleCenter=id=>{const text=titleOf(id),count=text.getNumberOfChars();return count?(text.getStartPositionOfChar(0).x+text.getEndPositionOfChar(count-1).x)/2:NaN;};
  const unboundConvertNode=el('appearance-convert-unbound'),unboundConvertTitle=titleOf('appearance-convert-unbound'),unboundConvertMeta=unboundConvertNode.querySelector('.node-meta');
  check(Number(unboundConvertTitle.getAttribute('x'))===67.5&&Number(unboundConvertMeta?.getAttribute('x'))===67.5&&!unboundConvertNode.querySelector('.status-badge'),'unbound converter title and metadata are centered at node midline with no right status lamp');
  check(Math.abs(titleCenter('appearance-convert-unbound')-67.5)<0.8,'unbound converter actual text extent is centered');
  check(Number(titleOf('appearance-convert-0').getAttribute('x'))===57&&Number(el('appearance-convert-0').querySelector('.node-meta')?.getAttribute('x'))===57&&Boolean(el('appearance-convert-0').querySelector('.status-badge')),`bound converter title and metadata shift left to clear the right status lamp: x=${titleOf('appearance-convert-0').getAttribute('x')} meta=${el('appearance-convert-0').querySelector('.node-meta')?.getAttribute('x')} badge=${Boolean(el('appearance-convert-0').querySelector('.status-badge'))}`);
  check(Math.abs(titleCenter('appearance-convert-0')-57)<0.8,'bound converter actual text extent shifts left by 10.5px');
  // 独立复算期望显示：用同类节点的真实字体量宽度，完整放得下则完整显示，否则保留放得下的最长前缀加省略号。
  const widthOf=(label,text)=>{const current=label.textContent;label.textContent=text;const width=label.getComputedTextLength();label.textContent=current;return width;};
  const fitted=(role,title,id)=>{
   const characters=Array.from(title),label=titleOf(id);
   const unboundConvert=role==='convert'&&!el(id).querySelector('.status-badge'),box=unboundConvert?[9,135-9]:boxes[role],room=box[1]-box[0];
   if(widthOf(label,title)<=room)return title;
   let count=1;
   while(count<characters.length&&widthOf(label,`${characters.slice(0,count+1).join('')}...`)<=room)count+=1;
   return `${characters.slice(0,count).join('')}...`;
  };
  const checkVisible=stage=>{
   for(const [id,{title}] of expected){
    const role=el(id).dataset.node,visible=role==='ground'?title:fitted(role,title,id),actual=titleOf(id).textContent;
    check(actual===visible,`${stage}: visible title ${id} is "${actual}", expected "${visible}"`);
   }
  };
  const assertTitles=stage=>{
   const graph=debug.graph(),payload=JSON.parse(JSON.stringify(debug.payload()));
   for(const [id,{title}] of expected){
    check(el(id)?.dataset.title===title,`${stage}: canonical dataset title ${id}`);
    check(graph.nodes.find(n=>n.id===id)?.title===title&&payload.graph.nodes.find(n=>n.id===id)?.title===title,`${stage}: graph and exported full title ${id}`);
    debug.power.select(id);check(q('#selected-title').textContent===title,`${stage}: inspector full title ${id}`);
   }
   debug.power.select(null);checkVisible(stage);
  };
  assertTitles('graph import including legacy SVG');
  check(titleOf('appearance-convert-5').textContent==='0.8-12V开关电路','mixed-width converter title 0.8-12V开关电路 shows in full instead of being cut at eight characters');
  check(titleOf('appearance-convert-1').textContent==='甲乙丙丁戊己庚辛'&&titleOf('appearance-process-1').textContent==='甲乙丙丁戊己庚辛','eight-CJK-character titles show in full on converter and process nodes');
  check(titleOf('appearance-positive-1').textContent==='甲乙丙丁戊'&&titleOf('appearance-negative-1').textContent==='甲乙丙丁戊','five-CJK-character titles show in full on port nodes');
  for(const role of roles){
   const full=titleCases[role==='process'||role==='convert'?'process':'short'][6],visible=titleOf(`appearance-${role}-6`).textContent;
   check(visible.endsWith('...')&&full.startsWith(visible.slice(0,-3))&&Array.from(visible).length>4,`${role} overlong title keeps its longest fitting prefix: "${visible}"`);
  }
  const checkGeometry=()=>{
   for(const n of fixtures.filter(n=>roles.includes(n.role)&&n.binding)){
    const node=el(n.id),title=titleOf(n.id),badge=node.querySelector('.status-badge'),[width,height,x,y]=sizes[n.role];
    check(Number(node.dataset.width)===width&&Number(node.dataset.height)===height,`${n.id} default dimensions`);
    check(Number(title.getAttribute('x'))===x&&Number(title.getAttribute('y'))===y&&title.getAttribute('text-anchor')==='middle',`${n.id} title coordinates, including restored SVG`);
    const port=n.role==='positive'||n.role==='negative';
    check(badge&&Number(badge.getAttribute('r'))===5&&Number(badge.getAttribute('cx'))===(port?14:width-(n.role==='convert'?20:12))&&Number(badge.getAttribute('cy'))===(port?15:n.role==='convert'?height/2:12),`${n.id} existing status-lamp geometry`);
    // getBBox 在低缩放下会按像素外扩，改用逐字位置量出标题的真实占位，再核对区域、状态灯与端口图标的间距。
    const extentOf=text=>{const count=text.getNumberOfChars();return count?[text.getStartPositionOfChar(0).x,text.getEndPositionOfChar(count-1).x]:[0,0]};
    const [start,end]=extentOf(title),[left,right]=boxes[n.role],badgeBox=badge.getBBox(),stroke=Number.parseFloat(w.getComputedStyle(badge).strokeWidth)||0;
    check(end>start&&start>=left&&end<=right,`${n.id} title stays inside its text region [${left}, ${right}]: [${start}, ${end}]`);
    if(n.role==='convert'){
     const fontSize=w.getComputedStyle(title).fontSize;
     check(fontSize==='15px'||fontSize==='11px',`${n.id} converter title uses 15px or 11px`);
     check(title.classList.contains('title-compact')===(fontSize==='11px'),`${n.id} compact class matches converter font size`);
     if(fontSize==='15px')check(title.textContent===expected.get(n.id).title,`${n.id} full title fits and keeps 15px without truncation`);
     if(n.id==='appearance-convert-short')check(fontSize==='15px',`${n.id} short converter title stays 15px`);
     check(Number(node.querySelector('.node-meta')?.getAttribute('x'))===57,`${n.id} bound converter metadata shifts left with the title`);
     check(end<=badgeBox.x-stroke/2,`${n.id} actual title/badge clearance: titleRight=${end}, badgeLeft=${badgeBox.x-stroke/2}`);
    }
    else if(port)
     check(start>=badgeBox.x+badgeBox.width+stroke/2,`${n.id} title clears the port status lamp`);
   }
  };
  checkGeometry();
  const freeText='画布自由文字保持完整，不截断𠮷，不改为节点白色';
  q('[data-tool="text"]').click();canvasClick(100,1060);await wait(()=>!q('#text-modal').hidden,'free-text dialog');submitText(freeText);
  await wait(()=>q('.canvas-user-text')?.textContent===freeText,'free text created');
  const nodeTransitionOff=doc.createElement('style');nodeTransitionOff.textContent='.node-shape{transition:none!important}';doc.head.append(nodeTransitionOff);
  for(const theme of ['light','dark']){
   q('#settings').click();q(`#theme-setting [data-theme-choice="${theme}"]`).click();q('#done-modal').click();await sleep(180);
   // 两种主题字号不同，切换后必须按新字宽重新计算显示范围。
   checkVisible(`${theme} theme`);checkGeometry();
   const selection=theme==='dark'?'rgb(224, 122, 95)':'rgb(25, 174, 187)';
    const dark=theme==='dark',baseFill=dark?'rgb(48, 59, 72)':'rgb(255, 253, 248)',baseStroke=dark?'rgb(255, 255, 255)':'rgb(140, 152, 168)',baseStrokeWidth=dark?'1px':'1.5px',titleColor=dark?'rgb(255, 255, 255)':'rgb(44, 57, 73)',metaColor=dark?'rgb(255, 255, 255)':'rgb(132, 144, 160)',badgeStroke=dark?'none':'rgb(255, 253, 248)',selectedFill=dark?'rgb(48, 59, 72)':'rgb(230, 249, 250)';
   for(const n of fixtures.filter(n=>roles.includes(n.role))){
    const node=el(n.id),shape=w.getComputedStyle(node.querySelector('.node-shape'));
    check(shape.fill===baseFill&&shape.stroke===baseStroke&&shape.strokeWidth===baseStrokeWidth,`${theme} ${n.id} themed fill and border: ${shape.fill} / ${shape.stroke} / ${shape.strokeWidth} expected ${baseFill} / ${baseStroke} / ${baseStrokeWidth}`);
    check(w.getComputedStyle(titleOf(n.id)).fill===titleColor,`${theme} ${n.id} themed title color`);
    if(n.description){
     const meta=node.querySelector('.node-meta');
     if(n.role==='positive'||n.role==='negative')check(!meta,`${theme} ${n.id} short port node still omits second-line metadata`);
     else check(meta?.textContent==='完整描述第一行'&&w.getComputedStyle(meta).fill===metaColor,`${theme} ${n.id} untruncated description summary color`);
     if(n.id==='appearance-convert-unbound')check(!node.querySelector('.status-badge'),`${theme} ${n.id} unbound converter has no status lamp`);
     else {
      const badge=w.getComputedStyle(node.querySelector('.status-badge')),color={complete:'rgb(69, 190, 138)',pending:'rgb(226, 173, 75)',failed:'rgb(224, 90, 90)'}[n.status];
      check(badge.fill===color&&badge.stroke===badgeStroke,`${theme} ${n.id} preserved status color and themed outline`);
     }
    }
   }
   for(const role of roles){
    const id=`appearance-${role}-2`;debug.power.select(id);
    const node=el(id);
    await wait(()=>{const shape=w.getComputedStyle(node.querySelector('.node-shape'));return node.classList.contains('selected')&&shape.fill===selectedFill&&shape.stroke===selection&&shape.strokeWidth==='2.5px'},`${theme} ${role} themed selection fill and outline`);
    const meta=node.querySelector('.node-meta');
    check(w.getComputedStyle(titleOf(id)).fill===titleColor&&(!meta||w.getComputedStyle(meta).fill===metaColor)&&w.getComputedStyle(node.querySelector('.status-badge')).fill==='rgb(224, 90, 90)',`${theme} ${role} selection preserves themed labels and failed status`);
   }
   debug.power.select(null);await sleep(150);
   const ground=el('appearance-ground'),box=w.getComputedStyle(ground.querySelector('.network-box')),rgba=box.fill.match(/[\d.]+/g).map(Number),groundFill=theme==='dark'?[201,123,61,0.09]:[214,166,79,24/255];
    check(rgba.length===4&&rgba.every((v,i)=>Math.abs(v-groundFill[i])<0.002)&&box.stroke===(theme==='dark'?'rgb(128, 96, 68)':'rgb(181, 148, 86)')&&box.strokeWidth==='1.4px'&&box.strokeDasharray==='none',`${theme} ground container keeps its translucent fill and solid border`);
   check(titleOf('appearance-ground').textContent===groundName&&w.getComputedStyle(titleOf('appearance-ground')).fill===(theme==='dark'?'rgb(222, 229, 236)':'rgb(119, 119, 119)'),`${theme} ground title remains full and unchanged color`);
   debug.power.select('appearance-ground');const selectedBox=w.getComputedStyle(ground.querySelector('.network-box'));
   check(selectedBox.fill===(theme==='dark'?'rgb(42, 31, 24)':'rgb(223, 248, 250)')&&selectedBox.stroke===selection,`${theme} ground selected styling unchanged`);debug.power.select(null);
   check(q('.canvas-user-text').textContent===freeText&&w.getComputedStyle(q('.canvas-user-text')).fill===(theme==='dark'?'rgb(244, 246, 249)':'rgb(44, 57, 73)'),`${theme} free-text content and color unchanged`);
   checkGeometry();
  }
  const voltage=debug.connection.auto('appearance-signal');
  check(voltage.autoLevel===3.3&&voltage.endpoints[0].level===3.3&&voltage.endpoints[1].level===1.8&&voltage.endpoints.every((n,i)=>n.title===voltageNames[i]),'voltage inference and endpoint titles use full names rather than shortened canvas labels');
  const updateId='appearance-convert-2',updatedTitle='更新后的变换模块完整名称𠮷';
  const updatedGraph=debug.graph();updatedGraph.nodes.find(n=>n.id===updateId).title=updatedTitle;
  debug.apply(updatedGraph);expected.set(updateId,{title:updatedTitle});assertTitles('existing graph title changed with retained old SVG');
  const renameTitle='重新命名后的完整变换标题𠮷';
  const originalDescription=el(updateId).dataset.description;
  // 让历史快照包含旧显示文字，确保 undo / redo 都从 data-title 重新渲染，而不是照搬场景文本。
  titleOf(updateId).textContent='旧场景显示内容';titleOf(updateId).setAttribute('x','67.5');
  debug.power.select(updateId);
  el(updateId).dispatchEvent(new w.PointerEvent('pointerdown',{bubbles:true,cancelable:true,button:2,pointerId:1,pointerType:'mouse',clientX:200,clientY:200}));
  el(updateId).dispatchEvent(new w.PointerEvent('pointerup',{bubbles:true,cancelable:true,button:2,pointerId:1,pointerType:'mouse',clientX:200,clientY:200}));
  check(!q('#node-context-menu').hidden,'node context menu opens for rename');q('#context-rename').click();
  await wait(()=>!q('#text-modal').hidden,'rename full title');check(q('#text-input').value===updatedTitle,'rename dialog starts from canonical full name, not legacy label');submitText(renameTitle);
  await wait(()=>el(updateId).dataset.title===renameTitle,'rename applied');expected.set(updateId,{title:renameTitle});assertTitles('rename');checkGeometry();
  check(!q('#text-description-field')&&!q('#text-description')&&el(updateId).dataset.description===originalDescription,'context rename edits title only and preserves full description');
  titleOf(updateId).textContent='旧重做场景内容';titleOf(updateId).setAttribute('x','67.5');
  q('#undo').click();expected.set(updateId,{title:updatedTitle});assertTitles('undo renormalizes legacy snapshot');checkGeometry();
  q('#redo').click();expected.set(updateId,{title:renameTitle});assertTitles('redo renormalizes legacy snapshot');checkGeometry();
  debug.power.select(updateId);if(w.getSelection)w.getSelection().removeAllRanges();
  q('#diagram').dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,key:'c',ctrlKey:true}));q('#diagram').dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,key:'v',ctrlKey:true}));await sleep(100);
  const copy=debug.graph().nodes.find(n=>!expected.has(n.id));
  check(copy?.title===renameTitle+'（副本）'&&Object.keys(copy.binding||{}).length===0,'copy uses full canonical name before adding suffix and still strips binding');
  expected.set(copy.id,{title:copy.title});assertTitles('copy');
  const rightTitle='右侧标题';
  debug.power.select(updateId);
  check(q('#node-description-input').value===originalDescription&&Boolean(q('#pb-edit-node-title'))&&q('#pb-edit-node-title').textContent==='编辑标题','right panel full description and edit-title entry');
  q('#pb-edit-node-title').click();
  await wait(()=>!q('#text-modal').hidden,'right title dialog');
  check(q('#text-modal-title').textContent==='编辑节点标题'&&q('#text-input').value===renameTitle&&!q('#text-description-field')&&!q('#text-description'),'right panel edit-title dialog contains only title');
  submitText(rightTitle);
  await wait(()=>el(updateId).dataset.title===rightTitle,'right title applied');
  expected.set(updateId,{title:rightTitle});assertTitles('right panel edit title');checkGeometry();
  check(el(updateId).dataset.description===originalDescription&&q('#node-description-input').value===originalDescription,'right panel title edit preserves complete description');
  // 切换标签页走 replaceScene；保留旧标签的 data-title，同时故意保存不可信的可见文字。
  const sceneTabName=q('.tab.active .tab-title').textContent;titleOf(updateId).textContent='标签切换前的旧文字';titleOf(updateId).setAttribute('x','67.5');q('.new-tab').click();
  [...doc.querySelectorAll('.tab')].find(tab=>tab.querySelector('.tab-title')?.textContent===sceneTabName).click();
  assertTitles('tab scene reload');checkGeometry();check(q('.canvas-user-text')?.textContent===freeText,'scene reload keeps free-text label unbounded');
  const exportedTitles=JSON.parse(JSON.stringify(debug.payload()));debug.open(exportedTitles,null,'title roundtrip');
  assertTitles('export and reopen');checkGeometry();
  q('#ai-context-select').value='agentFlow';q('#ai-context-select').dispatchEvent(new w.Event('change',{bubbles:true}));
  const titleChatCount=chats.length;replies.push(['flow',{format:'power-budget-flow-proposal',version:1,title:'只读名称核对',graph:clone(exportedTitles.graph)}]);send('仅预览：核对全部节点的完整名称，不要修改电源树');
  await wait(()=>chats.length===titleChatCount+1&&!q('.ai-pending')&&!q('.send-button').disabled,'full-title AI context');
  check([...expected].every(([id,{title}])=>chats.at(-1).context.nodes.some(n=>n.id===id&&n.title===title)),'AI context retains every full node name, not shortened canvas labels');
  const pdfGraph=debug.graph();pdfGraph.edges.push({id:'appearance-pdf-power',from:'appearance-positive-0',to:'appearance-convert-0',layer:'power'});debug.apply(pdfGraph);
  check(doc.documentElement.dataset.theme==='dark','PDF export test starts from dark editor theme');
  q('#export-pdf-button').click();await wait(()=>pdfExports.length===1,'PDF export request');await wait(()=>q('#export-pdf-button').textContent==='PDF'&&!q('#export-pdf-button').disabled,'PDF export button restored');
  const pdfRequest=pdfExports[0];
  check(pdfRequest.flow?.edges?.some(edge=>edge.layer==='power')&&pdfRequest.flow?.edges?.some(edge=>edge.layer==='signal')&&!Object.prototype.hasOwnProperty.call(pdfRequest,'theme'),'PDF export payload carries both layers without a separate theme mode');
  check(q('#export-pdf-button').title.includes('日间外观')&&!q('#export-pdf-button').title.includes('100%')&&!q('#export-pdf-button').title.includes('35%'),'PDF export tooltip keeps day appearance without percentage legend');
  // 绑定状态实时切换：解绑已绑定的变换节点后，右侧状态灯消失，标题与副标题立即回到居中。
  debug.power.select('appearance-convert-short');
  const boundShort=el('appearance-convert-short');
  boundShort.dispatchEvent(new w.PointerEvent('pointerdown',{bubbles:true,cancelable:true,button:2,pointerId:1,pointerType:'mouse',clientX:200,clientY:200}));
  boundShort.dispatchEvent(new w.PointerEvent('pointerup',{bubbles:true,cancelable:true,button:2,pointerId:1,pointerType:'mouse',clientX:200,clientY:200}));
  await wait(()=>!q('#node-context-menu').hidden,'context menu for converter unbind');
  q('#context-unbind-circuit').click();await sleep(120);
  check(!boundShort.querySelector('.status-badge')&&Number(titleOf('appearance-convert-short').getAttribute('x'))===67.5&&Number(boundShort.querySelector('.node-meta')?.getAttribute('x'))===67.5,'unbinding converter removes its status lamp and immediately recenters title and metadata');
  debug.power.select(null);
  res.nodeAppearance={roles:4,themes:2,titleCases:29,canonical:'dataset, graph, export/reopen, inspector, rename, copy, AI, voltage',restored:'legacy SVG, existing update, tab scene, undo, redo',convert:'unbound centered (x67.5) with symmetric text region; bound shifts title/meta left (x57) for right status lamp; 15px then 11px only when needed; unbind immediately recenters',unchanged:'ground, free text, selection and status colors/geometry'};
 }
 {
  // 连线吸附：指针落在地网络背景上时，若更接近容器内的普通节点，应优先吸附普通节点；远离节点时仍吸附地网络。
  const snapGraph={format:'power-budget-flow',version:2,document:{title:'连线吸附测试'},graph:{nodes:[
   {id:'snap-src',role:'positive',title:'输入源',x:80,y:120,width:105,height:30},
   {id:'snap-gnd',role:'ground',title:'GND · 控制地',x:320,y:200,width:520,height:320},
   {id:'snap-mcu',role:'process',title:'控制器 / MCU',x:440,y:300,width:135,height:60},
   {id:'snap-edge',role:'process',title:'边缘节点',x:680,y:450,width:135,height:60},
  ],edges:[]}};
  debug.open(snapGraph,null,'snap target');
  const snapNode=id=>q(`#diagram .flow-node[data-node-id="${id}"]`);
  const screenPoint=(x,y)=>{const p=q('#diagram').createSVGPoint();p.x=x;p.y=y;const s=p.matrixTransform(q('#diagram').getScreenCTM());return {clientX:s.x,clientY:s.y};};
  const snapMove=(target,x,y)=>target.dispatchEvent(new w.PointerEvent('pointermove',{bubbles:true,cancelable:true,pointerId:1,pointerType:'mouse',...screenPoint(x,y)}));
  const snapClick=(target,x,y)=>target.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,...screenPoint(x,y)}));
  const anchorPoint=()=>{const anchor=q('#connection-anchor-preview'),m=(anchor.getAttribute('transform')||'').match(/translate\(([-\d.]+) ([-\d.]+)\)/);return {x:m?+m[1]:NaN,y:m?+m[2]:NaN,visible:anchor.getAttribute('visibility')==='visible'};};
  const rectDistance=(p,rect)=>Math.hypot(p.x<rect.x?rect.x-p.x:p.x>rect.x+rect.width?p.x-(rect.x+rect.width):0,p.y<rect.y?rect.y-p.y:p.y>rect.y+rect.height?p.y-(rect.y+rect.height):0);
  q('[data-tool="connect"]').click();
  snapClick(snapNode('snap-src'),132.5,135);
  await wait(()=>q('.connection-preview'),'snap connection draft');
  const snapGroundBox=snapNode('snap-gnd').querySelector('.network-box');
  snapMove(snapGroundBox,428,330);await sleep(30);
  const nearAnchor=anchorPoint();
  check(nearAnchor.visible&&nearAnchor.x>=440&&nearAnchor.x<=446&&Math.abs(nearAnchor.y-330)<1&&rectDistance(nearAnchor,{x:440,y:300,width:135,height:60})<1,`near contained node should snap to MCU instead of ground, got ${JSON.stringify(nearAnchor)}`);
  snapMove(snapGroundBox,420,330);await sleep(30);
  check(!anchorPoint().visible,'ordinary node beyond 1 grid must not snap');
  snapMove(snapGroundBox,620,300);await sleep(30);
  check(!anchorPoint().visible,'deep inside ground (>1 grid from edge) must not snap to ground');
  snapMove(snapGroundBox,330,400);await sleep(30);
  const borderAnchor=anchorPoint();
  check(borderAnchor.visible&&borderAnchor.x<335&&borderAnchor.y>=390&&borderAnchor.y<=405,`ground border within 1 grid should snap to its edge, got ${JSON.stringify(borderAnchor)}`);
  snapMove(q('#diagram'),312,400);await sleep(30);
  const outsideNearAnchor=anchorPoint();
  check(outsideNearAnchor.visible&&outsideNearAnchor.x<335&&outsideNearAnchor.y>=390&&outsideNearAnchor.y<=405,`ground border within 1 grid from outside should snap, got ${JSON.stringify(outsideNearAnchor)}`);
  snapMove(q('#diagram'),300,400);await sleep(30);
  check(!anchorPoint().visible,'outside ground beyond 1 grid must not snap to ground');
  snapMove(snapGroundBox,700,517);await sleep(30);
  const priorityAnchor=anchorPoint();
  check(priorityAnchor.visible&&priorityAnchor.x>=680&&priorityAnchor.x<=810&&priorityAnchor.y>=500&&priorityAnchor.y<=512,`ordinary node priority should beat a closer ground border, got ${JSON.stringify(priorityAnchor)}`);
  snapMove(snapGroundBox,428,330);await sleep(30);
  snapClick(snapGroundBox,428,330);
  await wait(()=>debug.graph().edges.some(edge=>edge.from==='snap-src'&&edge.to==='snap-mcu'),'snap connection to MCU');
  const snapEdges=debug.graph().edges.filter(edge=>edge.from==='snap-src');
  check(snapEdges.length===1&&snapEdges[0].to==='snap-mcu'&&snapEdges.every(edge=>edge.to!=='snap-gnd'),`contained node beats ground target on click: ${JSON.stringify(snapEdges)}`);
  q('[data-tool="select"]').click();
  res.snapPriority='all nodes snap within ±1 grid; ground snaps only ±1 grid from its border; ordinary nodes outrank ground';
 }
 {
  // 地网络内部折点：连线途中点击地网络容器的空白处（未吸附任何节点）应添加折点，不能因为容器本身是节点而被忽略。
  const waypointGraph={format:'power-budget-flow',version:2,document:{title:'地网络内部折点测试'},graph:{nodes:[
   {id:'wp-src',role:'positive',title:'输入源',x:80,y:120,width:105,height:30},
   {id:'wp-neg',role:'negative',title:'回流',x:80,y:170,width:105,height:30},
   {id:'wp-gnd',role:'ground',title:'GND · 控制地',x:320,y:200,width:520,height:320},
   {id:'wp-mcu',role:'process',title:'控制器 / MCU',x:440,y:300,width:135,height:60},
  ],edges:[]}};
  debug.open(waypointGraph,null,'ground waypoint');
  const wpNode=id=>q(`#diagram .flow-node[data-node-id="${id}"]`);
  const wpScreen=(x,y)=>{const p=q('#diagram').createSVGPoint();p.x=x;p.y=y;const s=p.matrixTransform(q('#diagram').getScreenCTM());return {clientX:s.x,clientY:s.y};};
  const wpClick=(target,x,y)=>target.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,...wpScreen(x,y)}));
  const wpExpected=v=>q('#snap-setting').checked?Math.round(v/7.5)*7.5:v;
  const wpDraft=()=>debug.connection.draft();
  const wpWire=(from,to)=>[...doc.querySelectorAll('#diagram .wire')].find(item=>item.dataset.from===from&&item.dataset.to===to);
  const wpBox=wpNode('wp-gnd').querySelector('.network-box');
  // 点击点取 7.5 格栅的正格点，避免合成事件的亚像素误差跨过取整边界。
  q('[data-tool="connect"]').click();
  wpClick(wpBox,622.5,300);
  check(!wpDraft()&&!q('.connection-preview'),'clicking ground blank without a draft must not start a connection');
  wpClick(wpNode('wp-src'),132.5,135);
  await wait(()=>wpDraft()?.from==='wp-src','waypoint connection draft');
  wpClick(wpBox,622.5,300);await sleep(30);
  let draft=wpDraft();
  check(draft?.waypoints.length===1&&Math.abs(draft.waypoints[0].x-wpExpected(622.5))<0.01&&Math.abs(draft.waypoints[0].y-wpExpected(300))<0.01,`clicking ground blank adds a waypoint: ${JSON.stringify(draft)}`);
  check(debug.graph().edges.length===0,'waypoint click inside ground must not finish the connection');
  wpClick(wpBox,382.5,457.5);await sleep(30);
  draft=wpDraft();
  check(draft?.waypoints.length===2&&Math.abs(draft.waypoints[1].x-wpExpected(382.5))<0.01&&Math.abs(draft.waypoints[1].y-wpExpected(457.5))<0.01,`second ground blank click adds another waypoint: ${JSON.stringify(draft)}`);
  // 吸附到容器内的节点完成连线：完成的那一下不能再记成折点。
  wpClick(wpBox,428,330);
  await wait(()=>debug.graph().edges.length===1,'finish on contained node after ground waypoints');
  let wire=wpWire('wp-src','wp-mcu');
  check(wire&&JSON.parse(wire.dataset.waypoints).length===2&&wpDraft()===null,`finishing on a contained node keeps exactly the two ground waypoints: ${wire?.dataset.waypoints}`);
  // 地网络只能与负极连线：从负极出发，容器边框 1 格内点击完成到地网络，折点数保持不变。
  wpClick(wpNode('wp-neg'),132.5,185);
  await wait(()=>wpDraft()?.from==='wp-neg','negative waypoint draft');
  wpClick(wpBox,622.5,300);await sleep(30);
  check(wpDraft()?.waypoints.length===1,'ground blank adds a waypoint for a negative source');
  wpClick(wpBox,330,400);
  await wait(()=>debug.graph().edges.length===2,'finish on ground border after a ground waypoint');
  wire=wpWire('wp-neg','wp-gnd');
  check(wire&&JSON.parse(wire.dataset.waypoints).length===1&&wpDraft()===null,`finishing on the ground border keeps exactly one waypoint: ${wire?.dataset.waypoints}`);
  // 容器外的空白画布仍然照旧添加折点。
  wpClick(wpNode('wp-src'),132.5,135);
  await wait(()=>wpDraft()?.from==='wp-src','outside waypoint draft');
  wpClick(q('#diagram'),250,400);await sleep(30);
  check(wpDraft()?.waypoints.length===1,'clicking blank canvas outside ground still adds a waypoint');
  q('[data-tool="select"]').click();
  check(!wpDraft()&&!q('.connection-preview'),'leaving the connect tool cancels the leftover draft');
  res.groundWaypoints='blank clicks inside a ground container add waypoints; snapping to the border or a contained node finishes without extra waypoints';
 }
 {
  // 地网络边缘缩放：四条边框都可拖动改大小，右下角不再有缩放手柄。
  const rzGraph={format:'power-budget-flow',version:2,document:{title:'地网络边缘缩放测试'},graph:{nodes:[
   {id:'rz-gnd',role:'ground',title:'GND · 缩放',x:320,y:200,width:520,height:320},
   {id:'rz-neg',role:'negative',title:'回流',x:80,y:250,width:105,height:30},
   {id:'rz-mcu',role:'process',title:'控制器 / MCU',x:440,y:300,width:135,height:60},
  ],edges:[{id:'rz-wire',from:'rz-neg',to:'rz-gnd',layer:'power'}]}};
  debug.open(rzGraph,null,'ground edge resize');
  q('[data-tool="select"]').click();
  // 撤销/重做会整体重建画布节点，所以节点和手柄都按需重新查询，不持有旧元素。
  const rzNode=()=>q('#diagram .flow-node[data-node-id="rz-gnd"]');
  const rzControl=()=>q('#diagram .network-resize-control[data-resize-id="rz-gnd"]');
  const rzHandle=edge=>rzControl()?.querySelector(`.network-resize-handle[data-edge="${edge}"]`);
  const rzScreen=(x,y)=>{const p=q('#diagram').createSVGPoint();p.x=x;p.y=y;const s=p.matrixTransform(q('#diagram').getScreenCTM());return {clientX:s.x,clientY:s.y};};
  const rzPointer=(target,type,x,y)=>target.dispatchEvent(new w.PointerEvent(type,{bubbles:true,cancelable:true,button:0,pointerId:1,pointerType:'mouse',...rzScreen(x,y)}));
  const rzDrag=(edge,x1,y1,x2,y2)=>{rzPointer(rzHandle(edge),'pointerdown',x1,y1);rzPointer(q('#diagram'),'pointermove',(x1+x2)/2,(y1+y2)/2);rzPointer(q('#diagram'),'pointermove',x2,y2);rzPointer(q('#diagram'),'pointerup',x2,y2);};
  const rzSize=()=>{const m=rzNode().getAttribute('transform').match(/translate\(([-\d.]+) ([-\d.]+)\)/);return {x:+m[1],y:+m[2],w:Number(rzNode().dataset.width),h:Number(rzNode().dataset.height)};};
  const rzExpect=(expected,label)=>{const actual=rzSize();check(['x','y','w','h'].every(key=>Math.abs(actual[key]-expected[key])<0.01),`${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);};
  // 用真实的命中测试确认四条边的热区，而不是直接往手柄上派发事件。
  const rzHit=(x,y)=>{const s=rzScreen(x,y),hit=doc.elementFromPoint(s.clientX,s.clientY);return hit?.closest('.network-resize-handle')?.dataset.edge||hit?.closest('.flow-node')?.dataset.nodeId||null;};
  const rzEdges=[...(rzControl()?.querySelectorAll('.network-resize-handle')||[])];
  check(rzEdges.length===4&&rzEdges.every(handle=>['top','right','bottom','left'].includes(handle.dataset.edge)),'ground has exactly one resize hit strip per edge and no corner handle');
  check(w.getComputedStyle(rzHandle('left')).cursor==='ew-resize'&&w.getComputedStyle(rzHandle('top')).cursor==='ns-resize','edge strips show horizontal and vertical resize cursors');
  check(rzEdges.every(handle=>w.getComputedStyle(handle).fillOpacity==='0'),'edge strips stay transparent at rest');
  check(rzHit(580,200)==='top'&&rzHit(580,520)==='bottom'&&rzHit(320,400)==='left'&&rzHit(840,400)==='right',`each border is hit-tested as its own edge: ${[rzHit(580,200),rzHit(580,520),rzHit(320,400),rzHit(840,400)]}`);
  check(rzHit(580,190)===null&&rzHit(830,360)==='rz-gnd',`beyond the border strip there is no resize hit area: ${rzHit(580,190)} / ${rzHit(830,360)}`);
  debug.power.select('rz-gnd');
  check(rzControl().classList.contains('is-selected')&&w.getComputedStyle(rzHandle('left')).fillOpacity==='0'&&w.getComputedStyle(rzHandle('top')).fillOpacity==='0','selecting ground does not highlight its edge strips');
  check(w.getComputedStyle(rzHandle('left')).cursor==='ew-resize'&&w.getComputedStyle(rzHandle('top')).cursor==='ns-resize','resize cursors remain without edge highlight');
  debug.power.select(null);
  check(!rzControl().classList.contains('is-selected')&&w.getComputedStyle(rzHandle('top')).fillOpacity==='0','deselecting keeps edge strips transparent');
  const rzWire=q('#diagram .wire[data-from="rz-neg"][data-to="rz-gnd"]');
  const rzWireRight=()=>{const box=rzWire.getBBox();return box.x+box.width;};
  const rzWireStart=rzWireRight(),rzGroundStart=rzSize().x;
  check(rzWire&&Math.abs(rzWireStart-rzGroundStart)<0.6,`wire attached to the ground border ends on the border: ${rzWireStart} vs ${rzGroundStart}`);
  rzExpect({x:320,y:200,w:520,h:320},'initial ground size');
  // 拖动目标都落在 15 格栅的正格点上，避免合成事件的坐标误差跨过吸附边界。
  rzDrag('right',840,360,870,360);rzExpect({x:320,y:200,w:550,h:320},'dragging the right edge changes only the width');
  rzDrag('bottom',580,520,580,510);rzExpect({x:320,y:200,w:550,h:310},'dragging the bottom edge changes only the height');
  rzDrag('left',320,400,360,400);rzExpect({x:360,y:200,w:510,h:310},'dragging the left edge moves that border and keeps the right border fixed');
  rzDrag('top',600,200,600,240);rzExpect({x:360,y:240,w:510,h:270},'dragging the top edge moves that border and keeps the bottom border fixed');
  check(Math.abs((rzWireRight()-rzWireStart)-(rzSize().x-rzGroundStart))<0.6,`wire attached to the left border follows the resized border: ${rzWireRight()}`);
  rzDrag('left',360,370,960,370);rzExpect({x:705,y:240,w:165,h:270},'left edge stops at the minimum width');
  rzDrag('top',787.5,240,787.5,600);rzExpect({x:705,y:420,w:165,h:90},'top edge stops at the minimum height');
  rzDrag('left',705,465,-300,465);rzExpect({x:16,y:420,w:854,h:90},'left edge stops at the canvas margin');
  const rzBox=rzNode().querySelector('.network-box');
  check(Number(rzBox.getAttribute('width'))===854&&Number(rzBox.getAttribute('height'))===90&&Number(rzNode().querySelector('.network-label').getAttribute('y'))===82,'box and label follow the resized height');
  check(rzHit(870,465)==='right'&&Math.abs(Number(rzHandle('right').getAttribute('x'))-850)<0.01,'hit strips follow the resized border');
  q('#undo').click();rzExpect({x:705,y:420,w:165,h:90},'undo restores the previous size');
  check(rzControl()?.querySelectorAll('.network-resize-handle[data-edge]').length===4&&Math.abs(Number(rzHandle('right').getAttribute('x'))-161)<0.01,'undo rebuilds the edge strips at the restored size');
  q('#redo').click();rzExpect({x:16,y:420,w:854,h:90},'redo reapplies the resize');
  // 旧版本保存的场景里是右下角单手柄，恢复场景时必须重建成四条边。
  rzControl().innerHTML='<rect class="network-resize-handle" width="12" height="12" rx="2"></rect>';
  q('#undo').click();q('#redo').click();
  check(rzControl()?.querySelectorAll('.network-resize-handle[data-edge]').length===4&&!rzControl().querySelector('.network-resize-handle:not([data-edge])'),'legacy corner-only resize handle is rebuilt as four edge strips when a scene is restored');
  rzExpect({x:16,y:420,w:854,h:90},'size survives the legacy handle rebuild');
  debug.power.select(null);
  res.groundResize='four border hit strips replace the corner handle; each edge drags with grid snap, minimum size and canvas margin; undo/redo and legacy scenes rebuild the strips';
 }
 {
  // 节点拖动改为半格（7.5）吸附；新建/放置预览仍按整格吸附。
  const dgGraph={format:'power-budget-flow',version:2,document:{title:'节点半格拖动测试'},graph:{nodes:[
   {id:'dg-a',role:'process',title:'拖动节点',x:105,y:150,width:135,height:60},
   {id:'dg-b',role:'positive',title:'相邻节点',x:360,y:150,width:105,height:30},
  ],edges:[]}};
  debug.open(dgGraph,null,'node half-grid drag');
  q('[data-tool="select"]').click();
  const dgEl=id=>q(`#diagram .flow-node[data-node-id="${id}"]`);
  const dgScreen=(x,y)=>{const p=q('#diagram').createSVGPoint();p.x=x;p.y=y;const s=p.matrixTransform(q('#diagram').getScreenCTM());return {clientX:s.x,clientY:s.y};};
  const dgPointer=(target,type,x,y)=>target.dispatchEvent(new w.PointerEvent(type,{bubbles:true,cancelable:true,button:0,pointerId:1,pointerType:'mouse',...dgScreen(x,y)}));
  const dgPos=id=>{const m=dgEl(id).getAttribute('transform').match(/translate\(([-\d.]+) ([-\d.]+)\)/);return {x:+m[1],y:+m[2]};};
  const dgDrag=(x1,y1,x2,y2)=>{dgPointer(dgEl('dg-a').querySelector('.node-shape'),'pointerdown',x1,y1);dgPointer(q('#diagram'),'pointermove',(x1+x2)/2,(y1+y2)/2);dgPointer(q('#diagram'),'pointermove',x2,y2);dgPointer(q('#diagram'),'pointerup',x2,y2);};
  dgDrag(172.5,180,180,187.5);await sleep(30);
  const half=dgPos('dg-a');
  check(Math.abs(half.x-112.5)<0.01&&Math.abs(half.y-157.5)<0.01,`single node drag should snap to half of the 15-grid: ${JSON.stringify(half)}`);
  // 多选整体拖动：两个节点使用同一 7.5 偏移，且相对位置不变。
  dgEl('dg-a').dispatchEvent(new w.MouseEvent('click',{bubbles:true}));await sleep(60);
  const dgSel1=[...doc.querySelectorAll('#diagram .flow-node.selected')].map(node=>node.dataset.nodeId);
  dgEl('dg-b').dispatchEvent(new w.MouseEvent('click',{bubbles:true,shiftKey:true}));await sleep(60);
  const dgSel2=[...doc.querySelectorAll('#diagram .flow-node.selected')].map(node=>node.dataset.nodeId);
  check(dgSel2.length===2,`two nodes selected for group drag: first=${JSON.stringify(dgSel1)} second=${JSON.stringify(dgSel2)}`);
  dgDrag(180,187.5,187.5,195);await sleep(30);
  const groupA=dgPos('dg-a'),groupB=dgPos('dg-b');
  check(Math.abs(groupA.x-120)<0.01&&Math.abs(groupA.y-165)<0.01&&Math.abs(groupB.x-367.5)<0.01&&Math.abs(groupB.y-157.5)<0.01,`multi-select drag should use the same half-grid delta: a=${JSON.stringify(groupA)} b=${JSON.stringify(groupB)}`);
  check(q('#diagram .flow-node[data-node-id="dg-b"]').getAttribute('transform')!==null,'neighbor remains after group drag');
  // 真实指针抬起后浏览器还会派发一次 click；这里补上，避免 suppressCanvasClick 残留并吞掉后续测试的首次点击。
  q('#diagram').dispatchEvent(new w.MouseEvent('click',{bubbles:true}));await sleep(20);
  res.nodeDrag='single and multi-select node drags snap to half of the 15-grid (7.5) while creation/placement stays on the full grid';
 }
  q('#ai-context-select').value='agentFlow';q('#ai-context-select').dispatchEvent(new w.Event('change',{bubbles:true}));
 q('#ai-new-chat').click();await sleep(250);streamTest=true;send('滚动跟随测试');
 const chat=q('#chat-messages'),bottom=el=>el.scrollHeight-el.clientHeight-el.scrollTop<2;
 await wait(()=>progressCount>=2,'stream updates');const thought=q('.ai-pending .ai-thinking-reasoning');
 check(thought&&chat.scrollTop>100&&thought.scrollTop>100&&bottom(chat)&&bottom(thought),'initially follow both scrollers');
 // 高 DPI 下浏览器会量化 scrollTop；以实际落下的位置为基准，仍严格检查后续输出没有移动它。
 const move=(el,y)=>{el.scrollTop=y;el.dispatchEvent(new w.Event('scroll'));return el.scrollTop};
 const pausedChat=move(chat,45),pausedThought=move(thought,30),firstTick=progressCount;
 await wait(()=>progressCount>=firstTick+2,'continue output while reading');
 check(chat.scrollTop===pausedChat&&thought.scrollTop===pausedThought,`manual scroll must pause both (chat=${chat.scrollTop}/${pausedChat}, thought=${thought.scrollTop}/${pausedThought}, dpr=${w.devicePixelRatio})`);
 move(chat,chat.scrollHeight);const resumedTick=progressCount;
 await wait(()=>progressCount>=resumedTick+2,'resume outer scroll');
 check(bottom(chat)&&thought.scrollTop===pausedThought,'resume independently');
 move(thought,thought.scrollHeight);const finalChat=move(chat,55),lastTick=progressCount;
 await wait(()=>progressCount>=lastTick+2,'resume inner scroll');check(bottom(thought)&&chat.scrollTop===finalChat,'inner scroll follows again');
 finishStream({content:'完整结果\n\n'.repeat(150),reasoning:'step\n'.repeat(200)});
 await wait(()=>!q('.ai-pending')&&!q('.send-button').disabled,'stream final');
 check(chat.scrollTop===finalChat,'final response must preserve reading position');
 res.scroll='stream, manual pause, independent resume, final reply';
 {const availableGraph={format:'power-budget-flow',version:2,document:{title:'可用功率测试'},graph:{nodes:[
   {id:'ap-src',role:'positive',title:'电源',x:80,y:80,width:105,height:30,power:{outputVoltage:10,outputCurrent:10,outputVoltageMax:10,outputCurrentMax:10,ratedPower:80,maxPower:100,outputEfficiency:100}},
   {id:'ap-filter',role:'process',title:'输入滤波',x:260,y:80,width:135,height:60,power:{processLoad:false}},
   {id:'ap-target',role:'convert',title:'降压至3.3V',x:460,y:80,width:135,height:60,power:{outputVoltage:3.3,outputCurrent:2,outputVoltageMax:3.3,outputCurrentMax:2,outputConstant:true,outputEfficiency:80,outputEfficiencyMax:80}},
   {id:'ap-sib1',role:'process',title:'电机驱动',x:260,y:190,width:135,height:60,power:{processLoad:true,ratedPower:6,maxPower:10}},
   {id:'ap-5v',role:'convert',title:'降压至5V',x:80,y:190,width:135,height:60,power:{outputVoltage:5,outputCurrent:2,outputVoltageMax:5,outputCurrentMax:2,outputEfficiency:80,outputEfficiencyMax:80}},
   {id:'ap-host',role:'process',title:'上位机',x:80,y:300,width:105,height:30,power:{processLoad:true,ratedPower:5,maxPower:8}},
   {id:'ap-child',role:'process',title:'主控单片机',x:660,y:190,width:135,height:60,power:{processLoad:true,ratedPower:20,maxPower:30}},
  ],edges:[{from:'ap-src',to:'ap-filter'},{from:'ap-filter',to:'ap-target'},{from:'ap-filter',to:'ap-sib1'},{from:'ap-filter',to:'ap-5v'},{from:'ap-5v',to:'ap-host'},{from:'ap-target',to:'ap-child'}]}};
  debug.open(availableGraph,null,'available power');debug.power.select('ap-target');await sleep(80);
  const availablePanel=q('#pb-power-panel'),autoRows=[...availablePanel.querySelectorAll('.pb-power-auto-row')].map(row=>row.textContent.replace(/\s+/g,' ').trim());
  check(autoRows.includes('输入总功率 80.00 ~ 100.00 W')&&autoRows.includes('可用功率 60.00 ~ 80.00 W')&&autoRows.includes('旁路功率 20.00 W')&&!availablePanel.textContent.includes('输入功率（自动）'),`input total, available and bypass power rows: ${autoRows.join(' | ')}`);
  debug.power.select('ap-child');await sleep(60);
  const childRows=[...q('#pb-power-panel').querySelectorAll('.pb-power-auto-row')].map(row=>row.textContent.replace(/\s+/g,' ').trim());
  check(childRows.includes('输入总功率 6.60 W')&&childRows.includes('可用功率 6.60 W')&&childRows.includes('旁路功率 0.00 W'),`child node keeps its own input budget: ${childRows.join(' | ')}`);
  debug.open({format:'power-budget-flow',version:2,document:{title:'无输入功率测试'},graph:{nodes:[
   {id:'np-src',role:'positive',title:'电池',x:80,y:80,width:105,height:30},
   {id:'np-filter',role:'process',title:'输入滤波',x:260,y:80,width:135,height:60,power:{processLoad:false}},
   {id:'np-target',role:'convert',title:'降压至3.3V',x:460,y:80,width:135,height:60,power:{outputVoltage:3.3,outputCurrent:2,outputConstant:true}},
   {id:'np-sib',role:'process',title:'旁路负载',x:260,y:190,width:135,height:60,power:{processLoad:true,maxPower:12}},
  ],edges:[{from:'np-src',to:'np-filter'},{from:'np-filter',to:'np-target'},{from:'np-filter',to:'np-sib'}]}},null,'no input power');debug.power.select('np-target');await sleep(80);
  const noInputRows=[...q('#pb-power-panel').querySelectorAll('.pb-power-auto-row')].map(row=>row.textContent.replace(/\s+/g,' ').trim());
  check(noInputRows.includes('输入总功率 --')&&!noInputRows.some(text=>text.startsWith('可用功率'))&&noInputRows.includes('旁路功率 12.00 W'),`empty battery hides available power but still shows bypass power: ${noInputRows.join(' | ')}`);
  res.powerAvailable='输入总功率更名；有输入功率时显示可用功率（输入总功率 − 同上游其他输出支路最大需求）；新增旁路功率；无电池参数（输入功率为 --/0）时隐藏可用功率但仍显示旁路功率';}
 // 1.2.6/1.2.7：负载琥珀角标；悬停只让非路径节点/连线渐隐到 85%，路径保持原样（不金色高亮、不流动）；点击选中负载后才金色高亮并持续流动，多选可见多路流动
 {
  q('[data-tool="select"]').click();await sleep(60);
  debug.apply({nodes:[
   {id:'hl_src',role:'positive',title:'动力电池',x:80,y:70,width:105,height:30},
   {id:'hl_protect',role:'convert',title:'防反接保护',x:250,y:70,width:135,height:45},
   {id:'hl_filter',role:'process',title:'输入滤波',x:430,y:70,width:135,height:60,power:{processLoad:false}},
   {id:'hl_buck',role:'convert',title:'降压至3.3V',x:620,y:70,width:135,height:45},
   {id:'hl_load',role:'process',title:'主控单片机',x:640,y:220,width:135,height:60,power:{processLoad:true}},
   {id:'hl_sibling',role:'process',title:'外设',x:470,y:220,width:135,height:60,power:{processLoad:true}},
   {id:'hl_other',role:'process',title:'旁路负载',x:900,y:220,width:135,height:60,power:{processLoad:true}},
   {id:'hl_direct',role:'process',title:'直接负载',x:920,y:400,width:135,height:60,power:{processLoad:true}},
   {id:'hl_ground',role:'ground',title:'GND · 3.3V 参考地',x:430,y:170,width:420,height:160},
   {id:'hl_pgnd',role:'ground',title:'PGND · 功率地',x:880,y:170,width:190,height:160},
   {id:'hl_neg',role:'negative',title:'负极回流',x:700,y:380,width:105,height:30},
  ],edges:[
   {from:'hl_src',to:'hl_protect'},{from:'hl_protect',to:'hl_filter'},{from:'hl_filter',to:'hl_buck'},{from:'hl_buck',to:'hl_load'},
   {from:'hl_filter',to:'hl_sibling'},{from:'hl_filter',to:'hl_other'},{from:'hl_ground',to:'hl_neg'},
   {from:'hl_buck',to:'hl_direct'},{from:'hl_direct',to:'hl_neg'},
  ]},null,'load hover linkage');
  await sleep(220);debug.connection.select(null);await sleep(60);
  const hnode=id=>q(`.flow-node[data-node-id="${id}"]`);
  const hwire=(from,to)=>[...doc.querySelectorAll('.wire[data-connection-id]')].find(wire=>wire.dataset.from===from&&wire.dataset.to===to);
  check(hnode('hl_load').querySelectorAll(':scope > .load-mark').length===1&&hnode('hl_sibling').querySelectorAll(':scope > .load-mark').length===1&&hnode('hl_other').querySelectorAll(':scope > .load-mark').length===1&&!hnode('hl_filter').querySelector('.load-mark')&&!hnode('hl_protect').querySelector('.load-mark'),'only load process nodes show the left-top red triangle');
  const loadMarkColor=w.getComputedStyle(hnode('hl_load').querySelector('.load-mark')).fill;check(loadMarkColor==='rgb(229, 169, 60)',`load marker uses amber yellow fill: ${loadMarkColor}`);
  const hoverPathNodes=['hl_src','hl_protect','hl_filter','hl_buck','hl_load','hl_ground','hl_neg'],hoverOffNodes=['hl_sibling','hl_other','hl_pgnd'];
  const hoverPathWires=[['hl_src','hl_protect'],['hl_protect','hl_filter'],['hl_filter','hl_buck'],['hl_buck','hl_load'],['hl_ground','hl_neg']],hoverOffWires=[['hl_filter','hl_sibling'],['hl_filter','hl_other']];
  const flowOf=wire=>w.getComputedStyle(wire).animationName,dashOf=wire=>w.getComputedStyle(wire).strokeDasharray;
  const blankClick=(x,y)=>{const p=q('#diagram').createSVGPoint();p.x=x;p.y=y;const s=p.matrixTransform(q('#diagram').getScreenCTM());q('#diagram').dispatchEvent(new w.MouseEvent('click',{bubbles:true,clientX:s.x,clientY:s.y}))};
  hnode('hl_load').querySelector('.node-shape').dispatchEvent(new w.PointerEvent('pointermove',{bubbles:true}));
  await wait(()=>q('#diagram').classList.contains('is-linkage-active')&&q('#diagram').dataset.linkageLoad==='hl_load','hovering a load activates linkage display');
  check(hoverPathNodes.every(id=>hnode(id).classList.contains('is-linkage-keep')&&!hnode(id).classList.contains('is-linkage-path'))&&hoverOffNodes.every(id=>!hnode(id).classList.contains('is-linkage-keep')&&!hnode(id).classList.contains('is-linkage-path')),'load hover keeps path nodes unfaded without adding gold path highlight');
  check(hoverPathWires.every(([a,b])=>hwire(a,b)?.classList.contains('is-linkage-keep')&&!hwire(a,b)?.classList.contains('is-linkage-path'))&&hoverOffWires.every(([a,b])=>!hwire(a,b)?.classList.contains('is-linkage-keep')&&!hwire(a,b)?.classList.contains('is-linkage-path')),'load hover keeps path wires unfaded without adding highlight class');
  // 悬停只渐隐非路径元素：路径保持默认外观，不出现高亮色、流动动画或虚线
  const hoverDefaultWireStroke=w.getComputedStyle(hwire('hl_filter','hl_sibling')).stroke,hoverDefaultNodeStroke=w.getComputedStyle(hnode('hl_other').querySelector('.node-shape')).stroke,hoverDefaultGroundStroke=w.getComputedStyle(hnode('hl_pgnd').querySelector('.network-box')).stroke;
  check(hoverPathWires.every(([a,b])=>w.getComputedStyle(hwire(a,b)).stroke===hoverDefaultWireStroke&&flowOf(hwire(a,b))==='none'&&dashOf(hwire(a,b))==='none'),'hover path wires keep normal color without gold highlight or flow animation');
  check(['hl_src','hl_protect','hl_filter','hl_buck','hl_neg'].every(id=>w.getComputedStyle(hnode(id).querySelector('.node-shape')).stroke===hoverDefaultNodeStroke)&&w.getComputedStyle(hnode('hl_ground').querySelector('.network-box')).stroke===hoverDefaultGroundStroke,'hover path nodes and ground container keep normal outline instead of gold path highlight');
  const priorTheme=doc.documentElement.dataset.theme||'light';doc.documentElement.dataset.theme='dark';await sleep(80);
  check(w.getComputedStyle(hnode('hl_src').querySelector('.node-shape')).fill===w.getComputedStyle(hnode('hl_sibling').querySelector('.node-shape')).fill&&w.getComputedStyle(hnode('hl_src').querySelector('.node-shape')).stroke===w.getComputedStyle(hnode('hl_sibling').querySelector('.node-shape')).stroke&&w.getComputedStyle(hnode('hl_ground').querySelector('.network-box')).fill===w.getComputedStyle(hnode('hl_pgnd').querySelector('.network-box')).fill&&w.getComputedStyle(hnode('hl_ground').querySelector('.network-box')).stroke===w.getComputedStyle(hnode('hl_pgnd').querySelector('.network-box')).stroke,'dark-mode hover keeps default dark fills and outlines without highlight overrides');
  doc.documentElement.dataset.theme=priorTheme;await sleep(80);
  await sleep(500);
  check(w.getComputedStyle(hnode('hl_src')).transitionDuration.split(',')[0].trim()!=='0s'&&w.getComputedStyle(hwire('hl_src','hl_protect')).transitionDuration.split(',')[0].trim()!=='0s','node and wire opacity changes are transitioned');
  const linkageTransitionOff=doc.createElement('style');linkageTransitionOff.textContent='.flow-node,.wire{transition:none!important}';doc.head.append(linkageTransitionOff);await sleep(40);
  const hoverOpacity=el=>Number(w.getComputedStyle(el).opacity);
  check(hoverOpacity(hnode('hl_src'))>0.98&&hoverOpacity(hnode('hl_load'))>0.98&&hoverOpacity(hnode('hl_ground'))>0.98&&Math.abs(hoverOpacity(hnode('hl_sibling'))-0.85)<0.02&&Math.abs(hoverOpacity(hnode('hl_pgnd'))-0.85)<0.02,`path nodes stay full while other nodes fade to 85%: src=${hoverOpacity(hnode('hl_src'))} load=${hoverOpacity(hnode('hl_load'))} ground=${hoverOpacity(hnode('hl_ground'))} sibling=${hoverOpacity(hnode('hl_sibling'))} pgnd=${hoverOpacity(hnode('hl_pgnd'))}`);
  check(Math.abs(hoverOpacity(hwire('hl_filter','hl_sibling'))-0.85)<0.02&&Math.abs(hoverOpacity(hwire('hl_src','hl_protect'))-1)<0.02,'non-path wires fade to 85% while path wires stay full');
  doc.documentElement.dataset.theme='light';await sleep(80);
  // 点击选中负载 → 触发持续流动动画
  hnode('hl_load').dispatchEvent(new w.MouseEvent('click',{bubbles:true}));await sleep(80);
  check(hnode('hl_load').classList.contains('selected')&&hnode('hl_load').classList.contains('is-linkage-path')&&hnode('hl_buck').classList.contains('is-linkage-path'),'selecting the hovered load keeps its cyan selected state and path highlight');
  const hoverSelectedFill=w.getComputedStyle(hnode('hl_load').querySelector('.node-shape')).fill,hoverOtherFill=w.getComputedStyle(hnode('hl_buck').querySelector('.node-shape')).fill;
  check(hoverSelectedFill==='rgb(230, 249, 250)'&&hoverSelectedFill!==hoverOtherFill,'selected load keeps its cyan selection fill instead of the light path fill');
  check(q('#diagram').classList.contains('is-linkage-flow')&&hoverPathWires.every(([a,b])=>flowOf(hwire(a,b)).includes('pb-linkage-flow')&&parseFloat(w.getComputedStyle(hwire(a,b)).animationDuration)>=2&&dashOf(hwire(a,b))!=='none')&&hoverOffWires.every(([a,b])=>flowOf(hwire(a,b))==='none'),'clicking the load starts the slowed animated flow only on its path wires');
  // 鼠标移开（pointerleave）→ 流动、高亮与 85% 渐隐全部保持
  q('#diagram').dispatchEvent(new w.PointerEvent('pointerleave',{bubbles:false}));
  await sleep(80);
  check(q('#diagram').classList.contains('is-linkage-active')&&q('#diagram').classList.contains('is-linkage-flow')&&q('#diagram').dataset.linkageLoad==='hl_load'&&hnode('hl_load').classList.contains('selected'),'the clicked load stays selected and its linkage persists after the pointer leaves');
  check(hoverPathWires.every(([a,b])=>flowOf(hwire(a,b)).includes('pb-linkage-flow'))&&hoverOffWires.every(([a,b])=>flowOf(hwire(a,b))==='none')&&Math.abs(hoverOpacity(hnode('hl_sibling'))-0.85)<0.02,'flow animation and 85% dimming persist with the pointer away');
  // 悬停另一颗负载（未点击）：其路径只做高亮，不得被选中负载的流动动画波及
  hnode('hl_sibling').querySelector('.node-shape').dispatchEvent(new w.PointerEvent('pointermove',{bubbles:true}));
  await wait(()=>q('#diagram').dataset.linkageLoad==='hl_sibling'&&hnode('hl_sibling').classList.contains('is-linkage-keep')&&!hnode('hl_sibling').classList.contains('is-linkage-path'),'hovering another load previews its path without highlight');
  check(hwire('hl_filter','hl_sibling')?.classList.contains('is-linkage-keep')&&!hwire('hl_filter','hl_sibling')?.classList.contains('is-linkage-path')&&flowOf(hwire('hl_filter','hl_sibling'))==='none'&&dashOf(hwire('hl_filter','hl_sibling'))==='none','hovering another load keeps its path normal and must not animate it');
  check(hnode('hl_load').classList.contains('is-linkage-path')&&flowOf(hwire('hl_buck','hl_load')).includes('pb-linkage-flow'),'the selected load keeps its highlighted flow while another load is only hovered');
  q('#diagram').dispatchEvent(new w.PointerEvent('pointerleave',{bubbles:false}));
  await sleep(60);
  check(flowOf(hwire('hl_buck','hl_load')).includes('pb-linkage-flow')&&!hwire('hl_filter','hl_sibling')?.classList.contains('is-linkage-keep')&&!hwire('hl_filter','hl_sibling')?.classList.contains('is-linkage-path')&&!hwire('hl_filter','hl_sibling')?.classList.contains('is-linkage-flow')&&!hnode('hl_sibling').classList.contains('is-linkage-keep'),'hover preview clears while the selected load keeps flowing');
  // Shift+点击第二个负载 → 两路流动同时进行
  hnode('hl_sibling').dispatchEvent(new w.MouseEvent('click',{bubbles:true,shiftKey:true}));await sleep(80);
  check(hnode('hl_load').classList.contains('selected')&&hnode('hl_sibling').classList.contains('selected'),'shift-click adds the second load to the selection');
  check(flowOf(hwire('hl_filter','hl_sibling')).includes('pb-linkage-flow')&&flowOf(hwire('hl_buck','hl_load')).includes('pb-linkage-flow')&&flowOf(hwire('hl_filter','hl_other'))==='none','two selected loads show two simultaneous flow paths');
  // Shift+点击取消 hl_load → 只剩 sibling 一路流动
  hnode('hl_load').dispatchEvent(new w.MouseEvent('click',{bubbles:true,shiftKey:true}));await sleep(80);
  check(!hnode('hl_load').classList.contains('selected')&&hnode('hl_sibling').classList.contains('selected')&&flowOf(hwire('hl_buck','hl_load'))==='none'&&flowOf(hwire('hl_filter','hl_sibling')).includes('pb-linkage-flow'),'deselecting one load stops its flow while the other keeps flowing');
  // 点击空白画布清除选择 → 联动与流动全部结束
  blankClick(150,560);await sleep(80);
  check(!hnode('hl_sibling').classList.contains('selected')&&!q('#diagram').classList.contains('is-linkage-active')&&!q('#diagram').classList.contains('is-linkage-flow')&&!q('#diagram .is-linkage-path')&&!q('#diagram .is-linkage-keep')&&!q('#diagram').dataset.linkageLoad,'clicking blank canvas clears the selection and stops all linkage and flow');
  await sleep(500);
  check(hoverOpacity(hnode('hl_sibling'))>0.98&&hoverOpacity(hwire('hl_filter','hl_sibling'))>0.98&&flowOf(hwire('hl_src','hl_protect'))==='none','after clearing, nodes/wires return to full opacity and the flow stops');
  linkageTransitionOff.remove();
  // 直接接负极的负载：悬停仍只高亮不流动
  hnode('hl_direct').querySelector('.node-shape').dispatchEvent(new w.PointerEvent('pointermove',{bubbles:true}));
  await wait(()=>q('#diagram').dataset.linkageLoad==='hl_direct','hovering a directly grounded load activates linkage');
  check(['hl_src','hl_protect','hl_filter','hl_buck','hl_direct','hl_neg'].every(id=>hnode(id).classList.contains('is-linkage-keep')&&!hnode(id).classList.contains('is-linkage-path'))&&!hnode('hl_ground').classList.contains('is-linkage-keep')&&hwire('hl_direct','hl_neg')?.classList.contains('is-linkage-keep')&&!hwire('hl_direct','hl_neg')?.classList.contains('is-linkage-path'),'direct wire from a load node to negative is recognized as unfaded return path without hover highlight');
  check(flowOf(hwire('hl_direct','hl_neg'))==='none'&&dashOf(hwire('hl_direct','hl_neg'))==='none','hover preview does not animate the direct return wire');
  q('#diagram').dispatchEvent(new w.PointerEvent('pointerleave',{bubbles:false}));
  await wait(()=>!q('#diagram').classList.contains('is-linkage-active')&&!q('#diagram .is-linkage-keep'),'direct-load hover clears on leave');
  doc.documentElement.dataset.theme=priorTheme;await sleep(80);
  debug.power.select(null);await sleep(60);
  res.linkage='load corner marker; hover only dims non-path nodes/wires to 85%, path nodes/wires keep normal appearance without gold highlight or animation; clicking a load starts persistent gold highlight and flow that survives pointer leave; shift-click stacks loads for simultaneous multi-path flow; blank click clears everything; dark mode keeps dark fills';
 }
 {const persisted=JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}');check(persisted.designRangeMode==='tree','persisted tree range stored');
  frame.contentWindow.location.reload();await wait(()=>frame.contentWindow.powerBudgetDebug&&frame.contentWindow.document!==doc&&frame.contentWindow.document.querySelector('#ai-dashboard'),'reload app for settings');await sleep(800);
  const rw=frame.contentWindow,rq=selector=>rw.document.querySelector(selector);
  if(rq('#ai-panel').hidden)rq('#toggle-ai').click();await sleep(200);
  rq('#ai-context-select').value='fullAccess';rq('#ai-context-select').dispatchEvent(new rw.Event('change',{bubbles:true}));
  await wait(()=>!rq('#ai-design-scope').hidden,'reload full-access design scope');await sleep(100);
  if(!rq('#ai-dashboard').open)rq('#ai-dashboard summary').click();await sleep(40);
  check(rq('.ai-design-range-option[data-ai-design-range="tree"]').getAttribute('aria-checked')==='true'&&rq('#ai-design-scope').textContent==='全树','persisted design range restored after reload');
  const beforeScopeRect=rq('#ai-design-scope').getBoundingClientRect();
  rq('.ai-design-range-option[data-ai-design-range="auto"]').click();await sleep(40);
  rw.powerBudgetDebug.open({format:'power-budget-flow',version:2,document:{title:'范围截断测试'},graph:{nodes:[{id:'scope-long',role:'process',title:'滤波电路芯片组',x:80,y:80,width:135,height:60}],edges:[]}},null,'scope truncation');await sleep(80);
  rw.powerBudgetDebug.power.select('scope-long');await sleep(60);
  const scopeText=rq('#ai-design-scope').textContent,afterScopeRect=rq('#ai-design-scope').getBoundingClientRect(),expectedScopeText='滤波电路芯片…';
  check(scopeText===expectedScopeText&&Array.from(scopeText).length<=7&&rq('#ai-design-scope').title.includes('滤波电路芯片组')&&Math.abs(afterScopeRect.left-beforeScopeRect.left)<0.5&&Math.abs(afterScopeRect.width-beforeScopeRect.width)<0.5,`scope should keep a fixed-width left-aligned slot and show max 6 chars plus ellipsis: text=${scopeText} expected=${expectedScopeText} before=${JSON.stringify(beforeScopeRect)} after=${JSON.stringify(afterScopeRect)} title=${rq('#ai-design-scope').title}`);
  res.designRange='follow/tree in dashboard, fixed 6-char scope slot left of compact High, copy/send right-aligned, persisted across reload';}
 {const rw2=frame.contentWindow,rq2=selector=>rw2.document.querySelector(selector),debug2=rw2.powerBudgetDebug;
  const localPayload=title=>({format:'power-budget-flow',version:2,document:{title},graph:{nodes:[{id:'local-node',role:'process',title:'本地负载',x:80,y:80,width:135,height:60,description:title+' 原始描述'}],edges:[]}});
  const alphaPath='C:\\mock-docs\\alpha.powerbudget.json',betaPath='C:\\mock-docs\\beta.powerbudget.json';
  const findLocalTab=title=>[...rw2.document.querySelectorAll('#tabs .tab')].find(tab=>tab.querySelector('.tab-title')?.textContent===title);
  let localEditSeq=0;
  const markLocalDirty=async title=>{const tab=findLocalTab(title);check(Boolean(tab),'local flowchart tab exists: '+title);tab.click();await sleep(60);debug2.power.select('local-node');await sleep(30);const input=rq2('#node-description-input');check(Boolean(input),'local flowchart description input');input.value=title+' 已编辑 '+(++localEditSeq);input.dispatchEvent(new rw2.Event('change',{bubbles:true}));await sleep(60);};
  debug2.open(localPayload('LocalAlpha'),alphaPath,'LocalAlpha',false);await sleep(60);
  debug2.open(localPayload('LocalBeta'),betaPath,'LocalBeta',false);await sleep(60);
  await markLocalDirty('LocalAlpha');await markLocalDirty('LocalBeta');
  rq2('.new-tab').click();await sleep(60);const unsavedTitle=rq2('.tab.active .tab-title').textContent;
  const saveStart1=saveFlowCalls.length;
  rq2('#diagram').dispatchEvent(new rw2.KeyboardEvent('keydown',{key:'s',code:'KeyS',ctrlKey:true,bubbles:true,cancelable:true}));
  await wait(()=>saveFlowCalls.length>=saveStart1+3,'save all local tabs plus active unsaved picker');await sleep(160);
  const save1=saveFlowCalls.slice(saveStart1);
  check(save1.length===3&&save1[0].requestedPath===alphaPath&&save1[1].requestedPath===betaPath&&save1[2].requestedPath===null&&save1[2].title===unsavedTitle&&JSON.parse(save1[0].content).document.title==='LocalAlpha'&&JSON.parse(save1[1].content).document.title==='LocalBeta'&&JSON.parse(save1[0].content).graph.nodes[0].description.includes('已编辑')&&JSON.parse(save1[1].content).graph.nodes[0].description.includes('已编辑'),`Ctrl+S on unsaved tab should save dirty local tabs and then ask for the active tab path: ${JSON.stringify(save1.map(call=>({path:call.requestedPath,title:call.title})))}`);
  await wait(()=>rq2('#tabs .tab-dirty')===null,'all tabs clean after save all');const toast1=rq2('#toast').textContent;
  check(toast1.includes('已保存 3 张流程图')&&!/尚未保存|未保存到本地/.test(toast1),'save-all summary must not warn about unsaved non-local tabs: '+toast1);
  rq2('.new-tab').click();await sleep(60);const skippedTitle=rq2('.tab.active .tab-title').textContent;
  await markLocalDirty('LocalAlpha');await markLocalDirty('LocalBeta');
  const saveStart2=saveFlowCalls.length;
  rq2('#diagram').dispatchEvent(new rw2.KeyboardEvent('keydown',{key:'s',code:'KeyS',ctrlKey:true,bubbles:true,cancelable:true}));
  await wait(()=>saveFlowCalls.length>=saveStart2+2,'save local dirty tabs only');await sleep(160);
  const save2=saveFlowCalls.slice(saveStart2);
  check(save2.length===2&&save2.map(call=>call.requestedPath).sort().join('|')===[alphaPath,betaPath].sort().join('|')&&!save2.some(call=>call.title===skippedTitle||call.requestedPath===null),`Ctrl+S on a local tab should save only local dirty tabs and skip non-local tabs silently: ${JSON.stringify(save2.map(call=>({path:call.requestedPath,title:call.title})))}`);
  check(rq2('.tab.active .tab-title').textContent==='LocalBeta'&&Boolean(findLocalTab('LocalBeta'))&&!findLocalTab('LocalAlpha').querySelector('.tab-dirty')&&!findLocalTab('LocalBeta').querySelector('.tab-dirty')&&Boolean(findLocalTab(skippedTitle)?.querySelector('.tab-dirty')),'local tabs clean, non-local skipped tab keeps dirty star, active tab unchanged');
  const toast2=rq2('#toast').textContent;check(toast2.includes('已保存 2 张流程图')&&!/尚未保存|未保存到本地/.test(toast2),'batch save must not show unsaved-local warning: '+toast2);
  check(Boolean(rq2('#diagram .flow-node.selected')),'active selection restored after background tab saves');
  res.saveAll='Ctrl+S saves every dirty local flowchart; an active unsaved flowchart opens the picker after local saves; non-local inactive tabs are skipped without a warning; multiple saves are summarized and active selection remains';}
 { // 1.3.3：历史对话最多保留 25 条，且每次请求只携带最近 25 条消息。
  const fixture=[];for(let i=0;i<25;i++){const count=i===0?30:2,messages=[];for(let j=0;j<count;j++)messages.push({role:j%2===0?'user':'assistant',content:`HIST_${i}_MSG_${j}`});const stamp=new Date(Date.UTC(2026,0,1,0,i===0?59:i)).toISOString();fixture.push({id:'hist-'+i,title:'历史对话 '+i,createdAt:stamp,updatedAt:stamp,contextType:'agentFlow',messages});}
  historyFixture=fixture;
  frame.contentWindow.location.reload();await wait(()=>frame.contentWindow.powerBudgetDebug&&frame.contentWindow.document!==doc&&frame.contentWindow.document.querySelector('#toggle-ai'),'reload for history');await sleep(800);
  const hw=frame.contentWindow,hd=hw.document,hq=s=>hd.querySelector(s);
  if(hq('#ai-panel').hidden)hq('#toggle-ai').click();
  await wait(()=>!hq('#ai-panel').hidden&&hq('#chat-messages')&&hq('#chat-messages').textContent.includes('HIST_0_MSG_29'),'latest history conversation opens');await sleep(200);
  hq('#ai-history-button').click();await wait(()=>!hq('#ai-history-modal').hidden,'open history modal');await sleep(120);
  check(hq('#ai-history-list').children.length===25&&hq('#ai-history-note').textContent.includes('当前工程历史对话已达 25 条')&&!hq('#ai-history-note').textContent.includes('30 条'),'history modal lists 25 records and reports the 25-conversation limit');
  hq('#ai-history-close-footer').click();await wait(()=>hq('#ai-history-modal').hidden,'close history modal');await sleep(80);
  const histCalls=chats.length;
  hq('#ai-new-chat').click();await wait(()=>!hq('#ai-history-modal').hidden&&hq('#ai-history-note').textContent.includes('已达 25 条'),'history limit blocks new conversation');await sleep(80);
  check(hq('#ai-history-note').textContent.includes('删除至少 1 条')&&hq('#toast').textContent.includes('历史对话已达 25 条'),'25-history limit prompts the user to free a slot');
  hq('#ai-history-close-footer').click();await wait(()=>hq('#ai-history-modal').hidden,'close limit modal');await sleep(80);
  streamTest=false;replies.length=0;replies.push(['flow',tree]);
  hq('#chat-input').value='窗口测试';hq('#chat-form').dispatchEvent(new hw.Event('submit',{bubbles:true,cancelable:true}));
  await wait(()=>chats.length===histCalls+1,'history request after reload');await wait(()=>!hq('.send-button').disabled&&!hq('.ai-pending'),'history window reply final');await sleep(250);
  const win=chats.at(-1).messages||[];
  check(win.length===25&&win[0].content==='HIST_0_MSG_6'&&win[23].content==='HIST_0_MSG_29'&&win[24].role==='user'&&win[24].content==='窗口测试'&&!win.some(message=>String(message.content).includes('HIST_0_MSG_5')),`request window must send only the latest 25 messages: len=${win.length}, first=${win[0]?.content}, last=${win[24]?.content}`);
  hq('#ai-history-button').click();await wait(()=>!hq('#ai-history-modal').hidden&&hq('#ai-history-list').children.length===25,'history modal before delete');await sleep(100);
  const askDelete=hq('#ai-history-list [data-ai-history-action="ask-delete"]');check(Boolean(askDelete),'history delete button exists');askDelete.click();
  await wait(()=>hq('#ai-history-list [data-ai-history-action="confirm-delete"]'),'confirm history delete');hq('#ai-history-list [data-ai-history-action="confirm-delete"]').click();
  await wait(()=>hq('#ai-history-list').children.length===24&&hq('#ai-history-note').textContent.includes('最多保存 25 条，当前 24 条'),'history limit updated after delete');await sleep(100);
  check(hq('#ai-history-note').textContent.includes('仅显示当前工程的历史对话')&&!hq('#ai-history-note').classList.contains('warning'),'24-record history keeps the 25-record limit note without warning');
  res.limits='default search rounds 15/25; 25 history records; latest 25 messages per request';}
 res.ok=true;res.steps=['PCB info + power trace width','tree','select alternate','cancel','apply','brief','template','auto check','locate','recheck','AI draft','pending','scope guard','mixed retry','custom search','preserve accepted','tree only','two-node apply','skip MOS','Shift add/remove','whole-tree reads','return preview and confirm','shared connector','collapse and auto-bind','core code ordering','cancel on page switch','error follow-up','frame cancel','full description first line','compact dashboard toolbar','always-on auto-task','theme switching','wire colors and hit area','ground split + GND return + non-blocking parameter notice','Ctrl+C/V copy nodes'];
}catch(e){res.error=String(e.stack||e);res.panel=doc?.querySelector('#pb-ds-status')?.textContent;res.log=doc?.querySelector('#chat-messages')?.textContent.slice(-240)}document.querySelector('#results').textContent=JSON.stringify(res)})();
</script>'''
PAGE = (PAGE.replace('__PDF_B64__', PDF_B64)
        .replace('__LOCAL_PDF_B64__', make_minimal_pdf(b'Typical LOCAL_ONLY VIN', b'Local Pin 1 FB'))
        .replace('__FOREIGN_PDF_B64__', make_minimal_pdf(b'Typical FOREIGN_ONLY VIN', b'Foreign Pin 1 FB'))
        .replace('__PACKAGED__', json.dumps(bool(os.environ.get('PB_PACKAGE')))))


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/':
            body, mime = PAGE.encode(), 'text/html'
        elif path in ('/iframe/index.html', '/iframe/editor.js', '/iframe/editor.css', '/iframe/markdown-it.min.js',
                      '/iframe/pdf-reader.js', '/iframe/datasheet-panel.js', '/iframe/skill-package.js', '/iframe/design-review.js', '/images/logo.png'):
            if os.environ.get('PB_PACKAGE'):
                with zipfile.ZipFile(os.environ['PB_PACKAGE']) as archive:
                    body = archive.read(path[1:])
            else:
                body = (ROOT / path[1:]).read_bytes()
            mime = {'.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png'}[Path(path).suffix]
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', mime + '; charset=utf-8')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    browser = os.environ.get('PB_BROWSER', r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            output = subprocess.run([browser, '--user-data-dir=' + profile, '--headless=new', '--no-first-run', '--disable-gpu',
                                     '--disable-background-networking', '--virtual-time-budget=60000', '--dump-dom',
                                     f'http://127.0.0.1:{server.server_port}/'], capture_output=True, timeout=90, check=True)
        finally:
            server.shutdown()
        match = re.search(r'<pre id="results">(.*?)</pre>', output.stdout.decode('utf8', 'replace'), re.S)
        assert match and match.group(1), 'No UI result'
        result = json.loads(html.unescape(match.group(1)))
        print(result)
        assert result.get('ok')
        if os.environ.get('PB_PACKAGE'):
            assert result.get('realPdf')
