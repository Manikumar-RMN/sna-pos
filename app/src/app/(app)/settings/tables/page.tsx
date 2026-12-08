import Link from "next/link";
import { headers } from "next/headers";
import { Kiosks } from "./kiosks";
import { can, has, requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { TablesForm } from "../settings-forms";
import { NoAccess, SectionHead } from "../section-head";
import { byTableNumber } from "@/lib/table-order";

export default async function TableSettings() {
  const user = await requireUser();
  if (!can(user, "settings.manage") && !can(user, "tax.manage")) return <NoAccess />;
  const supabase = await createClient();
  const [{ data: tables }, { data: openTabs }] = await Promise.all([
    supabase.from("dining_tables").select("id, table_number, seats, waiter_id").eq("is_active", true).eq("is_kiosk", false).order("table_number"),
    supabase.from("orders").select("dining_table_id").in("payment_status", ["unpaid", "partial"]).neq("status", "voided").not("dining_table_id", "is", null),
  ]);
  const busy = new Set((openTabs ?? []).map((o) => o.dining_table_id));
  const showKiosks = has(user, "qr_ordering") && can(user, "settings.manage");
  const kiosks = showKiosks ? (((await supabase.rpc("kiosk_list")).data ?? []) as unknown as { id: string; name: string; token: string; auto_user: string | null }[]) : [];
  // Staff who sign in with email: a kiosk can make bills as one of them (the database checks they may take orders).
  const staff = showKiosks
    ? ((await supabase.from("users").select("id, full_name").eq("is_active", true).is("deleted_at", null).not("auth_user_id", "is", null).order("full_name")).data ?? []).map(
        (u) => ({ id: u.id, name: u.full_name }),
      )
    : [];
  const waiters = ((await supabase.from("users").select("id, full_name").eq("is_active", true).is("deleted_at", null).order("full_name")).data ?? []).map((u) => ({ id: u.id, name: u.full_name }));
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;

  return (
    <div>
      <SectionHead title="Tables">The dine-in tables your staff can bill to.</SectionHead>
      {has(user, "qr_ordering") && can(user, "settings.manage") && (
        <Link href="/settings/tables/qr" className="btn btn-primary mb-4 inline-flex">
          Print table QR codes
        </Link>
      )}
      <TablesForm
        canEdit={can(user, "settings.manage")}
        waiters={waiters}
        tables={[...(tables ?? [])].sort(byTableNumber).map((t) => ({ id: t.id, number: t.table_number, seats: t.seats, busy: busy.has(t.id), waiterId: t.waiter_id ?? "" }))}
      />
      {showKiosks && <Kiosks kiosks={kiosks} origin={origin} staff={staff} />}
    </div>
  );
}
