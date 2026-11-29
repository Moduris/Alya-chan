import type {
	LyricsLine,
	LyricsResult,
	Player,
	PluginInfo,
	Track,
} from "lavalink-client";
import {
	Button,
	type CommandContext,
	Container,
	type GuildComponentContext,
	Section,
	Separator,
	TextDisplay,
	Thumbnail,
	type User,
	type UsingClient,
} from "seyfert";
import { ButtonStyle, MessageFlags } from "seyfert/lib/types";
import { BOT_VERSION } from "#alya/utils";

export interface MusixmatchTime {
	minutes: number;
	seconds: number;
	ms: number;
}

export interface MusixmatchSyncedLine {
	time: MusixmatchTime;
	text: string;
}

export interface MusixmatchResponse {
	success: boolean;
	lyrics?: string;
	syncedLyrics?: MusixmatchSyncedLine[];
	hasTimestamps: boolean;
	error?: string;
}

import ky, { type HTTPError } from "ky";

export interface LrclibResponse {
	id?: number;
	name?: string;
	trackName?: string;
	artistName?: string;
	albumName?: string;
	duration?: number;
	instrumental?: boolean;
	plainLyrics?: string;
	syncedLyrics?: string;
}

/**
 * Fetch lyrics from LRCLIB.
 * @param ctx The command or component context.
 * @param trackTitle The title of the track.
 * @param trackArtist The artist of the track.
 * @param durationMs Optional duration in milliseconds for exact matching.
 */
export async function fetchLrcLib(
	ctx: CommandContext | GuildComponentContext<"Button">,
	trackTitle: string,
	trackArtist: string,
	durationMs?: number,
): Promise<LyricsResult | null> {
	const logger = ctx.client.logger;
	const userAgent = `Soundy/${BOT_VERSION} (https://github.com/idMJA/Soundy)`;
	const timeout = 2500;

	const parseLrclibResult = (res: LrclibResponse): LyricsResult | null => {
		if (res.syncedLyrics && res.syncedLyrics.trim().length > 0) {
			const regex = /^\[(\d{2}):(\d{2})\.(\d{2,3})\]\s*(.*)$/;
			const lines: LyricsLine[] = [];
			const plainLines: string[] = [];

			for (const rawLine of res.syncedLyrics.split("\n")) {
				const trimmed = rawLine.trim();
				const match = trimmed.match(regex);
				if (match?.[1] && match[2] && match[3]) {
					const minStr = match[1];
					const secStr = match[2];
					const msStr = match[3];
					const min = parseInt(minStr, 10);
					const sec = parseInt(secStr, 10);
					const ms =
						msStr.length === 2 ? parseInt(msStr, 10) * 10 : parseInt(msStr, 10);
					const timestamp = min * 60000 + sec * 1000 + ms;
					const text = match[4] || "";

					lines.push({
						timestamp,
						line: text || "...",
						duration: 0,
						plugin: {} as unknown as PluginInfo,
					});
					plainLines.push(`[${match[1]}:${match[2]}] ${text}`);
				}
			}

			if (lines.length > 0) {
				return {
					provider: "LRCLIB",
					text: plainLines.join("\n"),
					lines,
					sourceName: "lrclib",
					plugin: {} as unknown as PluginInfo,
				};
			}
		}

		if (res.plainLyrics && res.plainLyrics.trim().length > 0) {
			const lines = res.plainLyrics.split("\n").map((line) => ({
				timestamp: 0,
				line: line || "...",
				duration: 0,
				plugin: {} as unknown as PluginInfo,
			}));

			return {
				provider: "LRCLIB",
				text: res.plainLyrics,
				lines,
				sourceName: "lrclib",
				plugin: {} as unknown as PluginInfo,
			};
		}

		return null;
	};

	try {
		logger.info(
			`[Lyrics] Fetching fallback lyrics from LRCLIB for: "${trackTitle}" by "${trackArtist}"`,
		);

		const searchParams: Record<string, string | number> = {
			track_name: trackTitle,
			artist_name: trackArtist,
		};
		// only attach duration if realistic (< 24h), preventing 400 Bad Request on live streams
		if (durationMs && durationMs > 0 && durationMs < 86_400_000) {
			searchParams.duration = Math.round(durationMs / 1000);
		}

		try {
			const res = await ky
				.get("https://lrclib.net/api/get", {
					searchParams,
					timeout,
					headers: { "User-Agent": userAgent },
				})
				.json<LrclibResponse>();

			const parsed = parseLrclibResult(res);
			if (parsed) return parsed;
		} catch (getErr) {
			const status = (getErr as HTTPError)?.response?.status;
			if (status !== 404) {
				logger.warn(
					`[Lyrics] LRCLIB get error: ${getErr instanceof Error ? getErr.message : getErr}`,
				);
			}
		}

		if (searchParams.duration) {
			delete searchParams.duration;
			try {
				const res = await ky
					.get("https://lrclib.net/api/get", {
						searchParams,
						timeout,
						headers: { "User-Agent": userAgent },
					})
					.json<LrclibResponse>();

				const parsed = parseLrclibResult(res);
				if (parsed) return parsed;
			} catch (retryErr) {
				const status = (retryErr as HTTPError)?.response?.status;
				if (status !== 404) {
					logger.warn(
						`[Lyrics] LRCLIB get (no duration) error: ${retryErr instanceof Error ? retryErr.message : retryErr}`,
					);
				}
			}
		}

		try {
			const searchRes = await ky
				.get("https://lrclib.net/api/search", {
					searchParams: {
						q: `${trackTitle} ${trackArtist}`.trim(),
					},
					timeout,
					headers: { "User-Agent": userAgent },
				})
				.json<LrclibResponse[]>();

			if (Array.isArray(searchRes) && searchRes.length > 0) {
				const targetSec =
					durationMs && durationMs > 0 && durationMs < 86_400_000
						? Math.round(durationMs / 1000)
						: null;
				const pool = targetSec
					? searchRes.filter(
							(item) =>
								typeof item.duration === "number" &&
								Math.abs(item.duration - targetSec) <= 15,
						)
					: searchRes;

				const candidates = pool.length > 0 ? pool : searchRes;
				const withSynced = candidates.find(
					(item) => item.syncedLyrics && item.syncedLyrics.trim().length > 0,
				);
				const candidate = withSynced || candidates[0];
				if (candidate) {
					const parsed = parseLrclibResult(candidate);
					if (parsed) return parsed;
				}
			}
		} catch (searchErr) {
			logger.warn(
				`[Lyrics] LRCLIB search error: ${searchErr instanceof Error ? searchErr.message : searchErr}`,
			);
		}
	} catch (e) {
		logger.error(
			`[Lyrics] Failed to fetch from LRCLIB: ${e instanceof Error ? e.message : e}`,
		);
	}

	return null;
}

