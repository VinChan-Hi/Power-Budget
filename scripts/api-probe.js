/* eslint-disable */
/**
 * 电源预算 / EDA API 实测脚本 v6（符号 + 导线组合）
 *
 * 验证「引脚 → 短导线 → 电源符号」是否成网，以及符号应放在导线端点还是中间。
 */
const report = { facts: {} };
const facts = report.facts;

async function unwrap(pending) {
	const result = await pending;
	if (result && typeof result === 'object' && 'ok' in result) {
		if (result.ok)
			return result.value;
		throw new Error(JSON.stringify(result.error));
	}
	return result;
}

const stamp = Date.now();
const projectId = await eda.dmt_Project.createProject(`PB Wire Flag ${stamp}`, `pb-wire-flag-${stamp}`);
await eda.dmt_Project.openProject(projectId);
await eda.dmt_Project.waitForReady();
const schematicUuid = await eda.dmt_Schematic.createSchematic();
await eda.dmt_Project.waitForReady();

const info = await eda.dmt_Project.getCurrentProjectInfo();
const schematic = info.data.find(item => item.itemType === 'Schematic' && item.uuid === schematicUuid);
const ctx = { projectId, schematicName: schematic.name, pageName: schematic.page[0].name };

const devices = await eda.lib_Device.search('AMS1117-3.3', undefined, undefined, undefined, 1, 1);
const device = devices[0];
const placed = await unwrap(eda.sch_SourcePrimitiveComponent.add({
	...ctx,
	libraryUuid: device.libraryUuid,
	name: device.name,
	x: 3000,
	y: 3000,
	designator: 'U1',
}));
const pins = await unwrap(eda.sch_SourcePin.getGeometry({ ...ctx, primitiveId: placed.primitiveId }));
const vin = pins.find(pin => /^VIN$/i.test(pin.pinName));
facts.vin = { x: vin.x, y: vin.y };

await unwrap(eda.sch_SourcePrimitiveWire.add({ ...ctx, line: [[vin.x, vin.y], [vin.x - 200, vin.y]] }));

const candidates = [
	{ x: vin.x - 200, y: vin.y, rotation: 0, net: 'VB_END0' },
	{ x: vin.x - 200, y: vin.y, rotation: 180, net: 'VB_END180' },
	{ x: vin.x - 100, y: vin.y, rotation: 0, net: 'VB_MID' },
	{ x: vin.x - 200, y: vin.y - 20, rotation: 0, net: 'VB_OFF20' },
];
facts.flags = [];
for (const candidate of candidates) {
	const flag = await unwrap(eda.sch_SourcePrimitiveComponent.addNetFlag({ ...ctx, type: 'Power', ...candidate }));
	facts.flags.push({ ...candidate, primitiveId: flag.primitiveId });
}

await unwrap(eda.sch_SourceDocument.waitForPersistReady({ projectId }));
const tabId = await eda.dmt_EditorControl.openDocument(schematic.page[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(tabId);
await unwrap(eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 }));

const parsed = JSON.parse(await eda.sch_Netlist.getNetlist('EasyEDA'));
const comp = Object.values(parsed.components)[0];
facts.pinNets = Object.fromEntries(Object.entries(comp.pinInfoMap).map(([key, pin]) => [key, { name: pin.name, net: pin.net }]));
return report;
