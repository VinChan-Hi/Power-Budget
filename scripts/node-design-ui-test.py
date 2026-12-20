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
const tree = {format:'power-budget-flow-proposal',version:1,title:'测试树',layout:'auto',coreChoices:choices,graph:{nodes:[
 {id:'src',role:'positive',title:'电池',power:{outputVoltage:3.3,outputCurrent:1}},
 {id:'mcu',role:'process',title:'主控',power:{processLoad:true,maxPower:0.5}}, {id:'ret',role:'negative',title:'负极'}],edges:[{from:'src',to:'mcu'},{from:'mcu',to:'ret'}]}};
const modulePlan = {nodeId:'mcu',parts:[{id:'core',role:'primary',name:'MCU2',supplierId:'C2'},{id:'cin',role:'support',name:'CAP',supplierId:'C3'}],nets:[{name:'GND',kind:'ground',pins:['core.1','cin.1']},{name:'VCC',kind:'power',pins:['core.2','cin.2']}]};
const circuit = {format:'power-budget-schematic-action',version:1,action:'circuit',modules:[modulePlan]};
const replies = [['flow',tree],['schematic-action',circuit],['schematic-action',{...circuit,modules:[{...modulePlan,nodeId:'src'}]}]];
const calls=[],chats=[],snapshots=[];let confirmed=false,reads=0;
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
 case 'confirm':return confirmed;
 case 'designBrief':return {format:'power-tree-ir',tasks:[{node:{title:'主控'},ports:{inputs:[{net:'VCC'}],outputs:[],signals:[],ground:{net:'GND'}},unresolved:[]}]};
 case 'applyNodeCircuits':{
  calls.push(clone(p));const full=p.phase==='circuit';const parts=p.modules[0].parts.map((o,i)=>({...o,designator:i?'C1':'U1',primitiveId:'p'+i,libraryUuid:'lib'}));
  const ids=full?['p0','p1','box','wire']:['p0'];
  return {warnings:[],modules:[{nodeId:'mcu',complete:true,parts,circuit:{...page,primitiveIds:ids,designators:parts.map(o=>o.designator),count:ids.length,moduleParts:parts,moduleComplete:full,frames:full?[{primitiveId:'box',x:20,y:300,width:100,height:150}]:[]}}]};}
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
 const btn=q('.ai-module-card button');q('.ai-module-card input').value='GND';btn.click();await sleep(300);check(!calls.length,'cancel wrote to host');
 confirmed=true;btn.click();await wait(()=>snapshots.length===1,'commit cores');await sleep(300);check(calls[0].modules[0].parts[0].supplierId==='C2','wrong candidate');
 const node=()=>debug.graph().nodes.find(n=>n.id==='mcu');check(node().binding.primitiveId==='p0'&&node().binding.gndNet==='GND','core association');
 debug.power.select('mcu');q('#ai-design-brief').click();await wait(()=>q('.ai-local-brief pre'),'brief');check(chats.length===1,'preview sent a message');
 q('#ai-design-circuit').click();send(q('#chat-input').value);await wait(()=>q('.ai-module-card button[data-ai-schematic-action="circuit"]:not(:disabled)'),'circuit');
 check(chats[1].context.designScope==='selected'&&!reads,'scope or full snapshot leak');q('.ai-module-card button[data-ai-schematic-action="circuit"]').click();
 await wait(()=>snapshots.length===2,'commit circuit');await sleep(300);check(node().binding.circuit.frames[0].primitiveId==='box'&&node().binding.circuit.moduleParts.length===2,'module frame');
 check(node().coreComponent==='MCU2'&&node().status==='pending'&&q('[data-node-id="mcu"] .status-badge.pending'),'support treated as core or missing pending badge');
 send('补绘选中节点');await wait(()=>chats.length===3,'third request');await sleep(350);check(q('#chat-messages').textContent.includes('不在本次设计范围')&&calls.length===2,'scope guard');
 res.ok=true;res.steps=['tree','select alternate','cancel','apply','brief','supplement','pending','scope guard'];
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
