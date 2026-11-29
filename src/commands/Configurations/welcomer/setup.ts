import {
	type CommandContext,
	createChannelOption,
	Declare,
	Options,
	SubCommand,
} from "seyfert";
import { ChannelType, MessageFlags } from "seyfert/lib/types";
import { AlyaCategory } from "#alya/types";
import { AlyaOptions } from "#alya/utils";

const option = {
	channel: createChannelOption({
		description: "Select the welcome channel for new members",
		required: true,
		channel_types: [ChannelType.GuildText],
	}),
	leave_channel: createChannelOption({
		description: "Select the departure / goodbye channel (optional)",
		required: false,
		channel_types: [ChannelType.GuildText],
	}),
};

@Declare({
	name: "setup",
	description: "Set up welcoming and goodbye announcement channels",
	integrationTypes: ["GuildInstall"],
	contexts: ["Guild"],
	defaultMemberPermissions: ["ManageGuild"],
})
@AlyaOptions({ cooldown: 10, category: AlyaCategory.Configurations })
@Options(option)
export default class WelcomerSetupCommand extends SubCommand {
	public override async run(ctx: CommandContext<typeof option>) {
		const { client, options, guildId } = ctx;
		if (!guildId || !options.channel) return;

		await ctx.deferReply(true);

		await client.database.setWelcomerSettings(
			guildId,
			options.channel.id,
			options.leave_channel?.id,
		);

		await ctx.editOrReply({
			embeds: [
				{
					color: client.config.color.yes,
					title: `${client.config.emoji.yes} Welcomer Setup Configured`,
					description: [
						`Welcome messages will now be sent to <#${options.channel.id}>.`,
						options.leave_channel
							? `Departure messages will be sent to <#${options.leave_channel.id}>.`
							: "Departure messages will use the same channel by default.",
					].join("\n"),
				},
			],
			flags: MessageFlags.Ephemeral,
		});
	}
}
