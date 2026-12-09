"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { money, billRefLc } from "@/lib/format";
import { STATE_LABEL, STATE_ORDER, STATE_STYLE, classifyTable, minutesText, type FloorRow, type TableState } from "@/lib/table-status";
import { useFloorClock } from "../floor/use-floor-clock";
import { DishName, Dual } from "../lang";
import { addTempTable, removeTempTable, addToBill, placeOrder, setOrderNote, setOrderWaiter, type CartItem } from "../pos/actions";
import { KotSheet } from "./kot-sheet";
import { ReadyAlerts } from "./ready-alerts";
import { OptionPicker, SizePicker, WeightPicker, qtyText, type ChosenOption, type MenuItem } from "../pos/pos-terminal";

export type CaptainTable = {
  id: string;
  number: string;
  seats: number | null;
  /** A temporary table added for the rush (X1, X2 …); removed by itself when its bill is paid. */
  temp?: boolean;
  /** Facts from public.floor_status for the colours; null when not available (plain free / busy then). */
  floor?: FloorRow | null;
  bills: { id: string; billNumber: string; total: number; since: string; covers: number | null }[];
};
type Line = { key: string; item: MenuItem; options: ChosenOption[]; qty: number; note: string; hold?: boolean };
type Target = { table: CaptainTable; billId: string | null; billNumber: string | null; covers: number | null };

const minutesSince = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
const newRef = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : undefined);

