import {
	Command,
	type CommandContext,
	Container,
	createStringOption,
	createUserOption,
	Declare,
	LocalesT,
	Options,
	Separator,
	TextDisplay,
} from "seyfert";
import { MessageFlags } from "seyfert/lib/types";
import { AlyaCategory } from "#alya/types";
import { AlyaOptions } from "#alya/utils";

const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000; // Discord limit: 28 days

const UNIT_MS: Record<string, number> = {
	s: 1000,
	m: 60 * 1000,
	h: 60 * 60 * 1000,
	d: 24 * 60 * 60 * 1000,
	w: 7 * 24 * 60 * 60 * 1000,
	mo: 30 * 24 * 60 * 60 * 1000,
	y: 365 * 24 * 60 * 60 * 1000,
};

function parseDurationMs(raw: string): number | null {
	const input = raw.trim().toLowerCase();
	if (!input) return null;
	if (/^\d+$/.test(input)) return Number(input) * 60 * 1000;

	const matches = [...input.matchAll(/(\d+)\s*(mo|s|m|h|d|w|y)/g)];
	if (
		matches.length === 0 ||
		matches
			.map((m) => m[0])
			.join("")
			.replace(/\s+/g, "") !== input.replace(/\s+/g, "")
	) {
		return null;
	}

	let total = 0;
	for (const match of matches) {
		const value = Number(match[1]);
		const unit = match[2];
		if (unit) total += value * (UNIT_MS[unit] ?? 0);
	}
	return total;
}

const option = {
	user: createUserOption({
		description: "User to timeout / remove timeout from",
		required: true,
		locales: {
			name: "cmd.timeout.options.user.name",
			description: "cmd.timeout.options.user.description",
		},
	}),
	duration: createStringOption({
		description: "Duration (e.g. 10m, 2h, 3d, 1w, or 0 to remove; max 28d)",
		required: true,
		locales: {
			name: "cmd.timeout.options.duration.name",
			description: "cmd.timeout.options.duration.description",
		},
	}),
	reason: createStringOption({
		description: "Reason for the timeout (optional)",
		required: false,
		locales: {
			name: "cmd.timeout.options.reason.name",
			description: "cmd.timeout.options.reason.description",
		},
	}),
};

@Declare({
	name: "timeout",
	description: "Timeout or un-timeout a member",
	integrationTypes: ["GuildInstall"],
	contexts: ["Guild"],
	defaultMemberPermissions: ["ModerateMembers"],
})
@LocalesT("cmd.timeout.name", "cmd.timeout.description")
@Options(option)
@AlyaOptions({ cooldown: 5, category: AlyaCategory.Moderations })
export default class TimeoutCommand extends Command {
	async run(ctx: CommandContext<typeof option>): Promise<void> {
		const { client, options } = ctx;
		const guild = await ctx.guild();
		if (!guild) return;

		const target = options.user;
		const durationMs = parseDurationMs(options.duration);
		const reason = options.reason?.trim() || undefined;
		const { cmd } = await ctx.getLocale();

		if (durationMs === null || durationMs < 0) {
			const components = new Container()
				.setColor(client.config.color.no)
				.addComponents(
					new TextDisplay().setContent(
						`${client.config.emoji.no} Invalid duration format. Use e.g. \`10m\`, \`2h\`, \`3d\`, \`1w\`, or \`0\` to remove.`,
					),
				);
			await ctx.editOrReply({
				flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
				components: [components],
				allowed_mentions: { parse: [] },
			});
			return;
		}

		if (durationMs > MAX_TIMEOUT_MS) {
			const components = new Container()
				.setColor(client.config.color.no)
				.addComponents(
					new TextDisplay().setContent(
						`${client.config.emoji.no} Discord only allows a maximum timeout of **28 days**.`,
					),
				);
			await ctx.editOrReply({
				flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
				components: [components],
				allowed_mentions: { parse: [] },
			});
			return;
		}

		const minutes = Math.round(durationMs / 60_000);

		if (target.id === ctx.author.id) {
			const components = new Container()
				.setColor(client.config.color.no)
				.addComponents(
					new TextDisplay().setContent(
						`${client.config.emoji.no} ${cmd.timeout.run.cant_self}`,
					),
				);

			await ctx.editOrReply({
				flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
				components: [components],
				allowed_mentions: { parse: [] },
			});
			return;
		}

		try {
			const member = await guild.members.fetch(target.id).catch(() => null);
			if (!member) {
				const components = new Container()
					.setColor(client.config.color.no)
					.addComponents(
						new TextDisplay().setContent(
							`${client.config.emoji.no} ${cmd.timeout.run.member_not_found}`,
						),
					);

				await ctx.editOrReply({
					flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
					components: [components],
					allowed_mentions: { parse: [] },
				});
				return;
			}

			const seconds = minutes === 0 ? null : minutes * 60;
			await client.members.timeout(guild.id, member.id, seconds, reason);

			if (minutes === 0) {
				const removedMessage = cmd.timeout.run.removed({ user: target.tag });
				const components = new Container()
					.setColor(client.config.color.yes)
					.addComponents(
						new TextDisplay().setContent(
							`${client.config.emoji.yes} ${removedMessage}`,
						),
						new Separator(),
						new TextDisplay().setContent(
							cmd.requested_by({ user: ctx.author.tag }),
						),
					);

				await ctx.editOrReply({
					components: [components],
					allowed_mentions: { parse: [] },
					flags: MessageFlags.IsComponentsV2,
				});
				return;
			}

			const components = new Container()
				.setColor(client.config.color.yes)
				.addComponents(
					new TextDisplay().setContent(
						`${client.config.emoji.yes} ${cmd.timeout.run.success({
							user: target.tag,
							minutes,
						})}`,
					),
					new Separator(),
					new TextDisplay().setContent(
						cmd.requested_by({ user: ctx.author.tag }),
					),
				);

			await ctx.editOrReply({
				components: [components],
				allowed_mentions: { parse: [] },
				flags: MessageFlags.IsComponentsV2,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unknown error";
			const failedMessage = cmd.timeout.run.failed({ error: message });

			const components = new Container()
				.setColor(client.config.color.no)
				.addComponents(
					new TextDisplay().setContent(
						`${client.config.emoji.no} ${failedMessage}`,
					),
				);

			await ctx.editOrReply({
				components: [components],
				allowed_mentions: { parse: [] },
				flags: MessageFlags.IsComponentsV2,
			});
		}
	}
}
