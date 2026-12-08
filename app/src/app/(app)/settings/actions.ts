"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { isLang } from "@/lib/i18n";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { can, getCurrentUser } from "@/lib/auth";
import type { Database, Json } from "@/lib/supabase/database.types";
import { billFormat, DEFAULT_BILL_FORMAT, type BillFormat } from "@/lib/bill-format";

import { friendlyDbError } from "@/lib/db-error";
export type Result = { ok: true; message?: string } | { ok: false; error: string };

export type TaxComponent = { name: string; rate: number; compound: boolean; applies_when: "always" | "intra_region" | "inter_region" };

function done(message: string): Result {
  revalidatePath("/settings");
  revalidatePath("/pos");
  revalidatePath("/menu");
  revalidatePath("/", "layout");
  return { ok: true, message };
}

/** The outlet's bill prefix (Settings → Bill layout). The database checks the rights and the format. */
export async function setBillPrefix(prefix: string): Promise<Result> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_bill_prefix", { p_prefix: prefix.trim() });
  if (error) return { ok: false, error: friendlyDbError(error).replace(/\s*\([a-z]+\.[a-z_]+\)/, "") };
  const r = (data ?? {}) as { changed?: boolean; next_number?: string };
  if (!r.changed) return { ok: true, message: "Nothing changed." };
  revalidatePath("/settings/bill");
  return { ok: true, message: `Saved. The next bill will be ${r.next_number ?? ""}.` };
}

/** Restaurant, branch, receipt, service charge and rounding. The database validates each value. */
export async function saveSettings(settings: Record<string, string | boolean | number>): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_settings", { p_settings: settings as unknown as Json });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done("Settings saved.");
}

/**
 * How the printed bill looks (Settings → Bill layout), and the logo on it.
 * `logo`: leave out to keep the current one, "" to remove it, or a small
 * PNG / JPEG picture as a data URL.
 */
export async function saveBillLayout(format: BillFormat, logo?: string): Promise<Result> {
  if (logo && (logo.length > 140000 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo))) {
    return { ok: false, error: "The logo must be a small PNG or JPEG picture. Choose it again, or use a simpler picture." };
  }
  // Only known choices are sent, and only the ones that differ from the standard layout.
  const clean = billFormat(format);
  const changed: Record<string, string | boolean> = {};
  for (const k of Object.keys(DEFAULT_BILL_FORMAT) as (keyof BillFormat)[]) {
    if (clean[k] !== DEFAULT_BILL_FORMAT[k]) changed[k] = clean[k];
  }
  const settings: Record<string, Json> = { bill_format: changed };
  if (logo !== undefined) settings.logo = logo;
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_settings", { p_settings: settings });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done("Bill layout saved.");
}

/**
 * The packing charge added to takeaway and delivery bills at this outlet.
 * An amount of 0 switches it off; the other choices are then ignored.
 */
export async function savePackingCharge(input: {
  amount: number;
  per: "bill" | "item";
  taxGroupId: string;
  takeaway: boolean;
  delivery: boolean;
}): Promise<Result> {
  if (!Number.isFinite(input.amount) || input.amount < 0) {
    return { ok: false, error: "Enter the packing charge as a number, or 0 to switch it off." };
  }
  if (input.amount > 0 && !input.taxGroupId) return { ok: false, error: "Choose the tax for the packing charge." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_packing_charge", {
    p_amount: input.amount,
    p_per: input.per,
    // Empty only when the charge is being switched off; the database then ignores it.
    p_tax_group_id: (input.taxGroupId || null) as string,
    p_takeaway: input.takeaway,
    p_delivery: input.delivery,
  });
  if (error) return { ok: false, error: friendlyDbError(error) };
  const on = !!(data as { on?: boolean } | null)?.on;
  return done(on ? "Packing charge saved. New takeaway and delivery bills get it from now on." : "Packing charge switched off.");
}

/** Create (groupId null) or change a tax group. The change applies to new bills from today. */
export async function saveTaxGroup(groupId: string | null, name: string, components: TaxComponent[]): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_tax_group", {
    // null creates a new group.
    p_group_id: groupId as string,
    p_name: name,
    p_components: components as unknown as Json,
  });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done("Tax saved. New bills use it from now on; past bills keep the tax they were charged.");
}

