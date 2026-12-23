import { Capacitor, registerPlugin } from "@capacitor/core";
import { CapacitorSQLite } from "@capacitor-community/sqlite";
import { CapacitorSqliteDatabase, applyAsyncMigrations, type AsyncSqlMigration } from "../src/storage/capacitor.js";
import { AndroidKeystoreSecretProvider } from "../src/security/android-keystore.js";
import { MyfinEncryptedBackupService, type SqliteBackupPort } from "../src/security/encrypted-backup.js";
import { AndroidLocalOwnerVault } from "../src/security/android-owner-vault.js";
import { AndroidSecureSessionVault } from "../src/security/android-session-vault.js";
import { resolveMyfinStartupMode } from "../src/platform/startup-mode.js";
import type { HttpMyfinApiClient } from "../src/platform/http-client.js";
import type { PublicProfile } from "../src/platform/backend-contracts.js";
import { FinanceService, type FinanceAccount, type FinanceEntity, type FinanceAccountType, type FinanceTransaction, type FinanceAccountBalance, type FinancialSummary } from "../src/finance/finance-service.js";
import { BudgetService } from "../src/finance/budget-service.js";
import { BusinessVaultService, type LocalBusinessProfile, type OpenBusinessVault } from "../src/finance/business-vault.js";
import { daysInEthiopianMonth, ethiopianToGregorian, gregorianToEthiopian } from "../src/calendar/ethiopian.js";
import { calendarDateToGregorian, calendarMonthNames, formatCalendarDate, formatEthiopianDate } from "../src/calendar/ethiopian-locale.js";
import { compareDailyPractice, compareStrategicObjectives, reportingRange, validateFiveYearPlan, type StrategicPlan } from "../src/reports/reporting-periods.js";
import { MYFIN_APP_ECOSYSTEM } from "../src/integration/app-ecosystem.js";
import { SUBSCRIPTION_CATALOG } from "../src/subscriptions/catalog.js";
import type { CalendarSystem } from "../src/ledger/ledger.js";
import migration001 from "../migrations/001_finance_and_outbox.sql?raw";
import migration002 from "../migrations/002_outbox_leases.sql?raw";
import migration003 from "../migrations/003_finance_command_receipts.sql?raw";
import migration004 from "../migrations/004_account_lifecycle.sql?raw";
import migration005 from "../migrations/005_budgets_goals_settings.sql?raw";
import migration006 from "../migrations/006_business_vault_registry.sql?raw";

type MyfinSmokeMarker = { emit(options: { message: string }): Promise<void> };
const myfinSmokeMarker = registerPlugin<MyfinSmokeMarker>("MyfinSmokeMarker");
const LOCAL_PERSONAL_DATABASE = "myfin_finance_v2";
function createEncryptedBackupService(){return new MyfinEncryptedBackupService(CapacitorSQLite as unknown as SqliteBackupPort,new AndroidKeystoreSecretProvider());}
async function restoreSelectedBackup(prefix:"owner"|"ownerUnlock"):Promise<boolean>{
  const file=$<HTMLInputElement>(prefix==="owner"?"ownerBackupFile":"ownerUnlockBackupFile").files?.[0];
  if(!file)return false;
  if(file.size<64||file.size>100000000)throw new Error("Selected MYFIN backup file has an invalid size.");
  const key=$<HTMLInputElement>(prefix==="owner"?"ownerBackupKey":"ownerUnlockBackupKey").value;
  if(key.length<12||key.length>128)throw new Error("Enter the backup decryption key (12–128 characters).");
  const serialized=await file.text();
  const restored=await createEncryptedBackupService().restoreBackup(serialized,key,LOCAL_PERSONAL_DATABASE);
  if(restored.database!==LOCAL_PERSONAL_DATABASE)throw new Error("The backup did not restore the personal MYFIN workspace.");
  return true;
}
async function emitAcceptanceMarker(message: "MYFIN_FULL_APP_ACCEPTANCE:FIRST_INSTALL_PASS" | "MYFIN_FULL_APP_ACCEPTANCE:PROCESS_RESTART_PASS" | "MYFIN_FULL_APP_ACCEPTANCE:FAIL"): Promise<void> {
  try { await myfinSmokeMarker.emit({ message }); } catch { /* CI marker failure is reported by the bounded acceptance timeout. */ }
}

const FINANCE_MIGRATIONS: readonly AsyncSqlMigration[] = [
  {id:"001_finance_and_outbox.sql",sql:migration001},
  {id:"002_outbox_leases.sql",sql:migration002},
  {id:"003_finance_command_receipts.sql",sql:migration003},
  {id:"004_account_lifecycle.sql",sql:migration004},
  {id:"005_budgets_goals_settings.sql",sql:migration005}
];

type EntryType = "income" | "expense" | "transfer";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const state: { page: string; entity: FinanceEntity; filter: string; accounts: readonly FinanceAccount[]; accountBalances: readonly FinanceAccountBalance[]; financialSummary: readonly FinancialSummary[]; entries: readonly FinanceTransaction[]; service: FinanceService | null; budgetService: BudgetService | null; settingsDb: any; categories: { income: string[]; expense: string[] }; calendarSystem: CalendarSystem; ready: boolean } = {
  page: "dashboard", entity: "personal", filter: "all", accounts: [], accountBalances: [], financialSummary: [], entries: [], service: null, budgetService: null, settingsDb: null,
  categories: { income: ["ደመወዝ", "ሽያጭ", "የአገልግሎት ገቢ", "ወለድ", "ሌሎች ገቢዎች"], expense: ["ምግብ", "ትራንስፖርት", "መኖሪያ", "ጤና", "ትምህርት", "ደመወዝ", "መገልገያ", "ሌሎች ወጪዎች"] },
  calendarSystem: "ETHIOPIAN", ready: false
};
const labels: Record<string,string> = { dashboard:"ዋና", transactions:"ግብይቶች", accounts:"ሂሳቦች", budgets:"በጀት", reports:"ሪፖርቶች", settings:"ቅንብሮች", profile:"Profile", subscriptions:"Subscriptions", about:"About" };
let pendingTransactionKey: string | null = null;
let pendingCategoryType: "income" | "expense" = "income";
let pendingOwnerPinUnlock: Promise<void> | null = null;
let apiClient: HttpMyfinApiClient | null = null;
let pendingRemoteAction: (() => Promise<void>) | null = null;
const sessionVault = new AndroidSecureSessionVault();
const localOwnerVault = new AndroidLocalOwnerVault();
const localFirstBuild = resolveMyfinStartupMode(import.meta.env.VITE_MYFIN_LOCAL_FIRST) === "local-first";
let applicationBooted = false;
let localLockInProgress = false;
let localOwnerId = "";
let localBusinessVaultService: BusinessVaultService | null = null;
let activeBusinessVault: OpenBusinessVault | null = null;
let localBusinessProfiles: LocalBusinessProfile[] = [];
let pendingBusinessId: string | null = null;
let activeTranslationPairs: readonly (readonly [string,string])[] = [];

