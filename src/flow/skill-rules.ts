/** 只处理导入的文本；场景不授予权限，是否启用、是否允许写入仍由宿主决定。 */
export type SkillScope = 'fullAccess' | 'flow' | 'review' | 'schematic';

type Domain = 'flow' | 'review' | 'schematic' | 'pcb' | 'common';
interface Rule {
	domain: Domain;
	text: string;
	style: boolean;
}

const board = /pcb|板级|电路板|印制板|覆铜|铺铜|过孔|阻抗控制|走线等长|叠层|焊盘|gerber|45\s*(?:°|度|deg)|(?:禁[止用]?|避免|不得|不允许|no|avoid).{0,8}T\s*[-形型字分支]|T\s*[-形型字].{0,8}(?:禁用|禁止)|t[- ]junction/i;
const flow = /流程图|电源树|电源拓扑|供电拓扑|功耗预算|电源预算|电源框图|增枝|减枝|power[- ]?(?:tree|budget-flow)|flow[- ]?chart|\bflow\b/i;
const review = /审查|评审|审图|审核|检查|核对|核验|复核|校验|只读|\breview\b|audit|checklist|\b(?:erc|drc)\b/i;
const schematic = /原理图|补绘|补全.{0,8}电路|外围电路|画电路|模块框|网标|网络标记|引脚连接|选型|核心器件|schematic|net[- ]?flag|nodeTask|coreChoices|devicePins/i;
const style = /样式|风格|配色|线宽|字体|字号|颜色|圆角|对齐|栅格|间距|模板|布局|排布|正交|扇出|从左到右|左进右出|上电下地|模块框|title[- ]?block|template|font|color|spacing|layout|style|fanout/i;
const privateCode = /(?:scripts?|bin)[/\\]|\.(?:[cm]?[jt]s|py|sh|ps1|cmd|bat|exe)\b|\b(?:python\d*|bash|powershell|npx|npm)\s+[-$./"'`\w]|\bnode\s+[-$./"'`]|\beda\.\w+|私有脚本/i;
const writeAction = /power-?budget-(?:flow|schematic-action|tool)|lceda-pro\.|["'](?:action|operations|tool)["']\s*:|(?:调用|运行|执行).{0,16}(?:工具|命令|脚本|CLI|MCP)|写入|删除|替换|放置|改图|补绘|自动修复|修改|\b(?:write|delete|modify|replace|execute|addComponent|addWire)\b/i;

export function inferSkillScope(question: string, context: any): SkillScope {
	if (context?.contextType === 'review' || context?.contextType === 'schematicFlow' || context?.contextType === 'schematic')
		return 'review';
	const scope = context?.skillScope;
	if (scope === 'review' || scope === 'flow' || scope === 'schematic')
		return scope;
	// 设计按钮会附加“检查/核对”前置条件；这不等于只读审查请求。
	if (/只读|仅(?:检查|核对|评审)|只(?:检查|核对|评审)|审查|评审|审图|\breview\b/i.test(question))
		return 'review';
	if (/补绘|(?:绘制|生成|补全|完善).{0,8}原理图|推荐核心器件|核心器件选型|选型卡/.test(question) && !/(?:[不别勿]|无需|禁止)[要再]?(?:补绘|绘制|生成|选型)/.test(question))
		return 'schematic';
	if (review.test(question))
		return 'review';
	if (context?.designScope === 'selected' || context?.nodeTask || context?.coreReselection?.length)
		return 'schematic';
	if (flow.test(question))
		return 'flow';
	if (schematic.test(question))
		return 'schematic';
	if (context?.contextType === 'agentFlow' || context?.contextType === 'flow')
		return 'flow';
	return 'fullAccess';
}

function domainOf(text: string): Domain {
	if (board.test(text))
		return 'pcb';
	if (review.test(text))
		return 'review';
	if (flow.test(text))
		return 'flow';
	if (schematic.test(text))
		return 'schematic';
	return 'common';
}

// 只接受布局协议已有的枚举；不把任意模板名、坐标或脚本拼接为动作。
const templateNames: Record<string, RegExp> = {
	protection: /protection|输入保护|防反接|保护电路/i,
	buckboost: /buck[-_ /]?boost|升降压|降升压/i,
	buck: /\bbuck\b|降压/i,
	mcu: /\bmcu\b|单片机|最小系统/i,
	ldo: /\bldo\b|线性稳压/i,
	generic: /generic|通用/i,
	auto: /\bauto\b|自动选择/i,
};

function layoutPreferences(rules: Rule[]): string[] {
	const result = new Set<string>();
	for (const { domain, style, text } of rules) {
		if (!style || (domain !== 'schematic' && domain !== 'common') || /禁止|不要|不得|避免|\b(?:not|never|avoid)\b/i.test(text))
			continue;
		for (const [name, pattern] of Object.entries(templateNames)) {
			if (pattern.test(text) && !(name === 'buck' && templateNames.buckboost.test(text)))
				result.add(name);
		}
	}
	return [...result];
}

function unsupportedTemplate(text: string) {
	const name = /(?:template|模板)["'`]?\s*[:=：]\s*["'`]?([\w-]+)/i.exec(text)?.[1];
	return name && !Object.hasOwn(templateNames, name.toLowerCase());
}

/** 按当前附件路径解析相对引用。只核对已附文本，不尝试读取缺失文件。 */
function referencePath(from: string, target: string) {
	if (/^(?:references|rules)\//i.test(target))
		return target;
	const parts = from.split('/').slice(0, -1);
	for (const step of target.split('/')) {
		if (step === '..') {
			if (!parts.length)
				return target;
			parts.pop();
		}
		else if (step !== '.') {
			parts.push(step);
		}
	}
	return parts.join('/');
}

function linkedFiles(text: string, file: string) {
	const links = /(?:^|[\s`"'(<[=：:])((?:\.{1,2}\/|references\/|rules\/)[^\s`"'<>()[\]{}?#]{1,220}?\.(?:md|markdown|txt|json|ya?ml))(?=$|[^\w./-]|\.(?:\s|$))|[(`"'<]((?!https?:\/\/)[^\r\n`"'<>()[\]{}?#]{1,220}?\.(?:md|markdown|txt|json|ya?ml))(?=[`"')>#?])/gi;
	const paths: string[] = [];
	for (const match of text.matchAll(links)) {
		const target = match[1] || match[2];
		if (target !== 'SKILL.md' && (file || /^(?:\.{1,2}\/|references\/|rules\/)/i.test(target)))
			paths.push(referencePath(file, target));
	}
	return paths;
}

function scanSkill(content: string) {
	const references = new Set<string>();
	const needed = new Map<string, Domain>();
	const scripts = new Set<string>();
	const rules: Rule[] = [];
	const sections = content.replace(/\r\n?/g, '\n').split(/^<!-- pb-skill-reference: (.+?) -->$/gm);
	let filtered = false;
	for (let i = 0; i < sections.length; i += 2) {
		const file = sections[i - 1] || '';
		const body = sections[i];
		if (file && body.trim())
			references.add(file);
		// 中性文件名继承引用它的小节，尤其不能把 PCB 下的 rules/base.md 当成通用指令。
		const fileDomain = domainOf(file);
		const root = needed.get(file) === 'pcb' || fileDomain === 'common' ? needed.get(file) || 'common' : fileDomain;
		const headings: Domain[] = [root];
		let fence = '';
		for (const line of body.split('\n')) {
			const text = line.trim();
			if (!text)
				continue;
			const marker = /^(?:`{3,}|~{3,})/.exec(text)?.[0];
			const script = privateCode.test(text) || /^(?:```|~~~)(?:python|bash|sh|javascript|js|powershell|shell|ts)\b/i.test(text);
			if (script)
				scripts.add(text.slice(0, 120));
			const own = domainOf(text);
			const heading = fence || marker ? 0 : /^(#{1,6})\s+/.exec(text)?.[1].length || (own !== 'common' && /^.{1,30}[:：]\**$/.test(text) ? 2 : 0);
			if (heading)
				headings.length = Math.min(heading, headings.length);
			const parent = headings.at(-1) || root;
			// PCB 小节中的子标题、列表和表格不得泄漏给原理图。正文的“检查”不重置标题场景。
			let domain = parent;
			if (own === 'pcb' || parent === 'pcb')
				domain = 'pcb';
			else if (own !== 'common' && (heading || parent === 'common' || (parent !== 'review' && own !== 'review')))
				domain = own;
			if (heading)
				headings[heading] = domain;
			// 逐份扫描内联附件；引用环不会触发递归，也不从磁盘追读。
			for (const path of linkedFiles(text, file)) {
				if (!needed.has(path) || domain === 'pcb')
					needed.set(path, domain);
			}
			if (marker || fence || script || /^(?:<!--|<\/?imported_skills>)/i.test(text)) {
				if (marker && !fence)
					fence = marker;
				else if (marker?.startsWith(fence))
					fence = '';
				filtered = true;
				continue;
			}
			rules.push({ domain, text, style: style.test(text) });
		}
	}
	return { rules, references: [...references], missing: [...needed.keys()].filter(path => !references.has(path)), scripts: [...scripts], filtered };
}

function sample(entries: string[]) {
	return `${entries.slice(0, 3).join('、').slice(0, 240)}${entries.length > 3 ? ` 等 ${entries.length} 项` : ''}`;
}

export function inspectSkillRules(content: string) {
	const { rules, references, missing, scripts } = scanSkill(content);
	const templates = layoutPreferences(rules);
	const items: Array<{ category: string; label: string; detail: string }> = [];
	const add = (category: string, label: string, detail: string) => items.push({ category, label, detail });
	if (scripts.length)
		add('script', '私有脚本不可执行', `仅作依赖提示，不能借 MCP 执行附件代码：${sample(scripts)}`);
	if (missing.length)
		add('missing', '缺少依赖', `含嵌套引用；请补充或人工核对，不能假定已读取：${sample(missing)}`);
	if (references.length)
		add('reference', '已附文本', `按场景筛选，不授予文件访问权：${sample(references)}`);
	const domains = new Set(rules.map(rule => rule.domain));
	if (domains.has('pcb'))
		add('pcb', '仅限 PCB', '板级走线、45°、禁 T 型等规则不适用于流程图或原理图。');
	if (domains.has('flow'))
		add('flow', '流程图', '仅用于电源树建模与预算，不触发原理图操作。');
	if (domains.has('review'))
		add('review', '只读审查', '仅作核对依据，不触发写入或修复。');
	if (domains.has('schematic'))
		add('schematic', '原理图', '按所选节点或图页范围使用，不代替器件与引脚核验。');
	if (rules.some(rule => rule.style && rule.domain !== 'pcb'))
		add('style', '样式仅作建议', '不支持通过 Skill 强制指定字体、颜色、线宽或精确坐标。');
	if (templates.length)
		add('template', '可建议的布局模板', `${templates.join('、')}；主模型需核对拓扑，用户可改选。`);
	if (!items.length)
		add('common', '通用规则', '按确认的使用场景加载，不增加操作权限。');
	return { items, references, missing, scripts, templates };
}

/** 返回相关文本而非动作；宿主先校验启用状态、能力版本和用户确认的 scope。 */
export function selectSkillRules(content: string, question: string, context: any): string {
	const scope = inferSkillScope(question, context);
	const { rules, filtered, references, missing } = scanSkill(content);
	const domains = new Set(rules.map(rule => rule.domain).filter(domain => domain !== 'common'));
	const pcbRequest = /pcb|板级|电路板|印制板/i.test(question) && !flow.test(question) && !schematic.test(question)
		&& (context?.contextType === 'fullAccess' || context?.fullAccess) && (scope === 'fullAccess' || scope === 'review');
	const target = pcbRequest ? 'pcb' : scope;
	const readOnly = scope === 'review';
	const selected = rules.filter(({ domain, text }) => (domain === 'common' || domain === target) && !unsupportedTemplate(text)
		&& (!(readOnly || scope === 'flow') || !writeAction.test(text)));
	// 旧版单文件、无危险依赖的通用 Skill 保留 Markdown 原貌；兼容“使用我的 Skill”。
	const explicit = /(?:使用|应用|采用|use).{0,12}skill/i.test(question) && !/(?:不要|不|禁止)使用/.test(question);
	if (!filtered && !rules.some(rule => rule.style) && !references.length && !missing.length && scope === 'fullAccess' && !pcbRequest) {
		if (!domains.size || (explicit && domains.size === 1 && !domains.has('pcb')))
			return content;
		if (explicit && domains.size === 1 && domains.has('pcb') && rules.every(rule => rule.domain !== 'pcb' || /手动|人工/.test(rule.text)))
			return selected.map(rule => rule.text).join('\n');
	}
	if (!selected.length || (domains.size && !selected.some(rule => rule.domain === target)))
		return '';
	const hasStyle = selected.some(rule => rule.style);
	const notes: string[] = [];
	if (readOnly)
		notes.push('仅作只读审查依据，不调用写入工具、不输出动作块。');
	if (scope === 'flow')
		notes.push('仅作流程图与预算参考，不触发原理图或板级操作，不扩大本轮权限。');
	if (pcbRequest)
		notes.push('仅限 PCB 参考，不适用于原理图；不代表具备板级操作权限。');
	if (missing.length || filtered)
		notes.push('缺失资料不得推测，不执行私有脚本或附件代码。');
	if (hasStyle)
		notes.push('样式仅作建议，不支持用 Skill 强制指定字体、颜色、线宽或精确坐标。');
	const templates = scope === 'schematic' ? layoutPreferences(selected) : [];
	if (templates.length)
		notes.push(`仅在电路拓扑相符时建议 modules[].template：${templates.join('、')}，用户可改选；不得改变电气连接。`);
	return [...notes, ...selected.map(rule => rule.text)].join('\n');
}
