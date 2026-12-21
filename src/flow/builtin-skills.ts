import powerDesignSource from '../../Skill/power-design/SKILL.md';
import schematicGenerateSource from '../../Skill/schematic-generate/SKILL.md';
import schematicModifySource from '../../Skill/schematic-modify/SKILL.md';
import schematicReadSource from '../../Skill/schematic-read/SKILL.md';

export const POWER_DESIGN_SKILL_ID = 'powerDesign';
export type BuiltinSkillId = 'schematicRead' | 'schematicGenerate' | 'schematicModify' | typeof POWER_DESIGN_SKILL_ID;

export interface BuiltinAiSkill {
	id: BuiltinSkillId;
	name: string;
	description: string;
	content: string;
	source: string;
}

function stripFrontmatter(raw: string): string {
	return String(raw ?? '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
}

/**
 * 内置原理图 Skills。文件位于仓库 Skill/ 目录；构建时以原文嵌入并随扩展打包。
 * 它们只描述 AI 工作流，真正写入仍由宿主 Source API 与用户确认卡执行。
 */
export const BUILTIN_AI_SKILLS: BuiltinAiSkill[] = [
	{
		id: 'schematicRead',
		name: '读取原理图的 AI 工作流',
		description: '读取当前原理图快照、图框区域与已有器件/网络，用于分析、评审和定位；不直接写入原理图。',
		content: stripFrontmatter(schematicReadSource),
		source: 'Skill/schematic-read/SKILL.md',
	},
	{
		id: 'schematicGenerate',
		name: '从电源树放置器件/生成原理图',
		description: '将当前流程图中已绑定器件的节点生成到当前原理图页，放置缺失器件并添加引脚导线与网络标记。',
		content: stripFrontmatter(schematicGenerateSource),
		source: 'Skill/schematic-generate/SKILL.md',
	},
	{
		id: 'schematicModify',
		name: '修改原理图',
		description: '基于当前原理图快照，经用户确认后修改器件属性、位号、坐标、导线或网络标记。',
		content: stripFrontmatter(schematicModifySource),
		source: 'Skill/schematic-modify/SKILL.md',
	},
	{
		id: POWER_DESIGN_SKILL_ID,
		name: '电源原理图设计与额定校核',
		description: '按真实器件证据完成 LDO、Buck、四开关 Buck-Boost 及直流输入保护与滤波的选型、补绘和审查。',
		content: stripFrontmatter(powerDesignSource),
		source: 'Skill/power-design/SKILL.md',
	},
];

export function getBuiltinAiSkills(): BuiltinAiSkill[] {
	return BUILTIN_AI_SKILLS;
}

interface PowerDesignTask {
	node?: {
		role?: string;
		title?: string;
		description?: string;
		power?: { processLoad?: boolean };
		binding?: { designNotes?: string; portOnly?: boolean };
	};
}

const powerDesignTerms = /\b(?:ldo|buck(?:[\s_/-]*boost)?|tvs|dc[\s/-]*dc|voltage regulator|power (?:supply|filter|schematic)|input (?:protection|filter)|reverse[\s-]+polarity|ideal[\s-]+diode|common[\s-]+mode[\s-]+(?:choke|filter))\b|电源(?:原理图|电路|输入保护|滤波)|输入(?:保护|滤波)|稳压|降压|升降压|降升压|四开关|反接|倒灌|理想二极管|瞬态抑制|浪涌保护|共模(?:滤波|电感|扼流)/i;

/** Caller supplies only the selected task entries and enforces the actual schematic/review scope. */
export function shouldLoadPowerDesignSkill(question: string, tasks: readonly PowerDesignTask[] = []): boolean {
	return powerDesignTerms.test(question) || tasks.some(({ node }) => {
		if (!node || node.binding?.portOnly || node.role === 'negative' || node.role === 'ground')
			return false;
		return node.role === 'convert' || (node.role === 'process' && node.power?.processLoad === false)
			|| powerDesignTerms.test([node.title, node.description, node.binding?.designNotes].join(' '));
	});
}
