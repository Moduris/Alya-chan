import { createEvent, Embed } from "seyfert";

export default createEvent({
	data: { name: "guildMemberAdd" },
	async run(member, client) {
		const guildId = member.guildId;
		if (!guildId) return;

		const settings = await client.database.getWelcomerSettings(guildId);
		if (!settings.channelId) return;

		const channelId = settings.channelId;
		const guild = await member.guild().catch(() => null);
		const user = member.user;
		const avatar =
			user.avatarURL?.() ||
			`https://cdn.discordapp.com/embed/avatars/${Number(user.discriminator || "0") % 5}.png`;

		const memberCount = guild?.memberCount ?? "N/A";
		const createdTime = user.createdTimestamp
			? `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`
			: "Unknown";

		const embed = new Embed()
			.setColor(client.config.color.primary)
			.setTitle(`${client.config.emoji.party} Welcome to the Server!`)
			.setDescription(
				`Hello <@${user.id}> (\`${user.username}\`), welcome to **${guild?.name ?? "the server"}**!\nWe're thrilled to have you here. Enjoy your stay!`,
			)
			.setThumbnail(avatar)
			.addFields([
				{
					name: `${client.config.emoji.user} Member`,
					value: `<@${user.id}> (\`${user.username}\`)`,
					inline: true,
				},
				{
					name: `${client.config.emoji.office} Member Count`,
					value: `\`${memberCount}\``,
					inline: true,
				},
				{
					name: `${client.config.emoji.clock} Account Created`,
					value: createdTime,
					inline: false,
				},
			])
			.setTimestamp();

		await client.messages.write(channelId, { embeds: [embed] }).catch((err) => {
			client.logger.warn(
				`[Welcomer] Could not send welcome message in guild ${guildId} (channel: ${channelId}): ${err?.message ?? err}`,
			);
		});
	},
});
