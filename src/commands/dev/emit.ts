import {
	Command,
	type CommandContext,
	createStringOption,
	Declare,
	type Guild,
	Options,
} from "seyfert";
import { MessageFlags } from "seyfert/lib/types";
import { AlyaOptions } from "#alya/utils";

const option = {
	event: createStringOption({
		description: "The event to emit.",
		required: true,
		choices: [
			{
				name: "guildCreate",
				value: "GUILD_CREATE",
			},
			{
				name: "guildDelete",
				value: "GUILD_DELETE",
			},
			{
				name: "guildMemberAdd",
				value: "GUILD_MEMBER_ADD",
			},
			{
				name: "guildMemberRemove",
				value: "GUILD_MEMBER_REMOVE",
			},
		] as const,
	}),
};

@Declare({
	name: "emit",
	description: "Emit a event.",
	defaultMemberPermissions: ["ManageGuild", "Administrator"],
	integrationTypes: ["GuildInstall"],
	contexts: ["Guild"],
})
@AlyaOptions({ onlyDeveloper: true })
@Options(option)
export default class EmitCommand extends Command {
	async run(ctx: CommandContext<typeof option>): Promise<void> {
		const { options, client } = ctx;
		const { event } = options;

		await ctx.deferReply(true);

		const guild = await ctx.guild();
		if (!guild) return;

		switch (event) {
			case "GUILD_CREATE":
			case "GUILD_DELETE": {
				await client.events.values[event]?.run(
					guild as unknown as Guild<"create">,
					client,
					ctx.shardId,
				);
				break;
			}
			case "GUILD_MEMBER_ADD": {
				const member = ctx.member ?? (await guild.members.fetch(ctx.author.id));
				await client.events.values[event]?.run(member, client, ctx.shardId);
				break;
			}
			case "GUILD_MEMBER_REMOVE": {
				await client.events.values[event]?.run(
					{
						user: ctx.author,
						guildId: guild.id,
					},
					client,
					ctx.shardId,
				);
				break;
			}
		}

		await ctx.editOrReply({
			flags: MessageFlags.Ephemeral,
			content: "",
			embeds: [
				{
					description: `\`✅\` The event \`${event}\` has been emitted.`,
					color: client.config.color.yes,
				},
			],
		});
	}
}
