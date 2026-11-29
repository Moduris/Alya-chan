import { type Content, GoogleGenAI, type Part } from "@google/genai";
import ky from "ky";
import OpenAI from "openai";
import type { Message, UsingClient } from "seyfert";
import { Environment } from "#alya/config";
import { DEFAULT_LANGUAGE, loadLanguageModel } from "#alya/models";
import { DEBUG_MODE } from "#alya/utils";

const MAX_HISTORY_MESSAGES = 10;
const HISTORY_TTL_MINUTES = 10;
const MAX_INLINE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_INLINE_TOTAL_BYTES = 18 * 1024 * 1024;
const MAX_REPLY_TOKENS = 300;

const OPENROUTER_MODEL = "google/gemma-4-26b-a4b-it";

const OPENROUTER_TIMEOUT_MS = 20_000;

type ChatbotProvider = "groq" | "gemini" | "openrouter";

const CHATBOT_FALLBACK_ORDER: ChatbotProvider[] = [
	"groq",
	"gemini",
	"openrouter",
];

const CHATBOT_HANDLERS: Record<
	ChatbotProvider,
	(message: Message, locale: string) => Promise<string[] | null>
> = {
	groq: handleGroqChatbot,
	gemini: handleGeminiChatbot,
	openrouter: handleOpenRouterChatbot,
};

interface ChatHistoryEntry {
	role: "user" | "model";
	content: string;
	timestamp: number;
}

const CHAT_HISTORY = new Map<string, ChatHistoryEntry[]>();

// Periodically clean up expired chat histories to prevent memory leak
const historyInterval = setInterval(
	() => {
		const cutoff = Date.now() - HISTORY_TTL_MINUTES * 60 * 1000;
		for (const [key, history] of CHAT_HISTORY.entries()) {
			const lastEntry = history[history.length - 1];
			if (!lastEntry || lastEntry.timestamp < cutoff) {
				CHAT_HISTORY.delete(key);
			}
		}
	},
	15 * 60 * 1000,
);
if (typeof historyInterval.unref === "function") {
	historyInterval.unref();
}

function splitMessage(text: string, maxLength = 2000) {
	const result: string[] = [];
	let start = 0;
	while (start < text.length) {
		result.push(text.slice(start, start + maxLength));
		start += maxLength;
	}
	return result;
}

const SEARCH_GATE_MODEL = "google/gemma-4-26b-a4b-it";
const SEARCH_GATE_TIMEOUT_MS = 6_000;

const SEARCH_GATE_PROMPT = `You route a chat bot's messages.
Decide whether answering the user message requires live information from the internet: current news, prices, exchange rates, sports scores, schedules, release dates, weather, disasters, who currently holds a position, or anything time-sensitive or after mid-2025.
Small talk, opinions, feelings, explanations, coding help, math, and stable general knowledge do NOT require it.
The message may be written in any language. Judge the meaning, not the words.
Reply with exactly one token: YES or NO.`;

async function needsWebSearch(query: string): Promise<boolean> {
	try {
		const client = getOpenRouterClient();
		const res = await client.chat.completions.create(
			{
				model: SEARCH_GATE_MODEL,
				messages: [
					{ role: "system", content: SEARCH_GATE_PROMPT },
					{ role: "user", content: query },
				],
				temperature: 0,
				max_tokens: 4,
				provider: { sort: "price" },
			} as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
			{ timeout: SEARCH_GATE_TIMEOUT_MS },
		);

		const answer = (res.choices[0]?.message?.content ?? "")
			.trim()
			.toUpperCase();
		return answer.startsWith("YES");
	} catch (error) {
		console.warn("[Chatbot] Search gate failed, skipping web search:", error);
		return false;
	}
}

/**
 * Search web via Tavily API
 */
