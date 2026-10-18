import type { BoxEndpoint } from "./endpoint.js";
import type { Boxes, SweepResult, TurnBox } from "./store.js";

/**
 * BOX_MODE=shared: the developer's own single box agent serves everyone, on the developer's own
 * sign-in. Local quick testing only; refused in production by the runtime.
 */
export class SharedBoxes implements Boxes {
  constructor(private readonly endpoint: Omit<BoxEndpoint, "boxId">) {}

  async forSignIn(): Promise<BoxEndpoint> {
    return { ...this.endpoint, boxId: null };
  }

  async forTurn(userId: string): Promise<TurnBox> {
    return { endpoint: { ...this.endpoint, boxId: null }, account: userId };
  }

  async release(): Promise<void> {}

  async sweep(): Promise<SweepResult> {
    return { stopped: 0, woken: 0, failed: 0, destroyed: 0 };
  }

  /** One sign-in (the developer's own) for everyone: nothing to remove. */
  async removeSignIns(): Promise<number> {
    return 0;
  }
}
