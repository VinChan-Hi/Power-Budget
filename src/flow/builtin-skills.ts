import schematicGenerateSource from '../../Skill/schematic-generate/SKILL.md';
import schematicModifySource from '../../Skill/schematic-modify/SKILL.md';
import schematicReadSource from '../../Skill/schematic-read/SKILL.md';

export type BuiltinSkillId = 'schematicRead' | 'schematicGenerate' | 'schematicModify';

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
];

export function getBuiltinAiSkills(): BuiltinAiSkill[] {
	return BUILTIN_AI_SKILLS;
}