function localize(value: string): string {
  let result=value;
  for(const [from,to] of activeTranslationPairs) result=result.replaceAll(from,to);
  return result;
}
function toast(message: string) {
  const node = $("toast"); node.textContent = localize(message); node.classList.add("show");
  window.setTimeout(() => node.classList.remove("show"), 2600);
}
function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]!));
}
function money(minor: string | number) {
  const value = BigInt(minor), negative = value < 0n, absolute = negative ? -value : value;
  return (negative ? "−" : "") + new Intl.NumberFormat("am-ET").format(absolute / 100n) + "." + (absolute % 100n).toString().padStart(2,"0") + " ብር";
}
async function saveSetting(key: string, value: string) {
  if (!state.settingsDb) throw new Error("Encrypted settings storage is not ready.");
  await state.settingsDb.run("INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES(?,?,?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at", [key,value,new Date().toISOString()]);
}
function renderProfileAvatar(dataUrl?: string) {
  const image=$<HTMLImageElement>("profileAvatar"), initials=$("profileAvatarInitials");
  if(dataUrl && /^data:image\/(png|jpeg|webp);base64,/i.test(dataUrl)) {
    image.src=dataUrl;image.hidden=false;initials.hidden=true;
  } else {
    image.removeAttribute("src");image.hidden=true;initials.hidden=false;
  }
}
async function loadSettings() {
  if (!state.settingsDb) return;
  const rows = await state.settingsDb.query<{setting_key:string;setting_value:string}>("SELECT setting_key,setting_value FROM app_settings");
  const values = new Map(rows.map(row=>[row.setting_key,row.setting_value]));
  const savedName=values.get("profile.displayName");if(savedName)$<HTMLInputElement>("profileName").value=savedName;
  const savedPhone=values.get("profile.phone");if(savedPhone!==undefined)$<HTMLInputElement>("profilePhone").value=savedPhone;
  const profileFields=[["firstName","profileFirstName"],["fatherName","profileFatherName"],["lastName","profileLastName"],["email","profileEmail"],["sex","profileSex"],["birthDateCalendar","profileBirthCalendar"],["birthDateYear","profileBirthYear"],["birthDateMonth","profileBirthMonth"],["birthDateDay","profileBirthDay"]];
  for(const [key,id] of profileFields){const value=values.get("profile."+key);const node=document.getElementById(id) as HTMLInputElement|HTMLSelectElement|null;if(value!==undefined&&node)node.value=value;}
  if(values.get("profile.displayName"))$<HTMLInputElement>("profileName").value=values.get("profile.displayName")!;
  if($("profileBirthCalendar"))updateBirthMonthOptions("profile");
  const savedLocale=values.get("profile.locale");if(savedLocale==="am"||savedLocale==="en")$<HTMLSelectElement>("profileLocale").value=savedLocale==="am"?"am-ET":"en-ET";
  renderProfileAvatar(values.get("profile.avatar.dataUrl"));
  for (const type of ["income","expense"] as const) {
    try { const parsed=JSON.parse(values.get("ui.categories."+type)??"null"); if(Array.isArray(parsed)&&parsed.every(x=>typeof x==="string")) state.categories[type]=[...new Set(parsed.map(x=>x.trim()).filter(Boolean))]; } catch { /* keep safe built-in categories */ }
  }
  const calendar=values.get("ui.calendar");
  if(calendar==="ETHIOPIAN"||calendar==="GREGORIAN")state.calendarSystem=calendar;
  const language=values.get("ui.language");
  if(language==="am"||language==="en")$<HTMLSelectElement>("language").value=language;
  document.documentElement.dataset.theme="matrix";
  $<HTMLSelectElement>("settingsCalendar").value=state.calendarSystem;
}
function renderCategoryOptions(type: "income"|"expense") {
  const select=$<HTMLSelectElement>("entryCategory"), previous=select.value;
  select.innerHTML=state.categories[type].map(value=>'<option value="'+escapeHtml(value)+'">'+escapeHtml(value)+'</option>').join("")+'<option value="__add_new__">＋ አዲስ ምድብ ጨምር / Add new</option>';
  select.value=state.categories[type].includes(previous)?previous:(state.categories[type][0]??"");
}
function formatIsoDate(date: {year:number;month:number;day:number}) { return String(date.year).padStart(4,"0")+"-"+String(date.month).padStart(2,"0")+"-"+String(date.day).padStart(2,"0"); }
function localTodayIso(): string {
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Addis_Ababa",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  return formatIsoDate({year:Number(parts.find(x=>x.type==="year")?.value),month:Number(parts.find(x=>x.type==="month")?.value),day:Number(parts.find(x=>x.type==="day")?.value)});
}
function updateBirthMonthOptions(prefix:"owner"|"profile") {
  const calendar=$<HTMLSelectElement>(prefix+"BirthCalendar").value as "ETHIOPIAN"|"GREGORIAN";
  const locale: "am"|"en"=calendar==="ETHIOPIAN"?"am":((prefix==="owner"?$<HTMLSelectElement>("onboardingLocale").value:$<HTMLSelectElement>("language").value)==="en"?"en":"am");
  const select=$<HTMLSelectElement>(prefix+"BirthMonth"), prior=Number(select.value)||1, names=calendarMonthNames(calendar,locale);
  select.innerHTML=names.map((name,index)=>'<option value="'+(index+1)+'">'+escapeHtml(name)+'</option>').join("");
  select.value=String(Math.min(prior,names.length));
  const year=Number($<HTMLInputElement>(prefix+"BirthYear").value),month=Number(select.value);
  const max=calendar==="ETHIOPIAN"?(year>0?daysInEthiopianMonth(year,month):30):new Date(Date.UTC(year||2000,month,0)).getUTCDate();
  const day=$<HTMLInputElement>(prefix+"BirthDay");day.max=String(max);if(Number(day.value)>max)day.value=String(max);
}
function readBirthDate(prefix:"owner"|"profile") {
  const calendar=$<HTMLSelectElement>(prefix+"BirthCalendar").value as "ETHIOPIAN"|"GREGORIAN";
  const year=Number($<HTMLInputElement>(prefix+"BirthYear").value),month=Number($<HTMLSelectElement>(prefix+"BirthMonth").value),day=Number($<HTMLInputElement>(prefix+"BirthDay").value);
  if(!Number.isSafeInteger(year)||year<1||!Number.isSafeInteger(month)||month<1||!Number.isSafeInteger(day)||day<1)throw new Error("Enter a complete date of birth.");
  const canonical=calendarDateToGregorian({year,month,day,calendar});
  return {canonical:formatIsoDate(canonical),calendar,year:String(year),month:String(month),day:String(day)};
}
function updateEntryDateMonthName(){
  const value=$<HTMLInputElement>("entryDate").value.trim(),parts=value.split("-").map(Number),label=$("entryDateMonthName");
  if(parts.length!==3||parts.some(n=>!Number.isInteger(n))){label.textContent="";return;}
  try{if(state.calendarSystem==="ETHIOPIAN"){const [year,month,day]=parts;if(day!>daysInEthiopianMonth(year!,month!))throw new Error("Invalid E.C. day");label.textContent=formatEthiopianDate({year:year!,month:month!,day:day!},"am");}else{const [year,month,day]=parts;label.textContent=formatCalendarDate({year:year!,month:month!,day:day!},"GREGORIAN",$<HTMLSelectElement>("language").value==="en"?"en":"am");}}catch{label.textContent="";}
}
function setEntryDateToday() {
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Addis_Ababa",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const year=Number(parts.find(part=>part.type==="year")?.value),month=Number(parts.find(part=>part.type==="month")?.value),day=Number(parts.find(part=>part.type==="day")?.value);
  const iso=formatIsoDate({year,month,day});
  const value=state.calendarSystem==="ETHIOPIAN"?formatIsoDate(gregorianToEthiopian({year,month,day})):iso;
  $<HTMLInputElement>("entryDate").value=value;
  updateEntryDateMonthName();
}
function parseEntryDate(): string {
  const value=$<HTMLInputElement>("entryDate").value.trim(), parts=value.split("-").map(Number);
  if(parts.length!==3||parts.some(n=>!Number.isInteger(n)))throw new Error("Enter a valid "+(state.calendarSystem==="ETHIOPIAN"?"Ethiopian":"Gregorian")+" date as YYYY-MM-DD.");
  if(state.calendarSystem==="ETHIOPIAN") return formatIsoDate(ethiopianToGregorian({year:parts[0]!,month:parts[1]!,day:parts[2]!}));
  const date=new Date(value+"T00:00:00Z");if(Number.isNaN(date.getTime())||date.toISOString().slice(0,10)!==value)throw new Error("Enter a valid Gregorian date.");
  return value;
}
function displayDate(iso: string) {
  const parts=iso.split("-").map(Number);
  if(parts.length!==3)return iso;
  const date={year:parts[0]!,month:parts[1]!,day:parts[2]!};
  return state.calendarSystem==="ETHIOPIAN"?formatEthiopianDate(gregorianToEthiopian(date),"am"):formatCalendarDate(date,"GREGORIAN",$<HTMLSelectElement>("language").value==="en"?"en":"am");
}
function applyLanguage(language: "am"|"en") {
  document.documentElement.lang=language==="am"?"am":"en";
  const translations: Record<string,string> = {
    "INTELLIGENCE":"ብልህነት","BEYOND":"ከዚያ በላይ","ACCOUNTING":"ሒሳብ አያያዝ",
    "◈ PRIVATE FINANCIAL SYSTEM":"◈ የግል የፋይናንስ ሥርዓት","MATRIX / FINANCE OS":"ማትሪክስ / የፋይናንስ ስርዓተ ክወና",
    "PERSONAL FINANCE INTELLIGENCE":"የግል ፋይናንስ ብልህነት","SYS / 001":"ስርዓት / 001",
    "Secure financial workspace":"ደህንነቱ የተጠበቀ የፋይናንስ የሥራ ቦታ","Sign in to MYFIN":"ወደ MYFIN ይግቡ","Access your encrypted financial workspace.":"የተመሰጠረውን የፋይናንስ የሥራ ቦታዎን ይክፈቱ።","Login":"ግባ","Register":"ይመዝገቡ","Email address":"የኢሜይል አድራሻ","Password":"የይለፍ ቃል","Sign in":"ግባ","Forgot password?":"የይለፍ ቃል ረስተዋል?","Full name":"ሙሉ ስም","Account type":"የመለያ አይነት","Personal":"የግል","Organization":"ድርጅት","Create account":"መለያ ይፍጠሩ","Verify email and continue":"ኢሜይል አረጋግጠው ይቀጥሉ","Request recovery code":"የመልሶ ማግኛ ኮድ ይጠይቁ","Reset password":"የይለፍ ቃል ይቀይሩ","Net worth · ETB":"ጠቅላላ ሀብት · ETB","Profile":"መገለጫ","Subscriptions":"የደንበኝነት እቅዶች","About":"ስለ MYFIN","Financial reports":"የፋይናንስ ሪፖርቶች","Create budget":"በጀት ይፍጠሩ","Create savings goal":"የቁጠባ ግብ ይፍጠሩ","Security":"ደህንነት","Manage subscription":"የደንበኝነት እቅድ ያስተዳድሩ","About MYFIN":"ስለ MYFIN","Personal profile":"የግል መገለጫ","Organization profile":"የድርጅት መገለጫ","Display name":"የሚታይ ስም","Phone number":"ስልክ ቁጥር","Language preference":"የቋንቋ ምርጫ","Save personal profile":"የግል መገለጫ ያስቀምጡ","MYFIN subscriptions":"የMYFIN ደንበኝነት እቅዶች","Available subscription modes":"ያሉ የደንበኝነት አይነቶች","Income and expense comparison":"የገቢና ወጪ ንጽጽር","Transactions by category":"ግብይቶች በምድብ","WORKSPACE / የሥራ ቦታ":"የሥራ ቦታ / WORKSPACE","Overview · ዋና ገጽ":"ዋና ገጽ · Overview","Transactions · ግብይቶች":"ግብይቶች · Transactions","Accounts · ሂሳቦች":"ሂሳቦች · Accounts","Budgets · በጀት":"በጀት · Budgets","Reports · ሪፖርቶች":"ሪፖርቶች · Reports","MANAGEMENT / አስተዳደር":"አስተዳደር / MANAGEMENT","Profile · መገለጫ":"መገለጫ · Profile","Settings · ቅንብሮች":"ቅንብሮች · Settings","LOCAL VAULT":"የአካባቢ ማከማቻ","ENCRYPTED · ACTIVE":"የተመሰጠረ · ንቁ","MYFIN MATRIX":"MYFIN ማትሪክስ","PRIVATE BY DESIGN":"በንድፍ የግል ጥበቃ","SQLCipher":"SQLCipher","Android Keystore":"Android Keystore","WELCOME TO MYFIN · FINANCIAL INTELLIGENCE":"እንኳን ወደ MYFIN በደህና መጡ · የፋይናንስ ብልህ መፍትሔ","የይለፍ ቃል · Password":"የይለፍ ቃል","SHOW":"አሳይ","HIDE":"ደብቅ","የይለፍ ቃል ያረጋግጡ · Confirm password":"የይለፍ ቃል ያረጋግጡ","MYFIN MATRIX · BLACK":"MYFIN ማትሪክስ · ጥቁር"
  };
  Object.assign(translations,{
    "Secure finance. Clear decisions.":"ደህንነቱ የተጠበቀ ፋይናንስ። ግልጽ ውሳኔዎች።",
    "Organization legal name":"የድርጅቱ ሕጋዊ ስም","Organization display name":"የድርጅቱ መጠሪያ ስም","Registration number (optional)":"የምዝገባ ቁጥር (አማራጭ)","Create secure account":"ደህንነቱ የተጠበቀ መለያ ይፍጠሩ","Verification challenge":"የማረጋገጫ ጥያቄ መለያ","Email verification code":"የኢሜይል ማረጋገጫ ኮድ","Account email":"የመለያ ኢሜይል","Challenge ID":"የጥያቄ መለያ","One-time code":"አንድ ጊዜ የሚሰራ ኮድ","New password":"አዲስ የይለፍ ቃል",
    "We will send a time-limited recovery code if the account and delivery channel can be verified. This response will not reveal whether an account exists.":"መለያውና የመላኪያ መንገዱ ከተረጋገጡ ጊዜያዊ የመልሶ ማግኛ ኮድ እንልካለን። ይህ ምላሽ መለያው መኖሩን አያሳውቅም።",
    "Account sessions are encrypted with the Android Keystore.":"የመለያ ክፍለ ጊዜዎች በAndroid Keystore ይመሰጠራሉ።",
    "Create budgets and savings targets, then track actual progress from posted ledger transactions.":"በጀትና የቁጠባ ግቦችን ይፍጠሩ፤ ከተመዘገቡ የሒሳብ ግብይቶች ጋር እውነተኛ እድገትን ይከታተሉ።",
    "Create budget":"በጀት ይፍጠሩ","Budget name":"የበጀት ስም","Expense category":"የወጪ ምድብ","Budget amount (ETB)":"የበጀት መጠን (ETB)","Period start":"የመጀመሪያ ቀን","Period end":"የመጨረሻ ቀን","Save budget":"በጀት ያስቀምጡ","Active budgets":"ንቁ በጀቶች","Goal name":"የግብ ስም","Target amount (ETB)":"የዒላማ መጠን (ETB)","Target date (optional)":"የዒላማ ቀን (አማራጭ)","Savings goals":"የቁጠባ ግቦች",
    "Live summaries calculated from posted MYFIN ledger transactions in the selected workspace.":"በተመረጠው የሥራ ቦታ ከተመዘገቡ የMYFIN ግብይቶች የሚሰሉ የቀጥታ ማጠቃለያዎች።",
    "Total income":"ጠቅላላ ገቢ","Total expenses":"ጠቅላላ ወጪ","Net cash movement":"የተጣራ የገንዘብ እንቅስቃሴ","Posted transactions":"የተመዘገቡ ግብይቶች","Income":"ገቢ","Expenses":"ወጪዎች",
    "Configure your MYFIN workspace and security preferences.":"የMYFIN የሥራ ቦታዎንና የደህንነት ምርጫዎን ያዋቅሩ።",
    "MYFIN protects financial records with SQLCipher and Android Keystore. Account sessions are stored in a separate encrypted Keystore vault. Recovery of account credentials does not replace the local database encryption key.":"MYFIN የፋይናንስ መዝገቦችን በSQLCipher እና Android Keystore ይጠብቃል። የመለያ ክፍለ ጊዜዎች በተለየ የተመሰጠረ Keystore ውስጥ ይቀመጣሉ። የመለያ ማግኛ የአካባቢያዊ ዳታቤዝ ቁልፍን አይተካም።",
    "Manage your personal identity and organization access.":"የግል መለያዎንና የድርጅት መዳረሻዎን ያስተዳድሩ።","Organization ID":"የድርጅት መለያ","Refresh organization":"የድርጅት መረጃን ያድሱ","Legal name":"ሕጋዊ ስም","Organization members":"የድርጅት አባላት","Invite a member":"አባል ይጋብዙ","Member email":"የአባሉ ኢሜይል","Role":"ሚና","Finance manager":"የፋይናንስ አስተዳዳሪ","Member":"አባል","Viewer":"ተመልካች","Administrator":"አስተዳዳሪ","Send invitation":"ግብዣ ይላኩ","Settings and configuration":"ቅንብሮችና ውቅር","Sign out":"ውጣ",
    "Compare subscription features, current entitlements and account limits.":"የደንበኝነት ባህሪያትን፣ የአሁኑን መብቶችና የመለያ ገደቦችን ያነጻጽሩ።","Loading current subscription…":"የአሁኑ ደንበኝነት እየተጫነ ነው…","Plan comparison · የእቅድ ንጽጽር":"የእቅድ ንጽጽር · Plan comparison",
    "Personal · Business · Enterprise":"የግል · ንግድ · ትልቅ ድርጅት","MYFIN is an Ethiopia-first financial management platform for individuals, businesses and organizations.":"MYFIN ለግለሰቦች፣ ለንግዶችና ለድርጅቶች የተዘጋጀ ኢትዮጵያን ቅድሚያ የሚሰጥ የፋይናንስ መድረክ ነው።",
    "It combines encrypted on-device financial records, double-entry accounting, budgeting, savings goals, financial reports and governed organization access.":"በመሣሪያው ላይ የተመሰጠሩ መዝገቦችን፣ ድርብ ግቤት ሒሳብ አያያዝን፣ በጀትን፣ የቁጠባ ግቦችን፣ ሪፖርቶችንና የተቆጣጠረ የድርጅት መዳረሻን ያጣምራል።",
    "Product":"ምርት","Application package":"የመተግበሪያ ጥቅል","Base currency":"መሠረታዊ ገንዘብ","Data protection":"የውሂብ ጥበቃ","Privacy and security":"ግላዊነትና ደህንነት",
    "Financial records are encrypted on the Android device. Account identity and organization access are verified by the MYFIN API. Account password recovery does not replace the encrypted local database key.":"የፋይናንስ መዝገቦች በAndroid መሣሪያ ላይ ይመሰጠራሉ። የመለያ ማንነትና የድርጅት መዳረሻ በMYFIN API ይረጋገጣሉ። የይለፍ ቃል ማግኛ የአካባቢያዊ የተመሰጠረ ዳታቤዝ ቁልፍን አይተካም።","Back to profile":"ወደ መገለጫ ተመለስ"
  });
  Object.assign(translations,{
    "ንብረቶች · ASSETS":"ንብረቶች","ዕዳዎች · LIABILITIES":"ዕዳዎች","ካፒታል · EQUITY":"ካፒታል","ገቢ · INCOME":"ገቢ","ወጪ · EXPENSES":"ወጪ",
    "ቋንቋ · Language":"ቋንቋ","የቀን አቆጣጠር · Calendar":"የቀን አቆጣጠር","ገጽታ · Appearance":"ገጽታ","ምድብ · Category":"ምድብ","የግብይት ቀን · Date":"የግብይት ቀን","Light · ብርሃን":"ብርሃን","Dark · ጨለማ":"ጨለማ","G.C. · Gregorian":"ግሪጎሪያን",
    "Free":"ነፃ","Personal Pro":"የግል ፕሮ","Business Pro":"የንግድ ፕሮ","Enterprise":"ትልቅ ድርጅት","IROKA Intelligence":"የIROKA ብልህነት",
    "everyone":"ሁሉም","personal":"የግል","business":"ንግድ","enterprise":"ትልቅ ድርጅት","optional":"አማራጭ","Feature":"ባህሪ","Limits:":"ገደቦች:","Price not configured":"ዋጋ አልተወሰነም",
    "Personal finance dashboard":"የግል ፋይናንስ ዳሽቦርድ","Income and expense tracking":"ገቢና ወጪ ክትትል","Basic accounts and transaction history":"መሠረታዊ ሂሳቦችና የግብይት ታሪክ","Essential financial summaries":"አስፈላጊ የፋይናንስ ማጠቃለያዎች","Encrypted offline finance storage":"የተመሰጠረ ከመስመር ውጭ የፋይናንስ ማከማቻ","Basic data export":"መሠረታዊ የውሂብ ማውጣት","Advanced budgets and savings goals":"የላቁ በጀቶችና የቁጠባ ግቦች","Unlimited transaction history":"ያልተገደበ የግብይት ታሪክ","Advanced cash-flow and spending reports":"የላቁ የገንዘብ ፍሰትና የወጪ ሪፖርቶች","Recurring transactions and reminders":"ተደጋጋሚ ግብይቶችና አስታዋሾች","Expanded export and backup controls":"የተሻሻሉ የማውጣትና የምትኬ ቁጥጥሮች","Priority support":"ቅድሚያ ያለው ድጋፍ",
    "Organization profile and business workspace":"የድርጅት መገለጫና የንግድ የሥራ ቦታ","Business accounts and cash-flow reporting":"የንግድ ሂሳቦችና የገንዘብ ፍሰት ሪፖርት","Team invitations and role-based access":"የቡድን ግብዣዎችና በሚና የተመሠረተ መዳረሻ","Budget controls and approval-ready workflows":"የበጀት ቁጥጥርና ለማጽደቅ የተዘጋጁ ሂደቶች","Customer, supplier and category dimensions":"የደንበኛ፣ አቅራቢና ምድብ መለያዎች","Business statements and exports":"የንግድ መግለጫዎችና የውሂብ ማውጫዎች","Expanded IROKA business insights":"የተሻሻሉ የIROKA የንግድ ግንዛቤዎች",
    "Multi-entity organization management":"ባለብዙ አካል የድርጅት አስተዳደር","Centralized administration and policy controls":"ማዕከላዊ አስተዳደርና የፖሊሲ ቁጥጥር","Granular roles and access governance":"ዝርዝር ሚናዎችና የመዳረሻ አስተዳደር","Audit and compliance reporting":"የኦዲትና የተገዢነት ሪፖርቶች","Enterprise integration and API controls":"የድርጅት ውህደትና API ቁጥጥሮች","Priority support and managed onboarding":"ቅድሚያ ድጋፍና የተቆጣጠረ ማስጀመር",
    "Optional intelligence package separate from MYFIN core":"ከMYFIN ዋና ምርት የተለየ አማራጭ የብልህነት ጥቅል","Consent-based financial summaries and cash-flow analysis":"በፈቃድ የሚመሠረቱ የፋይናንስ ማጠቃለያዎችና የገንዘብ ፍሰት ትንተና","Budget and spending insights":"የበጀትና የወጪ ግንዛቤዎች","Transaction categorization proposals":"የግብይት ምደባ ሐሳቦች","Owner-approved recommendations":"በባለቤት የተፈቀዱ ምክረ ሐሳቦች","No autonomous ledger posting or money movement":"ያለ ፈቃድ የሒሳብ መዝገብ ማስገባት ወይም ገንዘብ ማንቀሳቀስ የለም",
    "Subscription status not connected":"የደንበኝነት ሁኔታ አልተገናኘም","The catalogue and comparison above are available offline. A server-confirmed plan, renewal date and payment state require the MYFIN API.":"የእቅዶች ዝርዝርና ንጽጽር ከመስመር ውጭ ይታያሉ። የተረጋገጠ እቅድ፣ የእድሳት ቀንና የክፍያ ሁኔታ የMYFIN API ይፈልጋሉ።","Checkout is disabled until a billing provider and verified prices are configured.":"የክፍያ አቅራቢና የተረጋገጡ ዋጋዎች እስኪዋቀሩ ድረስ ክፍያ አይነቃም።","Checkout unavailable until billing is configured.":"የክፍያ ስርዓት እስኪዋቀር ድረስ ግዢ አይገኝም።","Continue to checkout":"ወደ ክፍያ ይቀጥሉ","Cancel renewal":"እድሳት ይሰርዙ","Current subscription:":"የአሁኑ ደንበኝነት:","Status:":"ሁኔታ:","Renewal:":"እድሳት:","No budgets have been created in this workspace.":"በዚህ የሥራ ቦታ ምንም በጀት አልተፈጠረም።","No savings goals have been created in this workspace.":"በዚህ የሥራ ቦታ ምንም የቁጠባ ግብ አልተፈጠረም።","Contribution (ETB)":"መዋጮ (ETB)","Add contribution":"መዋጮ ያክሉ","No target date":"የዒላማ ቀን የለም","Unable to load subscription details.":"የደንበኝነት ዝርዝሮችን መጫን አልተቻለም።"
  });
  Object.assign(translations,{
    "Everything in Free":"ሁሉንም የነፃ እቅድ ባህሪያት","Everything in Business Pro":"ሁሉንም የBusiness Pro ባህሪያት",
    "Ethiopian":"ኢትዮጵያ","Gregorian":"ግሪጎሪያን","Add new":"አዲስ ያክሉ","Category name":"የምድብ ስም",
    "workspaces":"የሥራ ቦታዎች","accounts":"ሂሳቦች","monthly transactions":"ወርሃዊ ግብይቶች","report history months":"የሪፖርት ታሪክ ወራት","iroka requests":"የIROKA ጥያቄዎች","organization members":"የድርጅት አባላት","Unlimited":"ያልተገደበ",
    "UI preview build":"የቅድመ እይታ ግንባታ","Empty encrypted workspace":"ባዶ የተመሰጠረ የሥራ ቦታ","system setup, not sample transactions":"የስርዓት መነሻ ቅንብር እንጂ የሙከራ ግብይቶች አይደሉም","Do not enter real financial records.":"እውነተኛ የፋይናንስ መዝገቦችን አያስገቡ።"
  });
  Object.assign(translations,{
    "Owner display name":"የባለቤት ሙሉ ስም","Local unlock passphrase":"የይለፍ ቃል","Confirm passphrase":"የይለፍ ሐረጉን ያረጋግጡ","Create encrypted local vault":"የተመሰጠረ የአካባቢ ማከማቻ ይፍጠሩ","Unlock MYFIN":"MYFIN ይክፈቱ","Incorrect passphrases do not open the database. Repeated failures are temporarily throttled.":"የተሳሳተ የይለፍ ሐረግ ዳታቤዙን አይከፍትም። ተደጋጋሚ ስህተቶች ለጊዜው ይገደባሉ።",
    "Add or change photo":"ፎቶ ያክሉ ወይም ይቀይሩ","Remove photo":"ፎቶ ያስወግዱ","PNG, JPG or WebP · maximum 2 MB · stored encrypted on this device":"PNG፣ JPG ወይም WebP · ከ2 MB በታች · በዚህ መሣሪያ ተመስጥሮ ይቀመጣል","Sign in for online services":"ለመስመር ላይ አገልግሎቶች ይግቡ","Local profile saved on this device.":"የአካባቢ መገለጫው በዚህ መሣሪያ ተቀምጧል።","Choose a profile image no larger than 2 MB.":"ከ2 MB ያልበለጠ የመገለጫ ፎቶ ይምረጡ።","Only PNG, JPG and WebP images are supported.":"PNG፣ JPG እና WebP ምስሎች ብቻ ይደገፋሉ።","Your local profile photo was saved securely.":"የአካባቢ መገለጫ ፎቶዎ በደህንነት ተቀምጧል።","Profile photo removed.":"የመገለጫ ፎቶው ተወግዷል。",
    "Member invitations require an online sign-in.":"የአባል ግብዣ የመስመር ላይ መግቢያ ይፈልጋል።","Organization profile saved.":"የድርጅት መገለጫው ተቀምጧል።","Invitation sent.":"ግብዣው ተልኳል።","Unlocking encrypted finance data…":"የተመሰጠረው የፋይናንስ ውሂብ እየተከፈተ ነው…","Opening encrypted workspace…":"የተመሰጠረው የሥራ ቦታ እየተከፈተ ነው…","Reverse":"መልሶ ይመዝግቡ","This creates an immutable correction entry; the original record will remain in the ledger. Continue?":"ይህ የማይለወጥ የማስተካከያ መዝገብ ይፈጥራል፤ የመጀመሪያው መዝገብ በሒሳብ መዝገቡ ውስጥ ይቆያል። ይቀጥሉ?","Correction reversal posted. The original record remains unchanged.":"የማስተካከያ ተቃራኒ መዝገብ ተመዝግቧል። የመጀመሪያው መዝገብ አልተቀየረም።",
    "Sign in to MYFIN":"ወደ MYFIN ይግቡ","Access your encrypted finance workspace.":"ወደ የተመሰጠረው የፋይናንስ የሥራ ቦታዎ ይግቡ።","Login":"ግባ","Register":"ይመዝገቡ","Email address":"የኢሜይል አድራሻ","Password":"የይለፍ ቃል","Sign in":"ይግቡ","Forgot password?":"የይለፍ ቃል ረሱ?","Personal profile":"የግል መገለጫ","Display name":"የሚታይ ስም","Phone number":"ስልክ ቁጥር","Language preference":"የቋንቋ ምርጫ","Save personal profile":"የግል መገለጫ ያስቀምጡ","Manage your personal identity and organization access.":"የግል መለያዎንና የድርጅት መዳረሻዎን ያስተዳድሩ።","Your encrypted local finance records remain on this device. Sign in only to continue this online action.":"የተመሰጠሩ የአካባቢ የፋይናንስ መዝገቦችዎ በዚህ መሣሪያ ላይ ይቆያሉ። ይህን የመስመር ላይ ተግባር ለመቀጠል ብቻ ይግቡ።","Online services are not configured in this build.":"የመስመር ላይ አገልግሎቶች በዚህ ግንባታ አልተዋቀሩም።","The online request could not be completed.":"የመስመር ላይ ጥያቄውን ማጠናቀቅ አልተቻለም።","Enter a display name with at least two characters.":"ቢያንስ ሁለት ፊደላት ያሉትን ስም ያስገቡ።","Load the organization before saving its profile.":"የድርጅት መገለጫውን ከማስቀመጥዎ በፊት ድርጅቱን ያስገቡ።","Load the organization before inviting members.":"አባላትን ከመጋበዝዎ በፊት ድርጅቱን ያስገቡ።","Only MYFIN app transactions can be corrected here.":"እዚህ የMYFIN መተግበሪያ ግብይቶችን ብቻ ማስተካከል ይቻላል።","This transaction already has a posted correction reversal.":"ይህ ግብይት አስቀድሞ የተመዘገበ የማስተካከያ ተቃራኒ መዝገብ አለው።"
  });
  Object.assign(translations,{
    "Financial reports":"የፋይናንስ ሪፖርቶች","Income and expense comparison":"የገቢና ወጪ ንጽጽር","Transactions by category":"ግብይቶች በምድብ","Security":"ደህንነት","Profile":"መገለጫ","Subscriptions":"ደንበኝነት","About":"ስለ","Lock vault":"ማከማቻ ቆልፍ","Local unlock PIN":"የአካባቢ መክፈቻ ፒን","Set or change a 6–12 digit PIN while the vault is unlocked. Its verifier is protected by an Android Keystore HMAC key and shares the vault's throttling policy.":"ማከማቻው ክፍት ሳለ ከ6–12 አሃዝ ያለውን ፒን ያዘጋጁ ወይም ይቀይሩ። ማረጋገጫው በAndroid Keystore HMAC ቁልፍ ይጠበቃል።",    "Local PIN · 6–12 digits":"የአካባቢ ፒን · 6–12 አሃዞች","Unlock with PIN":"በፒን ይክፈቱ","Use passphrase instead":"በምትክ የይለፍ ሐረግ ይጠቀሙ","New PIN":"አዲስ ፒን","Confirm PIN":"ፒኑን ያረጋግጡ","Save local PIN":"የአካባቢ ፒን ያስቀምጡ","Enable biometric unlock":"በባዮሜትሪክ መክፈቻ ያንቁ","Disable biometric unlock":"በባዮሜትሪክ መክፈቻ ያቦዝኑ","Unlock with fingerprint":"በጣት አሻራ ይክፈቱ","Financial pulse · የፋይናንስ ሁኔታ":"የፋይናንስ ሁኔታ","Category donut":"የወጪ ምድብ ዶናት ገበታ","Income vs expense":"ገቢ ከወጪ ጋር","Monthly cash flow":"ወርሃዊ የገንዘብ ፍሰት","Spending mix · የወጪ ድርሻ":"የወጪ ድርሻ","No expense data yet.":"ገና የወጪ መረጃ የለም።","No posted activity yet.":"ገና የተመዘገበ እንቅስቃሴ የለም።","Income":"ገቢ","Expense":"ወጪ","CATEGORIES":"ምድቦች","Strong biometric authentication is not enrolled or available on this device.":"ጠንካራ ባዮሜትሪክ ማረጋገጫ በዚህ መሣሪያ ላይ አልተመዘገበም ወይም አይገኝም።"
  });
  Object.assign(translations,{
    "Settings":"ቅንብሮች","Security":"ደህንነት","Sign out":"ውጣ","Light":"ብርሃን","Dark":"ጨለማ",
    "MYFIN protects financial records with SQLCipher and Android Keystore. Account sessions are stored in a separate encrypted Keystore vault. Recovery of account credentials does not replace the local database encryption key.":"MYFIN የፋይናንስ መዝገቦችን በSQLCipher እና Android Keystore ይጠብቃል። የመለያ ክፍለ ጊዜዎች በተለየ የተመሰጠረ Keystore ውስጥ ይቀመጣሉ። የመለያ ማግኛ የአካባቢያዊ ዳታቤዝ ቁልፍን አይተካም።",
    "Set or change a 6–12 digit PIN while the vault is unlocked. Its verifier is protected by an Android Keystore HMAC key and shares the vault's throttling policy.":"ማከማቻው ክፍት ሳለ ከ6–12 አሃዝ ያለውን ፒን ያዘጋጁ ወይም ይቀይሩ። የፒን ማረጋገጫ በAndroid Keystore HMAC ቁልፍ ይጠበቃል።",
    "New PIN":"አዲስ ፒን","Confirm PIN":"ፒኑን ያረጋግጡ","Save local PIN":"የአካባቢ ፒን ያስቀምጡ",
    "Enable biometric unlock":"በባዮሜትሪክ መክፈቻ ያንቁ","Disable biometric unlock":"በባዮሜትሪክ መክፈቻ ያቦዝኑ",
    "Biometric unlock is enabled on this device.":"ባዮሜትሪክ መክፈቻ በዚህ መሣሪያ ነቅቷል።","Biometric unlock is not enabled.":"ባዮሜትሪክ መክፈቻ አልነቃም።",
    "The PIN entries do not match.":"ያስገቡት ፒን አይዛመድም።","PIN enabled. Your password remains available.":"ፒን ነቅቷል። የይለፍ ሐረጉም እንደ አማራጭ ይቆያል።",
    "Local PIN saved securely.":"የአካባቢ ፒኑ በደህንነት ተቀምጧል።","PIN could not be saved.":"ፒኑን ማስቀመጥ አልተቻለም።",
    "Biometric unlock disabled.":"ባዮሜትሪክ መክፈቻ ቦዝኗል።","Biometric unlock enabled securely.":"ባዮሜትሪክ መክፈቻ በደህንነት ነቅቷል።",
    "Strong biometric authentication is not available. Enroll a supported fingerprint in Android settings first.":"ጠንካራ ባዮሜትሪክ ማረጋገጫ አይገኝም። መጀመሪያ በAndroid ቅንብሮች ውስጥ የሚደገፍ የጣት አሻራ ያስመዝግቡ።",
    "Strong biometrics are available on this device.":"ጠንካራ ባዮሜትሪክ ማረጋገጫ በዚህ መሣሪያ ዝግጁ ነው።","Strong biometrics are not available or not enrolled.":"ጠንካራ ባዮሜትሪክ አይገኝም ወይም አልተመዘገበም።",
    "Account created.":"ሂሳቡ ተፈጥሯል።","Account deactivated.":"ሂሳቡ ቦዝኗል።","Account could not be created.":"ሂሳቡን መፍጠር አልተቻለም።","Account could not be deactivated.":"ሂሳቡን ማቦዘን አልተቻለም።",
    "Choose an active asset account.":"ንቁ የንብረት ሂሳብ ይምረጡ።","Transaction saved securely.":"ግብይቱ በደህንነት ተመዝግቧል።","Transaction could not be saved.":"ግብይቱን ማስቀመጥ አልተቻለም።",
    "Transaction was saved. The screen could not refresh; reopen it to verify.":"ግብይቱ ተቀምጧል። ማያውን ማደስ አልተቻለም፤ ለማረጋገጥ እንደገና ይክፈቱ።",
    "No posted transactions are available for this workspace.":"በዚህ የሥራ ቦታ የተመዘገቡ ግብይቶች የሉም።","No budgets have been created in this workspace.":"በዚህ የሥራ ቦታ በጀት አልተፈጠረም።","No savings goals have been created in this workspace.":"በዚህ የሥራ ቦታ የቁጠባ ግቦች አልተፈጠሩም።",
    "Subscription cancellation scheduled.":"የደንበኝነት ስረዛ ታቅዷል።","Sign-out failed.":"መውጣት አልተሳካም።","Unable to open the encrypted local finance workspace: ":"የተመሰጠረውን የአካባቢ የፋይናንስ የሥራ ቦታ መክፈት አልተቻለም፦ "
  });
  Object.assign(translations,{
    "Language":"ቋንቋ","Registration number":"የምዝገባ ቁጥር","Save organization profile":"የድርጅት መገለጫ ያስቀምጡ",
    "Close":"ዝጋ","MYFIN splash screen":"የMYFIN መክፈቻ ማያ","MYFIN logo":"የMYFIN አርማ",
    "LIVE":"ቀጥታ","double-entry ledger":"ድርብ ግቤት የሒሳብ መዝገብ",
    "Registration number (optional)":"የምዝገባ ቁጥር (አማራጭ)"
  });
  Object.assign(translations,{
    "Every new user starts with a personal account. Register a business separately after signing in.":"እያንዳንዱ አዲስ ተጠቃሚ በግል ሂሳብ ይጀምራል። ከገቡ በኋላ ንግድዎን በተለየ ሂደት ያስመዝግቡ።"
  });
  Object.assign(translations,{
    "Create your MYFIN account":"የMYFIN መለያዎን ይፍጠሩ","Recover your account":"መለያዎን መልሰው ያግኙ",
    "Verify your email":"ኢሜይልዎን ያረጋግጡ","Enter the one-time code sent to your email.":"ወደ ኢሜይልዎ የተላከውን የአንድ ጊዜ ኮድ ያስገቡ።",
    "Complete secure account recovery.":"የመለያዎን ደህንነቱ የተጠበቀ መልሶ ማግኛ ያጠናቅቁ።",
    "Access your MYFIN financial workspace.":"የMYFIN የፋይናንስ የሥራ ቦታዎን ይክፈቱ።",
    "Members":"አባላት","No members are listed.":"ምንም አባላት አልተዘረዘሩም።",
    "owner":"ባለቤት","admin":"አስተዳዳሪ","finance_manager":"የፋይናንስ አስተዳዳሪ","viewer":"ተመልካች"
  });
  Object.assign(translations,{
    "Register a business":"ንግድ ይመዝግቡ","No business is registered on this device yet.":"በዚህ መሣሪያ ላይ ገና ንግድ አልተመዘገበም።",
    "Register a business to add a business workspace.":"የንግድ የሥራ ቦታ ለመጨመር ንግድዎን ይመዝግቡ።",
    "Business registration is available after local owner setup.":"የንግድ ምዝገባ የአካባቢ ባለቤት ማዋቀር ከተጠናቀቀ በኋላ ይገኛል።",
    "Business registration was not found for this owner.":"የንግድ ምዝገባው ለዚህ ባለቤት አልተገኘም።",
    "This business workspace is suspended.":"ይህ የንግድ የሥራ ቦታ ታግዷል።",
    "Enter the business-specific password to resume registration.":"ምዝገባውን ለመቀጠል የንግድ ልዩ የይለፍ ቃል ያስገቡ።",
    "This business requires its business-specific password.":"ይህ ንግድ የራሱን የይለፍ ቃል ይፈልጋል።",
    "This business workspace is not active for the current owner.":"ይህ የንግድ የሥራ ቦታ ለአሁኑ ባለቤት ንቁ አይደለም።",
    "Business vault setup is incomplete but its registration record was preserved. Retry setup; no existing finance data was deleted. ":"የንግድ ማከማቻ ማዋቀር አልተጠናቀቀም፤ የምዝገባ መዝገቡ ተጠብቋል። እንደገና ይሞክሩ፤ ያለ የፋይናንስ ውሂብ አልተሰረዘም። ",
    "Business workspace registered and encrypted.":"የንግድ የሥራ ቦታ ተመዝግቦ ተመስጥሯል።",
    "Legal business name":"ሕጋዊ የንግድ ስም","Display name":"መጠሪያ ስም",
    "Registration number (optional)":"የምዝገባ ቁጥር (አማራጭ)","Base currency":"መሠረታዊ ገንዘብ",
    "Business password (10–128 characters)":"የንግድ የይለፍ ቃል (10–128 ቁምፊ)",
    "Confirm business password":"የንግድ የይለፍ ቃል ያረጋግጡ",
    "Use my personal MYFIN password":"የግል MYFIN የይለፍ ቃሌን ተጠቀም",
    "Use a separate business password":"የተለየ የንግድ የይለፍ ቃል ተጠቀም",
    "Register business and create encrypted workspace":"ንግድ ይመዝግቡ እና የተመሰጠረ የሥራ ቦታ ይፍጠሩ",
    "Business registration failed.":"የንግድ ምዝገባ አልተሳካም።"
  });
  Object.assign(translations,{
    "Owner display name":"የባለቤት ሙሉ ስም",
    "Local unlock passphrase":"የይለፍ ቃል",
    "Confirm passphrase":"የይለፍ ሐረጉን ያረጋግጡ",
    "This passphrase is stored only as a salted verifier. It is not your online account password and cannot be reset by a server.":"ይህ የይለፍ ሐረግ በጨው የተጨመረ የማረጋገጫ መረጃ ብቻ ሆኖ ይቀመጣል። የመስመር ላይ መለያ የይለፍ ቃልዎ አይደለም፤ በሰርቨርም መቀየር አይቻልም።",
    "Create encrypted local vault":"የተመሰጠረ የአካባቢ ማከማቻ ይፍጠሩ",
    "Incorrect passphrases do not open the database. Repeated failures are temporarily throttled.":"የተሳሳተ የይለፍ ሐረግ ዳታቤዙን አይከፍትም። ተደጋጋሚ ስህተቶች ለጊዜው ይገደባሉ።",
    "Local PIN · 6–12 digits":"የአካባቢ ፒን · 6–12 አሃዞች",
    "Unlock with PIN":"በፒን ይክፈቱ",
    "Use passphrase instead":"በምትክ የይለፍ ሐረግ ይጠቀሙ",
    "Unlock with fingerprint":"በጣት አሻራ ይክፈቱ",
    "Create secure account":"ደህንነቱ የተጠበቀ መለያ ይፍጠሩ",
    "Verification challenge":"የማረጋገጫ ጥያቄ መለያ",
    "Email verification code":"የኢሜይል ማረጋገጫ ኮድ",
    "We will send a time-limited recovery code if the account and delivery channel can be verified. This response will not reveal whether an account exists.":"መለያውና የመላኪያ መንገዱ ከተረጋገጡ ጊዜያዊ የመልሶ ማግኛ ኮድ እንልካለን። ይህ ምላሽ መለያው መኖሩን አያሳውቅም።",
    "Account email":"የመለያ ኢሜይል",
    "Request recovery code":"የመልሶ ማግኛ ኮድ ይጠይቁ",
    "Challenge ID":"የጥያቄ መለያ",
    "One-time code":"አንድ ጊዜ የሚሰራ ኮድ",
    "New password":"አዲስ የይለፍ ቃል",
    "Reset password":"የይለፍ ቃል ይቀይሩ",
    "Account sessions are encrypted with the Android Keystore.":"የመለያ ክፍለ ጊዜዎች በAndroid Keystore ይመሰጠራሉ።",
    "Lock vault":"ማከማቻውን ቆልፍ",
    "Net worth · ETB":"ጠቅላላ ሀብት · ETB",
    "Financial pulse · የፋይናንስ ሁኔታ":"የፋይናንስ ሁኔታ",
    "LIVE":"ቀጥታ",
    "Create budgets and savings targets, then track actual progress from posted ledger transactions.":"በጀትና የቁጠባ ግቦችን ይፍጠሩ፤ ከተመዘገቡ የሒሳብ ግብይቶች ጋር እውነተኛ እድገትን ይከታተሉ።",
    "Total income":"ጠቅላላ ገቢ",
    "Total expenses":"ጠቅላላ ወጪ",
    "Net cash movement":"የተጣራ የገንዘብ እንቅስቃሴ",
    "Posted transactions":"የተመዘገቡ ግብይቶች",
    "Income and expense comparison":"የገቢና ወጪ ንጽጽር",
    "Transactions by category":"ግብይቶች በምድብ",
    "Category donut":"የምድብ ዶናት ገበታ",
    "Income vs expense":"ገቢ ከወጪ ጋር",
    "Monthly cash flow":"ወርሃዊ የገንዘብ ፍሰት",
    "Configure your MYFIN workspace and security preferences.":"የMYFIN የሥራ ቦታዎንና የደህንነት ምርጫዎን ያዋቅሩ።",
    "MYFIN protects financial records with SQLCipher and Android Keystore. Account sessions are stored in a separate encrypted Keystore vault. Recovery of account credentials does not replace the local database encryption key.":"MYFIN የፋይናንስ መዝገቦችን በSQLCipher እና Android Keystore ይጠብቃል። የመለያ ክፍለ ጊዜዎች በተለየ የተመሰጠረ Keystore ውስጥ ይቀመጣሉ። የመለያ ማግኛ የአካባቢ ዳታቤዝ ቁልፍን አይተካም።",
    "Manage your personal identity and organization access.":"የግል መለያዎንና የድርጅት መዳረሻዎን ያስተዳድሩ።",
    "Personal profile":"የግል መገለጫ",
    "PNG, JPG or WebP · maximum 2 MB · stored encrypted on this device":"PNG፣ JPG ወይም WebP · ከ2 MB በታች · በዚህ መሣሪያ ተመስጥሮ ይቀመጣል",
    "Sign in for online services":"ለመስመር ላይ አገልግሎቶች ይግቡ",
    "Organization ID":"የድርጅት መለያ",
    "Refresh organization":"የድርጅት መረጃን ያድሱ",
    "Organization members":"የድርጅት አባላት",
    "Invite a member":"አባል ይጋብዙ",
    "Member email":"የአባሉ ኢሜይል",
    "Finance manager":"የፋይናንስ አስተዳዳሪ",
    "Viewer":"ተመልካች",
    "Administrator":"አስተዳዳሪ",
    "Send invitation":"ግብዣ ይላኩ",
    "Settings and configuration":"ቅንብሮችና ውቅር",
    "Compare subscription features, current entitlements and account limits.":"የደንበኝነት ባህሪያትን፣ የአሁኑን መብቶችና የመለያ ገደቦችን ያነጻጽሩ።",
    "Loading current subscription…":"የአሁኑ ደንበኝነት እየተጫነ ነው…",
    "Available subscription modes":"ያሉ የደንበኝነት አይነቶች",
    "Personal · Business · Enterprise":"የግል · ንግድ · ትልቅ ድርጅት",
    "MYFIN is an Ethiopia-first financial management platform for individuals, businesses and organizations.":"MYFIN ለግለሰቦች፣ ለንግዶችና ለድርጅቶች የተዘጋጀ ኢትዮጵያን ቅድሚያ የሚሰጥ የፋይናንስ መድረክ ነው።",
    "It combines encrypted on-device financial records, double-entry accounting, budgeting, savings goals, financial reports and governed organization access.":"በመሣሪያው ላይ የተመሰጠሩ መዝገቦችን፣ ድርብ ግቤት ሒሳብ አያያዝን፣ በጀትን፣ የቁጠባ ግቦችን፣ ሪፖርቶችንና የተቆጣጠረ የድርጅት መዳረሻን ያጣምራል።",
    "Product":"ምርት",
    "Application package":"የመተግበሪያ ጥቅል",
    "Data protection":"የውሂብ ጥበቃ",
    "Privacy and security":"ግላዊነትና ደህንነት",
    "Financial records are encrypted on the Android device. Account identity and organization access are verified by the MYFIN API. Account password recovery does not replace the encrypted local database key.":"የፋይናንስ መዝገቦች በAndroid መሣሪያ ላይ ይመሰጠራሉ። የመለያ ማንነትና የድርጅት መዳረሻ በMYFIN API ይረጋገጣሉ። የይለፍ ቃል ማግኛ የአካባቢያዊ የተመሰጠረ ዳታቤዝ ቁልፍን አይተካም።",
    "Back to profile":"ወደ መገለጫ ተመለስ"
  });
  Object.assign(translations,{
    "MYFIN — የገንዘብ አስተዳደር":"MYFIN — የገንዘብ አስተዳደር",
    "UI preview build · Empty encrypted workspace. The listed chart-of-accounts entries are system setup, not sample transactions. Do not enter real financial records. · የቅድመ እይታ ግንባታ ነው፤ የሒሳብ መዝገቦቹ መነሻ የሂሳብ መዋቅር ናቸው።":"የቅድመ እይታ ስሪት ነው። የታዩት የሂሳብ መዋቅሮች የስርዓት መነሻ ቅንብሮች ናቸው እንጂ የሙከራ ግብይቶች አይደሉም። እውነተኛ የፋይናንስ መዝገቦችን አያስገቡ።",
    "Financial pulse · የፋይናንስ ሁኔታ":"የፋይናንስ ሁኔታ",
    "Spending mix · የወጪ ድርሻ":"የወጪ ድርሻ",
    "ቋንቋ · Language":"ቋንቋ",
    "የቀን አቆጣጠር · Calendar":"የቀን አቆጣጠር",
    "የኢትዮጵያ · Ethiopian":"ኢትዮጵያዊ",
    "ገጽታ · Appearance":"ገጽታ",
    "Light · ብርሃን":"ብርሃን",
    "Dark · ጨለማ":"ጨለማ",
    "ETB · ብር":"ብር (ETB)",
    "የንግድ መለያ ይመዝግቡ · Register a business":"የንግድ መለያ ይመዝግቡ",
    "ሕጋዊ የንግድ ስም · Legal business name":"ሕጋዊ የንግድ ስም",
    "የንግድ መጠሪያ ስም · Display name":"የንግድ መጠሪያ ስም",
    "የምዝገባ ቁጥር · Registration number (optional)":"የምዝገባ ቁጥር (አማራጭ)",
    "መሠረታዊ ገንዘብ · Base currency":"መሠረታዊ ገንዘብ",
    "የንግድ መክፈቻ ዘዴ · Business unlock method":"የንግድ መክፈቻ ዘዴ",
    "የተመዘገቡ ንግዶች · Registered businesses":"የተመዘገቡ ንግዶች",
    "የግብይት ቀን · Date":"የግብይት ቀን",
    "ምድብ · Category":"ምድብ",
    "＋ አዲስ ምድብ ጨምር / Add new":"＋ አዲስ ምድብ ጨምር",
    "ግብይቱ በSQLCipher የተመሰጠረ ዳታቤዝ ውስጥ በdouble-entry ledger ይመዘገባል።":"ግብይቱ በSQLCipher የተመሰጠረ ዳታቤዝ ውስጥ በድርብ ግቤት የሒሳብ መዝገብ ይመዘገባል።",
    "የንግድ የይለፍ ቃል · Business password":"የንግድ የይለፍ ቃል",
    "የምድብ ስም · Category name":"የምድብ ስም",
    "Plan comparison · የእቅድ ንጽጽር":"የእቅድ ንጽጽር"
  });
  Object.assign(translations,{
    "የንግድ ሂሳቦች ከግል መለያዎ ተለይተው በተለየ SQLCipher ዳታቤዝ ይቀመጣሉ።":"የንግድ ሂሳቦች ከግል መለያዎ ተለይተው በተለየ የተመሰጠረ ዳታቤዝ ይቀመጣሉ።",
    "መጠን (ETB)":"መጠን (ETB)",
    "ኢትዮጵያ · Ethiopian":"ኢትዮጵያ"
  });
  Object.assign(translations,{
    "Active":"ንቁ","Setup pending":"ማዋቀር በመጠባበቅ ላይ",
    "Personal password":"የግል የይለፍ ቃል","Business password":"የንግድ የይለፍ ቃል",
    "Resume setup":"ማዋቀሩን ይቀጥሉ",
    "Business password to retry setup":"ማዋቀሩን ለመቀጠል የንግድ የይለፍ ቃል",
    "Business setup completed.":"የንግድ ማዋቀር ተጠናቋል።",
    "Business setup could not be resumed.":"የንግድ ማዋቀሩን መቀጠል አልተቻለም።",
    "Business registration is not ready.":"የንግድ ምዝገባው ገና ዝግጁ አይደለም።",
    "The business passwords do not match.":"የንግድ የይለፍ ቃሎቹ አይዛመዱም።",
    "Select a registered business workspace first.":"መጀመሪያ የተመዘገበ የንግድ የሥራ ቦታ ይምረጡ።",
    "The selected business workspace is no longer available.":"የተመረጠው የንግድ የሥራ ቦታ አሁን አይገኝም።",
    "Use a business-specific password between 10 and 128 characters.":"ከ10 እስከ 128 ቁምፊዎች ያሉትን የንግድ ልዩ የይለፍ ቃል ይጠቀሙ።",
    "Choose a valid business password mode.":"ትክክለኛ የንግድ መክፈቻ ዘዴ ይምረጡ።",
    "This business uses the personal MYFIN password.":"ይህ ንግድ የግል MYFIN የይለፍ ቃልን ይጠቀማል።",
    "Business password policy does not match the local registry. Data was not changed.":"የንግድ የይለፍ ቃል ፖሊሲው ከአካባቢያዊ መዝገቡ ጋር አይዛመድም። ውሂቡ አልተቀየረም።",
    "Business finance ledger is missing its registered entity. The database was not reinitialized.":"የንግድ የሒሳብ መዝገብ የተመዘገበው አካል የለውም። ዳታቤዙ እንደገና አልተጀመረም።"
  });
  Object.assign(translations,{
    "Incorrect business password.":"የንግድ የይለፍ ቃሉ ትክክል አይደለም።",
    "Business unlock is temporarily unavailable. Wait and try again.":"የንግድ መክፈቻ ለጊዜው አይገኝም። ቆይተው እንደገና ይሞክሩ።",
    "Enter the business password.":"የንግድ የይለፍ ቃሉን ያስገቡ።",
    "Use a business password between 10 and 128 characters.":"ከ10 እስከ 128 ቁምፊዎች ያሉትን የንግድ የይለፍ ቃል ይጠቀሙ።",
    "A local owner identity is required to register a business.":"ንግድ ለመመዝገብ የአካባቢ ባለቤት መለያ ያስፈልጋል።",
    "Invalid business database identifier.":"ትክክለኛ ያልሆነ የንግድ ዳታቤዝ መለያ ነው።",
    "Business registration is incomplete.":"የንግድ ምዝገባው አልተጠናቀቀም።"
  });
  Object.assign(translations, {
    "Income and expense bar chart": "የገቢና ወጪ አሞሌ ገበታ",
    "Expense category donut chart": "የወጪ ምድቦች ዶናት ገበታ",
    "Income and expense pie chart": "የገቢና ወጪ ክብ ገበታ",
    "Six month cash flow trend": "የስድስት ወር የገንዘብ ፍሰት አዝማሚያ",
    "No expense data yet.": "እስካሁን የወጪ መረጃ የለም።",
    "No posted activity yet.": "እስካሁን የተመዘገበ እንቅስቃሴ የለም።",
    "No posted transactions are available for this workspace.": "በዚህ የሥራ ቦታ ውስጥ የተመዘገቡ ግብይቶች የሉም።",
    "No budgets have been created in this workspace.": "በዚህ የሥራ ቦታ ምንም በጀት አልተፈጠረም።",
    "No savings goals have been created in this workspace.": "በዚህ የሥራ ቦታ ምንም የቁጠባ ግብ አልተፈጠረም።",
    "Contribution (ETB)": "የቁጠባ መዋጮ (ETB)",
    "Add contribution": "መዋጮ ጨምር",
    "saved of": "ከዒላማው የተቆጠበ",
    "% used": "% ተጠቅሟል",
    "No members are listed.": "ምንም አባላት አልተዘረዘሩም።",
    "Members": "አባላት",
    "Subscription status not connected": "የደንበኝነት ሁኔታ አልተገናኘም",
    "The catalogue and comparison above are available offline. A server-confirmed plan, renewal date and payment state require the MYFIN API.": "ከላይ ያለው የእቅድ ዝርዝርና ንጽጽር ከመስመር ውጭ ይገኛሉ። በአገልጋይ የተረጋገጠ እቅድ፣ የእድሳት ቀንና የክፍያ ሁኔታ የMYFIN API ያስፈልጋቸዋል።",
    "Current subscription:": "የአሁኑ ደንበኝነት፦",
    "Status:": "ሁኔታ፦",
    "Renewal:": "እድሳት፦",
    "Not scheduled": "አልተያዘም",
    "Enabled": "ነቅቷል",
    "Disabled": "ቦዝኗል",
    "Unlimited": "ያልተገደበ",
    "Cancel renewal": "እድሳትን ሰርዝ",
    "Checkout is disabled until a billing provider and verified prices are configured.": "የክፍያ አቅራቢና የተረጋገጡ ዋጋዎች እስኪዋቀሩ ድረስ ክፍያ መፈጸም ተዘግቷል።",
    "Subscription prices, checkout and payment status are not fabricated. They will become available only after verified billing configuration.": "የደንበኝነት ዋጋ፣ ክፍያ መፈጸሚያና የክፍያ ሁኔታ ያለ ማረጋገጫ አይታዩም። የክፍያ ውቅር ከተረጋገጠ በኋላ ብቻ ይገኛሉ።",
    "Checkout unavailable until billing is configured.": "የክፍያ ስርዓቱ እስኪዋቀር ድረስ ክፍያ መፈጸም አይቻልም።",
    "Continue to checkout": "ወደ ክፍያ ይቀጥሉ",
    "Transaction saved securely.": "ግብይቱ በደህንነት ተቀምጧል።",
    "Transaction was saved. The screen could not refresh; reopen it to verify.": "ግብይቱ ተቀምጧል። ማያው ማደስ አልቻለም፤ ለማረጋገጥ እንደገና ይክፈቱት።",
    "Transaction could not be saved.": "ግብይቱን ማስቀመጥ አልተቻለም።",
    "Correction reversal posted. The original record remains unchanged.": "የማስተካከያ ተቃራኒ ግቤት ተመዝግቧል። የመጀመሪያው መዝገብ አልተቀየረም።",
    "The correction could not be posted.": "ማስተካከያውን መመዝገብ አልተቻለም።",
    "Account is already inactive or outside this workspace.": "ሂሳቡ አስቀድሞ ንቁ አይደለም ወይም ከዚህ የሥራ ቦታ ውጭ ነው።",
    "Account deactivated.": "ሂሳቡ ንቁነቱ ተሰርዟል።",
    "Workspace could not be opened.": "የሥራ ቦታውን መክፈት አልተቻለም።",
    "Business registration is available after local owner setup.": "የንግድ ምዝገባ የአካባቢ ባለቤት ማዋቀር ከተጠናቀቀ በኋላ ይገኛል።",
    "Business workspace registered and encrypted.": "የንግድ የሥራ ቦታ ተመዝግቦ ተመስጥሯል።",
    "Business registration failed.": "የንግድ ምዝገባው አልተሳካም።",
    "Encrypted storage is not ready.": "የተመሰጠረ ማከማቻው ገና ዝግጁ አይደለም።",
    "Account created.": "ሂሳቡ ተፈጥሯል።",
    "Account could not be created.": "ሂሳቡን መፍጠር አልተቻለም።",
    "Budget saved.": "በጀቱ ተቀምጧል።",
    "Budget could not be saved.": "በጀቱን ማስቀመጥ አልተቻለም።",
    "Savings goal created.": "የቁጠባ ግቡ ተፈጥሯል።",
    "Savings goal could not be created.": "የቁጠባ ግቡን መፍጠር አልተቻለም።",
    "Savings contribution recorded.": "የቁጠባ መዋጮው ተመዝግቧል።",
    "Contribution could not be recorded.": "መዋጮውን መመዝገብ አልተቻለም።",
    "Enter a display name with at least two characters.": "ቢያንስ ሁለት ቁምፊዎች ያሉትን የሚታይ ስም ያስገቡ።",
    "Local profile saved on this device.": "የአካባቢያዊ መገለጫው በዚህ መሣሪያ ተቀምጧል።",
    "Profile saved.": "መገለጫው ተቀምጧል።",
    "Profile could not be saved.": "መገለጫውን ማስቀመጥ አልተቻለም።",
    "Choose a profile image no larger than 2 MB.": "ከ2 MB ያልበለጠ የመገለጫ ምስል ይምረጡ።",
    "Only PNG, JPG and WebP are supported.": "PNG፣ JPG እና WebP ቅርጸቶች ብቻ ይደገፋሉ።",
    "The selected profile image could not be read.": "የተመረጠውን የመገለጫ ምስል ማንበብ አልተቻለም።",
    "Invalid image data.": "የምስሉ ውሂብ ትክክል አይደለም።",
    "Your local profile photo was saved securely.": "የአካባቢያዊ መገለጫ ፎቶዎ በደህንነት ተቀምጧል።",
    "Profile photo could not be saved.": "የመገለጫ ፎቶውን ማስቀመጥ አልተቻለም።",
    "Profile photo removed.": "የመገለጫ ፎቶው ተወግዷል።",
    "Profile photo could not be removed.": "የመገለጫ ፎቶውን ማስወገድ አልተቻለም።",
    "Enter an organization ID.": "የድርጅት መለያ ያስገቡ።",
    "Load the organization before saving its profile.": "መገለጫውን ከማስቀመጥዎ በፊት የድርጅቱን መረጃ ያምጡ።",
    "Organization profile saved.": "የድርጅቱ መገለጫ ተቀምጧል።",
    "Load the organization before inviting members.": "አባላትን ከመጋበዝዎ በፊት የድርጅቱን መረጃ ያምጡ።",
    "Invitation sent.": "ግብዣው ተልኳል።",
    "Subscription cancellation scheduled.": "የደንበኝነት ስረዛው ታቅዷል።",
    "Sign-out failed.": "ከመለያው መውጣት አልተሳካም።",
    "The PIN entries do not match.": "የPIN ቁጥሮቹ አይዛመዱም።",
    "Local PIN saved securely.": "የአካባቢ PIN በደህንነት ተቀምጧል።",
    "PIN could not be saved.": "PIN ማስቀመጥ አልተቻለም።",
    "Unlocking…": "በመክፈት ላይ…",
    "Unlocking encrypted finance data…": "የተመሰጠረውን የፋይናንስ ውሂብ በመክፈት ላይ…",
    "Opening encrypted workspace…": "የተመሰጠረውን የሥራ ቦታ በመክፈት ላይ…",
    "Unable to unlock MYFIN.": "MYFIN መክፈት አልተቻለም።",
    "Email verification failed.": "የኢሜይል ማረጋገጫው አልተሳካም።",
    "Registration failed.": "ምዝገባው አልተሳካም።",
    "Recovery request failed.": "የመልሶ ማግኛ ጥያቄው አልተሳካም።",
    "Password reset completed. Sign in with your new password. Your encrypted local database key is unchanged.": "የይለፍ ቃሉ ተቀይሯል። በአዲሱ የይለፍ ቃል ይግቡ። የአካባቢው የተመሰጠረ ዳታቤዝ ቁልፍ አልተቀየረም።",
    "Account recovery failed.": "የመለያ መልሶ ማግኛው አልተሳካም።",
    "Local owner enrollment failed.": "የአካባቢ ባለቤት ምዝገባው አልተሳካም።",
    "Unable to unlock MYFIN with PIN.": "MYFIN በPIN መክፈት አልተቻለም።",
    "Biometric unlock failed. Use your PIN or password.": "በባዮሜትሪክ መክፈት አልተሳካም። PIN ወይም የይለፍ ሐረግዎን ይጠቀሙ።",
    "Biometric settings could not be changed.": "የባዮሜትሪክ ቅንብሮችን መቀየር አልተቻለም።",
    "Strong biometric authentication is not available. Enroll a supported fingerprint in Android settings first.": "ጠንካራ ባዮሜትሪክ ማረጋገጫ አይገኝም። መጀመሪያ በAndroid ቅንብሮች የሚደገፍ የጣት አሻራ ያስመዝግቡ።",
    "MYFIN authentication requires the native Android application.": "የMYFIN ማረጋገጫ ተወላጅ የAndroid መተግበሪያን ይፈልጋል።",
    "MYFIN secure API endpoint is not configured in this build. Sign-in and registration are disabled until the production API is configured.": "በዚህ ስሪት የMYFIN ደህንነቱ የተጠበቀ API አድራሻ አልተዋቀረም። የምርት API እስኪዋቀር ድረስ መግባትና መመዝገብ ተዘግቷል።",
    "Unable to verify the saved MYFIN session.": "የተቀመጠውን የMYFIN ክፍለ ጊዜ ማረጋገጥ አልተቻለም።",
    "The local-first Android build requires the native Android platform.": "የአካባቢ-ቅድሚያ Android ስሪት ተወላጅ የAndroid መድረክን ይፈልጋል።",
    "The native owner vault did not confirm an unlocked session.": "ተወላጅ የባለቤት ማከማቻው የተከፈተ ክፍለ ጊዜ አላረጋገጠም።",
    "The encrypted local finance workspace did not reach the ready state.": "የተመሰጠረው የአካባቢ የፋይናንስ የሥራ ቦታ ዝግጁ ሁኔታ ላይ አልደረሰም።",
    "Unlock MYFIN before opening the encrypted finance database.": "የተመሰጠረውን የፋይናንስ ዳታቤዝ ከመክፈትዎ በፊት MYFIN ይክፈቱ።",
    "Encrypted settings storage is not ready.": "የተመሰጠረው የቅንብሮች ማከማቻ ገና ዝግጁ አይደለም።",
    "Enter a valid Ethiopian date as YYYY-MM-DD.": "ትክክለኛ የኢትዮጵያ ቀንን በYYYY-MM-DD ቅርጸት ያስገቡ።",
    "Enter a valid Gregorian date.": "ትክክለኛ የግሪጎሪያን ቀን ያስገቡ።",
    "Choose an active asset account.": "ንቁ የንብረት ሂሳብ ይምረጡ።",
    "Your finance data stays on this device. Enter your local password to continue.": "የፋይናንስ ውሂብዎ በዚህ መሣሪያ ላይ ይቆያል። ለመቀጠል የይለፍ ቃልዎን ያስገቡ።",
    "Create the owner vault. Your passphrase protects access to the encrypted local finance database.": "የባለቤት ማከማቻውን ይፍጠሩ። የይለፍ ሐረግዎ የተመሰጠረውን የአካባቢ የፋይናንስ ዳታቤዝ ይጠብቃል።",
    "Locked · Encrypted local vault": "ተቆልፏል · የተመሰጠረ የአካባቢ ማከማቻ"
  });
  Object.assign(translations,{
    "First name": "የመጀመሪያ ስም","Father name":"የአባት ስም","Last name":"የአያት ስም","Email · ኢሜይል":"ኢሜይል","Phone number · ስልክ ቁጥር":"ስልክ ቁጥር","Sex · ፆታ":"ፆታ","Birth date calendar":"የልደት ቀን አቆጣጠር","Year · ዓመት":"ዓመት","Month · ወር":"ወር","Day · ቀን":"ቀን","Password · የይለፍ ቃል":"የይለፍ ቃል","Confirm password · የይለፍ ቃል ያረጋግጡ":"የይለፍ ቃል ያረጋግጡ","Welcome to MYFIN":"እንኳን ወደ MYFIN በደህና መጡ","Manage personal and business workspaces separately.":"የግልና የንግድ የሥራ ቦታዎችን በተለያየ መንገድ ያስተዳድሩ።","Your financial database is encrypted on this device.":"የፋይናንስ ዳታቤዝዎ በዚህ መሣሪያ ላይ ተመስጥሯል።","Track daily to annual performance and long-term goals.":"ከዕለታዊ እስከ ዓመታዊ አፈጻጸምና የረጅም ጊዜ ግቦችን ይከታተሉ።","Export encrypted backups and restore them with your recovery key.":"የተመሰጠሩ ቅጂዎችን ያውጡ እና በመመለሻ ቁልፍዎ ይመልሱ።","Continue to registration · ወደ ምዝገባ ይቀጥሉ":"ወደ ምዝገባ ይቀጥሉ","Skip tutorial · ትምህርቱን ዝለል":"ትምህርቱን ዝለል","Daily":"በየቀኑ","Weekly":"በየሳምንቱ","Monthly":"በየወሩ","Quarterly":"በየሩብ ዓመቱ","Annual":"በየዓመቱ","Reporting period":"የሪፖርት ጊዜ","Five-year strategic plan · የአምስት ዓመት ስትራቴጂክ ዕቅድ":"የአምስት ዓመት ስትራቴጂክ ዕቅድ","Save five-year plan":"የአምስት ዓመት ዕቅድ ያስቀምጡ","Record daily practice":"የዕለት ተዕለት ልምምድ ይመዝግቡ","Profile & app management":"መገለጫና የመተግበሪያ አስተዳደር","Connected applications · የተገናኙ መተግበሪያዎች":"የተገናኙ መተግበሪያዎች","Lock MYFIN":"MYFIN ቆልፍ",
  });
  Object.assign(translations,{
    "WELCOME TO MYFIN":"እንኳን ወደ MYFIN በደህና መጡ","እንኳን ወደ MYFIN በደህና መጡ":"Welcome to MYFIN",
    "Choose your language · ቋንቋ ይምረጡ":"ቋንቋ ይምረጡ","First name · የመጀመሪያ ስም":"የመጀመሪያ ስም","Father name · የአባት ስም":"የአባት ስም","Last name · የአያት ስም":"የአያት ስም",
    "Choose · ይምረጡ":"ይምረጡ","Female · ሴት":"ሴት","Male · ወንድ":"ወንድ","Other · ሌላ":"ሌላ","Prefer not to say · መግለጽ አልፈልግም":"መግለጽ አልፈልግም",
    "This local password protects your encrypted MYFIN database. It is not sent to a server and cannot be recovered by MYFIN.":"ይህ የይለፍ ቃል የተመሰጠረውን MYFIN ዳታቤዝ ይጠብቃል። ወደ ሰርቨር አይላክም፤ MYFIN ሊያገግመውም አይችልም።",
    "Daily · በየቀኑ":"በየቀኑ","Weekly · በየሳምንቱ":"በየሳምንቱ","Monthly · በየወሩ":"በየወሩ","Quarterly · በየሩብ ዓመቱ":"በየሩብ ዓመቱ","Annual · በየዓመቱ":"በየዓመቱ",
    "Calendar":"የቀን አቆጣጠር","Current Ethiopian month":"የአሁኑ የኢትዮጵያ ወር","Plan title":"የዕቅድ ርዕስ","Start date · G.C.":"የመጀመሪያ ቀን · ግ.አ.","End date · G.C.":"የመጨረሻ ቀን · ግ.አ.",
    "First measurable objective":"የመጀመሪያ መለኪያ ያለው ግብ","Baseline":"መነሻ መጠን","Five-year target":"የአምስት ዓመት ዒላማ","Current measured result":"የአሁኑ የተለካ ውጤት","Update strategic progress":"የስትራቴጂ እድገትን አዘምን",
    "Daily practice review · የዕለት ተዕለት ልምምድ":"የዕለት ተዕለት ልምምድ ግምገማ","Planned practices":"የታቀዱ ልምምዶች","Completed today":"ዛሬ የተጠናቀቁ",
    "Sex":"ፆታ","Female":"ሴት","Male":"ወንድ","Other":"ሌላ","Prefer not to say":"መግለጽ አልፈልግም","Birth year":"የትውልድ ዓመት","Birth month":"የትውልድ ወር","Birth day":"የትውልድ ቀን",
    "Connect only trusted applications and grant the minimum required access.":"የታመኑ መተግበሪያዎችን ብቻ ያገናኙ፤ አስፈላጊውን ዝቅተኛ ፈቃድ ይስጡ።",
    "Encrypted backup and restore":"የተመሰጠረ ቅጂ ማውጣትና መመለስ","Portable backup and restore require your personal decryption key. A wrong key must never create an accessible database.":"ተንቀሳቃሽ ቅጂ ለማውጣትና ለመመለስ የግል መፍቻ ቁልፍዎ ያስፈልጋል። የተሳሳተ ቁልፍ ዳታቤዝን መክፈት የለበትም።",
    "Encrypted backup UI integration is being prepared; the existing cryptographic service remains the foundation.":"የተመሰጠረ ቅጂ የመጠቀሚያ ማያ ገጽ እየተዘጋጀ ነው፤ ነባሩ የምስጠራ አገልግሎት መሠረቱ ሆኖ ይቆያል።",
    "Your finance data stays on this device. Enter your local password to continue.":"የፋይናንስ ውሂብዎ በዚህ መሣሪያ ላይ ይቆያል። ለመቀጠል የይለፍ ቃልዎን ያስገቡ።",
    "Create the owner vault. Your password protects access to the encrypted local finance database.":"የባለቤት ማከማቻውን ይፍጠሩ። የይለፍ ቃልዎ የተመሰጠረውን የአካባቢ የፋይናንስ ዳታቤዝ ይጠብቃል።"
  });
  Object.assign(translations,{
    "Use password instead":"በምትኩ የይለፍ ቃል ይጠቀሙ",
    "01 · Personal and business finance":"01 · የግል እና የንግድ ፋይናንስ",
    "02 · Security":"02 · ደህንነት",
    "03 · Reports and planning":"03 · ሪፖርት እና ዕቅድ",
    "04 · Your data":"04 · የእርስዎ ውሂብ"
  });
  Object.assign(translations,{"Use password instead":"በምትኩ የይለፍ ቃል ይጠቀሙ"});
  Object.assign(translations,{
    "Restore an encrypted backup (optional)":"የተመሰጠረ ቅጂ መመለስ (አማራጭ)",
    "Choose a backup before opening this new workspace. Existing databases are never overwritten.":"ይህን አዲስ የሥራ ቦታ ከመክፈትዎ በፊት ቅጂ ይምረጡ። ነባር ዳታቤዞች በፍጹም አይተኩም።",
    "Encrypted MYFIN backup file":"የተመሰጠረ MYFIN ቅጂ ፋይል",
    "Backup decryption key (12+ characters)":"የቅጂ መፍቻ ቁልፍ (12+ ቁምፊዎች)",
    "Backup decryption key":"የቅጂ መፍቻ ቁልፍ",
    "No backup selected.":"ምንም ቅጂ አልተመረጠም።",
    "Use this only when the personal workspace has not yet been created on this installation.":"ይህን የሚጠቀሙት በዚህ ጭነት ውስጥ የግል የሥራ ቦታ ገና ካልተፈጠረ ብቻ ነው።",
    "Confirm backup decryption key":"የቅጂ መፍቻ ቁልፉን ያረጋግጡ",
    "Export encrypted personal database":"የተመሰጠረ የግል ዳታቤዝ ያውጡ",
    "Export the encrypted personal ledger using a separate backup key. Restore is offered during first setup only and never overwrites an existing database.":"የተመሰጠረውን የግል መዝገብ በተለየ የቅጂ ቁልፍ ያውጡ። መመለስ በመጀመሪያ ማዋቀር ጊዜ ብቻ ይቀርባል፤ ነባር ዳታቤዝን አይተካም።",
    "Backup keys are never stored by MYFIN. Keep your key separately; it is required for restore.":"MYFIN የቅጂ ቁልፎችን አያስቀምጥም። ቁልፍዎን በተለየ ቦታ ያስቀምጡ፤ ለመመለስ ያስፈልጋል።"
  });
  Object.assign(translations,{"Selected MYFIN backup file has an invalid size.":"የተመረጠው የMYFIN ቅጂ ፋይል መጠን ትክክል አይደለም።","Enter the backup decryption key (12–128 characters).":"የቅጂ መፍቻ ቁልፍን (12–128 ቁምፊዎች) ያስገቡ።","This backup belongs to a different MYFIN workspace.":"ይህ ቅጂ የሌላ MYFIN የሥራ ቦታ ነው።","Encrypted personal workspace restored and verified.":"የተመሰጠረው የግል የሥራ ቦታ ተመልሶ ተረጋግጧል።","Use a backup key between 12 and 128 characters.":"ከ12 እስከ 128 ቁምፊዎች ያሉትን የቅጂ ቁልፍ ይጠቀሙ።","The backup keys do not match.":"የቅጂ ቁልፎቹ አይዛመዱም።","Creating authenticated encrypted backup…":"በማረጋገጫ የተጠበቀ ቅጂ በመፍጠር ላይ…","Encrypted MYFIN backup exported.":"የተመሰጠረው MYFIN ቅጂ ወጥቷል።","Encrypted backup export failed.":"የተመሰጠረ ቅጂ ማውጣት አልተሳካም።"});
  Object.assign(translations,{"Create backup decryption key (12+ characters)":"የቅጂ መፍቻ ቁልፍ ይፍጠሩ (12+ ቁምፊዎች)"});
  const reverse=new Map(Object.entries(translations).map(([en,am])=>[am,en]));
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let node:Node|null;
  const pairs:(readonly [string,string])[]=(language==="am"?Object.entries(translations):[...reverse.entries()]).sort((a,b)=>b[0].length-a[0].length);
  activeTranslationPairs=pairs;
  while((node=walker.nextNode())){const value=node.textContent??"",trimmed=value.trim();if(!trimmed)continue;const updated=localize(trimmed);if(updated!==trimmed)node.textContent=value.replace(trimmed,updated);}
  // Translate form hints and accessibility text too; the previous text-only
  // pass left English placeholders and screen-reader labels behind.
  document.querySelectorAll<HTMLElement>("[placeholder],[title],[aria-label],[alt]").forEach(element=>{
    for(const attribute of ["placeholder","title","aria-label","alt"]){
      const value=element.getAttribute(attribute);
      if(value){const updated=localize(value);if(updated!==value)element.setAttribute(attribute,updated);}
    }
  });
}
function signed(entry: FinanceTransaction) {
  return (entry.type === "income" ? "+" : entry.type === "expense" ? "−" : "⇄") + money(entry.amountMinor);
}
function navigate(page: string) {
  if (!labels[page]) return;
  state.page = page;
  document.querySelectorAll(".page").forEach(node => node.classList.toggle("active", node.id === page));
  document.querySelectorAll<HTMLElement>("[data-go]").forEach(node => node.classList.toggle("active", node.dataset.go === page));
  if (page === "subscriptions") void loadSubscriptions();
}