export function Captain({
  currency,
  tables,
  menu,
  categoryParents,
  allowHold = false,
  waiters = [],
  meId = null,
}: {
  currency: string;
  tables: CaptainTable[];
  menu: MenuItem[];
  categoryParents: Record<string, { id: string; name: string }>;
  /** Professional: "Serve later" on each item. */
  allowHold?: boolean;
  /** Staff who can be credited as the table's waiter. */
  waiters?: { id: string; name: string }[];
  /** The captain signed in: picked as the waiter unless changed. */
  meId?: string | null;
}) {
  const router = useRouter();
  const [addingTemp, setAddingTemp] = useState(false);
  const [tempNote, setTempNote] = useState<string | null>(null);
  const [tempPending, startTemp] = useTransition();
  /** Removes a free temporary table (the database refuses while it has an unpaid bill). */
  function dropTemp(t: CaptainTable, quiet = false) {
    startTemp(async () => {
      try {
        const r = await removeTempTable(t.id);
        if (!r.ok && !quiet) setTempNote(r.error);
        else if (r.ok && !quiet) setTempNote(`Table ${t.number} removed.`);
      } catch {
        if (!quiet) setTempNote("The table could not be removed. Try again.");
      }
      router.refresh();
    });
  }
  const [target, setTarget] = useState<Target | null>(null);
  const [asking, setAsking] = useState<CaptainTable | null>(null); // free table: how many guests / which bill
  const [done, setDone] = useState<string | null>(null);
  const m = (n: number) => money(n, currency);
  // Table colours: the database clock plus the time since this list arrived (no trust in the phone's clock).
  const elapsed = useFloorClock(tables);

  // The floor changes as other staff work: refresh the tables every 20 seconds while they are shown.
  useEffect(() => {
    if (target) return;
    const t = setInterval(() => router.refresh(), 20000);
    return () => clearInterval(t);
  }, [target, router]);

  if (target) {
    return (
      <OrderView
        target={target}
        menu={menu}
        currency={currency}
        categoryParents={categoryParents}
        allowHold={allowHold}
        waiters={waiters}
        meId={meId}
        onBack={() => {
          // A temporary table opened for an order that was never sent is removed again, so it does not linger.
          if (target.table.temp && !target.billId && target.table.bills.length === 0) dropTemp(target.table, true);
          setTarget(null);
        }}
        onSent={(text) => {
          setTarget(null);
          setDone(text);
          router.refresh();
        }}
      />
    );
  }

  const busy = tables.filter((t) => t.bills.length).length;
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-3 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Captain</h1>
          <p className="text-xs" style={{ color: "var(--color-ink-3)" }}>
            Tap a table to take its order. {busy} of {tables.length} tables busy.
          </p>
        </div>
        <Link href="/kitchen" className="text-xs font-semibold" style={{ color: "var(--color-brand)" }}>
          Kitchen →
        </Link>
      </div>
      <ReadyAlerts />
      {done && (
        <div role="status" className="mb-3 rounded-xl px-3 py-2 text-sm font-semibold" style={{ background: "var(--color-ok-soft)", color: "var(--color-ok)" }}>
          {done}
        </div>
      )}
      {tables.length === 0 ? (
        <div className="card p-5 text-sm" style={{ color: "var(--color-ink-2)" }}>
          No tables yet. An owner or manager can add them in Settings → Tables.
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
          {tables.map((t) => {
            const total = t.bills.reduce((s, b) => s + b.total, 0);
            const oldest = t.bills[0];
            const isBusy = t.bills.length > 0;
            const st = t.floor ? classifyTable(t.floor, elapsed) : null;
            const state: TableState = st ? st.state : isBusy ? "busy" : "free";
            const tint = STATE_STYLE[state];
            return (
              <button
                key={t.id}
                onClick={() => {
                  setDone(null);
                  if (t.bills.length === 1) setTarget({ table: t, billId: t.bills[0].id, billNumber: t.bills[0].billNumber, covers: t.bills[0].covers });
                  else setAsking(t);
                }}
                aria-label={`Table ${t.number}, ${STATE_LABEL[state]}${st?.note ? `, ${st.note}` : ""}`}
                className="tap card flex min-h-24 flex-col items-start justify-between p-3 text-left"
                style={{ ...tint, borderWidth: 2 }}
              >
                <span className="flex w-full flex-wrap items-start justify-between gap-1">
                  <span className="text-lg font-bold leading-tight">
                    {t.number}
                    {t.temp && (
                      <span className="ml-1 rounded px-1 align-middle text-[9px] font-bold uppercase" style={{ background: "var(--color-accent)", color: "var(--color-accent-ink)" }}>
                        Temp
                      </span>
                    )}
                  </span>
                  {state !== "free" && state !== "busy" && (
                    <span className="rounded px-1 text-[10px] font-bold leading-4" style={{ background: "var(--color-surface)", color: "var(--color-ink-2)" }}>
                      {STATE_LABEL[state]}
                    </span>
                  )}
                  {st?.reservedSoon && (
                    <span className="rounded px-1 text-[10px] font-bold" style={{ background: "var(--color-accent)", color: "var(--color-accent-ink)" }}>
                      Booked
                    </span>
                  )}
                </span>
                {state === "reserved" ? (
                  <span className="text-[11px] leading-tight" style={{ color: tint.color ?? "var(--color-ink-2)" }}>
                    {st?.reservationName ?? "Booked"}
                    {st?.reservationParty ? ` · ${st.reservationParty} guest${st.reservationParty === 1 ? "" : "s"}` : ""}
                    <br />
                    {st?.note}
                  </span>
                ) : isBusy ? (
                  <span className="text-[11px] leading-tight" style={{ color: tint.color ?? "var(--color-ink-2)" }}>
                    {m(total)}
                    <br />
                    {minutesText(minutesSince(oldest.since))}{oldest.covers ? ` · ${oldest.covers} guest${oldest.covers === 1 ? "" : "s"}` : ""}
                    {t.bills.length > 1 ? ` · ${t.bills.length} bills` : ""}
                    {st && st.kotWaiting > 0 ? ` · ${st.kotWaiting} KOT waiting` : ""}
                  </span>
                ) : (
                  <span className="text-[11px]" style={{ color: "var(--color-ink-3)" }}>
                    Free{t.seats ? ` · ${t.seats} seats` : ""}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              setDone(null);
              setAddingTemp(true);
            }}
            className="tap flex min-h-24 flex-col items-center justify-center rounded-xl border-2 border-dashed p-3 text-center text-sm font-bold"
            style={{ borderColor: "var(--color-line)", color: "var(--color-ink-2)" }}
          >
            + Temp table
            <span className="text-[10px] font-normal" style={{ color: "var(--color-ink-3)" }}>
              for peak hours
            </span>
          </button>
        </div>
      )}
      {tables.some((t) => t.temp && t.bills.length === 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label="Remove free temporary tables">
          <span style={{ color: "var(--color-ink-3)" }}>Free temp tables:</span>
          {tables
            .filter((t) => t.temp && t.bills.length === 0)
            .map((t) => (
              <button
                key={t.id}
                type="button"
                disabled={tempPending}
                onClick={() => {
                  setTempNote(null);
                  dropTemp(t);
                }}
                aria-label={`Remove temporary table ${t.number}`}
                className="rounded-md border px-2.5 py-1.5 font-semibold"
                style={{ borderColor: "var(--color-line)", color: "var(--color-ink-2)" }}
              >
                {t.number} ✕
              </button>
            ))}
        </div>
      )}
      {tempNote && (
        <p className="mt-2 text-xs font-semibold" role="status" style={{ color: "var(--color-ink-2)" }}>
          {tempNote}
        </p>
      )}
      {addingTemp && (
        <TempSheet
          onCancel={() => setAddingTemp(false)}
          onAdded={(t, covers) => {
            setAddingTemp(false);
            setTarget({ table: t, billId: null, billNumber: null, covers });
            router.refresh();
          }}
        />
      )}
      {tables.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px]" style={{ color: "var(--color-ink-3)" }} aria-label="Table colours">
          {STATE_ORDER.map((s) => (
            <li key={s} className="flex items-center gap-1">
              <span
                aria-hidden
                className="inline-block h-3 w-3 rounded-sm"
                style={{ borderWidth: 2, borderStyle: STATE_STYLE[s].borderStyle ?? "solid", borderColor: STATE_STYLE[s].borderColor, background: STATE_STYLE[s].background }}
              />
              {STATE_LABEL[s]}
            </li>
          ))}
        </ul>
      )}
      {asking && (
        <StartSheet
          table={asking}
          currency={currency}
          onCancel={() => setAsking(null)}
          onPick={(t) => {
            setAsking(null);
            setTarget(t);
          }}
        />
      )}
    </div>
  );
}

/** Peak hour: add a temporary table (optional name; blank = X1, X2 …), seats = guests, and open it for the order. */
function TempSheet({ onCancel, onAdded }: { onCancel: () => void; onAdded: (t: CaptainTable, covers: number | null) => void }) {
  const [covers, setCovers] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  function add() {
    setError(null);
    start(async () => {
      try {
        const r = await addTempTable(covers ?? 4, name.trim());
        if (!r.ok) return setError(r.error);
        onAdded({ id: r.id, number: r.number, seats: covers ?? 4, temp: true, bills: [] }, covers);
      } catch {
        setError("The table could not be added. Check the internet and try again.");
      }
    });
  }
  return (
    <div className="fixed inset-0 z-50 grid items-end p-0 sm:place-items-center sm:p-4" style={{ background: "rgba(10,8,20,.55)" }} onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="card w-full max-w-md rounded-b-none p-5 sm:rounded-b-2xl" style={{ background: "var(--color-surface)" }} role="dialog" aria-label="Add a temporary table">
        <h3 className="text-lg font-bold">Temp table</h3>
        <p className="mt-1 text-xs" style={{ color: "var(--color-ink-3)" }}>
          For the rush. It is removed by itself when its bill is paid.
        </p>
        <label className="mt-3 block text-sm font-semibold">
          Name (optional)
          <input className="field mt-1" maxLength={12} placeholder="Leave blank for X1, X2 …" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="mt-3 text-sm font-semibold">How many guests?</div>
        <div className="mt-2 grid grid-cols-6 gap-1.5">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              className="tap rounded-lg border py-2.5 text-sm font-semibold"
              style={{ borderColor: covers === n ? "var(--color-brand)" : "var(--color-line)", background: covers === n ? "var(--color-brand-soft)" : "transparent" }}
              onClick={() => setCovers(n)}
              aria-pressed={covers === n}
            >
              {n}
            </button>
          ))}
        </div>
        {error && (
          <p className="mt-2 text-sm" role="alert" style={{ color: "var(--color-bad)" }}>
            {error}
          </p>
        )}
        <div className="mt-4 flex gap-2">
          <button className="btn" style={{ flex: "none", padding: "0 16px" }} onClick={onCancel}>
            Cancel
          </button>
          <button className="btn btn-primary" style={{ flex: 1 }} disabled={pending} onClick={add}>
            {pending ? "Adding…" : covers ? `Add table · ${covers} guest${covers === 1 ? "" : "s"}` : "Add table"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A free table: how many guests? A table with several bills: which bill, or a new one? */
function StartSheet({ table, currency, onCancel, onPick }: { table: CaptainTable; currency: string; onCancel: () => void; onPick: (t: Target) => void }) {
  const [covers, setCovers] = useState<number | null>(null);
  return (
    <div className="fixed inset-0 z-50 grid items-end p-0 sm:place-items-center sm:p-4" style={{ background: "rgba(10,8,20,.55)" }} onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="card w-full max-w-md rounded-b-none p-5 sm:rounded-b-2xl" style={{ background: "var(--color-surface)" }} role="dialog" aria-label={`Table ${table.number}`}>
        <h3 className="text-lg font-bold">Table {table.number}</h3>
        {table.bills.length > 0 && (
          <div className="mt-3 space-y-2">
            {table.bills.map((b) => (
              <button
                key={b.id}
                className="tap flex w-full items-center justify-between rounded-xl border px-3 py-3 text-left text-sm"
                style={{ borderColor: "var(--color-line)" }}
                onClick={() => onPick({ table, billId: b.id, billNumber: b.billNumber, covers: b.covers })}
              >
                <span className="font-semibold">Add to {billRefLc(b.billNumber)}</span>
                <span style={{ color: "var(--color-ink-2)" }}>{money(b.total, currency)}</span>
              </button>
            ))}
            <div className="pt-1 text-xs font-semibold" style={{ color: "var(--color-ink-3)" }}>
              Or a separate bill for new guests:
            </div>
          </div>
        )}
        <div className="mt-3 text-sm font-semibold">How many guests?</div>
        <div className="mt-2 grid grid-cols-6 gap-1.5">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              className="tap rounded-lg border py-2.5 text-sm font-semibold"
              style={{ borderColor: covers === n ? "var(--color-brand)" : "var(--color-line)", background: covers === n ? "var(--color-brand-soft)" : "transparent" }}
              onClick={() => setCovers(n)}
              aria-pressed={covers === n}
            >
              {n}
            </button>
          ))}
        </div>
        <div className="mt-4 flex gap-2">
          <button className="btn" style={{ flex: "none", padding: "0 16px" }} onClick={onCancel}>
            Cancel
          </button>
          <button className="btn btn-primary" style={{ flex: 1 }} onClick={() => onPick({ table, billId: null, billNumber: null, covers })}>
            {covers ? `Start order · ${covers} guest${covers === 1 ? "" : "s"}` : "Start order"}
          </button>
        </div>
      </div>
    </div>
  );
}

