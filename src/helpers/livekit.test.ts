import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { signWebhook } from "./livekit.js";

describe("signWebhook", () => {
  it("carries the body hash and verifies with the secret", () => {
    const body = '{"event":"room_finished"}';
    const [h, c, s] = signWebhook(body, "key1", "secret1").split(".");
    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
    expect(claims.iss).toBe("key1");
    expect(claims.sha256).toBe(crypto.createHash("sha256").update(body).digest("base64"));
    expect(crypto.createHmac("sha256", "secret1").update(`${h}.${c}`).digest("base64url")).toBe(s);
  });
});