/** Schedule a new rate for an existing tax group from a future date (YYYY-MM-DD, after today). Name changes are not part of a schedule. */
export async function scheduleTaxGroup(groupId: string, components: TaxComponent[], effectiveFrom: string): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("schedule_tax_group", {
    p_group: groupId,
    p_components: components as unknown as Json,
    p_effective_from: effectiveFrom,
  });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done("Tax change scheduled. It starts with the business day of that date; bills before it keep the current rate.");
}

/** Cancel the tax change that is waiting for its date. The current rate carries on. */
export async function cancelScheduledTax(groupId: string): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_scheduled_tax", { p_group: groupId });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done("Scheduled tax change cancelled. The current rate carries on.");
}

export async function setPricesIncludeTax(inclusive: boolean): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_prices_include_tax", { p_inclusive: inclusive });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done(inclusive ? "Menu prices now include tax." : "Tax is now added on top of menu prices.");
}

export async function addTable(tableNumber: string, seats: number): Promise<Result> {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) return { ok: false, error: "Only an owner can change tables." };
  const num = tableNumber.trim();
  if (!num) return { ok: false, error: "Enter a table number or name." };
  if (!(seats > 0 && seats < 100)) return { ok: false, error: "Enter the number of seats." };
  const supabase = await createClient();
  // Tables belong to the outlet you are working in.
  const branch = { id: user.branch_id };

  const { data: existing } = await supabase.from("dining_tables").select("id, is_active").eq("branch_id", branch.id).eq("table_number", num).maybeSingle();
  if (existing?.is_active) return { ok: false, error: `Table ${num} already exists.` };
  const { error } = existing
    ? await supabase.from("dining_tables").update({ is_active: true, seats }).eq("id", existing.id)
    : await supabase.from("dining_tables").insert({ restaurant_id: user.restaurant_id, branch_id: branch.id, table_number: num, seats });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done(`Table ${num} added.`);
}

/**
 * Adds a run of tables in one go: from 1 to 20 gives tables 1, 2 … 20; with letters in front
 * ("A") it gives A1 … A20. Tables that already exist are left as they are; removed ones come back.
 */
export async function addTables(prefix: string, from: number, to: number, seats: number): Promise<Result> {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) return { ok: false, error: "Only an owner can change tables." };
  const pre = prefix.trim();
  if (pre.length > 6 || /[^A-Za-z0-9 -]/.test(pre)) return { ok: false, error: "Use up to 6 letters or digits in front of the number." };
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > 999) return { ok: false, error: "Enter table numbers from 1 to 999." };
  if (to < from) return { ok: false, error: "The last table number must be the same as or after the first." };
  if (to - from + 1 > 100) return { ok: false, error: "Add up to 100 tables at a time." };
  if (!(seats > 0 && seats < 100)) return { ok: false, error: "Enter the number of seats." };

  const supabase = await createClient();
  const branchId = user.branch_id;
  const wanted = Array.from({ length: to - from + 1 }, (_, i) => `${pre}${from + i}`);
  const { data: existing, error: readError } = await supabase
    .from("dining_tables")
    .select("id, table_number, is_active")
    .eq("branch_id", branchId)
    .in("table_number", wanted);
  if (readError) return { ok: false, error: friendlyDbError(readError) };
  const byNumber = new Map((existing ?? []).map((t) => [t.table_number, t]));
  const toAdd = wanted.filter((n) => !byNumber.has(n));
  const toRestore = (existing ?? []).filter((t) => !t.is_active).map((t) => t.id);
  const already = (existing ?? []).filter((t) => t.is_active).length;

  if (toAdd.length > 0) {
    const { error } = await supabase
      .from("dining_tables")
      .insert(toAdd.map((n) => ({ restaurant_id: user.restaurant_id, branch_id: branchId, table_number: n, seats })));
    if (error) return { ok: false, error: friendlyDbError(error) };
  }
  if (toRestore.length > 0) {
    const { error } = await supabase.from("dining_tables").update({ is_active: true, seats }).in("id", toRestore);
    if (error) return { ok: false, error: friendlyDbError(error) };
  }
  const made = toAdd.length + toRestore.length;
  if (made === 0) return done(`Tables ${wanted[0]} to ${wanted[wanted.length - 1]} are all there already.`);
  return done(
    `${made} ${made === 1 ? "table" : "tables"} added (${wanted[0]} to ${wanted[wanted.length - 1]}).` +
      (already > 0 ? ` ${already} already existed and were left as they are.` : ""),
  );
}

