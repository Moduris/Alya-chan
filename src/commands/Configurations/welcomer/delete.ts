import { type CommandContext, Declare, SubCommand } from "seyfert";
import { MessageFlags } from "seyfert/lib/types";
import { AlyaCategory } from "#alya/types";
import { AlyaOptions } from "#alya/utils";

@Declare({
	name: "delete",
	description: "Disable welcoming and goodbye announcements",
	integrationTypes: ["GuildInstall"],
	contexts: ["Guild"],
	defaultMemberPermissions: ["ManageGuild"],
})
@AlyaOptions({ cooldown: 10, category: AlyaCategory.Configurations })
export default class WelcomerDeleteCommand extends SubCommand {
	public override async run(ctx: CommandContext) {
		const { client, guildId } = ctx;
		if (!guildId) return;

		await ctx.deferReply(true);

		await client.database.deleteWelcomer(guildId);

		await ctx.editOrReply({
			embeds: [
				{
					color: client.config.color.yes,
					title: `${client.config.emoji.trash} Welcomer Disabled`,
					description:
						"Welcoming and departure announcements have been disabled for this server.",
				},
			],
			flags: MessageFlags.Ephemeral,
		});
	}
}
