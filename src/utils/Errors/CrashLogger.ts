import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import ky from "ky";
import { Embed } from "seyfert";
import type Alya from "#alya/client";
import { Configuration } from "#alya/config";

const LOGS_DIR = join(process.cwd(), "logs");
const CRASH_LOG_PATH = join(LOGS_DIR, "crash.log");

function formatBytes(bytes: number): string {
	const units = ["B", "KB", "MB", "GB"];
	let i = 0;
	let value = bytes;
	while (value >= 1024 && i < units.length - 1) {
		value /= 1024;
		i++;
	}
	return `${value.toFixed(2)} ${units[i]}`;
}

function formatUptime(seconds: number): string {
	const d = Math.floor(seconds / (3600 * 24));
	const h = Math.floor((seconds % (3600 * 24)) / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	const s = Math.floor(seconds % 60);
	const parts: string[] = [];
	if (d > 0) parts.push(`${d}d`);
	if (h > 0) parts.push(`${h}h`);
	if (m > 0) parts.push(`${m}m`);
	parts.push(`${s}s`);
	return parts.join(" ");
}

export interface CrashDetails {
	type:
		| "Uncaught Exception"
		| "Unhandled Rejection"
		| "Process Crash"
		| "Gateway Error"
		| "Fatal";
	error: unknown;
	context?: string;
	client?: Alya;
}

/**
 * Synchronously writes a crash report to logs/crash.log.
 * Ensures the log is safely persisted to disk before any process exit.
 */
export function writeCrashLogToFile(details: CrashDetails): string {
	try {
		if (!existsSync(LOGS_DIR)) {
			mkdirSync(LOGS_DIR, { recursive: true });
		}

		const now = new Date();
		const timestampIso = now.toISOString();
		const timestampLocale = now.toLocaleString("id-ID", {
			timeZone: "Asia/Jakarta",
			dateStyle: "full",
			timeStyle: "long",
		});

		const err =
			details.error instanceof Error
				? details.error
				: new Error(
						typeof details.error === "string"
							? details.error
							: JSON.stringify(details.error),
					);

		const mem = process.memoryUsage();
		const uptime = formatUptime(process.uptime());

		let clientStats = "N/A (Client not initialized)";
		if (details.client) {
			const c = details.client;
			const guildCount = c.cache?.guilds?.count?.() ?? 0;
			const ping = Math.floor(c.gateway?.latency ?? 0);
			const playersCount = c.manager?.players?.size ?? 0;
			clientStats = `Guilds: ${guildCount} | WS Latency: ${ping}ms | Active Players: ${playersCount}`;
		}

		const report = [
			"=".repeat(80),
			`[CRASH REPORT] ${timestampIso} (${timestampLocale} WIB)`,
			`Type    : ${details.type}`,
			details.context ? `Context : ${details.context}` : null,
			`Error   : ${err.name}: ${err.message}`,
			"",
			"--- STACK TRACE ---",
			err.stack || "(No stack trace available)",
			"",
			"--- PROCESS & SYSTEM ---",
			`- Runtime  : ${typeof Bun !== "undefined" ? `Bun v${Bun.version}` : `Node.js ${process.version}`}`,
			`- Platform : ${process.platform} (${process.arch})`,
			`- PID      : ${process.pid}`,
			`- Uptime   : ${uptime}`,
			`- Memory   : RSS ${formatBytes(mem.rss)} | Heap ${formatBytes(mem.heapUsed)} / ${formatBytes(mem.heapTotal)} | External ${formatBytes(mem.external)}`,
			`- Bot State: ${clientStats}`,
			"=".repeat(80),
			"",
		]
			.filter(Boolean)
			.join("\n");

		appendFileSync(CRASH_LOG_PATH, `${report}\n`, "utf-8");
		return report;
	} catch (logErr) {
		console.error("Failed to write crash log to disk:", logErr);
		return "";
	}
}

/**
 * Handles complete crash logging pipeline:
 * 1. Synchronously saves detailed crash dump to disk (logs/crash.log).
 * 2. Outputs to console stderr.
 * 3. Dispatches embed alert to Discord Webhook.
 */
export async function reportCrash(details: CrashDetails): Promise<void> {
	writeCrashLogToFile(details);

	const err =
		details.error instanceof Error
			? details.error
			: new Error(String(details.error));

	console.error(`[CRASH SENTINEL] [${details.type}]`, err);

	const webhookUrl =
		details.client?.config?.webhooks?.errorLog ??
		Configuration.webhooks?.errorLog;
	if (!webhookUrl?.startsWith("http")) return;

	try {
		const mem = process.memoryUsage();
		const uptime = formatUptime(process.uptime());

		const embed = new Embed()
			.setColor(0xef4444)
			.setTitle(`🚨 [Crash / Exception Alert] ${details.type}`)
			.setDescription(
				`\`\`\`\n${(err.stack || err.message).slice(0, 3900)}\`\`\``,
			)
			.addFields([
				{
					name: "Error",
					value: `\`${err.name}: ${err.message.slice(0, 200)}\``,
					inline: false,
				},
				{
					name: "Time (WIB)",
					value: new Date().toLocaleString("id-ID", {
						timeZone: "Asia/Jakarta",
					}),
					inline: true,
				},
				{ name: "Uptime", value: uptime, inline: true },
				{ name: "Memory (RSS)", value: formatBytes(mem.rss), inline: true },
			]);

		if (details.context) {
			embed.addFields([
				{ name: "Context", value: details.context, inline: false },
			]);
		}

		await ky.post(`${webhookUrl}?wait=true`, {
			headers: { "Content-Type": "application/json" },
			json: {
				username: "Alya Crash Sentinel",
				avatar_url: details.client?.me?.avatarURL?.(),
				embeds: [embed.toJSON()],
			},
			throwHttpErrors: false,
			timeout: 10000,
		});
	} catch (whErr) {
		console.error("Failed to post crash report to Discord webhook:", whErr);
	}
}
