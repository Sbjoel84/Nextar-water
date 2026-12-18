import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { num } from "@/lib/format";
import { usePrintReport } from "@/components/layout/print-page-report";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type Report = {
  products: {
    id: string;
    name: string;
    unit: string;
    price: number;
    active: boolean;
    opening: number;
    closing: number;
    production: number;
  }[];
  sales: { product_id: string; day: string; qty: number; amount: number }[];
  // Missing until the database has 20261218180000.
  pr?: { product_id: string; qty: number }[];
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const pad = (n: number) => String(n).padStart(2, "0");
const sum = (values: number[]) => values.reduce((s, v) => s + Number(v), 0);

function useReport(factoryId: string, from: string, to: string) {
  return useQuery({
    queryKey: ["factory-report", factoryId, from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_factory_report", {
        p_factory_id: factoryId,
        p_from: from,
        p_to: to,
      });
      if (error) throw error;
      return data as unknown as Report;
    },
  });
}

// Prints the card it sits in, under that card's title.
function PrintSection({ onPrint }: { onPrint: (card: Element, title: string) => void }) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="gap-2"
      onClick={(e) => {
        const card = e.currentTarget.closest("[data-report-section]")!;
        onPrint(card, card.querySelector("[data-section-title]")!.textContent!.trim());
      }}
    >
      <Printer className="h-4 w-4" /> Print
    </Button>
  );
}

// Account Overview → Report: stock movement, key indicators and weekly sales.
// Week 1 is the 1st to 7th of the month, week 2 the 8th to 14th, and so on.
export function FactoryReport({ factoryId }: { factoryId: string }) {
  const print = usePrintReport();
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [week, setWeek] = useState(Math.ceil(now.getDate() / 7)); // 0 = whole month

  const lastDay = new Date(year, month, 0).getDate();
  const weeks = Array.from({ length: Math.ceil(lastDay / 7) }, (_, i) => i + 1);
  const chosen = weeks.includes(week) ? week : 0;
  const date = (day: number) => `${year}-${pad(month)}-${pad(day)}`;
  const from = date(chosen ? (chosen - 1) * 7 + 1 : 1);
  const to = date(chosen ? Math.min(chosen * 7, lastDay) : lastDay);
  const periodName = `${chosen ? `Week ${chosen}, ` : ""}${MONTHS[month - 1]} ${year}`;

  const period = useReport(factoryId, from, to);
  const whole = useReport(factoryId, date(1), date(lastDay));

  // Retired products only appear if something happened to them.
  const used = (r: Report | undefined) =>
    (r?.products ?? []).filter(
      (p) =>
        p.active ||
        Number(p.opening) ||
        Number(p.closing) ||
        Number(p.production) ||
        r!.sales.some((s) => s.product_id === p.id) ||
        r!.pr?.some((s) => s.product_id === p.id),
    );

  const rows = used(period.data).map((p) => {
    const mine = period.data!.sales.filter((s) => s.product_id === p.id);
    const sales = sum(mine.map((s) => s.qty));
    const opening = Number(p.opening);
    const production = Number(p.production);
    const closing = Number(p.closing);
    return {
      id: p.id,
      name: p.name,
      opening,
      production,
      sales,
      pr: sum((period.data!.pr ?? []).filter((s) => s.product_id === p.id).map((s) => s.qty)),
      closing,
      amount: sum(mine.map((s) => s.amount)),
      closingValue: closing * Number(p.price),
    };
  });
  const revenue = sum(rows.map((r) => r.amount));
  const stockValue = sum(rows.map((r) => r.closingValue));

  const columns = used(whole.data);
  const weekly = weeks.map((w) => {
    const inWeek = (whole.data?.sales ?? []).filter(
      (s) => Math.ceil(Number(s.day.slice(8, 10)) / 7) === w,
    );
    const byProduct = columns.map((p) =>
      sum(inWeek.filter((s) => s.product_id === p.id).map((s) => s.amount)),
    );
    return { week: w, byProduct, total: sum(byProduct) };
  });

  const error = period.error ?? whole.error;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Select value={String(chosen)} onValueChange={(v) => setWeek(Number(v))}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="0">Whole month</SelectItem>
            {weeks.map((w) => (
              <SelectItem key={w} value={String(w)}>
                Week {w}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MONTHS.map((m, i) => (
              <SelectItem key={m} value={String(i + 1)}>
                {m}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
          <SelectTrigger className="w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[0, 1, 2].map((back) => (
              <SelectItem key={back} value={String(now.getFullYear() - back)}>
                {now.getFullYear() - back}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {error ? (
        <p className="text-sm text-destructive">{error.message}</p>
      ) : !period.data || !whole.data ? (
        <p className="text-sm text-muted-foreground">Loading report…</p>
      ) : (
        <>
          <Card className="rounded-2xl" data-report-section>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
              <CardTitle data-section-title>
                Production and stock movement report — {periodName}
              </CardTitle>
              <PrintSection onPrint={print} />
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">Opening Stock</TableHead>
                    <TableHead className="text-right">Total Production</TableHead>
                    <TableHead className="text-right">Sales</TableHead>
                    <TableHead className="text-right">PR</TableHead>
                    <TableHead className="text-right">Closing Stock</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      {[r.opening, r.production, r.sales, r.pr, r.closing, r.amount].map((v, i) => (
                        <TableCell key={i} className="text-right tabular-nums">
                          {i === 3 && !period.data!.pr ? "—" : num(v)}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                  <TableRow className="font-semibold">
                    <TableCell>TOTAL</TableCell>
                    <TableCell colSpan={5} />
                    <TableCell className="text-right tabular-nums">{num(revenue)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card className="rounded-2xl" data-report-section>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
              <CardTitle data-section-title>Key performance indicators — {periodName}</CardTitle>
              <PrintSection onPrint={print} />
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Indicator</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[
                    { label: "Total sales revenue", value: revenue, strong: true },
                    ...rows.map((r) => ({
                      label: `Closing finished goods — ${r.name}`,
                      value: r.closingValue,
                      strong: false,
                    })),
                    { label: "Total closing stock value", value: stockValue, strong: true },
                    {
                      label: "Sales revenue + closing stock value",
                      value: revenue + stockValue,
                      strong: true,
                    },
                  ].map((k) => (
                    <TableRow key={k.label} className={k.strong ? "font-semibold" : ""}>
                      <TableCell>{k.label}</TableCell>
                      <TableCell className="text-right tabular-nums">{num(k.value)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card className="rounded-2xl" data-report-section>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
              <CardTitle data-section-title>
                Sales performance analysis — {MONTHS[month - 1]} {year}
              </CardTitle>
              <PrintSection onPrint={print} />
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Products</TableHead>
                    {columns.map((p) => (
                      <TableHead key={p.id} className="text-right">
                        {p.name}
                      </TableHead>
                    ))}
                    <TableHead className="text-right">Sales</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {weekly.map((w) => (
                    <TableRow key={w.week}>
                      <TableCell className="font-medium">Week {w.week}</TableCell>
                      {[...w.byProduct, w.total].map((v, i) => (
                        <TableCell key={i} className="text-right tabular-nums">
                          {num(v)}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                  <TableRow className="font-semibold">
                    <TableCell>TOTAL</TableCell>
                    {columns.map((p, i) => (
                      <TableCell key={p.id} className="text-right tabular-nums">
                        {num(sum(weekly.map((w) => w.byProduct[i])))}
                      </TableCell>
                    ))}
                    <TableCell className="text-right tabular-nums">
                      {num(sum(weekly.map((w) => w.total)))}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