async function searchTavily(query: string): Promise<string | null> {
	const apiKey = Environment.TavilyApiKey;
	if (!apiKey) return null;

	try {
		const res = (await ky
			.post("https://api.tavily.com/search", {
				json: {
					api_key: apiKey,
					query,
					max_results: 3,
					search_depth: "basic",
				},
				timeout: 8000,
			})
			.json()) as {
			results?: Array<{ title?: string; content?: string; url?: string }>;
		};

		if (!res.results || res.results.length === 0) return null;

		const snippets = res.results
			.map(
				(r, i) =>
					`[Source ${i + 1}: ${r.title ?? "Info"}] (${r.url ?? ""})\n${(r.content ?? "").slice(0, 500)}`,
			)
			.join("\n\n");

		return `[Live Web Context (Tavily)]:\n${snippets}\n\nInstruction: Use the live information above when it is relevant to the answer, but stay in character as Alya (tsundere, sweet but proud, natural).`;
	} catch (e) {
		console.error("[Tavily] Search failed:", e);
		return null;
	}
}

function getGroqKeys(): string[] {
	const raw = Environment.GroqApiKey;
	if (!raw) {
		throw new Error("GROQ_API_KEY is not defined in environment variables");
	}
	const keys = raw
		.split(",")
		.map((k) => k.trim())
		.filter(Boolean);
	if (keys.length === 0) {
		throw new Error("No valid Groq API keys configured");
	}
	return keys;
}

function getGroqClient(apiKey: string): OpenAI {
	return new OpenAI({
		baseURL: "https://api.groq.com/openai/v1",
		apiKey,
	});
}

function getOpenRouterClient(): OpenAI {
	const apiKey = Environment.OpenRouter;
	if (!apiKey) {
		throw new Error(
			"OPENROUTER_API_KEY is not defined in environment variables",
		);
	}
	return new OpenAI({
		baseURL: "https://openrouter.ai/api/v1",
		apiKey,
		defaultHeaders: {
			"HTTP-Referer": "https://alya.discord.my.id",
			"X-Title": "Alya-chan",
		},
	});
}

export async function handleGroqChatbot(
	message: Message,
	locale?: string,
): Promise<string[] | null> {
	const chatbotLocale = locale || DEFAULT_LANGUAGE;
	let personaContent = await loadLanguageModel(chatbotLocale);

	if (!personaContent) {
		personaContent = await loadLanguageModel(DEFAULT_LANGUAGE);
		if (!personaContent) {
			throw new Error("Failed to load default persona");
		}
	}

	const userKey = message.author.id;
	const now = Date.now();
	const cutoff = now - HISTORY_TTL_MINUTES * 60 * 1000;

	let userHistory = CHAT_HISTORY.get(userKey) || [];
	userHistory = userHistory
		.filter((entry) => entry.timestamp > cutoff)
		.slice(-MAX_HISTORY_MESSAGES);

	let userMessageContent = message.content;
	const referencedMessage = message.referencedMessage;
	if (referencedMessage) {
		userMessageContent = `[Replying to ${referencedMessage.author.username}: "${referencedMessage.content}"]\n\n${userMessageContent}`;
	}

	let systemPrompt = personaContent;
	if (await needsWebSearch(message.content)) {
		const webContext = await searchTavily(message.content);
		if (webContext) {
			systemPrompt = `${personaContent}\n\n${webContext}`;
		}
	}

	const groqKeys = getGroqKeys();
	const startIndex = Number(BigInt(message.id) % BigInt(groqKeys.length));
	const orderedKeys = [
		...groqKeys.slice(startIndex),
		...groqKeys.slice(0, startIndex),
	];

	const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
		{
			role: "system",
			content: systemPrompt,
		},
		...userHistory.map((h) => ({
			role: h.role === "model" ? ("assistant" as const) : ("user" as const),
			content: h.content,
		})),
		{
			role: "user",
			content: userMessageContent,
		},
	];

	let reply: string | null = null;
	let lastError: unknown = null;

	for (const key of orderedKeys) {
		try {
			const groq = getGroqClient(key);
			const completion = await groq.chat.completions.create({
				model: "qwen/qwen3.8-27b",
				messages,
				temperature: 0.8,
				max_tokens: MAX_REPLY_TOKENS,
			});

			reply = completion.choices[0]?.message?.content ?? null;
			if (reply) break;
		} catch (err) {
			lastError = err;
		}
	}

	if (!reply) {
		throw lastError ?? new Error("Empty response from all Groq keys");
	}

	userHistory.push({
		role: "user",
		content: message.content,
		timestamp: now,
	});
	userHistory.push({
		role: "model",
		content: reply,
		timestamp: Date.now(),
	});
	CHAT_HISTORY.set(userKey, userHistory.slice(-MAX_HISTORY_MESSAGES * 2));

	return splitMessage(reply);
}

