// Preloaded only in the Node process running the scheduled npm ci.
import { realpathSync } from "node:fs";
import { checkoutSetupGuard } from "./course-support-preflight.mjs";

const install = checkoutSetupGuard(realpathSync(process.cwd()), "install");
if (!install) throw Error("Responder checkout already installing dependencies");
