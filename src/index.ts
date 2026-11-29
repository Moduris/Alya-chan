import "@dotenvx/dotenvx/config";
import { APIServer } from "#alya/api";
import Alya from "#alya/client";
import { preloadAllModels, validateModelFiles } from "#alya/models";
import { reportCrash, validateEnv, writeCrashLogToFile } from "#alya/utils";

process.on("unhandledRejection", (reason) => {
	writeCrashLogToFile({
		type: "Unhandled Rejection",
		error: reason,
		context: "Process Root",
	});
});

process.on("uncaughtException", (error) => {
	writeCrashLogToFile({
		type: "Uncaught Exception",
		error,
		context: "Process Root",
	});
});

let client: Alya | undefined;

try {
	validateEnv();

	await validateModelFiles();
	await preloadAllModels();

	client = new Alya();
	APIServer(client);
} catch (error) {
	await reportCrash({
		type: "Fatal",
		error,
		context: "Startup Initialization Failure",
	});
	throw error;
}

export default client;