export async function handleOpenRouterChatbot(
	message: Message,
	locale?: string,
): Promise<string[] | null> {
	const chatbotLocale = locale || DEFAULT_LANGUAGE;
	let personaContent = await loadLanguageModel(chatbotLocale);

	if (!personaContent) {
		personaContent = await loadLanguageModel(DEFAULT_LANGUAGE);
		if (!personaContent) {
			throw new Error("Failed to load default persona");
		}
	}

	const userKey = message.author.id;
	const now = Date.now();
	const cutoff = now - HISTORY_TTL_MINUTES * 60 * 1000;

	let userHistory = CHAT_HISTORY.get(userKey) || [];
	userHistory = userHistory
		.filter((entry) => entry.timestamp > cutoff)
		.slice(-MAX_HISTORY_MESSAGES);

	let userMessageContent = message.content;
	const referencedMessage = message.referencedMessage;
	if (referencedMessage) {
		userMessageContent = `[Replying to ${referencedMessage.author.username}: "${referencedMessage.content}"]\n\n${userMessageContent}`;
	}

	let systemPrompt = personaContent;
	if (await needsWebSearch(message.content)) {
		const webContext = await searchTavily(message.content);
		if (webContext) {
			systemPrompt = `${personaContent}\n\n${webContext}`;
		}
	}

	const openrouter = getOpenRouterClient();
	const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
		{
			role: "system",
			content: systemPrompt,
		},
		...userHistory.map((h) => ({
			role: h.role === "model" ? ("assistant" as const) : ("user" as const),
			content: h.content,
		})),
		{
			role: "user",
			content: userMessageContent,
		},
	];

	const completion = await openrouter.chat.completions.create(
		{
			model: OPENROUTER_MODEL,
			messages,
			temperature: 0.8,
			max_tokens: MAX_REPLY_TOKENS,
			provider: { sort: "price" },
		} as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
		{
			timeout: OPENROUTER_TIMEOUT_MS,
		},
	);

	const reply = completion.choices[0]?.message?.content;
	if (!reply) {
		throw new Error("Empty response from OpenRouter");
	}

	userHistory.push({
		role: "user",
		content: message.content,
		timestamp: now,
	});
	userHistory.push({
		role: "model",
		content: reply,
		timestamp: Date.now(),
	});
	CHAT_HISTORY.set(userKey, userHistory.slice(-MAX_HISTORY_MESSAGES * 2));

	return splitMessage(reply);
}

function normalizeAttachmentMime(
	contentType: string,
	filename: string,
): string | null {
	const ct = contentType.trim().toLowerCase();
	const supported = [
		"image/png",
		"image/jpeg",
		"image/webp",
		"image/heic",
		"image/heif",
		"video/mp4",
		"video/mpeg",
		"video/mov",
		"video/avi",
		"video/x-flv",
		"video/mpg",
		"video/webm",
		"video/wmv",
		"video/3gpp",
		"audio/wav",
		"audio/mp3",
		"audio/aiff",
		"audio/aac",
		"audio/ogg",
		"audio/flac",
		"application/pdf",
	];

	if (supported.includes(ct)) return ct;

	const ext = filename.split(".").pop()?.toLowerCase();
	switch (ext) {
		case "png":
			return "image/png";
		case "jpg":
		case "jpeg":
			return "image/jpeg";
		case "webp":
			return "image/webp";
		case "heic":
			return "image/heic";
		case "heif":
			return "image/heif";
		case "mp4":
			return "video/mp4";
		case "mpeg":
			return "video/mpeg";
		case "mov":
			return "video/mov";
		case "avi":
			return "video/avi";
		case "flv":
			return "video/x-flv";
		case "mpg":
			return "video/mpg";
		case "webm":
			return "video/webm";
		case "wmv":
			return "video/wmv";
		case "3gp":
		case "3gpp":
			return "video/3gpp";
		case "wav":
			return "audio/wav";
		case "mp3":
			return "audio/mp3";
		case "aiff":
			return "audio/aiff";
		case "aac":
			return "audio/aac";
		case "ogg":
			return "audio/ogg";
		case "flac":
			return "audio/flac";
		case "pdf":
			return "application/pdf";
		default:
			return null;
	}
}

