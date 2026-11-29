import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type Alya from "#alya/client";

type PluginEntry = {
	register?: (client: Alya) => Promise<void> | void;
	default?: (client: Alya) => Promise<void> | void;
};

/**
 * Dynamically load private/local plugins from `src/plugins/` if the directory exists.
 * This directory is gitignored so open-source builds run normally without it.
 */
export async function LoadPlugins(client: Alya): Promise<void> {
	const pluginsDir = resolve(process.cwd(), "src/plugins");
	if (!existsSync(pluginsDir)) return;

	const entries = readdirSync(pluginsDir, { withFileTypes: true }).filter((d) =>
		d.isDirectory(),
	);
	for (const entry of entries) {
		const tsEntry = join(pluginsDir, entry.name, "index.ts");
		const jsEntry = join(pluginsDir, entry.name, "index.js");
		const entryPath = existsSync(tsEntry)
			? tsEntry
			: existsSync(jsEntry)
				? jsEntry
				: null;
		if (!entryPath) continue;

		try {
			const mod = (await import(pathToFileURL(entryPath).href)) as PluginEntry;
			const register = mod.register ?? mod.default;
			if (typeof register === "function") {
				await register(client);
				client.logger.info(`[Plugin] Loaded "${entry.name}"`);
			}
		} catch (error) {
			client.logger.error(`[Plugin] Failed to load "${entry.name}":`, error);
		}
	}
}
