/**
 * 随扩展打包的内置流程图案例（来自仓库 sample/）。
 * 通过宿主桥 getFlowSamples 提供给 iframe 的「案例」菜单。
 */
import motorMcu from '../../sample/01-5V电机与单片机.powerbudget.json' with { type: 'json' };
import stm32 from '../../sample/02-STM32-5V转3.3V.powerbudget.json' with { type: 'json' };
import acdc2400w from '../../sample/03-2400W-ACDC电源树.powerbudget.json' with { type: 'json' };
import pmic from '../../sample/04-PMIC多路供电.powerbudget.json' with { type: 'json' };
import car from '../../sample/05-小车电源树.powerbudget.json' with { type: 'json' };
import embodied48v from '../../sample/06-具身智能48V多路降压.powerbudget.json' with { type: 'json' };
import all3v3Modules from '../../sample/07-全3.3V模块供电.powerbudget.json' with { type: 'json' };

export interface FlowSample {
	id: string;
	filename: string;
	title: string;
	payload: any;
}

const SAMPLES: FlowSample[] = [
	{ id: 'motor-mcu', filename: '01-5V电机与单片机.powerbudget.json', title: '', payload: motorMcu },
	{ id: 'stm32-3v3', filename: '02-STM32-5V转3.3V.powerbudget.json', title: '', payload: stm32 },
	{ id: 'acdc-2400w', filename: '03-2400W-ACDC电源树.powerbudget.json', title: '', payload: acdc2400w },
	{ id: 'pmic-multi-rail', filename: '04-PMIC多路供电.powerbudget.json', title: '', payload: pmic },
	{ id: 'car-power-tree', filename: '05-小车电源树.powerbudget.json', title: '', payload: car },
	{ id: 'embodied-48v', filename: '06-具身智能48V多路降压.powerbudget.json', title: '', payload: embodied48v },
	{ id: 'all-3v3-modules', filename: '07-全3.3V模块供电.powerbudget.json', title: '', payload: all3v3Modules },
];

export function listFlowSamples(): FlowSample[] {
	return SAMPLES.map((sample) => {
		const payload = JSON.parse(JSON.stringify(sample.payload));
		const title = String(payload?.document?.title || sample.filename.replace(/\.powerbudget\.json$/i, '')).trim();
		return { id: sample.id, filename: sample.filename, title, payload };
	});
}
