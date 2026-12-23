import { CapacitorSqliteDatabase, applyAsyncMigrations, type AsyncSqliteDatabase } from "../storage/capacitor.js";
import { AndroidKeystoreSecretProvider } from "../security/android-keystore.js";
import { FinanceService, type FinanceEntity } from "./finance-service.js";
import { BudgetService } from "./budget-service.js";

export type BusinessPasswordMode = "personal" | "business";
export interface LocalBusinessProfile {
  readonly businessId: string;
  readonly ownerId: string;
  readonly entityId: FinanceEntity;
  readonly databaseName: string;
  readonly legalName: string;
  readonly displayName: string;
  readonly registrationNumber: string | null;
  readonly countryCode: string;
  readonly baseCurrency: string;
  readonly passwordMode: BusinessPasswordMode;
  readonly status: "provisioning" | "active" | "suspended";
  readonly createdAt: string;
}
export interface RegisterBusinessInput {
  readonly legalName: string;
  readonly displayName: string;
  readonly registrationNumber?: string | null;
  readonly countryCode?: string;
  readonly baseCurrency?: string;
  readonly passwordMode: BusinessPasswordMode;
  readonly businessPassword?: string;
}
export interface OpenBusinessVault {
  readonly profile: LocalBusinessProfile;
  readonly database: AsyncSqliteDatabase;
  readonly finance: FinanceService;
  readonly budgets: BudgetService;
}
interface BusinessRegistryRow {
  business_id: string; owner_id: string; entity_id: string; database_name: string;
  legal_name: string; display_name: string; registration_number: string | null;
  country_code: string; base_currency: string; password_mode: BusinessPasswordMode;
  status: "provisioning" | "active" | "suspended"; created_at: string;
}
function profile(row: BusinessRegistryRow): LocalBusinessProfile {
  return Object.freeze({
    businessId: row.business_id, ownerId: row.owner_id, entityId: row.entity_id,
    databaseName: row.database_name, legalName: row.legal_name, displayName: row.display_name,
    registrationNumber: row.registration_number, countryCode: row.country_code,
    baseCurrency: row.base_currency, passwordMode: row.password_mode,
    status: row.status, createdAt: row.created_at
  });
}
function requiredText(value: string, label: string, min: number, max: number): string {
  const result = value.trim();
  if (result.length < min || result.length > max) throw new Error(label + " must contain " + min + "–" + max + " characters.");
  return result;
}
export class BusinessVaultService {
  constructor(
    private readonly registry: AsyncSqliteDatabase,
    private readonly keyProvider: AndroidKeystoreSecretProvider,
    private readonly ownerId: string,
    private readonly migrations: readonly import("../storage/capacitor.js").AsyncSqlMigration[]
  ) {
    if (!ownerId.trim()) throw new Error("A local owner identity is required to register a business.");
  }

  async listBusinesses(): Promise<readonly LocalBusinessProfile[]> {
    const rows = await this.registry.query<BusinessRegistryRow>(
      "SELECT business_id,owner_id,entity_id,database_name,legal_name,display_name,registration_number,country_code,base_currency,password_mode,status,created_at FROM business_vault_registry WHERE owner_id=? ORDER BY created_at,business_id",
      [this.ownerId]
    );
    return rows.map(profile);
  }

  async registerBusiness(input: RegisterBusinessInput): Promise<LocalBusinessProfile> {
    const legalName = requiredText(input.legalName, "Legal name", 2, 180);
    const displayName = requiredText(input.displayName, "Business name", 2, 120);
    const registrationNumber = input.registrationNumber?.trim() || null;
    if (registrationNumber && registrationNumber.length > 100) throw new Error("Registration number cannot exceed 100 characters.");
    const countryCode = (input.countryCode ?? "ET").trim().toUpperCase();
    const baseCurrency = (input.baseCurrency ?? "ETB").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) throw new Error("Country must be a valid two-letter code.");
    if (!/^[A-Z]{3}$/.test(baseCurrency)) throw new Error("Base currency must be a valid three-letter code.");
    if (input.passwordMode !== "personal" && input.passwordMode !== "business") throw new Error("Choose a valid business password mode.");
    if (input.passwordMode === "business" && (!input.businessPassword || input.businessPassword.length < 10 || input.businessPassword.length > 128)) {
      throw new Error("Use a business-specific password between 10 and 128 characters.");
    }

