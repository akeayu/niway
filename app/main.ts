import { Capacitor, registerPlugin } from "@capacitor/core";
import { CapacitorSQLite } from "@capacitor-community/sqlite";
import { CapacitorSqliteDatabase, applyAsyncMigrations, type AsyncSqlMigration } from "../src/storage/capacitor.js";
import { AndroidKeystoreSecretProvider, emitNativeSmokeMarker } from "../src/security/android-keystore.js";
import { AndroidLocalOwnerVault } from "../src/security/android-owner-vault.js";
import { niwayMigrationBridge, verifyNiwayMigrationJournalNativeBridge } from "../src/security/niway-migration-android.js";
import { NiwayMigrationService } from "../src/security/niway-migration.js";
import { AndroidSecureSessionVault } from "../src/security/android-session-vault.js";
import { canInitializeLocalFinanceDatabase, resolveMyfinStartupMode } from "../src/platform/startup-mode.js";
import type { HttpMyfinApiClient } from "../src/platform/http-client.js";
import type { PublicProfile } from "../src/platform/backend-contracts.js";
import { FinanceService, type FinanceAccount, type FinanceEntity, type FinanceAccountType, type FinanceTransaction, type FinanceAccountBalance, type FinancialSummary } from "../src/finance/finance-service.js";
import { BudgetService } from "../src/finance/budget-service.js";
import { BusinessVaultService, type LocalBusinessProfile, type OpenBusinessVault } from "../src/finance/business-vault.js";
import { daysInEthiopianMonth, ethiopianToGregorian, gregorianToEthiopian } from "../src/calendar/ethiopian.js";
import { calendarDateToGregorian, calendarMonthNames, formatCalendarDate, formatEthiopianDate } from "../src/calendar/ethiopian-locale.js";
import { compareDailyPractice, compareStrategicObjectives, reportingRange, trailingReportingMonths, validateFiveYearPlan, type StrategicPlan } from "../src/reports/reporting-periods.js";
import { buildFiveYearStrategicCalendar, strategicCalendarPeriod } from "../src/calendar/strategic-calendar.js";
import { MYFIN_APP_ECOSYSTEM } from "../src/integration/app-ecosystem.js";
import { SUBSCRIPTION_CATALOG } from "../src/subscriptions/catalog.js";
import type { CalendarSystem } from "../src/ledger/ledger.js";
import migration001 from "../migrations/001_finance_and_outbox.sql?raw";
import migration002 from "../migrations/002_outbox_leases.sql?raw";
import migration003 from "../migrations/003_finance_command_receipts.sql?raw";
import migration004 from "../migrations/004_account_lifecycle.sql?raw";
import migration005 from "../migrations/005_budgets_goals_settings.sql?raw";
import migration006 from "../migrations/006_business_vault_registry.sql?raw";
import migration007 from "../migrations/007_chart_of_accounts_hierarchy.sql?raw";
import migration008 from "../migrations/008_accounting_audit_events.sql?raw";
import migration009 from "../migrations/009_legacy_entity_book_mapping.sql?raw";
import migration010 from "../migrations/010_accounting_uow_and_posting_guards.sql?raw";


const LOCAL_PERSONAL_DATABASE = "myfin_finance_v2";
async function emitAcceptanceMarker(message: "MYFIN_FULL_APP_ACCEPTANCE:FIRST_INSTALL_PASS" | "MYFIN_FULL_APP_ACCEPTANCE:PROCESS_RESTART_PASS" | "MYFIN_FULL_APP_ACCEPTANCE:FAIL"): Promise<void> {
  try { await emitNativeSmokeMarker(message); } catch { /* CI marker failure is reported by the bounded acceptance timeout. */ }
}

const FINANCE_MIGRATIONS: readonly AsyncSqlMigration[] = [
  {id:"001_finance_and_outbox.sql",sql:migration001},
  {id:"002_outbox_leases.sql",sql:migration002},
  {id:"003_finance_command_receipts.sql",sql:migration003},
  {id:"004_account_lifecycle.sql",sql:migration004},
  {id:"005_budgets_goals_settings.sql",sql:migration005},
  {id:"006_business_vault_registry.sql",sql:migration006},
  {id:"007_chart_of_accounts_hierarchy.sql",sql:migration007},
  {id:"008_accounting_audit_events.sql",sql:migration008},
  {id:"009_legacy_entity_book_mapping.sql",sql:migration009},
  {id:"010_accounting_uow_and_posting_guards.sql",sql:migration010}
];

