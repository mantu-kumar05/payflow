"use client";

import { useEffect, useState } from "react";
import { CreditCard, DollarSign, Users, ArrowUpRight, Sparkles } from "lucide-react";
import {
  STATUS_BADGE,
  STATUS_LABEL,
  api,
  errorMessage,
  money,
  shortDate,
} from "@/lib/client";
import type { PaymentDTO } from "@/lib/client";

interface Overview {
  cards: {
    revenueCents: number;
    revenueChangePct: number | null;
    successfulPayments: number;
    successfulChangePct: number | null;
    activeCustomers: number;
    activeCustomersChangePct: number | null;
    refundsCents: number;
    refundsChangePct: number | null;
  };
  series: { date: string; cents: number }[];
  statusShare: { succeeded: number; processing: number; failed: number };
  recent: PaymentDTO[];
}

interface Summary {
  text: string;
  source: "llm" | "rules";
}

const pct = (v: number | null) => (v === null ? null : `${v >= 0 ? "+" : ""}${v}%`);

function buildPath(series: { cents: number }[]) {
  if (series.length < 2) return "";
  const max = Math.max(...series.map((p) => p.cents), 1);
  return series
    .map((p, i) => {
      const x = (i / (series.length - 1)) * 600;
      const y = 180 - (p.cents / max) * 150;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

export default function Home() {
  const [data, setData] = useState<Overview | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Overview>("/api/overview")
      .then(setData)
      .catch((e) => setError(errorMessage(e)));

    // Separate request: the AI briefing must never block the dashboard.
    api<Summary>("/api/ai/summary")
      .then(setSummary)
      .catch(() => setSummary(null));
  }, []);

  if (error) {
    return <p className="p-6 text-sm text-red-600">{error}</p>;
  }

  if (!data) {
    return <p className="p-6 text-sm text-zinc-500">Loading dashboard...</p>;
  }

  const c = data.cards;

  return (
    <main className="mx-auto max-w-7xl p-6">
      <h1 className="text-2xl font-semibold">Overview</h1>

      <p className="mt-1 text-sm text-zinc-500">
        Monitor your payments and business performance.
      </p>

      <div className="mt-6 flex gap-3 rounded-xl border border-[#635bff]/20 bg-[#635bff]/5 p-4">
        <Sparkles size={18} className="mt-0.5 shrink-0 text-[#635bff]" />
        <div>
          <p className="text-sm font-medium">
            Daily briefing{" "}
            {summary && (
              <span className="ml-1 rounded-full bg-white px-2 py-0.5 text-[10px] font-normal text-zinc-500">
                {summary.source === "llm" ? "AI" : "rules"}
              </span>
            )}
          </p>
          <p className="mt-1 text-sm text-zinc-600">
            {summary ? summary.text : "Preparing your briefing..."}
          </p>
        </div>
      </div>

      <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card
          title="Net revenue (30d)"
          value={money(c.revenueCents)}
          change={pct(c.revenueChangePct)}
          icon={<DollarSign size={18} />}
        />

        <Card
          title="Successful payments"
          value={c.successfulPayments.toLocaleString("en-US")}
          change={pct(c.successfulChangePct)}
          icon={<CreditCard size={18} />}
        />

        <Card
          title="Active customers"
          value={c.activeCustomers.toLocaleString("en-US")}
          change={pct(c.activeCustomersChangePct)}
          icon={<Users size={18} />}
        />

        <Card
          title="Refunds"
          value={money(c.refundsCents)}
          change={pct(c.refundsChangePct)}
          icon={<ArrowUpRight size={18} />}
          invert
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="rounded-xl border bg-white p-6 lg:col-span-2">
          <div>
            <h2 className="font-semibold">Revenue</h2>
            <p className="text-sm text-zinc-500">Net of refunds, last 30 days</p>
          </div>

          <div className="mt-8 h-48">
            <svg viewBox="0 0 600 200" className="h-full w-full">
              {[40, 80, 120, 160].map((y) => (
                <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="#f4f4f5" />
              ))}

              <path
                d={buildPath(data.series)}
                fill="none"
                stroke="#635bff"
                strokeWidth="3"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>

        <div className="rounded-xl border bg-white p-6">
          <h2 className="font-semibold">Payment volume</h2>

          <p className="text-sm text-zinc-500">Last 30 days</p>

          <div className="mt-8 space-y-6">
            <Progress name="Succeeded" value={`${data.statusShare.succeeded}%`} width={`${data.statusShare.succeeded}%`} />
            <Progress name="Processing" value={`${data.statusShare.processing}%`} width={`${data.statusShare.processing}%`} />
            <Progress name="Failed" value={`${data.statusShare.failed}%`} width={`${data.statusShare.failed}%`} red />
          </div>
        </div>
      </div>

      <div className="mt-6 overflow-hidden rounded-xl border bg-white">
        <div className="flex items-center justify-between border-b p-6">
          <div>
            <h2 className="font-semibold">Recent payments</h2>
            <p className="text-sm text-zinc-500">Your latest transactions</p>
          </div>

          <a href="/payments" className="text-sm font-medium text-[#635bff] hover:underline">
            View all
          </a>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-left text-xs text-zinc-500">
              <tr>
                <th className="p-4">Payment</th>
                <th className="p-4">Customer</th>
                <th className="p-4">Amount</th>
                <th className="p-4">Status</th>
                <th className="p-4">Created</th>
              </tr>
            </thead>

            <tbody>
              {data.recent.map((p) => (
                <tr key={p.id} className="border-t hover:bg-zinc-50">
                  <td className="p-4 font-medium">{p.id}</td>
                  <td className="p-4">{p.customerName}</td>
                  <td className="p-4 font-medium">{money(p.amountCents)}</td>
                  <td className="p-4">
                    <span className={`rounded-full px-2.5 py-1 text-xs ${STATUS_BADGE[p.status]}`}>
                      {STATUS_LABEL[p.status]}
                    </span>
                  </td>
                  <td className="p-4 text-zinc-500">{shortDate(p.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}

function Card({
  title,
  value,
  change,
  icon,
  invert = false,
}: {
  title: string;
  value: string;
  change: string | null;
  icon: React.ReactNode;
  invert?: boolean; // for metrics where "up" is bad (refunds)
}) {
  const negative = change?.startsWith("-") ?? false;
  const bad = invert ? !negative : negative;

  return (
    <div className="rounded-xl border bg-white p-5 transition hover:shadow-sm">
      <div className="flex justify-between text-zinc-500">
        <span className="text-sm">{title}</span>
        {icon}
      </div>

      <div className="mt-5 flex justify-between">
        <b className="text-2xl">{value}</b>

        {change && (
          <span className={bad ? "text-xs text-red-600" : "text-xs text-emerald-600"}>
            {change}
          </span>
        )}
      </div>
    </div>
  );
}

function Progress({
  name,
  value,
  width,
  red = false,
}: {
  name: string;
  value: string;
  width: string;
  red?: boolean;
}) {
  return (
    <div>
      <div className="mb-2 flex justify-between text-sm">
        <span>{name}</span>
        <b>{value}</b>
      </div>

      <div className="h-2 rounded-full bg-zinc-100">
        <div
          className={`h-2 rounded-full ${red ? "bg-red-500" : "bg-[#635bff]"}`}
          style={{ width }}
        />
      </div>
    </div>
  );
}
