import "server-only";
import {
  type AppConnector,
  ComposioConnector,
  FakeConnector,
  UnavailableConnector,
} from "./composio";
import { type Config, config } from "./config";

const g = globalThis as typeof globalThis & { riftConnector?: AppConnector };

/**
 * The dev stand-in only when fake apps are on; Composio when configured; otherwise connecting
 * fails visibly — never a silent fake outside development.
 */
export function connector(): AppConnector {
  g.riftConnector ??= pickConnector(config());
  return g.riftConnector;
}

export function pickConnector(c: Pick<Config, "fakeApps" | "composio">): AppConnector {
  if (c.fakeApps) return new FakeConnector();
  if (c.composio)
    return new ComposioConnector(
      c.composio.apiKey,
      c.composio.authConfigs,
      c.composio.allowManaged,
    );
  return new UnavailableConnector();
}

export const APPS_CALLBACK_PATH = "/api/apps/callback";