async function fetchInlineAttachmentBase64(
	url: string,
	maxBytes: number,
	budgetBytes: number,
): Promise<{ data: string; size: number } | null> {
	try {
		const response = await ky.get(url);
		const blob = await response.blob();
		if (blob.size > maxBytes || blob.size > budgetBytes) return null;

		const arrayBuffer = await blob.arrayBuffer();
		const base64 = Buffer.from(arrayBuffer).toString("base64");
		return { data: base64, size: blob.size };
	} catch {
		return null;
	}
}

export async function handleGeminiChatbot(message: Message, locale?: string) {
	if (!Environment.GeminiKeys) {
		throw new Error("GEMINI_KEYS is not defined in environment variables");
	}
	const geminiKeys = Environment.GeminiKeys.split(",")
		.map((k) => k.trim())
		.filter(Boolean);
	if (geminiKeys.length === 0) {
		throw new Error("No valid Gemini API keys found");
	}

	const chatbotLocale = locale || DEFAULT_LANGUAGE;
	let personaContent = await loadLanguageModel(chatbotLocale);
	if (!personaContent)
		personaContent = await loadLanguageModel(DEFAULT_LANGUAGE);
	if (!personaContent) throw new Error("Failed to load default persona");

	const userKey = message.author.id;
	const now = Date.now();
	const cutoff = now - HISTORY_TTL_MINUTES * 60 * 1000;

	let userHistory = CHAT_HISTORY.get(userKey) || [];
	userHistory = userHistory
		.filter((entry) => entry.timestamp > cutoff)
		.slice(-MAX_HISTORY_MESSAGES);

	const historyContents: Content[] = userHistory.map((entry) => ({
		role: entry.role === "model" ? "model" : "user",
		parts: [{ text: entry.content }],
	}));

	let userMessageContent = message.content;
	const referencedMessage = message.referencedMessage;
	if (referencedMessage) {
		userMessageContent = `[Replying to ${referencedMessage.author.username}: "${referencedMessage.content}"]\n\n${userMessageContent}`;
	}

	const userParts: Part[] = [{ text: userMessageContent }];
	const attachmentNotes: string[] = [];
	let inlineTotalBytes = 0;

	if (message.attachments) {
		for (const attachment of message.attachments) {
			const mimeType = normalizeAttachmentMime(
				attachment.contentType || "application/octet-stream",
				attachment.filename,
			);
			if (!mimeType) {
				attachmentNotes.push(`unsupported: ${attachment.filename}`);
				continue;
			}

			if (inlineTotalBytes >= MAX_INLINE_TOTAL_BYTES) {
				attachmentNotes.push(`skipped (limit): ${attachment.filename}`);
				continue;
			}

			const result = await fetchInlineAttachmentBase64(
				attachment.proxyUrl || attachment.url,
				MAX_INLINE_FILE_BYTES,
				MAX_INLINE_TOTAL_BYTES - inlineTotalBytes,
			);

			if (result) {
				userParts.push({
					inlineData: {
						mimeType: mimeType,
						data: result.data,
					},
				});
				inlineTotalBytes += result.size;
				attachmentNotes.push(`attached: ${attachment.filename}`);
			} else {
				attachmentNotes.push(`skipped: ${attachment.filename}`);
			}
		}
	}

	let userMessageForHistory = userMessageContent;
	if (attachmentNotes.length > 0) {
		userMessageForHistory += `\n[attachments: ${attachmentNotes.join(", ")}]`;
	}

	const startIndex = Number(BigInt(message.id) % BigInt(geminiKeys.length));
	const orderedKeys = [
		...geminiKeys.slice(startIndex),
		...geminiKeys.slice(0, startIndex),
	];

	let replyText = "";
	let lastError = "";

	for (const apiKey of orderedKeys) {
		try {
			const ai = new GoogleGenAI({ apiKey });
			const response = await ai.models.generateContent({
				model: "gemini-3-flash-preview",
				contents: [
					...historyContents,
					{
						role: "user",
						parts: userParts,
					},
				],
				config: {
					systemInstruction: { parts: [{ text: personaContent }] },
					temperature: 1,
				},
			});

			if (response.text) {
				replyText = response.text;
				break;
			}
			lastError = "Empty response from Gemini";
		} catch (error) {
			lastError = error instanceof Error ? error.message : "Unknown error";
		}
	}

	if (!replyText) {
		if (lastError.includes("429") || lastError.includes("RESOURCE_EXHAUSTED")) {
			return splitMessage(
				"I am currently reaching my rate limit. Please try again later.",
			);
		}
		throw new Error(`Gemini failed: ${lastError}`);
	}

	userHistory.push({
		role: "user",
		content: userMessageForHistory,
		timestamp: now,
	});
	userHistory.push({
		role: "model",
		content: replyText,
		timestamp: Date.now(),
	});
	CHAT_HISTORY.set(userKey, userHistory.slice(-MAX_HISTORY_MESSAGES * 2));

	return splitMessage(replyText);
}

