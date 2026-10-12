import "server-only";
import { type AppConnector, ComposioConnector, FakeConnector } from "./composio";
import { config } from "./config";

const g = globalThis as typeof globalThis & { riftConnector?: AppConnector };

/** Composio when COMPOSIO_API_KEY is set (and fake apps are off); otherwise the dev stand-in. */
export function connector(): AppConnector {
  if (g.riftConnector) return g.riftConnector;
  const c = config();
  g.riftConnector =
    c.composio && !c.fakeApps
      ? new ComposioConnector(c.composio.apiKey, c.composio.authConfigs, c.composio.allowManaged)
      : new FakeConnector();
  return g.riftConnector;
}

export const APPS_CALLBACK_PATH = "/api/apps/callback";
