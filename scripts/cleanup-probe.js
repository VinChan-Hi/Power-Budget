/* eslint-disable */
/**
 * 探测临时工程的删除语义（是否真的删除、返回 false 是否代表失败）
 */
// 本地调试时才提供待清理的临时工程 UUID（逗号分隔）；不要把真实工程 ID 提交到仓库。
// 例：globalThis.PB_CLEANUP_PROJECT_IDS = 'uuid-1,uuid-2';
const ids = String(typeof globalThis === 'undefined' ? '' : globalThis.PB_CLEANUP_PROJECT_IDS || '')
	.split(',')
	.map(id => id.trim())
	.filter(Boolean);
if (!ids.length) {
	console.warn('未提供 PB_CLEANUP_PROJECT_IDS，已跳过临时工程清理探测。');
	return [];
}
const out = [];
for (const id of ids) {
	let before = null;
	try {
		before = await eda.dmt_Project.getProjectInfo(id);
	}
	catch {
		before = null;
	}
	let deleted;
	try {
		deleted = await eda.dmt_Project.deleteProject(id);
	}
	catch (error) {
		deleted = String(error?.message ?? error);
	}
	await new Promise(resolve => eda.sys_Timer.setTimeoutTimer(`probe-${id}`, 500, resolve)).catch(() => undefined);
	let after = null;
	try {
		after = await eda.dmt_Project.getProjectInfo(id);
	}
	catch {
		after = null;
	}
	out.push({ id, beforeName: before?.friendlyName ?? null, deleted, stillThere: Boolean(after) });
}
return out;
