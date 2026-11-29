import type {
	ParseClient,
	ParseGlobalMiddlewares,
	ParseLocales,
} from "seyfert";
import type Alya from "#alya/client";
import type { AlyaMiddlewares } from "#alya/middlewares";
import type { Options } from "#alya/types";
import type { AlyaContext } from "#alya/utils";
import type English from "./locales/en-US";

declare module "seyfert" {
	interface Command extends Options {}
	interface SubCommand extends Options {}
	interface ComponentCommand extends Options {}
	interface ModalCommand extends Options {}
	interface ContextMenuCommand extends Options {}
	interface EntryPointCommand extends Options {}

	interface SeyfertRegistry {
		client: ParseClient<Alya>;
		middlewares: typeof AlyaMiddlewares;
		langs: ParseLocales<typeof English>;
	}

	interface ExtendContext extends ReturnType<typeof AlyaContext> {}
	interface GlobalMetadata
		extends ParseGlobalMiddlewares<typeof AlyaMiddlewares> {}

	interface ExtendedRCLocations {
		lavalink: string;
	}

	interface InternalOptions {
		withPrefix: true;
	}
}
