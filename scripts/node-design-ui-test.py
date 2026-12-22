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


def make_minimal_pdf():
    """Build a byte-accurate two-page PDF with Helvetica text, no third-party deps."""
    stream1 = b'BT /F1 18 Tf 20 320 Td (Typical Application VIN) Tj ET'
    stream2 = b'BT /F1 18 Tf 20 320 Td (Pin 1 FB) Tj ET'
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
const PDF_B64='__PDF_B64__';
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
const calls=[],previews=[],discards=[],chats=[],snapshots=[],checks=[],locations=[];let confirmed=false,reads=0,planValidationError='';
const dsDocs=new Map(),dsFigures=new Map(),dsSaved=[],dsAccess=[],sentPages=[];let dsVision={baseUrl:'',model:'',configured:false,hasApiKey:false};
const dsHost=p=>{const key=(p.model||'')+'\u0000'+(p.supplierId||'');
 if(p.projectId!=='p')throw Error('missing project scope');
 if(p.action==='search')return {results:[{title:'候选',url:'https://example.org/tps.pdf',snippet:'测试'}]};
 const list=()=>[...dsDocs.keys()].filter(k=>k.startsWith(key+'\u0000')).map(k=>{const v=dsDocs.get(k),fig=dsFigures.get(k)||{};return {...v,figurePages:Object.keys(fig).map(Number)}});
 if(p.action==='list')return list();
 if(p.action==='save'){const id=p.id||('doc-'+dsDocs.size);const meta={id,title:p.title,pageCount:p.pages.length,readablePages:p.pages.filter(t=>String(t).trim()).length,allowAi:true,updatedAt:new Date().toISOString(),figurePages:[],sizeBytes:Math.round(p.base64.length*3/4),indexedChars:p.pages.join('').length,source:p.url?'url':'local',url:p.url,revision:p.revision};dsDocs.set(key+'\u0000'+id,{...meta,pages:p.pages,base64:p.base64});dsSaved.push(meta);return meta;}
 if(p.action==='pdf'){const v=dsDocs.get(key+'\u0000'+p.id);return v?v.base64:'';}
 if(p.action==='access'){const k=key+'\u0000'+p.id,v=dsDocs.get(k);v.allowAi=p.allowAi===true;dsAccess.push({id:p.id,allowAi:p.allowAi});return {...v,allowAi:v.allowAi};}
 if(p.action==='delete'){dsDocs.delete(key+'\u0000'+p.id);return true;}
 if(p.action==='download')return {base64:PDF_B64,title:'tps-download.pdf',url:'https://example.org/tps.pdf'};
 if(p.action==='library')return {links:['https://example.org/tps.pdf'],note:'已找到入口，尚未读取 PDF 正文。'};
 if(p.action==='visionConfig')return dsVision;
 if(p.action==='saveVisionConfig'){dsVision={baseUrl:p.baseUrl||'',model:p.model||'',configured:false,hasApiKey:false};return dsVision;}
 if(p.action==='figure'){sentPages.push(p);const k=key+'\u0000'+p.id,fig=dsFigures.get(k)||{},summary='典型应用电路 VIN→VOUT';fig[p.page]=summary;dsFigures.set(k,fig);return {summary,meta:list().find(m=>m.id===p.id)};}
 if(p.action==='query'){const v=dsDocs.get(key+'\u0000'+p.id);if(!v)return {id:p.id,title:'',pageCount:0,pages:[]};
  const tool=p.request&&p.request.tool;
  if(tool==='readDatasheetFigure')return {pages:[{page:p.request.page,figure:dsFigures.get(key+'\u0000'+p.id)?.[p.request.page]}]};
  if(tool==='searchDatasheetContent')return {pages:v.pages.map((text,i)=>({page:i+1,text})).filter(r=>r.text.includes(p.request.keywords[0]))};
  if(tool==='readDatasheet')return {id:p.id,title:v.title,pageCount:v.pageCount,pages:v.pages.slice(0,3).map((t,i)=>({page:i+1,text:String(t).slice(0,1400),source:String(t).trim()?'text':'none'})),note:''};
  if(tool==='getDeviceKnowledge'){const items=[];v.pages.forEach((t,i)=>{if(/typical/i.test(String(t)))items.push({topic:'典型应用',page:i+1,text:String(t),source:'text'});});return {id:p.id,title:v.title,pageCount:v.pageCount,pages:items.map(i=>({page:i.page,text:i.text,source:'text'})),knowledge:items,note:'以下为原文节选'};}
  return {id:p.id,title:v.title,pageCount:v.pageCount,pages:[],note:'no match'};}
 return {};};
 let selectionIds=[], selectionPage='pg', collapsedCount=0, restoredCount=0;
 const clone=x=>JSON.parse(JSON.stringify(x));