type EntryType = "income" | "expense" | "transfer";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const state: { page: string; entity: FinanceEntity; filter: string; selectedTransactionId: string | null; accounts: readonly FinanceAccount[]; accountBalances: readonly FinanceAccountBalance[]; financialSummary: readonly FinancialSummary[]; entries: readonly FinanceTransaction[]; service: FinanceService | null; budgetService: BudgetService | null; settingsDb: any; categories: { income: string[]; expense: string[] }; calendarSystem: CalendarSystem; ready: boolean } = {
  page: "dashboard", entity: "personal", filter: "all", selectedTransactionId: null, accounts: [], accountBalances: [], financialSummary: [], entries: [], service: null, budgetService: null, settingsDb: null,
  categories: { income: ["ደመወዝ", "ሽያጭ", "የአገልግሎት ገቢ", "ወለድ", "ሌሎች ገቢዎች"], expense: ["ምግብ", "ትራንስፖርት", "መኖሪያ", "ጤና", "ትምህርት", "ደመወዝ", "መገልገያ", "ሌሎች ወጪዎች"] },
  calendarSystem: "ETHIOPIAN", ready: false
};
const labels: Record<string,string> = { dashboard:"ዋና", transactions:"ግብይቶች", accounts:"ሂሳቦች", accountDetail:"Account details", budgets:"በጀት", reports:"ሪፖርቶች", settings:"ቅንብሮች", profile:"Profile", subscriptions:"Subscriptions", about:"About", transactionDetail:"Transaction details" };
let pendingTransactionKey: string | null = null;
let pendingCategoryType: "income" | "expense" = "income";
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
  const select=$<HTMLSelectElement>("entryCategory");
  select.innerHTML='<option value="" disabled selected>ምድብ ይምረጡ</option>'+state.categories[type].map(value=>'<option value="'+escapeHtml(value)+'">'+escapeHtml(value)+'</option>').join("")+'<option value="__add_new__">＋ አዲስ ምድብ ጨምር / Add new</option>';
  // Never preselect a category: the user must choose it for each new transaction.
  select.value="";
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
function displayDate(iso:string,calendar:CalendarSystem=state.calendarSystem) {
  const parts=iso.split("-").map(Number);
  if(parts.length!==3)return iso;
  const date={year:parts[0]!,month:parts[1]!,day:parts[2]!},locale=$<HTMLSelectElement>("language").value==="en"?"en":"am";
  return calendar==="ETHIOPIAN"?formatEthiopianDate(gregorianToEthiopian(date),locale):formatCalendarDate(date,"GREGORIAN",locale);
}
function applyLanguage(language: "am"|"en") {
  document.documentElement.lang=language==="am"?"am":"en";
  const translations: Record<string,string> = {
    "Application":"መተግበሪያ",
    "Save CSV":"CSV ያስቀምጡ",
    "Save Excel (.xlsx)":"Excel (.xlsx) ያስቀምጡ",
    "Save PDF":"PDF ያስቀምጡ","Print report":"ሪፖርቱን ያትሙ",
    "Choose a destination in Android Files. NIWAY confirms the export only after the selected file has been written successfully.":"በAndroid Files ውስጥ የማስቀመጫ ቦታ ይምረጡ። ንዋይ ፋይሉ በተሳካ ሁኔታ ከተጻፈ በኋላ ብቻ ማስቀመጡን ያረጋግጣል።",
    "INTELLIGENCE":"ብልህነት","BEYOND":"ከዚያ በላይ","ACCOUNTING":"ሒሳብ አያያዝ",
    "◈ PRIVATE FINANCIAL SYSTEM":"◈ የግል የፋይናንስ ሥርዓት","MATRIX / FINANCE OS":"ማትሪክስ / የፋይናንስ ስርዓተ ክወና",
    "PERSONAL FINANCE INTELLIGENCE":"የግል ፋይናንስ ብልህነት","SYS / 001":"ስርዓት / 001",
    "Secure financial workspace":"ደህንነቱ የተጠበቀ የፋይናንስ የሥራ ቦታ","Sign in to NIWAY":"ወደ ንዋይ ይግቡ","Access your encrypted financial workspace.":"የተመሰጠረውን የፋይናንስ የሥራ ቦታዎን ይክፈቱ።","Login":"ግባ","Register":"ይመዝገቡ","Email address":"የኢሜይል አድራሻ","Password":"የይለፍ ቃል","Sign in":"ግባ","Forgot password?":"የይለፍ ቃል ረስተዋል?","Full name":"ሙሉ ስም","Account type":"የመለያ አይነት","Personal":"የግል","Organization":"ድርጅት","Create account":"መለያ ይፍጠሩ","Verify email and continue":"ኢሜይል አረጋግጠው ይቀጥሉ","Request recovery code":"የመልሶ ማግኛ ኮድ ይጠይቁ","Reset password":"የይለፍ ቃል ይቀይሩ","Net worth · ETB":"ጠቅላላ ሀብት · ETB","Profile":"መገለጫ","Subscriptions":"የደንበኝነት እቅዶች","About":"ስለ ንዋይ","Financial reports":"የፋይናንስ ሪፖርቶች","Create budget":"በጀት ይፍጠሩ","Create savings goal":"የቁጠባ ግብ ይፍጠሩ","Security":"ደህንነት","Manage subscription":"የደንበኝነት እቅድ ያስተዳድሩ","About NIWAY":"ስለ ንዋይ","Personal profile":"የግል መገለጫ","Organization profile":"የድርጅት መገለጫ","Display name":"የሚታይ ስም","Phone number":"ስልክ ቁጥር","Language preference":"የቋንቋ ምርጫ","Save personal profile":"የግል መገለጫ ያስቀምጡ","NIWAY subscriptions":"የንዋይ ደንበኝነት እቅዶች","Available subscription modes":"ያሉ የደንበኝነት አይነቶች","Income and expense comparison":"የገቢና ወጪ ንጽጽር","Transactions by category":"ግብይቶች በምድብ","WORKSPACE / የሥራ ቦታ":"የሥራ ቦታ / WORKSPACE","Overview · ዋና ገጽ":"ዋና ገጽ · Overview","Transactions · ግብይቶች":"ግብይቶች · Transactions","Accounts · ሂሳቦች":"ሂሳቦች · Accounts","Budgets · በጀት":"በጀት · Budgets","Reports · ሪፖርቶች":"ሪፖርቶች · Reports","MANAGEMENT / አስተዳደር":"አስተዳደር / MANAGEMENT","Profile · መገለጫ":"መገለጫ · Profile","Settings · ቅንብሮች":"ቅንብሮች · Settings","LOCAL VAULT":"የአካባቢ ማከማቻ","ENCRYPTED · ACTIVE":"የተመሰጠረ · ንቁ","NIWAY MATRIX":"ንዋይ ማትሪክስ","PRIVATE BY DESIGN":"በንድፍ የግል ጥበቃ","SQLCipher":"SQLCipher","Android Keystore":"Android Keystore","WELCOME TO NIWAY · FINANCIAL INTELLIGENCE":"እንኳን ወደ ንዋይ በደህና መጡ · የፋይናንስ ብልህ መፍትሔ","የይለፍ ቃል · Password":"የይለፍ ቃል","SHOW":"አሳይ","HIDE":"ደብቅ","የይለፍ ቃል ያረጋግጡ · Confirm password":"የይለፍ ቃል ያረጋግጡ","NIWAY MATRIX · BLACK":"ንዋይ ማትሪክስ · ጥቁር"
  };
  Object.assign(translations,{
    "Posting":"የሚለጥፍ ሁኔታ","Account details":"የሂሳብ ዝርዝር","Back to chart of accounts":"ወደ ሂሳቦች መዋቅር ተመለስ","Balance":"ቀሪ ሂሳብ","Parent":"ወላጅ","Child accounts":"ንዑስ ሂሳቦች","Top level":"ከፍተኛ ደረጃ","Yes":"አዎ","Grouping only":"የማደራጃ ሂሳብ ብቻ","No parent · top level":"ወላጅ የለም · ከፍተኛ ደረጃ","New child account":"አዲስ ንዑስ ሂሳብ","No posted ledger activity.":"የተመዘገበ የሒሳብ እንቅስቃሴ የለም።",
    "Review balance, hierarchy and posted ledger activity. Account IDs and posted entries remain preserved.":"ቀሪ ሂሳብን፣ ተዋረድንና የተመዘገቡ የሒሳብ እንቅስቃሴዎችን ይመልከቱ። የሂሳብ መለያዎችና የተመዘገቡ ግቤቶች ይጠበቃሉ።",
    "Edit account":"ሂሳብ ያርትዑ","Account code":"የሂሳብ ኮድ","Account name":"የሂሳብ ስም",
    "Parent account":"የወላጅ ሂሳብ","Normal balance":"መደበኛ ቀሪ ሂሳብ","Debit":"ዴቢት","Credit":"ክሬዲት",
    "Posting account":"ግብይት የሚቀበል ሂሳብ","Save changes":"ለውጦችን ያስቀምጡ","Create child account":"ንዑስ ሂሳብ ይፍጠሩ","Posted ledger activity":"የተመዘገቡ የሒሳብ እንቅስቃሴዎች"
  });
  Object.assign(translations,{
    "Secure finance. Clear decisions.":"ደህንነቱ የተጠበቀ ፋይናንስ። ግልጽ ውሳኔዎች።",
    "Organization legal name":"የድርጅቱ ሕጋዊ ስም","Organization display name":"የድርጅቱ መጠሪያ ስም","Registration number (optional)":"የምዝገባ ቁጥር (አማራጭ)","Create secure account":"ደህንነቱ የተጠበቀ መለያ ይፍጠሩ","Verification challenge":"የማረጋገጫ ጥያቄ መለያ","Email verification code":"የኢሜይል ማረጋገጫ ኮድ","Account email":"የመለያ ኢሜይል","Challenge ID":"የጥያቄ መለያ","One-time code":"አንድ ጊዜ የሚሰራ ኮድ","New password":"አዲስ የይለፍ ቃል",
    "We will send a time-limited recovery code if the account and delivery channel can be verified. This response will not reveal whether an account exists.":"መለያውና የመላኪያ መንገዱ ከተረጋገጡ ጊዜያዊ የመልሶ ማግኛ ኮድ እንልካለን። ይህ ምላሽ መለያው መኖሩን አያሳውቅም።",
    "Account sessions are encrypted with the Android Keystore.":"የመለያ ክፍለ ጊዜዎች በAndroid Keystore ይመሰጠራሉ።",
    "Create budgets and savings targets, then track actual progress from posted ledger transactions.":"በጀትና የቁጠባ ግቦችን ይፍጠሩ፤ ከተመዘገቡ የሒሳብ ግብይቶች ጋር እውነተኛ እድገትን ይከታተሉ።",
    "Create budget":"በጀት ይፍጠሩ","Budget name":"የበጀት ስም","Expense category":"የወጪ ምድብ","Budget amount (ETB)":"የበጀት መጠን (ETB)","Period start":"የመጀመሪያ ቀን","Period end":"የመጨረሻ ቀን","Save budget":"በጀት ያስቀምጡ","Active budgets":"ንቁ በጀቶች","Goal name":"የግብ ስም","Target amount (ETB)":"የዒላማ መጠን (ETB)","Target date (optional)":"የዒላማ ቀን (አማራጭ)","Savings goals":"የቁጠባ ግቦች",
    "Live summaries calculated from posted NIWAY ledger transactions in the selected workspace.":"በተመረጠው የሥራ ቦታ ከተመዘገቡ የንዋይ ግብይቶች የሚሰሉ የቀጥታ ማጠቃለያዎች።",
    "Total income":"ጠቅላላ ገቢ","Total expenses":"ጠቅላላ ወጪ","Net cash movement":"የተጣራ የገንዘብ እንቅስቃሴ","Posted transactions":"የተመዘገቡ ግብይቶች","Income":"ገቢ","Expenses":"ወጪዎች",
    "Configure your NIWAY workspace and security preferences.":"የንዋይ የሥራ ቦታዎንና የደህንነት ምርጫዎን ያዋቅሩ።",
    "NIWAY protects financial records with SQLCipher and Android Keystore. Account sessions are stored in a separate encrypted Keystore vault. Recovery of account credentials does not replace the local database encryption key.":"ንዋይ የፋይናንስ መዝገቦችን በSQLCipher እና Android Keystore ይጠብቃል። የመለያ ክፍለ ጊዜዎች በተለየ የተመሰጠረ Keystore ውስጥ ይቀመጣሉ። የመለያ ማግኛ የአካባቢያዊ ዳታቤዝ ቁልፍን አይተካም።",
    "Manage your personal identity and organization access.":"የግል መለያዎንና የድርጅት መዳረሻዎን ያስተዳድሩ።","Organization ID":"የድርጅት መለያ","Refresh organization":"የድርጅት መረጃን ያድሱ","Legal name":"ሕጋዊ ስም","Organization members":"የድርጅት አባላት","Invite a member":"አባል ይጋብዙ","Member email":"የአባሉ ኢሜይል","Role":"ሚና","Finance manager":"የፋይናንስ አስተዳዳሪ","Member":"አባል","Viewer":"ተመልካች","Administrator":"አስተዳዳሪ","Send invitation":"ግብዣ ይላኩ","Settings and configuration":"ቅንብሮችና ውቅር","Sign out":"ውጣ",
    "Compare subscription features, current entitlements and account limits.":"የደንበኝነት ባህሪያትን፣ የአሁኑን መብቶችና የመለያ ገደቦችን ያነጻጽሩ።","Loading current subscription…":"የአሁኑ ደንበኝነት እየተጫነ ነው…","Plan comparison · የእቅድ ንጽጽር":"የእቅድ ንጽጽር · Plan comparison",
    "Personal · Business · Enterprise":"የግል · ንግድ · ትልቅ ድርጅት","NIWAY is an Ethiopia-first financial management platform for individuals, businesses and organizations.":"ንዋይ ለግለሰቦች፣ ለንግዶችና ለድርጅቶች የተዘጋጀ ኢትዮጵያን ቅድሚያ የሚሰጥ የፋይናንስ መድረክ ነው።",
    "It combines encrypted on-device financial records, double-entry accounting, budgeting, savings goals, financial reports and governed organization access.":"በመሣሪያው ላይ የተመሰጠሩ መዝገቦችን፣ ድርብ ግቤት ሒሳብ አያያዝን፣ በጀትን፣ የቁጠባ ግቦችን፣ ሪፖርቶችንና የተቆጣጠረ የድርጅት መዳረሻን ያጣምራል።",
    "Product":"ምርት","Application package":"የመተግበሪያ ጥቅል","Base currency":"መሠረታዊ ገንዘብ","Data protection":"የውሂብ ጥበቃ","Privacy and security":"ግላዊነትና ደህንነት",
    "Financial records are encrypted on the Android device. Account identity and organization access are verified by the NIWAY API. Account password recovery does not replace the encrypted local database key.":"የፋይናንስ መዝገቦች በAndroid መሣሪያ ላይ ይመሰጠራሉ። የመለያ ማንነትና የድርጅት መዳረሻ በንዋይ API ይረጋገጣሉ። የይለፍ ቃል ማግኛ የአካባቢያዊ የተመሰጠረ ዳታቤዝ ቁልፍን አይተካም።","Back to profile":"ወደ መገለጫ ተመለስ"
  });
  Object.assign(translations,{
    "ንብረቶች · ASSETS":"ንብረቶች","ዕዳዎች · LIABILITIES":"ዕዳዎች","ካፒታል · EQUITY":"ካፒታል","ገቢ · INCOME":"ገቢ","ወጪ · EXPENSES":"ወጪ",
    "ቋንቋ · Language":"ቋንቋ","የቀን አቆጣጠር · Calendar":"የቀን አቆጣጠር","ገጽታ · Appearance":"ገጽታ","ምድብ · Category":"ምድብ","የግብይት ቀን · Date":"የግብይት ቀን","Light · ብርሃን":"ብርሃን","Dark · ጨለማ":"ጨለማ","G.C. · Gregorian":"ግሪጎሪያን",
    "Free":"ነፃ","Personal Pro":"የግል ፕሮ","Business Pro":"የንግድ ፕሮ","Enterprise":"ትልቅ ድርጅት","IROKA Intelligence":"የIROKA ብልህነት",
    "everyone":"ሁሉም","personal":"የግል","business":"ንግድ","enterprise":"ትልቅ ድርጅት","optional":"አማራጭ","Feature":"ባህሪ","Limits:":"ገደቦች:","Price not configured":"ዋጋ አልተወሰነም",
    "Personal finance dashboard":"የግል ፋይናንስ ዳሽቦርድ","Income and expense tracking":"ገቢና ወጪ ክትትል","Basic accounts and transaction history":"መሠረታዊ ሂሳቦችና የግብይት ታሪክ","Essential financial summaries":"አስፈላጊ የፋይናንስ ማጠቃለያዎች","Encrypted offline finance storage":"የተመሰጠረ ከመስመር ውጭ የፋይናንስ ማከማቻ","Basic data export":"መሠረታዊ የውሂብ ማውጣት","Advanced budgets and savings goals":"የላቁ በጀቶችና የቁጠባ ግቦች","Unlimited transaction history":"ያልተገደበ የግብይት ታሪክ","Advanced cash-flow and spending reports":"የላቁ የገንዘብ ፍሰትና የወጪ ሪፖርቶች","Recurring transactions and reminders":"ተደጋጋሚ ግብይቶችና አስታዋሾች","Expanded export and backup controls":"የተሻሻሉ የማውጣትና የምትኬ ቁጥጥሮች","Priority support":"ቅድሚያ ያለው ድጋፍ",
    "Organization profile and business workspace":"የድርጅት መገለጫና የንግድ የሥራ ቦታ","Business accounts and cash-flow reporting":"የንግድ ሂሳቦችና የገንዘብ ፍሰት ሪፖርት","Team invitations and role-based access":"የቡድን ግብዣዎችና በሚና የተመሠረተ መዳረሻ","Budget controls and approval-ready workflows":"የበጀት ቁጥጥርና ለማጽደቅ የተዘጋጁ ሂደቶች","Customer, supplier and category dimensions":"የደንበኛ፣ አቅራቢና ምድብ መለያዎች","Business statements and exports":"የንግድ መግለጫዎችና የውሂብ ማውጫዎች","Expanded IROKA business insights":"የተሻሻሉ የIROKA የንግድ ግንዛቤዎች",
    "Multi-entity organization management":"ባለብዙ አካል የድርጅት አስተዳደር","Centralized administration and policy controls":"ማዕከላዊ አስተዳደርና የፖሊሲ ቁጥጥር","Granular roles and access governance":"ዝርዝር ሚናዎችና የመዳረሻ አስተዳደር","Audit and compliance reporting":"የኦዲትና የተገዢነት ሪፖርቶች","Enterprise integration and API controls":"የድርጅት ውህደትና API ቁጥጥሮች","Priority support and managed onboarding":"ቅድሚያ ድጋፍና የተቆጣጠረ ማስጀመር",
    "Optional intelligence package separate from NIWAY core":"ከንዋይ ዋና ምርት የተለየ አማራጭ የብልህነት ጥቅል","Consent-based financial summaries and cash-flow analysis":"በፈቃድ የሚመሠረቱ የፋይናንስ ማጠቃለያዎችና የገንዘብ ፍሰት ትንተና","Budget and spending insights":"የበጀትና የወጪ ግንዛቤዎች","Transaction categorization proposals":"የግብይት ምደባ ሐሳቦች","Owner-approved recommendations":"በባለቤት የተፈቀዱ ምክረ ሐሳቦች","No autonomous ledger posting or money movement":"ያለ ፈቃድ የሒሳብ መዝገብ ማስገባት ወይም ገንዘብ ማንቀሳቀስ የለም",
    "Subscription status not connected":"የደንበኝነት ሁኔታ አልተገናኘም","The catalogue and comparison above are available offline. A server-confirmed plan, renewal date and payment state require the NIWAY API.":"የእቅዶች ዝርዝርና ንጽጽር ከመስመር ውጭ ይታያሉ። የተረጋገጠ እቅድ፣ የእድሳት ቀንና የክፍያ ሁኔታ የንዋይ API ይፈልጋሉ።","Checkout is disabled until a billing provider and verified prices are configured.":"የክፍያ አቅራቢና የተረጋገጡ ዋጋዎች እስኪዋቀሩ ድረስ ክፍያ አይነቃም።","Checkout unavailable until billing is configured.":"የክፍያ ስርዓት እስኪዋቀር ድረስ ግዢ አይገኝም።","Continue to checkout":"ወደ ክፍያ ይቀጥሉ","Cancel renewal":"እድሳት ይሰርዙ","Current subscription:":"የአሁኑ ደንበኝነት:","Status:":"ሁኔታ:","Renewal:":"እድሳት:","No budgets have been created in this workspace.":"በዚህ የሥራ ቦታ ምንም በጀት አልተፈጠረም።","No savings goals have been created in this workspace.":"በዚህ የሥራ ቦታ ምንም የቁጠባ ግብ አልተፈጠረም።","Contribution (ETB)":"መዋጮ (ETB)","Add contribution":"መዋጮ ያክሉ","No target date":"የዒላማ ቀን የለም","Unable to load subscription details.":"የደንበኝነት ዝርዝሮችን መጫን አልተቻለም።"
  });
  Object.assign(translations,{
    "Everything in Free":"ሁሉንም የነፃ እቅድ ባህሪያት","Everything in Business Pro":"ሁሉንም የBusiness Pro ባህሪያት",
    "Ethiopian":"ኢትዮጵያ","Gregorian":"ግሪጎሪያን","Add new":"አዲስ ያክሉ","Category name":"የምድብ ስም",
    "workspaces":"የሥራ ቦታዎች","accounts":"ሂሳቦች","monthly transactions":"ወርሃዊ ግብይቶች","report history months":"የሪፖርት ታሪክ ወራት","iroka requests":"የIROKA ጥያቄዎች","organization members":"የድርጅት አባላት","Unlimited":"ያልተገደበ",
    "UI preview build":"የቅድመ እይታ ግንባታ","Empty encrypted workspace":"ባዶ የተመሰጠረ የሥራ ቦታ","system setup, not sample transactions":"የስርዓት መነሻ ቅንብር እንጂ የሙከራ ግብይቶች አይደሉም","Do not enter real financial records.":"እውነተኛ የፋይናንስ መዝገቦችን አያስገቡ።"
  });
  Object.assign(translations,{
    "Owner display name":"የባለቤት ሙሉ ስም","Local unlock passphrase":"የይለፍ ቃል","Confirm passphrase":"የይለፍ ሐረጉን ያረጋግጡ","Create encrypted local vault":"የተመሰጠረ የአካባቢ ማከማቻ ይፍጠሩ","Unlock NIWAY":"ንዋይ ይክፈቱ","Incorrect passphrases do not open the database. Repeated failures are temporarily throttled.":"የተሳሳተ የይለፍ ሐረግ ዳታቤዙን አይከፍትም። ተደጋጋሚ ስህተቶች ለጊዜው ይገደባሉ።",
    "Add or change photo":"ፎቶ ያክሉ ወይም ይቀይሩ","Remove photo":"ፎቶ ያስወግዱ","PNG, JPG or WebP · maximum 2 MB · stored encrypted on this device":"PNG፣ JPG ወይም WebP · ከ2 MB በታች · በዚህ መሣሪያ ተመስጥሮ ይቀመጣል","Sign in for online services":"ለመስመር ላይ አገልግሎቶች ይግቡ","Local profile saved on this device.":"የአካባቢ መገለጫው በዚህ መሣሪያ ተቀምጧል።","Choose a profile image no larger than 2 MB.":"ከ2 MB ያልበለጠ የመገለጫ ፎቶ ይምረጡ።","Only PNG, JPG and WebP images are supported.":"PNG፣ JPG እና WebP ምስሎች ብቻ ይደገፋሉ።","Your local profile photo was saved securely.":"የአካባቢ መገለጫ ፎቶዎ በደህንነት ተቀምጧል።","Profile photo removed.":"የመገለጫ ፎቶው ተወግዷል。",
    "Member invitations require an online sign-in.":"የአባል ግብዣ የመስመር ላይ መግቢያ ይፈልጋል።","Organization profile saved.":"የድርጅት መገለጫው ተቀምጧል።","Invitation sent.":"ግብዣው ተልኳል።","Unlocking encrypted finance data…":"የተመሰጠረው የፋይናንስ ውሂብ እየተከፈተ ነው…","Opening encrypted workspace…":"የተመሰጠረው የሥራ ቦታ እየተከፈተ ነው…","Reverse":"መልሶ ይመዝግቡ","This creates an immutable correction entry; the original record will remain in the ledger. Continue?":"ይህ የማይለወጥ የማስተካከያ መዝገብ ይፈጥራል፤ የመጀመሪያው መዝገብ በሒሳብ መዝገቡ ውስጥ ይቆያል። ይቀጥሉ?","Correction reversal posted. The original record remains unchanged.":"የማስተካከያ ተቃራኒ መዝገብ ተመዝግቧል። የመጀመሪያው መዝገብ አልተቀየረም።",
    "Sign in to NIWAY":"ወደ ንዋይ ይግቡ","Access your encrypted finance workspace.":"ወደ የተመሰጠረው የፋይናንስ የሥራ ቦታዎ ይግቡ።","Login":"ግባ","Register":"ይመዝገቡ","Email address":"የኢሜይል አድራሻ","Password":"የይለፍ ቃል","Sign in":"ይግቡ","Forgot password?":"የይለፍ ቃል ረሱ?","Personal profile":"የግል መገለጫ","Display name":"የሚታይ ስም","Phone number":"ስልክ ቁጥር","Language preference":"የቋንቋ ምርጫ","Save personal profile":"የግል መገለጫ ያስቀምጡ","Manage your personal identity and organization access.":"የግል መለያዎንና የድርጅት መዳረሻዎን ያስተዳድሩ።","Your encrypted local finance records remain on this device. Sign in only to continue this online action.":"የተመሰጠሩ የአካባቢ የፋይናንስ መዝገቦችዎ በዚህ መሣሪያ ላይ ይቆያሉ። ይህን የመስመር ላይ ተግባር ለመቀጠል ብቻ ይግቡ።","Online services are not configured in this build.":"የመስመር ላይ አገልግሎቶች በዚህ ግንባታ አልተዋቀሩም።","The online request could not be completed.":"የመስመር ላይ ጥያቄውን ማጠናቀቅ አልተቻለም።","Enter a display name with at least two characters.":"ቢያንስ ሁለት ፊደላት ያሉትን ስም ያስገቡ።","Load the organization before saving its profile.":"የድርጅት መገለጫውን ከማስቀመጥዎ በፊት ድርጅቱን ያስገቡ።","Load the organization before inviting members.":"አባላትን ከመጋበዝዎ በፊት ድርጅቱን ያስገቡ።","Only NIWAY app transactions can be corrected here.":"እዚህ የንዋይ መተግበሪያ ግብይቶችን ብቻ ማስተካከል ይቻላል።","This transaction already has a posted correction reversal.":"ይህ ግብይት አስቀድሞ የተመዘገበ የማስተካከያ ተቃራኒ መዝገብ አለው።"
  });
  Object.assign(translations,{
    "Financial reports":"የፋይናንስ ሪፖርቶች","Income and expense comparison":"የገቢና ወጪ ንጽጽር","Transactions by category":"ግብይቶች በምድብ","Security":"ደህንነት","Profile":"መገለጫ","Subscriptions":"ደንበኝነት","About":"ስለ","Lock vault":"ማከማቻ ቆልፍ","Local unlock PIN":"የአካባቢ መክፈቻ ፒን","Set or change a 6–12 digit PIN while the vault is unlocked. Its verifier is protected by an Android Keystore HMAC key and shares the vault's throttling policy.":"ማከማቻው ክፍት ሳለ ከ6–12 አሃዝ ያለውን ፒን ያዘጋጁ ወይም ይቀይሩ። ማረጋገጫው በAndroid Keystore HMAC ቁልፍ ይጠበቃል።",    "Local PIN · 6–12 digits":"የአካባቢ ፒን · 6–12 አሃዞች","Unlock with PIN":"በፒን ይክፈቱ","Use passphrase instead":"በምትክ የይለፍ ሐረግ ይጠቀሙ","New PIN":"አዲስ ፒን","Confirm PIN":"ፒኑን ያረጋግጡ","Save local PIN":"የአካባቢ ፒን ያስቀምጡ","Enable biometric unlock":"በባዮሜትሪክ መክፈቻ ያንቁ","Disable biometric unlock":"በባዮሜትሪክ መክፈቻ ያቦዝኑ","Unlock with fingerprint":"በጣት አሻራ ይክፈቱ","Financial pulse · የፋይናንስ ሁኔታ":"የፋይናንስ ሁኔታ","Category donut":"የወጪ ምድብ ዶናት ገበታ","Income vs expense":"ገቢ ከወጪ ጋር","Monthly cash flow":"ወርሃዊ የገንዘብ ፍሰት","Spending mix · የወጪ ድርሻ":"የወጪ ድርሻ","No expense data yet.":"ገና የወጪ መረጃ የለም።","No posted activity yet.":"ገና የተመዘገበ እንቅስቃሴ የለም።","Income":"ገቢ","Expense":"ወጪ","CATEGORIES":"ምድቦች","Strong biometric authentication is not enrolled or available on this device.":"ጠንካራ ባዮሜትሪክ ማረጋገጫ በዚህ መሣሪያ ላይ አልተመዘገበም ወይም አይገኝም።"
  });
  Object.assign(translations,{
    "Settings":"ቅንብሮች","Security":"ደህንነት","Sign out":"ውጣ","Light":"ብርሃን","Dark":"ጨለማ",
    "NIWAY protects financial records with SQLCipher and Android Keystore. Account sessions are stored in a separate encrypted Keystore vault. Recovery of account credentials does not replace the local database encryption key.":"ንዋይ የፋይናንስ መዝገቦችን በSQLCipher እና Android Keystore ይጠብቃል። የመለያ ክፍለ ጊዜዎች በተለየ የተመሰጠረ Keystore ውስጥ ይቀመጣሉ። የመለያ ማግኛ የአካባቢያዊ ዳታቤዝ ቁልፍን አይተካም።",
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
    "Close":"ዝጋ","NIWAY splash screen":"የንዋይ መክፈቻ ማያ","NIWAY logo":"የንዋይ አርማ",
    "LIVE":"ቀጥታ","double-entry ledger":"ድርብ ግቤት የሒሳብ መዝገብ",
    "Registration number (optional)":"የምዝገባ ቁጥር (አማራጭ)"
  });
  Object.assign(translations,{
    "Every new user starts with a personal account. Register a business separately after signing in.":"እያንዳንዱ አዲስ ተጠቃሚ በግል ሂሳብ ይጀምራል። ከገቡ በኋላ ንግድዎን በተለየ ሂደት ያስመዝግቡ።"
  });
  Object.assign(translations,{
    "Create your NIWAY account":"የንዋይ መለያዎን ይፍጠሩ","Recover your account":"መለያዎን መልሰው ያግኙ",
    "Verify your email":"ኢሜይልዎን ያረጋግጡ","Enter the one-time code sent to your email.":"ወደ ኢሜይልዎ የተላከውን የአንድ ጊዜ ኮድ ያስገቡ።",
    "Complete secure account recovery.":"የመለያዎን ደህንነቱ የተጠበቀ መልሶ ማግኛ ያጠናቅቁ።",
    "Access your NIWAY financial workspace.":"የንዋይ የፋይናንስ የሥራ ቦታዎን ይክፈቱ።",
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
    "Use my personal NIWAY password":"የግል ንዋይ የይለፍ ቃሌን ተጠቀም",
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
    "Configure your NIWAY workspace and security preferences.":"የንዋይ የሥራ ቦታዎንና የደህንነት ምርጫዎን ያዋቅሩ።",
    "NIWAY protects financial records with SQLCipher and Android Keystore. Account sessions are stored in a separate encrypted Keystore vault. Recovery of account credentials does not replace the local database encryption key.":"ንዋይ የፋይናንስ መዝገቦችን በSQLCipher እና Android Keystore ይጠብቃል። የመለያ ክፍለ ጊዜዎች በተለየ የተመሰጠረ Keystore ውስጥ ይቀመጣሉ። የመለያ ማግኛ የአካባቢ ዳታቤዝ ቁልፍን አይተካም።",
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
    "NIWAY is an Ethiopia-first financial management platform for individuals, businesses and organizations.":"ንዋይ ለግለሰቦች፣ ለንግዶችና ለድርጅቶች የተዘጋጀ ኢትዮጵያን ቅድሚያ የሚሰጥ የፋይናንስ መድረክ ነው።",
    "It combines encrypted on-device financial records, double-entry accounting, budgeting, savings goals, financial reports and governed organization access.":"በመሣሪያው ላይ የተመሰጠሩ መዝገቦችን፣ ድርብ ግቤት ሒሳብ አያያዝን፣ በጀትን፣ የቁጠባ ግቦችን፣ ሪፖርቶችንና የተቆጣጠረ የድርጅት መዳረሻን ያጣምራል።",
    "Product":"ምርት",
    "Application package":"የመተግበሪያ ጥቅል",
    "Data protection":"የውሂብ ጥበቃ",
    "Privacy and security":"ግላዊነትና ደህንነት",
    "Financial records are encrypted on the Android device. Account identity and organization access are verified by the NIWAY API. Account password recovery does not replace the encrypted local database key.":"የፋይናንስ መዝገቦች በAndroid መሣሪያ ላይ ይመሰጠራሉ። የመለያ ማንነትና የድርጅት መዳረሻ በንዋይ API ይረጋገጣሉ። የይለፍ ቃል ማግኛ የአካባቢያዊ የተመሰጠረ ዳታቤዝ ቁልፍን አይተካም።",
    "Back to profile":"ወደ መገለጫ ተመለስ"
  });
  Object.assign(translations,{
    "ንዋይ — የገንዘብ አስተዳደር":"ንዋይ — የገንዘብ አስተዳደር",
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
    "This business uses the personal NIWAY password.":"ይህ ንግድ የግል ንዋይ የይለፍ ቃልን ይጠቀማል።",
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
    "The catalogue and comparison above are available offline. A server-confirmed plan, renewal date and payment state require the NIWAY API.": "ከላይ ያለው የእቅድ ዝርዝርና ንጽጽር ከመስመር ውጭ ይገኛሉ። በአገልጋይ የተረጋገጠ እቅድ፣ የእድሳት ቀንና የክፍያ ሁኔታ የንዋይ API ያስፈልጋቸዋል።",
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
    "Unable to unlock NIWAY.": "ንዋይ መክፈት አልተቻለም።",
    "Email verification failed.": "የኢሜይል ማረጋገጫው አልተሳካም።",
    "Registration failed.": "ምዝገባው አልተሳካም።",
    "Recovery request failed.": "የመልሶ ማግኛ ጥያቄው አልተሳካም።",
    "Password reset completed. Sign in with your new password. Your encrypted local database key is unchanged.": "የይለፍ ቃሉ ተቀይሯል። በአዲሱ የይለፍ ቃል ይግቡ። የአካባቢው የተመሰጠረ ዳታቤዝ ቁልፍ አልተቀየረም።",
    "Account recovery failed.": "የመለያ መልሶ ማግኛው አልተሳካም።",
    "Local owner enrollment failed.": "የአካባቢ ባለቤት ምዝገባው አልተሳካም።",
    "Unable to unlock NIWAY with PIN.": "ንዋይ በPIN መክፈት አልተቻለም።",
    "Biometric unlock failed. Use your PIN or password.": "በባዮሜትሪክ መክፈት አልተሳካም። PIN ወይም የይለፍ ሐረግዎን ይጠቀሙ።",
    "Biometric settings could not be changed.": "የባዮሜትሪክ ቅንብሮችን መቀየር አልተቻለም።",
    "Strong biometric authentication is not available. Enroll a supported fingerprint in Android settings first.": "ጠንካራ ባዮሜትሪክ ማረጋገጫ አይገኝም። መጀመሪያ በAndroid ቅንብሮች የሚደገፍ የጣት አሻራ ያስመዝግቡ።",
    "NIWAY authentication requires the native Android application.": "የንዋይ ማረጋገጫ ተወላጅ የAndroid መተግበሪያን ይፈልጋል።",
    "NIWAY secure API endpoint is not configured in this build. Sign-in and registration are disabled until the production API is configured.": "በዚህ ስሪት የንዋይ ደህንነቱ የተጠበቀ API አድራሻ አልተዋቀረም። የምርት API እስኪዋቀር ድረስ መግባትና መመዝገብ ተዘግቷል።",
    "Unable to verify the saved NIWAY session.": "የተቀመጠውን የንዋይ ክፍለ ጊዜ ማረጋገጥ አልተቻለም።",
    "The local-first Android build requires the native Android platform.": "የአካባቢ-ቅድሚያ Android ስሪት ተወላጅ የAndroid መድረክን ይፈልጋል።",
    "The native owner vault did not confirm an unlocked session.": "ተወላጅ የባለቤት ማከማቻው የተከፈተ ክፍለ ጊዜ አላረጋገጠም።",
    "The encrypted local finance workspace did not reach the ready state.": "የተመሰጠረው የአካባቢ የፋይናንስ የሥራ ቦታ ዝግጁ ሁኔታ ላይ አልደረሰም።",
    "Unlock NIWAY before opening the encrypted finance database.": "የተመሰጠረውን የፋይናንስ ዳታቤዝ ከመክፈትዎ በፊት ንዋይ ይክፈቱ።",
    "Encrypted settings storage is not ready.": "የተመሰጠረው የቅንብሮች ማከማቻ ገና ዝግጁ አይደለም።",
    "Enter a valid Ethiopian date as YYYY-MM-DD.": "ትክክለኛ የኢትዮጵያ ቀንን በYYYY-MM-DD ቅርጸት ያስገቡ።",
    "Enter a valid Gregorian date.": "ትክክለኛ የግሪጎሪያን ቀን ያስገቡ።",
    "Choose an active asset account.": "ንቁ የንብረት ሂሳብ ይምረጡ።",
    "Your finance data stays on this device. Enter your local password to continue.": "የፋይናንስ ውሂብዎ በዚህ መሣሪያ ላይ ይቆያል። ለመቀጠል የይለፍ ቃልዎን ያስገቡ።",
    "Create the owner vault. Your passphrase protects access to the encrypted local finance database.": "የባለቤት ማከማቻውን ይፍጠሩ። የይለፍ ሐረግዎ የተመሰጠረውን የአካባቢ የፋይናንስ ዳታቤዝ ይጠብቃል።",
    "Locked · Encrypted local vault": "ተቆልፏል · የተመሰጠረ የአካባቢ ማከማቻ"
  });
  Object.assign(translations,{
    "First name": "የመጀመሪያ ስም","Father name":"የአባት ስም","Last name":"የአያት ስም","Email · ኢሜይል":"ኢሜይል","Phone number · ስልክ ቁጥር":"ስልክ ቁጥር","Sex · ፆታ":"ፆታ","Birth date calendar":"የልደት ቀን አቆጣጠር","Year · ዓመት":"ዓመት","Month · ወር":"ወር","Day · ቀን":"ቀን","Password · የይለፍ ቃል":"የይለፍ ቃል","Confirm password · የይለፍ ቃል ያረጋግጡ":"የይለፍ ቃል ያረጋግጡ","Welcome to NIWAY":"እንኳን ወደ ንዋይ በደህና መጡ","Manage personal and business workspaces separately.":"የግልና የንግድ የሥራ ቦታዎችን በተለያየ መንገድ ያስተዳድሩ።","Your financial database is encrypted on this device.":"የፋይናንስ ዳታቤዝዎ በዚህ መሣሪያ ላይ ተመስጥሯል።","Track daily to annual performance and long-term goals.":"ከዕለታዊ እስከ ዓመታዊ አፈጻጸምና የረጅም ጊዜ ግቦችን ይከታተሉ።","Export encrypted backups and restore them with your recovery key.":"የተመሰጠሩ ቅጂዎችን ያውጡ እና በመመለሻ ቁልፍዎ ይመልሱ።","Continue to registration · ወደ ምዝገባ ይቀጥሉ":"ወደ ምዝገባ ይቀጥሉ","Skip tutorial · ትምህርቱን ዝለል":"ትምህርቱን ዝለል","Daily":"በየቀኑ","Weekly":"በየሳምንቱ","Monthly":"በየወሩ","Quarterly":"በየሩብ ዓመቱ","Annual":"በየዓመቱ","Reporting period":"የሪፖርት ጊዜ","Five-year strategic plan · የአምስት ዓመት ስትራቴጂክ ዕቅድ":"የአምስት ዓመት ስትራቴጂክ ዕቅድ","Save five-year plan":"የአምስት ዓመት ዕቅድ ያስቀምጡ","Record daily practice":"የዕለት ተዕለት ልምምድ ይመዝግቡ","Profile & app management":"መገለጫና የመተግበሪያ አስተዳደር","Connected applications · የተገናኙ መተግበሪያዎች":"የተገናኙ መተግበሪያዎች","Lock NIWAY":"ንዋይ ቆልፍ",
  });
  Object.assign(translations,{
    "WELCOME TO NIWAY":"እንኳን ወደ ንዋይ በደህና መጡ","እንኳን ወደ ንዋይ በደህና መጡ":"Welcome to NIWAY",
    "Choose your language · ቋንቋ ይምረጡ":"ቋንቋ ይምረጡ","First name · የመጀመሪያ ስም":"የመጀመሪያ ስም","Father name · የአባት ስም":"የአባት ስም","Last name · የአያት ስም":"የአያት ስም",
    "Choose · ይምረጡ":"ይምረጡ","Female · ሴት":"ሴት","Male · ወንድ":"ወንድ","Other · ሌላ":"ሌላ","Prefer not to say · መግለጽ አልፈልግም":"መግለጽ አልፈልግም",
    "This local password protects your encrypted NIWAY database. It is not sent to a server and cannot be recovered by NIWAY.":"ይህ የይለፍ ቃል የተመሰጠረውን ንዋይ ዳታቤዝ ይጠብቃል። ወደ ሰርቨር አይላክም፤ ንዋይ ሊያገግመውም አይችልም።",
    "Daily · በየቀኑ":"በየቀኑ","Weekly · በየሳምንቱ":"በየሳምንቱ","Monthly · በየወሩ":"በየወሩ","Quarterly · በየሩብ ዓመቱ":"በየሩብ ዓመቱ","Annual · በየዓመቱ":"በየዓመቱ",
    "Calendar":"የቀን አቆጣጠር","Plan date calendar · የዕቅድ ቀን አቆጣጠር":"የዕቅድ ቀን አቆጣጠር","Enter dates as YYYY-MM-DD in the selected calendar. Stored financial dates remain canonical Gregorian.":"ቀኖችን በተመረጠው አቆጣጠር YYYY-MM-DD ቅርጽ ያስገቡ። የፋይናንስ ቀኖች በግሪጎሪያን መሠረት ይቀመጣሉ።","Start date · መጀመሪያ":"መጀመሪያ ቀን","End date · መጨረሻ":"መጨረሻ ቀን","Strategic calendar display · የስትራቴጂ ቀን አቆጣጠር":"የስትራቴጂ ቀን አቆጣጠር","Strategic review cadence · የግምገማ ዑደት":"የስትራቴጂ ግምገማ ዑደት","Current Ethiopian month":"የአሁኑ የኢትዮጵያ ወር","Plan title":"የዕቅድ ርዕስ","Start date · G.C.":"የመጀመሪያ ቀን · ግ.አ.","End date · G.C.":"የመጨረሻ ቀን · ግ.አ.",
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
    "Encrypted backup export":"የተመሰጠረ ቅጂ ማውጣት",
    "Create backup decryption key (12+ characters)":"የቅጂ መፍቻ ቁልፍ ይፍጠሩ (12+ ቁምፊዎች)",
    "Confirm backup decryption key":"የቅጂ መፍቻ ቁልፉን ያረጋግጡ",
    "Export encrypted personal database":"የተመሰጠረ የግል ዳታቤዝ ያውጡ",
    "Export the encrypted personal ledger with a separate key. NIWAY never stores the key; keep it separately.":"የተመሰጠረውን የግል መዝገብ በተለየ ቁልፍ ያውጡ። ንዋይ ቁልፉን አያስቀምጥም፤ በተለየ ቦታ ያስቀምጡት።",
    "Backup keys are never stored by NIWAY. Keep your key separately; it is required for restore.":"ንዋይ የቅጂ ቁልፎችን አያስቀምጥም። ቁልፍዎን በተለየ ቦታ ያስቀምጡ።"
  });
  Object.assign(translations,{"Selected NIWAY backup file has an invalid size.":"የተመረጠው የንዋይ ቅጂ ፋይል መጠን ትክክል አይደለም።","Enter the backup decryption key (12–128 characters).":"የቅጂ መፍቻ ቁልፍን (12–128 ቁምፊዎች) ያስገቡ።","This backup belongs to a different NIWAY workspace.":"ይህ ቅጂ የሌላ ንዋይ የሥራ ቦታ ነው።","Encrypted personal workspace restored and verified.":"የተመሰጠረው የግል የሥራ ቦታ ተመልሶ ተረጋግጧል።","Use a backup key between 12 and 128 characters.":"ከ12 እስከ 128 ቁምፊዎች ያሉትን የቅጂ ቁልፍ ይጠቀሙ።","The backup keys do not match.":"የቅጂ ቁልፎቹ አይዛመዱም።","Creating authenticated encrypted backup…":"በማረጋገጫ የተጠበቀ ቅጂ በመፍጠር ላይ…","Encrypted NIWAY backup exported.":"የተመሰጠረው ንዋይ ቅጂ ወጥቷል።","Encrypted backup export failed.":"የተመሰጠረ ቅጂ ማውጣት አልተሳካም።"});
  Object.assign(translations,{"Create backup decryption key (12+ characters)":"የቅጂ መፍቻ ቁልፍ ይፍጠሩ (12+ ቁምፊዎች)"});
  Object.assign(translations,{
    "Your finances. In focus.":"ፋይናንስዎን በግልጽነት ይቆጣጠሩ።","Secure · Local-first · Clear":"ደህንነቱ የተጠበቀ · በመሣሪያዎ ላይ · ግልጽ",
    "01 · Dashboard and navigation":"01 · ዳሽቦርድ እና አሰሳ","See your balance, income, expenses and recent activity in one place.":"ቀሪ ሂሳብ፣ ገቢ፣ ወጪ እና የቅርብ እንቅስቃሴዎን በአንድ ቦታ ይመልከቱ።",
    "02 · Record money":"02 · ገንዘብ ይመዝግቡ","Add income, expenses and transfers. Choose the account, category and date; saved entries remain in your ledger.":"ገቢ፣ ወጪ እና ዝውውር ይመዝግቡ። ሂሳብ፣ ምድብ እና ቀን ይምረጡ፤ መዝገቦችዎ በሒሳብ መዝገብዎ ውስጥ ይቀመጣሉ።",
    "03 · Personal and business workspaces":"03 · የግል እና የንግድ የሥራ ቦታዎች","Keep personal and each business ledger separate. Switch workspaces from the header when needed.":"የግል እና የእያንዳንዱን ንግድ መዝገብ ለይተው ይያዙ። ሲያስፈልግ ከራስጌው የሥራ ቦታ ይቀይሩ።",
    "04 · Reports and planning":"04 · ሪፖርቶች እና ዕቅድ","Choose E.C. or G.C., review a reporting period, and export a CSV report for your records.":"የኢትዮጵያ ወይም የግሪጎሪያን አቆጣጠር ይምረጡ፤ የሪፖርት ጊዜን ይመርምሩ እና CSV ሪፖርት ያውጡ።",
    "05 · Privacy and recovery":"05 · ግላዊነት እና መልሶ ማግኛ","Your local financial data is encrypted. Keep your recovery key safe and export encrypted backups regularly.":"የአካባቢያዊ የፋይናንስ ውሂብዎ ተመስጥሯል። የመመለሻ ቁልፍዎን ደህንነቱ በተጠበቀ ቦታ ያስቀምጡ።",
    "Step":"ደረጃ","of":"ከ","Previous lesson":"ያለፈው ትምህርት","Next lesson":"ቀጣይ ትምህርት","Continue to registration":"ወደ ምዝገባ ይቀጥሉ","Skip tutorial":"ትምህርቱን ዝለል","Replay NIWAY tutorial":"የንዋይ ትምህርትን እንደገና ይመልከቱ",
    "Export CSV report":"የCSV ሪፖርት ያውጡ","Print / Save PDF":"ያትሙ / PDF ያስቀምጡ","Report exported.":"ሪፖርቱ ወጥቷል።","Report export failed.":"ሪፖርቱን ማውጣት አልተሳካም።","No report records are available for this period.":"በዚህ ጊዜ ውስጥ የሪፖርት መዝገቦች የሉም።",
    "Transaction details":"የግብይት ዝርዝር","Transaction type":"የግብይት ዓይነት","Amount":"መጠን","Effective date":"የግብይት ቀን","Recorded at":"የተመዘገበበት ጊዜ","Account":"ሂሳብ","Category":"ምድብ","Description":"ማብራሪያ","Status":"ሁኔታ","Posted":"ተመዝግቧል","Reversed":"ተመልሷል","Back to transactions":"ወደ ግብይቶች ተመለስ","Welcome back":"እንኳን ደህና መጡ","Welcome to NIWAY":"እንኳን ወደ ንዋይ በደህና መጡ"
  });
  Object.assign(translations,{
    "Move existing NIWAY data to NIWAY":"ያለውን የንዋይ ውሂብ ወደ ንዋይ ያስተላልፉ",
    "Create one authenticated bundle containing your personal ledger and every registered business ledger. Unlock each business vault before exporting if it uses a separate password. This export does not remove or modify NIWAY data.":"የግል እና ሁሉንም የተመዘገቡ የንግድ መዝገቦች የያዘ በማረጋገጫ የተጠበቀ ጥቅል ይፍጠሩ። የተለየ የይለፍ ቃል የሚጠይቅ የንግድ ማከማቻ ካለ ከማውጣትዎ በፊት ይክፈቱት። ይህ ማውጣት ንዋይ ውሂብን አያስወግድም ወይም አይቀይርም።",
    "Confirm migration passphrase":"የማስተላለፊያ የይለፍ ሐረጉን ያረጋግጡ",
    "Keep the passphrase separately. It is not stored by either application.":"የይለፍ ሐረጉን በተለየ ቦታ ያስቀምጡ። በሁለቱም መተግበሪያዎች አይቀመጥም።",
    "Import a V1 personal backup or a V2 bundle containing personal and business workspaces before a new finance database is created. Your old NIWAY installation remains unchanged.":"አዲስ ዳታቤዝ ከመፈጠሩ በፊት የV1 የግል ቅጂ ወይም የግልና የንግድ ውሂብ የያዘ የV2 ጥቅል ያስገቡ። የድሮው ንዋይ መተግበሪያ አይቀየርም።",
    "Migration passphrase · 12+ characters":"የማስተላለፊያ የይለፍ ሐረግ · 12+ ቁምፊዎች",
    "Choose encrypted migration bundle":"የተመሰጠረ የማስተላለፊያ ጥቅል ይምረጡ",
    "Continue without importing":"ሳያስገቡ ይቀጥሉ",
    "Discard incomplete staged import":"ያልተጠናቀቀውን የማስተላለፊያ ማዘጋጃ ይሰርዙ",
    "Import your existing encrypted NIWAY data, or explicitly choose a fresh NIWAY workspace.":"ያለውን የተመሰጠረ ንዋይ ውሂብ ያስገቡ ወይም አዲስ የንዋይ የሥራ ቦታ መጀመርዎን ይምረጡ።",
    "An earlier import was interrupted. Select the same encrypted bundle and enter its passphrase to resume safely.":"ቀደም ሲል የተጀመረው ማስገባት ተቋርጧል። ለመቀጠል ያንኑ የተመሰጠረ ጥቅል መርጠው የይለፍ ሐረጉን ያስገቡ።",
    "No new finance database will be created until you choose how to continue.":"እንዴት መቀጠል እንደሚፈልጉ እስኪመርጡ ድረስ አዲስ ዳታቤዝ አይፈጠርም።",
    "NIWAY encrypted migration export":"የንዋይ የተመሰጠረ የውሂብ ማስተላለፊያ",
    "Export complete NIWAY migration bundle":"ሙሉ የንዋይ የማስተላለፊያ ጥቅል ያውጡ"
  });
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

let tutorialStepIndex=0,tutorialReturnToApplication=false;
const TUTORIAL_STORAGE_KEY="myfin:onboarding:tutorial:v3";
function renderTutorialStep():void {
  const steps=[...document.querySelectorAll<HTMLElement>("[data-tutorial-step]")];if(!steps.length)return;
  tutorialStepIndex=Math.max(0,Math.min(tutorialStepIndex,steps.length-1));steps.forEach((step,index)=>step.hidden=index!==tutorialStepIndex);
  $("onboardingBack").hidden=tutorialStepIndex===0;
  $("onboardingStepLabel").textContent=(document.documentElement.lang==="am"?"ደረጃ ":"Step ")+(tutorialStepIndex+1)+(document.documentElement.lang==="am"?" ከ ":" of ")+steps.length;
  $("onboardingContinue").textContent=tutorialStepIndex===steps.length-1?localize("Continue to registration"):localize("Next lesson");
}
function showWelcomeTutorial(returnToApplication=false):void {
  tutorialReturnToApplication=returnToApplication;
  if(returnToApplication){try{localStorage.removeItem(TUTORIAL_STORAGE_KEY);}catch{/* current session still supports replay */}}
  $("authGate").hidden=false;$("application").hidden=true;$("welcomeTutorial").hidden=false;$("authTitle").hidden=true;$("authIntro").hidden=true;
  document.querySelectorAll<HTMLElement>(".auth-tabs,#loginForm,#registerForm,#verifyEmailForm,#recoveryStartForm,#recoveryCompleteForm,#localOwnerPanel").forEach(node=>node.hidden=true);
  tutorialStepIndex=0;renderTutorialStep();
}
function showFirstRunTutorial():boolean {
  let completed=false;try{completed=localStorage.getItem(TUTORIAL_STORAGE_KEY)==="complete";}catch{/* treat unavailable storage as first run */}
  if(completed)return false;showWelcomeTutorial(false);return true;
}
function completeTutorial():void {
  try{localStorage.setItem(TUTORIAL_STORAGE_KEY,"complete");}catch{/* onboarding still proceeds if storage is unavailable */}
  const locale=$<HTMLSelectElement>("onboardingLocale").value==="en"?"en":"am";
  $<HTMLSelectElement>("ownerLocale").value=locale;$("welcomeTutorial").hidden=true;applyLanguage(locale);
  if(tutorialReturnToApplication){tutorialReturnToApplication=false;$("authGate").hidden=true;$("application").hidden=false;if(localFirstBuild)scheduleLocalIdleLock();return;}
  $("authTitle").hidden=false;$("authIntro").hidden=false;
  if(localFirstBuild){$("localOwnerPanel").hidden=false;$("ownerEnrollForm").hidden=false;updateBirthMonthOptions("owner");}
  else{$("localOwnerPanel").hidden=true;document.querySelectorAll<HTMLElement>(".auth-tabs").forEach(node=>node.hidden=false);authView("login");}
}
function navigate(page: string) {
  if (!labels[page]) return;
  state.page = page;
  document.querySelectorAll(".page").forEach(node => node.classList.toggle("active", node.id === page));
  document.querySelectorAll<HTMLElement>("[data-go]").forEach(node => node.classList.toggle("active", node.dataset.go === page));
  if (state.ready && ["dashboard", "transactions", "accounts", "reports"].includes(page)) render();
  if (page === "budgets" && state.ready) void refreshBudgets().catch(error => toast(error instanceof Error ? error.message : "Budgets could not be loaded."));
  if (page === "reports" && state.ready) void renderStrategicPlan();
  if (page === "profile" && state.ready) {
    renderEcosystemApps();
    if (localBusinessVaultService) void refreshLocalBusinesses().catch(error => toast(error instanceof Error ? error.message : "Business workspaces could not be loaded."));
  }
  if (page === "subscriptions") void loadSubscriptions();
}

const ICON_PATHS:Record<string,string>={income:"M4 17l7-7 5 5 8-9M16 6h8v8",expense:"M4 7l7 7 5-5 8 9M16 18h8v-8",transfer:"M4 8h15l-4-4m5 12H5l4 4",cash:"M3 7h18v12H3zM3 10h18M7 15h3",bank:"M3 9l9-6 9 6M5 10v8m5-8v8m4-8v8m5-8v8M3 21h18",asset:"M4 19V5m0 14h17M8 15l4-5 3 3 5-7",liability:"M12 3l9 4v6c0 4-3.5 7-9 8-5.5-1-9-4-9-8V7zM12 8v5m0 3h.01",equity:"M4 19h16M6 16l4-5 3 3 5-7",wallet:"M4 6h16v14H4zM4 9h16M16 14h.01",budget:"M12 3v9l6 3M21 12a9 9 0 1 1-9-9",profile:"M20 21a8 8 0 0 0-16 0m8-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8",shield:"M12 3l8 3v6c0 5-3 8-8 10-5-2-8-5-8-10V6zM8 12l3 3 5-6",category:"M4 4h7v7H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 15h7v5H4z",trend:"M3 18l6-6 4 3 8-9m-6 0h6v6",receipt:"M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6m-6 4h6"};
function appIcon(name:string){return '<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+(ICON_PATHS[name]??ICON_PATHS.category)+'"/></svg>';}
const CHART_COLORS=["#55d6b2","#64a9df","#e7b75a","#c38de6","#e27d89","#7bc7d1"];
function renderCharts(income:bigint,expense:bigint,calendar:CalendarSystem=state.calendarSystem){
 const locale=$<HTMLSelectElement>("language").value==="en"?"en":"am",am=locale==="am",incomeLabel=am?"ገቢ":"Income",expenseLabel=am?"ወጪ":"Expense";
 const max=income>expense?income:expense,a=max===0n?0:Number(income*108n/max),b=max===0n?0:Number(expense*108n/max);
 $("dashboardChart").innerHTML='<svg viewBox="0 0 320 142" role="img" aria-label="'+(am?"የገቢና ወጪ አሞሌ ገበታ":"Income and expense bar chart")+'"><path d="M28 12V120H306" stroke="#61758a" fill="none"/><rect x="70" y="'+(120-a)+'" width="64" height="'+a+'" rx="8" fill="#55d6b2"/><rect x="190" y="'+(120-b)+'" width="64" height="'+b+'" rx="8" fill="#e27d89"/><g fill="#9fb1c3" font-size="11" text-anchor="middle"><text x="102" y="137">'+incomeLabel+'</text><text x="222" y="137">'+expenseLabel+'</text></g></svg>';
 if (state.page !== "reports") return;
 const groups=new Map<string,bigint>();for(const e of state.entries)if(e.type==="expense")groups.set(e.category,(groups.get(e.category)??0n)+BigInt(e.amountMinor));
 const rows=[...groups.entries()].filter(([,v])=>v>0n).sort((x,y)=>x[0].localeCompare(y[0])).slice(0,6),total=rows.reduce((n,[,v])=>n+v,0n),r=43,circ=2*Math.PI*r;let offset=0;
 const ring=rows.map(([name,value],i)=>{const len=Number(value*1000000n/total)/1000000*circ,color=CHART_COLORS[i%CHART_COLORS.length],part='<circle cx="60" cy="60" r="43" fill="none" stroke="'+color+'" stroke-width="17" stroke-dasharray="'+len+' '+(circ-len)+'" stroke-dashoffset="'+(-offset)+'" transform="rotate(-90 60 60)"/>';offset+=len;return part;}).join("");
 const legend=rows.map(([name,value],i)=>'<span><i class="chart-dot" style="background:'+CHART_COLORS[i%CHART_COLORS.length]+'"></i>'+escapeHtml(name)+' · '+Number(value*100n/total)+'%</span>').join("");
 $("expenseDonut").innerHTML=total>0n?'<svg viewBox="0 0 120 120" role="img" aria-label="'+(am?"የወጪ ምድብ ዶናት ገበታ":"Expense category donut chart")+'">'+ring+'<text x="60" y="57" fill="#e9f0f7" font-size="12" text-anchor="middle">'+rows.length+'</text><text x="60" y="70" fill="#9fb1c3" font-size="7" text-anchor="middle">'+(am?"ምድቦች":"CATEGORIES")+'</text></svg><div class="chart-legend">'+legend+'</div>':'<p class="muted">'+(am?"ገና የወጪ መረጃ የለም።":"No expense data yet.")+'</p>';
 const all=income+expense,split=all===0n?0:Number(income*1000000n/all)/1000000*Math.PI*2,pie=(start:number,end:number)=>{const pt=(v:number)=>[60+48*Math.cos(v),60+48*Math.sin(v)],p=pt(start),q=pt(end);return 'M60 60 L'+p[0]+' '+p[1]+' A48 48 0 '+(end-start>Math.PI?1:0)+' 1 '+q[0]+' '+q[1]+' Z';};
 $("incomePie").innerHTML=all===0n?'<p class="muted">'+(am?"ገና የተመዘገበ እንቅስቃሴ የለም።":"No posted activity yet.")+'</p>':'<svg viewBox="0 0 120 120" role="img" aria-label="'+(am?"የገቢና ወጪ ክብ ገበታ":"Income and expense pie chart")+'"><path d="'+pie(-Math.PI/2,-Math.PI/2+split)+'" fill="#55d6b2"/><path d="'+pie(-Math.PI/2+split,Math.PI*1.5)+'" fill="#e27d89"/></svg><div class="chart-legend"><span>'+incomeLabel+' '+Number(income*100n/all)+'%</span><span>'+expenseLabel+' '+Number(expense*100n/all)+'%</span></div>';
 const buckets=trailingReportingMonths(localTodayIso(),calendar,locale,6),data=buckets.map(bucket=>({...bucket,income:0n,expense:0n}));
 for(const entry of state.entries){if(entry.type==="transfer")continue;const parts=entry.effectiveDate.split("-").map(Number);if(parts.length!==3||parts.some(value=>!Number.isInteger(value)))continue;const date={year:parts[0]!,month:parts[1]!,day:parts[2]!},calendarDate=calendar==="ETHIOPIAN"?gregorianToEthiopian(date):date;const key=String(calendarDate.year)+"-"+String(calendarDate.month).padStart(2,"0"),bucket=data.find(item=>item.key===key);if(bucket)bucket[entry.type]+=BigInt(entry.amountMinor);}
 const peak=data.reduce((n,x)=>{const m=x.income>x.expense?x.income:x.expense;return m>n?m:n;},1n),line=(key:"income"|"expense")=>data.map((x,i)=>(28+i*53)+","+(104-Number(x[key]*82n/peak))).join(" "),ticks=data.map((x,i)=>'<text x="'+(28+i*53)+'" y="124" fill="#9fb1c3" font-size="8" text-anchor="middle">'+escapeHtml(x.label.split(" ")[0]!)+'</text>').join("");
 $("cashFlowLine").innerHTML='<svg viewBox="0 0 320 132" role="img" aria-label="'+(am?"የስድስት ወር የገንዘብ ፍሰት አዝማሚያ":"Six month cash flow trend")+'"><path d="M18 104H302" stroke="#61758a" fill="none"/><polyline points="'+line("income")+'" stroke="#55d6b2" stroke-width="3" fill="none"/><polyline points="'+line("expense")+'" stroke="#e27d89" stroke-width="3" fill="none"/>'+ticks+'</svg>';
}
type ReportExportFormat = "csv" | "xlsx" | "pdf";
type MyfinReportExportBridge = { saveFile(options:{fileName:string;mimeType:string;base64:string}):Promise<{uri:string;fileName:string;bytes:number}> };
const myfinReportExport = registerPlugin<MyfinReportExportBridge>("MyfinReportExport");
function bytesToBase64(bytes:Uint8Array):string {
  let binary="";
  const chunk=0x8000;
  for(let offset=0;offset<bytes.length;offset+=chunk)binary+=String.fromCharCode(...bytes.subarray(offset,Math.min(offset+chunk,bytes.length)));
  return btoa(binary);
}
async function exportCurrentReport(format:ReportExportFormat):Promise<void> {
  if(!state.ready)throw new Error("Encrypted finance storage is not ready.");
  if(!Capacitor.isNativePlatform())throw new Error("The Android Save dialog is available in the installed NIWAY app.");
  const period=$<HTMLSelectElement>("reportPeriod").value as "daily"|"weekly"|"monthly"|"quarterly"|"annual";
  const calendar=$<HTMLSelectElement>("reportCalendar").value as "ETHIOPIAN"|"GREGORIAN";
  const locale=$<HTMLSelectElement>("language").value==="en"?"en":"am";
  const range=reportingRange(period,localTodayIso(),calendar,locale);
  const entries=state.entries.filter(entry=>entry.effectiveDate>=range.start&&entry.effectiveDate<=range.end)
    .sort((a,b)=>a.effectiveDate.localeCompare(b.effectiveDate)||a.recordedAt.localeCompare(b.recordedAt));
  if(!entries.length)throw new Error("No report records are available for this period.");
  const income=entries.filter(x=>x.type==="income").reduce((n,x)=>n+BigInt(x.amountMinor),0n);
  const expenses=entries.filter(x=>x.type==="expense").reduce((n,x)=>n+BigInt(x.amountMinor),0n);
  const amount=(minor:string)=>{const n=BigInt(minor),negative=n<0n,absolute=negative?-n:n,major=absolute/100n,fraction=(absolute%100n).toString().padStart(2,"0");return (negative?"-":"")+major.toString()+"."+fraction;};
  const accountNames=new Map(state.accounts.map(account=>[account.id,account.name]));
  const budgets=state.budgetService?await state.budgetService.listBudgets(state.entity):[];
  const goals=state.budgetService?await state.budgetService.listSavingsGoals(state.entity):[];
  const generatedAt=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Addis_Ababa",dateStyle:"medium",timeStyle:"medium"}).format(new Date());
  const report={
    title:"NIWAY Financial Report",
    workspace:state.entity==="personal"?"Personal":"Business",
    period:range.label,calendar:calendar==="ETHIOPIAN"?"Ethiopian Calendar (E.C.)":"Gregorian Calendar (G.C.)",
    start:range.start,end:range.end,generatedAt,currency:entries[0]?.currency??"ETB",
    income:amount(income.toString()),expenses:amount(expenses.toString()),net:amount((income-expenses).toString()),
    transactionCount:entries.length,
    rows:entries.map(entry=>({date:entry.effectiveDate,displayDate:displayDate(entry.effectiveDate,calendar),
      recordedAt:entry.recordedAt,type:entry.type,category:entry.category,description:entry.note,
      amount:amount(entry.amountMinor),currency:entry.currency,reversed:!!entry.isReversed,
      account:accountNames.get(entry.accountId)??entry.accountId})),
    accounts:state.accountBalances.map(account=>({name:account.name,type:account.accountType,currency:account.currency,
      balance:amount(account.balanceMinor),active:account.isActive})),
    budgets:budgets.map(item=>({name:item.name,category:item.category,currency:item.currency,
      amount:amount(item.amountMinor),start:item.periodStart,end:item.periodEnd})),
    goals:goals.map(item=>({name:item.name,currency:item.currency,target:amount(item.targetMinor),
      saved:amount(item.savedMinor),targetDate:item.targetDate??"",status:item.status}))
  };
  const builders=await import("../src/reports/export-builders.js");
  const extension=format==="xlsx"?"xlsx":format;
  const mimeType=format==="csv"?"text/csv":format==="xlsx"?"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"application/pdf";
  const bytes=format==="csv"?builders.buildCsv(report):format==="xlsx"?await builders.buildXlsx(report):builders.buildPdf(report);
  const fileName="niway-"+state.entity+"-report-"+period+"-"+range.start+"-"+range.end+"."+extension;
  const saved=await myfinReportExport.saveFile({fileName,mimeType,base64:bytesToBase64(bytes)});
  if(!saved||saved.bytes!==bytes.length)throw new Error("Android did not confirm the complete report write.");
  toast("Saved "+saved.fileName+" ("+saved.bytes+" bytes).");
}

function renderReports(income: bigint, expense: bigint) {
  const anchor=localTodayIso(),period=$<HTMLSelectElement>("reportPeriod").value as "daily"|"weekly"|"monthly"|"quarterly"|"annual",calendar=$<HTMLSelectElement>("reportCalendar").value as "ETHIOPIAN"|"GREGORIAN";
  const locale=$<HTMLSelectElement>("language").value==="en"?"en":"am";
  const range=reportingRange(period,anchor,calendar,locale),entries=state.entries.filter(entry=>entry.effectiveDate>=range.start&&entry.effectiveDate<=range.end);
  const periodIncome=entries.filter(x=>x.type==="income").reduce((n,x)=>n+BigInt(x.amountMinor),0n),periodExpense=entries.filter(x=>x.type==="expense").reduce((n,x)=>n+BigInt(x.amountMinor),0n);
  income=periodIncome;expense=periodExpense;
  $("reportRange").textContent=range.label+" · "+displayDate(range.start,calendar)+" – "+displayDate(range.end,calendar);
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
  renderCharts(income,expense,calendar);
}
async function refreshBudgets() {
  if (!state.budgetService || !state.ready) return;
  // Budget and savings-goal reads are independent. Fetch them together to
  // avoid serial round trips after every transaction or workspace refresh.
  const [budgets,goals] = await Promise.all([
    state.budgetService.listBudgets(state.entity),
    state.budgetService.listSavingsGoals(state.entity)
  ]);
  $("budgetList").innerHTML = budgets.map(item => {
    const spent = state.entries.filter(entry => entry.type === "expense" && entry.category.toLowerCase() === item.category.toLowerCase() && entry.effectiveDate >= item.periodStart && entry.effectiveDate <= item.periodEnd).reduce((sum,entry)=>sum+BigInt(entry.amountMinor),0n);
    const pct = Number(spent * 100n / BigInt(item.amountMinor));
    return "<article class='plan-card'><h3>"+escapeHtml(item.name)+"</h3><p>"+escapeHtml(item.category)+" · "+escapeHtml(item.periodStart)+" – "+escapeHtml(item.periodEnd)+"</p><b>"+money(spent.toString())+" / "+money(item.amountMinor)+"</b><div class='progress-track'><div class='progress-fill "+(pct>100?"expense-fill":"")+"' style='width:"+Math.min(100,pct)+"%'></div></div><small>"+pct+"% used</small></article>";
  }).join("") || "<p class='muted'>No budgets have been created in this workspace.</p>";
  $("savingsGoalList").innerHTML = goals.map(goal => {
    const pct = Number(BigInt(goal.savedMinor) * 100n / BigInt(goal.targetMinor));
    const contribution = goal.status === "active" ? "<form data-contribute='"+escapeHtml(goal.id)+"'><div class='field'><label>Contribution (ETB)</label><input name='amount' type='number' min='0.01' step='0.01' required></div><button class='secondary' type='submit'>Add contribution</button></form>" : "";
    return "<article class='plan-card'><h3>"+escapeHtml(goal.name)+"</h3><p>"+money(goal.savedMinor)+" saved of "+money(goal.targetMinor)+"</p><div class='progress-track'><div class='progress-fill' style='width:"+Math.min(100,pct)+"%'></div></div><small>"+pct+"% · "+escapeHtml(goal.status)+" · "+escapeHtml(goal.targetDate ?? "No target date")+"</small>"+contribution+"</article>";
  }).join("") || "<p class='muted'>No savings goals have been created in this workspace.</p>";
  applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
}
async function refresh() {
  if (!state.service || !state.ready) return;
  const service=state.service,entity=state.entity,started=performance.now();
  // These reads are independent snapshots from the same encrypted workspace.
  // Publish only after all complete, so a partial failure cannot mix old and
  // new ledger state in the UI.
  const [accounts,accountBalances,financialSummary,entries] = await Promise.all([
    service.listAccounts(entity),
    service.listAccountBalances(entity),
    service.getFinancialSummary(entity),
    service.listTransactions(entity)
  ]);
  if(service!==state.service||entity!==state.entity)return;
  state.accounts=accounts;
  state.accountBalances=accountBalances;
  state.financialSummary=financialSummary;
  state.entries=entries;
  render();
  if (state.page === "budgets") await refreshBudgets();
  console.info("MYFIN_PERFORMANCE:refresh_ms",Math.round(performance.now()-started));
}
function render() {
  const renderStarted=performance.now();
  const income = state.entries.filter(x=>x.type==="income").reduce((n,x)=>n+BigInt(x.amountMinor),0n);
  const expense = state.entries.filter(x=>x.type==="expense").reduce((n,x)=>n+BigInt(x.amountMinor),0n);
  const etbSummary = state.financialSummary.find(item=>item.currency==="ETB");
  $("balance").textContent = money(etbSummary?.netWorthMinor ?? "0");
  const welcomeName=$<HTMLInputElement>("profileName").value.trim();
  $("dashboardWelcome").textContent=$<HTMLSelectElement>("language").value==="en"?(welcomeName?"Welcome back, "+welcomeName:"Welcome to NIWAY"):(welcomeName?welcomeName+"፣ እንኳን ደህና መጡ":"እንኳን ወደ ንዋይ በደህና መጡ");
  const stats = document.querySelectorAll(".stats strong");
  if (stats[0]) stats[0].textContent = "+ " + money(income.toString());
  if (stats[1]) stats[1].textContent = "− " + money(expense.toString());
  const row = (e: FinanceTransaction,allowCorrection=false) => '<div class="tx-row-wrap"><div class="tx tx-clickable" role="button" tabindex="0" data-open-transaction="'+escapeHtml(e.id)+'"><div class="txicon">'+appIcon(e.type)+'</div><div class="txmain"><b>'+escapeHtml(e.category)+'</b><small>'+escapeHtml(e.note||"ያለ ማስታወሻ")+' · '+escapeHtml(displayDate(e.effectiveDate))+'</small></div><div class="txamount '+(e.type==="income"?"green":e.type==="expense"?"red":"muted")+'">'+signed(e)+'</div></div>'+(allowCorrection&&!e.isReversed&&!e.note.startsWith("Reversal of ")?'<button type="button" class="secondary" data-reverse-transaction="'+escapeHtml(e.id)+'">Reverse</button>':"")+'</div>';
  const sorted = [...state.entries];
  $("recent").innerHTML = sorted.length ? sorted.slice(0,4).map(row).join("") : '<div class="empty">ገና ምንም የተመዘገበ ግብይት የለም።</div>';
  if (state.page === "transactions") {
    const filtered = state.filter === "all" ? sorted : sorted.filter(x=>x.type===state.filter);
    $("allTransactions").innerHTML = filtered.length ? filtered.map(entry=>row(entry,true)).join("") : '<div class="empty">በዚህ ምድብ ግብይት የለም።</div>';
  }
  if (state.page === "accounts") {
  const accountGroups: readonly FinanceAccountType[]=["asset","liability","equity","income","expense"];
  const accountTitles: Record<FinanceAccountType,string>={asset:"ንብረቶች · ASSETS",liability:"ዕዳዎች · LIABILITIES",equity:"ካፒታል · EQUITY",income:"ገቢ · INCOME",expense:"ወጪ · EXPENSES"};
  $("accountList").innerHTML=accountGroups.map(type=>{
    const roots=state.accounts.filter(a=>a.accountType===type&&!a.parentAccountId);if(!roots.length)return "";
    const tree=(a:FinanceAccount):string=>{
      const item=state.accountBalances.find(x=>x.accountId===a.id),raw=item?.balanceMinor??"0",value=a.currency==="ETB"?money(raw):a.currency+" "+raw;
      const children=state.accounts.filter(x=>x.parentAccountId===a.id);
      return "<article class=coa-node><div class=tx data-account-detail="+escapeHtml(a.id)+" tabindex=0 role=button aria-label='"+escapeHtml("Open account "+a.code+" "+a.name)+"'><div class=txicon>"+appIcon(a.accountType)+"</div><div class=txmain><span class=textbtn><b>"+escapeHtml(a.code+" · "+a.name)+"</b></span><small>"+escapeHtml(a.currency)+" · "+(a.isPosting?"Posting":"Grouping")+"</small></div><b>"+escapeHtml(value)+"</b><button type=button class=secondary data-deactivate-account="+escapeHtml(a.id)+">ዝጋ</button></div>"+(children.length?"<div class=coa-children>"+children.map(tree).join("")+"</div>":"")+"</article>";
    };
    return "<section class=account-group><h3>"+accountTitles[type]+"</h3>"+roots.map(tree).join("")+"</section>";
  }).join("") || '<div class="empty">ሂሳብ የለም።</div>';
  }
  const assetAccounts = state.accounts.filter(a=>a.accountType==="asset"&&a.isPosting);
  $("entryAccount").innerHTML = assetAccounts.map(a=>'<option value="'+escapeHtml(a.id)+'">'+escapeHtml(a.name)+' · '+escapeHtml(a.currency)+'</option>').join("");
  $("entryTargetAccount").innerHTML = assetAccounts.map(a=>'<option value="'+escapeHtml(a.id)+'">'+escapeHtml(a.name)+' · '+escapeHtml(a.currency)+'</option>').join("");
  $("entryTargetAccount").disabled = assetAccounts.length < 2;
  $("dataStatus").textContent = "SQLCipher የተመሰጠረ ማከማቻ · ንቁ";
  $("dataStatus").classList.add("green");
  const todayParts=localTodayIso().split("-").map(Number);
  const ethiopianToday=gregorianToEthiopian({year:todayParts[0]!,month:todayParts[1]!,day:todayParts[2]!});
  const locale=$<HTMLSelectElement>("language").value==="en"?"en":"am";
  const todayLabel=state.calendarSystem==="ETHIOPIAN"?formatEthiopianDate(ethiopianToday,locale):formatCalendarDate({year:todayParts[0]!,month:todayParts[1]!,day:todayParts[2]!},"GREGORIAN",locale);
  $("today").textContent = todayLabel + " · " + (state.entity==="personal"?"የግል የሥራ ቦታ":"የንግድ የሥራ ቦታ");
  $("workspaceContext").textContent=state.entity==="personal"?"የግል የሥራ ቦታ":(activeBusinessVault?.profile.displayName??"የንግድ የሥራ ቦታ");
  if (state.page === "reports") renderReports(income,expense);
  else if (state.page === "dashboard") renderCharts(income,expense);
  applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");
  console.info("MYFIN_RENDER_TIMING:"+state.page+"_ms",Math.round(performance.now()-renderStarted));
}
async function openAccountDetail(id:string):Promise<void>{
 const account=state.accounts.find(x=>x.id===id);if(!account||!state.service)return;
 const parent=state.accounts.find(x=>x.id===account.parentAccountId),children=state.accounts.filter(x=>x.parentAccountId===id),balance=state.accountBalances.find(x=>x.accountId===id);
 $("accountDetailTitle").textContent=account.code+" · "+account.name;
 $("accountDetailSummary").innerHTML="<div class=detail-row><span>"+localize("Balance")+"</span><b>"+escapeHtml(account.currency==="ETB"?money(balance?.balanceMinor??"0"):account.currency+" "+(balance?.balanceMinor??"0"))+"</b></div><div class=detail-row><span>"+localize("Parent")+"</span><b>"+escapeHtml(parent?parent.code+" · "+parent.name :localize("Top level"))+"</b></div><div class=detail-row><span>"+localize("Child accounts")+"</span><b>"+children.length+"</b></div><div class=detail-row><span>"+localize("Normal balance")+"</span><b>"+escapeHtml(account.normalBalance)+"</b></div><div class=detail-row><span>"+localize("Posting")+"</span><b>"+(account.isPosting?localize("Yes"):localize("Grouping only"))+"</b></div>";
 $("accountParentEdit").innerHTML="<option value=>"+localize("No parent · top level")+"</option>"+state.accounts.filter(x=>x.id!==id&&x.accountType===account.accountType&&x.currency===account.currency&&!x.isPosting).map(x=>"<option value="+escapeHtml(x.id)+">"+escapeHtml(x.code+" · "+x.name)+"</option>").join("");
 $<HTMLInputElement>("accountEditId").value=id;$<HTMLInputElement>("accountEditCode").value=account.code;$<HTMLInputElement>("accountEditName").value=account.name;$<HTMLTextAreaElement>("accountEditDescription").value=account.description;$<HTMLSelectElement>("accountParentEdit").value=account.parentAccountId??"";$<HTMLSelectElement>("accountNormalBalance").value=account.normalBalance;$<HTMLInputElement>("accountIsPosting").checked=account.isPosting;
 const activity=await state.service.listAccountActivity(state.entity,id);
 $("accountActivity").innerHTML=activity.length?activity.map(x=>"<div class=detail-row><span>"+escapeHtml(displayDate(x.effectiveDate))+" · "+escapeHtml(x.memo??"Ledger entry")+"</span><b>"+escapeHtml(x.currency)+" "+escapeHtml(x.debitMinor!=="0"?x.debitMinor:x.creditMinor)+"</b></div>").join(""):"<p class=muted>"+localize("No posted ledger activity.")+"</p>";
 navigate("accountDetail");
}

function openTransactionDetail(id:string):void {
  const entry=state.entries.find(item=>item.id===id);if(!entry)return;state.selectedTransactionId=id;
  const account=state.accounts.find(item=>item.id===entry.accountId),locale=$<HTMLSelectElement>("language").value==="en"?"en":"am";
  const type=entry.type==="income"?(locale==="am"?"ገቢ":"Income"):entry.type==="expense"?(locale==="am"?"ወጪ":"Expense"):(locale==="am"?"ዝውውር":"Transfer");
  const recorded=new Date(entry.recordedAt),recordedLabel=Number.isNaN(recorded.getTime())?entry.recordedAt:new Intl.DateTimeFormat(locale==="am"?"am-ET":"en-ET",{dateStyle:"medium",timeStyle:"short",timeZone:"Africa/Addis_Ababa"}).format(recorded);
  const rows:[[string,string],[string,string],[string,string],[string,string],[string,string],[string,string],[string,string],[string,string]]=[
    [localize("Transaction type"),type],[localize("Amount"),money(entry.amountMinor)+" · "+entry.currency],[localize("Effective date"),displayDate(entry.effectiveDate)],[localize("Recorded at"),recordedLabel],
    [localize("Account"),account?.name??entry.accountId],[localize("Category"),entry.category],[localize("Description"),entry.note||"—"],[localize("Status"),entry.isReversed?localize("Reversed"):localize("Posted")]
  ];
  $("transactionDetailTitle").textContent=localize("Transaction details");
  $("transactionDetailContent").innerHTML=rows.map(([label,value])=>"<div class='detail-row'><span>"+escapeHtml(label)+"</span><b>"+escapeHtml(value)+"</b></div>").join("");
  navigate("transactionDetail");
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
  let startupStage = "OWNER_SESSION_CHECK";
  try {
    if (localFirstBuild) {
      const journal = await niwayMigrationBridge.getJournal();
      const ownerUnlocked = Boolean(localOwnerId) && await localOwnerVault.isUnlocked();
      const missingPromotedDatabases = journal?.status === "PROMOTED"
        ? (await niwayMigrationBridge.missingPromotedDatabases()).length > 0
        : false;
      if (!canInitializeLocalFinanceDatabase({
        ownerUnlocked,
        migrationStatus: journal?.status ?? null,
        promotedDatabasesMissing: missingPromotedDatabases
      })) {
        throw new Error("Choose migration import or explicitly start a fresh NIWAY workspace, then unlock its owner vault before opening finance storage.");
      }
    }
    startupStage = "ANDROID_PLATFORM_CHECK";
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") throw new Error("የንዋይ የተመሰጠረ ማከማቻ በAndroid Keystore ላይ ብቻ ይከፈታል።");
    startupStage = "SQLCIPHER_DATABASE_OPEN_AND_KEY_VERIFY";
    const db = await CapacitorSqliteDatabase.open({ database:import.meta.env.VITE_MYFIN_ACCEPTANCE === "1" ? "myfin_finance_acceptance" : import.meta.env.VITE_MYFIN_PREVIEW === "1" ? "myfin_finance_preview" : LOCAL_PERSONAL_DATABASE, encrypted:true, encryptionSecretProvider:new AndroidKeystoreSecretProvider(), version:1 });
    state.settingsDb=db;
    console.info("MYFIN_STARTUP_TIMING:database_open_ms",Math.round(performance.now()-bootStarted));
    startupStage = "SCHEMA_MIGRATIONS";
    const migrationStarted=performance.now();
    // FINANCE_MIGRATIONS already includes migration 006. Passing it twice
    // makes applyAsyncMigrations reject the startup before the workspace opens.
    await applyAsyncMigrations(db, FINANCE_MIGRATIONS);
    console.info("MYFIN_STARTUP_TIMING:migrations_ms",Math.round(performance.now()-migrationStarted));
    if (localFirstBuild && localOwnerId) {
      const journal = await niwayMigrationBridge.getJournal();
      const sourceOwnerId = typeof journal?.ownerMetadata?.ownerId === "string" ? journal.ownerMetadata.ownerId : "";
      if (journal?.status === "PROMOTED" && sourceOwnerId && sourceOwnerId !== localOwnerId) {
        await db.run("UPDATE business_vault_registry SET owner_id=? WHERE owner_id=?", [localOwnerId, sourceOwnerId]);
      }
    }
    startupStage = "SETTINGS_LOAD";
    await loadSettings();
    if(localFirstBuild && localOwnerId){
      startupStage = "BUSINESS_VAULT_REGISTRY_INIT";
      localBusinessVaultService=new BusinessVaultService(db,new AndroidKeystoreSecretProvider(),localOwnerId,FINANCE_MIGRATIONS);
    }
    startupStage = "FINANCE_SERVICES_INIT";
    state.service = new FinanceService(db);
    state.budgetService = new BudgetService(db);
    const initializeStarted=performance.now();
    await state.service.initialize(import.meta.env.VITE_MYFIN_ACCEPTANCE === "1" ? ["personal","business"] : [state.entity]);
    console.info("MYFIN_STARTUP_TIMING:chart_initialize_ms",Math.round(performance.now()-initializeStarted));
    startupStage = "PENDING_TRANSACTION_RECOVERY";
    const recoveryStarted=performance.now();
    const recovery = await state.service.recoverPendingTransactions();
    console.info("MYFIN_STARTUP_TIMING:pending_recovery_ms",Math.round(performance.now()-recoveryStarted));
    state.ready = true;
    const today = new Date().toISOString().slice(0,10);
    $("budgetStart").value = today.slice(0,8)+"01"; $("budgetEnd").value = today; $("goalDate").min = today;
    startupStage = "INITIAL_DASHBOARD_REFRESH";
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
      await showLocalOwnerGate(true);
      authError("Workspace startup failed at " + startupStage + ": " + message);
      console.error("MYFIN_LOCAL_FIRST_STARTUP:FAIL_CLOSED", { stage: startupStage, error });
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
  $("niwayTransferExportPanel").hidden=!localFirstBuild;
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
  $("authTitle").textContent = localize(view==="register"?"Create your NIWAY account":view==="recovery"||view==="recoveryComplete"?"Recover your account":view==="verify"?"Verify your email":"Sign in to NIWAY");
  $("authIntro").textContent = localize(view==="verify"?"Enter the one-time code sent to your email.":view.startsWith("recovery")?"Complete secure account recovery.":"Access your NIWAY financial workspace.");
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
  if(!applicationBooted){applicationBooted=true;await boot();}
  else if(state.ready&&state.service&&previousEntity!==state.entity){
    await state.service.initialize([state.entity]);
    await refresh();
  }
  if(apiClient){
    void (async()=>{
      try{
        const organizations=apiMessage(await apiClient!.listOrganizations());
        if(organizations.length){
          const organization=organizations[0]!;
          const members=apiMessage(await apiClient!.listOrganizationMembers(organization.organizationId));
          renderOrganization(organization,members);
        } else { $("organizationPanel").hidden=true; }
      }catch(error){toast(error instanceof Error?error.message:"Organization list could not be loaded.");}
    })();
  }
}
async function renderStrategicPlan() {
  if(!state.settingsDb)return;
  const rows=await state.settingsDb.query<{setting_key:string;setting_value:string}>("SELECT setting_key,setting_value FROM app_settings WHERE setting_key IN (?,?,?)",["strategy.plan","strategy.actual","strategy.dailyPracticeLog"]);
  const values=new Map(rows.map(x=>[x.setting_key,x.setting_value]));
  const planRaw=values.get("strategy.plan"),actualRaw=values.get("strategy.actual"),logRaw=values.get("strategy.dailyPracticeLog");
  const summary=$("strategyPlanSummary"),timeline=$("strategyCalendarTimeline");
  const selectedCalendar=$<HTMLSelectElement>("strategyDisplayCalendar").value as "ETHIOPIAN"|"GREGORIAN";
  const selectedLocale=$<HTMLSelectElement>("language").value==="en"?"en":"am";
  const cadence=$<HTMLSelectElement>("strategyCadence").value as "daily"|"weekly"|"monthly"|"quarterly"|"annual";
  const currentPeriod=strategicCalendarPeriod(cadence,localTodayIso(),selectedCalendar,selectedLocale);
  $("strategyCurrentPeriod").textContent=currentPeriod.label+" · "+currentPeriod.startDate+" → "+currentPeriod.endDate;
  if(planRaw){try{
    const plan=JSON.parse(planRaw) as StrategicPlan & {calendarSystem?:"ETHIOPIAN"|"GREGORIAN"},objective=plan.objectives[0];
    const calendar=$<HTMLSelectElement>("strategyDisplayCalendar").value as "ETHIOPIAN"|"GREGORIAN";
    const locale=$<HTMLSelectElement>("language").value==="en"?"en":"am";
    const startParts=plan.startDate.split("-").map(Number),endParts=plan.endDate.split("-").map(Number);
    const startG={year:startParts[0]!,month:startParts[1]!,day:startParts[2]!},endG={year:endParts[0]!,month:endParts[1]!,day:endParts[2]!};
    const other=calendar==="ETHIOPIAN"?"GREGORIAN":"ETHIOPIAN";
    const dual=(date:{year:number;month:number;day:number})=>formatCalendarDate(date,calendar,locale)+" · "+formatCalendarDate(date,other,locale);
    const basis=plan.calendarSystem??"GREGORIAN";
    $<HTMLSelectElement>("strategyCalendar").value=basis;
    summary.innerHTML="<article class='plan-card'><h3>"+escapeHtml(plan.title)+"</h3><p><b>"+(locale==="am"?"የዕቅድ ጊዜ":"Plan period")+"</b><br>"+escapeHtml(dual(startG))+" → "+escapeHtml(dual(endG))+"</p><small>"+(locale==="am"?"የተመዘገበው የቀን መሠረት":"Plan date basis")+": "+(basis==="ETHIOPIAN"?"E.C.":"G.C.")+" · ISO Gregorian storage</small>"+(objective?"<p>"+escapeHtml(objective.title)+" · "+(actualRaw??String(objective.baseline))+" / "+objective.target+" "+escapeHtml(objective.unit)+"</p>":"")+"</article>";
    const periods=buildFiveYearStrategicCalendar(plan,calendar,locale,localTodayIso());
    timeline.innerHTML=periods.map((period,index)=>"<article class='plan-card'><h3>"+(locale==="am"?"ዓመት ":"Year ")+(index+1)+" · "+period.year+"</h3><p>"+escapeHtml(dual({year:Number(period.startDate.slice(0,4)),month:Number(period.startDate.slice(5,7)),day:Number(period.startDate.slice(8,10))}))+"<br>→ "+escapeHtml(dual({year:Number(period.endDate.slice(0,4)),month:Number(period.endDate.slice(5,7)),day:Number(period.endDate.slice(8,10))}))+"</p><small>"+(period.progress==="current"?(locale==="am"?"አሁን ያለበት":"Current"):period.progress==="completed"?(locale==="am"?"ተጠናቋል":"Completed"):(locale==="am"?"ወደፊት":"Upcoming"))+"</small></article>").join("");
    if(objective){
      const actual=actualRaw===undefined?objective.baseline:Number(actualRaw);
      const item=compareStrategicObjectives(plan,[{objectiveId:objective.id,actual}])[0]!;
      $("strategyActual").value=String(actual);
      summary.innerHTML+="<p class='muted'>"+Math.round(item.progressPercent)+"% · "+(locale==="am"?"የአምስት ዓመት ግብ እድገት":"Five-year objective progress")+" · "+(locale==="am"?"ቀሪ":"Remaining")+" "+item.variance+" "+escapeHtml(objective.unit)+"</p><div class='progress-track'><div class='progress-fill' style='width:"+item.progressPercent+"%'></div></div>";
    }
  }catch{summary.textContent="Saved strategic plan could not be read.";timeline.innerHTML="";}}
  else{summary.textContent="";timeline.innerHTML="";}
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
  if(!apiClient){$("currentSubscription").innerHTML="<b>Subscription status not connected</b><p>The catalogue and comparison above are available offline. A server-confirmed plan, renewal date and payment state require the NIWAY API.</p>";applyLanguage($<HTMLSelectElement>("language").value==="en"?"en":"am");return;}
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
  $("onboardingContinue").addEventListener("click",()=>{const steps=document.querySelectorAll<HTMLElement>("[data-tutorial-step]");if(tutorialStepIndex<steps.length-1){tutorialStepIndex++;renderTutorialStep();}else completeTutorial();});
  $("onboardingBack").addEventListener("click",()=>{tutorialStepIndex=Math.max(0,tutorialStepIndex-1);renderTutorialStep();});
  $("onboardingSkip").addEventListener("click",completeTutorial);
  $("replayTutorial").addEventListener("click",()=>showWelcomeTutorial(true));
  $("exportEncryptedBackup").addEventListener("click",async()=>{const key=$<HTMLInputElement>("backupExportKey").value,confirm=$<HTMLInputElement>("backupExportConfirm").value;try{if(key.length<12||key.length>128)throw new Error("Use a backup key between 12 and 128 characters.");if(key!==confirm)throw new Error("The backup keys do not match.");$("backupStatus").textContent="Creating authenticated encrypted backup…";const serialized=await createEncryptedBackupService().exportBackup(LOCAL_PERSONAL_DATABASE,key);const provider=new AndroidKeystoreSecretProvider();await provider.stageEncryptedBackup(serialized);const result=await provider.exportEncryptedBackupFile();$("backupStatus").textContent="Encrypted backup exported · "+Math.ceil(result.bytes/1024)+" KB. Keep the decryption key separately.";toast("Encrypted NIWAY backup exported.");}catch(error){$("backupStatus").textContent=error instanceof Error?error.message:"Encrypted backup export failed.";toast(error instanceof Error?error.message:"Encrypted backup export failed.");}finally{$<HTMLInputElement>("backupExportKey").value="";$<HTMLInputElement>("backupExportConfirm").value="";}});
  $("niwayImportBundle").addEventListener("click",async()=>{
    const passphrase=$<HTMLInputElement>("niwayMigrationPassphrase").value;let selected:{importId:string;bytes:number;serialized:string}|null=null;
    const button=$<HTMLButtonElement>("niwayImportBundle");button.disabled=true;
    try{
      if(passphrase.length<12||passphrase.length>1024)throw new Error("Enter the migration passphrase (12–1024 characters).");
      $("niwayMigrationStatus").textContent="Choose the encrypted bundle. The old NIWAY installation will not be modified.";
      selected=await niwayMigrationBridge.selectBundle();
      if(import.meta.env.VITE_NIWAY_MIGRATION_ACCEPTANCE==="1")await emitNativeSmokeMarker("NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS");
      $("niwayMigrationStatus").textContent="Authenticating the bundle and restoring encrypted databases…";
      const selectedHeader=JSON.parse(selected.serialized) as {magic?:string};
      const migrationService=new NiwayMigrationService(undefined,niwayMigrationBridge,async(database)=>{
        if(import.meta.env.VITE_NIWAY_MIGRATION_ACCEPTANCE==="1"&&selectedHeader.magic!=="MYFIN-ENCRYPTED-BACKUP"&&database.startsWith("myfin_business_")){
          let injected=false;try{injected=localStorage.getItem("niway:acceptance:v2-interruption-injected")==="1";}catch{/* no persisted injection marker */}
          if(!injected){
            try{localStorage.setItem("niway:acceptance:v2-interruption-injected","1");}catch{/* process restart remains the controlling evidence */}
            await emitNativeSmokeMarker("NIWAY_MIGRATION_INTERRUPTED_AFTER_DATABASE:PASS");
            // CI force-stops this process at the durable first-database checkpoint.
            await new Promise<void>(()=>undefined);
          }
        }
      });
      const isV1=selectedHeader.magic==="MYFIN-ENCRYPTED-BACKUP";
      const result=isV1
        ? await migrationService.importLegacyV1Backup(selected.serialized,passphrase)
        : await migrationService.importBundle(selected.serialized,passphrase);
      if(import.meta.env.VITE_NIWAY_MIGRATION_ACCEPTANCE==="1")await emitNativeSmokeMarker(isV1?"NIWAY_MIGRATION_V1_IMPORT_ACCEPTANCE:PASS":"NIWAY_MIGRATION_V2_IMPORT_ACCEPTANCE:PASS");
      if(import.meta.env.VITE_NIWAY_MIGRATION_ACCEPTANCE==="1"&&!isV1){
        // Re-open the already-promoted bundle read-only. The target adapter
        // verifies both databases without re-importing or changing their rows.
        const replay=await migrationService.importBundle(selected.serialized,passphrase);
        if(replay.restoredDatabases.length!==result.restoredDatabases.length)
          throw new Error("Promoted V2 replay returned an incomplete database inventory.");
        await emitNativeSmokeMarker("NIWAY_MIGRATION_PROMOTED_IDEMPOTENCE_ACCEPTANCE:PASS");
      }
      $("niwayMigrationStatus").textContent="Verified and staged "+result.restoredDatabases.length+" database(s). V1 files contain only the personal database; use a V2 bundle for all business workspaces.";
      $<HTMLInputElement>("niwayMigrationPassphrase").value="";$("niwayMigrationPanel").hidden=true;
      if(await localOwnerVault.hasOwner()){
        const session=await localOwnerVault.currentSession();
        if(session&&await localOwnerVault.isUnlocked())await openLocalWorkspace(session);
        else await showLocalOwnerGate(true);
      }else await showLocalOwnerGate(false);
    }catch(error){$("niwayMigrationStatus").textContent=error instanceof Error?error.message:"NIWAY migration import failed. Existing data was preserved.";}
    finally{if(selected)await niwayMigrationBridge.deleteSelectedBundle(selected.importId).catch(()=>undefined);button.disabled=false;}
  });
  $("niwayAbortMigration").addEventListener("click",async()=>{
    const journal=await niwayMigrationBridge.getJournal();
    if(!journal?.bundleId||journal.status!=="IMPORTING")return;
    if(!window.confirm("Discard the incomplete NIWAY staging area? The old NIWAY installation is not affected."))return;
    try{await niwayMigrationBridge.abortMigration(journal.bundleId);$("niwayAbortMigration").hidden=true;$("niwayMigrationStatus").textContent="Incomplete NIWAY staging was removed. You may select a bundle again or continue fresh.";}
    catch(error){$("niwayMigrationStatus").textContent=error instanceof Error?error.message:"Unable to discard incomplete staging.";}
  });
  $("niwayStartFresh").addEventListener("click",async()=>{
    try{await niwayMigrationBridge.skipMigration();$("niwayMigrationPanel").hidden=true;await showLocalOwnerGate(false);}
    catch(error){$("niwayMigrationStatus").textContent=error instanceof Error?error.message:"Unable to record the fresh-install choice.";}
  });
  $("niwayExportBundle").addEventListener("click",async()=>{
    const passphrase=$<HTMLInputElement>("niwayExportPassphrase").value,confirm=$<HTMLInputElement>("niwayExportConfirm").value;
    const button=$<HTMLButtonElement>("niwayExportBundle");button.disabled=true;
    try{
      if(passphrase.length<12||passphrase.length>1024)throw new Error("Use a migration passphrase between 12 and 1024 characters.");
      if(passphrase!==confirm)throw new Error("The migration passphrases do not match.");
      $("niwayExportStatus").textContent="Collecting personal and business database inventories…";
      const serialized=await new NiwayMigrationService(niwayMigrationBridge).exportBundle(passphrase);
      $("niwayExportStatus").textContent="Bundle encrypted. Choose a secure destination in Android Files…";
      const result=await niwayMigrationBridge.exportBundleToSaf(serialized);
      $("niwayExportStatus").textContent="Complete encrypted migration bundle exported · "+Math.ceil(result.bytes/1024)+" KB. Your NIWAY data remains unchanged.";
    }catch(error){$("niwayExportStatus").textContent=error instanceof Error?error.message:"NIWAY migration export failed.";}
    finally{$<HTMLInputElement>("niwayExportPassphrase").value="";$<HTMLInputElement>("niwayExportConfirm").value="";button.disabled=false;}
  });
  $("onboardingLocale").addEventListener("change",()=>{const locale=$<HTMLSelectElement>("onboardingLocale").value as "am"|"en";$<HTMLSelectElement>("ownerLocale").value=locale;applyLanguage(locale);updateBirthMonthOptions("owner");});
  for(const prefix of ["owner","profile"] as const){$<HTMLSelectElement>(prefix+"BirthCalendar").addEventListener("change",()=>updateBirthMonthOptions(prefix));$<HTMLInputElement>(prefix+"BirthYear").addEventListener("change",()=>updateBirthMonthOptions(prefix));$<HTMLSelectElement>(prefix+"BirthMonth").addEventListener("change",()=>updateBirthMonthOptions(prefix));}
  $("entryDate").addEventListener("input",updateEntryDateMonthName);
  $("reportPeriod").addEventListener("change",()=>renderReports(0n,0n));$("reportCalendar").addEventListener("change",()=>renderReports(0n,0n));
  for(const [id,format] of [["exportReportCsv","csv"],["exportReportXlsx","xlsx"],["exportReportPdf","pdf"]] as const){$(id).addEventListener("click",async()=>{const buttons=["exportReportCsv","exportReportXlsx","exportReportPdf"].map(key=>$<HTMLButtonElement>(key));buttons.forEach(button=>button.disabled=true);try{await exportCurrentReport(format);}catch(error){toast(error instanceof Error?error.message:"Report export failed.");}finally{buttons.forEach(button=>button.disabled=false);}});}
  $("printReport").addEventListener("click",()=>window.print());
  $("backToTransactions").addEventListener("click",()=>navigate("transactions"));
  $("strategyDisplayCalendar").addEventListener("change",()=>void renderStrategicPlan());
  $("strategyCadence").addEventListener("change",()=>void renderStrategicPlan());
  $("strategyPlanForm").addEventListener("submit",async event=>{event.preventDefault();try{const calendar=$<HTMLSelectElement>("strategyCalendar").value as "ETHIOPIAN"|"GREGORIAN";const readDate=(id:string)=>{const parts=$<HTMLInputElement>(id).value.trim().split("-").map(Number);if(parts.length!==3||parts.some(value=>!Number.isInteger(value)))throw new Error("Enter a valid YYYY-MM-DD date in the selected calendar.");return formatIsoDate(calendarDateToGregorian({year:parts[0]!,month:parts[1]!,day:parts[2]!,calendar}));};const plan:StrategicPlan & {calendarSystem:"ETHIOPIAN"|"GREGORIAN"}={id:crypto.randomUUID(),title:$<HTMLInputElement>("strategyTitle").value.trim(),startDate:readDate("strategyStart"),endDate:readDate("strategyEnd"),calendarSystem:calendar,objectives:[{id:crypto.randomUUID(),title:$<HTMLInputElement>("strategyObjective").value.trim(),metric:"user-defined",baseline:Number($<HTMLInputElement>("strategyBaseline").value),target:Number($<HTMLInputElement>("strategyTarget").value),unit:"user-defined"}]};validateFiveYearPlan(plan);await saveSetting("strategy.plan",JSON.stringify(plan));await saveSetting("strategy.actual",String(plan.objectives[0]!.baseline));$<HTMLSelectElement>("strategyDisplayCalendar").value=calendar;await renderStrategicPlan();toast("Five-year strategic plan saved securely.");}catch(error){toast(error instanceof Error?error.message:"Strategic plan could not be saved.");}});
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
  const openTransactionFromList=(event:Event)=>{const target=event.target;if(!(target instanceof Element)||target.closest("button"))return;const row=target.closest<HTMLElement>("[data-open-transaction]");if(row?.dataset.openTransaction)openTransactionDetail(row.dataset.openTransaction);};
  $("recent").addEventListener("click",openTransactionFromList);
  const openTransactionFromKeyboard=(event:KeyboardEvent)=>{if(event.key!=="Enter"&&event.key!==" ")return;const target=event.target;if(!(target instanceof HTMLElement))return;const row=target.closest<HTMLElement>("[data-open-transaction]");if(row){event.preventDefault();if(row.dataset.openTransaction)openTransactionDetail(row.dataset.openTransaction);}};
  $("recent").addEventListener("keydown",openTransactionFromKeyboard);$("allTransactions").addEventListener("keydown",openTransactionFromKeyboard);
  $("allTransactions").addEventListener("click",async event=>{
    const target=event.target;if(!(target instanceof Element))return;
    const reverseButton=target.closest<HTMLButtonElement>("[data-reverse-transaction]");
    if(!reverseButton){openTransactionFromList(event);return;}
    const button=reverseButton;
    if(!state.service)return;
    if(!window.confirm("This creates an immutable correction entry; the original record will remain in the ledger. Continue?"))return;
    button.disabled=true;
    try{
      await state.service.reverseTransaction(state.entity,button.dataset.reverseTransaction!,new Date().toISOString().slice(0,10),globalThis.crypto.randomUUID());
      await refresh();toast("Correction reversal posted. The original record remains unchanged.");
    }catch(error){toast(error instanceof Error?error.message:"The correction could not be posted.");}
    finally{button.disabled=false;}
  });
  const openAccountFromRow=(target:Element|null):boolean=>{
    if(!target)return false;
    const row=target.closest<HTMLElement>("[data-account-detail]");
    if(!row)return false;
    void openAccountDetail(row.dataset.accountDetail!);
    return true;
  };
  $("accountList").addEventListener("click",async event=>{
    const target=event.target;if(!(target instanceof Element))return;
    const button=target.closest<HTMLButtonElement>("[data-deactivate-account]");
    if(!button){openAccountFromRow(target);return;}
    if(!state.service)return;button.disabled=true;
    try { const changed=await state.service.deactivateAccount(state.entity,button.dataset.deactivateAccount!);if(!changed)throw new Error("Account is already inactive or outside this workspace.");await refresh();toast("Account deactivated."); }
    catch(error){toast(error instanceof Error?error.message:"Account could not be deactivated.");}
    finally{button.disabled=false;}
  });
  $("accountList").addEventListener("keydown",event=>{
    const target=event.target;if(!(target instanceof HTMLElement)||!target.matches("[data-account-detail]"))return;
    if(event.key!=="Enter"&&event.key!==" ")return;
    event.preventDefault();openAccountFromRow(target);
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
  $("accountEditForm").addEventListener("submit",async event=>{event.preventDefault();if(!state.service||!state.ready)return;const button=$<HTMLButtonElement>("saveAccountEdits");button.disabled=true;try{const id=$<HTMLInputElement>("accountEditId").value;await state.service.updateAccount(state.entity,id,{name:$<HTMLInputElement>("accountEditName").value,code:$<HTMLInputElement>("accountEditCode").value,description:$<HTMLTextAreaElement>("accountEditDescription").value,parentAccountId:$<HTMLSelectElement>("accountParentEdit").value||null,normalBalance:$<HTMLSelectElement>("accountNormalBalance").value as "debit"|"credit",isPosting:$<HTMLInputElement>("accountIsPosting").checked});await refresh();await openAccountDetail(id);toast("Chart of accounts updated.");}catch(error){toast(error instanceof Error?error.message:"Account update failed.");}finally{button.disabled=false;}});
  $("createChildAccount").addEventListener("click",async()=>{if(!state.service||!state.ready)return;const parentId=$<HTMLInputElement>("accountEditId").value,parent=state.accounts.find(x=>x.id===parentId);if(!parent)return;try{const child=await state.service.createAccount({entityId:state.entity,name:localize("New child account"),accountType:parent.accountType,currency:parent.currency,parentAccountId:parentId});await refresh();await openAccountDetail(child.id);}catch(error){toast(error instanceof Error?error.message:"Child account could not be created.");}});
  $("backToAccounts").addEventListener("click",()=>navigate("accounts"));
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
      await continueAfterLocalOwnerUnlock(session);
      for(const [key,value] of Object.entries({firstName:first,fatherName:father,lastName:last,displayName,email,phone,sex,birthDate:birth.canonical,birthDateCalendar:birth.calendar,birthDateYear:birth.year,birthDateMonth:birth.month,birthDateDay:birth.day,locale}))await saveSetting("profile."+key,value);
      await saveSetting("ui.language",locale);await saveSetting("ui.calendar","ETHIOPIAN");$<HTMLSelectElement>("language").value=locale;$<HTMLSelectElement>("profileLocale").value=locale+"-ET";applyLanguage(locale);
      $<HTMLInputElement>("profileName").value=displayName;$<HTMLInputElement>("profileEmail").value=email;$<HTMLInputElement>("profilePhone").value=phone;$<HTMLInputElement>("profileFirstName").value=first;$<HTMLInputElement>("profileFatherName").value=father;$<HTMLInputElement>("profileLastName").value=last;$<HTMLSelectElement>("profileSex").value=sex;$<HTMLSelectElement>("profileBirthCalendar").value=birth.calendar;$<HTMLInputElement>("profileBirthYear").value=birth.year;updateBirthMonthOptions("profile");$<HTMLSelectElement>("profileBirthMonth").value=birth.month;$<HTMLInputElement>("profileBirthDay").value=birth.day;
      $("ownerEnrollForm").reset();
    }catch(error){try{if(await localOwnerVault.hasOwner()){await localOwnerVault.lock();await showLocalOwnerGate(true);}}catch{/* preserve the original enrollment or restore failure */}authError(error instanceof Error?error.message:"Local owner enrollment failed.");}
    finally{button.disabled=false;$<HTMLInputElement>("ownerEnrollCredential").value="";$<HTMLInputElement>("ownerEnrollConfirm").value="";}
  });
  $("ownerPinUnlockForm").addEventListener("submit",async event=>{
    event.preventDefault();clearAuthError();const button=$<HTMLButtonElement>("ownerPinUnlockSubmit");button.disabled=true;
    let authStage = "NATIVE_OWNER_PIN_UNLOCK";
    try{const session=await localOwnerVault.unlockWithPin($<HTMLInputElement>("ownerUnlockPin").value);authStage="ENCRYPTED_WORKSPACE_OPEN_AFTER_PIN_UNLOCK";$("ownerPinUnlockForm").reset();await continueAfterLocalOwnerUnlock(session);}
    catch(error){await showLocalOwnerGate(true);authError(error instanceof Error?error.message:"Unable to unlock NIWAY with PIN.");console.error("MYFIN_OWNER_UNLOCK:FAIL",{stage:authStage,error});}
    finally{button.disabled=false;$<HTMLInputElement>("ownerUnlockPin").value="";}
  });
  $("useOwnerPassphrase").addEventListener("click",()=>{$("ownerPinUnlockForm").hidden=true;$("ownerUnlockForm").hidden=false;$<HTMLInputElement>("ownerUnlockCredential").focus();});
  $("ownerBiometricUnlock").addEventListener("click",async()=>{
    const button=$<HTMLButtonElement>("ownerBiometricUnlock");button.disabled=true;
    let authStage = "NATIVE_OWNER_BIOMETRIC_UNLOCK";
    try{const session=await localOwnerVault.unlockWithBiometric();authStage="ENCRYPTED_WORKSPACE_OPEN_AFTER_BIOMETRIC_UNLOCK";await continueAfterLocalOwnerUnlock(session);}
    catch(error){await showLocalOwnerGate(true);authError(error instanceof Error?error.message:"Biometric unlock failed. Use your PIN or password.");console.error("MYFIN_OWNER_UNLOCK:FAIL",{stage:authStage,error});}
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
    const originalText=button.textContent??"Unlock NIWAY";
    const started=performance.now();
    let authStage = "NATIVE_OWNER_PASSWORD_UNLOCK";
    button.textContent="Unlocking…";$("authIntro").textContent="Unlocking encrypted finance data…";
    const credential=$<HTMLInputElement>("ownerUnlockCredential").value;
    try{
      const nativeStarted=performance.now();
      const session=await localOwnerVault.unlock({ownerId:"",unlockCredential:credential});
      console.info("MYFIN_STARTUP_TIMING:native_owner_unlock_ms",Math.round(performance.now()-nativeStarted));
      $("ownerUnlockForm").reset();
      authStage = "ENCRYPTED_WORKSPACE_OPEN_AFTER_PASSWORD_UNLOCK";
      $("authIntro").textContent="Opening encrypted workspace…";
      await continueAfterLocalOwnerUnlock(session);
      console.info("MYFIN_STARTUP_TIMING:unlock_to_workspace_ms",Math.round(performance.now()-started));
    }catch(error){
      await localOwnerVault.lock().catch(()=>undefined);
      await showLocalOwnerGate(true);
      authError(error instanceof Error?error.message:"Unable to unlock NIWAY.");
      console.error("MYFIN_OWNER_UNLOCK:FAIL", { stage: authStage, error });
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
    e.preventDefault();clearAuthError();if(!apiClient){authError("NIWAY secure API is not configured.");return;}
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
async function runLocalOwnerAcceptance() {
  const keyProvider=new AndroidKeystoreSecretProvider();
  const credential="NIWAY-CI-Owner-Unlock-2026";
  let stage="START";
  try {
    const hasOwner=await localOwnerVault.hasOwner();
    if(!hasOwner) {
      stage="OWNER_ENROLLMENT";
      showLocalOwnerGate(false);
      $<HTMLInputElement>("ownerDisplayName").value="NIWAY CI Owner";
      $<HTMLInputElement>("ownerFirstName").value="NIWAY";$<HTMLInputElement>("ownerFatherName").value="CI";$<HTMLInputElement>("ownerLastName").value="Owner";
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
      await waitForLocalOwner(()=>$("authError").hidden===false,"wrong-credential screen rejection");
      if(await localOwnerVault.isUnlocked())throw new Error("Wrong credentials unlocked the native owner vault.");
      let lockedKeyDenied=false;
      try { await keyProvider.getOrCreateSecret("myfin_owner_acceptance"); } catch { lockedKeyDenied=true; }
      if(!lockedKeyDenied)throw new Error("SQLCipher key access was allowed while the owner vault was locked.");
      stage="CORRECT_PASSPHRASE_UNLOCK";
      $<HTMLInputElement>("ownerUnlockCredential").value=credential;
      submitLocalOwnerForm("ownerUnlockForm");
      await waitForLocalOwner(async()=>!$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked(),"correct-credential screen unlock",90000);
      await localOwnerVault.setPin("482913");
      await lockLocalWorkspace();
      stage="WRONG_PIN_REJECTION";
      $<HTMLInputElement>("ownerUnlockPin").value="000000";
      submitLocalOwnerForm("ownerPinUnlockForm");
      await waitForLocalOwner(()=>$("authError").hidden===false,"wrong-PIN rejection");
      if(await localOwnerVault.isUnlocked())throw new Error("Wrong PIN unlocked the native owner vault.");
      stage="CORRECT_PIN_UNLOCK";
      $<HTMLInputElement>("ownerUnlockPin").value="482913";
      submitLocalOwnerForm("ownerPinUnlockForm");
      await waitForLocalOwner(async()=>!$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked(),"correct-PIN screen unlock",90000);
      await localOwnerVault.recordAcceptanceMarker("PIN_WRONG_CREDENTIAL_REJECTED_AND_CORRECT_PIN_UNLOCK_PASS");
      stage="BUSINESS_VAULT_REGISTRATION";
      if(!localBusinessVaultService||!state.service)throw new Error("Business vault acceptance requires the personal registry and finance service.");
      const businessPassword="NIWAY-CI-business-password-2026";
      const registered=await localBusinessVaultService.registerBusiness({
        legalName:"NIWAY CI Trading PLC",displayName:"NIWAY CI Trading",registrationNumber:"CI-0001",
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
        legalName:"NIWAY CI Services PLC",displayName:"NIWAY CI Services",countryCode:"ET",baseCurrency:"USD",passwordMode:"personal"
      });
      const personalPasswordVault=await localBusinessVaultService.openBusiness(personalPasswordBusiness.businessId);
      const usdAccounts=await personalPasswordVault.finance.listAccounts(personalPasswordVault.profile.entityId);
      if(!usdAccounts.some(account=>account.code==="4000-USD"&&account.currency==="USD"))throw new Error("Personal-password business vault did not apply its registered base currency.");
      const businessMetadata=await personalPasswordVault.database.query<{display_name:string;base_currency:string}>("SELECT display_name,base_currency FROM entities WHERE id=?",[personalPasswordVault.profile.entityId]);
      if(businessMetadata[0]?.display_name!=="NIWAY CI Services"||businessMetadata[0]?.base_currency!=="USD")throw new Error("Registered business identity or base currency was not applied to its ledger.");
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
      await waitForLocalOwner(async()=>!$("application").hidden&&state.ready&&await localOwnerVault.isUnlocked(),"owner unlock screen after process restart",90000);
      stage="PROCESS_RESTART_BUSINESS_VAULT_REOPEN";
      if(!localBusinessVaultService)throw new Error("Business vault registry was not restored after owner unlock.");
      const registeredBusinesses=await localBusinessVaultService.listBusinesses();
      if(registeredBusinesses.length!==2)throw new Error("Business registration metadata did not survive process restart.");
      const protectedBusiness=registeredBusinesses.find(item=>item.displayName==="NIWAY CI Trading");
      const personalPasswordBusinessAfterRestart=registeredBusinesses.find(item=>item.displayName==="NIWAY CI Services");
      if(!protectedBusiness||!personalPasswordBusinessAfterRestart)throw new Error("A registered business was missing after restart.");
      let wrongBusinessPasswordRejected=false;
      try{await localBusinessVaultService.openBusiness(protectedBusiness.businessId,"NIWAY-CI-wrong-business-password");}
      catch{wrongBusinessPasswordRejected=true;}
      if(!wrongBusinessPasswordRejected)throw new Error("Wrong business password was accepted after process restart.");
      const reopenedBusiness=await localBusinessVaultService.openBusiness(protectedBusiness.businessId,"NIWAY-CI-business-password-2026");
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
    await localOwnerVault.lock().catch(()=>undefined);
    await localOwnerVault.recordAcceptanceMarker("FAIL_STAGE_"+stage).catch(()=>undefined);
    const rawReason=error instanceof Error?error.message:"UNKNOWN";
    const safeReason=rawReason
      .replace(/NIWAY-CI-Owner-Unlock-2026|NIWAY-CI-business-password-2026|ci-owner@example.invalid|\\+251900000001/g,"REDACTED")
      .toUpperCase().replace(/[^A-Z0-9]+/g,"_").replace(/^_+|_+$/g,"").slice(0,36)||"UNKNOWN";
    await localOwnerVault.recordAcceptanceMarker("FAIL_CAUSE_"+safeReason).catch(()=>undefined);
    await localOwnerVault.recordAcceptanceMarker("FAIL");
    console.error("MYFIN_OWNER_ACCEPTANCE:FAIL",error);
  }
}
async function showNiwayMigrationGate(): Promise<void> {
  $("authGate").hidden = false; $("application").hidden = true;
  $("niwayMigrationPanel").hidden = false; $("localOwnerPanel").hidden = true;
  $("welcomeTutorial").hidden = true; $("authTitle").hidden = true; $("authIntro").hidden = true;
  document.querySelectorAll<HTMLElement>(".auth-tabs").forEach(node => node.hidden = true);
  const journal = await niwayMigrationBridge.getJournal();
  const missing = journal?.status === "PROMOTED" ? await niwayMigrationBridge.missingPromotedDatabases() : [];
  $("niwayAbortMigration").hidden = journal?.status !== "IMPORTING";
  if (missing.length) {
    $("niwayStartFresh").hidden = true;
    $("niwayMigrationStatus").textContent = "A previously promoted migration is missing database files: " + missing.join(", ") + ". Re-select the original authenticated bundle to repair it. NIWAY will not create an empty replacement database.";
  } else {
    $("niwayStartFresh").hidden = false;
    $("niwayMigrationStatus").textContent = journal?.status === "IMPORTING"
      ? "An earlier import was interrupted. Select the same encrypted bundle and enter its passphrase to resume safely."
      : "Import your existing encrypted NIWAY data, or explicitly choose a fresh NIWAY workspace.";
  }
}
async function showLocalOwnerGate(hasOwner:boolean) {
  $("authGate").hidden=false;$("application").hidden=true;
  $("localOwnerPanel").hidden=false;
  document.querySelectorAll<HTMLElement>(".auth-tabs,#loginForm,#registerForm,#verifyEmailForm,#recoveryStartForm,#recoveryCompleteForm").forEach(node=>(node as HTMLElement).hidden=true);
  const [hasPin,biometric]=hasOwner?await Promise.all([localOwnerVault.hasPin().catch(()=>false),localOwnerVault.biometricStatus().catch(()=>({enabled:false,available:false}))]):[false,{enabled:false,available:false}];
  const am=document.documentElement.lang==="am";
  const acceptanceMode=import.meta.env.VITE_MYFIN_OWNER_ACCEPTANCE==="1"||import.meta.env.VITE_MYFIN_ACCEPTANCE==="1";let tutorialSeen=false;try{tutorialSeen=localStorage.getItem("myfin:onboarding:tutorial:v3")==="complete";}catch{/* treat as first launch */}
  $("welcomeTutorial").hidden=hasOwner||acceptanceMode||tutorialSeen;
  if(!hasOwner&&!acceptanceMode&&!tutorialSeen){tutorialStepIndex=0;renderTutorialStep();}
  $("authTitle").hidden=!hasOwner&&!acceptanceMode&&!tutorialSeen;$("authIntro").hidden=!hasOwner&&!acceptanceMode&&!tutorialSeen;
  $("ownerEnrollForm").hidden=hasOwner||(!acceptanceMode&&!tutorialSeen);$("ownerUnlockForm").hidden=!hasOwner||hasPin;$("ownerPinUnlockForm").hidden=!hasOwner||!hasPin;
  if(!hasOwner){$<HTMLSelectElement>("ownerLocale").value=$<HTMLSelectElement>("onboardingLocale").value;updateBirthMonthOptions("owner");}
  $("ownerBiometricUnlock").hidden=!hasOwner||!biometric.enabled;
  $("pinStatus").textContent=hasPin?(am?"የፒን መክፈቻ ነቅቷል። የይለፍ ቃሉም አሁንም ይገኛል።":"PIN unlock is enabled. Your password remains available."):(am?"የአካባቢ ፒን አልተዘጋጀም።":"No local PIN is configured.");
  $("biometricSettingsButton").textContent=biometric.enabled?(am?"ባዮሜትሪክ መክፈቻን ያቦዝኑ":"Disable biometric unlock"):(am?"ባዮሜትሪክ መክፈቻ ያንቁ":"Enable biometric unlock");
  $("biometricStatus").textContent=biometric.enabled?(am?"ባዮሜትሪክ መክፈቻ በዚህ መሣሪያ ነቅቷል።":"Biometric unlock is enabled on this device."):(biometric.available?(am?"ጠንካራ ባዮሜትሪክ ማረጋገጫ ዝግጁ ነው።":"Strong biometrics are available on this device."):(am?"ጠንካራ ባዮሜትሪክ አልተመዘገበም ወይም አይገኝም።":"Strong biometrics are not available or not enrolled."));
  $("authTitle").textContent=hasOwner?(am?"ንዋይ ይክፈቱ":"Unlock NIWAY"):(am?"የንዋይ መለያ ይፍጠሩ":"Create your NIWAY profile");
  $("authIntro").textContent=hasOwner?(am?"የፋይናንስ ውሂብዎ በዚህ መሣሪያ ላይ ይቆያል። ለመቀጠል የይለፍ ቃልዎን ያስገቡ።":"Your finance data stays on this device. Enter your password to continue."):(am?"የግል መረጃዎን ያስገቡ እና የተመሰጠረ የንዋይ ማከማቻ ይፍጠሩ።":"Enter your profile details and create your encrypted NIWAY vault.");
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
async function continueAfterLocalOwnerUnlock(session:import("../src/platform/local-runtime-contracts.js").LocalOwnerSession):Promise<void> {
  localOwnerId=session.owner.ownerId;
  if(localFirstBuild) {
    const journal=await niwayMigrationBridge.getJournal();
    if(journal?.status==="IMPORTING") {
      await showNiwayMigrationGate();
      if(import.meta.env.VITE_NIWAY_MIGRATION_ACCEPTANCE==="1") {
        await emitNativeSmokeMarker("NIWAY_MIGRATION_OWNER_REUNLOCK_ACCEPTANCE:PASS");
        scheduleNiwayAcceptanceImport();
      }
      return;
    }
  }
  await openLocalWorkspace(session);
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
function scheduleNiwayAcceptanceImport():void {
  const scenario=import.meta.env.VITE_NIWAY_MIGRATION_ACCEPTANCE_SCENARIO;
  if(scenario!=="v1"&&scenario!=="v2")return;
  const field=$<HTMLInputElement>("niwayMigrationPassphrase");
  field.value="NIWAY-CI-Migration-Passphrase-2026";
  window.setTimeout(()=>{$<HTMLButtonElement>("niwayImportBundle").click();},1200);
}
async function startAuthentication() {
  if(import.meta.env.VITE_NIWAY_MIGRATION_ACCEPTANCE==="1"){
    try{
      const prior=await niwayMigrationBridge.getJournal();
      if(!prior){
        await showNiwayMigrationGate();
        if((await CapacitorSQLite.isDatabase({database:LOCAL_PERSONAL_DATABASE})).result)throw new Error("Fresh-install migration gate created the personal database before a user decision.");
        await emitNativeSmokeMarker("NIWAY_MIGRATION_GATE_ACCEPTANCE:PASS");
        await verifyNiwayMigrationJournalNativeBridge();
        await emitNativeSmokeMarker("NIWAY_MIGRATION_JOURNAL_ACCEPTANCE:PASS");
        const {prepareNiwayMigrationAcceptanceFixtures}=await import("../src/security/niway-migration-acceptance-fixtures.js");
        await prepareNiwayMigrationAcceptanceFixtures(FINANCE_MIGRATIONS);
        await emitNativeSmokeMarker("NIWAY_MIGRATION_FIXTURES_READY:PASS");
        scheduleNiwayAcceptanceImport();
      }else if(prior.status==="SKIPPED"){
        await showLocalOwnerGate(false);
        if((await CapacitorSQLite.isDatabase({database:LOCAL_PERSONAL_DATABASE})).result)throw new Error("Fresh-install choice unexpectedly created a finance database before owner enrollment.");
      }else if(prior.status==="IMPORTING"){
        if(!(await localOwnerVault.hasOwner())) {
          await showLocalOwnerGate(false);
          throw new Error("The interrupted NIWAY migration requires the existing local owner profile before it can resume.");
        }
        if(import.meta.env.VITE_NIWAY_MIGRATION_ACCEPTANCE==="1") {
          const currentSession=await localOwnerVault.currentSession();
          const session=currentSession&&await localOwnerVault.isUnlocked()
            ? currentSession
            : await localOwnerVault.unlock({ownerId:"",unlockCredential:"NIWAY-CI-Owner-Unlock-2026"});
          await continueAfterLocalOwnerUnlock(session);
          if(prior.bundleId&&prior.databases?.length&&prior.verified?.length===1)
            await emitNativeSmokeMarker("NIWAY_MIGRATION_RESTART_ACCEPTANCE:PASS");
        } else {
          // Production resume requires the user's normal password, PIN, or biometric.
          await showLocalOwnerGate(true);
        }
      }else if(prior.status==="PROMOTED"){
        const missing=await niwayMigrationBridge.missingPromotedDatabases();
        if(missing.length)await showNiwayMigrationGate();
        else await emitNativeSmokeMarker("NIWAY_MIGRATION_RESTART_ACCEPTANCE:PASS");
      }else{
        await verifyNiwayMigrationJournalNativeBridge();
        await emitNativeSmokeMarker("NIWAY_MIGRATION_JOURNAL_ACCEPTANCE:PASS");
      }
      console.info("NIWAY_MIGRATION_NATIVE_ACCEPTANCE:PASS");
    }catch(error){
      await emitNativeSmokeMarker("NIWAY_MIGRATION_JOURNAL_ACCEPTANCE:FAIL").catch(()=>undefined);
      console.error("NIWAY_MIGRATION_NATIVE_ACCEPTANCE:FAIL",error);
    }
    return;
  }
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
      const journal=await niwayMigrationBridge.getJournal();
      if(journal?.status==="PROMOTED"){
        const missing=await niwayMigrationBridge.missingPromotedDatabases();
        if(missing.length){await showNiwayMigrationGate();return;}
      }
      if(journal?.status==="IMPORTING"||(!hasOwner&&journal?.status!=="SKIPPED"&&journal?.status!=="PROMOTED")){
        await showNiwayMigrationGate();return;
      }
      if(!hasOwner){await showLocalOwnerGate(false);return;}
      if(session&&await localOwnerVault.isUnlocked())await openLocalWorkspace(session);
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
  if(showFirstRunTutorial())return;
  if(!Capacitor.isNativePlatform()||Capacitor.getPlatform()!=="android"){authError("NIWAY authentication requires the native Android application.");return;}
  const baseUrl=(import.meta.env.VITE_MYFIN_API_BASE_URL as string|undefined)?.trim();
  if(!baseUrl){authView("login");authError("NIWAY secure API endpoint is not configured in this build. Sign-in and registration are disabled until the production API is configured.");return;}
  try{
    const { HttpMyfinApiClient } = await import("../src/platform/http-client.js");
    apiClient=new HttpMyfinApiClient(baseUrl,sessionVault);
    const saved=await sessionVault.read();if(!saved){authView("login");return;}
    let profile=await apiClient.getProfile();
    if(!profile.ok){const refreshed=await apiClient.refresh(saved.refreshToken);if(!refreshed.ok)throw new Error("Your session expired. Please sign in again.");profile=await apiClient.getProfile();}
    await openApplication(apiMessage(profile));
  }catch(error){authView("login");authError(error instanceof Error?error.message:"Unable to verify the saved NIWAY session.");}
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
function dismissSplash():void {const splash=$("splash");splash.classList.add("splash-hide");window.setTimeout(()=>splash.remove(),500);}
void startAuthentication().catch(error=>{authError(error instanceof Error?error.message:"NIWAY could not start securely.");}).finally(dismissSplash);
