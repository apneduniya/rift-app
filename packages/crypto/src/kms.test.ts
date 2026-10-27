import { describe, expect, it } from "vitest";
import { kmsClient } from "./kms.js";

/** A stand-in for the portal's Vercel OIDC provider: fictional values. */
const credentials = async () => ({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "not-a-secret" });

describe("kmsClient", () => {
  it("takes the region from the key ARN, whatever AWS_REGION says", async () => {
    const c = kmsClient(
      "arn:aws:kms:ap-southeast-1:111122223333:key/00000000-0000-0000-0000-000000000001",
    );
    expect(await c.config.region()).toBe("ap-southeast-1");
  });

  it("uses the credentials it is given instead of the default chain", async () => {
    const c = kmsClient("arn:aws:kms:eu-west-1:111122223333:key/k", { credentials });
    expect(await c.config.region()).toBe("eu-west-1");
    expect((await c.config.credentials()).accessKeyId).toBe("AKIDEXAMPLE");
  });
});
