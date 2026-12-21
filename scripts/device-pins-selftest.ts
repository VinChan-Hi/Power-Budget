import assert from 'node:assert/strict';
import { executeAiToolCall } from '../src/flow/ai-tools';

const details: Record<string, any> = {
	'dev-cap': {
		name: 'CL10B104KB8NNNC', uuid: 'dev-cap', libraryUuid: 'lib-sys', description: '100nF 50V X7R',
		subPartNames: ['CL10B104KB8NNNC.1'],
		association: { symbol: { uuid: 'sym-cap', libraryUuid: 'lib-sys' } },
		property: { supplierId: 'C1591', otherProperty: { 'Supplier Part': 'C1591', Manufacturer: 'SAMSUNG', Polarity: '', 'Voltage Rated': '50V' } },
	},
	'dev-opa': {
		name: 'OPA2320AID', uuid: 'dev-opa', libraryUuid: 'lib-sys', description: 'dual op amp',
		subPartNames: ['OPA2320AID.1', 'OPA2320AID.2'],
		association: { symbol: { uuid: 'sym-opa', libraryUuid: 'lib-sys' } },
		property: { supplierId: 'C2861439', otherProperty: { 'Supplier Part': 'C2861439' } },
	},
};
const summaries: Record<string, any> = {
	C1591: { name: 'CL10B104KB8NNNC', uuid: 'dev-cap', symbol: { name: 'CL10B104KB8NNNC', uuid: 'sym-cap', libraryUuid: '' }, otherProperty: { Supplier: 'C1591', 'Supplier Part': 'C1591', Manufacturer: 'SAMSUNG' }, description: '100nF 50V X7R', footprintName: '0603' },
	C2861439: { name: 'OPA2320AID', uuid: 'dev-opa', symbol: { name: 'OPA2320AID', uuid: 'sym-opa', libraryUuid: '' }, otherProperty: { Supplier: 'C2861439', 'Supplier Part': 'C2861439' }, description: 'dual op amp', footprintName: 'SOIC-8' },
};
const pinSets: Record<string, any[]> = {
	'sym-cap': [
		{ pinNumber: '1', pinName: '1', direction: 'Undefined' },
		{ pinNumber: '2', pinName: '2', direction: 'Undefined' },
	],
	'sym-opa': [
		{ pinNumber: '1', pinName: 'OUT A', direction: 'OUT' },
		{ pinNumber: '2', pinName: '-IN A', direction: 'Undefined' },
		{ pinNumber: '3', pinName: '+IN A', direction: 'Undefined' },
		{ pinNumber: '4', pinName: 'V-', direction: 'Power' },
		{ pinNumber: '8', pinName: 'V+', direction: 'Power' },
	],
};
let searchFallbackCalls = 0;
const detailCalls: string[] = [];
const geometryCalls: Array<{ symbol: string; unit?: string }> = [];
(globalThis as any).eda = {
	lib_Device: {
		searchByProperties: async (props: any) => {
			const found = summaries[props.supplierId];
			return found ? [found] : [];
		},
		search: async () => {
			searchFallbackCalls++;
			return [];
		},
		get: async (uuid: string, libraryUuid?: string) => {
			detailCalls.push(`${uuid}:${libraryUuid || ''}`);
			const detail = details[uuid];
			return detail ? { ok: true, value: detail } : { ok: false, error: { message: 'not found' } };
		},
	},
	lib_Symbol: {
		getGeometry: async (symbol: string, library: string, unit?: string) => {
			geometryCalls.push({ symbol, ...(unit === undefined ? {} : { unit }) });
			if (symbol === 'sym-opa') {
				if (!unit || unit === 'OPA2320AID.1')
					return { subPartName: 'OPA2320AID.1', pins: pinSets['sym-opa'] };
				if (unit === 'OPA2320AID.2')
					return { subPartName: 'OPA2320AID.2', pins: pinSets['sym-opa'].slice(1, 4).map(pin => ({ ...pin, pinNumber: `1${pin.pinNumber}` })) };
			}
			if (symbol === 'sym-cap') {
				// 真实 EDA 对单部件符号：即使传了 ".1"，也不返回 subPartName，但 pins 是完整的。
				return { pins: pinSets['sym-cap'] };
			}
			return undefined;
		},
	},
};

const capPins = await executeAiToolCall({ tool: 'devicePins', arguments: { supplierId: 'C1591' } }, undefined, { deviceSearch: true });
assert.equal(capPins.ok, true, `single-unit capacitor devicePins should succeed: ${capPins.error || ''}`);
assert.equal((capPins.data as any).pins?.length, 2, 'single-unit capacitor must return its two real pins');
assert.equal((capPins.data as any).pins?.[0].number, '1');
assert.equal((capPins.data as any).libraryUuid, 'lib-sys');
assert.equal((capPins.data as any).symbolUuid, 'sym-cap');
assert.equal((capPins.data as any).symbolLibraryUuid, 'lib-sys');
assert.equal((capPins.data as any).units, undefined, 'single-unit .1 must not be reported as multi-unit');
assert.equal(searchFallbackCalls, 0, 'exact C lookup should be hydrated by uuid instead of falling back to keyword search');
assert(detailCalls.includes('dev-cap:'), 'exact search result without libraryUuid should be hydrated from lib.get');

const capInfo = await executeAiToolCall({ tool: 'deviceInfo', arguments: { supplierId: 'C1591' } }, undefined, { deviceSearch: true });
assert.equal(capInfo.ok, true);
assert.equal((capInfo.data as any).libraryUuid, 'lib-sys', 'deviceInfo must include placement libraryUuid');
assert.equal((capInfo.data as any).symbolUuid, 'sym-cap');
assert.equal((capInfo.data as any).manufacturer, 'SAMSUNG');

const opaPins = await executeAiToolCall({ tool: 'devicePins', arguments: { supplierId: 'C2861439' } }, undefined, { deviceSearch: true });
assert.equal(opaPins.ok, true, `multi-unit op amp devicePins should succeed: ${opaPins.error || ''}`);
assert.equal((opaPins.data as any).units?.length, 2, 'true multi-unit symbol must return units');
assert.equal((opaPins.data as any).units?.[0].subPartName, 'OPA2320AID.1');
assert.equal((opaPins.data as any).units?.[1].subPartName, 'OPA2320AID.2');
assert.equal((opaPins.data as any).units?.[1].pins.length, 3);
assert(geometryCalls.some(call => call.symbol === 'sym-opa' && call.unit === 'OPA2320AID.2'));

console.log('Device pins: single-unit ".1" without subPartName, true multi-unit, libraryUuid identity and exact hydration passed');
