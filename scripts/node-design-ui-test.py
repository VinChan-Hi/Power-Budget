"""Headless integration test: real editor, mocked parent bridge, no EDA or network writes."""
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
PAGE = r'''<!doctype html><meta charset="utf-8"><pre id="results"></pre><iframe width="1420" height="920"></iframe><script>
const page = {projectId:'p',projectName:'test',boardName:'A',schematicUuid:'s',schematicName:'S',pageUuid:'pg',pageName:'P1'};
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
const calls=[],chats=[],snapshots=[],checks=[],locations=[];let confirmed=false,reads=0;
const clone=x=>JSON.parse(JSON.stringify(x));
window.powerBudgetHost={async invoke(m,p){switch(m){
 case 'startupLoad':return {projectId:'p',projectName:'test',bound:false,flowcharts:[]};
 case 'status':return {context:clone(page),revision:1};
 case 'load':return {revision:1};
 case 'aiGetConfig':return {configured:true,hasApiKey:true,model:'mock',baseUrl:'https://example.test',capabilities:{}};
 case 'aiGetSkills':case 'aiGetHistory':case 'getFlowSamples': return [];
 case 'aiSaveHistory':return p.conversations;
 case 'aiChat':{chats.push(p);const [kind,reply]=replies.shift();return {content:'```powerbudget-'+kind+'\n'+JSON.stringify(reply)+'\n```'};}
 case 'readSchematicSnapshot':reads++;return {components:[],wires:[],netFlags:[]};
 case 'validateCircuitBindings':return {results:[]};
 case 'openFlowchartBoardSchematic':return {opened:true,context:clone(page),target:clone(page)};
 case 'save':snapshots.push(clone(p.graph));return true;
 case 'search':{searches.push(p.keyword);const names={C1:'MCU1',C2:'MCU2',C4:'INPUT',C5:'MOS',C6:'NEW-MOS',C474:'STM32G474CBT6'};const id=p.keyword==='STM32G474'?'C474':p.keyword;return names[id]?[{libraryUuid:'lib',symbolUuid:'sym',supplierId:id,name:names[id]}]:[];}
 case 'confirm':return confirmed;
 case 'designBrief':return {format:'power-tree-ir',tasks:[{node:{title:'主控'},ports:{inputs:[{net:'VCC'}],outputs:[],signals:[],ground:{net:'GND'}},unresolved:[]}]};
 case 'applyNodeCircuits':{
  calls.push(clone(p));const full=p.phase==='circuit';
  return {warnings:[],modules:p.modules.map(m=>{
   const parts=m.parts.map((o,i)=>({...o,designator:(i?'C':'U')+(m.nodeId==='mcu'?1:2),primitiveId:(m.nodeId==='mcu'?'p':'src')+i,libraryUuid:'lib'}));
   const ids=parts.map(o=>o.primitiveId);if(full)ids.push('box','wire');
   return {nodeId:m.nodeId,complete:true,parts,circuit:{...page,primitiveIds:ids,designators:parts.map(o=>o.designator),count:ids.length,moduleParts:parts,moduleComplete:full,layoutTemplate:m.template,routing:{direct:2,stubs:1,reused:0},frames:full?[{primitiveId:'box',x:20,y:300,width:100,height:150}]:[]}};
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
 const send=message=>{q('#chat-input').value=message;q('#chat-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}))};
 send('设计电源树并给出核心器件候选');await wait(()=>q('.ai-flow-proposal-apply-new:not(:disabled)'),'flow');q('.ai-flow-proposal-apply-new').click();
 await wait(()=>q('.ai-module-card select'),'choices');const sel=q('.ai-module-card select');sel.value='1';sel.dispatchEvent(new w.Event('change'));
 const controls=q('.ai-core-actions');check(controls.textContent==='应用到：电源树电源树和原理图重新选型','three core actions');
 const btn=controls.querySelector('[data-ai-schematic-action="cores"]');q('.ai-module-card label input').value='GND';
 const allSelect=[...doc.querySelectorAll('.ai-module-card select')];allSelect[1].value='skip';allSelect[2].value='skip';btn.click();await sleep(300);check(!calls.length,'cancel wrote to host');
 confirmed=true;btn.click();await wait(()=>snapshots.length===1,'commit cores');await sleep(300);check(calls[0].modules[0].parts[0].supplierId==='C2','wrong candidate');
 const node=()=>debug.graph().nodes.find(n=>n.id==='mcu');check(node().binding.primitiveId==='p0'&&node().binding.gndNet==='GND','core association');
 debug.power.select('mcu');q('#ai-design-brief').click();await wait(()=>q('.ai-local-brief pre'),'brief');check(chats.length===1,'preview sent a message');
 q('#ai-design-circuit').click();send(q('#chat-input').value);await wait(()=>q('.ai-module-card button[data-ai-schematic-action="circuit"]:not(:disabled)'),'circuit');
 check(chats[1].context.designScope==='selected'&&!reads,'scope or full snapshot leak');const template=q('.pb-layout-template');check(template.options.length===5,'templates');template.value='mcu';q('.ai-module-card button[data-ai-schematic-action="circuit"]').click();
 await wait(()=>checks.length===1&&q('.ai-module-card .pb-check-link'),'auto report');await sleep(300);check(calls[1].modules[0].template==='mcu'&&node().binding.circuit.frames[0].primitiveId==='box'&&node().binding.circuit.moduleParts.length===2,'module frame and template');
 check(node().status==='failed'&&node().binding.checkAutoFailed,'net error should set red');q('.ai-module-card .pb-check-link').click();await sleep(100);
 const report=q('#pb-check-dialog');check(report.open&&report.textContent.includes('预期 VCC')&&report.textContent.includes('全图 DRC')&&report.textContent.includes('直连 2 条'),'report detail');
 check(report.querySelectorAll('.pb-check-issue button').length===1,'unrelated issue must not have a location');report.querySelector('.pb-check-issue button').click();await wait(()=>!report.open,'focus');check(locations[0].primitiveIds[0]==='p0','location');
 q('#pb-check-circuit').click();await wait(()=>q('.pb-check-verdict.unknown'),'unavailable report');check(node().status==='failed','unknown must not clear an error');
 q('#pb-recheck').click();await wait(()=>q('.pb-check-verdict.pass'),'manual check');check(node().status==='pending','no automatic green');
 q('#pb-check-ai').click();await sleep(100);check(!report.open&&chats.length===2&&q('#chat-input').value.includes('全图 DRC'),'AI analysis draft');
 check(node().coreComponent==='MCU2'&&node().status==='pending'&&q('[data-node-id="mcu"] .status-badge.pending'),'support treated as core or missing pending badge');
 send('补绘选中节点');await wait(()=>chats.length===3,'third request');await sleep(350);check(q('#chat-messages').textContent.includes('不在本次设计范围')&&calls.length===2,'scope guard');
 debug.apply({nodes:[{id:'src',title:'输入',role:'positive',x:20,y:20},{id:'mcu',role:'process',title:'主控',x:180,y:240}],edges:[{from:'src',to:'mcu'}]});
 send('请为整棵电源树做核心选型');await wait(()=>doc.querySelectorAll('.ai-core-actions').length===2,'mixed choices');await sleep(250);
 const latest=()=>[...doc.querySelectorAll('.ai-core-actions')].at(-1).parentElement;
 const mode=(card,name)=>card.querySelector(`[data-ai-schematic-action="${name}"]`);
 const set=(s,v)=>{s.value=v;s.dispatchEvent(new w.Event('change'))};
 const oldCard=latest(),fields=oldCard.querySelectorAll('select');set(fields[0],'custom');set(fields[2],'reselect');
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
 res.ok=true;res.steps=['tree','select alternate','cancel','apply','brief','template','auto check','locate','recheck','AI draft','pending','scope guard','mixed retry','custom search','preserve accepted','tree only','two-node apply','skip MOS'];
}catch(e){res.error=String(e.stack||e);res.log=doc?.querySelector('#chat-messages')?.textContent.slice(-600)}document.querySelector('#results').textContent=JSON.stringify(res)})();
</script>'''


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/':
            body, mime = PAGE.encode(), 'text/html'
        elif path in ('/iframe/index.html', '/iframe/editor.js', '/iframe/editor.css', '/iframe/markdown-it.min.js', '/images/logo.png'):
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
