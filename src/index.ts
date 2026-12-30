import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import copilotAuto from "./copilot-auto.ts";
import autoRouter from "./router.ts";

// pi-auto: both auto models in one package.
// - github-copilot/auto (+ github-copilot/auto-<model>): Copilot session/intent routing (copilot-auto.ts)
// - auto/auto: flash/pro classifier router whose model pair lives in router-core.ts
// Copilot's provider must be wrapped at factory time (before enabledModels resolves),
// so keep this factory synchronous and call copilotAuto first.
export default function piAuto(pi: ExtensionAPI) {
  copilotAuto(pi);
  autoRouter(pi);
}
