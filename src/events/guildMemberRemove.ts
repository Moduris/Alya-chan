import { createEvent, Embed } from "seyfert";

export default createEvent({
	data: { name: "guildMemberRemove" },
	async run(member, client) {
		const guildId = member.guildId;
		if (!guildId) return;

		const settings = await client.database.getWelcomerSettings(guildId);

		// Use specific leaveChannelId if configured, otherwise fallback to welcome channelId
		const channelId = settings.leaveChannelId || settings.channelId;
		if (!channelId) return;

		const user = member.user;
		if (!user) return;

		const guild = await client.guilds.fetch(guildId).catch(() => null);
		const avatar =
			user.avatarURL?.() ||
			`https://cdn.discordapp.com/embed/avatars/${Number(user.discriminator || "0") % 5}.png`;

		const embed = new Embed()
			.setColor(client.config.color.warn ?? client.config.color.primary)
			.setTitle(`${client.config.emoji.warn} Member Left`)
			.setDescription(
				`**${user.username}** has left **${guild?.name ?? "the server"}**. We hope to see you again!`,
			)
			.setThumbnail(avatar)
			.setTimestamp();

		await client.messages.write(channelId, { embeds: [embed] }).catch((err) => {
			client.logger.warn(
				`[Welcomer] Could not send departure message in guild ${guildId} (channel: ${channelId}): ${err?.message ?? err}`,
			);
		});
	},
});