/** Chooses the waiter responsible for a table ("" clears it). Bills opened on the table, and its open bills, are credited to that waiter. */
export async function setTableWaiter(tableId: string, waiterId: string): Promise<Result> {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) return { ok: false, error: "Only an owner can change tables." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_table_waiter", { p_table: tableId, p_waiter: (waiterId || null) as string });
  if (error) return { ok: false, error: friendlyDbError(error) };
  const r = (data ?? {}) as { table?: string; waiter?: string | null; open_bills_moved?: number };
  const moved = r.open_bills_moved ? ` ${r.open_bills_moved} open bill${r.open_bills_moved === 1 ? "" : "s"} moved to ${r.waiter}.` : "";
  return done(r.waiter ? `Table ${r.table}: waiter is ${r.waiter}.${moved}` : `Table ${r.table}: no waiter assigned.`);
}

export async function removeTable(id: string): Promise<Result> {
  const supabase = await createClient();
  const { count } = await supabase
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("dining_table_id", id)
    .in("payment_status", ["unpaid", "partial"])
    .neq("status", "voided");
  if ((count ?? 0) > 0) return { ok: false, error: "This table has an unpaid bill. Settle it first." };
  const { error } = await supabase.from("dining_tables").update({ is_active: false }).eq("id", id);
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done("Table removed.");
}

export async function setPaymentMethod(id: string, active: boolean): Promise<Result> {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) return { ok: false, error: "Only an owner or manager can change payment methods." };
  const supabase = await createClient();
  if (!active) {
    const { count } = await supabase.from("payment_methods").select("id", { count: "exact", head: true }).eq("is_active", true).not("kind", "in", "(gift_card,loyalty)");
    if ((count ?? 0) <= 1) return { ok: false, error: "Keep at least one payment method switched on." };
  }
  const { error } = await supabase.from("payment_methods").update({ is_active: active }).eq("id", id);
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done(active ? "Payment method switched on." : "Payment method switched off.");
}

/**
 * Add (id null) or change a payment method: its name, kind, "ask for a reference"
 * (UPI transaction ID, card last 4) and the UPI ID used for the scan-to-pay QR.
 */
export async function savePaymentOptions(
  id: string | null,
  askReference: boolean,
  upiId: string,
  name?: string,
  kind?: string,
): Promise<Result> {
  const user = await getCurrentUser();
  if (!user || !can(user, "settings.manage")) return { ok: false, error: "Only an owner or manager can change payment methods." };
  const upi = upiId.trim();
  if (upi && !/^[A-Za-z0-9._-]{2,200}@[A-Za-z][A-Za-z0-9]{1,63}$/.test(upi)) {
    return { ok: false, error: "A UPI ID looks like yourshop@okbank." };
  }
  const supabase = await createClient();
  let finalName = name?.trim() ?? "";
  let finalKind = kind ?? "";
  if (id && (!finalName || !finalKind)) {
    const { data: cur } = await supabase.from("payment_methods").select("name, kind").eq("id", id).maybeSingle();
    if (!cur) return { ok: false, error: "Payment method not found." };
    finalName = finalName || cur.name;
    finalKind = finalKind || cur.kind;
  }
  const { error } = await supabase.rpc("save_payment_method", {
    p_id: id as string,
    p_name: finalName,
    p_kind: finalKind,
    p_ask_reference: askReference,
    p_upi_id: upi || undefined,
  });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done(id ? "Payment method saved." : `${finalName} added.`);
}

/** The restaurant's time zone (all outlets). Every date and time on every screen follows it. */
export async function setCompanyTimezone(timezone: string): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_company_timezone", { p_timezone: timezone });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done("Time zone saved. Every screen now follows it.");
}

