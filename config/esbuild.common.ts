import type esbuild from 'esbuild';

export default {
	entryPoints: {
		index: './src/index',
	},
	entryNames: '[name]',
	assetNames: '[name]',
	bundle: true, // 用于内部方法调用，请勿修改
	minify: true,
	keepNames: true,
	charset: 'utf8',
	loader: { '.md': 'text' },
	outdir: './dist/',
	sourcemap: undefined,
	platform: 'browser', // 用于内部方法调用，请勿修改
	format: 'iife', // 用于内部方法调用，请勿修改
	globalName: 'edaEsbuildExportName', // 用于内部方法调用，请勿修改
	treeShaking: true,
	ignoreAnnotations: true,
	define: {},
	external: [],
	// EDA 扩展脚本运行在 with(sandbox) 中，沙箱把 Function 置为 undefined；
	// @pdf-lib/fontkit 的依赖在模块顶层使用 Function.prototype，导致整个扩展入口加载失败。
	// 这里在入口作用域还原真实的 Function，保证模块可以正常初始化。
	banner: {
		js: 'const Function = (function(){}).constructor;',
	},
} satisfies Parameters<(typeof esbuild)['build']>[0];
