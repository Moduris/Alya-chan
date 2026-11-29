import {
	Command,
	type CommandContext,
	Container,
	createStringOption,
	Declare,
	Options,
	Separator,
	TextDisplay,
} from "seyfert";
import { MessageFlags, PermissionFlagsBits } from "seyfert/lib/types";
import { AlyaCategory } from "#alya/types";
import { AlyaOptions } from "#alya/utils";

const option = {
	reason: createStringOption({
		description: "Reason for unhiding the channel (optional)",
		required: false,
	}),
};

@Declare({
	name: "unhide",
	description: "Unhide current channel for @everyone (allow ViewChannel)",
	integrationTypes: ["GuildInstall"],
	contexts: ["Guild"],
	defaultMemberPermissions: ["ManageChannels"],
})
@Options(option)
@AlyaOptions({ cooldown: 5, category: AlyaCategory.Moderations })
export default class UnhideCommand extends Command {
	async run(ctx: CommandContext<typeof option>): Promise<void> {
		const { client, options } = ctx;
		const guild = await ctx.guild();
		const channel = await ctx.channel();
		if (!(guild && channel)) return;

		const reason = options.reason?.trim() || undefined;
		const { cmd } = await ctx.getLocale();

		try {
			const overwrites =
				"permissionOverwrites" in channel
					? channel.permissionOverwrites.fetch()
					: undefined;
			const existing = overwrites?.find((o) => o.id === guild.id);
			const allowBits = BigInt(existing?.allow?.bits ?? 0n);
			const denyBits = BigInt(existing?.deny?.bits ?? 0n);

			await client.channels.editOverwrite(
				channel.id,
				guild.id,
				{
					type: 0,
					allow: [allowBits | PermissionFlagsBits.ViewChannel],
					deny: [denyBits & ~PermissionFlagsBits.ViewChannel],
				},
				{ guildId: guild.id, reason },
			);

			const components = new Container()
				.setColor(client.config.color.yes)
				.addComponents(
					new TextDisplay().setContent(
						`${client.config.emoji.yes} Channel <#${channel.id}> is now visible to @everyone.`,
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
			const components = new Container()
				.setColor(client.config.color.no)
				.addComponents(
					new TextDisplay().setContent(
						`${client.config.emoji.no} Failed to unhide channel: ${message}`,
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
