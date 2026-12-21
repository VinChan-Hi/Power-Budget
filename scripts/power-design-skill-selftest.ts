import assert from 'node:assert/strict';
import { getBuiltinAiSkills, POWER_DESIGN_SKILL_ID, shouldLoadPowerDesignSkill } from '../src/flow/builtin-skills';

const power = getBuiltinAiSkills().filter(skill => skill.id === POWER_DESIGN_SKILL_ID);
assert.equal(power.length, 1, 'power design is registered once');
assert.equal(power[0].source, 'Skill/power-design/SKILL.md');
assert(!power[0].content.startsWith('---'), 'bundled instructions omit frontmatter');
for (const topic of ['LDO', 'Buck', 'Buck-Boost', '反接保护', 'TVS', '共模滤波', '引脚', '额定'])
	assert(power[0].content.includes(topic), `bundled instructions cover ${topic}`);

assert(shouldLoadPowerDesignSkill('补绘选中节点', [{ node: { role: 'convert', title: '5V' } }]));
assert(shouldLoadPowerDesignSkill('补绘选中节点', [{ node: { role: 'process', power: { processLoad: false } } }]));
assert(shouldLoadPowerDesignSkill('补绘选中节点', [{ node: { role: 'process', title: '理想二极管' } }]));
assert(shouldLoadPowerDesignSkill('Review the common-mode filter'));
assert(!shouldLoadPowerDesignSkill('补绘选中节点', [{ node: { role: 'process', title: 'MCU', power: { processLoad: true } } }]));
assert(!shouldLoadPowerDesignSkill('补绘选中节点', [{ node: { role: 'ground', title: 'Buck PGND' } }]));
assert(!shouldLoadPowerDesignSkill('补绘选中节点', [{ node: { role: 'positive', title: '输入保护', binding: { portOnly: true } } }]));
assert(!shouldLoadPowerDesignSkill('校核 FPGA 高速接口与 RF 匹配'));
