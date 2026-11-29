import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { connect, type Database } from "@tursodatabase/sync";
import { and, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase-sync";
import { Configuration, Environment } from "#alya/config";
import { DEFAULT_LANGUAGE } from "#alya/models";
import type { ChatbotSetup } from "#alya/types";
import { pinoLogger } from "#alya/utils";
import * as schema from "./schema";

const localDbPath = Environment.DatabaseLocalPath ?? "data/alya.db";
const dir = dirname(localDbPath);
if (!existsSync(dir)) {
	mkdirSync(dir, { recursive: true });
}

export let syncClient: Database;
export let dbInstance: ReturnType<typeof drizzle>;

export async function initDatabase(): Promise<void> {
	if (syncClient) return;

	pinoLogger.info(
		`[Database] Connecting to Turso embedded replica (${localDbPath})...`,
	);
	syncClient = await connect({
		path: localDbPath,
		url:
			Environment.DatabaseUrl ?? "Hmm? Looks like the database URL is missing.",
		authToken: Environment.DatabasePassword,
	});

	try {
		pinoLogger.info(
			"[Database] Performing initial pull from remote Turso database...",
		);
		await syncClient.pull();
		await syncClient.checkpoint();
	} catch (error) {
		pinoLogger.error(error, "[Database] Initial pull failed");
	}

	const syncInterval = (Environment.DatabaseSyncInterval ?? 60) * 1000;
	setInterval(async () => {
		try {
			await syncClient.push();
			await syncClient.pull();
			await syncClient.checkpoint();
		} catch (error) {
			pinoLogger.error(error, "[Database] Background sync failed");
		}
	}, syncInterval);

	dbInstance = drizzle({ client: syncClient });
}

export class AlyaDatabase {
	public get db() {
		return dbInstance;
	}
	private cache = new Map<
		string,
		{ locale?: string; defaultVolume?: number }
	>();

	/**
	 * Synchronize the local database with the remote database.
	 */
	public async sync() {
		if (!syncClient) return;
		await syncClient.push();
		await syncClient.pull();
		await syncClient.checkpoint();
	}

	/**
	 * Get the locale for a guild from the database, or return default if not found.
	 * @param guildId Guild ID
	 * @returns locale string
	 */
	public async getLocale(guildId: string): Promise<string> {
		const cached = this.cache.get(guildId)?.locale;
		if (cached) return cached;
		const data = await this.db
			.select()
			.from(schema.guild)
			.where(eq(schema.guild.id, guildId))
			.get();
		if (data?.locale) {
			this.cache.set(guildId, {
				...this.cache.get(guildId),
				locale: data.locale,
			});
			return data.locale;
		}
		return Configuration.defaultLocale ?? "en-US";
	}

	/**
	 * Get premium status details for a user
	 * @param userId The user ID
	 */
	public async getPremiumStatus(
		userId: string,
	): Promise<{ type: string; timeRemaining: number } | null> {
		const now = new Date().toISOString();
		// Check for regular premium first, then fall back to vote premium
		let vote = await this.db
			.select()
			.from(schema.userVote)
			.where(
				and(
					eq(schema.userVote.userId, userId),
					eq(schema.userVote.type, "regular"),
					gt(schema.userVote.expiresAt, now),
				),
			)
			.orderBy(desc(schema.userVote.expiresAt))
			.get();

		if (!vote) {
			// If no regular premium, check for vote premium
			vote = await this.db
				.select()
				.from(schema.userVote)
				.where(
					and(
						eq(schema.userVote.userId, userId),
						eq(schema.userVote.type, "vote"),
						gt(schema.userVote.expiresAt, now),
					),
				)
				.orderBy(desc(schema.userVote.expiresAt))
				.get();
		}

		if (!vote) return null;

		return {
			type: vote.type,
			timeRemaining: new Date(vote.expiresAt).getTime() - Date.now(),
		};
	}

	/**
	 * Get the prefix for a guild from the database, or return default if not found.
	 * @param guildId Guild ID
	 * @returns prefix string
	 */
	public async getPrefix(guildId: string): Promise<string> {
		const data = await this.db
			.select()
			.from(schema.guild)
			.where(eq(schema.guild.id, guildId))
			.get();
		return data?.prefix ?? Configuration.defaultPrefix;
	}

	/**
	 * Get the setup data for a guild
	 * @param guildId The guild ID
	 */
	public async getChatbotSetup(guildId: string): Promise<ChatbotSetup | null> {
		const data = await this.db
			.select()
			.from(schema.guild)
			.where(eq(schema.guild.id, guildId))
			.get();
		return data?.chatbotChannelId
			? {
					id: data.id,
					guildId: data.id,
					channelId: data.chatbotChannelId,
					createdAt: data.createdAt ? new Date(data.createdAt) : new Date(),
				}
			: null;
	}

	/**
	 * Get welcomer settings for a guild.
	 */
	public async getWelcomerSettings(guildId: string): Promise<{
		channelId: string | null;
		leaveChannelId: string | null;
	}> {
		const data = await this.db
			.select()
			.from(schema.guild)
			.where(eq(schema.guild.id, guildId))
			.get();

		const isSnowflake = (id: string | null | undefined): id is string =>
			Boolean(id && /^\d{17,20}$/.test(id));

		return {
			channelId: isSnowflake(data?.welcomerChannelId)
				? data.welcomerChannelId
				: null,
			leaveChannelId: isSnowflake(data?.welcomerLeaveChannelId)
				? data.welcomerLeaveChannelId
				: null,
		};
	}

	/**
	 * Configure welcomer channels for a guild.
	 */
	public async setWelcomerSettings(
		guildId: string,
		channelId: string,
		leaveChannelId?: string,
	): Promise<void> {
		await this.db
			.insert(schema.guild)
			.values({
				id: guildId,
				welcomerChannelId: channelId,
				welcomerLeaveChannelId: leaveChannelId ?? null,
			})
			.onConflictDoUpdate({
				target: schema.guild.id,
				set: {
					welcomerChannelId: channelId,
					welcomerLeaveChannelId: leaveChannelId ?? null,
				},
			});
	}

	/**
	 * Delete welcomer configuration completely for a guild.
	 */
	public async deleteWelcomer(guildId: string): Promise<void> {
		await this.db
			.update(schema.guild)
			.set({
				welcomerChannelId: null,
				welcomerLeaveChannelId: null,
			})
			.where(eq(schema.guild.id, guildId));
	}

	/**
	 * Create a new setup for a guild
	 * @param guildId The guild ID
	 * @param channelId The channel ID
	 * @param messageId The message ID
	 */
	public async createChatbotSetup(
		guildId: string,
		channelId: string,
	): Promise<void> {
		await this.db
			.insert(schema.guild)
			.values({
				id: guildId,
				chatbotChannelId: channelId,
			})
			.onConflictDoUpdate({
				target: schema.guild.id,
				set: { chatbotChannelId: channelId },
			});
	}

	/**
	 * Delete a setup for a guild
	 * @param guildId The guild ID
	 */
	public async deleteChatbotSetup(guildId: string): Promise<void> {
		await this.db
			.update(schema.guild)
			.set({ chatbotChannelId: null })
			.where(eq(schema.guild.id, guildId))
			.catch(() => null); // Ignore if not found
	}

	/**
	 * Get all guilds with a global chat channel set
	 * @returns Array of objects containing guild id and globalChannelId
	 * @param none
	 */
	public async getAllGlobalChat(): Promise<
		Array<{
			id: string;
			globalChannelId: string;
			webhooks: Array<{ id: string; token: string }>;
		}>
	> {
		const guilds = await this.db
			.select()
			.from(schema.guild)
			.where(isNotNull(schema.guild.globalChannelId));

		const results = [];
		for (const guildRow of guilds) {
			const webhooks = await this.getGuildWebhooks(guildRow.id);
			results.push({
				id: guildRow.id,
				globalChannelId: guildRow.globalChannelId as string,
				webhooks,
			});
		}
		return results;
	}

	/**
	 * Get webhooks for a specific guild
	 * @param guildId The guild ID
	 */
	public async getGuildWebhooks(
		guildId: string,
	): Promise<Array<{ id: string; token: string }>> {
		return await this.db
			.select({
				id: schema.guildWebhooks.id,
				token: schema.guildWebhooks.token,
			})
			.from(schema.guildWebhooks)
			.where(eq(schema.guildWebhooks.guildId, guildId));
	}

	/**
	 * Get the global chat channel for a guild
	 * @param guildId The guild ID
	 */
	public async getGlobalChatChannel(guildId: string): Promise<string | null> {
		const data = await this.db
			.select()
			.from(schema.guild)
			.where(eq(schema.guild.id, guildId))
			.get();
		return data?.globalChannelId ?? null;
	}

	/**
	 * Create the global chat channel for a guild
	 * @param guildId The guild ID
	 * @param channelId The channel ID
	 * @param webhooks Optional array of webhooks
	 */
	public async createGlobalChatChannel(
		guildId: string,
		channelId: string,
		webhooks?: Array<{ id: string; token: string }>,
	): Promise<void> {
		await this.db
			.insert(schema.guild)
			.values({
				id: guildId,
				globalChannelId: channelId,
			})
			.onConflictDoUpdate({
				target: schema.guild.id,
				set: {
					globalChannelId: channelId,
				},
			});

		if (webhooks && webhooks.length > 0) {
			for (const webhook of webhooks) {
				await this.addGuildWebhook(guildId, webhook.id, webhook.token);
			}
		}
	}

	/**
	 * Add or update a guild webhook
	 * @param guildId The guild ID
	 * @param webhookId Webhook ID
	 * @param webhookToken Webhook token
	 */
	public async addGuildWebhook(
		guildId: string,
		webhookId: string,
		webhookToken: string,
	): Promise<void> {
		await this.db
			.insert(schema.guildWebhooks)
			.values({
				id: webhookId,
				guildId: guildId,
				token: webhookToken,
			})
			.onConflictDoUpdate({
				target: schema.guildWebhooks.id,
				set: {
					token: webhookToken,
					guildId,
				},
			});
	}

	/**
	 * Delete the global chat channel for a guild
	 * @param guildId The guild ID
	 */
	public async deleteGlobalChatChannel(guildId: string): Promise<void> {
		await this.db
			.update(schema.guild)
			.set({
				globalChannelId: null,
				globalWebhookId: null,
				globalWebhookToken: null,
			})
			.where(eq(schema.guild.id, guildId))
			.catch(() => null);

		await this.db
			.delete(schema.guildWebhooks)
			.where(eq(schema.guildWebhooks.guildId, guildId))
			.catch(() => null);
	}

	/**
	 * Add or update a user's vote status
	 * @param userId The user ID
	 */
	public async addUserVote(userId: string): Promise<void> {
		const TWELVE_HOURS = 12 * 60 * 60 * 1000; // 12 hours in milliseconds
		const expiresAt = new Date(Date.now() + TWELVE_HOURS);
		const now = new Date().toISOString();

		await this.db.insert(schema.userVote).values({
			id: randomUUID(),
			userId,
			expiresAt: expiresAt.toISOString(),
			type: "vote",
			votedAt: now,
		});
	}

	/**
	 * Add regular premium access for a user
	 * @param userId The user ID
	 * @param durationMs Duration in milliseconds
	 */
	public async addRegularPremium(
		userId: string,
		durationMs: number,
	): Promise<void> {
		const expiresAt = new Date(Date.now() + durationMs);
		const now = new Date().toISOString();

		await this.db.insert(schema.userVote).values({
			id: randomUUID(),
			userId,
			expiresAt: expiresAt.toISOString(),
			type: "regular",
			votedAt: now,
		});
	}

	/**
	 * Add premium (vote or regular) for a user
	 * @param userId The user ID
	 * @param type 'vote' or 'regular'
	 * @param durationMs Duration in milliseconds (for 'regular'), ignored for 'vote'
	 */
	public async addPremium(
		userId: string,
		type: "vote" | "regular",
		durationMs?: number,
	): Promise<void> {
		const now = new Date().toISOString();
		let expiresAt: string;
		if (type === "regular") {
			if (!durationMs)
				throw new Error("durationMs is required for regular premium");
			expiresAt = new Date(Date.now() + durationMs).toISOString();
		} else {
			// vote premium: 12 hours
			expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
		}
		await this.db.insert(schema.userVote).values({
			id: randomUUID(),
			userId,
			expiresAt,
			type,
			votedAt: now,
		});
	}

	/**
	 * Check if a user has an active premium status
	 * @param userId The user ID
	 */
	public async hasActivePremium(userId: string): Promise<boolean> {
		const now = new Date().toISOString();
		const vote = await this.db
			.select()
			.from(schema.userVote)
			.where(
				and(
					eq(schema.userVote.userId, userId),
					gt(schema.userVote.expiresAt, now),
				),
			)
			.orderBy(desc(schema.userVote.expiresAt))
			.get();

		return !!vote;
	}

	/**
	 * Clean up expired premium entries
	 */
	public async cleanupExpiredVotes(): Promise<void> {
		await this.db
			.delete(schema.userVote)
			.where(eq(schema.userVote.expiresAt, new Date().toISOString()));
	}

	/**
	 * Get time remaining for premium status
	 * @param userId The user ID
	 */
	public async getPremiumTimeRemaining(userId: string): Promise<number | null> {
		const now = new Date().toISOString();

		// Check for regular premium first, then fall back to vote premium
		let vote = await this.db
			.select()
			.from(schema.userVote)
			.where(
				and(
					eq(schema.userVote.userId, userId),
					eq(schema.userVote.type, "regular"),
					gt(schema.userVote.expiresAt, now),
				),
			)
			.orderBy(desc(schema.userVote.expiresAt))
			.get();

		if (!vote) {
			// If no regular premium, check for vote premium
			vote = await this.db
				.select()
				.from(schema.userVote)
				.where(
					and(
						eq(schema.userVote.userId, userId),
						eq(schema.userVote.type, "vote"),
						gt(schema.userVote.expiresAt, now),
					),
				)
				.orderBy(desc(schema.userVote.expiresAt))
				.get();
		}

		if (!vote) return null;
		return new Date(vote.expiresAt).getTime() - Date.now();
	}

	/**
	 * Clear vote data for a specific user
	 * @param userId The user ID
	 */
	public async clearVoteData(userId: string): Promise<void> {
		await this.db
			.delete(schema.userVote)
			.where(eq(schema.userVote.userId, userId));
	}

	/**
	 * Clear premium data for a specific user
	 * @param userId The user ID
	 */
	public async clearPremiumData(userId: string): Promise<void> {
		await this.db
			.delete(schema.userVote)
			.where(
				and(
					eq(schema.userVote.userId, userId),
					eq(schema.userVote.type, "regular"),
				),
			);
	}

	/**
	 * Get vote statistics
	 * @param userId Optional user ID for specific user stats
	 */
	public async getVoteStats(userId?: string) {
		const query = this.db.select().from(schema.userVote);

		if (userId) {
			query.where(eq(schema.userVote.userId, userId));
		}

		const votes = await query.all();
		const activeVotes = votes.filter(
			(vote) => new Date(vote.expiresAt) > new Date(),
		);

		return {
			total: votes.length,
			active: activeVotes.length,
		};
	}

	/**
	 * Get premium statistics
	 * @param userId Optional user ID for specific user stats
	 */
	public async getPremiumStats(userId?: string) {
		const now = new Date().toISOString();
		if (userId) {
			// Check for regular premium first
			let premium = await this.db
				.select()
				.from(schema.userVote)
				.where(
					and(
						eq(schema.userVote.userId, userId),
						eq(schema.userVote.type, "regular"),
						gt(schema.userVote.expiresAt, now),
					),
				)
				.orderBy(desc(schema.userVote.expiresAt))
				.get();

			// If no regular premium, check for vote premium
			if (!premium) {
				premium = await this.db
					.select()
					.from(schema.userVote)
					.where(
						and(
							eq(schema.userVote.userId, userId),
							eq(schema.userVote.type, "vote"),
							gt(schema.userVote.expiresAt, now),
						),
					)
					.orderBy(desc(schema.userVote.expiresAt))
					.get();
			}

			return {
				active: !!premium,
				expiresAt: premium ? new Date(premium.expiresAt) : null,
				type: premium ? premium.type : null,
			};
		}

		// Get count of unique users with active premium
		const activeRegularUsers = await this.db
			.select()
			.from(schema.userVote)
			.where(
				and(
					eq(schema.userVote.type, "regular"),
					gt(schema.userVote.expiresAt, now),
				),
			)
			.groupBy(schema.userVote.userId)
			.all();

		const activeVoteUsers = await this.db
			.select()
			.from(schema.userVote)
			.where(
				and(
					eq(schema.userVote.type, "vote"),
					gt(schema.userVote.expiresAt, now),
				),
			)
			.groupBy(schema.userVote.userId)
			.all();

		return {
			activeRegularUsers: activeRegularUsers.length,
			activeVoteUsers: activeVoteUsers.length,
			totalActiveUsers: activeRegularUsers.length + activeVoteUsers.length,
		};
	}

	/**
	 * Set the guild locale to the database.
	 * @param guildId The guild id.
	 * @param locale The locale.
	 */
	public async setLocale(guildId: string, locale: string): Promise<void> {
		await this.db
			.insert(schema.guild)
			.values({ id: guildId, locale })
			.onConflictDoUpdate({
				target: schema.guild.id,
				set: { locale },
			});
	}

	/**
	 * Get the chatbot locale for a guild from the database, or return default if not found.
	 * @param guildId Guild ID
	 * @returns chatbot locale string
	 */
	public async getChatbotLocale(guildId: string): Promise<string> {
		const data = await this.db
			.select()
			.from(schema.guild)
			.where(eq(schema.guild.id, guildId))
			.get();
		return data?.chatbotLocale ?? DEFAULT_LANGUAGE; // Use default from models
	}

	public async getUserSetting(
		guildId: string,
		userId: string,
		namespace: string,
		key: string,
	): Promise<string | null> {
		const row = await this.db
			.select()
			.from(schema.userSettings)
			.where(
				and(
					eq(schema.userSettings.guildId, guildId),
					eq(schema.userSettings.userId, userId),
					eq(schema.userSettings.namespace, namespace),
					eq(schema.userSettings.key, key),
				),
			)
			.get();
		return row?.value ?? null;
	}

	public async setUserSetting(
		guildId: string,
		userId: string,
		namespace: string,
		key: string,
		value: string,
	): Promise<void> {
		await this.db
			.insert(schema.userSettings)
			.values({
				id: randomUUID(),
				guildId,
				userId,
				namespace,
				key,
				value,
			})
			.onConflictDoUpdate({
				target: schema.userSettings.id,
				set: { value },
			});
	}

	public async deleteUserSetting(
		guildId: string,
		userId: string,
		namespace: string,
		key: string,
	): Promise<void> {
		await this.db
			.delete(schema.userSettings)
			.where(
				and(
					eq(schema.userSettings.guildId, guildId),
					eq(schema.userSettings.userId, userId),
					eq(schema.userSettings.namespace, namespace),
					eq(schema.userSettings.key, key),
				),
			);
	}

	/**
	 * Set the guild chatbot locale to the database.
	 * @param guildId The guild id.
	 * @param locale The chatbot locale.
	 */
	public async setChatbotLocale(
		guildId: string,
		locale: string,
	): Promise<void> {
		await this.db
			.insert(schema.guild)
			.values({ id: guildId, chatbotLocale: locale })
			.onConflictDoUpdate({
				target: schema.guild.id,
				set: { chatbotLocale: locale },
			});
	}

	public async getUserChatbotLocale(
		guildId: string,
		userId: string,
	): Promise<string | null> {
		const row = await this.db
			.select()
			.from(schema.userChatbotLocale)
			.where(
				and(
					eq(schema.userChatbotLocale.guildId, guildId),
					eq(schema.userChatbotLocale.userId, userId),
				),
			)
			.get();
		return row?.locale ?? null;
	}

	public async setUserChatbotLocale(
		guildId: string,
		userId: string,
		locale: string,
	): Promise<void> {
		await this.db
			.insert(schema.userChatbotLocale)
			.values({ id: randomUUID(), guildId, userId, locale })
			.onConflictDoUpdate({
				target: schema.userChatbotLocale.id,
				set: { locale },
			});
	}

	public async deleteUserChatbotLocale(
		guildId: string,
		userId: string,
	): Promise<void> {
		await this.db
			.delete(schema.userChatbotLocale)
			.where(
				and(
					eq(schema.userChatbotLocale.guildId, guildId),
					eq(schema.userChatbotLocale.userId, userId),
				),
			);
	}

	public async getUserChatbotLanguage(user_id: string): Promise<string | null> {
		const row = await this.db
			.select()
			.from(schema.userPreferences)
			.where(eq(schema.userPreferences.userId, user_id))
			.get();
		return row?.chatbotLanguage ?? null;
	}

	public async setUserChatbotLanguage(
		user_id: string,
		language: string,
	): Promise<void> {
		await this.db
			.insert(schema.userPreferences)
			.values({
				userId: user_id,
				chatbotLanguage: language,
			})
			.onConflictDoUpdate({
				target: schema.userPreferences.userId,
				set: {
					chatbotLanguage: language,
					updatedAt: sql`(CURRENT_TIMESTAMP)`,
				},
			});
	}

	/**
	 * Set the guild prefix to the database.
	 * @param guildId The guild id.
	 * @param prefix The prefix.
	 */
	public async setPrefix(guildId: string, prefix: string): Promise<void> {
		await this.db
			.insert(schema.guild)
			.values({ id: guildId, prefix })
			.onConflictDoUpdate({
				target: schema.guild.id,
				set: { prefix },
			});
	}

	/**
	 * Delete the guild prefix from the database (reset to default).
	 * @param guildId The guild id.
	 */
	public async deletePrefix(guildId: string): Promise<void> {
		await this.db
			.insert(schema.guild)
			.values({ id: guildId, prefix: null })
			.onConflictDoUpdate({
				target: schema.guild.id,
				set: { prefix: null },
			});
	}
}

export const database = new AlyaDatabase();

export * from "./schema";
