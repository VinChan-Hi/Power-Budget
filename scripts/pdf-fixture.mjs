// Run via pdf-reader-test.py. Generate only in memory: no build output, EDA or user files.
import fs from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, PDFString, rgb, StandardFonts } from 'pdf-lib';
import { bundlePdfReader } from '../build/utils.ts';

const pdf = await PDFDocument.create();
pdf.registerFontkit(fontkit);
const chinese = await pdf.embedFont(fs.readFileSync('font/SourceHanSansCN-Normal.otf'), { subset: true });
const english = await pdf.embedFont(StandardFonts.Helvetica);
const page = pdf.addPage([420, 300]);
page.drawText('电源芯片手册', { font: chinese, size: 22, x: 32, y: 256 });
// Column-major, deliberately not in reading order.
for (const [x, cells] of [[265, ['Unit', 'V', 'mA']], [30, ['参数', '输入电压', '输出电流']], [180, ['Max', '5.5', '700']]]) {
	cells.forEach((value, row) => page.drawText(value, {
		font: x === 30 ? chinese : english,
		size: 12,
		x,
		y: 200 - 26 * row + (x === 180 ? 0.8 : 0),
	}));
}
const imageOnly = pdf.addPage([250, 500]);
imageOnly.drawRectangle({ x: 75, y: 200, width: 100, height: 100, color: rgb(0.8, 0.1, 0.1) });
// Non-embedded Chinese CID font, no ToUnicode. Requires the bundled GB-EUC-H + Adobe-GB1 CMaps.
const legacy = pdf.addPage([420, 300]);
const cid = pdf.context.obj({
	Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'STSong-Light',
	CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 2 },
	FontDescriptor: {
		Type: 'FontDescriptor', FontName: 'STSong-Light', Flags: 6, FontBBox: [-25, -254, 1000, 880],
		ItalicAngle: 0, Ascent: 880, Descent: -120, CapHeight: 880, StemV: 93,
	},
});
const font = pdf.context.obj({
	Type: 'Font', Subtype: 'Type0', BaseFont: 'STSong-Light', Encoding: 'GB-EUC-H', DescendantFonts: [pdf.context.register(cid)],
});
legacy.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F0: pdf.context.register(font) } }));
legacy.node.addContentStream(pdf.context.register(pdf.context.stream('BT /F0 18 Tf 30 160 Td <B5E7D4B4> Tj ET')));
const data = Buffer.from(await pdf.save()).toString('base64');

const long = await PDFDocument.create();
for (let i = 1; i < 1500; i++)
	long.addPage();
long.addPage().drawText('Last page');
const last = Buffer.from(await long.save()).toString('base64');
long.addPage();
const overflow = Buffer.from(await long.save()).toString('base64');
const js = await bundlePdfReader(process.cwd());
process.stdout.write(JSON.stringify({ js, data, last, overflow }));
