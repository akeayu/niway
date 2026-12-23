export type EcosystemAppId = "iroka" | "arna-launcher" | "calculator" | "aegis-one";
export type EcosystemAvailability = "contract-ready" | "planned" | "external";
export interface EcosystemApp {
  readonly id: EcosystemAppId;
  readonly name: string;
  readonly description: string;
  readonly availability: EcosystemAvailability;
  readonly capabilities: readonly string[];
  readonly requiresExplicitConnection: true;
  readonly requiresUserConsent: true;
}
export const MYFIN_APP_ECOSYSTEM: readonly EcosystemApp[] = Object.freeze([
  { id: "iroka", name: "IROKA", description: "Financial intelligence, analysis and user-approved recommendations.", availability: "contract-ready", capabilities: ["read:account-summary", "read:cashflow", "read:budget-status", "propose:budget-adjustment", "propose:transaction-categorization"], requiresExplicitConnection: true, requiresUserConsent: true },
  { id: "arna-launcher", name: "ARNA ONE Launcher", description: "A future launcher entry for connected ARNA experiences.", availability: "planned", capabilities: ["launch:arna-one"], requiresExplicitConnection: true, requiresUserConsent: true },
  { id: "calculator", name: "MYFIN Calculator", description: "A dedicated calculator experience; it is not yet implemented.", availability: "planned", capabilities: ["calculate:financial"], requiresExplicitConnection: true, requiresUserConsent: true },
  { id: "aegis-one", name: "AEGIS ONE", description: "An external security product integration, subject to a reviewed interface.", availability: "external", capabilities: ["security:status"], requiresExplicitConnection: true, requiresUserConsent: true }
]);

export function getEcosystemApp(id: EcosystemAppId): EcosystemApp {
  const app = MYFIN_APP_ECOSYSTEM.find(item => item.id === id);
  if (!app) throw new Error("Unknown MYFIN ecosystem application.");
  return app;
}

export function assertEcosystemLaunchAllowed(app: EcosystemApp, connected: boolean, consented: boolean, configuredUrl?: string): string {
  if (!connected || !consented) throw new Error("Connect the application and grant explicit permission before launching it.");
  if (app.availability === "planned") throw new Error("This application integration has not been implemented yet.");
  if (!configuredUrl) throw new Error("No trusted application endpoint has been configured.");
  const url = new URL(configuredUrl);
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("Application integration requires HTTPS.");
  return url.toString();
}
