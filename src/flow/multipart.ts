function clean(value: unknown): string {
	return String(value ?? '').trim();
}

/** A blank grouping field is valid only with positive native netlist evidence. */
export async function verifyNativePackage(host: any, candidates: any[]): Promise<boolean> {
	try {
		const key = (meta: any) => JSON.stringify([meta?.libraryUuid, meta?.uuid]);
		const base = candidates[0];
		const ref = clean(base?.getState_Designator?.());
		const ids = candidates.map(p => clean(p.getState_UniqueId?.())).filter(Boolean);
		const names = candidates.map(p => clean(p.getState_SubPartName?.()));
		const supplier = clean(base?.getState_SupplierId?.()).toUpperCase();
		const group = (p: any) => clean(p.getState_OtherProperty?.()?.['Multi-Part Group']);
		if (candidates.length < 2 || !ref || !/^C\d+$/.test(supplier) || names.some(n => !n) || new Set(names).size !== candidates.length
			|| new Set(ids).size !== 1 || !base.getState_Component?.()?.uuid || !base.getState_Symbol?.()?.uuid || !base.getState_Footprint?.()?.uuid
			|| candidates.some(p => clean(p.getState_Designator?.()) !== ref || clean(p.getState_SupplierId?.()).toUpperCase() !== supplier
				|| group(p) !== group(base) || key(p.getState_Component?.()) !== key(base.getState_Component())
				|| key(p.getState_Symbol?.()) !== key(base.getState_Symbol()) || key(p.getState_Footprint?.()) !== key(base.getState_Footprint()))) {
			return false;
		}
		const raw = await host.sch_Netlist.getNetlist();
		const net = typeof raw === 'string' ? JSON.parse(raw) : raw;
		const rows = Object.entries(net?.components || {}).filter(([, row]: any) => clean(row?.props?.Designator) === ref);
		const row = rows[0]?.[1] as any;
		if (rows.length !== 1 || rows[0][0] !== ids[0] || clean(row.props['Supplier Part']).toUpperCase() !== supplier
			|| clean(row.props.Footprint) !== clean(base.getState_Footprint().uuid)) {
			return false;
		}
		const pins = (await Promise.all(candidates.map(p => p.getAllPins?.()))).flatMap(p => (Array.isArray(p) ? p : []).map(pin => clean(pin.getState_PinNumber?.())));
		return pins.length > 0 && pins.every(n => n && Object.prototype.hasOwnProperty.call(row.pinInfoMap || {}, n));
	}
	catch {
		return false;
	}
}
