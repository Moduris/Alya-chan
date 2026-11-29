import { createEvent } from "seyfert";
import { handleChatbotMessage, handleGlobalChat } from "#alya/utils";

export default createEvent({
	data: { name: "messageCreate" },
	async run(message, client) {
		try {
			await handleChatbotMessage(message, client);
		} catch (error) {
			client.logger.error("[MessageCreate Chatbot Error]:", error);
		}

		try {
			await handleGlobalChat(message, client);
		} catch (error) {
			client.logger.error("[MessageCreate GlobalChat Error]:", error);
		}
	},
});
