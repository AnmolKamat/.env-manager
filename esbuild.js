const esbuild = require("esbuild");
const path = require("path");
const fs = require("fs");

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/**
 * @type {import('esbuild').Plugin}
 */
const esbuildProblemMatcherPlugin = {
	name: 'esbuild-problem-matcher',

	setup(build) {
		build.onStart(() => {
			console.log('[watch] build started');
		});
		build.onEnd((result) => {
			result.errors.forEach(({ text, location }) => {
				console.error(`✘ [ERROR] ${text}`);
				if (location) {
					console.error(`    ${location.file}:${location.line}:${location.column}:`);
				}
			});
			console.log('[watch] build finished');
		});
	},
};

/**
 * Plugin to copy static webview assets (CSS) to dist/.
 * @type {import('esbuild').Plugin}
 */
const copyWebviewAssetsPlugin = {
	name: 'copy-webview-assets',
	setup(build) {
		build.onEnd(() => {
			const distDir = path.resolve(__dirname, 'dist');
			if (!fs.existsSync(distDir)) {
				fs.mkdirSync(distDir, { recursive: true });
			}

			// Copy webview.css to dist/
			const cssSource = path.resolve(__dirname, 'src', 'webview', 'webview.css');
			const cssDest = path.resolve(distDir, 'webview.css');
			if (fs.existsSync(cssSource)) {
				fs.copyFileSync(cssSource, cssDest);
				console.log('  Copied webview.css → dist/');
			}
		});
	},
};

async function main() {
	// ── Build 1: Extension host (Node.js) ──
	const extCtx = await esbuild.context({
		entryPoints: [
			'src/extension.ts'
		],
		bundle: true,
		format: 'cjs',
		minify: production,
		sourcemap: !production,
		sourcesContent: false,
		platform: 'node',
		outfile: 'dist/extension.js',
		external: ['vscode'],
		logLevel: 'silent',
		plugins: [
			copyWebviewAssetsPlugin,
			esbuildProblemMatcherPlugin,
		],
	});

	// ── Build 2: Webview script (browser) ──
	const webCtx = await esbuild.context({
		entryPoints: [
			'src/webview/webview.js'
		],
		bundle: true,
		format: 'iife',
		minify: production,
		sourcemap: !production,
		sourcesContent: false,
		platform: 'browser',
		outfile: 'dist/webview.js',
		logLevel: 'silent',
		plugins: [
			esbuildProblemMatcherPlugin,
		],
	});

	if (watch) {
		await extCtx.watch();
		await webCtx.watch();
	} else {
		await extCtx.rebuild();
		await webCtx.rebuild();
		await extCtx.dispose();
		await webCtx.dispose();
	}
}

main().catch(e => {
	console.error(e);
	process.exit(1);
});
