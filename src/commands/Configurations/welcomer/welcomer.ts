import { AutoLoad, Command, Declare } from "seyfert";
import { AlyaCategory } from "#alya/types";
import { AlyaOptions } from "#alya/utils";

@Declare({
	name: "welcomer",
	description: "Configure welcoming and departure messages",
	integrationTypes: ["GuildInstall"],
	contexts: ["Guild"],
	defaultMemberPermissions: ["ManageGuild"],
})
@AutoLoad()
@AlyaOptions({ cooldown: 10, category: AlyaCategory.Configurations })
export default class WelcomerCommand extends Command {}