function OrderView({
  target,
  menu,
  currency,
  categoryParents,
  allowHold,
  waiters,
  meId,
  onBack,
  onSent,
}: {
  target: Target;
  menu: MenuItem[];
  currency: string;
  categoryParents: Record<string, { id: string; name: string }>;
  allowHold: boolean;
  waiters: { id: string; name: string }[];
  meId: string | null;
  onBack: () => void;
  onSent: (text: string) => void;
}) {
  const [cart, setCart] = useState<Line[]>([]);
  // New table order: the waiter credited (the captain signed in, unless changed). Added items keep the bill's waiter.
  const [waiterId, setWaiterId] = useState<string>(() => (meId && waiters.some((w) => w.id === meId) ? meId : waiters.length === 1 ? waiters[0].id : ""));
  /** Allergy / special instruction for the whole order; printed on the kitchen ticket and shown on the kitchen screen. */
  const [orderNote, setOrderNoteText] = useState("");
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<string | null>(null);
  const [sizing, setSizing] = useState<MenuItem | null>(null);
  const [picking, setPicking] = useState<MenuItem | null>(null);
  const [weighing, setWeighing] = useState<MenuItem | null>(null);
  const [showCart, setShowCart] = useState(false);
  const [showKots, setShowKots] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ref = useRef<string | undefined>(newRef());
  const m = (n: number) => money(n, currency);

  const mains = useMemo(() => {
    const out: { id: string; name: string }[] = [];
    for (const x of menu) {
      if (x.variantOf) continue;
      const main = categoryParents[x.category_id] ?? { id: x.category_id, name: x.category_name };
      if (!out.some((c) => c.id === main.id)) out.push(main);
    }
    return out;
  }, [menu, categoryParents]);
  const activeTab = tab ?? mains[0]?.id ?? null;
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return menu.filter((x) => {
      if (x.variantOf) return false;
      if (q) return x.name.toLowerCase().includes(q) || (x.short_name ?? "").toLowerCase().includes(q);
      return (categoryParents[x.category_id]?.id ?? x.category_id) === activeTab;
    });
  }, [menu, search, activeTab, categoryParents]);

  const count = cart.reduce((s, l) => s + (l.item.byWeight ? 1 : l.qty), 0);
  const total = cart.reduce((s, l) => s + l.qty * (l.item.price + l.options.reduce((a, o) => a + o.price, 0)), 0);
  const qtyOf = (item: MenuItem) =>
    cart.filter((l) => l.item.id === item.id || (item.variants ?? []).some((v) => v.id === l.item.id)).reduce((s, l) => s + (l.item.byWeight ? 1 : l.qty), 0);

  function add(item: MenuItem, options: ChosenOption[]) {
    const key = `${item.id}|${options.map((o) => o.id).sort().join(",")}`;
    setCart((c) => {
      const same = c.find((l) => l.key === key && !l.note && !l.hold);
      if (same) return c.map((l) => (l === same ? { ...l, qty: l.qty + 1 } : l));
      return [...c, { key, item, options, qty: 1, note: "" }];
    });
  }
  function tap(item: MenuItem) {
    setError(null);
    if (item.variants) {
      if (item.variants.length === 1) {
        const only = menu.find((x) => x.id === item.variants![0].id);
        if (only) tap(only);
      } else if (item.variants.length > 1) setSizing(item);
      return;
    }
    if (item.byWeight) return setWeighing(item);
    if (item.groups.length > 0) setPicking(item);
    else add(item, []);
  }
  function send() {
    if (!cart.length) return;
    setError(null);
    if (!target.billId && waiters.length > 0 && !waiterId) return setError("Select the waiter for this table.");
    const laterCount = allowHold ? cart.filter((l) => l.hold).reduce((s, l) => s + (l.item.byWeight ? 1 : l.qty), 0) : 0;
    const laterNote = laterCount > 0 ? ` ${laterCount} item${laterCount === 1 ? "" : "s"} marked Serve later: send from the bill when the guest is ready.` : "";
    const sentText = count - laterCount > 0 ? `Sent to the kitchen: ${count - laterCount} item${count - laterCount === 1 ? "" : "s"}` : "Saved, nothing sent to the kitchen yet";
    const items: CartItem[] = cart.map((l) => ({ product_id: l.item.id, qty: l.qty, options: l.options.map((o) => o.id), note: l.note.trim() || undefined, ...(allowHold && l.hold ? { hold: true } : {}) }));
    start(async () => {
      if (target.billId) {
        const r = await addToBill(target.billId, items, ref.current);
        if (!r.ok) return setError(r.error);
        let noteWarn = "";
        if (orderNote.trim()) {
          const nr = await setOrderNote(target.billId, orderNote.trim(), true).catch(() => null);
          if (!nr?.ok) noteWarn = " But the allergy note was not saved: tell the kitchen directly.";
        }
        onSent(`${sentText} for table ${target.table.number} (${billRefLc(target.billNumber)}).${laterNote}${noteWarn}`);
      } else {
        const r = await placeOrder({
          items,
          discount_amount: 0,
          service_charge: null,
          senior: null,
          order_type: "dine_in",
          table_id: target.table.id,
          payment_method_id: null,
          tendered: null,
          discount_reason: null,
          client_ref: ref.current,
          guest: null,
          covers: target.covers,
        });
        if (!r.ok) return setError(r.error);
        const problems: string[] = [];
        if (orderNote.trim()) {
          const nr = await setOrderNote(r.orderId, orderNote.trim()).catch(() => null);
          if (!nr?.ok) problems.push("the allergy note was not saved (tell the kitchen directly)");
        }
        if (waiterId) {
          const wr = await setOrderWaiter(r.orderId, waiterId).catch(() => null);
          if (!wr?.ok) problems.push("the waiter was not set");
        }
        if (problems.length) return onSent(`Saved: table ${target.table.number}, ${billRefLc(r.billNumber)}. But ${problems.join(" and ")}.`);
        onSent(`${laterCount >= count ? "Saved" : "Sent to the kitchen"}: table ${target.table.number}, ${billRefLc(r.billNumber)}.${laterNote}`);
      }
    });
  }

  return (
    <div className="mx-auto max-w-3xl pb-28">
      <div className="sticky top-0 z-10 -mx-4 mb-2 flex items-center gap-2 px-4 py-2" style={{ background: "var(--color-ground)" }}>
        <button className="btn" style={{ flex: "none", padding: "0 12px", minHeight: 40 }} onClick={onBack} aria-label="Back to tables">
          ←
        </button>
        <div className="min-w-0 flex-1">
          <div className="font-bold">Table {target.table.number}</div>
          <div className="truncate text-[11px]" style={{ color: "var(--color-ink-3)" }}>
            {target.billId ? `Adding to ${billRefLc(target.billNumber)}` : "New order"}
            {target.covers ? ` · ${target.covers} guest${target.covers === 1 ? "" : "s"}` : ""}
          </div>
        </div>
        {target.billId && (
          <button className="text-xs font-semibold" style={{ color: "var(--color-brand)" }} onClick={() => setShowKots(true)}>
            Sent KOTs
          </button>
        )}
        {target.billId && (
          <Link href={`/bills/${target.billId}`} className="text-xs font-semibold" style={{ color: "var(--color-brand)" }}>
            Bill →
          </Link>
        )}
      </div>
      <ReadyAlerts />
      {showKots && target.billId && <KotSheet orderId={target.billId} billNumber={target.billNumber} onClose={() => setShowKots(false)} onChanged={() => {}} />}

      <div className="mb-2 flex flex-wrap gap-2">
        {!target.billId && waiters.length > 0 && (
          <label className="flex min-w-[9rem] flex-1 flex-col text-[11px] font-semibold" style={{ color: "var(--color-ink-3)" }}>
            Waiter
            <select id="captain-waiter" className="field mt-0.5 h-10 text-sm" value={waiterId} onChange={(e) => setWaiterId(e.target.value)}>
              <option value="">Select waiter…</option>
              {waiters.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex min-w-[9rem] flex-[2] flex-col text-[11px] font-semibold" style={{ color: "var(--color-bad)" }}>
          ⚠ Allergy / special instruction
          <input
            className="field mt-0.5 h-10 text-sm"
            maxLength={200}
            placeholder="e.g. Nut allergy"
            aria-label="Allergy or special instruction for the whole order"
            value={orderNote}
            onChange={(e) => setOrderNoteText(e.target.value)}
          />
        </label>
      </div>
      <input className="field mb-2" placeholder="Search the menu…" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
      {!search.trim() && (
        <div className="-mx-4 mb-2 flex gap-1.5 overflow-x-auto px-4 pb-1">
          {mains.map((c) => (
            <button
              key={c.id}
              onClick={() => setTab(c.id)}
              aria-pressed={activeTab === c.id}
              className="shrink-0 rounded-full border px-3 py-1.5 text-xs font-semibold"
              style={{ borderColor: activeTab === c.id ? "var(--color-brand)" : "var(--color-line)", background: activeTab === c.id ? "var(--color-brand)" : "transparent", color: activeTab === c.id ? "#fff" : "var(--color-ink-2)" }}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      <div className="card divide-y overflow-hidden" style={{ borderColor: "var(--color-line)" }}>
        {shown.length === 0 && (
          <p className="p-4 text-sm" style={{ color: "var(--color-ink-3)" }}>
            Nothing here.
          </p>
        )}
        {shown.map((item) => {
          const n = qtyOf(item);
          return (
            <button key={item.id} onClick={() => tap(item)} className="tap flex w-full items-center gap-3 px-4 py-3 text-left" style={{ borderColor: "var(--color-line)" }}>
              {item.is_veg != null && (
                <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: item.is_veg ? "var(--color-ok)" : "var(--color-bad)" }} />
              )}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">
                  <DishName name={item.name} local={item.name_local} />
                </span>
                <span className="block text-xs" style={{ color: "var(--color-ink-3)" }}>
                  {item.listPrice != null && <s className="mr-1">{m(item.listPrice)}</s>}
                  {item.variants?.length ? `from ${m(item.variants[0].price)} · ${item.variants.length} sizes` : m(item.price)}
                  {item.isCombo ? " · combo" : item.groups.length ? " · options" : ""}
                </span>
              </span>
              {n > 0 ? (
                <span className="grid h-7 min-w-7 place-items-center rounded-full px-2 text-xs font-bold text-white" style={{ background: "var(--color-brand)" }}>
                  {n}
                </span>
              ) : (
                <span className="text-xl font-bold" style={{ color: "var(--color-brand)" }} aria-hidden>
                  +
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* The order so far, always at the bottom of the phone screen. */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t p-3" style={{ background: "var(--color-surface)", borderColor: "var(--color-line)" }}>
        <div className="mx-auto max-w-3xl">
          {error && (
            <p className="mb-2 text-sm" role="alert" style={{ color: "var(--color-bad)" }}>
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button className="btn" style={{ flex: "none", padding: "0 14px" }} disabled={!count} onClick={() => setShowCart(true)}>
              {count} item{count === 1 ? "" : "s"} · {m(total)}
            </button>
            <button className="btn btn-primary" style={{ flex: 1 }} disabled={!count || pending} onClick={send}>
              {pending ? "Sending…" : "Send to kitchen"}
            </button>
          </div>
        </div>
      </div>

      {showCart && (
        <div className="fixed inset-0 z-50 grid items-end sm:place-items-center sm:p-4" style={{ background: "rgba(10,8,20,.55)" }} onClick={(e) => e.target === e.currentTarget && setShowCart(false)}>
          <div className="card max-h-[calc(85vh/var(--z))] w-full max-w-md overflow-y-auto rounded-b-none p-5 sm:rounded-b-2xl" style={{ background: "var(--color-surface)" }} role="dialog" aria-label="This order">
            <h3 className="text-lg font-bold">This order</h3>
            <div className="mt-3 space-y-3">
              {cart.map((l, i) => (
                <div key={l.key + i} className="rounded-xl border p-2.5" style={{ borderColor: "var(--color-line)" }}>
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold">{l.item.name}</div>
                      {l.options.length > 0 && (
                        <div className="text-[11px]" style={{ color: "var(--color-ink-3)" }}>
                          {l.options.map((o) => o.name).join(", ")}
                        </div>
                      )}
                    </div>
                    {l.item.byWeight ? (
                      <>
                        <span className="text-sm font-bold">{qtyText(l.qty, true)}</span>
                        <button className="btn" style={{ flex: "none", minHeight: 36, padding: "0 12px" }} onClick={() => setCart((c) => c.filter((x) => x !== l))} aria-label="Remove">
                          ✕
                        </button>
                      </>
                    ) : (
                      <>
                        <button className="btn" style={{ flex: "none", minHeight: 36, padding: "0 12px" }} onClick={() => setCart((c) => c.flatMap((x) => (x === l ? (x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : []) : [x])))} aria-label="One less">
                          −
                        </button>
                        <span className="w-6 text-center text-sm font-bold">{l.qty}</span>
                        <button className="btn" style={{ flex: "none", minHeight: 36, padding: "0 12px" }} onClick={() => setCart((c) => c.map((x) => (x === l ? { ...x, qty: x.qty + 1 } : x)))} aria-label="One more">
                          +
                        </button>
                      </>
                    )}
                  </div>
                  <input
                    className="field mt-2 h-9 text-xs"
                    placeholder="Note for the kitchen (no onion, less spicy)"
                    maxLength={200}
                    value={l.note}
                    onChange={(e) => setCart((c) => c.map((x) => (x === l ? { ...x, note: e.target.value } : x)))}
                  />
                  {allowHold && (
                    <button
                      type="button"
                      className="btn mt-2 w-full text-xs"
                      style={l.hold ? { minHeight: 36, background: "var(--color-warn-soft)", color: "var(--color-warn)", borderColor: "var(--color-warn)" } : { minHeight: 36 }}
                      aria-pressed={!!l.hold}
                      onClick={() => setCart((c) => c.map((x) => (x === l ? { ...x, hold: !x.hold } : x)))}
                    >
                      {l.hold ? (
                        "Serve later ✓ — kept off the kitchen ticket"
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <Dual text="Serve later" />
                          <span>(send to kitchen when guest is ready)</span>
                        </span>
                      )}
                    </button>
                  )}
                </div>
              ))}
            </div>
            <button className="btn mt-4 w-full" onClick={() => setShowCart(false)}>
              Done
            </button>
          </div>
        </div>
      )}

      {sizing && (
        <SizePicker
          item={sizing}
          currency={currency}
          inCart={(id) => cart.filter((l) => l.item.id === id).reduce((s, l) => s + l.qty, 0)}
          onCancel={() => setSizing(null)}
          onPick={(id) => {
            setSizing(null);
            const size = menu.find((x) => x.id === id);
            if (size) tap(size);
          }}
        />
      )}
      {weighing && (
        <WeightPicker
          item={weighing}
          currency={currency}
          onCancel={() => setWeighing(null)}
          onDone={(kg) => {
            const w = weighing;
            setCart((c) => [...c, { key: `${w.id}|w${Date.now()}`, item: w, options: [], qty: Math.round(kg * 1000) / 1000, note: "" }]);
            setWeighing(null);
          }}
        />
      )}
      {picking && (
        <OptionPicker
          item={picking}
          currency={currency}
          onCancel={() => setPicking(null)}
          onAdd={(opts) => {
            add(picking, opts);
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}
