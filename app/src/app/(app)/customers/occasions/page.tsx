import Link from "next/link";
import { can, requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { longDate } from "@/lib/format";
import { formatPhone } from "@/lib/customers";
import { friendlyDbError } from "@/lib/db-error";

type Occasion = { id: string; name: string; phone: string | null; kind: "birthday" | "anniversary"; on: string; days_away: number; years: number };

const RANGES = [7, 30, 90];

function parse(data: unknown): Occasion[] {
  if (!Array.isArray(data)) return [];
  return data.filter((r): r is Occasion => !!r && typeof r === "object" && typeof (r as Occasion).id === "string" && typeof (r as Occasion).on === "string");
}

/** Guests whose birthday or anniversary falls in the next few days, so the outlet can wish them or plan a table. */
export default async function OccasionsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const user = await requireUser();
  if (!can(user, "customer.view") && !can(user, "customer.manage")) {
    return <p className="card mx-auto mt-4 max-w-md p-5 text-sm">Your role cannot open the guest list. Ask an owner or manager.</p>;
  }
  const sp = await searchParams;
  const asked = Number(sp.days);
  const days = RANGES.includes(asked) ? asked : 30;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("customer_occasions", { p_days: days });
  const rows = parse(data);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <Link href="/customers" className="text-sm font-semibold">← Customers</Link>
        <h1 className="mt-1 text-xl font-bold tracking-tight">Birthdays &amp; anniversaries</h1>
        <p className="text-xs" style={{ color: "var(--color-ink-3)" }}>
          Guests whose day falls in the next {days} days. Add a birthday or anniversary on the guest&apos;s page.
        </p>
      </div>
      <div className="flex gap-2" role="group" aria-label="Show the next">
        {RANGES.map((d) => (
          <Link
            key={d}
            href={`/customers/occasions?days=${d}`}
            className="rounded-full border px-3 py-1 text-sm font-semibold"
            style={d === days ? { background: "var(--color-brand)", color: "#fff", borderColor: "var(--color-brand)" } : { borderColor: "var(--color-line)" }}
          >
            {d} days
          </Link>
        ))}
      </div>
      {error && <p role="alert" className="card p-4 text-sm font-semibold" style={{ color: "var(--color-bad)" }}>{friendlyDbError(error)}</p>}
      {!error && rows.length === 0 && (
        <p className="card p-4 text-sm" style={{ color: "var(--color-ink-3)" }}>No birthdays or anniversaries in the next {days} days.</p>
      )}
      {rows.length > 0 && (
        <ul className="card divide-y p-0" style={{ borderColor: "var(--color-line)" }}>
          {rows.map((r) => (
            <li key={`${r.id}-${r.kind}`} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <Link href={`/customers/${r.id}`} className="font-semibold">{r.name}</Link>
                <div className="text-xs" style={{ color: "var(--color-ink-3)" }}>
                  {formatPhone(r.phone)} · {r.kind === "birthday" ? "🎂 Birthday" : "💍 Anniversary"}
                  {r.years > 0 ? ` · ${r.years} ${r.years === 1 ? "year" : "years"}` : ""}
                </div>
              </div>
              <div className="shrink-0 text-right text-sm">
                <div className="font-semibold">{r.days_away === 0 ? "Today" : r.days_away === 1 ? "Tomorrow" : `In ${r.days_away} days`}</div>
                <div className="text-xs" style={{ color: "var(--color-ink-3)" }}>{longDate(r.on)}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
