import assert from 'node:assert/strict';
import { verifyNativePackage } from '../src/flow/multipart';

const component = { uuid: 'dev', libraryUuid: 'lib' };
const symbol = { uuid: 'sym', libraryUuid: 'lib' };
const footprint = { uuid: 'fp', libraryUuid: 'lib' };
const part = (unit: string, uid: string, pins: number[]) => ({
	getState_Designator: () => 'U7', getState_SubPartName: () => unit, getState_UniqueId: () => uid,
	getState_SupplierId: () => 'C2861439', getState_OtherProperty: () => ({ 'Multi-Part Group': '' }),
	getState_Component: () => component, getState_Symbol: () => symbol, getState_Footprint: () => footprint,
	getAllPins: async () => pins.map(pin => ({ getState_PinNumber: () => String(pin) })),
});
const a = part('OPA2320AID.1', 'gge7', [1, 2, 3, 4, 8]);
const b = part('OPA2320AID.2', '', [5, 6, 7]);
const u7 = { props: { Designator: 'U7', 'Supplier Part': 'C2861439', Footprint: 'fp' }, pinInfoMap: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map(p => [p, {}])) };
const host = (components: object) => ({ sch_Netlist: { getNetlist: async () => JSON.stringify({ components }) } });
assert.equal(await verifyNativePackage(host({ gge7: u7 }), [a, b]), true);
assert.equal(await verifyNativePackage(host({ gge7: u7, gge9: u7 }), [a, b]), false);
assert.equal(await verifyNativePackage(host({ gge7: u7 }), [a, part('OPA2320AID.2', 'gge9', [5, 6, 7])]), false);
assert.equal(await verifyNativePackage(host({ gge7: u7 }), [a, part('OPA2320AID.2', '', [9])]), false);
console.log('Native multipart package: U7 two symbols, one netlist footprint; duplicate and mismatch rejected');
