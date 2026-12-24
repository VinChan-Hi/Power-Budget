import type { FlowGraph, SchematicContext } from './types';
import { getAiCapabilities } from './ai';
import { checkNodeCircuits } from './circuit-check';
import { verifyPlanSources } from './datasheets';
import { validateDesignPlan } from './design-plan';
import { movePcbComponent, readLiveEda } from './eda-live';
import {
	applySchematicOperations,
	captureSelection,
	generateFromFlow,
	importCoreComponentsToSchematic,
	readSchematicSnapshot,
} from './engine';
import { renameSchematicNets } from './net-rename';
import { applyNodeCircuits, discardNodeCircuitFrames, previewNodeCircuits } from './node-circuit';
import { runOfficialRouting } from './official-routing';
import { reconcileBinding } from './reconcile-binding';

interface Target { projectId: string; documentUuid: string; documentType: number }

async function active(target: Target) {
	const e = eda as any;
	const project = await e.dmt_Project.getCurrentProjectInfo();
	const doc = await e.dmt_SelectControl.getCurrentDocumentInfo();
	if (!target?.projectId || !target.documentUuid || ![1, 3].includes(target.documentType)
		|| project?.uuid !== target.projectId || doc?.uuid !== target.documentUuid || Number(doc.documentType) !== target.documentType
		|| (doc.parentProjectUuid && doc.parentProjectUuid !== target.projectId)) {
		throw new Error('CLI 任务的工程或活动文档已变化');
	}
}

function context(value: any, target: Target): SchematicContext {
	if (!value || target.documentType !== 1 || value.projectId !== target.projectId || value.pageUuid !== target.documentUuid)
		throw new Error('CLI 原理图任务缺少精确上下文');
	return value;
}

/** Fixed business dispatcher. It accepts no JavaScript/source path and always rechecks the live target. */
export async function dispatchCliEdaTask(input: unknown) {
	const ticket = String((input as any)?.ticket || '');
	if (!/^[a-f0-9]{32}$/.test(ticket))
		throw new Error('无效的 CLI 任务票据');
	const key = `powerBudget.cliTask.${ticket}`;
	const stored = (eda as any).sys_Storage.getExtensionUserConfig(key);
	if (!stored || typeof stored !== 'object' || Array.isArray(stored) || stored.ticket !== ticket
		|| !Number.isFinite(stored.createdAt) || Date.now() - stored.createdAt > 60000) {
		throw new Error('无效、已使用或已过期的 CLI 任务');
	}
	// 删除成功后才执行，确保外部调用者不能重放同一写任务。
	if (!await (eda as any).sys_Storage.deleteExtensionUserConfig(key))
		throw new Error('CLI 任务票据无法失效，未执行');
	const data = stored;
	const target = data.target as Target;
	const task = data.task && typeof data.task === 'object' && !Array.isArray(data.task) ? data.task : {};
	const method = String(task.method || '');
	const params = task.params && typeof task.params === 'object' && !Array.isArray(task.params) ? task.params : {};
	await active(target);
	const caps = getAiCapabilities();
	let result: unknown;
	if (method === 'probe') {
		result = true;
	}
	else if (method.startsWith('live:')) {
		result = await readLiveEda(method.slice(5), params.args || {}, target);
	}
	else if (method === 'pcb.move') {
		if (!caps.schematicRead || !caps.schematicModify)
			throw new Error('PCB 受控移动能力已关闭');
		result = await movePcbComponent(params.args || {}, target);
	}
	else if (method === 'sch.routeLab') {
		if (!caps.schematicRead || !caps.schematicModify)
			throw new Error('原理图布线实验能力已关闭');
		result = await runOfficialRouting(params.args || {}, target);
	}
	else if (method === 'captureSelection') {
		result = await captureSelection();
	}
	else if (method === 'readSchematicSnapshot') {
		result = await readSchematicSnapshot();
	}
	else if (method === 'generate') {
		if (!caps.schematicGenerate)
			throw new Error('原理图生成能力已关闭');
		result = await generateFromFlow(params.graph as FlowGraph, context(params.context, target));
	}
	else if (method === 'importCoreComponents') {
		if (!caps.schematicGenerate || !caps.deviceSearch)
			throw new Error('核心器件导入能力已关闭');
		result = await importCoreComponentsToSchematic(params.graph as FlowGraph, context(params.context, target));
	}
	else if (method === 'applySchematicOperations') {
		if (!caps.schematicModify)
			throw new Error('原理图修改能力已关闭');
		result = await applySchematicOperations(params.operations, context(params.context, target));
	}
	else if (method === 'checkNodeCircuits') {
		result = await checkNodeCircuits(params.nodes, context(params.context, target));
	}
	else if (method === 'applyNodeCircuits') {
		if (!caps.deviceSearch || !caps.schematicGenerate || !caps.schematicRead || (params.phase === 'circuit' && !caps.schematicModify))
			throw new Error('节点原理图写入能力已关闭');
		const current = context(params.context, target);
		validateDesignPlan(params.graph, params.modules, params.phase, params.selectedNodeIds, { allowIncomplete: params.allowIncomplete === true });
		await verifyPlanSources(current.projectId, params.modules);
		result = await applyNodeCircuits(params.graph, params.modules, current, params.phase, { allowIncomplete: params.allowIncomplete === true });
	}
	else if (method === 'validateNodeCircuitPlan') {
		validateDesignPlan(params.graph, params.modules, 'circuit', params.selectedNodeIds, { allowIncomplete: params.allowIncomplete === true });
		result = true;
	}
	else if (method === 'previewNodeCircuits') {
		if (!caps.deviceSearch || !caps.schematicGenerate || !caps.schematicRead || !caps.schematicModify)
			throw new Error('节点预画框能力已关闭');
		result = await previewNodeCircuits(params.graph, params.modules, context(params.context, target));
	}
	else if (method === 'discardNodeCircuitFrames') {
		result = await discardNodeCircuitFrames(params.rectangleIds || [], params.textIds || [], context(params.context, target));
	}
	else if (method === 'renameSchematicNets') {
		if (!caps.schematicRead || !caps.schematicModify)
			throw new Error('原理图改名能力已关闭');
		result = await renameSchematicNets(context(params.context, target), params.renames, params.wires);
	}
	else if (method === 'reconcileBinding') {
		result = await reconcileBinding(params.graph, params.nodeId, context(params.context, target), params.choice);
	}
	else {
		throw new Error(`不支持的 CLI 业务任务：${method}`);
	}
	await active(target);
	return result;
}