window.powerBudgetHost={async invoke(m,p){switch(m){
 case 'startupLoad':return {projectId:'p',projectName:'test',bound:false,flowcharts:[]};
 case 'status':return {context:clone(page),revision:1};
 case 'context':return clone(page);
 case 'load':return {revision:1};
 case 'aiGetConfig':return {configured:true,hasApiKey:true,model:'mock',baseUrl:'https://example.test',capabilities:{}};
 case 'aiGetSkills':case 'aiGetHistory':case 'getFlowSamples': return [];
 case 'aiSaveHistory':return p.conversations;
 case 'aiChat':{chats.push(p);const [kind,reply]=replies.shift();return {content:'```powerbudget-'+kind+'\n'+JSON.stringify(reply)+'\n```'};}
 case 'readSchematicSnapshot':reads++;return {components:[],wires:[{primitiveId:'wire',line:[[0,0],[4,0]],net:'OLD_LONG'}],netFlags:[]};
 case 'renameSchematicNets':check(p.wires[0].net==='OLD_LONG'&&p.renames[0].to==='NEW','rename input');return {applied:p.renames,warnings:[],summary:'改名后网表核对一致，全图 DRC：0 个错误'};
 case 'validateCircuitBindings':return {results:[]};
 case 'openFlowchartBoardSchematic':return {opened:true,context:clone(page),target:clone(page)};
 case 'save':snapshots.push(clone(p.graph));return true;
 case 'search':{searches.push(p.keyword);const names={C1:'MCU1',C2:'MCU2',C4:'INPUT',C5:'MOS',C6:'NEW-MOS',C474:'STM32G474CBT6'};const id=p.keyword==='STM32G474'?'C474':p.keyword;return names[id]?[{libraryUuid:'lib',symbolUuid:'sym',supplierId:id,name:names[id]}]:[];}
 case 'confirm':return confirmed;
 case 'validateNodeCircuitPlan':{if(planValidationError)throw new Error(planValidationError);return true;}
 case 'designBrief':return {format:'power-tree-ir',tasks:[{node:{title:'主控'},ports:{inputs:[{net:'VCC'}],outputs:[],signals:[],ground:{net:'GND'}},unresolved:[]}]};
 case 'validatePorts':return true;
 case 'collapseWindow':collapsedCount++;return true;
 case 'restoreWindow':restoredCount++;return true;
 case 'readSelectionState':return {...page,pageUuid:selectionPage,primitiveIds:[...selectionIds]};
 case 'captureSelection':return {...page,pageUuid:selectionPage,primitiveIds:[...selectionIds],count:selectionIds.length,selectedPartCount:selectionIds.length,selectedDevices:selectionIds.map(id=>id==='p2'?{primitiveId:id,designator:'U2',name:'CAP2',supplierId:'C2'}:{primitiveId:id,designator:'R1',name:'RES',supplierId:'C3'})};
 case 'datasheet':return dsHost(p);
 case 'previewNodeCircuits':{previews.push(clone(p));return {warnings:[],modules:p.modules.map(m=>({nodeId:m.nodeId,title:'STM32数字控制',frame:{primitiveId:m.nodeId==='mcu'?'box':('frame-'+m.nodeId),x:20,y:300,width:100,height:150},bbox:{minX:20,minY:150,maxX:120,maxY:300},conflicts:m.nodeId==='mcu'?[{primitiveId:'oldcap',designator:'C9',name:'CAP'}]:[],wireCount:0,createdFrame:true,createdLabel:true,frameLabel:{primitiveId:'label-'+m.nodeId,text:'STM32数字控制 · 处理'}}))};}
 case 'discardNodeCircuitFrames':{discards.push(clone(p));return {removed:[],warnings:[]};}
 case 'applyNodeCircuits':{
  calls.push(clone(p));const full=p.phase==='circuit';
  return {warnings:[],modules:p.modules.map(m=>{
   const parts=m.parts.map((o,i)=>({...o,designator:(i?'C':'U')+(m.nodeId==='mcu'?1:2),primitiveId:(m.nodeId==='mcu'?'p':'src')+i,libraryUuid:'lib'}));
   const ids=parts.map(o=>o.primitiveId);if(full)ids.push('box','wire');
   return {nodeId:m.nodeId,complete:true,parts,circuit:{...page,primitiveIds:ids,designators:parts.map(o=>o.designator),count:ids.length,moduleParts:parts,moduleComplete:full,layoutTemplate:m.template,routing:{direct:2,stubs:1,reused:0},frames:full?[{primitiveId:'box',x:20,y:300,width:100,height:150}]:[],frameLabels:full?[{primitiveId:'label-'+m.nodeId,text:'STM32数字控制 · 处理'}]:[]}};
  })};}
 case 'focusCircuit':locations.push(p);return true;
 case 'checkNodeCircuits':{
  checks.push(clone(p));const status=['error','unknown','pass'][checks.length-1]||'pass';
  return p.nodes.map(n=>({nodeId:n.id,checkedAt:new Date().toISOString(),status,parts:{matched:2,total:2},nets:{matched:1,total:2},pins:{matched:3,total:4},
   issues:status==='error'?[{severity:'error',message:'错连',designator:'U1',primitiveId:'p0',pin:'2',expected:'VCC',actual:'GND'}]:[],
   drc:{available:true,errors:1,warnings:2,items:[{message:'无关模块',primitiveId:'other',severity:'error'}]}}));}
 default:return {};
}}};
const frame=document.querySelector('iframe');frame.src='/iframe/index.html';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const check=(ok,label)=>{if(!ok)throw Error(label)};
async function wait(test,label){for(let i=0;i<100;i++){if(test())return;await sleep(100)}throw Error('timeout: '+label)}
(async()=>{const res={};let doc;try{
 await wait(()=>frame.contentWindow.powerBudgetDebug,'app');await sleep(700);
 const w=frame.contentWindow;doc=w.document;const q=s=>doc.querySelector(s);const debug=w.powerBudgetDebug;
 if(q('#ai-panel').hidden)q('#toggle-ai').click();await sleep(300);
 q('#ai-context-select').value='fullAccess';q('#ai-context-select').dispatchEvent(new w.Event('change',{bubbles:true}));
 check(!q('#ai-auto-task')&&!q('#ai-design-cores')&&!q('#ai-design-circuit'),'obsolete toolbar controls removed');
 check(q('#ai-design-bar').textContent.includes('仪表盘')&&q('.ai-dashboard-menu #ai-design-brief')&&q('.ai-dashboard-menu #ai-design-datasheets')&&q('.ai-dashboard-menu #ai-design-review')&&!q('#ai-design-range').textContent.includes('读取全树'),'compact dashboard toolbar');
 const send=message=>{q('#chat-input').value=message;q('#chat-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}))};
 send('设计电源树并给出核心器件候选');await wait(()=>q('.ai-flow-proposal-apply-new:not(:disabled)'),'flow');q('.ai-flow-proposal-apply-new').click();
 await wait(()=>q('.ai-module-card select'),'choices');const sel=q('.ai-module-card select');sel.value='1';sel.dispatchEvent(new w.Event('change'));
 const controls=q('.ai-core-actions');check(controls.textContent==='应用到：电源树电源树和原理图重新选型','three core actions');
 const btn=controls.querySelector('[data-ai-schematic-action="cores"]');q('.ai-module-card label input').value='GND';
 const allSelect=[...doc.querySelectorAll('.ai-module-card select')];allSelect[1].value='skip';allSelect[2].value='skip';btn.click();await sleep(300);check(!calls.length,'cancel wrote to host');
 confirmed=true;btn.click();await wait(()=>snapshots.length===1,'commit cores');await sleep(300);check(calls[0].modules[0].parts[0].supplierId==='C2','wrong candidate');
 const node=()=>debug.graph().nodes.find(n=>n.id==='mcu');check(node().binding.primitiveId==='p0'&&node().binding.gndNet==='GND','core association');
 debug.power.select('mcu');q('#ai-dashboard summary').click();await sleep(80);check(q('#ai-dashboard').open,'dashboard menu opens');q('#ai-design-brief').click();await wait(()=>q('.ai-local-brief pre'),'brief');check(!q('#ai-dashboard').open&&chats.length===1,'preview sent a message and menu closed');
 send('仅预览：请给出选中节点的补绘方案，不要写入');await wait(()=>q('.ai-module-card button[data-ai-schematic-action="circuit"]:not(:disabled)'),'circuit');
 check(chats[1].context.designScope==='selected'&&!reads,'scope or full snapshot leak');const template=q('.pb-layout-template');check(template.options.length===7&&template.querySelector('[value="protection"]')&&template.querySelector('[value="buckboost"]'),'templates');template.value='mcu';const circuitBtn=()=>q('.ai-module-card button[data-ai-schematic-action="circuit"]');circuitBtn().click();
 await wait(()=>previews.length===1&&circuitBtn().textContent==='继续生成','frame preview');await sleep(200);
 check(calls.length===1&&node().binding.circuit.frames[0].primitiveId==='box'&&node().binding.circuit.frameLabels[0].primitiveId==='label-mcu','pre-frame and caption saved');
 const activeCircuitCard=circuitBtn().closest('.ai-module-card');check(activeCircuitCard.textContent.includes('接下来的原理图将在此黑线框内生成')&&activeCircuitCard.textContent.includes('请将框内无关元件：C9移动')&&Boolean(activeCircuitCard.querySelector('.pb-frame-cancel')),'pre-frame user prompt: '+activeCircuitCard.textContent.slice(-300));
 circuitBtn().click();
 await wait(()=>checks.length===1&&q('.ai-module-card .pb-check-link'),'auto report');await sleep(300);check(calls[1].modules[0].template==='mcu'&&node().binding.circuit.frames[0].primitiveId==='box'&&node().binding.circuit.moduleParts.length===2,'module frame and template');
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
 // 0.14.0 数据手册面板
 q('#ai-dashboard summary').click();await sleep(60);q('#ai-design-datasheets').click();await sleep(250);
 const dsDlg=q('#pb-datasheet-dialog');check(dsDlg&&dsDlg.open,'datasheet dialog opens');
 const dsDevOpts=[...q('#pb-ds-device').options];check(dsDevOpts.some(o=>o.value.includes('STM32G474CBT6'))&&dsDevOpts.some(o=>o.value==='__custom'),'datasheet device options');
 const dsDev=q('#pb-ds-device');dsDev.value=dsDevOpts.find(o=>o.value.includes('STM32G474CBT6')).value;dsDev.dispatchEvent(new w.Event('change'));await sleep(250);
 check(q('#pb-ds-notice').textContent.includes('还没有保存的资料'),'empty datasheet notice');
 q('#pb-ds-auto-search').click();await wait(()=>q('#pb-ds-candidates button'),'candidates');q('#pb-ds-candidates button').click();
 check(q('#pb-ds-url').value==='https://example.org/tps.pdf'&&!dsSaved.length,'search must not import');
 q('#pb-ds-url').value='';q('#pb-ds-revision').value='Rev.A';
 if(__PACKAGED__){
  // Chromium --dump-dom can advance virtual timers without painting another iframe frame.
  // Give PDF.js a deterministic animation clock, keeping its real parser and canvas renderer.
  w.requestAnimationFrame=fn=>w.setTimeout(()=>fn(w.performance.now()),16);w.cancelAnimationFrame=id=>w.clearTimeout(id);
   q('#pb-ds-library').click();await wait(()=>q('#pb-ds-candidates button')?.textContent==='尝试导入 PDF','library link');
   check(!dsSaved.length&&!dsAccess.length,'lookup neither imports nor authorizes');q('#pb-ds-candidates button').click();
  await wait(()=>dsSaved.length===1,'datasheet import saved');
    check(dsSaved[0].allowAi===true&&dsSaved[0].pageCount===2&&dsSaved[0].url==='https://example.org/tps.pdf','default AI access, parsed 2 pages');
  await wait(()=>!q('#pb-ds-doc-view').hidden,'auto doc view');
   check(q('#pb-ds-doc-meta').textContent.includes('共 2 页')&&q('#pb-ds-doc-meta').textContent.includes('Rev.A')&&!q('#pb-ds-ai-ask').disabled,'doc meta');
  await wait(()=>!q('#pb-ds-page-img').hidden,'page render');
  await wait(()=>q('#pb-ds-text').textContent.includes('Typical'),'page text');
  q('#pb-ds-knowledge').click();await wait(()=>q('#pb-ds-hits').textContent.includes('典型应用'),'knowledge hits');
  q('#pb-ds-search').value='VIN';q('#pb-ds-search-btn').click();await wait(()=>q('#pb-ds-hits').textContent.includes('第 1 页'),'search hit');
  q('#pb-ds-next').click();await wait(()=>q('#pb-ds-text').textContent.includes('Pin 1 FB')&&!q('#pb-ds-page-img').hidden,'next page');
  dsVision={configured:true,baseUrl:'https://vision.test',model:'mock-vision',hasApiKey:true};
  confirmed=false;q('#pb-ds-analyze').click();await sleep(200);check(!sentPages.length,'cancel must not send');
  confirmed=true;q('#pb-ds-analyze').click();await wait(()=>sentPages.length,'single figure request');
  check(sentPages.length===1&&sentPages[0].page===2&&sentPages[0].image.startsWith('data:image/jpeg;base64,')&&sentPages[0].updatedAt===dsSaved[0].updatedAt&&sentPages[0].visionModel==='mock-vision','page consent scope');
  q('#pb-ds-prev').click();await wait(()=>q('#pb-ds-figure').hidden,'old figure cleared');q('#pb-ds-next').click();await wait(()=>q('#pb-ds-figure').textContent.includes('VIN→VOUT'),'saved summary');
    check(!dsAccess.length,'default access needs no extra clicks');
   q('#pb-ds-back').click();
  const ask=()=>[...doc.querySelectorAll('.pb-ds-card-actions button')].find(b=>b.textContent==='AI 分析');
  await wait(()=>ask()?.matches(':enabled'),'authorized analysis');q('#pb-ds-agent-enabled').click();ask().click();await wait(()=>!dsDlg.open,'close after draft');
  check(w.getComputedStyle(dsDlg).display==='none','closed dialog remains visible');
  check(q('#chat-input').value.includes('资料ID doc-0')&&!q('#chat-input').value.includes('tps.pdf'),'AI draft: '+q('#chat-input').value);
  const ref={docId:'doc-0',page:2,quote:'典型应用电路 VIN→VOUT',source:'figure',model:'STM32G474CBT6',supplierId:'C474'};
  replies.push(['schematic-action',{...circuit,modules:[{...modulePlan,references:[ref]}]}]);q('#chat-input').value='仅预览：'+q('#chat-input').value;send(q('#chat-input').value);
  await wait(()=>q('.ai-design-reference'),'citation');check(chats.at(-1).datasheetAgentEnabled===false&&chats.at(-1).datasheetFocus.docId==='doc-0','agent setting or focus');
  q('.ai-design-reference').click();await wait(()=>dsDlg.open&&!q('#pb-ds-doc-view').hidden&&q('#pb-ds-page-input').value==='2'&&q('#pb-ds-text').textContent.includes('Pin 1 FB'),'open original page');
   q('#pb-ds-close').click();res.realPdf='library lookup/import, 2 pages, search, consent, JPEG, authorization, draft, citation';
 }
 else{
  q('#pb-ds-vision-config').click();await sleep(150);
  const dsVisionDlg=q('#pb-ds-vision-dialog');check(dsVisionDlg&&dsVisionDlg.open&&dsVisionDlg.textContent.includes('尚未配置'),'vision config dialog');
  q('#pb-ds-vision-cancel').click();q('#pb-ds-close').click();
 }
 debug.apply({nodes:[{id:'bat2s',title:'电池正极',role:'positive',x:20,y:50},
  {id:'infilt',title:'输入保护',role:'process',x:180,y:180,binding:{gndNet:'PGND'}},
  {id:'neg',title:'电池负极',role:'negative',x:20,y:320}],edges:[{from:'bat2s',to:'infilt'}]});
 const clickNode=(id,shiftKey=false)=>q(`svg .flow-node[data-node-id="${id}"]`).dispatchEvent(new w.MouseEvent('click',{bubbles:true,shiftKey}));
 const selected=()=>Array.from(doc.querySelectorAll('svg .flow-node.selected')).map(n=>n.dataset.nodeId).sort().join(',');
 clickNode('infilt');clickNode('neg',true);check(selected()==='infilt,neg','canvas Shift add');
 q('.tree-item[data-node-id="bat2s"]').dispatchEvent(new w.MouseEvent('click',{bubbles:true,shiftKey:true}));
 check(selected()==='bat2s,infilt,neg','tree Shift add');clickNode('bat2s',true);check(selected()==='infilt,neg','canvas Shift remove');
 const target=q('#ai-design-range-mode');target.value='selected';target.dispatchEvent(new w.Event('change'));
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
 const retryBtn=retryCard.querySelector('button[data-ai-schematic-action="circuit"]');
 check(Boolean(retryBtn)&&retryCard!==errCard,'self-fix should produce a fresh circuit card');
 const previewsBefore=previews.length;retryBtn.click();
 await wait(()=>previews.length===previewsBefore+1&&retryBtn.textContent==='继续生成','retry preview');
 check(Boolean(retryCard.querySelector('.pb-frame-cancel'))&&byId('infilt').binding?.circuit?.frames?.length===1,'preview binding and cancel button');
 retryCard.querySelector('.pb-frame-cancel').click();await wait(()=>discards.length===1,'discard pre-frame request');
 await wait(()=>retryBtn.textContent!=='继续生成'&&!byId('infilt').binding?.circuit?.frames?.length,'cancel restore');
 check(calls.length===callsBeforeError&&retryCard.textContent.includes('已取消本次生成'),'cancel must not write circuit');
 // 完整描述：第一行是题目（节点与属性栏摘要），换行后的全文只能在本面板看到。
 clickNode('infilt');
 const fullDesc='第一行题目\n第二行只在完整描述里显示';
 const descInput=q('#node-description-input');descInput.value=fullDesc;descInput.dispatchEvent(new w.Event('input',{bubbles:true}));await sleep(100);
 check(q('[data-node-id="infilt"]').dataset.description===fullDesc&&descInput.value===fullDesc,'full description stored');
 check(q('[data-node-id="infilt"] .node-meta').textContent==='第一行题目'&&q('#node-description').textContent==='第一行题目','node and panel summary show only first line');
 // 画布主题：首次进入默认暗色；在设置改为浅色/暗色后写入本地设置并保持。
 check(doc.documentElement.dataset.theme==='dark','first-run default dark theme');
 q('#settings').click();await sleep(80);
 check(!q('#modal').hidden&&q('#theme-setting [data-theme-choice="dark"]').getAttribute('aria-pressed')==='true'&&q('#theme-setting-hint').textContent.includes('暗色'),'dark default settings control');
 check(w.getComputedStyle(q('#inspector')).backgroundColor==='rgb(27, 34, 43)'&&w.getComputedStyle(q('.paper')).fill==='rgb(23, 29, 37)','dark surfaces');
 q('#theme-setting [data-theme-choice="light"]').click();await sleep(80);
 check(doc.documentElement.dataset.theme==='light'&&w.getComputedStyle(q('#inspector')).backgroundColor==='rgb(251, 249, 243)','light theme switch');
 const lightWire=q('.wire:not(.connection-preview)');
 check(Boolean(lightWire)&&w.getComputedStyle(lightWire).stroke==='rgb(47, 115, 184)','light wires brighter blue');
 check(JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}').theme==='light','light theme persisted');
 q('#close-modal').click();await sleep(60);
 q('#settings').click();await sleep(60);
 check(q('#theme-setting [data-theme-choice="light"]').getAttribute('aria-pressed')==='true','theme control reflects persisted light');
 q('#theme-setting [data-theme-choice="dark"]').click();await sleep(80);
 check(doc.documentElement.dataset.theme==='dark'&&w.getComputedStyle(q('#inspector')).backgroundColor==='rgb(27, 34, 43)'&&q('#theme-setting-hint').textContent.includes('暗色'),'dark theme restored');
 check(JSON.parse(w.localStorage.getItem('powerBudget.editorSettings')||'{}').theme==='dark','dark theme persisted');
 q('#done-modal').click();await sleep(60);
 confirmed=false;
 const autoDraw=['schematic-action',{...circuit,modules:[errorPlan]}];
 const autoChecks=checks.length,autoWrites=calls.length,autoPreviews=previews.length;
 replies.push(autoDraw);send('仅预览，帮我补绘电路，不要写入');await sleep(350);
 check(!chats.at(-1).autoTask&&calls.length===autoWrites,'preview must not execute');
 replies.push(autoDraw);send('请补绘选中节点的完整原理图');await wait(()=>checks.length===autoChecks+1,'direct drawing and detection');await sleep(300);
 check(chats.at(-1).autoTask==='circuit'&&calls.length===autoWrites+1&&previews.length===autoPreviews,'expected one write without preview click');
 check(q('#chat-messages').textContent.includes('执行与检测结果')&&q('#chat-messages').textContent.includes('已绘制，检测存在问题'),'DRC before completion');
 const priorCount=chats.length;
 replies.push(autoDraw);[...doc.querySelectorAll('.assistant-message-regenerate')].at(-1).click();await wait(()=>chats.length===priorCount+1,'regenerate');await sleep(350);
 check(!chats.at(-1).autoTask&&calls.length===autoWrites+1,'regenerate must not replay a write');
 replies.push(autoDraw);send('上次补绘失败，帮我分析原因');await wait(()=>chats.length===priorCount+2,'diagnose only');await sleep(350);
 check(!chats.at(-1).autoTask&&calls.length===autoWrites+1,'diagnostic message must not execute');
 replies.push(['schematic-action',{...circuit,action:'modify',operations:[{op:'removeWire',primitiveId:'wire'}]}]);send('请补绘当前节点');await wait(()=>q('#chat-messages').textContent.includes('不会执行删线重画'),'unexpected modify blocked');await sleep(250);
 check(calls.length===autoWrites+1,'unexpected action type must not execute');
 q('#ai-design-range-mode').value='tree';q('#ai-design-range-mode').dispatchEvent(new w.Event('change'));
 replies.push(['schematic-action',{format:'power-budget-schematic-action',version:1,action:'renameNets',renames:[{from:'OLD_LONG',to:'NEW'}]}]);
 send('帮我改改现在原理图中的连线的标签字段，有点长了，改短一点');await wait(()=>q('#chat-messages').textContent.includes('改名后网表核对一致'),'rename then check');
 check(chats.at(-1).autoTask==='renameNets','rename action');res.auto='no-click draw, DRC, rename, preview, regenerate, diagnosis and delete guards';
 // 连线颜色：暗色下亮蓝、选中变红且箭头同步；在可见线宽外点击仍能命中（命中区域左右各外扩 2px）。
 q('[data-tool="select"]').click();await sleep(60);
 q('#diagram').dispatchEvent(new w.MouseEvent('click',{bubbles:true,clientX:2,clientY:2}));await sleep(60);
 const baseWire=q('.wire:not(.selected):not(.connection-preview)');
 check(Boolean(baseWire)&&w.getComputedStyle(baseWire).stroke==='rgb(116, 189, 255)','dark wires bright blue');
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
 check(Boolean(selectedWire)&&w.getComputedStyle(selectedWire).stroke==='rgb(255, 95, 104)'&&w.getComputedStyle(selectedWire).strokeWidth==='3.4px','widened hit selects red wire');
 check((selectedWire.getAttribute('marker-end')||'').includes('-selected'),'selected red wire uses red arrow marker');
 res.ok=true;res.steps=['tree','select alternate','cancel','apply','brief','template','auto check','locate','recheck','AI draft','pending','scope guard','mixed retry','custom search','preserve accepted','tree only','two-node apply','skip MOS','Shift add/remove','whole-tree reads','return preview and confirm','shared connector','collapse and auto-bind','core code ordering','cancel on page switch','error follow-up','frame cancel','full description first line','compact dashboard toolbar','always-on auto-task','theme switching','wire colors and hit area'];
}catch(e){res.error=String(e.stack||e);res.panel=doc?.querySelector('#pb-ds-status')?.textContent;res.log=doc?.querySelector('#chat-messages')?.textContent.slice(-240)}document.querySelector('#results').textContent=JSON.stringify(res)})();
</script>'''
PAGE = PAGE.replace('__PDF_B64__', PDF_B64).replace('__PACKAGED__', json.dumps(bool(os.environ.get('PB_PACKAGE'))))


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
