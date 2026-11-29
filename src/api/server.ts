import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openapi } from "@elysiajs/openapi";
import { Elysia } from "elysia";
import type { UsingClient } from "seyfert";
import { sendVoteWebhook } from "#alya/utils";

interface VoteWebhookPayload {
	user: string;
	type: "upvote" | "test";
	query?: string;
	isWeekend: boolean;
}

interface ServerResponse {
	name: string;
	memberCount: number;
	avatar: string;
	badges: {
		verified: boolean;
		partnered: boolean;
	};
}

interface StatsResponse {
	total: {
		guilds: number;
		channels: number;
		users: number;
		voice_connections: number;
	};
	shards: Array<{
		id: number;
		guilds: number;
		channels: number;
		users: number;
		voice_connections: number;
	}>;
	timestamp: string;
}

export function APIServer(client: UsingClient): void {
	const app = new Elysia()
		.use(
			openapi({
				path: "/docs",
			}),
		)
		.post("/vote", async ({ body, set }) => {
			const vote = body as VoteWebhookPayload;
			try {
				const voter = await client.users.fetch(vote.user);
				const webhookResponse = await sendVoteWebhook(client, voter);

				if (webhookResponse.ok) {
					return { success: true };
				}
				set.status = 500;
				return { error: "Failed to send webhook message" };
			} catch (error) {
				client.logger.error("Error handling vote:", error);
				set.status = 500;
				return { error: "Internal Server Error" };
			}
		})
		.get("/stats", async ({ set }) => {
			try {
				const shardStats: StatsResponse["shards"] = [];
				let totalGuilds = 0;
				let totalChannels = 0;
				let totalUsers = 0;
				let totalVoiceConnections = 0;

				// Get stats for current shard
				const guildCount = client.cache.guilds?.count?.() ?? 0;
				const channelCount = client.cache.channels?.count?.("*") ?? 0;
				const userCount = client.cache.users?.count?.() ?? 0;
				const voiceConnections = client.manager.players.size;

				totalGuilds = guildCount;
				totalChannels = channelCount;
				totalUsers = userCount;
				totalVoiceConnections = voiceConnections;

				shardStats.push({
					id: 0, // TODO: Get shard id
					guilds: guildCount,
					channels: channelCount,
					users: userCount,
					voice_connections: voiceConnections,
				});

				const stats: StatsResponse = {
					total: {
						guilds: totalGuilds,
						channels: totalChannels,
						users: totalUsers,
						voice_connections: totalVoiceConnections,
					},
					shards: shardStats,
					timestamp: new Date().toISOString(),
				};

				return stats;
			} catch (error) {
				client.logger.error("Error getting stats:", error);
				set.status = 500;
				return { error: "Internal Server Error" };
			}
		})
		.get("/servers", async ({ set }) => {
			try {
				const guilds = Array.from(client.cache.guilds?.values() ?? []);
				const topGuilds: ServerResponse[] = guilds
					.sort((a, b) => (b.memberCount ?? 0) - (a.memberCount ?? 0))
					.slice(0, 10)
					.map((guild) => ({
						name: guild.name,
						memberCount: guild.memberCount ?? 0,
						avatar: guild.iconURL({ size: 256 }) ?? "",
						badges: {
							verified: guild.verified ?? false,
							partnered: guild.partnered ?? false,
						},
					}));

				return topGuilds;
			} catch (error) {
				client.logger.error("Error getting top servers:", error);
				set.status = 500;
				return { error: "Internal Server Error" };
			}
		})
		.get("/commands", async ({ set }) => {
			try {
				const commandsJsonPath = join(process.cwd(), "commands.json");
				if (!existsSync(commandsJsonPath)) {
					return { commands: [] };
				}

				const excluded = new Set([
					"dev",
					"eval",
					"emit",
					"reload",
					"reloadmodels",
					"devmode",
					"addvote",
					"premium",
					"data",
				]);

				const folderLabels: Record<string, string> = {
					Music: "Music",
					Moderations: "Moderation",
					Configurations: "AI & config",
					Utils: "Utils & DNS",
					Fun: "Fun",
					Informations: "Info",
				};

				const categoryIndex = new Map<string, string>();
				const categories: Array<{ id: string; label: string }> = [];
				const srcCommandsDir = join(process.cwd(), "src/commands");
				if (existsSync(srcCommandsDir)) {
					for (const entry of readdirSync(srcCommandsDir, {
						withFileTypes: true,
					})) {
						if (!entry.isDirectory()) continue;
						const id = entry.name.toLowerCase();
						if (id === "dev") continue;
						const label = folderLabels[entry.name] ?? entry.name;
						categories.push({ id, label });
						const dir = join(srcCommandsDir, entry.name);
						for (const file of readdirSync(dir, { withFileTypes: true })) {
							categoryIndex.set(
								file.name.replace(/\.(ts|js)$/, "").toLowerCase(),
								id,
							);
						}
					}
				}

				const raw = JSON.parse(
					readFileSync(commandsJsonPath, "utf8"),
				) as Array<{
					name?: string;
					description?: string;
					guild_id?: string[];
				}>;

				const commands = raw
					.filter((cmd) => {
						if (!cmd.name) return false;
						if (Array.isArray(cmd.guild_id) && cmd.guild_id.length > 0)
							return false;
						if (excluded.has(cmd.name.toLowerCase())) return false;
						return true;
					})
					.map((cmd) => ({
						name: `/${cmd.name}`,
						prefix: `${client.config.defaultPrefix}${cmd.name}`,
						description: cmd.description ?? "",
						category:
							categoryIndex.get((cmd.name ?? "").toLowerCase()) ?? "utils",
					}))
					.sort((a, b) => a.name.localeCompare(b.name));

				return { categories, commands };
			} catch (error) {
				client.logger.error("Error getting commands:", error);
				set.status = 500;
				return { error: "Internal Server Error" };
			}
		});

	// Listen Elysia
	app.listen({ port: client.config.serverPort });

	client.logger.info(
		`[API] REST servers listening on port ${client.config.serverPort}`,
	);
}
