/**
 * MYFIN Android v1 startup policy.
 *
 * Local-first is the secure default. Remote identity remains available only
 * when a build explicitly opts into the compatibility mode with "0".
 */
export type MyfinStartupMode = "local-first" | "remote-auth-compatibility";

export function resolveMyfinStartupMode(flag: string | undefined): MyfinStartupMode {
  return flag === "0" ? "remote-auth-compatibility" : "local-first";
}
