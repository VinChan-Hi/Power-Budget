/* eslint-disable */
/**
 * 探测临时工程的删除语义（是否真的删除、返回 false 是否代表失败）
 */
const ids = [
	'4e6cc7b0b61d46d599f858b3e52a1add',
	'0b279d3278be414e8563dbc626f80223',
	'a4f362b59fac43a8a7cda93141677835',
	'ba725bc52a8444bdbfe11f5834cfdc15',
	'9583715e23bc41d79cee58e05e3b183a',
];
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