/** The restaurant's second language, shown under the English words on every device ("" = none). */
export async function setSecondLanguage(lang: string): Promise<Result> {
  if (lang !== "" && !isLang(lang)) return { ok: false, error: "Unknown language." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_second_language", { p_lang: lang });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done(lang ? "Second language saved." : "Second language switched off.");
}

/**
 * This device only: "" follows the restaurant, "none" shows English only, or a language code.
 * Kept in a cookie on the device, so a kitchen tablet can show Hindi while the counter shows Tamil.
 */
export async function setDeviceLanguage(lang: string): Promise<Result> {
  if (lang !== "" && lang !== "none" && !isLang(lang)) return { ok: false, error: "Unknown language." };
  const jar = await cookies();
  if (lang === "") jar.delete("sna_lang2");
  else jar.set("sna_lang2", lang, { path: "/", maxAge: 60 * 60 * 24 * 400, sameSite: "lax", secure: true, httpOnly: true });
  revalidatePath("/", "layout");
  return { ok: true, message: "Saved for this device." };
}

/** New QR code for one table; the old printed code stops working. */
export async function resetTableQr(tableId: string): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("reset_table_qr", { p_table: tableId });
  if (error) return { ok: false, error: friendlyDbError(error) };
  revalidatePath("/settings/tables/qr");
  return { ok: true, message: "New QR code made." };
}

/** Open API: a new key (shown once). */
export async function createApiKey(name: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_api_key", { p_name: name });
  if (error) return { ok: false as const, error: friendlyDbError(error) };
  revalidatePath("/settings/api");
  return { ok: true as const, key: (data as { key: string }).key };
}

export async function revokeApiKey(id: string): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("revoke_api_key", { p_id: id });
  if (error) return { ok: false, error: friendlyDbError(error) };
  revalidatePath("/settings/api");
  return { ok: true, message: "Key removed." };
}

/** Business day: shifts on/off and the time the day ends (after midnight). */
export async function saveDaySettings(shiftsEnabled: boolean, cutoff: string, nightAudit: "auto" | "manual" = "auto"): Promise<Result> {
  if (!/^\d{2}:\d{2}$/.test(cutoff)) return { ok: false, error: "Choose the time the day ends." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_day_settings", { p_shifts_enabled: shiftsEnabled, p_cutoff: cutoff, p_night_audit: nightAudit });
  if (error) return { ok: false, error: friendlyDbError(error) };
  revalidatePath("/shift");
  return done(nightAudit === "manual" ? "Saved. Night audit is manual: the day stays open until someone runs Day end." : shiftsEnabled ? "Saved. Cashiers now open a shift before billing." : "Saved. Billing starts without opening a shift.");
}

/** "Take stock when a bill is made" for this outlet. Items with a recipe take stock; items without one never do. */
export async function saveStockSettings(autoConsumption: boolean): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_stock_settings", { p_auto_consumption: autoConsumption });
  if (error) return { ok: false, error: friendlyDbError(error) };
  return done(autoConsumption ? "Saved. Bills now take stock for items that have a recipe." : "Saved. Bills no longer take stock. Adjust stock by hand.");
}

/** Meal sessions for the whole restaurant (outletId null) or one outlet. The database refuses overlaps. */
export async function saveSessions(
  outletId: string | null,
  rows: { name: string; start: string; end: string; days: number[] }[],
  clearOutletId: string | null = null,
): Promise<Result> {
  const supabase = await createClient();
  // Switching an outlet back to the shared times removes its own times.
  if (clearOutletId) {
    const { error: e } = await supabase.rpc("save_meal_sessions", { p_branch: clearOutletId, p_sessions: [] as unknown as Json });
    if (e) return { ok: false, error: friendlyDbError(e) };
  }
  const { error } = await supabase.rpc("save_meal_sessions", {
    p_branch: outletId as unknown as string,
    p_sessions: rows.map((r) => ({ name: r.name, start: r.start, end: r.end, days: r.days })) as unknown as Json,
  });
  if (error) return { ok: false, error: friendlyDbError(error) };
  revalidatePath("/settings/day");
  return { ok: true, message: "Sessions saved. New bills use these times." };
}
