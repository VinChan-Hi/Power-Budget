/** Model suggestions are never verified pin data. */
export function parsePinHypotheses(raw: string) {
	try {
		const parsed = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
		if (!Array.isArray(parsed))
			return [];
		const text = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
		return parsed.slice(0, 32).flatMap((row: any) => {
			const pin = text(row?.pin, 12);
			const possibleFunction = text(row?.possibleFunction, 100);
			const check = text(row?.check, 170);
			return /^[a-z\d]+$/i.test(pin) && possibleFunction && check
				? [{ pin, possibleFunction, alternative: text(row.alternative, 100), check }]
				: [];
		});
	}
	catch {
		return [];
	}
}

/** Fail closed for unstructured write actions when the round relied on speculative pin evidence. */
export function guardSpeculativeWrites(content: string, unverified: ReadonlySet<string>) {
	if (!unverified.size)
		return content;
	return content.replace(/```([^\r\n`]*)\r?\n([\s\S]*?)```/g, (block, language: string, body: string) => {
		try {
			const action = JSON.parse(body);
			if (!/^power-?budget-schematic-action$/i.test(language.trim()) && action?.format !== 'power-budget-schematic-action')
				return block;
			if (action.action === 'circuit' ? action.modules?.some((m: any) => m.parts?.some((p: any) => unverified.has(String(p.supplierId || '').trim().toUpperCase()))) : ['modify', 'generate'].includes(action.action))
				return '**仅供人工核对：**该方案涉及尚未核验的引脚，未生成可写入卡。请在原理图符号和对应封装的引脚表核对后再生成。';
		}
		catch { /* Invalid blocks are not executable. */ }
		return block;
	});
}
