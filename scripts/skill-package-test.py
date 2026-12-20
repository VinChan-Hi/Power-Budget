"""Exercise the real local Skill dialog with Edge and a private temporary profile."""
import base64
import html
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
PAGE = r'''<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<pre id="result"></pre><script>__MODULE__</script><script>
const check = (ok, label) => { if (!ok) throw new Error(label) };
const q = s => document.querySelector('#pb-skill-package ' + s);
const open = async (files, old = []) => {
    const result = pbSkillPackage.choose(files, old);
    for(let i=0; i<200; i++) {
        if (q('article')) return {result};
        await Promise.race([result, new Promise(resolve => setTimeout(resolve, 50))]);
    }
    throw new Error('dialog did not open');
};
const pick = path => [...document.querySelectorAll('label')].find(n => n.textContent === path).querySelector('input');
const submit = () => q('footer button:last-child');
const local = (path, text) => Object.defineProperty(new File([text], path.split('/').pop()), 'webkitRelativePath', {value:path});
(async()=>{
    const archive = new File([Uint8Array.from(atob('__ZIP__'), c=>c.charCodeAt(0))], '图纸.zip');
    const main = '图纸/SKILL.md', child = '图纸/skills/子项/SKILL.md';
    const zip = await open([archive], [{source:main,content:'existing'}]);
    check(submit().disabled && !pick(main).checked && !pick(child).checked, 'silent overwrite');
    const content = q('section').textContent;
    check(content.includes('run.sh') && content.includes('已排除') && content.includes('替换已有条目'), 'no warnings');
    check(!q('img') && !content.includes('NEVER_LOAD') && content.includes('<img'), 'untrusted text');
    check(pick('rules/buck.md').disabled, 'unselected attachment');
    pick(main).click(); pick(child).click(); pick('rules/buck.md').click();
    submit().click();
    const chosen = await zip.result;
    check(chosen.length === 2 && chosen[0].source === main && chosen[1].source === child, 'sources');
    check(chosen[0].content.endsWith('<!-- pb-skill-reference: rules/buck.md -->\n电流检查') && !chosen[1].content.includes('pb-skill-reference'), 'attachment mismatch');
    const dir = [local('测试/SKILL.md', 'references/a.txt'), local('测试/references/a.txt', 'a'.repeat(59990))];
    const folder = await open(dir);
    check(pick('测试/SKILL.md').checked && !pick('references/a.txt').checked && !submit().disabled, 'folder defaults');
    pick('references/a.txt').click(); check(submit().disabled && q('footer').textContent.includes('60000'), 'single size');
    pick('references/a.txt').click(); submit().click();
    check((await folder.result)[0].content === 'references/a.txt', 'deselected reference');
    for (const old of [[{chars:79999}], Array.from({length:10}, () => ({chars:1}))]) {
        const denied = await open([new File(['# Skill'], 'plain.txt')], old);
        check(submit().disabled, 'aggregate limits');
        q('footer button').click(); check(!(await denied.result).length, 'cancel');
    }
    check(!document.querySelector('dialog'), 'stale dialog');
    return {ok:true, entries:chosen.map(r=>r.source)};
})().catch(error=>({error:String(error.stack || error)})).then(value=>document.querySelector('#result').textContent=JSON.stringify(value));
</script>'''


def run():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('SKILL.md', 'Read `rules/buck.md`\n<img src="invalid" onerror="alert(1)">')
        archive.writestr('rules/buck.md', '电流检查')
        archive.writestr('skills/子项/SKILL.md', 'Read `references/other.md`')
        archive.writestr('skills/子项/references/other.md', '检查接口')
        archive.writestr('references/secret.md', 'NEVER_LOAD')
        archive.writestr('scripts/run.sh', 'NEVER_LOAD')
    script = (ROOT / 'iframe/skill-package.js').read_text(encoding='utf8')
    page = PAGE.replace('__MODULE__', script).replace('__ZIP__', base64.b64encode(buf.getvalue()).decode())
    browser = os.environ.get('PB_BROWSER', r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp:
        test = Path(temp) / 'preview.html'
        test.write_text(page, encoding='utf8')
        output = subprocess.run([browser, '--headless=new', '--no-first-run', '--disable-gpu',
                                 '--disable-background-networking', '--user-data-dir=' + str(Path(temp) / 'profile'),
                                 '--virtual-time-budget=22000', '--dump-dom', test.as_uri()],
                                capture_output=True, timeout=45, check=True)
        match = re.search(r'<pre id="result">(.*?)</pre>', output.stdout.decode('utf8', 'replace'), re.S)
        if not match or not match.group(1):
            print(ascii(output.stdout.decode('utf8', 'replace')[-900:]))
            print(ascii(output.stderr.decode('utf8', 'replace')[-500:]))
            raise AssertionError('No preview result')
        result = json.loads(html.unescape(match.group(1)))
        print(json.dumps(result))
        assert result.get('ok'), result


if __name__ == '__main__':
    run()