/**
 * Fetch lyrics.
 * @param ctx The command or component context.
 * @param trackTitle The title of the track.
 * @param trackArtist The artist of the track.
 * @param isrc Optional ISRC code of the track.
 */
export async function fetchFallback(
	_ctx: CommandContext | GuildComponentContext<"Button">,
	_trackTitle: string,
	_trackArtist: string,
	_isrc?: string,
): Promise<LyricsResult | null> {
	return null;
}

/**
 * Shared function to update the lyrics embed message with scrolling/bolding.
 */
export async function updateLyricsEmbed(
	client: UsingClient,
	player: Player,
	track: Track,
	index: number,
): Promise<void> {
	try {
		if (!player.getData("lyricsEnabled")) return;
		if (!player.textChannelId) return;

		const lyricsId = player.getData<string | undefined>("lyricsId");
		if (!lyricsId) return;

		const lyrics = player.getData<LyricsResult | undefined>("lyrics");
		if (!lyrics) return;

		const message = await client.messages
			.fetch(lyricsId, player.textChannelId)
			.catch(() => null);
		if (!message) return;

		const locale =
			player.getData<string | undefined>("localeString") || "en-US";
		const { cmd, component } = client.t(locale).get();

		const totalLines = client.config.lyricsLines + 1;

		let start = Math.max(0, index - Math.floor(totalLines / 2));
		if (start + totalLines > lyrics.lines.length)
			start = Math.max(0, lyrics.lines.length - totalLines);

		const end = Math.min(lyrics.lines.length, start + totalLines);

		const lines: string = lyrics.lines
			.slice(start, end)
			.map((l, i): string => {
				const lineText = l.line || "...";
				return i + start === index ? `**${lineText}**` : `-# ${lineText}`;
			})
			.join("\n");

		const components = new Container().addComponents(
			new Section()
				.setAccessory(
					new Thumbnail()
						.setMedia(track?.info.artworkUrl ?? "")
						.setDescription(`${track?.info.title} - ${track?.info.author}`),
				)
				.addComponents(
					new TextDisplay().setContent(
						`# ${String(
							component.lyrics.title({
								song: track?.info.title ?? "Unknown Title",
							}),
						)}\n\n${lines}\n\n-# ${String(cmd.powered_by({ provider: lyrics.provider }))}`,
					),
				),
			new Separator(),
			new Section()
				.addComponents(
					new TextDisplay().setContent(
						`-# ${String(cmd.requested_by({ user: player.getData<User | undefined>("lyricsRequester")?.username || player.getData("lyricsRequester") || "Unknown" }))}`,
					),
				)
				.setAccessory(
					new Button()
						.setCustomId("player-lyricsDisable")
						.setLabel("Close")
						.setStyle(ButtonStyle.Danger),
				),
		);

		await message
			.edit({
				components: [components],
				flags: MessageFlags.IsComponentsV2,
			})
			.catch(() => null);
	} catch (err) {
		client.logger.error(
			`Error updating lyrics embed: ${err instanceof Error ? err.message : err}`,
		);
	}
}
