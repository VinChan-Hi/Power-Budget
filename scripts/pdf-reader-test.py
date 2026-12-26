"""Offline integration test. Requires pypdf, Chromium, and Node (WSL on Windows)."""
import base64
import html
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from pypdf import PdfWriter
from pypdf.constants import UserAccessPermissions

ROOT = Path(__file__).resolve().parents[1]
TEST = r'''
(async () => {
    const res = {}, check = (ok, msg) => { if (!ok) throw Error(msg); };
    // Keep virtual time stepping while Chromium resolves asynchronous image decodes.
    const output = document.getElementById('results');
    const tick = setInterval(() => { output.textContent = JSON.stringify(res); }, 50);
    const reject = async (promise, pattern) => {
        try { await promise; } catch (e) { check(pattern.test(e.message), e.message); return; }
        throw Error('Expected rejection: ' + pattern);
    };
    const bytes = key => Uint8Array.from(atob(fixtures[key]), c => c.charCodeAt(0));
    try {
        check(!window.pdfjsWorker && !window.pdfjsLib, 'PDF.js initialized before open');
        const raw = bytes('data');
        await reject(preview.open(raw), /源码预览/);
        const { open } = window.pbPdfReader;
        await reject(open(new Uint8Array(20 * 1024 * 1024 + 1)), /20 MiB/);
        await reject(open(new Uint8Array([1, 2, 3])), /PDF/);
        const doc = await open(raw);
        check(raw.length > 1 && doc.pageCount === 3, 'input detached or wrong page count');
        await reject(doc.text(0), /页码/);
        await reject(doc.render(4, 300), /页码/);
        await reject(doc.render(1, -1), /尺寸/);
        res.text = await doc.text(1);
        check(res.text === '## 电源芯片手册\n参数\tMax\tUnit\n输入电压\t5.5\tV\n输出电流\t700\tmA', 'heading/table mismatch');
        check(await doc.text(2) === '', 'graphics page must have no text');
        res.cid = await doc.text(3);
        check(res.cid === '电源', 'offline CMap');
        for (const [page, w, h] of [[1, 840, 600], [2, 200, 400]]) {
            res.step = 'render ' + page;
            const img = new Image();
            img.src = await doc.render(page, Math.max(w, h));
            res.step = 'decode ' + page;
            check(img.src.startsWith('data:image/jpeg;base64,'), 'wrong format');
            await img.decode();
            check(img.width === w && img.height === h, 'wrong size');
            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
            const pixels = ctx.getImageData(0, 0, w, h).data;
            const ink = pixels.reduce((n, v, i) => n + (i % 4 === 1 && v < 128), 0);
            check(ink > 1000, 'blank image');
            res['page' + page] = [w, h, ink];
        }
        await doc.destroy(); await doc.destroy();
        res.step = 'encryption';
        await reject(doc.text(1), /关闭/);
        await reject(open(bytes('locked')), /密码|加密/);
        const restricted = await open(bytes('restricted'));
        check(restricted.pageCount === 1, 'read-only (owner-password only) PDF should open');
        const restrictedImage = await restricted.render(1, 200);
        check(restrictedImage.startsWith('data:image/jpeg;base64,'), 'read-only PDF should render');
        await restricted.destroy();
        res.step = 'page limits';
        await reject(open(bytes('overflow')), /1500/);
        const long = await open(bytes('last'));
        check(long.pageCount === 1500 && await long.text(1500) === 'Last page', 'lazy last page');
        await long.destroy();
        await new Promise(resolve => setTimeout(resolve, 100));
        check(!violations.length, violations.join(', '));
        delete res.step;
        res.ok = true;
    } catch (err) { res.error = String(err.stack || err); }
    res.violations = violations;
    clearInterval(tick);
    output.textContent = JSON.stringify(res);
})();
'''


def main():
    node = (['wsl'] if os.name == 'nt' else []) + ['node', '--loader', 'ts-node/esm']
    fixtures = json.loads(subprocess.check_output([*node, 'scripts/pdf-fixture.mjs'], cwd=ROOT, timeout=90))
    bundle = fixtures.pop('js')
    assert not re.search(r'\b(?:eval|Function|import|new Worker)\s*\(', bundle)
    for key, password in [('locked', 'test-only'), ('restricted', '')]:
        writer = PdfWriter()
        writer.add_blank_page(200, 200)
        writer.encrypt(password, 'owner-test-only', use_128bit=False, permissions_flag=UserAccessPermissions.PRINT)
        output = io.BytesIO()
        writer.write(output)
        fixtures[key] = base64.b64encode(output.getvalue()).decode('ascii')
    preview = (ROOT / 'iframe/pdf-reader.js').read_text(encoding='utf8')
    page = f'''<!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src data:; style-src 'unsafe-inline'; font-src data:; worker-src 'none'; connect-src 'none'">
    <pre id="results"></pre>
    <script>const violations = []; addEventListener('securitypolicyviolation', e => violations.push(e.violatedDirective));</script>
    <script>{preview}</script><script>const preview = window.pbPdfReader;</script>
    <script>{bundle}</script><script>const fixtures = {json.dumps(fixtures)}; {TEST}</script>'''
    default = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' if os.name == 'nt' else 'chromium'
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        path = Path(tmp) / 'test.html'
        path.write_text(page, encoding='utf8')
        args = [os.environ.get('PB_BROWSER', default), '--user-data-dir=' + str(Path(tmp) / 'profile'),
                '--headless=new', '--no-first-run', '--disable-gpu', '--disable-background-networking',
                '--virtual-time-budget=90000', '--dump-dom', path.as_uri()]
        out = subprocess.run(args, capture_output=True, timeout=120, check=True)
        result = re.search(r'<pre id="results">(.*?)</pre>', out.stdout.decode('utf8', 'replace'), re.S)
        assert result and result.group(1), 'No test result: ' + out.stderr.decode('utf8', 'replace')[-1200:]
        report = json.loads(html.unescape(result.group(1)))
        print(json.dumps(report))
        assert report.get('ok')


if __name__ == '__main__':
    main()
