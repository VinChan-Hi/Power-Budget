// Run with Node 20+. Use the package reader without a DOM or any EDA bridge.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import JSZip from 'jszip';

const source = readFileSync(new URL('../iframe/skill-package.js', import.meta.url), 'utf8');
const window = {};
vm.runInNewContext(source.replace('window.pbSkillPackage = {', 'window.pbSkillPackage = { scan,'), {
	window, TextDecoder, ReadableStream, DecompressionStream,
});
const { scan } = window.pbSkillPackage;
function file(path, data) {
	return Object.assign(new Blob([data]), { name: path.split('/').at(-1), webkitRelativePath: path.includes('/') ? path : '' });
}
async function archive(entries, options = {}) {
	const zip = new JSZip();
	for (const [name, value] of Object.entries(entries))
		zip.file(name, value, { createFolders: false, ...options });
	return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
}
const zipped = bytes => scan([file('bundle.zip', bytes)]);
const root = 'References: [test](references/a.md) `rules/子规则.txt`\n`rules/with spaces.yaml` ./references/missing.md\nhttps://example.org/references/else.md ../rules/secret.md';
const entries = {
	'SKILL.md': root,
	'skills/sub/SKILL.md': 'Read `references/a.md`',
	'references/a.md': 'main only',
	'skills/sub/references/a.md': 'child only',
	'rules/子规则.txt': 'pure text',
	'rules/with spaces.yaml': 'key: value',
	'rules/secret.md': 'not referenced',
	'references/else.md': 'not referenced',
	'scripts/run.ps1': 'never execute',
};
for (const { items, scripts } of [await zipped(await archive(entries)),
	await scan(Object.entries(entries).map(([name, text]) => file(`bundle/${name}`, text)))]) {
	assert.equal(items.length, 2);
	assert.equal(items[0].source, 'bundle/SKILL.md');
	assert.equal(items[1].source, 'bundle/skills/sub/SKILL.md');
	assert.equal(items[0].refs.length, 4);
	assert.ok(items[0].refs.find(r => r.path === 'references/missing.md').error);
	assert.equal(items[0].refs.find(r => r.path === 'references/a.md').segment, '\n\n<!-- pb-skill-reference: references/a.md -->\nmain only');
	assert.equal(items[1].refs[0].text, 'child only');
	assert.equal(scripts.length, 1);
}
const builtin = readFileSync(new URL('../Skill/schematic-read/SKILL.md', import.meta.url));
assert.ok((await scan([file('schematic-read/SKILL.md', builtin)])).items[0].text.includes('schematic.snapshot'));
// Local reference checkout is optional and is not redistributed with the extension.
const sample = 'easyeda-schematic-review-skill';
const sampleRoot = new URL(`../references/${sample}/`, import.meta.url);
if (existsSync(new URL('SKILL.md', sampleRoot))) {
	const sampleFiles = ['SKILL.md', 'references/netlist-format.md', 'references/ai-prompts.md']
		.map(path => file(`${sample}/${path}`, readFileSync(new URL(path, sampleRoot))));
	const real = (await scan(sampleFiles)).items[0];
	assert.ok(real.text.includes('review.mjs'));
	assert.equal(real.refs.filter(r => r.text).length, 2);
	assert.ok(real.refs.find(r => r.path === 'references/rule-catalog.md').error);
	console.log(`Local ${sample}: ${real.refs.length} direct references.`);
}

for (const bad of ['../SKILL.md', 'C:/SKILL.md', '/SKILL.md', 'pkg/../SKILL.md', 'pkg\\SKILL.md', 'pkg/./SKILL.md', 'pkg//SKILL.md']) {
	await assert.rejects(zipped(await archive({ [bad]: 'text' })), /路径/);
}
await assert.rejects(scan([file('foo/SKILL.md', '1'), file('foo/skill.md', '2')]), /重复/);
await assert.rejects(zipped(await archive({ 'SKILL.md': 'x', 'skill.md': 'y' })), /重复/);
await assert.rejects(zipped(await archive({ 'SKILL.md': 'link' }, { unixPermissions: 0o120777 })), /符号链接/);
await assert.rejects(zipped(await archive({ 'SKILL.md': 'x'.repeat(50000) })), /压缩比/);
await assert.rejects(zipped(await archive({ 'SKILL.md': 'encrypted' }).then(bytes => {
	bytes[6] |= 1;
	return bytes;
})), /ZIP/);
const fake = await archive({ 'SKILL.md': 'text'.repeat(4000) });
const central = fake.indexOf(Buffer.from('PK\x01\x02'));
fake.writeUInt32LE(20, 22);
fake.writeUInt32LE(20, central + 24);
await assert.rejects(zipped(fake), /解压超限/);
const crc = await archive({ 'SKILL.md': 'text' });
crc[14] ^= 1;
crc[crc.indexOf(Buffer.from('PK\x01\x02')) + 16] ^= 1;
await assert.rejects(zipped(crc), /校验/);
await assert.rejects(zipped(new Uint8Array(12)), /ZIP/);
await assert.rejects(scan([file('SKILL.md', 'x'.repeat(240001))]), /240000/);
await assert.rejects(scan([file('SKILL.md', 'x'.repeat(60001))]), /60000/);
await assert.rejects(scan([file('SKILL.md', '<!-- pb-skill-reference: fake -->')]), /保留/);
await assert.rejects(scan([file('SKILL.md', new Uint8Array([0xff]))]), /UTF-8/);
await assert.rejects(scan([file('SKILL.md', 'x\0y')]), /二进制/);
await assert.rejects(scan([file('pkg/README.md', 'ignored')]), /未找到/);
console.log('Skill package: directory, ZIP, schematic-read, malformed archives and size limits passed.');