export async function handleChatbotMessage(
	message: Message,
	client: UsingClient,
) {
	if (!client.config.chatbot?.enabled) return;

	if (message.author.bot) return;
	if (message.content.length < 3) return;

	const guild = await message.guild();
	if (!guild) return;

	// Strict "alya" check using word boundaries to avoid matching "alyaa" or "aalya"
	const isAlyaMentioned = /\balya\b/i.test(message.content);
	const isBotMentioned = message?.mentions?.users?.some(
		(user) => "id" in user && user.id === client.me.id,
	);
	const isReplyToBot = message.referencedMessage?.author.id === client.me.id;

	if (!isAlyaMentioned && !isBotMentioned && !isReplyToBot) {
		const setupData = await client.database.getChatbotSetup(guild.id);
		if (!setupData || setupData.channelId !== message.channelId) return;
	}

	const guildChatbotLocale = await client.database.getChatbotLocale(guild.id);
	const userChatbotLocale = await client.database.getUserSetting(
		guild.id,
		message.author.id,
		"chatbot",
		"locale",
	);
	const chatbotLocale = userChatbotLocale ?? guildChatbotLocale;

	if (DEBUG_MODE) {
		client.logger.debug(`[DEBUG] Guild chatbot locale: ${guildChatbotLocale}`);
		client.logger.debug(`[DEBUG] User chatbot locale: ${userChatbotLocale}`);
	}

	try {
		await client.channels.typing(message.channelId);
	} catch {}

	try {
		const provider = client.config.chatbot.provider;

		let reply: string[] | null = null;

		const chain: ChatbotProvider[] = [
			...(provider ? [provider] : []),
			...CHATBOT_FALLBACK_ORDER.filter((name) => name !== provider),
		];

		for (const [index, name] of chain.entries()) {
			try {
				reply = await CHATBOT_HANDLERS[name](message, chatbotLocale);
				if (reply) break;
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				const next = chain[index + 1];
				if (next) {
					client.logger.warn(
						`[Chatbot] ${name} failed (${detail}), falling back to ${next}`,
					);
				} else {
					client.logger.error(
						`[Chatbot] All providers failed, last attempt was ${name}:`,
						error,
					);
				}
			}
		}

		if (reply) {
			for (const msg of reply) {
				await client.channels.typing(message.channelId).catch(() => {});
				await message.reply({ content: msg }).catch(async () => {
					// Fallback: If replying fails (e.g. referenced message was deleted), send directly to channel
					await client.messages
						.write(message.channelId, { content: msg })
						.catch(() => {});
				});
			}
		}
	} catch (error) {
		client.logger.error("Error handling chatbot message:", error);
	}
}
