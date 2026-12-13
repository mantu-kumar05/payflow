"use client";

import { useEffect, useState } from "react";
import { api, errorMessage, money } from "@/lib/client";

interface Customer {
  id: string;
  name: string;
  email: string;
  paymentCount: number;
  totalSpentCents: number;
}

export default function Customers() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Customer | null>(null);

  useEffect(() => {
    api<{ customers: Customer[] }>("/api/customers")
      .then((d) => setCustomers(d.customers))
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, []);

  const filtered = customers.filter((customer) =>
    `${customer.name} ${customer.email}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="mx-auto max-w-7xl p-6">
      <h1 className="text-2xl font-semibold">Customers</h1>
      <p className="mt-1 text-sm text-zinc-500">
        Manage your customers. Totals are net of refunds.
      </p>

      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search customers..."
        className="mt-6 w-full rounded-lg border bg-white p-3 text-sm outline-none focus:border-[#635bff]"
      />

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

      <div className="mt-4 overflow-hidden rounded-xl border bg-white">
        {filtered.map((customer) => (
          <div
            key={customer.id}
            onClick={() => setSelected(customer)}
            className="flex cursor-pointer items-center justify-between border-b p-5 transition hover:bg-zinc-50 last:border-0"
          >
            <div>
              <p className="font-medium">{customer.name}</p>
              <p className="text-sm text-zinc-500">{customer.email}</p>
            </div>

            <p className="font-medium">{money(customer.totalSpentCents)}</p>
          </div>
        ))}

        {!loading && !filtered.length && (
          <p className="p-8 text-center text-sm text-zinc-500">
            No customers found.
          </p>
        )}

        {loading && (
          <p className="p-8 text-center text-sm text-zinc-500">Loading...</p>
        )}
      </div>

      {selected && (
        <div
          onClick={() => setSelected(null)}
          className="fixed inset-0 z-50 bg-black/30"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-0 h-full w-full max-w-sm bg-white p-6 shadow-xl"
          >
            <button
              onClick={() => setSelected(null)}
              className="float-right text-zinc-500 hover:text-zinc-900"
            >
              ✕
            </button>

            <h2 className="mt-8 text-xl font-semibold">{selected.name}</h2>
            <p className="mt-1 text-sm text-zinc-500">{selected.email}</p>

            <div className="mt-8 grid grid-cols-2 gap-3">
              <div className="rounded-lg bg-zinc-50 p-4">
                <p className="text-sm text-zinc-500">Net spent</p>
                <p className="mt-1 text-xl font-semibold">
                  {money(selected.totalSpentCents)}
                </p>
              </div>

              <div className="rounded-lg bg-zinc-50 p-4">
                <p className="text-sm text-zinc-500">Payments</p>
                <p className="mt-1 text-xl font-semibold">{selected.paymentCount}</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
