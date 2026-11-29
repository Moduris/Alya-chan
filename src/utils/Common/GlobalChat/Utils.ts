import ky from "ky";
import type { UsingClient } from "seyfert";
import type { GlobalChatGuildInfoResponse } from "#alya/types";

export async function ensureWebhooks(
	client: UsingClient,
	guildId: string,
	channelId: string,
): Promise<Array<{ id: string; token: string }>> {
	const dbWebhooks = await client.database.getGuildWebhooks(guildId);

	const channelWebhooks = await client.proxy.channels(channelId).webhooks.get();

	const validWebhooks: Array<{ id: string; token: string }> = [];

	for (const botWh of channelWebhooks) {
		if (botWh.application_id === client.applicationId) {
			const dbWh = dbWebhooks.find((dw) => dw.id === botWh.id);
			if (dbWh && validWebhooks.length < 3) {
				validWebhooks.push({ id: dbWh.id, token: dbWh.token });
			} else {
				// Delete orphaned or excess bot webhooks
				try {
					await client.proxy.webhooks(botWh.id).delete();
				} catch (error) {
					client.logger.error(
						`Failed to delete redundant webhook ${botWh.id}:`,
						error,
					);
				}
			}
		}
	}

	if (validWebhooks.length < 3) {
		const toCreate = 3 - validWebhooks.length;
		for (let i = 0; i < toCreate; i++) {
			try {
				const webhook = await client.webhooks.create(channelId, {
					name: `${client.config.globalChat.webhookName} ${validWebhooks.length + 1}`,
					avatar: client.me.avatarURL(),
				});
				if (webhook.token) {
					const whData = { id: webhook.id, token: webhook.token };
					validWebhooks.push(whData);
					await client.database.addGuildWebhook(
						guildId,
						whData.id,
						whData.token,
					);
				}
			} catch (error) {
				client.logger.error("Failed to create new webhook:", error);
			}
		}
	}

	return validWebhooks.slice(0, 3);
}

export async function syncGlobalChatWebhooks(client: UsingClient) {
	if (!client.config.globalChat?.enabled) return;

	client.logger.info("Initializing Global Chat Webhook Synchronization...");

	const headers = {
		...(client.config.globalChat?.apiKey && {
			Authorization: `Bearer ${client.config.globalChat.apiKey}`,
		}),
	};

	try {
		const listData = (await ky
			.get(`${client.config.globalChat.apiUrl}/list`, {
				headers,
				throwHttpErrors: false,
			})
			.json()) as {
			guilds?: Array<{ id: string; global_channel_id: string }>;
		};

		if (!listData.guilds || listData.guilds.length === 0) {
			client.logger.info("No guilds registered in Global Chat.");
			return;
		}

		client.logger.info(`Checking ${listData.guilds.length} guilds...`);

		for (const g of listData.guilds) {
			try {
				const guild = await client.guilds.fetch(g.id).catch(() => null);

				if (!guild) {
					client.logger.warn(
						`Bot is no longer in guild ${g.id}. Cleaning up database...`,
					);
					await client.database.deleteGlobalChatChannel(g.id);
					// We might also want to notify the API that this guild is gone,
					// but usually deleteGlobalChatChannel handles local cleanup.
					// If the API supports removal, we should call it.
					continue;
				}

				const data = (await ky
					.get(`${client.config.globalChat.apiUrl}/guild/${g.id}`, {
						headers,
						throwHttpErrors: false,
					})
					.json()) as GlobalChatGuildInfoResponse;

				if (data.status === "ok" && data.data?.registered) {
					const channelId = data.data.guild?.global_channel_id;
					const totalWebhooks = data.data.total_webhook || 0;

					if (totalWebhooks < 3 && channelId) {
						client.logger.info(`Repairing webhooks for guild ${g.id}...`);
						const webhooks = await ensureWebhooks(client, g.id, channelId);

						await ky.post(`${client.config.globalChat.apiUrl}/add`, {
							headers,
							json: {
								guild_id: g.id,
								global_channel_id: channelId,
								webhooks,
							},
							throwHttpErrors: false,
						});
					}
				}

				await new Promise((resolve) => setTimeout(resolve, 5000));
			} catch (error) {
				client.logger.error(`Error syncing guild ${g.id}:`, error);
			}
		}

		client.logger.info("Global Chat Webhook Synchronization completed.");
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		client.logger.warn(`[GlobalChat] Webhook sync unreachable: ${msg}`);
	}
}
