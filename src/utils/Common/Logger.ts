import { readFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { Logger } from "seyfert";
import { italic, LogLevels, rgb24 } from "seyfert/lib/common";
import { Configuration } from "#alya/config";

/**
 * Pino Logger instance.
 */
export const pinoLogger = pino({
	level: process.env.LOG_LEVEL || "info",
	transport:
		process.env.NODE_ENV !== "production"
			? {
					target: "pino-pretty",
					options: {
						colorize: true,
						translateTime: "SYS:yyyy-mm-dd HH:MM:ss",
						ignore: "pid,hostname",
					},
				}
			: undefined,
});

function formatLogArg(arg: unknown): string {
	if (
		arg instanceof Error ||
		(typeof arg === "object" &&
			arg !== null &&
			"message" in arg &&
			("stack" in arg || "name" in arg))
	) {
		const err = arg as Error;
		return err.stack || `${err.name || "Error"}: ${err.message}`;
	}
	if (typeof arg === "object" && arg !== null) {
		try {
			const json = JSON.stringify(arg);
			if (json === "{}" && "message" in arg) {
				return String((arg as { message: unknown }).message);
			}
			return json;
		} catch {
			return String(arg);
		}
	}
	return String(arg);
}

/**
 * Redirect Seyfert internal logger events to Pino.
 */
export function AlyaLogger(
	_this: Logger,
	level: LogLevels,
	args: unknown[],
): unknown[] | undefined {
	const message = args.map(formatLogArg).join(" ");

	switch (level) {
		case LogLevels.Debug:
			pinoLogger.debug(message);
			break;
		case LogLevels.Info:
			pinoLogger.info(message);
			break;
		case LogLevels.Warn:
			pinoLogger.warn(message);
			break;
		case LogLevels.Error:
			pinoLogger.error(message);
			break;
		case LogLevels.Fatal:
			pinoLogger.fatal(message);
			break;
	}

	return undefined;
}

Logger.customize(AlyaLogger);

/**
 * Custom color function.
 */
const customColor = (text: string) => rgb24(text, Configuration.color.primary);

/**
 * Send ascii watermark.
 */
export function getWatermark(): void {
	try {
		const logoPath = join(process.cwd(), "src", "utils", "Common", "logo.txt");
		const logo = readFileSync(logoPath, "utf-8");

		console.info(
			customColor(`

${logo}
                                                           
        
                    ${italic(`→   ${getRandomText()}`)}
    `),
		);
	} catch {}
}

/**
 * Get random lively phrase for Alya.
 */
function getRandomText(): string {
	const texts = [
		"Alisa Mikhailovna Kujou, always elegant!",
		"Alya's cool beauty shines through!",
		"From Russia with love, Alya style!",
		"Senpai, did you need something?",
		"Alya's tsundere charm at your service!",
		"Don't misunderstand, it's not like I like you or anything!",
		"Grace and wit, Alya's specialty!",
		"Alya's icy gaze, warm heart!",
		"Helping you, just because I want to!",
		"Senpai, pay attention!",
		"Alya's Russian pride!",
		"Cool on the outside, caring inside!",
		"Senpai, you're hopeless!",
		"Alya's secret kindness!",
		"Elegant, smart, and a little shy!",
		"Senpai, don't get the wrong idea!",
		"Alya's gentle support!",
		"Tsundere mode: activated!",
		"Senpai, I'll help you... just this once!",
		"Alya's mysterious smile!",
		"Russian beauty, Japanese school life!",
		"Senpai, are you listening?",
		"Alya's quiet encouragement!",
		"Don't make me repeat myself, senpai!",
		"Alya's graceful assistance!",
		"Senpai, you're so troublesome!",
		"Alya's heartfelt help!",
		"Cool beauty, warm support!",
		"Senpai, I'll be watching you!",
		"Alya's caring side revealed!",
	];

	return texts[Math.floor(Math.random() * texts.length)] ?? "";
}

/**
 * The logger instance.
 */
export const logger = new Logger({
	name: "[Alya]",
	saveOnFile: false,
	active: true,
});