const ICON_PATHS:Record<string,string>={income:"M4 17l7-7 5 5 8-9M16 6h8v8",expense:"M4 7l7 7 5-5 8 9M16 18h8v-8",transfer:"M4 8h15l-4-4m5 12H5l4 4",cash:"M3 7h18v12H3zM3 10h18M7 15h3",bank:"M3 9l9-6 9 6M5 10v8m5-8v8m4-8v8m5-8v8M3 21h18",asset:"M4 19V5m0 14h17M8 15l4-5 3 3 5-7",liability:"M12 3l9 4v6c0 4-3.5 7-9 8-5.5-1-9-4-9-8V7zM12 8v5m0 3h.01",equity:"M4 19h16M6 16l4-5 3 3 5-7",wallet:"M4 6h16v14H4zM4 9h16M16 14h.01",budget:"M12 3v9l6 3M21 12a9 9 0 1 1-9-9",profile:"M20 21a8 8 0 0 0-16 0m8-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8",shield:"M12 3l8 3v6c0 5-3 8-8 10-5-2-8-5-8-10V6zM8 12l3 3 5-6",category:"M4 4h7v7H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 15h7v5H4z",trend:"M3 18l6-6 4 3 8-9m-6 0h6v6",receipt:"M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6m-6 4h6"};
function appIcon(name:string){return '<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+(ICON_PATHS[name]??ICON_PATHS.category)+'"/></svg>';}
const CHART_COLORS=["#55d6b2","#64a9df","#e7b75a","#c38de6","#e27d89","#7bc7d1"];
function renderCharts(income:bigint,expense:bigint){
 const am=$<HTMLSelectElement>("language").value!=="en",incomeLabel=am?"ገቢ":"Income",expenseLabel=am?"ወጪ":"Expense";
 const max=income>expense?income:expense,a=max===0n?0:Number(income*108n/max),b=max===0n?0:Number(expense*108n/max);
 $("dashboardChart").innerHTML='<svg viewBox="0 0 320 142" role="img" aria-label="'+(am?"የገቢና ወጪ አሞሌ ገበታ":"Income and expense bar chart")+'"><path d="M28 12V120H306" stroke="#61758a" fill="none"/><rect x="70" y="'+(120-a)+'" width="64" height="'+a+'" rx="8" fill="#55d6b2"/><rect x="190" y="'+(120-b)+'" width="64" height="'+b+'" rx="8" fill="#e27d89"/><g fill="#9fb1c3" font-size="11" text-anchor="middle"><text x="102" y="137">'+incomeLabel+'</text><text x="222" y="137">'+expenseLabel+'</text></g></svg>';
 const groups=new Map<string,bigint>();for(const e of state.entries)if(e.type==="expense")groups.set(e.category,(groups.get(e.category)??0n)+BigInt(e.amountMinor));
 const rows=[...groups.entries()].filter(([,v])=>v>0n).sort((x,y)=>x[0].localeCompare(y[0])).slice(0,6),total=rows.reduce((n,[,v])=>n+v,0n),r=43,circ=2*Math.PI*r;let offset=0;
 const ring=rows.map(([name,value],i)=>{const len=Number(value*1000000n/total)/1000000*circ,color=CHART_COLORS[i%CHART_COLORS.length],part='<circle cx="60" cy="60" r="43" fill="none" stroke="'+color+'" stroke-width="17" stroke-dasharray="'+len+' '+(circ-len)+'" stroke-dashoffset="'+(-offset)+'" transform="rotate(-90 60 60)"/>';offset+=len;return part;}).join("");
 const legend=rows.map(([name,value],i)=>'<span><i class="chart-dot" style="background:'+CHART_COLORS[i%CHART_COLORS.length]+'"></i>'+escapeHtml(name)+' · '+Number(value*100n/total)+'%</span>').join("");
 $("expenseDonut").innerHTML=total>0n?'<svg viewBox="0 0 120 120" role="img" aria-label="Expense category donut chart">'+ring+'<text x="60" y="57" fill="#e9f0f7" font-size="12" text-anchor="middle">'+rows.length+'</text><text x="60" y="70" fill="#9fb1c3" font-size="7" text-anchor="middle">'+(am?"ምድቦች":"CATEGORIES")+'</text></svg><div class="chart-legend">'+legend+'</div>':'<p class="muted">'+(am?"ገና የወጪ መረጃ የለም።":"No expense data yet.")+'</p>';
 const all=income+expense,split=all===0n?0:Number(income*1000000n/all)/1000000*Math.PI*2,pie=(start:number,end:number)=>{const pt=(v:number)=>[60+48*Math.cos(v),60+48*Math.sin(v)],p=pt(start),q=pt(end);return 'M60 60 L'+p[0]+' '+p[1]+' A48 48 0 '+(end-start>Math.PI?1:0)+' 1 '+q[0]+' '+q[1]+' Z';};
 $("incomePie").innerHTML=all===0n?' <p class="muted">'+(am?"ገና የተመዘገበ እንቅስቃሴ የለም።":"No posted activity yet.")+'</p>':'<svg viewBox="0 0 120 120" role="img" aria-label="Income and expense pie chart"><path d="'+pie(-Math.PI/2,-Math.PI/2+split)+'" fill="#55d6b2"/><path d="'+pie(-Math.PI/2+split,Math.PI*1.5)+'" fill="#e27d89"/></svg><div class="chart-legend"><span>'+incomeLabel+' '+Number(income*100n/all)+'%</span><span>'+expenseLabel+' '+Number(expense*100n/all)+'%</span></div>';
 const now=new Date(),months=Array.from({length:6},(_,i)=>new Date(now.getFullYear(),now.getMonth()-5+i,1)),data=months.map(d=>({label:new Intl.DateTimeFormat(am?"am-ET":"en-ET",{month:"short"}).format(d),income:0n,expense:0n}));
 for(const e of state.entries){const date=new Date(e.effectiveDate+"T00:00:00"),idx=months.findIndex(d=>d.getFullYear()===date.getFullYear()&&d.getMonth()===date.getMonth());if(idx>=0&&e.type!=="transfer")data[idx]![e.type]+=BigInt(e.amountMinor);}
 const peak=data.reduce((n,x)=>{const m=x.income>x.expense?x.income:x.expense;return m>n?m:n;},1n),line=(key:"income"|"expense")=>data.map((x,i)=>(28+i*53)+","+(104-Number(x[key]*82n/peak))).join(" "),ticks=data.map((x,i)=>'<text x="'+(28+i*53)+'" y="124" fill="#9fb1c3" font-size="9" text-anchor="middle">'+x.label+'</text>').join("");
 $("cashFlowLine").innerHTML='<svg viewBox="0 0 320 132" role="img" aria-label="Six month cash flow trend"><path d="M18 104H302" stroke="#61758a" fill="none"/><polyline points="'+line("income")+'" stroke="#55d6b2" stroke-width="3" fill="none"/><polyline points="'+line("expense")+'" stroke="#e27d89" stroke-width="3" fill="none"/>'+ticks+'</svg>';
}

function renderReports(income: bigint, expense: bigint) {
  const anchor=localTodayIso(),period=$<HTMLSelectElement>("reportPeriod").value as "daily"|"weekly"|"monthly"|"quarterly"|"annual",calendar=$<HTMLSelectElement>("reportCalendar").value as "ETHIOPIAN"|"GREGORIAN";
  const range=reportingRange(period,anchor,calendar),entries=state.entries.filter(entry=>entry.effectiveDate>=range.start&&entry.effectiveDate<=range.end);
  const periodIncome=entries.filter(x=>x.type==="income").reduce((n,x)=>n+BigInt(x.amountMinor),0n),periodExpense=entries.filter(x=>x.type==="expense").reduce((n,x)=>n+BigInt(x.amountMinor),0n);
  income=periodIncome;expense=periodExpense;
  $("reportRange").textContent=range.label+" · "+range.start+" – "+range.end;
  $("reportIncome").textContent = money(income.toString());
  $("reportExpense").textContent = money(expense.toString());
  $("reportNet").textContent = money((income-expense).toString());
  $("reportCount").textContent = String(entries.length);
  const max = income > expense ? income : expense;
  $("incomeBar").style.width = (max === 0n ? 0 : Number(income * 100n / max)) + "%";
  $("expenseBar").style.width = (max === 0n ? 0 : Number(expense * 100n / max)) + "%";
  const groups = new Map<string,bigint>();
  for (const entry of entries) groups.set(entry.category, (groups.get(entry.category) ?? 0n) + BigInt(entry.amountMinor) * (entry.type === "expense" ? -1n : 1n));
  $("categoryReport").innerHTML = [...groups.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([name,value]) => "<div class='settingsrow'><span>"+escapeHtml(name)+"</span><b>"+money(value.toString())+"</b></div>").join("") || "<p class='muted'>No posted transactions are available for this workspace.</p>";
  renderCharts(income,expense);
}
async function refreshBudgets() {
  if (!state.budgetService || !state.ready) return;
  const budgets = await state.budgetService.listBudgets(state.entity);
  $("budgetList").innerHTML = budgets.map(item => {
    const spent = state.entries.filter(entry => entry.type === "expense" && entry.category.toLowerCase() === item.category.toLowerCase() && entry.effectiveDate >= item.periodStart && entry.effectiveDate <= item.periodEnd).reduce((sum,entry)=>sum+BigInt(entry.amountMinor),0n);
    const pct = Number(spent * 100n / BigInt(item.amountMinor));
    return "<article class='plan-card'><h3>"+escapeHtml(item.name)+"</h3><p>"+escapeHtml(item.category)+" · "+escapeHtml(item.periodStart)+" – "+escapeHtml(item.periodEnd)+"</p><b>"+money(spent.toString())+" / "+money(item.amountMinor)+"</b><div class='progress-track'><div class='progress-fill "+(pct>100?"expense-fill":"")+"' style='width:"+Math.min(100,pct)+"%'></div></div><small>"+pct+"% used</small></article>";
  }).join("") || "<p class='muted'>No budgets have been created in this workspace.</p>";
  const goals = await state.budgetService.listSavingsGoals(state.entity);
  $("savingsGoalList").innerHTML = goals.map(goal => {
    const pct = Number(BigInt(goal.savedMinor) * 100n / BigInt(goal.targetMinor));
    const contribution = goal.status === "active" ? "<form data-contribute='"+escapeHtml(goal.id)+"'><div class='field'><label>Contribution (ETB)</label><input name='amount' type='number' min='0.01' step='0.01' required></div><button class='secondary' type='submit'>Add contribution</button></form>" : "";
    return "<article class='plan-card'><h3>"+escapeHtml(goal.name)+"</h3><p>"+money(goal.savedMinor)+" saved of "+money(goal.targetMinor)+"</p><div class='progress-track'><div class='progress-fill' style='width:"+Math.min(100,pct)+"%'></div></div><small>"+pct+"% · "+escapeHtml(goal.status)+" · "+escapeHtml(goal.targetDate ?? "No target date")+"</small>"+contribution+"</article>";
  }).join("") || "<p class='muted'>No savings goals have been created in this workspace.</p>";
  applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
}
async function refresh() {
  if (!state.service || !state.ready) return;
  state.accounts = await state.service.listAccounts(state.entity);
  state.accountBalances = await state.service.listAccountBalances(state.entity);
  state.financialSummary = await state.service.getFinancialSummary(state.entity);
  state.entries = await state.service.listTransactions(state.entity);
  render();
  await refreshBudgets();
}
function render() {
  const income = state.entries.filter(x=>x.type==="income").reduce((n,x)=>n+BigInt(x.amountMinor),0n);
  const expense = state.entries.filter(x=>x.type==="expense").reduce((n,x)=>n+BigInt(x.amountMinor),0n);
  const etbSummary = state.financialSummary.find(item=>item.currency==="ETB");
  $("balance").textContent = money(etbSummary?.netWorthMinor ?? "0");
  const stats = document.querySelectorAll(".stats strong");
  if (stats[0]) stats[0].textContent = "+ " + money(income.toString());
  if (stats[1]) stats[1].textContent = "− " + money(expense.toString());
  const row = (e: FinanceTransaction,allowCorrection=false) => '<div class="tx"><div class="txicon">'+appIcon(e.type)+'</div><div class="txmain"><b>'+escapeHtml(e.category)+'</b><small>'+escapeHtml(e.note||"ያለ ማስታወሻ")+' · '+escapeHtml(displayDate(e.effectiveDate))+'</small></div><div class="txamount '+(e.type==="income"?"green":e.type==="expense"?"red":"muted")+'">'+signed(e)+'</div>'+(allowCorrection&&!e.isReversed&&!e.note.startsWith("Reversal of ")?'<button type="button" class="secondary" data-reverse-transaction="'+escapeHtml(e.id)+'">Reverse</button>':"")+'</div>';
  const sorted = [...state.entries];
  $("recent").innerHTML = sorted.length ? sorted.slice(0,4).map(row).join("") : '<div class="empty">ገና ምንም የተመዘገበ ግብይት የለም።</div>';
  const filtered = state.filter === "all" ? sorted : sorted.filter(x=>x.type===state.filter);
  $("allTransactions").innerHTML = filtered.length ? filtered.map(entry=>row(entry,true)).join("") : '<div class="empty">በዚህ ምድብ ግብይት የለም።</div>';
  const accountGroups: readonly FinanceAccountType[]=["asset","liability","equity","income","expense"];
  const accountTitles: Record<FinanceAccountType,string>={asset:"ንብረቶች · ASSETS",liability:"ዕዳዎች · LIABILITIES",equity:"ካፒታል · EQUITY",income:"ገቢ · INCOME",expense:"ወጪ · EXPENSES"};
  $("accountList").innerHTML=accountGroups.map(type=>{const accounts=state.accounts.filter(a=>a.accountType===type);if(!accounts.length)return "";return "<section class='account-group'><h3>"+accountTitles[type]+"</h3>"+accounts.map(a=>{const item=state.accountBalances.find(balance=>balance.accountId===a.id);const raw=item?.balanceMinor??"0";const value=a.currency==="ETB"?money(raw):a.currency+" "+raw;return '<div class="tx"><div class="txicon">'+appIcon(a.accountType)+'</div><div class="txmain"><b>'+escapeHtml(a.name)+'</b><small>'+escapeHtml(a.code)+' · '+escapeHtml(a.currency)+'</small></div><b>'+escapeHtml(value)+'</b><button type="button" class="secondary" data-deactivate-account="'+escapeHtml(a.id)+'">ዝጋ</button></div>';}).join("")+"</section>";}).join("") || '<div class="empty">ሂሳብ የለም።</div>';
  const assetAccounts = state.accounts.filter(a=>a.accountType==="asset");
  $("entryAccount").innerHTML = assetAccounts.map(a=>'<option value="'+escapeHtml(a.id)+'">'+escapeHtml(a.name)+' · '+escapeHtml(a.currency)+'</option>').join("");
  $("entryTargetAccount").innerHTML = assetAccounts.map(a=>'<option value="'+escapeHtml(a.id)+'">'+escapeHtml(a.name)+' · '+escapeHtml(a.currency)+'</option>').join("");
  $("entryTargetAccount").disabled = assetAccounts.length < 2;
  $("dataStatus").textContent = "SQLCipher የተመሰጠረ ማከማቻ · ንቁ";
  $("dataStatus").classList.add("green");
  const todayParts=localTodayIso().split("-").map(Number);
  const ethiopianToday=gregorianToEthiopian({year:todayParts[0]!,month:todayParts[1]!,day:todayParts[2]!});
  $("today").textContent = formatEthiopianDate(ethiopianToday,$<HTMLSelectElement>("language").value==="en"?"en":"am") + " · " + (state.entity==="personal"?"የግል የሥራ ቦታ":"የንግድ የሥራ ቦታ");
  $("workspaceContext").textContent=state.entity==="personal"?"የግል የሥራ ቦታ":(activeBusinessVault?.profile.displayName??"የንግድ የሥራ ቦታ");
  renderReports(income,expense);
  applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
}
function close(id: string) { $(id).classList.remove("open"); }
function openEntry(type: EntryType) {
  if (!state.ready) { toast("የተመሰጠረ ማከማቻ አልተከፈተም።"); return; }
  $("entryType").value = type; $("transferAccountField").hidden = type !== "transfer";
  if(type!=="transfer")renderCategoryOptions(type);
  $<HTMLSelectElement>("entryCalendar").value=state.calendarSystem;setEntryDateToday();
  $("entryModal").classList.add("open"); $("entryAmount").focus();
}
async function boot() {
  const bootStarted=performance.now();
  try {
    if (localFirstBuild && !(await localOwnerVault.isUnlocked())) throw new Error("Unlock MYFIN before opening the encrypted finance database.");
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") throw new Error("የMYFIN የተመሰጠረ ማከማቻ በAndroid Keystore ላይ ብቻ ይከፈታል።");
    const db = await CapacitorSqliteDatabase.open({ database:import.meta.env.VITE_MYFIN_ACCEPTANCE === "1" ? "myfin_finance_acceptance" : import.meta.env.VITE_MYFIN_PREVIEW === "1" ? "myfin_finance_preview" : LOCAL_PERSONAL_DATABASE, encrypted:true, encryptionSecretProvider:new AndroidKeystoreSecretProvider(), version:1 });
    state.settingsDb=db;
    console.info("MYFIN_STARTUP_TIMING:database_open_ms",Math.round(performance.now()-bootStarted));
    const migrationStarted=performance.now();
    await applyAsyncMigrations(db, [
      ...FINANCE_MIGRATIONS,
      {id:"006_business_vault_registry.sql",sql:migration006}
    ]);
    console.info("MYFIN_STARTUP_TIMING:migrations_ms",Math.round(performance.now()-migrationStarted));
    await loadSettings();
    await renderStrategicPlan();
    renderEcosystemApps();
    if(localFirstBuild && localOwnerId){
      localBusinessVaultService=new BusinessVaultService(db,new AndroidKeystoreSecretProvider(),localOwnerId,FINANCE_MIGRATIONS);
      localBusinessProfiles=[...(await localBusinessVaultService.listBusinesses())];
      renderRegisteredBusinessList();
    }
    state.service = new FinanceService(db);
    state.budgetService = new BudgetService(db);
    const initializeStarted=performance.now();
    await state.service.initialize(import.meta.env.VITE_MYFIN_ACCEPTANCE === "1" ? ["personal","business"] : [state.entity]);
    console.info("MYFIN_STARTUP_TIMING:chart_initialize_ms",Math.round(performance.now()-initializeStarted));
    const recoveryStarted=performance.now();
    const recovery = await state.service.recoverPendingTransactions();
    console.info("MYFIN_STARTUP_TIMING:pending_recovery_ms",Math.round(performance.now()-recoveryStarted));
    state.ready = true;
    const today = new Date().toISOString().slice(0,10);
    $("budgetStart").value = today.slice(0,8)+"01"; $("budgetEnd").value = today; $("goalDate").min = today;
    const refreshStarted=performance.now();
    await refresh();
    console.info("MYFIN_STARTUP_TIMING:initial_refresh_ms",Math.round(performance.now()-refreshStarted));
    console.info("MYFIN_STARTUP_TIMING:boot_total_ms",Math.round(performance.now()-bootStarted));
    if (import.meta.env.VITE_MYFIN_ACCEPTANCE === "1") await runFullAppAcceptance();
    toast(recovery.failed>0 ? "የተወሰኑ ግብይቶች እንደገና ሊሞከሩ ይጠብቃሉ።" : "የተመሰጠረ የፋይናንስ ማከማቻ ተከፍቷል።");
  } catch(error) {
    state.ready = false;
    const message = error instanceof Error ? error.message : "የውሂብ ማከማቻ ስህተት።";
    if (localFirstBuild) {
      const failedDb = state.settingsDb;
      state.settingsDb = null;
      state.service = null;
      state.budgetService = null;
      state.accounts = [];
      state.accountBalances = [];
      state.financialSummary = [];
      state.entries = [];
      applicationBooted = false;
      if (failedDb) await failedDb.close().catch(() => undefined);
      await localOwnerVault.lock().catch(() => undefined);
      $("application").hidden = true;
      $("ownerLockButton").hidden = true;
      showLocalOwnerGate(true);
      authError("Unable to open the encrypted local finance workspace: " + message);
      console.error("MYFIN_LOCAL_FIRST_STARTUP:FAIL_CLOSED", error);
      return;
    }
    if (import.meta.env.VITE_MYFIN_ACCEPTANCE === "1") await emitAcceptanceMarker("MYFIN_FULL_APP_ACCEPTANCE:FAIL");
    $("dataStatus").textContent = "የተመሰጠረ ማከማቻ አልተከፈተም";
    $("dataStatus").classList.remove("green");
    $("recent").innerHTML = '<div class="empty">'+escapeHtml(message)+'<br>ውሂብ ያለ ምስጠራ አይቀመጥም።</div>';
    $("allTransactions").innerHTML = '<div class="empty">የደህንነት ግንኙነት አልተሳካም።</div>';
    $("accountList").innerHTML = '<div class="empty">የተመሰጠረ የSQLite ግንኙነት ሳይኖር ሂሳቦች አይታዩም።</div>';
    toast("የደህንነት ማስጠንቀቂያ፦ ማከማቻው አልተከፈተም።");
  }
}

async function refreshLocalBusinesses(){
  if(!localBusinessVaultService)return;
  localBusinessProfiles=[...(await localBusinessVaultService.listBusinesses())];
  renderRegisteredBusinessList();
  renderBusinessWorkspaceChoices();
}
function renderRegisteredBusinessList(){
  const host=$("registeredBusinessList");if(!host)return;
  host.innerHTML=localBusinessProfiles.length?localBusinessProfiles.map(item=>{
    const status=item.status==="active"?localize("Active"):localize("Setup pending");
    const passwordMode=localize(item.passwordMode==="personal"?"Personal password":"Business password");
    const retry=item.status==="provisioning"?
      "<div class='business-retry'>"+
      (item.passwordMode==="business"?"<input id='resumeBusinessPassword_"+escapeHtml(item.businessId)+"' type='password' minlength='10' autocomplete='current-password' placeholder='"+escapeHtml(localize("Business password to retry setup"))+"'>":"")+
      "<button type='button' class='chip' data-resume-business='"+escapeHtml(item.businessId)+"'>"+escapeHtml(localize("Resume setup"))+"</button></div>":"";
    return "<article class='settingsrow'><span><b>"+escapeHtml(item.displayName)+"</b><small>"+escapeHtml(item.legalName)+" · "+escapeHtml(passwordMode)+"</small></span><b>"+escapeHtml(status)+"</b>"+retry+"</article>";
  }).join(""):"<p class='muted'>"+localize("No business is registered on this device yet.")+"</p>";
}
function renderBusinessWorkspaceChoices(){
  const host=$("businessWorkspaceChoices");if(!host)return;
  host.innerHTML=localBusinessProfiles.filter(item=>item.status==="active").map(item=>
    "<button type='button' class='chip "+(pendingBusinessId===item.businessId?"selected":"")+"' data-business-id='"+escapeHtml(item.businessId)+"'>🏢 "+escapeHtml(item.displayName)+"</button>"
  ).join("")||"<p class='muted'>"+localize("Register a business to add a business workspace.")+"</p>";
}
function openEntity(){
  pendingEntity=state.entity==="personal"?"personal":state.entity;
  pendingBusinessId=localBusinessProfiles.find(item=>item.entityId===state.entity)?.businessId??null;
  $("businessUnlockField").hidden=true;
  $("localBusinessPickerSection").hidden=!localFirstBuild;
  $("businessWorkspaceChoices").hidden=!localFirstBuild;
  $<HTMLInputElement>("businessUnlockPassword").value="";
  void refreshLocalBusinesses();
  $("entityModal").classList.add("open");
}
let pendingEntity: FinanceEntity = "personal";
function authError(message: string) { const node=$("authError"); node.textContent=localize(message); node.hidden=false; }
function clearAuthError() { $("authError").hidden=true; $("authError").textContent=""; }
function authView(view: "login"|"register"|"recovery"|"verify"|"recoveryComplete") {
  clearAuthError();
  const forms: Record<string,string> = {login:"loginForm",register:"registerForm",recovery:"recoveryStartForm",verify:"verifyEmailForm",recoveryComplete:"recoveryCompleteForm"};
  for (const id of Object.values(forms)) $(id).hidden=true;
  $(forms[view]!).hidden=false;
  document.querySelectorAll<HTMLElement>("[data-auth-view]").forEach(x=>x.classList.toggle("selected",x.dataset.authView===view));
  $("authTitle").textContent = localize(view==="register"?"Create your MYFIN account":view==="recovery"||view==="recoveryComplete"?"Recover your account":view==="verify"?"Verify your email":"Sign in to MYFIN");
  $("authIntro").textContent = localize(view==="verify"?"Enter the one-time code sent to your email.":view.startsWith("recovery")?"Complete secure account recovery.":"Access your MYFIN financial workspace.");
}
function apiMessage<T>(result: {ok:true;data:T}|{ok:false;error:{code?:string;message:string}}): T {
  if(!result.ok){const error=new Error(result.error.message) as Error & {code?:string};error.code=result.error.code;throw error;}
  return result.data;
}
async function ensureRemoteApiClient() {
  if(apiClient)return apiClient;
  const baseUrl=(import.meta.env.VITE_MYFIN_API_BASE_URL as string|undefined)?.trim();
  if(!baseUrl)throw new Error("Online services are not configured in this build.");
  const {HttpMyfinApiClient}=await import("../src/platform/http-client.js");
  apiClient=new HttpMyfinApiClient(baseUrl,sessionVault);
  return apiClient;
}
function isAuthenticationRequired(error:unknown):boolean {
  const candidate=error as {code?:string;message?:string};
  return /AUTH|UNAUTH|SESSION_EXPIRED|TOKEN_EXPIRED/i.test(candidate?.code??"") ||
    /HTTP 401|unauthorized|authentication required|session is unavailable|sign in again/i.test(candidate?.message??"");
}
async function showRemoteLogin(action?:()=>Promise<void>) {
  pendingRemoteAction=action??null;
  $("application").hidden=true;$("authGate").hidden=false;$("localOwnerPanel").hidden=true;
  document.querySelectorAll<HTMLElement>(".auth-tabs").forEach(node=>node.hidden=false);
  authView("login");
  $("authTitle").textContent="Sign in for online services";
  $("authIntro").textContent="Your encrypted local finance records remain on this device. Sign in only to continue this online action.";
  try{
    await ensureRemoteApiClient();
    $<HTMLButtonElement>("loginSubmit").disabled=false;
  }catch(error){
    $<HTMLButtonElement>("loginSubmit").disabled=true;
    authError(error instanceof Error?error.message:"Online sign-in is unavailable.");
  }
  applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
}
async function withRemoteAuthentication(action:()=>Promise<void>) {
  try{
    await ensureRemoteApiClient();
    const session=await sessionVault.read();
    if(!session){await showRemoteLogin(action);return;}
    await action();
  }catch(error){
    if(isAuthenticationRequired(error)){
      await sessionVault.clear().catch(()=>undefined);
      await showRemoteLogin(action);
      return;
    }
    toast(error instanceof Error?error.message:"The online request could not be completed.");
  }
}
function profileToForm(profile: PublicProfile) {
  $("profileName").value=profile.displayName; $("profileEmail").value=profile.email;
  $("profilePhone").value=profile.phoneE164??""; $("profileLocale").value=profile.locale;
}
function renderOrganization(org: {organizationId:string;legalName:string;displayName:string;registrationNumber:string|null;countryCode:string;baseCurrency:string},members: readonly {userId:string|null;email:string;displayName:string;role:string;status:string}[]) {
  $("organizationPanel").hidden=false;
  $("organizationId").value=org.organizationId;
  $("organizationLegalName").value=org.legalName;
  $("organizationDisplayName").value=org.displayName;
  $("organizationRegistrationNumber").value=org.registrationNumber??"";
  $("organizationDetails").innerHTML="<h3>"+escapeHtml(org.displayName)+"</h3><p>"+escapeHtml(org.legalName)+" · "+escapeHtml(org.countryCode)+" · "+escapeHtml(org.baseCurrency)+"</p>";
  $("organizationMembers").innerHTML="<h3>"+escapeHtml(localize("Members"))+"</h3>"+members.map(member=>"<div class='settingsrow'><span>"+escapeHtml(member.displayName)+" · "+escapeHtml(member.email)+"</span><b>"+escapeHtml(localize(member.role))+" · "+escapeHtml(localize(member.status))+"</b></div>").join("")||"<p class='muted'>"+escapeHtml(localize("No members are listed."))+"</p>";
}
async function openApplication(profile: PublicProfile) {
  profileToForm(profile);
  const previousEntity=state.entity;
  state.entity=profile.accountKind==="organization"?"business":"personal";
  $("entityBtn").textContent=state.entity==="personal"?"👤 ግል ▾":"🏢 ንግድ ▾";
  $("settingsEntity").textContent=state.entity==="personal"?"ግል":"ንግድ";
  $("authGate").hidden=true; $("application").hidden=false;
  if(apiClient){
    try{
      const organizations=apiMessage(await apiClient.listOrganizations());
      if(organizations.length){
        const organization=organizations[0]!;
        const members=apiMessage(await apiClient.listOrganizationMembers(organization.organizationId));
        renderOrganization(organization,members);
      } else { $("organizationPanel").hidden=true; }
    }catch(error){toast(error instanceof Error?error.message:"Organization list could not be loaded.");}
  }
  if(!applicationBooted){applicationBooted=true;await boot();}
  else if(state.ready&&state.service&&previousEntity!==state.entity){
    await state.service.initialize([state.entity]);
    await refresh();
  }
}
async function renderStrategicPlan() {
  if(!state.settingsDb)return;
  const rows=await state.settingsDb.query<{setting_key:string;setting_value:string}>("SELECT setting_key,setting_value FROM app_settings WHERE setting_key IN (?,?,?)",["strategy.plan","strategy.actual","strategy.dailyPracticeLog"]);
  const values=new Map(rows.map(x=>[x.setting_key,x.setting_value]));
  const planRaw=values.get("strategy.plan"),actualRaw=values.get("strategy.actual"),logRaw=values.get("strategy.dailyPracticeLog");
  const summary=$("strategyPlanSummary");
  if(planRaw){try{
    const plan=JSON.parse(planRaw) as StrategicPlan,objective=plan.objectives[0];
    if(objective){
      const actual=actualRaw===undefined?objective.baseline:Number(actualRaw);
      const item=compareStrategicObjectives(plan,[{objectiveId:objective.id,actual}])[0]!;
      $("strategyActual").value=String(actual);
      summary.innerHTML="<article class=\"plan-card\"><h3>"+escapeHtml(plan.title)+"</h3><p>"+escapeHtml(objective.title)+" · "+actual+" / "+objective.target+" "+escapeHtml(objective.unit)+"</p><div class=\"progress-track\"><div class=\"progress-fill\" style=\"width:"+item.progressPercent+"%\"></div></div><small>"+Math.round(item.progressPercent)+"% of five-year target · remaining "+item.variance+" "+escapeHtml(objective.unit)+"</small></article>";
    }
  }catch{summary.textContent="Saved strategic plan could not be read.";}}
  if(logRaw){try{
    const log=JSON.parse(logRaw) as {date:string;planned:number;completed:number}[];
    const today=localTodayIso(),cutoff=new Date(new Date(today+"T00:00:00Z").getTime()-6*86400000).toISOString().slice(0,10);
    const recent=log.filter(item=>item.date>=cutoff&&item.date<=today);
    const planned=recent.reduce((n,item)=>n+item.planned,0),completed=recent.reduce((n,item)=>n+item.completed,0);
    const result=compareDailyPractice(planned,completed);
    $("dailyPracticeSummary").textContent="Last 7 days · "+result.completed+" / "+result.planned+" practices · "+Math.round(result.completionPercent)+"%";
  }catch{/* malformed optional daily practice history is not used */}}
}
function renderEcosystemApps(){
  const labels:Record<string,string>={"contract-ready":"Contract ready · connection pending",planned:"Planned · not yet available",external:"External integration · review required"};
  $("ecosystemApps").innerHTML=MYFIN_APP_ECOSYSTEM.map(app=>"<article class=\"settingsrow\"><span><b>"+escapeHtml(app.name)+"</b><small style=\"display:block\">"+escapeHtml(app.description)+"</small></span><small>"+escapeHtml(labels[app.availability])+"</small></article>").join("");
}
function renderSubscriptionCatalog() {
  const plans=SUBSCRIPTION_CATALOG;
  $("subscriptionPlans").innerHTML=plans.map(plan=>"<article class='plan-card'><h3>"+escapeHtml(plan.name)+"</h3><p>"+escapeHtml(plan.audience)+" · "+(plan.price?escapeHtml(plan.price.amountMinor+" "+plan.price.currency+" / "+plan.price.interval):"ዋጋ ገና አልተወሰነም · Price not configured")+"</p><ul>"+plan.features.map(feature=>"<li>"+escapeHtml(feature)+"</li>").join("")+"</ul><small>Limits: "+Object.entries(plan.limits).map(([key,value])=>escapeHtml(key.replace(/[A-Z]/g,m=>" "+m.toLowerCase())+": "+(value===null?"Unlimited":String(value)))).join(" · ")+"</small>"+(plan.mode==="free"?"":"<p class='muted'>Checkout is disabled until a billing provider and verified prices are configured.</p>")+"</article>").join("");
  const columns=["free","personal_pro","business_pro","enterprise","iroka"] as const;
  const effectiveFeatures=(mode:typeof columns[number]):string[]=>{
    const own=plans.find(plan=>plan.mode===mode)?.features??[];
    const inherited:string[]=[];
    if(mode==="personal_pro")inherited.push(...(plans.find(plan=>plan.mode==="free")?.features??[]));
    if(mode==="enterprise"){inherited.push(...(plans.find(plan=>plan.mode==="free")?.features??[]),...(plans.find(plan=>plan.mode==="business_pro")?.features??[]));}
    return [...new Set([...inherited,...own].filter(feature=>!/^Everything in /i.test(feature)))];
  };
  const featureRows=[...new Set(columns.flatMap(mode=>effectiveFeatures(mode)))].sort((a,b)=>a.localeCompare(b));
  const availability=new Map(columns.map(mode=>[mode,new Set(effectiveFeatures(mode))]));
  $("subscriptionComparison").innerHTML="<div class='comparison-wrap'><table class='comparison'><thead><tr><th>Feature</th>"+columns.map(key=>"<th>"+escapeHtml(plans.find(p=>p.mode===key)!.name)+"</th>").join("")+"</tr></thead><tbody>"+featureRows.map(name=>"<tr><th>"+escapeHtml(name)+"</th>"+columns.map(key=>"<td>"+(availability.get(key)!.has(name)?"✓":"—")+"</td>").join("")+"</tr>").join("")+"</tbody></table></div><p class='muted'>Subscription prices, checkout and payment status are not fabricated. They will become available only after verified billing configuration.</p>";
  applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
}
async function loadSubscriptions() {
  renderSubscriptionCatalog();
  if(!apiClient){$("currentSubscription").innerHTML="<b>Subscription status not connected</b><p>The catalogue and comparison above are available offline. A server-confirmed plan, renewal date and payment state require the MYFIN API.</p>";applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");return;}
  try {
    const current=apiMessage(await apiClient.getSubscription());
    $("currentSubscription").innerHTML="<b>Current subscription: "+escapeHtml(current.mode.replaceAll("_"," ").toUpperCase())+"</b><p>Status: "+escapeHtml(current.status)+"</p><p>Renewal: "+escapeHtml(current.renewsAt??"Not scheduled")+"</p><ul>"+current.entitlements.map(item=>"<li>"+escapeHtml(item.key)+": "+(item.enabled?"Enabled":"Disabled")+" · "+item.used+"/"+(item.limit??"Unlimited")+"</li>").join("")+"</ul>"+(current.mode!=="free"&&current.status==="active"?"<button data-cancel-subscription>Cancel renewal</button>":"");
    const plans=apiMessage(await apiClient.listSubscriptionPlans());
    if(plans.length)$("subscriptionPlans").innerHTML=plans.map(plan=>"<article class='plan-card'><h3>"+escapeHtml(plan.name)+"</h3><p>"+escapeHtml(plan.audience)+" · "+(plan.price?escapeHtml(plan.price.amountMinor+" "+plan.price.currency+" / "+plan.price.interval):"Price not configured")+"</p><ul>"+plan.features.map(feature=>"<li>"+escapeHtml(feature)+"</li>").join("")+"</ul>"+(plan.mode==="free"?"":plan.price?"<button class='primary' data-subscribe='"+plan.mode+"'>Continue to checkout</button>":"<small>Checkout unavailable until billing is configured.</small>")+"</article>").join("");
  } catch(error) { $("currentSubscription").textContent=error instanceof Error?error.message:"Unable to load subscription details."; }
  applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
}
function wireEvents() {
  document.querySelectorAll<HTMLButtonElement>("[data-password-toggle]").forEach(button=>button.addEventListener("click",()=>{const targetId=button.dataset.passwordToggle;if(!targetId)return;const input=$<HTMLInputElement>(targetId);const reveal=input.type==="password";input.type=reveal?"text":"password";button.textContent=localize(reveal?"HIDE":"SHOW");button.setAttribute("aria-label",reveal?localize("Hide password"):localize("Show password"));button.setAttribute("aria-pressed",String(reveal));}));
  document.querySelectorAll<HTMLElement>("[data-go]").forEach(b=>b.addEventListener("click",()=>navigate(b.dataset.go!)));
  const completeTutorial=()=>{try{localStorage.setItem("myfin:onboarding:tutorial:v2","complete");}catch{/* onboarding still proceeds if storage is unavailable */}$<HTMLSelectElement>("ownerLocale").value=$<HTMLSelectElement>("onboardingLocale").value;$("welcomeTutorial").hidden=true;$("authTitle").hidden=false;$("authIntro").hidden=false;$("ownerEnrollForm").hidden=false;applyLanguage($<HTMLSelectElement>("onboardingLocale").value==="en"?"en":"am");updateBirthMonthOptions("owner");};
  $("onboardingContinue").addEventListener("click",completeTutorial);$("onboardingSkip").addEventListener("click",completeTutorial);
  for(const [id,statusId] of [["ownerBackupFile","ownerBackupStatus"],["ownerUnlockBackupFile","ownerUnlockBackupStatus"]] as const){$(id).addEventListener("change",()=>{const file=$<HTMLInputElement>(id).files?.[0];$(statusId).textContent=file?file.name+" · "+Math.ceil(file.size/1024)+" KB":"No backup selected.";});}
  $("exportEncryptedBackup").addEventListener("click",async()=>{const key=$<HTMLInputElement>("backupExportKey").value,confirm=$<HTMLInputElement>("backupExportConfirm").value;try{if(key.length<12||key.length>128)throw new Error("Use a backup key between 12 and 128 characters.");if(key!==confirm)throw new Error("The backup keys do not match.");$("backupStatus").textContent="Creating authenticated encrypted backup…";const serialized=await createEncryptedBackupService().exportBackup(LOCAL_PERSONAL_DATABASE,key);const provider=new AndroidKeystoreSecretProvider();await provider.stageEncryptedBackup(serialized);const result=await provider.exportEncryptedBackupFile();$("backupStatus").textContent="Encrypted backup exported · "+Math.ceil(result.bytes/1024)+" KB. Keep the decryption key separately.";toast("Encrypted MYFIN backup exported.");}catch(error){$("backupStatus").textContent=error instanceof Error?error.message:"Encrypted backup export failed.";toast(error instanceof Error?error.message:"Encrypted backup export failed.");}finally{$<HTMLInputElement>("backupExportKey").value="";$<HTMLInputElement>("backupExportConfirm").value="";}});
  $("onboardingLocale").addEventListener("change",()=>{const locale=$<HTMLSelectElement>("onboardingLocale").value as "am"|"en";$<HTMLSelectElement>("ownerLocale").value=locale;applyLanguage(locale);updateBirthMonthOptions("owner");});
  for(const prefix of ["owner","profile"] as const){$<HTMLSelectElement>(prefix+"BirthCalendar").addEventListener("change",()=>updateBirthMonthOptions(prefix));$<HTMLInputElement>(prefix+"BirthYear").addEventListener("change",()=>updateBirthMonthOptions(prefix));$<HTMLSelectElement>(prefix+"BirthMonth").addEventListener("change",()=>updateBirthMonthOptions(prefix));}
  $("entryDate").addEventListener("input",updateEntryDateMonthName);
  $("reportPeriod").addEventListener("change",()=>renderReports(0n,0n));$("reportCalendar").addEventListener("change",()=>renderReports(0n,0n));
  $("strategyPlanForm").addEventListener("submit",async event=>{event.preventDefault();try{const plan:StrategicPlan={id:crypto.randomUUID(),title:$<HTMLInputElement>("strategyTitle").value.trim(),startDate:$<HTMLInputElement>("strategyStart").value,endDate:$<HTMLInputElement>("strategyEnd").value,objectives:[{id:crypto.randomUUID(),title:$<HTMLInputElement>("strategyObjective").value.trim(),metric:"user-defined",baseline:Number($<HTMLInputElement>("strategyBaseline").value),target:Number($<HTMLInputElement>("strategyTarget").value),unit:"user-defined"}]};validateFiveYearPlan(plan);await saveSetting("strategy.plan",JSON.stringify(plan));await saveSetting("strategy.actual",String(plan.objectives[0]!.baseline));await renderStrategicPlan();toast("Five-year strategic plan saved securely.");}catch(error){toast(error instanceof Error?error.message:"Strategic plan could not be saved.");}});
  $("strategyActualForm").addEventListener("submit",async event=>{event.preventDefault();try{const rows=await state.settingsDb.query<{setting_value:string}>("SELECT setting_value FROM app_settings WHERE setting_key=? LIMIT 1",["strategy.plan"]);if(!rows[0])throw new Error("Create a five-year plan before updating its progress.");const plan=JSON.parse(rows[0].setting_value) as StrategicPlan;const actual=Number($<HTMLInputElement>("strategyActual").value);if(!Number.isFinite(actual))throw new Error("Enter a valid measured result.");await saveSetting("strategy.actual",String(actual));await renderStrategicPlan();}catch(error){toast(error instanceof Error?error.message:"Strategic progress could not be updated.");}});
  $("dailyPracticeForm").addEventListener("submit",async event=>{event.preventDefault();try{const planned=Number($<HTMLInputElement>("practicePlanned").value),completed=Number($<HTMLInputElement>("practiceCompleted").value);compareDailyPractice(planned,completed);const today=localTodayIso(),rows=await state.settingsDb.query<{setting_value:string}>("SELECT setting_value FROM app_settings WHERE setting_key=? LIMIT 1",["strategy.dailyPracticeLog"]);let log:{date:string;planned:number;completed:number}[]=[];if(rows[0]){const parsed=JSON.parse(rows[0].setting_value);if(Array.isArray(parsed))log=parsed;}log=log.filter(item=>item.date!==today);log.push({date:today,planned,completed});await saveSetting("strategy.dailyPracticeLog",JSON.stringify(log.slice(-4000)));await renderStrategicPlan();}catch(error){toast(error instanceof Error?error.message:"Daily practice could not be recorded.");}});
  renderEcosystemApps();
  document.querySelectorAll<HTMLElement>("[data-add]").forEach(b=>b.addEventListener("click",()=>{const type=b.dataset.add;if(type==="income"||type==="expense"||type==="transfer")openEntry(type);}));
  document.querySelectorAll<HTMLElement>("[data-filter]").forEach(b=>b.addEventListener("click",()=>{state.filter=b.dataset.filter!;document.querySelectorAll("[data-filter]").forEach(x=>x.classList.toggle("selected",x===b));render();}));
  $("entryType").addEventListener("change",()=>{const type=$<HTMLSelectElement>("entryType").value as EntryType;$("transferAccountField").hidden=type!=="transfer";if(type!=="transfer")renderCategoryOptions(type);});
  $("entryCategory").addEventListener("change",()=>{const type=$<HTMLSelectElement>("entryType").value as EntryType;if(type==="transfer"||$("entryCategory").value!=="__add_new__")return;pendingCategoryType=type;$("newCategoryTitle").textContent=type==="income"?"አዲስ የገቢ ምድብ ይፍጠሩ":"አዲስ የወጪ ምድብ ይፍጠሩ";$<HTMLInputElement>("newCategoryInput").value="";$("categoryModal").classList.add("open");$("newCategoryInput").focus();});
  const closeCategory=()=>{close("categoryModal");renderCategoryOptions(pendingCategoryType);};
  $("closeCategoryModal").addEventListener("click",closeCategory);$("cancelCategory").addEventListener("click",closeCategory);$("categoryModal").addEventListener("click",e=>{if(e.target===$("categoryModal"))closeCategory();});
  $("categoryForm").addEventListener("submit",async e=>{e.preventDefault();const clean=$<HTMLInputElement>("newCategoryInput").value.trim().slice(0,60);if(!clean){toast("የምድብ ስም ያስገቡ።");return;}try{const existing=state.categories[pendingCategoryType].find(x=>x.toLowerCase()===clean.toLowerCase());const value=existing??clean;if(!existing){state.categories[pendingCategoryType].push(value);await saveSetting("ui.categories."+pendingCategoryType,JSON.stringify(state.categories[pendingCategoryType]));}renderCategoryOptions(pendingCategoryType);$("entryCategory").value=value;close("categoryModal");}catch(error){toast(error instanceof Error?error.message:"ምድቡን ማስቀመጥ አልተቻለም።");}});
  const changeCalendar=async(value:string)=>{if(value!=="ETHIOPIAN"&&value!=="GREGORIAN")return;let canonical:string|null=null;try{if($("entryDate").value)canonical=parseEntryDate();}catch{/* preserve an invalid draft rather than silently replacing it */}state.calendarSystem=value;$<HTMLSelectElement>("settingsCalendar").value=value;$<HTMLSelectElement>("entryCalendar").value=value;await saveSetting("ui.calendar",value);if(canonical){const p=canonical.split("-").map(Number);$<HTMLInputElement>("entryDate").value=value==="ETHIOPIAN"?formatIsoDate(gregorianToEthiopian({year:p[0]!,month:p[1]!,day:p[2]!})):canonical;}updateEntryDateMonthName();};
  $("entryCalendar").addEventListener("change",()=>void changeCalendar($<HTMLSelectElement>("entryCalendar").value));
  $("settingsCalendar").addEventListener("change",()=>void changeCalendar($<HTMLSelectElement>("settingsCalendar").value));
  $("entryModal").addEventListener("click",e=>{if(e.target===$("entryModal"))close("entryModal");});
  $("closeModal").addEventListener("click",()=>close("entryModal"));
  $("entryForm").addEventListener("input",()=>{pendingTransactionKey=null;});
  $("entryForm").addEventListener("submit",async e=>{
    e.preventDefault();if(!state.service||!state.ready)return;
    const button=$<HTMLButtonElement>("saveEntry");button.disabled=true;
    try {
      const type=$<HTMLSelectElement>("entryType").value as EntryType;
      const accountId=$<HTMLSelectElement>("entryAccount").value;
      if(!accountId)throw new Error("Choose an active asset account.");
      if(!pendingTransactionKey)pendingTransactionKey=globalThis.crypto.randomUUID();
      await state.service.recordTransaction({entityId:state.entity,type,amount:$<HTMLInputElement>("entryAmount").value,accountId,...(type==="transfer"?{targetAccountId:$<HTMLSelectElement>("entryTargetAccount").value}:{}),category:$<HTMLSelectElement>("entryCategory").value,note:$<HTMLInputElement>("entryNote").value,effectiveDate:parseEntryDate(),calendarSystem:state.calendarSystem,idempotencyKey:pendingTransactionKey});
      // The durable write has succeeded. Clear the draft immediately so a later
      // screen-refresh error cannot leave a stale form that can be resubmitted.
      pendingTransactionKey=null;
      $("entryForm").reset();
      $("entryType").value="income";$("transferAccountField").hidden=true;
      renderCategoryOptions("income");setEntryDateToday();
      close("entryModal");
      try{await refresh();toast("Transaction saved securely.");}
      catch(refreshError){toast("Transaction was saved. The screen could not refresh; reopen it to verify.");console.error("MYFIN_POST_SAVE_REFRESH:FAIL",refreshError);}
    } catch(error) { toast(error instanceof Error?error.message:"Transaction could not be saved."); }
    finally { button.disabled=false; }
  });
  $("allTransactions").addEventListener("click",async event=>{
    const target=event.target;if(!(target instanceof Element))return;
    const button=target.closest<HTMLButtonElement>("[data-reverse-transaction]");
    if(!button||!state.service)return;
    if(!window.confirm("This creates an immutable correction entry; the original record will remain in the ledger. Continue?"))return;
    button.disabled=true;
    try{
      await state.service.reverseTransaction(state.entity,button.dataset.reverseTransaction!,new Date().toISOString().slice(0,10),globalThis.crypto.randomUUID());
      await refresh();toast("Correction reversal posted. The original record remains unchanged.");
    }catch(error){toast(error instanceof Error?error.message:"The correction could not be posted.");}
    finally{button.disabled=false;}
  });
  $("accountList").addEventListener("click",async event=>{
    const target=event.target;if(!(target instanceof Element))return;
    const button=target.closest<HTMLButtonElement>("[data-deactivate-account]");
    if(!button||!state.service)return;button.disabled=true;
    try { const changed=await state.service.deactivateAccount(state.entity,button.dataset.deactivateAccount!);if(!changed)throw new Error("Account is already inactive or outside this workspace.");await refresh();toast("Account deactivated."); }
    catch(error){toast(error instanceof Error?error.message:"Account could not be deactivated.");}
    finally{button.disabled=false;}
  });
  $("entityBtn").addEventListener("click",openEntity);$("settingsEntity").addEventListener("click",openEntity);$("closeEntity").addEventListener("click",()=>close("entityModal"));
  document.querySelectorAll<HTMLElement>("[data-entity]").forEach(b=>b.addEventListener("click",()=>{pendingEntity=b.dataset.entity as FinanceEntity;pendingBusinessId=null;$("businessUnlockField").hidden=true;$<HTMLInputElement>("businessUnlockPassword").value="";document.querySelectorAll("[data-entity]").forEach(x=>x.classList.toggle("selected",x===b));renderBusinessWorkspaceChoices();}));
  $("businessWorkspaceChoices").addEventListener("click",event=>{
    const target=event.target;if(!(target instanceof Element))return;
    const button=target.closest<HTMLButtonElement>("[data-business-id]");if(!button)return;
    const selected=localBusinessProfiles.find(item=>item.businessId===button.dataset.businessId);if(!selected)return;
    pendingBusinessId=selected.businessId;pendingEntity=selected.entityId;
    $("businessUnlockField").hidden=selected.passwordMode!=="business";
    $<HTMLInputElement>("businessUnlockPassword").value="";
    renderBusinessWorkspaceChoices();
  });
  $("confirmEntity").addEventListener("click",async()=>{
    const button=$<HTMLButtonElement>("confirmEntity");button.disabled=true;
    try{
      if(localFirstBuild){
        if(!localBusinessVaultService||!state.settingsDb)throw new Error("Business registration is not ready.");
        if(pendingEntity==="personal"){
          if(activeBusinessVault){await localBusinessVaultService.closeBusiness(activeBusinessVault);activeBusinessVault=null;}
          state.entity="personal";state.service=new FinanceService(state.settingsDb);state.budgetService=new BudgetService(state.settingsDb);
          $("entityBtn").textContent="👤 ግል ▾";$("settingsEntity").textContent="ግል";
        }else{
          if(!pendingBusinessId)throw new Error("Select a registered business workspace first.");
          const selected=localBusinessProfiles.find(item=>item.businessId===pendingBusinessId);
          if(!selected)throw new Error("The selected business workspace is no longer available.");
          const password=selected.passwordMode==="business"?$<HTMLInputElement>("businessUnlockPassword").value:undefined;
          const opened=await localBusinessVaultService.openBusiness(selected.businessId,password);
          const previous=activeBusinessVault;activeBusinessVault=opened;
          state.entity=opened.profile.entityId;state.service=opened.finance;state.budgetService=opened.budgets;
          $("entityBtn").textContent="🏢 "+opened.profile.displayName+" ▾";$("settingsEntity").textContent=opened.profile.displayName;
          if(previous)await localBusinessVaultService.closeBusiness(previous);
        }
      }else{
        state.entity=pendingEntity;
        if(state.service)await state.service.initialize([state.entity]);
      }
      close("entityModal");await refresh();
    }catch(error){toast(error instanceof Error?error.message:"Workspace could not be opened.");}
    finally{button.disabled=false;}
  });
  $("registeredBusinessList").addEventListener("click",async event=>{
    const target=event.target;if(!(target instanceof Element))return;
    const button=target.closest<HTMLButtonElement>("[data-resume-business]");if(!button||!localBusinessVaultService)return;
    const item=localBusinessProfiles.find(profile=>profile.businessId===button.dataset.resumeBusiness);if(!item||item.status!=="provisioning")return;
    const password=item.passwordMode==="business"?$<HTMLInputElement>("resumeBusinessPassword_"+item.businessId).value:undefined;
    button.disabled=true;
    try{
      await localBusinessVaultService.resumeProvisioning(item.businessId,password);
      await refreshLocalBusinesses();toast(localize("Business setup completed."));
    }catch(error){toast(localize(error instanceof Error?error.message:"Business setup could not be resumed."));}
    finally{button.disabled=false;}
  });
  $("businessPasswordMode").addEventListener("change",()=>{
    $("businessPasswordFields").hidden=$<HTMLSelectElement>("businessPasswordMode").value!=="business";
  });
  $("businessRegistrationForm").addEventListener("submit",async event=>{
    event.preventDefault();
    if(!localBusinessVaultService){toast("Business registration is available after local owner setup.");return;}
    const button=$<HTMLButtonElement>("registerBusinessSubmit");button.disabled=true;
    const passwordMode=$<HTMLSelectElement>("businessPasswordMode").value as "personal"|"business";
    const password=$<HTMLInputElement>("businessPassword").value;
    try{
      if(passwordMode==="business"&&password!==$<HTMLInputElement>("businessPasswordConfirm").value)throw new Error("The business passwords do not match.");
      const created=await localBusinessVaultService.registerBusiness({
        legalName:$<HTMLInputElement>("businessLegalName").value,
        displayName:$<HTMLInputElement>("businessDisplayName").value,
        registrationNumber:$<HTMLInputElement>("businessRegistrationNumber").value||null,
        countryCode:"ET",baseCurrency:$<HTMLSelectElement>("businessCurrency").value,
        passwordMode,...(passwordMode==="business"?{businessPassword:password}:{})
      });
      await refreshLocalBusinesses();
      $("businessRegistrationForm").reset();$("businessPasswordFields").hidden=true;
      const opened=await localBusinessVaultService.openBusiness(created.businessId,passwordMode==="business"?password:undefined);
      if(activeBusinessVault)await localBusinessVaultService.closeBusiness(activeBusinessVault);
      activeBusinessVault=opened;state.entity=opened.profile.entityId;state.service=opened.finance;state.budgetService=opened.budgets;
      $("entityBtn").textContent="🏢 "+opened.profile.displayName+" ▾";$("settingsEntity").textContent=opened.profile.displayName;
      await refresh();toast("Business workspace registered and encrypted.");
    }catch(error){toast(error instanceof Error?error.message:"Business registration failed.");}
    finally{button.disabled=false;$<HTMLInputElement>("businessPassword").value="";$<HTMLInputElement>("businessPasswordConfirm").value="";}
  });
  $("closeAccountModal").addEventListener("click",()=>close("accountModal"));
  $("addAccount").addEventListener("click",()=>{if(state.ready)$("accountModal").classList.add("open");else toast("Encrypted storage is not ready.");});
  $("accountForm").addEventListener("submit",async e=>{
    e.preventDefault();if(!state.service||!state.ready)return;
    const button=$<HTMLButtonElement>("saveAccount");button.disabled=true;
    try { await state.service.createAccount({entityId:state.entity,name:$<HTMLInputElement>("accountName").value,accountType:$<HTMLSelectElement>("accountType").value as FinanceAccountType,currency:$<HTMLSelectElement>("accountCurrency").value});await refresh();$("accountForm").reset();close("accountModal");toast("Account created."); }
    catch(error){toast(error instanceof Error?error.message:"Account could not be created.");}
    finally{button.disabled=false;}
  });
  $("budgetForm").addEventListener("submit",async e=>{
    e.preventDefault();if(!state.budgetService||!state.ready)return;
    try { await state.budgetService.createBudget({entityId:state.entity,name:$<HTMLInputElement>("budgetName").value,category:$<HTMLInputElement>("budgetCategory").value,amount:$<HTMLInputElement>("budgetAmount").value,currency:"ETB",periodStart:$<HTMLInputElement>("budgetStart").value,periodEnd:$<HTMLInputElement>("budgetEnd").value});$("budgetForm").reset();const today=new Date().toISOString().slice(0,10);$("budgetStart").value=today.slice(0,8)+"01";$("budgetEnd").value=today;await refreshBudgets();toast("Budget saved."); }
    catch(error){toast(error instanceof Error?error.message:"Budget could not be saved.");}
  });
  $("savingsGoalForm").addEventListener("submit",async e=>{
    e.preventDefault();if(!state.budgetService||!state.ready)return;
    try { await state.budgetService.createSavingsGoal({entityId:state.entity,name:$<HTMLInputElement>("goalName").value,targetAmount:$<HTMLInputElement>("goalTarget").value,currency:"ETB",targetDate:$<HTMLInputElement>("goalDate").value||undefined});$("savingsGoalForm").reset();await refreshBudgets();toast("Savings goal created."); }
    catch(error){toast(error instanceof Error?error.message:"Savings goal could not be created.");}
  });
  $("savingsGoalList").addEventListener("submit",async e=>{
    const form=e.target;if(!(form instanceof HTMLFormElement)||!form.dataset.contribute||!state.budgetService)return;
    e.preventDefault();const input=form.querySelector<HTMLInputElement>("input[name='amount']");if(!input)return;
    try{await state.budgetService.addSavingsContribution(state.entity,form.dataset.contribute,input.value);await refreshBudgets();toast("Savings contribution recorded.");}
    catch(error){toast(error instanceof Error?error.message:"Contribution could not be recorded.");}
  });
  $("saveProfile").addEventListener("click",async()=>{
    const first=$<HTMLInputElement>("profileFirstName").value.trim(),father=$<HTMLInputElement>("profileFatherName").value.trim(),last=$<HTMLInputElement>("profileLastName").value.trim();
    const displayName=[first,father,last].filter(Boolean).join(" ")||$<HTMLInputElement>("profileName").value.trim();
    $<HTMLInputElement>("profileName").value=displayName;
    const phone=$<HTMLInputElement>("profilePhone").value.trim();
    const email=$<HTMLInputElement>("profileEmail").value.trim().toLowerCase(),sex=$<HTMLSelectElement>("profileSex").value;
    const locale=$<HTMLSelectElement>("profileLocale").value as "am-ET"|"en-ET";
    if(displayName.length<2){toast("Enter a display name with at least two characters.");return;}
    if(localFirstBuild){
      try{
        const birth=readBirthDate("profile");
        await saveSetting("profile.displayName",displayName);
        await saveSetting("profile.firstName",first);await saveSetting("profile.fatherName",father);await saveSetting("profile.lastName",last);await saveSetting("profile.email",email);await saveSetting("profile.sex",sex);
        await saveSetting("profile.birthDate",birth.canonical);await saveSetting("profile.birthDateCalendar",birth.calendar);await saveSetting("profile.birthDateYear",birth.year);await saveSetting("profile.birthDateMonth",birth.month);await saveSetting("profile.birthDateDay",birth.day);
        await saveSetting("profile.phone",phone);
        await saveSetting("profile.locale",locale==="am-ET"?"am":"en");
        await saveSetting("ui.language",locale==="am-ET"?"am":"en");
        $<HTMLSelectElement>("language").value=locale==="am-ET"?"am":"en";
        applyLanguage(locale==="am-ET"?"am":"en");
        toast("Local profile saved on this device.");
      }catch(error){toast(error instanceof Error?error.message:"Profile could not be saved.");}
      return;
    }
    await withRemoteAuthentication(async()=>{
      const profile=apiMessage(await (await ensureRemoteApiClient()).updateProfile({displayName,phoneE164:phone||null,locale}));
      profileToForm(profile);toast("Profile saved.");
    });
  });
  $("remoteSignIn").addEventListener("click",()=>void showRemoteLogin());
  $("profileAvatarInput").addEventListener("change",async()=>{
    const input=$<HTMLInputElement>("profileAvatarInput"),file=input.files?.[0];if(!file)return;
    if(file.size>2*1024*1024){toast("Choose a profile image no larger than 2 MB.");input.value="";return;}
    if(!["image/png","image/jpeg","image/webp"].includes(file.type)){toast("Only PNG, JPG and WebP images are supported.");input.value="";return;}
    const reader=new FileReader();
    reader.onerror=()=>toast("The selected profile image could not be read.");
    reader.onload=async()=>{
      try{const dataUrl=String(reader.result??"");if(!dataUrl.startsWith("data:image/"))throw new Error("Invalid image data.");await saveSetting("profile.avatar.dataUrl",dataUrl);renderProfileAvatar(dataUrl);toast("Your local profile photo was saved securely.");}
      catch(error){toast(error instanceof Error?error.message:"Profile photo could not be saved.");}
      finally{input.value="";}
    };
    reader.readAsDataURL(file);
  });
  $("removeProfileAvatar").addEventListener("click",async()=>{
    try{await saveSetting("profile.avatar.dataUrl","");renderProfileAvatar();toast("Profile photo removed.");}
    catch(error){toast(error instanceof Error?error.message:"Profile photo could not be removed.");}
  });
  $("loadOrganization").addEventListener("click",async()=>{
    const orgId=$<HTMLInputElement>("organizationId").value.trim();if(!orgId){toast("Enter an organization ID.");return;}
    await withRemoteAuthentication(async()=>{
      const client=await ensureRemoteApiClient();
      const org=apiMessage(await client.getOrganization(orgId));
      const members=apiMessage(await client.listOrganizationMembers(orgId));
      renderOrganization(org,members);applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
    });
  });
  $("organizationForm").addEventListener("submit",async event=>{
    event.preventDefault();
    const orgId=$<HTMLInputElement>("organizationId").value.trim();
    const input={legalName:$<HTMLInputElement>("organizationLegalName").value.trim(),displayName:$<HTMLInputElement>("organizationDisplayName").value.trim(),registrationNumber:$<HTMLInputElement>("organizationRegistrationNumber").value.trim()||null};
    if(!orgId){toast("Load the organization before saving its profile.");return;}
    await withRemoteAuthentication(async()=>{
      const client=await ensureRemoteApiClient();
      const org=apiMessage(await client.updateOrganization(orgId,input));
      const members=apiMessage(await client.listOrganizationMembers(orgId));
      renderOrganization(org,members);toast("Organization profile saved.");
    });
  });
  $("inviteMemberForm").addEventListener("submit",async event=>{
    event.preventDefault();
    const orgId=$<HTMLInputElement>("organizationId").value.trim();
    const email=$<HTMLInputElement>("inviteMemberEmail").value.trim();
    const role=$<HTMLSelectElement>("inviteMemberRole").value as "finance_manager"|"member"|"viewer"|"admin";
    if(!orgId){toast("Load the organization before inviting members.");return;}
    await withRemoteAuthentication(async()=>{
      const client=await ensureRemoteApiClient();
      apiMessage(await client.inviteOrganizationMember(orgId,email,role));
      const org=apiMessage(await client.getOrganization(orgId));
      const members=apiMessage(await client.listOrganizationMembers(orgId));
      renderOrganization(org,members);$("inviteMemberForm").reset();toast("Invitation sent.");
    });
  });

  $("subscriptionPlans").addEventListener("click", async event => {
    const target=event.target;if(!(target instanceof Element))return;
    const button=target.closest<HTMLButtonElement>("[data-subscribe]");if(!button)return;
    button.disabled=true;
    await withRemoteAuthentication(async()=>{
      const result=apiMessage(await (await ensureRemoteApiClient()).createSubscriptionCheckout(button.dataset.subscribe as "personal_pro"|"business_pro"|"enterprise"|"iroka"));
      const url=new URL(result.checkoutUrl);if(url.protocol!=="https:")throw new Error("Unsafe checkout URL.");
      window.location.assign(url.toString());
    });
    button.disabled=false;
  });
  $("currentSubscription").addEventListener("click", async event => {
    const target=event.target;if(!(target instanceof Element))return;
    const button=target.closest<HTMLButtonElement>("[data-cancel-subscription]");if(!button)return;
    button.disabled=true;
    await withRemoteAuthentication(async()=>{
      apiMessage(await (await ensureRemoteApiClient()).cancelSubscription());
      await loadSubscriptions();toast("Subscription cancellation scheduled.");
    });
    button.disabled=false;
  });
  $("logoutButton").addEventListener("click",async()=>{
    if(localFirstBuild){await lockLocalWorkspace();return;}
    try{const saved=await sessionVault.read();if(apiClient&&saved)await apiClient.logout(saved.sessionId);else await sessionVault.clear();}
    catch(error){toast(error instanceof Error?error.message:"Sign-out failed.");return;}
    $("application").hidden=true;$("authGate").hidden=false;applicationBooted=false;authView("login");
  });
  $("ownerLockButton").addEventListener("click",()=>void lockLocalWorkspace());
  $("ownerEnrollForm").addEventListener("submit",async event=>{
    event.preventDefault();clearAuthError();
    const button=$<HTMLButtonElement>("ownerEnrollSubmit");button.disabled=true;
    const credential=$<HTMLInputElement>("ownerEnrollCredential").value;
    const confirmation=$<HTMLInputElement>("ownerEnrollConfirm").value;
    try{
      if(credential!==confirmation)throw new Error("The passwords do not match.");
      const first=$<HTMLInputElement>("ownerFirstName").value.trim(),father=$<HTMLInputElement>("ownerFatherName").value.trim(),last=$<HTMLInputElement>("ownerLastName").value.trim();
      const email=$<HTMLInputElement>("ownerEmail").value.trim().toLowerCase(),phone=$<HTMLInputElement>("ownerPhone").value.trim(),sex=$<HTMLSelectElement>("ownerSex").value;
      if(!first||!father||!last||!email||!phone||!sex)throw new Error("Complete all required profile fields.");
      if(!/^\+?[0-9 ()-]{7,24}$/.test(phone))throw new Error("Enter a valid phone number.");
      const birth=readBirthDate("owner"),displayName=[first,father,last].join(" ");
      const locale=$<HTMLSelectElement>("ownerLocale").value as "am"|"en";
      const session=await localOwnerVault.enroll({displayName,locale,unlockCredential:credential});
      const restored=await restoreSelectedBackup("owner");
      await openLocalWorkspace(session);
      if(restored)toast("Encrypted personal workspace restored and verified.");
      for(const [key,value] of Object.entries({firstName:first,fatherName:father,lastName:last,displayName,email,phone,sex,birthDate:birth.canonical,birthDateCalendar:birth.calendar,birthDateYear:birth.year,birthDateMonth:birth.month,birthDateDay:birth.day,locale}))await saveSetting("profile."+key,value);
      await saveSetting("ui.language",locale);await saveSetting("ui.calendar","ETHIOPIAN");$<HTMLSelectElement>("language").value=locale;$<HTMLSelectElement>("profileLocale").value=locale+"-ET";applyLanguage(locale);
      $<HTMLInputElement>("profileName").value=displayName;$<HTMLInputElement>("profileEmail").value=email;$<HTMLInputElement>("profilePhone").value=phone;$<HTMLInputElement>("profileFirstName").value=first;$<HTMLInputElement>("profileFatherName").value=father;$<HTMLInputElement>("profileLastName").value=last;$<HTMLSelectElement>("profileSex").value=sex;$<HTMLSelectElement>("profileBirthCalendar").value=birth.calendar;$<HTMLInputElement>("profileBirthYear").value=birth.year;updateBirthMonthOptions("profile");$<HTMLSelectElement>("profileBirthMonth").value=birth.month;$<HTMLInputElement>("profileBirthDay").value=birth.day;
      $("ownerEnrollForm").reset();
    }catch(error){try{if(await localOwnerVault.hasOwner()){await localOwnerVault.lock();await showLocalOwnerGate(true);}}catch{/* preserve the original enrollment or restore failure */}authError(error instanceof Error?error.message:"Local owner enrollment failed.");}
    finally{button.disabled=false;$<HTMLInputElement>("ownerEnrollCredential").value="";$<HTMLInputElement>("ownerEnrollConfirm").value="";$<HTMLInputElement>("ownerBackupKey").value="";}
  });
  $("ownerPinUnlockForm").addEventListener("submit",event=>{
    event.preventDefault();clearAuthError();const button=$<HTMLButtonElement>("ownerPinUnlockSubmit");button.disabled=true;
    const task=(async()=>{
      try{
        const session=await localOwnerVault.unlockWithPin($<HTMLInputElement>("ownerUnlockPin").value);
        if(import.meta.env.VITE_MYFIN_OWNER_ACCEPTANCE==="1")await localOwnerVault.recordAcceptanceMarker("PIN_JS_BRIDGE_RESULT_RECEIVED");
        $("ownerPinUnlockForm").reset();
        await openLocalWorkspace(session);
        if(import.meta.env.VITE_MYFIN_OWNER_ACCEPTANCE==="1")await localOwnerVault.recordAcceptanceMarker("PIN_JS_WORKSPACE_OPENED");
      }catch(error){
        if(import.meta.env.VITE_MYFIN_OWNER_ACCEPTANCE==="1")await localOwnerVault.recordAcceptanceMarker("PIN_JS_HANDLER_REJECTED").catch(()=>undefined);
        await showLocalOwnerGate(true);authError(error instanceof Error?error.message:"Unable to unlock MYFIN with PIN.");
      }finally{button.disabled=false;$<HTMLInputElement>("ownerUnlockPin").value="";}
    })();
    pendingOwnerPinUnlock=task;
  });
  $("useOwnerPassphrase").addEventListener("click",()=>{$("ownerPinUnlockForm").hidden=true;$("ownerUnlockForm").hidden=false;$<HTMLInputElement>("ownerUnlockCredential").focus();});
  $("ownerBiometricUnlock").addEventListener("click",async()=>{
    const button=$<HTMLButtonElement>("ownerBiometricUnlock");button.disabled=true;
    try{const session=await localOwnerVault.unlockWithBiometric();await openLocalWorkspace(session);}
    catch(error){await showLocalOwnerGate(true);authError(error instanceof Error?error.message:"Biometric unlock failed. Use your PIN or password.");}
    finally{button.disabled=false;}
  });
  $("biometricSettingsButton").addEventListener("click",async()=>{
    const button=$<HTMLButtonElement>("biometricSettingsButton");button.disabled=true;
    try{
      const status=await localOwnerVault.biometricStatus();
      if(status.enabled){await localOwnerVault.disableBiometric();toast(document.documentElement.lang==="am"?"ባዮሜትሪክ መክፈቻ ቦዝኗል።":"Biometric unlock disabled.");}
      else{if(!status.available)throw new Error("Strong biometric authentication is not available. Enroll a supported fingerprint in Android settings first.");await localOwnerVault.enableBiometric();toast(document.documentElement.lang==="am"?"ባዮሜትሪክ መክፈቻ በደህንነት ነቅቷል።":"Biometric unlock enabled securely.");}
      await refreshLocalSecuritySettings();
    }catch(error){toast(error instanceof Error?error.message:"Biometric settings could not be changed.");}
    finally{button.disabled=false;}
  });
  $("setPinForm").addEventListener("submit",async event=>{
    event.preventDefault();const pin=$<HTMLInputElement>("newOwnerPin").value,confirm=$<HTMLInputElement>("confirmOwnerPin").value;
    if(pin!==confirm){toast("The PIN entries do not match.");return;}
    try{await localOwnerVault.setPin(pin);$("setPinForm").reset();await refreshLocalSecuritySettings();toast(document.documentElement.lang==="am"?"የአካባቢ ፒን በደህንነት ተቀምጧል።":"Local PIN saved securely.");}
    catch(error){toast(error instanceof Error?error.message:"PIN could not be saved.");}
  });
  $("ownerUnlockForm").addEventListener("submit",async event=>{
    event.preventDefault();clearAuthError();
    const button=$<HTMLButtonElement>("ownerUnlockSubmit");button.disabled=true;
    const originalText=button.textContent??"Unlock MYFIN";
    const started=performance.now();
    button.textContent="Unlocking…";$("authIntro").textContent="Unlocking encrypted finance data…";
    const credential=$<HTMLInputElement>("ownerUnlockCredential").value;
    try{
      const nativeStarted=performance.now();
      const session=await localOwnerVault.unlock({ownerId:"",unlockCredential:credential});
      console.info("MYFIN_STARTUP_TIMING:native_owner_unlock_ms",Math.round(performance.now()-nativeStarted));
      const restored=await restoreSelectedBackup("ownerUnlock");
      $("ownerUnlockForm").reset();
      $("authIntro").textContent="Opening encrypted workspace…";
      await openLocalWorkspace(session);
      if(restored)toast("Encrypted personal workspace restored and verified.");
      console.info("MYFIN_STARTUP_TIMING:unlock_to_workspace_ms",Math.round(performance.now()-started));
    }catch(error){
      await localOwnerVault.lock().catch(()=>undefined);
      await showLocalOwnerGate(true);
      authError(error instanceof Error?error.message:"Unable to unlock MYFIN.");
      console.error("MYFIN_OWNER_UNLOCK:FAIL",error);
    }
    finally{button.disabled=false;button.textContent=originalText;$<HTMLInputElement>("ownerUnlockCredential").value="";}
  });
  document.querySelectorAll<HTMLElement>("[data-auth-view]").forEach(button=>button.addEventListener("click",()=>authView(button.dataset.authView as "login"|"register"|"recovery")));
  $("loginForm").addEventListener("submit",async e=>{
    e.preventDefault();clearAuthError();
    const button=$<HTMLButtonElement>("loginSubmit");button.disabled=true;
    try{
      const client=await ensureRemoteApiClient();
      const result=apiMessage(await client.login({email:$<HTMLInputElement>("loginEmail").value.trim(),password:$<HTMLInputElement>("loginPassword").value,deviceId:globalThis.crypto.randomUUID()}));
      await openApplication(result.profile);
      const pending=pendingRemoteAction;pendingRemoteAction=null;
      if(pending)await pending();
    }catch(error){authError(error instanceof Error?error.message:"Sign-in failed.");}
    finally{button.disabled=false;}
  });
  $("registerForm").addEventListener("submit",async e=>{
    e.preventDefault();clearAuthError();if(!apiClient){authError("MYFIN secure API is not configured.");return;}
    const button=$<HTMLButtonElement>("registerSubmit");button.disabled=true;
    try{
      const input={email:$<HTMLInputElement>("registerEmail").value.trim(),password:$<HTMLInputElement>("registerPassword").value,displayName:$<HTMLInputElement>("registerName").value.trim(),accountKind:"personal" as const,locale:$<HTMLSelectElement>("registerLocale").value as "am-ET"|"en-ET",idempotencyKey:globalThis.crypto.randomUUID()};
      const challenge=apiMessage(await apiClient.register(input));$("verifyChallenge").value=challenge.challengeId;authView("verify");$("authIntro").textContent="A verification code was requested for "+challenge.maskedDestination+". It expires at "+challenge.expiresAt+".";
    }catch(error){authError(error instanceof Error?error.message:"Registration failed.");}finally{button.disabled=false;}
  });
  $("verifyEmailForm").addEventListener("submit",async e=>{
    e.preventDefault();clearAuthError();if(!apiClient)return;
    try{const result=apiMessage(await apiClient.verifyEmail({challengeId:$<HTMLInputElement>("verifyChallenge").value,oneTimeCode:$<HTMLInputElement>("verifyCode").value.trim()}));await openApplication(result.profile);}
    catch(error){authError(error instanceof Error?error.message:"Email verification failed.");}
  });
  $("recoveryStartForm").addEventListener("submit",async e=>{
    e.preventDefault();clearAuthError();if(!apiClient)return;
    try{const result=apiMessage(await apiClient.startRecovery({email:$<HTMLInputElement>("recoveryEmail").value.trim(),delivery:"email"}));$("recoveryChallenge").value=result.challengeId;authView("recoveryComplete");$("recoveryChallenge").value=result.challengeId;$("authIntro").textContent="If the account can be verified, a time-limited recovery code will be delivered to its registered email.";}
    catch(error){authError(error instanceof Error?error.message:"Recovery request failed.");}
  });
  $("recoveryCompleteForm").addEventListener("submit",async e=>{
    e.preventDefault();clearAuthError();if(!apiClient)return;
    try{apiMessage(await apiClient.completeRecovery({challengeId:$<HTMLInputElement>("recoveryChallenge").value,oneTimeCode:$<HTMLInputElement>("recoveryCode").value.trim(),newPassword:$<HTMLInputElement>("recoveryNewPassword").value}));authView("login");authError("Password reset completed. Sign in with your new password. Your encrypted local database key is unchanged.");}
    catch(error){authError(error instanceof Error?error.message:"Account recovery failed.");}
  });
  $("language").addEventListener("change",async()=>{const language=($<HTMLSelectElement>("language").value==="en"?"en":"am") as "am"|"en";applyLanguage(language);await saveSetting("ui.language",language);});
  document.documentElement.dataset.theme="matrix";
  document.querySelectorAll<HTMLElement>("[data-go='subscriptions']").forEach(button=>button.addEventListener("click",()=>void loadSubscriptions()));
}
async function runFullAppAcceptance(): Promise<void> {
  if(!state.service)throw new Error("Acceptance gate requires the live full-app FinanceService.");
  const service=state.service;
  const categories=["CI Acceptance Income","CI Acceptance Expense","CI Acceptance Transfer"] as const;
  const priorEntries=await service.listTransactions("personal");
  const priorCounts=categories.map(category=>priorEntries.filter(entry=>entry.category===category).length);
  const hasPriorAcceptance=priorCounts.some(count=>count>0);
  const isProcessRestart=priorCounts.every(count=>count===1);
  if(hasPriorAcceptance&&!isProcessRestart)throw new Error("Persisted acceptance data is incomplete or duplicated: "+priorCounts.join(","));
  const personalAccounts=await service.listAccounts("personal");
  const businessAccounts=await service.listAccounts("business");
  const personalCash=personalAccounts.find(account=>account.accountType==="asset");
  const businessCash=businessAccounts.find(account=>account.accountType==="asset");
  if(!personalCash||!businessCash)throw new Error("Acceptance gate could not find both workspace cash accounts.");
  const savings=personalAccounts.find(account=>account.name==="CI Acceptance Savings");
  if(isProcessRestart){
    if(!savings)throw new Error("Process restart lost the persisted personal savings account.");
    if(businessAccounts.some(account=>account.id===savings.id))throw new Error("Cross-workspace account isolation failed after process restart.");
    if(personalAccounts.some(account=>account.name==="CI Acceptance Deactivation"))throw new Error("Deactivated account became active after process restart.");
    for(const category of categories){if(priorEntries.filter(entry=>entry.category===category).length!==1)throw new Error("Persisted transaction missing or duplicated after process restart: "+category);}
    await emitAcceptanceMarker("MYFIN_FULL_APP_ACCEPTANCE:PROCESS_RESTART_PASS");
    return;
  }
  if(businessAccounts.some(account=>account.id===savings?.id))throw new Error("Cross-workspace account isolation failed.");
  const disposable=await service.createAccount({entityId:"personal",name:"CI Acceptance Deactivation",accountType:"asset",currency:"ETB"});
  if(!(await service.deactivateAccount("personal",disposable.id)))throw new Error("Account deactivation did not update one row.");
  if(await service.deactivateAccount("personal",disposable.id))throw new Error("Account deactivation was not idempotent.");
  if((await service.listAccounts("personal")).some(account=>account.id===disposable.id))throw new Error("Inactive account remained in the active account list.");
  const common={entityId:"personal" as const,amount:"12.34",currency:"ETB",accountId:personalCash.id,category:"CI Acceptance Income",note:"Synthetic full-app acceptance",effectiveDate:"2026-12-13"};
  await service.recordTransaction({...common,type:"income",idempotencyKey:"ci-full-app-income-001"});
  await service.recordTransaction({...common,type:"expense",category:"CI Acceptance Expense",idempotencyKey:"ci-full-app-expense-001"});
  await service.recordTransaction({...common,type:"transfer",category:"CI Acceptance Transfer",targetAccountId:(savings??await service.createAccount({entityId:"personal",name:"CI Acceptance Savings",accountType:"asset",currency:"ETB"})).id,idempotencyKey:"ci-full-app-transfer-001"});
  const entries=await service.listTransactions("personal");
  for(const category of categories){if(entries.filter(entry=>entry.category===category).length!==1)throw new Error("Acceptance transaction was missing or duplicated: "+category);}
  await emitAcceptanceMarker("MYFIN_FULL_APP_ACCEPTANCE:FIRST_INSTALL_PASS");
}


async function waitForLocalOwner(predicate:()=>boolean|Promise<boolean>,description:string,timeoutMs=15000) {
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline) {
    if(await predicate())return;
    await new Promise<void>(resolve=>window.setTimeout(resolve,100));
  }
  throw new Error("Timed out waiting for "+description+" after "+timeoutMs+"ms.");
}
function submitLocalOwnerForm(id:string) {
  $(id).dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
}
async function submitLocalOwnerPinForm():Promise<void> {
  pendingOwnerPinUnlock=null;
  submitLocalOwnerForm("ownerPinUnlockForm");
  const task=pendingOwnerPinUnlock;
  if(!task)throw new Error("The owner PIN submit handler did not start.");
  await task;
}
async function runLocalOwnerAcceptance() {
  const keyProvider=new AndroidKeystoreSecretProvider();
  const credential="MYFIN-CI-owner-passphrase-2026";
  let stage="START";
  try {
    const hasOwner=await localOwnerVault.hasOwner();
    if(!hasOwner) {
      stage="OWNER_ENROLLMENT";
      showLocalOwnerGate(false);
      $<HTMLInputElement>("ownerDisplayName").value="MYFIN CI Owner";
      $<HTMLInputElement>("ownerFirstName").value="MYFIN";$<HTMLInputElement>("ownerFatherName").value="CI";$<HTMLInputElement>("ownerLastName").value="Owner";
      $<HTMLInputElement>("ownerEmail").value="ci-owner@example.invalid";$<HTMLInputElement>("ownerPhone").value="+251900000001";$<HTMLSelectElement>("ownerSex").value="undisclosed";
      $<HTMLSelectElement>("ownerBirthCalendar").value="ETHIOPIAN";updateBirthMonthOptions("owner");$<HTMLInputElement>("ownerBirthYear").value="2018";$<HTMLSelectElement>("ownerBirthMonth").value="1";$<HTMLInputElement>("ownerBirthDay").value="1";
      $<HTMLSelectElement>("ownerLocale").value="en";
      $<HTMLInputElement>("ownerEnrollCredential").value=credential;
      $<HTMLInputElement>("ownerEnrollConfirm").value=credential;
      submitLocalOwnerForm("ownerEnrollForm");
      await waitForLocalOwner(async()=>{
        if(!$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked())return true;
        if(!$("authError").hidden)throw new Error("OWNER_ENROLLMENT_UI_"+$("authError").textContent);
        return false;
      },"owner enrollment screen to open the local workspace",90000);
      stage="OWNER_ENROLLMENT_OPENED";
      const enrolled=await localOwnerVault.currentSession();
      if(!enrolled)throw new Error("Enrollment screen did not establish a native owner session.");
      await lockLocalWorkspace();
      stage="WRONG_PASSPHRASE_REJECTION";
      $<HTMLInputElement>("ownerUnlockCredential").value="wrong-passphrase-0000";
      submitLocalOwnerForm("ownerUnlockForm");
      await waitForLocalOwner(async()=>{
        const submit=$<HTMLButtonElement>("ownerUnlockSubmit");
        const input=$<HTMLInputElement>("ownerUnlockCredential");
        return $("authError").hidden===false&&!submit.disabled&&input.value==="";
      },"wrong-credential rejection and completed form-handler cleanup",90000);
      if(await localOwnerVault.isUnlocked())throw new Error("Wrong credentials unlocked the native owner vault.");
      let lockedKeyDenied=false;
      try { await keyProvider.getOrCreateSecret("myfin_owner_acceptance"); } catch { lockedKeyDenied=true; }
      if(!lockedKeyDenied)throw new Error("SQLCipher key access was allowed while the owner vault was locked.");
      stage="CORRECT_PASSPHRASE_UNLOCK";
      $<HTMLInputElement>("ownerUnlockCredential").value=credential;
      submitLocalOwnerForm("ownerUnlockForm");
      await waitForLocalOwner(async()=>{
        if(!$("authError").hidden)throw new Error("OWNER_UNLOCK_UI_"+$("authError").textContent);
        return !$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked();
      },"correct-credential screen unlock",90000);
      await localOwnerVault.recordAcceptanceMarker("CORRECT_PASSPHRASE_UNLOCK_RESULT_EMITTED_PASS");
      await localOwnerVault.setPin("482913");
      await localOwnerVault.recordAcceptanceMarker("PIN_SETUP_RESULT_EMITTED_PASS");
      await lockLocalWorkspace();
      stage="WRONG_PIN_REJECTION";
      await localOwnerVault.recordAcceptanceMarker("PIN_WRONG_ATTEMPT_SUBMITTED");
      $<HTMLInputElement>("ownerUnlockPin").value="000000";
      await submitLocalOwnerPinForm();
      const wrongPinSubmit=$<HTMLButtonElement>("ownerPinUnlockSubmit");
      const wrongPinInput=$<HTMLInputElement>("ownerUnlockPin");
      if($("authError").hidden||wrongPinSubmit.disabled||wrongPinInput.value!=="")throw new Error("Wrong-PIN handler did not complete its rejection and cleanup path.");
      if(await localOwnerVault.isUnlocked())throw new Error("Wrong PIN unlocked the native owner vault.");
      await localOwnerVault.recordAcceptanceMarker("PIN_WRONG_CREDENTIAL_REJECTED_PASS");
      stage="CORRECT_PIN_UNLOCK";
      await localOwnerVault.recordAcceptanceMarker("PIN_CORRECT_ATTEMPT_SUBMITTED");
      $<HTMLInputElement>("ownerUnlockPin").value="482913";
      await submitLocalOwnerPinForm();
      if(!$("authError").hidden)throw new Error("OWNER_PIN_UNLOCK_UI_"+$("authError").textContent);
      if($("application").hidden||!state.ready||!(await localOwnerVault.isUnlocked()))throw new Error("Correct-PIN handler completed without restoring the unlocked workspace.");
      await localOwnerVault.recordAcceptanceMarker("PIN_CORRECT_UNLOCK_UI_RESTORED_PASS");
      await localOwnerVault.recordAcceptanceMarker("CORRECT_PIN_UNLOCK_RESULT_EMITTED_PASS");
      await localOwnerVault.recordAcceptanceMarker("PIN_WRONG_CREDENTIAL_REJECTED_AND_CORRECT_PIN_UNLOCK_PASS");
      stage="BUSINESS_VAULT_REGISTRATION";
      if(!localBusinessVaultService||!state.service)throw new Error("Business vault acceptance requires the personal registry and finance service.");
      const businessPassword="MYFIN-CI-business-password-2026";
      const registered=await localBusinessVaultService.registerBusiness({
        legalName:"MYFIN CI Trading PLC",displayName:"MYFIN CI Trading",registrationNumber:"CI-0001",
        countryCode:"ET",baseCurrency:"ETB",passwordMode:"business",businessPassword
      });
      const isolated=await localBusinessVaultService.openBusiness(registered.businessId,businessPassword);
      const isolatedAccounts=await isolated.finance.listAccounts(isolated.profile.entityId);
      if(!isolatedAccounts.some(account=>account.code==="1110"&&account.name.includes("Raw materials")))throw new Error("Registered business did not receive its business-specific chart of accounts.");
      const personalAccounts=await state.service.listAccounts("personal");
      if(isolatedAccounts.some(account=>personalAccounts.some(personal=>personal.id===account.id)))throw new Error("Business and personal account identities overlap.");
      await isolated.finance.createAccount({entityId:isolated.profile.entityId,name:"CI Business Bank",accountType:"asset",currency:"ETB"});
      await localBusinessVaultService.closeBusiness(isolated);
      const personalPasswordBusiness=await localBusinessVaultService.registerBusiness({
        legalName:"MYFIN CI Services PLC",displayName:"MYFIN CI Services",countryCode:"ET",baseCurrency:"USD",passwordMode:"personal"
      });
      const personalPasswordVault=await localBusinessVaultService.openBusiness(personalPasswordBusiness.businessId);
      const usdAccounts=await personalPasswordVault.finance.listAccounts(personalPasswordVault.profile.entityId);
      if(!usdAccounts.some(account=>account.code==="4000-USD"&&account.currency==="USD"))throw new Error("Personal-password business vault did not apply its registered base currency.");
      const businessMetadata=await personalPasswordVault.database.query<{display_name:string;base_currency:string}>("SELECT display_name,base_currency FROM entities WHERE id=?",[personalPasswordVault.profile.entityId]);
      if(businessMetadata[0]?.display_name!=="MYFIN CI Services"||businessMetadata[0]?.base_currency!=="USD")throw new Error("Registered business identity or base currency was not applied to its ledger.");
      await localBusinessVaultService.closeBusiness(personalPasswordVault);
      stage="OWNER_LOCK_AND_SQLCIPHER_KEY_DENIAL";
      await localOwnerVault.recordAcceptanceMarker("BUSINESS_REGISTRATION_ISOLATED_LEDGER_PASS");
      const secret=await keyProvider.getOrCreateSecret("myfin_owner_acceptance");
      if(!/^[A-Za-z0-9+/]{40,}={0,2}$/.test(secret))throw new Error("Native key-vault did not provide a valid key after unlock.");
      const db=await CapacitorSqliteDatabase.open({database:"myfin_owner_acceptance_db",encrypted:true,encryptionSecretProvider:keyProvider,version:1});
      await db.execute("CREATE TABLE IF NOT EXISTS owner_acceptance_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
      await db.run("INSERT OR REPLACE INTO owner_acceptance_probe(id,value) VALUES(1,?)",["persisted-after-process-restart"]);
      await db.close();
      await lockLocalWorkspace();
      let relockDenied=false;
      try { await keyProvider.getOrCreateSecret("myfin_owner_acceptance"); } catch { relockDenied=true; }
      if(!relockDenied)throw new Error("SQLCipher key access remained available after explicit lock.");
      await localOwnerVault.recordAcceptanceMarker("FIRST_INSTALL_WRONG_CREDENTIAL_AND_LOCK_PASS");
    } else {
      stage="PROCESS_RESTART_LOCK_CHECK";
      if(await localOwnerVault.currentSession()!==null||await localOwnerVault.isUnlocked())throw new Error("A previous process session survived the app restart.");
      let restartKeyDenied=false;
      try { await keyProvider.getOrCreateSecret("myfin_owner_acceptance"); } catch { restartKeyDenied=true; }
      if(!restartKeyDenied)throw new Error("SQLCipher key access was available after process restart without unlock.");
      stage="PROCESS_RESTART_OWNER_UNLOCK";
      await showLocalOwnerGate(true);
      $<HTMLInputElement>("ownerUnlockCredential").value=credential;
      submitLocalOwnerForm("ownerUnlockForm");
      await waitForLocalOwner(async()=>{
        if(!$("authError").hidden)throw new Error("PROCESS_RESTART_OWNER_UNLOCK_UI_"+$("authError").textContent);
        const restoredSession=await localOwnerVault.currentSession();
        return !$("application").hidden&&state.ready&&restoredSession!==null&&await localOwnerVault.isUnlocked();
      },"owner unlock screen after process restart",90000);
      await localOwnerVault.recordAcceptanceMarker("PROCESS_RESTART_OWNER_UNLOCK_RESULT_EMITTED_PASS");
      stage="PROCESS_RESTART_BUSINESS_VAULT_REOPEN";
      if(!localBusinessVaultService)throw new Error("Business vault registry was not restored after owner unlock.");
      const registeredBusinesses=await localBusinessVaultService.listBusinesses();
      if(registeredBusinesses.length!==2)throw new Error("Business registration metadata did not survive process restart.");
      const protectedBusiness=registeredBusinesses.find(item=>item.displayName==="MYFIN CI Trading");
      const personalPasswordBusinessAfterRestart=registeredBusinesses.find(item=>item.displayName==="MYFIN CI Services");
      if(!protectedBusiness||!personalPasswordBusinessAfterRestart)throw new Error("A registered business was missing after restart.");
      let wrongBusinessPasswordRejected=false;
      try{await localBusinessVaultService.openBusiness(protectedBusiness.businessId,"MYFIN-CI-wrong-business-password");}
      catch{wrongBusinessPasswordRejected=true;}
      if(!wrongBusinessPasswordRejected)throw new Error("Wrong business password was accepted after process restart.");
      const reopenedBusiness=await localBusinessVaultService.openBusiness(protectedBusiness.businessId,"MYFIN-CI-business-password-2026");
      if(!(await reopenedBusiness.finance.listAccounts(reopenedBusiness.profile.entityId)).some(account=>account.name==="CI Business Bank"))throw new Error("Business ledger data did not survive process restart.");
      await localBusinessVaultService.closeBusiness(reopenedBusiness);
      const reopenedPersonalPasswordBusiness=await localBusinessVaultService.openBusiness(personalPasswordBusinessAfterRestart.businessId);
      if(!(await reopenedPersonalPasswordBusiness.finance.listAccounts(reopenedPersonalPasswordBusiness.profile.entityId)).some(account=>account.code==="4000-USD"&&account.currency==="USD"))throw new Error("Personal-password business ledger did not reopen with its registered base currency.");
      await localBusinessVaultService.closeBusiness(reopenedPersonalPasswordBusiness);
      await localOwnerVault.recordAcceptanceMarker("BUSINESS_PASSWORD_LOCKED_AFTER_OWNER_RESTART_PASS");
      const db=await CapacitorSqliteDatabase.open({database:"myfin_owner_acceptance_db",encrypted:true,encryptionSecretProvider:keyProvider,version:1});
      const rows=await db.query<{value:string}>("SELECT value FROM owner_acceptance_probe WHERE id=1");
      if(rows[0]?.value!=="persisted-after-process-restart")throw new Error("SQLCipher data did not survive the owner-vault process restart.");
      await db.close();
      await lockLocalWorkspace();
      await localOwnerVault.recordAcceptanceMarker("PROCESS_RESTART_LOCKED_AND_SQLCIPHER_REOPEN_PASS");
    }
  } catch(error) {
    // Emit the failing acceptance stage before cleanup, which can itself invoke
    // native storage and must never hide the primary failure evidence.
    await localOwnerVault.recordAcceptanceMarker("FAIL_STAGE_"+stage).catch(()=>undefined);
    await localOwnerVault.recordAcceptanceMarker("FAIL").catch(()=>undefined);
    await localOwnerVault.lock().catch(()=>undefined);
    const rawReason=error instanceof Error?error.message:"UNKNOWN";
    const safeReason=rawReason
      .replace(/MYFIN-CI-owner-passphrase-2026|MYFIN-CI-business-password-2026|ci-owner@example.invalid|\\+251900000001/g,"REDACTED")
      .toUpperCase().replace(/[^A-Z0-9]+/g,"_").replace(/^_+|_+$/g,"").slice(0,36)||"UNKNOWN";
    await localOwnerVault.recordAcceptanceMarker("FAIL_CAUSE_"+safeReason).catch(()=>undefined);
    console.error("MYFIN_OWNER_ACCEPTANCE:FAIL",error);
  }
}
async function showLocalOwnerGate(hasOwner:boolean) {
  $("authGate").hidden=false;$("application").hidden=true;
  $("localOwnerPanel").hidden=false;
  document.querySelectorAll<HTMLElement>(".auth-tabs,#loginForm,#registerForm,#verifyEmailForm,#recoveryStartForm,#recoveryCompleteForm").forEach(node=>(node as HTMLElement).hidden=true);
  const [hasPin,biometric]=hasOwner?await Promise.all([localOwnerVault.hasPin().catch(()=>false),localOwnerVault.biometricStatus().catch(()=>({enabled:false,available:false}))]):[false,{enabled:false,available:false}];
  const am=document.documentElement.lang==="am";
  const acceptanceMode=import.meta.env.VITE_MYFIN_OWNER_ACCEPTANCE==="1"||import.meta.env.VITE_MYFIN_ACCEPTANCE==="1";let tutorialSeen=false;try{tutorialSeen=localStorage.getItem("myfin:onboarding:tutorial:v2")==="complete";}catch{/* treat as first launch */}
  $("welcomeTutorial").hidden=hasOwner||acceptanceMode||tutorialSeen;
  $("authTitle").hidden=!hasOwner&&!acceptanceMode&&!tutorialSeen;$("authIntro").hidden=!hasOwner&&!acceptanceMode&&!tutorialSeen;
  $("ownerEnrollForm").hidden=hasOwner||(!acceptanceMode&&!tutorialSeen);$("ownerUnlockForm").hidden=!hasOwner||hasPin;$("ownerPinUnlockForm").hidden=!hasOwner||!hasPin;
  if(!hasOwner){$<HTMLSelectElement>("ownerLocale").value=$<HTMLSelectElement>("onboardingLocale").value;updateBirthMonthOptions("owner");}
  $("ownerBiometricUnlock").hidden=!hasOwner||!biometric.enabled;
  $("pinStatus").textContent=hasPin?(am?"የፒን መክፈቻ ነቅቷል። የይለፍ ቃሉም አሁንም ይገኛል።":"PIN unlock is enabled. Your password remains available."):(am?"የአካባቢ ፒን አልተዘጋጀም።":"No local PIN is configured.");
  $("biometricSettingsButton").textContent=biometric.enabled?(am?"ባዮሜትሪክ መክፈቻን ያቦዝኑ":"Disable biometric unlock"):(am?"ባዮሜትሪክ መክፈቻ ያንቁ":"Enable biometric unlock");
  $("biometricStatus").textContent=biometric.enabled?(am?"ባዮሜትሪክ መክፈቻ በዚህ መሣሪያ ነቅቷል።":"Biometric unlock is enabled on this device."):(biometric.available?(am?"ጠንካራ ባዮሜትሪክ ማረጋገጫ ዝግጁ ነው።":"Strong biometrics are available on this device."):(am?"ጠንካራ ባዮሜትሪክ አልተመዘገበም ወይም አይገኝም።":"Strong biometrics are not available or not enrolled."));
  $("authTitle").textContent=hasOwner?(am?"MYFIN ይክፈቱ":"Unlock MYFIN"):(am?"የMYFIN መለያ ይፍጠሩ":"Create your MYFIN profile");
  $("authIntro").textContent=hasOwner?(am?"የፋይናንስ ውሂብዎ በዚህ መሣሪያ ላይ ይቆያል። ለመቀጠል የይለፍ ቃልዎን ያስገቡ።":"Your finance data stays on this device. Enter your password to continue."):(am?"የግል መረጃዎን ያስገቡ እና የተመሰጠረ የMYFIN ማከማቻ ይፍጠሩ።":"Enter your profile details and create your encrypted MYFIN vault.");
  clearAuthError();
}
async function refreshLocalSecuritySettings() {
  if(!localFirstBuild)return;
  const [hasPin,biometric]=await Promise.all([
    localOwnerVault.hasPin().catch(()=>false),
    localOwnerVault.biometricStatus().catch(()=>({enabled:false,available:false}))
  ]);
  const am=document.documentElement.lang==="am";
  $("pinStatus").textContent=hasPin
    ?(am?"የፒን መክፈቻ ነቅቷል። የይለፍ ቃሉም አሁንም ይገኛል።":"PIN unlock is enabled. Your password remains available.")
    :(am?"የአካባቢ ፒን አልተዘጋጀም።":"No local PIN is configured.");
  $("biometricSettingsButton").textContent=biometric.enabled
    ?(am?"ባዮሜትሪክ መክፈቻን ያቦዝኑ":"Disable biometric unlock")
    :(am?"ባዮሜትሪክ መክፈቻ ያንቁ":"Enable biometric unlock");
  $("biometricStatus").textContent=biometric.enabled
    ?(am?"ባዮሜትሪክ መክፈቻ በዚህ መሣሪያ ነቅቷል።":"Biometric unlock is enabled on this device.")
    :(biometric.available
      ?(am?"ጠንካራ ባዮሜትሪክ ማረጋገጫ ዝግጁ ነው።":"Strong biometrics are available on this device.")
      :(am?"ጠንካራ ባዮሜትሪክ አልተመዘገበም ወይም አይገኝም።":"Strong biometrics are not available or not enrolled."));
}
async function openLocalWorkspace(session:import("../src/platform/local-runtime-contracts.js").LocalOwnerSession) {
  if(!(await localOwnerVault.isUnlocked()))throw new Error("The native owner vault did not confirm an unlocked session.");
  localOwnerId=session.owner.ownerId;
  $("ownerLockButton").hidden=true;
  $("profileName").value=session.owner.displayName;
  $("profileLocale").value=session.owner.locale==="am"?"am-ET":"en-ET";
  $<HTMLSelectElement>("language").value=session.owner.locale;
  applyLanguage(session.owner.locale);
  state.entity="personal";$("entityBtn").textContent="👤 ግል ▾";$("settingsEntity").textContent="ግል";
  if(!applicationBooted){applicationBooted=true;await boot();}
  if(!state.ready)throw new Error("The encrypted local finance workspace did not reach the ready state.");
  await refreshLocalSecuritySettings();
  $("authGate").hidden=true;$("application").hidden=false;$("ownerLockButton").hidden=false;
  scheduleLocalIdleLock();
  scheduleLocalIdleLock();
}
async function lockLocalWorkspace() {
  if(localLockInProgress)return;
  localLockInProgress=true;
  try {
  if(activeBusinessVault){
    const active=activeBusinessVault;activeBusinessVault=null;
    if(localBusinessVaultService)await localBusinessVaultService.closeBusiness(active).catch(()=>active.database.close().catch(()=>undefined));
  }
  await localOwnerVault.lock();
  const db=state.settingsDb;
  state.ready=false;state.service=null;state.budgetService=null;state.settingsDb=null;
  localBusinessVaultService=null;localBusinessProfiles=[];localOwnerId="";
  state.accounts=[];state.accountBalances=[];state.financialSummary=[];state.entries=[];
  if(db)await db.close().catch(()=>undefined);
  $("application").hidden=true;applicationBooted=false;$("ownerLockButton").hidden=true;
  await showLocalOwnerGate(true);
  $("dataStatus").textContent="Locked · Encrypted local vault";
  } finally { localLockInProgress=false; }
}
async function startAuthentication() {
  if(localFirstBuild && import.meta.env.VITE_MYFIN_OWNER_ACCEPTANCE==="1"){
    if(!Capacitor.isNativePlatform()||Capacitor.getPlatform()!=="android"){console.error("MYFIN_OWNER_ACCEPTANCE:FAIL native Android required");return;}
    await runLocalOwnerAcceptance();
    return;
  }
  if(localFirstBuild){
    try{
      if(!Capacitor.isNativePlatform()||Capacitor.getPlatform()!=="android")throw new Error("The local-first Android build requires the native Android platform.");
      if(import.meta.env.VITE_MYFIN_ACCEPTANCE==="1"||import.meta.env.VITE_MYFIN_PREVIEW==="1")throw new Error("Acceptance and preview modes are prohibited in a local-first release build.");
      const [hasOwner,session]=await Promise.all([localOwnerVault.hasOwner(),localOwnerVault.currentSession()]);
      if(session && await localOwnerVault.isUnlocked())await openLocalWorkspace(session);
      else await showLocalOwnerGate(hasOwner);
    }catch(error){await showLocalOwnerGate(true);authError(error instanceof Error?error.message:"Local owner vault is unavailable.");}
    return;
  }
  if(import.meta.env.VITE_MYFIN_ACCEPTANCE==="1"||import.meta.env.VITE_MYFIN_PREVIEW==="1"){
    if(import.meta.env.VITE_MYFIN_PREVIEW==="1")$("previewNotice").hidden=false;
    $("authGate").hidden=true;$("application").hidden=false;
    if(!applicationBooted){applicationBooted=true;await boot();}
    return;
  }
  if(!Capacitor.isNativePlatform()||Capacitor.getPlatform()!=="android"){authError("MYFIN authentication requires the native Android application.");return;}
  const baseUrl=(import.meta.env.VITE_MYFIN_API_BASE_URL as string|undefined)?.trim();
  if(!baseUrl){authView("login");authError("MYFIN secure API endpoint is not configured in this build. Sign-in and registration are disabled until the production API is configured.");return;}
  try{
    const { HttpMyfinApiClient } = await import("../src/platform/http-client.js");
    apiClient=new HttpMyfinApiClient(baseUrl,sessionVault);
    const saved=await sessionVault.read();if(!saved){authView("login");return;}
    let profile=await apiClient.getProfile();
    if(!profile.ok){const refreshed=await apiClient.refresh(saved.refreshToken);if(!refreshed.ok)throw new Error("Your session expired. Please sign in again.");profile=await apiClient.getProfile();}
    await openApplication(apiMessage(profile));
  }catch(error){authView("login");authError(error instanceof Error?error.message:"Unable to verify the saved MYFIN session.");}
}
wireEvents();
$("localBusinessPanel").hidden=!localFirstBuild;
$("legacyBusinessEntity").hidden=localFirstBuild;
$("localBusinessPickerSection").hidden=!localFirstBuild;
$("businessWorkspaceChoices").hidden=!localFirstBuild;
const LOCAL_IDLE_LOCK_MS=5*60*1000;
let localIdleLockTimer:number|undefined;
let localLastActivityAt=Date.now();
function scheduleLocalIdleLock(){
  if(!localFirstBuild||document.visibilityState!=="visible"||$("application").hidden)return;
  if(localIdleLockTimer!==undefined)window.clearTimeout(localIdleLockTimer);
  const remaining=Math.max(0,LOCAL_IDLE_LOCK_MS-(Date.now()-localLastActivityAt));
  localIdleLockTimer=window.setTimeout(()=>{
    if(document.visibilityState==="visible"&&!$("application").hidden&&Date.now()-localLastActivityAt>=LOCAL_IDLE_LOCK_MS){
      void lockLocalWorkspace();
    }else scheduleLocalIdleLock();
  },remaining);
}
if(localFirstBuild){
  // Foreground interaction resets the inactivity timer. The vault must not
  // lock while a user is actively typing, tapping, scrolling or editing.
  const activity=()=>{localLastActivityAt=Date.now();scheduleLocalIdleLock();};
  for(const eventName of ["pointerdown","keydown","input","touchstart","scroll"]){
    window.addEventListener(eventName,activity,{passive:true});
  }
  document.addEventListener("visibilitychange",()=>{
    if(document.visibilityState==="visible"){
      scheduleLocalIdleLock();
      if(!$("application").hidden)void localOwnerVault.isUnlocked().then(unlocked=>{if(!unlocked)void lockLocalWorkspace();}).catch(()=>void lockLocalWorkspace());
    }else if(localIdleLockTimer!==undefined){window.clearTimeout(localIdleLockTimer);localIdleLockTimer=undefined;}
  });
  scheduleLocalIdleLock();
  // This is a health check only; it never imposes a one-minute timeout.
  window.setInterval(()=>{
    if(document.visibilityState==="visible"&&!$("application").hidden){
      void localOwnerVault.isUnlocked().then(unlocked=>{if(!unlocked)void lockLocalWorkspace();}).catch(()=>void lockLocalWorkspace());
    }
  },60000);
}
applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
window.setTimeout(()=>{const splash=$("splash");splash.classList.add("splash-hide");window.setTimeout(()=>splash.remove(),450);},950);
startAuthentication();
