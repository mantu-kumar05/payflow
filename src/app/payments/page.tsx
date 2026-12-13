"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import {
  STATUS_BADGE,
  STATUS_LABEL,
  api,
  errorMessage,
  money,
  shortDate,
} from "@/lib/client";
import type { PaymentDTO, PaymentStatus } from "@/lib/client";

interface Customer {
  id: string;
  name: string;
}

interface AiResult {
  filter: Record<string, unknown>;
  source: "llm" | "rules";
  payments: PaymentDTO[];
}

interface Explanation {
  explanation: string;
  suggestedAction: string;
  source: "llm" | "rules";
}

const FAILURE_CODES = [
  "card_declined",
  "insufficient_funds",
  "expired_card",
  "processor_timeout",
  "fraud_suspected",
];

function Badge({ status }: { status: PaymentStatus }) {
  return (
    <span className={`inline-block rounded-full px-2.5 py-1 text-xs ${STATUS_BADGE[status]}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

function describeFilter(f: Record<string, unknown>) {
  const chips: string[] = [];
  if (f.status) chips.push(`status: ${f.status}`);
  if (typeof f.minCents === "number") chips.push(`min ${money(f.minCents)}`);
  if (typeof f.maxCents === "number") chips.push(`max ${money(f.maxCents)}`);
  if (f.text) chips.push(`text: ${f.text}`);
  if (f.fromIso) chips.push(`from ${new Date(String(f.fromIso)).toLocaleDateString()}`);
  if (f.toIso) chips.push(`to ${new Date(String(f.toIso)).toLocaleDateString()}`);
  return chips;
}

export default function Payments() {
  const [payments, setPayments] = useState<PaymentDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("All");

  const [aiQuery, setAiQuery] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [ai, setAi] = useState<AiResult | null>(null);

  const [selected, setSelected] = useState<PaymentDTO | null>(null);
  const [failureCode, setFailureCode] = useState(FAILURE_CODES[0]);
  const [busy, setBusy] = useState(false);
  const [explain, setExplain] = useState<Explanation | null>(null);
  const [actionError, setActionError] = useState("");

  const [showNew, setShowNew] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [newCustomer, setNewCustomer] = useState("");
  const [newAmount, setNewAmount] = useState("");
  const [newError, setNewError] = useState("");

  useEffect(() => {
    api<{ payments: PaymentDTO[] }>("/api/payments")
      .then((d) => setPayments(d.payments))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, []);

  const source = ai ? ai.payments : payments;

  const filtered = source.filter((p) => {
    if (ai) return true; // AI results are already filtered on the server
    return (
      `${p.id} ${p.customerName}`.toLowerCase().includes(search.toLowerCase()) &&
      (status === "All" || p.status === status.toLowerCase())
    );
  });

  function replacePayment(updated: PaymentDTO) {
    setPayments((list) => list.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)));
    setAi((a) => (a ? { ...a, payments: a.payments.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)) } : a));
    setSelected((s) => (s && s.id === updated.id ? { ...s, ...updated } : s));
  }

  async function runAiSearch() {
    if (!aiQuery.trim()) return;
    setAiBusy(true);
    setError("");
    try {
      setAi(await api<AiResult>("/api/ai/search", { method: "POST", body: JSON.stringify({ query: aiQuery }) }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAiBusy(false);
    }
  }

  function openPayment(p: PaymentDTO) {
    setSelected(p);
    setExplain(null);
    setActionError("");
  }

  async function transition(to: PaymentStatus) {
    if (!selected) return;
    setBusy(true);
    setActionError("");
    try {
      const body: Record<string, string> = { to };
      if (to === "failed") body.failureCode = failureCode;
      const { payment } = await api<{ payment: PaymentDTO }>(`/api/payments/${selected.id}/transition`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      replacePayment(payment);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function runExplain() {
    if (!selected) return;
    setBusy(true);
    setActionError("");
    try {
      setExplain(await api<Explanation>(`/api/payments/${selected.id}/explain`, { method: "POST" }));
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function openNew() {
    setShowNew(true);
    setNewError("");
    if (!customers.length) {
      try {
        const d = await api<{ customers: Customer[] }>("/api/customers");
        setCustomers(d.customers);
        setNewCustomer(d.customers[0]?.id ?? "");
      } catch (e) {
        setNewError(errorMessage(e));
      }
    }
  }

  async function createPayment() {
    setNewError("");
    const dollars = Number(newAmount);
    if (!newCustomer || !Number.isFinite(dollars) || dollars <= 0) {
      setNewError("Choose a customer and enter a valid amount.");
      return;
    }
    setBusy(true);
    try {
      // A fresh idempotency key per submit: a double click or a network retry can never charge twice.
      const { payment } = await api<{ payment: PaymentDTO }>("/api/payments", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ customerId: newCustomer, amountCents: Math.round(dollars * 100) }),
      });
      setPayments((list) => [payment, ...list.filter((p) => p.id !== payment.id)]);
      setShowNew(false);
      setNewAmount("");
    } catch (e) {
      setNewError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-7xl p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Payments</h1>
          <p className="mt-1 text-sm text-zinc-500">View and manage your transactions.</p>
        </div>

        <button
          onClick={openNew}
          className="rounded-lg bg-[#635bff] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#554ee6]"
        >
          New payment
        </button>
      </div>

      <div className="mt-6 flex gap-2">
        <div className="relative flex-1">
          <Sparkles size={16} className="absolute left-3 top-3.5 text-[#635bff]" />
          <input
            value={aiQuery}
            onChange={(e) => setAiQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && runAiSearch()}
            placeholder='Ask in plain English, e.g. "failed payments over $200 last week"'
            className="w-full rounded-lg border border-[#635bff]/30 bg-white p-3 pl-9 text-sm outline-none focus:border-[#635bff]"
          />
        </div>

        <button
          onClick={runAiSearch}
          disabled={aiBusy}
          className="rounded-lg border px-4 text-sm font-medium hover:bg-zinc-50 disabled:opacity-60"
        >
          {aiBusy ? "Searching..." : "Ask"}
        </button>
      </div>

      {ai && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-zinc-500">
            Interpreted by {ai.source === "llm" ? "AI" : "rules"} as:
          </span>
          {describeFilter(ai.filter).map((chip) => (
            <span key={chip} className="rounded-full bg-[#635bff]/10 px-2.5 py-1 text-[#635bff]">
              {chip}
            </span>
          ))}
          {!describeFilter(ai.filter).length && <span className="text-zinc-500">no filters (showing latest)</span>}
          <button
            onClick={() => {
              setAi(null);
              setAiQuery("");
            }}
            className="ml-1 text-zinc-500 underline hover:text-zinc-900"
          >
            Clear
          </button>
        </div>
      )}

      {!ai && (
        <div className="mt-3 flex gap-3">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search payments..."
            className="flex-1 rounded-lg border bg-white p-3 text-sm outline-none focus:border-[#635bff]"
          />

          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="rounded-lg border bg-white px-3 text-sm outline-none focus:border-[#635bff]"
          >
            <option>All</option>
            <option>Succeeded</option>
            <option>Processing</option>
            <option>Failed</option>
            <option>Refunded</option>
          </select>
        </div>
      )}

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

      <div className="mt-4 overflow-hidden rounded-xl border bg-white">
        {filtered.map((payment) => (
          <div
            key={payment.id}
            onClick={() => openPayment(payment)}
            className="flex cursor-pointer items-center justify-between border-b p-5 hover:bg-zinc-50 last:border-0"
          >
            <div>
              <p className="font-medium">{payment.id}</p>
              <p className="text-sm text-zinc-500">
                {payment.customerName} · {shortDate(payment.createdAt)}
              </p>
            </div>

            <div className="text-right">
              <p className="font-medium">{money(payment.amountCents)}</p>
              <div className="mt-1">
                <Badge status={payment.status} />
              </div>
            </div>
          </div>
        ))}

        {loading && <p className="p-8 text-center text-sm text-zinc-500">Loading...</p>}

        {!loading && !filtered.length && (
          <p className="p-8 text-center text-sm text-zinc-500">No payments found.</p>
        )}
      </div>

      {selected && (
        <div onClick={() => setSelected(null)} className="fixed inset-0 z-50 bg-black/30">
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-0 h-full w-full max-w-sm overflow-y-auto bg-white p-6 shadow-xl"
          >
            <button
              onClick={() => setSelected(null)}
              className="float-right text-zinc-500 hover:text-zinc-900"
            >
              ✕
            </button>

            <h2 className="mt-8 text-xl font-semibold">{selected.id}</h2>

            <div className="mt-8 space-y-5">
              <div>
                <p className="text-sm text-zinc-500">Customer</p>
                <p className="font-medium">{selected.customerName}</p>
              </div>

              <div>
                <p className="text-sm text-zinc-500">Amount</p>
                <p className="text-2xl font-semibold">{money(selected.amountCents)}</p>
              </div>

              <div>
                <p className="text-sm text-zinc-500">Status</p>
                <div className="mt-1">
                  <Badge status={selected.status} />
                </div>
                {selected.failureCode && (
                  <p className="mt-2 text-xs text-zinc-500">Reason code: {selected.failureCode}</p>
                )}
              </div>
            </div>

            <div className="mt-8 space-y-3 border-t pt-6">
              {selected.status === "processing" && (
                <>
                  <button
                    disabled={busy}
                    onClick={() => transition("succeeded")}
                    className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    Mark as succeeded
                  </button>

                  <div className="flex gap-2">
                    <select
                      value={failureCode}
                      onChange={(e) => setFailureCode(e.target.value)}
                      className="flex-1 rounded-lg border bg-white px-2 text-sm"
                    >
                      {FAILURE_CODES.map((c) => (
                        <option key={c} value={c}>
                          {c.replace(/_/g, " ")}
                        </option>
                      ))}
                    </select>
                    <button
                      disabled={busy}
                      onClick={() => transition("failed")}
                      className="rounded-lg border border-red-200 px-4 py-2.5 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-60"
                    >
                      Mark failed
                    </button>
                  </div>
                </>
              )}

              {selected.status === "succeeded" && (
                <button
                  disabled={busy}
                  onClick={() => transition("refunded")}
                  className="w-full rounded-lg border px-4 py-2.5 text-sm font-medium hover:bg-zinc-50 disabled:opacity-60"
                >
                  Refund payment
                </button>
              )}

              {selected.status === "failed" && (
                <button
                  disabled={busy}
                  onClick={runExplain}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#635bff] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#554ee6] disabled:opacity-60"
                >
                  <Sparkles size={16} />
                  {busy ? "Analyzing..." : "Explain this failure"}
                </button>
              )}

              {actionError && <p className="text-sm text-red-600">{actionError}</p>}

              {explain && (
                <div className="rounded-lg bg-zinc-50 p-4 text-sm">
                  <p className="text-xs text-zinc-500">
                    Analysis · {explain.source === "llm" ? "AI" : "rules"}
                  </p>
                  <p className="mt-2">{explain.explanation}</p>
                  <p className="mt-3 font-medium">Suggested action</p>
                  <p className="mt-1">{explain.suggestedAction}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showNew && (
        <div onClick={() => setShowNew(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
          <div onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold">New payment</h2>

            <label className="mt-5 block text-sm text-zinc-600">Customer</label>
            <select
              value={newCustomer}
              onChange={(e) => setNewCustomer(e.target.value)}
              className="mt-2 w-full rounded-lg border bg-white p-3 text-sm"
            >
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <label className="mt-4 block text-sm text-zinc-600">Amount (USD)</label>
            <input
              value={newAmount}
              onChange={(e) => setNewAmount(e.target.value)}
              inputMode="decimal"
              placeholder="49.00"
              className="mt-2 w-full rounded-lg border p-3 text-sm outline-none focus:border-[#635bff]"
            />

            {newError && <p className="mt-3 text-sm text-red-600">{newError}</p>}

            <div className="mt-6 flex justify-end gap-2">
              <button onClick={() => setShowNew(false)} className="rounded-lg border px-4 py-2.5 text-sm hover:bg-zinc-50">
                Cancel
              </button>
              <button
                disabled={busy}
                onClick={createPayment}
                className="rounded-lg bg-[#635bff] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#554ee6] disabled:opacity-60"
              >
                Create payment
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
