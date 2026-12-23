import { describe, expect, it } from "vitest";
import { resolveMyfinStartupMode } from "../src/platform/startup-mode.js";

describe("MYFIN Android startup mode", () => {
  it("defaults to local-first when no build flag is supplied", () => {
    expect(resolveMyfinStartupMode(undefined)).toBe("local-first");
  });

  it("keeps local-first enabled for an explicit release flag", () => {
    expect(resolveMyfinStartupMode("1")).toBe("local-first");
  });

  it("requires an explicit zero to select remote-auth compatibility", () => {
    expect(resolveMyfinStartupMode("0")).toBe("remote-auth-compatibility");
  });

  it("fails closed to local-first for unrecognized build values", () => {
    expect(resolveMyfinStartupMode("true")).toBe("local-first");
    expect(resolveMyfinStartupMode("false")).toBe("local-first");
    expect(resolveMyfinStartupMode("")).toBe("local-first");
  });
});