    const businessId = globalThis.crypto.randomUUID().toLowerCase();
    const entityId = "business:" + businessId;
    const databaseName = "myfin_business_" + businessId.replaceAll("-", "");
    const createdAt = new Date().toISOString();
    await this.registry.run(
      "INSERT INTO business_vault_registry(business_id,owner_id,entity_id,database_name,legal_name,display_name,registration_number,country_code,base_currency,password_mode,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      [businessId,this.ownerId,entityId,databaseName,legalName,displayName,registrationNumber,countryCode,baseCurrency,input.passwordMode,"provisioning",createdAt]
    );
    return this.resumeProvisioning(businessId, input.businessPassword);
  }

  async resumeProvisioning(businessId: string, businessPassword?: string): Promise<LocalBusinessProfile> {
    const row = await this.registry.query<BusinessRegistryRow>(
      "SELECT business_id,owner_id,entity_id,database_name,legal_name,display_name,registration_number,country_code,base_currency,password_mode,status,created_at FROM business_vault_registry WHERE business_id=? AND owner_id=?",
      [businessId,this.ownerId]
    );
    const item = row[0];
    if (!item) throw new Error("Business registration was not found for this owner.");
    if (item.status === "suspended") throw new Error("This business workspace is suspended.");
    const nativeStatus = await this.keyProvider.businessVaultStatus(item.database_name);
    if (nativeStatus.mode === "unconfigured") {
      await this.keyProvider.configureBusinessPassword(item.database_name,item.password_mode,businessPassword);
    } else if (item.password_mode === "business" && !nativeStatus.unlocked) {
      if (!businessPassword) throw new Error("Enter the business-specific password to resume registration.");
      await this.keyProvider.unlockBusinessDatabase(item.database_name,businessPassword);
    } else if (nativeStatus.mode !== item.password_mode) {
      throw new Error("Business password policy does not match the local registry. Data was not changed.");
    }

    let database: AsyncSqliteDatabase | null = null;
    try {
      database = await CapacitorSqliteDatabase.open({
        database:item.database_name, encrypted:true, encryptionSecretProvider:this.keyProvider, version:1
      });
      await applyAsyncMigrations(database,this.migrations);
      const finance = new FinanceService(database);
      await finance.initialize([item.entity_id], {
        entityProfiles: {
          [item.entity_id]: { displayName: item.display_name, baseCurrency: item.base_currency }
        }
      });
      await this.registry.run(
        "UPDATE business_vault_registry SET status='active' WHERE business_id=? AND owner_id=? AND status='provisioning'",
        [businessId,this.ownerId]
      );
      const active = await this.registry.query<BusinessRegistryRow>(
        "SELECT business_id,owner_id,entity_id,database_name,legal_name,display_name,registration_number,country_code,base_currency,password_mode,status,created_at FROM business_vault_registry WHERE business_id=? AND owner_id=?",
        [businessId,this.ownerId]
      );
      return profile(active[0] ?? item);
    } catch (error) {
      throw new Error("Business vault setup is incomplete but its registration record was preserved. Retry setup; no existing finance data was deleted. " + (error instanceof Error ? error.message : "Unknown storage error."));
    } finally {
      if (database) await database.close().catch(() => undefined);
      if (item.password_mode === "business") await this.keyProvider.lockBusinessDatabase(item.database_name).catch(() => undefined);
    }
  }

  async openBusiness(businessId: string, businessPassword?: string): Promise<OpenBusinessVault> {
    const rows = await this.registry.query<BusinessRegistryRow>(
      "SELECT business_id,owner_id,entity_id,database_name,legal_name,display_name,registration_number,country_code,base_currency,password_mode,status,created_at FROM business_vault_registry WHERE business_id=? AND owner_id=?",
      [businessId,this.ownerId]
    );
    const item = rows[0];
    if (!item || item.status !== "active") throw new Error("This business workspace is not active for the current owner.");
    if (item.password_mode === "business") {
      if (!businessPassword) throw new Error("This business requires its business-specific password.");
      await this.keyProvider.unlockBusinessDatabase(item.database_name,businessPassword);
    }
    let database: AsyncSqliteDatabase | null = null;
    try {
      database = await CapacitorSqliteDatabase.open({
        database:item.database_name, encrypted:true, encryptionSecretProvider:this.keyProvider, version:1
      });
      await applyAsyncMigrations(database,this.migrations);
      const entity = await database.query<{id:string}>("SELECT id FROM entities WHERE id=?",[item.entity_id]);
      if (!entity.length) throw new Error("Business finance ledger is missing its registered entity. The database was not reinitialized.");
      return { profile:profile(item), database, finance:new FinanceService(database), budgets:new BudgetService(database) };
    } catch (error) {
      if (database) await database.close().catch(() => undefined);
      await this.keyProvider.lockBusinessDatabase(item.database_name).catch(() => undefined);
      throw error;
    }
  }

  async closeBusiness(vault: OpenBusinessVault): Promise<void> {
    try { await vault.database.close(); }
    finally {
      if (vault.profile.passwordMode === "business") await this.keyProvider.lockBusinessDatabase(vault.profile.databaseName);
    }
  }
}
