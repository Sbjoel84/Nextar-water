import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileDown } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { exportCsv } from "@/lib/export";
import { fmtDate, num } from "@/lib/format";
import { monthPay } from "@/lib/salary";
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

// The monthly salary sheet, column for column as the office keeps it, with each
// person's approved deductions for the chosen month and current loan repayment.

type SheetEmployee = {
  id: string;
  full_name: string;
  position: string | null;
  status: string | null;
  sheet_no: number | null;
  staff_no: string | null;
  account_number: string | null;
  bank_name: string | null;
  employment_date: string | null;
  phone: string | null;
  basic_salary: number;
  housing_allowance: number | null;
  transport_allowance: number | null;
  meal_allowance: number | null;
  medical_allowance: number | null;
  utilities_allowance: number | null;
  other_allowances: number | null;
  milk_allowance: number | null;
  bonus: number | null;
  weekly_allowance: number | null;
  proposed_salary: number | null;
  days_worked: number | null;
  total_days: number | null;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Column = { key: string; label: string; money?: boolean };
const COLUMNS: Column[] = [
  { key: "no", label: "No" },
  { key: "name", label: "Name" },
  { key: "designation", label: "Designation" },
  { key: "staffNo", label: "Staff No" },
  { key: "account", label: "Account Number" },
  { key: "bank", label: "Bank" },
  { key: "engaged", label: "Date Engaged" },
  { key: "phone", label: "Phone No" },
  { key: "basic", label: "Basic", money: true },
  { key: "housing", label: "Housing", money: true },
  { key: "transport", label: "Transport", money: true },
  { key: "meal", label: "Meal", money: true },
  { key: "medical", label: "Medical", money: true },
  { key: "utility", label: "Utility", money: true },
  { key: "other", label: "Other Allow.", money: true },
  { key: "gross", label: "Gross", money: true },
  { key: "milk", label: "Milk", money: true },
  { key: "bonus", label: "Bonus", money: true },
  { key: "proposed", label: "Approved Salary", money: true },
  { key: "weekly", label: "Weekly Allowance", money: true },
  { key: "absent", label: "Absent", money: true },
  { key: "advance", label: "Salary Advance", money: true },
  { key: "fine", label: "Fines", money: true },
  { key: "contribution", label: "Contributions", money: true },
  { key: "otherDed", label: "Other Ded.", money: true },
  { key: "loan", label: "Loan Repayment", money: true },
  { key: "totalDed", label: "Total Ded.", money: true },
  { key: "net", label: "Net Pay", money: true },
  { key: "grossTotal", label: "Gross Total", money: true },
  { key: "daysWorked", label: "Days Worked" },
  { key: "totalDays", label: "Total Days" },
  { key: "payable", label: "Net Pay (days worked)", money: true },
];

export function SalarySheet({
  factoryId,
  employees,
}: {
  factoryId: string;
  employees: SheetEmployee[];
}) {
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());

  const records = useQuery({
    queryKey: ["staff-deductions", "sheet", factoryId, month, year],
    queryFn: async () => {
      const [deductions, loans] = await Promise.all([
        supabase
          .from("staff_deductions")
          .select("id,employee_id,kind,label,amount,status")
          .eq("factory_id", factoryId)
          .eq("period_month", month)
          .eq("period_year", year)
          .order("created_at"),
        supabase
          .from("staff_loans")
          .select(
            "employee_id,principal,outstanding,repayment_type,installment_mode,installment_amount,installment_months",
          )
          .eq("factory_id", factoryId)
          .eq("status", "active"),
      ]);
      if (deductions.error) throw deductions.error;
      if (loans.error) throw loans.error;
      return { deductions: deductions.data ?? [], loans: loans.data ?? [] };
    },
  });

  const rows = [...employees]
    .sort(
      (a, b) =>
        (a.sheet_no ?? Infinity) - (b.sheet_no ?? Infinity) ||
        a.full_name.localeCompare(b.full_name),
    )
    .map((e, i) => {
      // Pending and rejected records are not deducted.
      const mine = (records.data?.deductions ?? []).filter(
        (d) => d.employee_id === e.id && (d.status === "approved" || d.status === "applied"),
      );
      const sum = (kind: string) =>
        mine.filter((d) => d.kind === kind).reduce((s, d) => s + Number(d.amount), 0);
      // Same slice of each active loan that a payroll run would take.
      const loan = (records.data?.loans ?? [])
        .filter((l) => l.employee_id === e.id)
        .reduce((s, l) => {
          const owed = Number(l.outstanding ?? 0);
          if (l.repayment_type === "one_time") return s + owed;
          const slice =
            l.installment_mode === "amount"
              ? Number(l.installment_amount)
              : Math.round((Number(l.principal) / Number(l.installment_months)) * 100) / 100;
          return s + Math.min(slice, owed);
        }, 0);
      const pay = {
        basic: Number(e.basic_salary ?? 0),
        housing: Number(e.housing_allowance ?? 0),
        transport: Number(e.transport_allowance ?? 0),
        meal: Number(e.meal_allowance ?? 0),
        medical: Number(e.medical_allowance ?? 0),
        utility: Number(e.utilities_allowance ?? 0),
        other: Number(e.other_allowances ?? 0),
      };
      const gross = Object.values(pay).reduce((s, v) => s + v, 0);
      const milk = Number(e.milk_allowance ?? 0);
      const bonus = Number(e.bonus ?? 0);
      const weekly = Number(e.weekly_allowance ?? 0);
      const grossTotal = monthPay(e);
      const taken = {
        absent: sum("absent"),
        advance: sum("advance"),
        fine: sum("fine"),
        contribution: sum("contribution"),
        otherDed: sum("other"),
        loan,
      };
      const totalDed = Object.values(taken).reduce((s, v) => s + v, 0);
      const daysWorked = Number(e.days_worked ?? 26);
      const totalDays = Number(e.total_days ?? 26);
      const unworked = totalDays > 0 ? Math.max(0, 1 - daysWorked / totalDays) : 0;
      const net = grossTotal - totalDed;
      return {
        id: e.id,
        no: i + 1,
        name: e.status === "active" ? e.full_name : `${e.full_name} (${e.status})`,
        designation: e.position ?? "",
        staffNo: e.staff_no ?? "",
        account: e.account_number ?? "",
        bank: e.bank_name ?? "",
        engaged: e.employment_date ? fmtDate(e.employment_date) : "",
        phone: e.phone ?? "",
        ...pay,
        gross,
        milk,
        bonus,
        proposed: Number(e.proposed_salary ?? 0),
        weekly,
        ...taken,
        totalDed,
        net,
        grossTotal,
        daysWorked,
        totalDays,
        payable: net - Math.round(grossTotal * unworked * 100) / 100,
      };
    });

  type Row = Record<string, string | number>;
  const totalRow = (name: string, list: Row[]): Row =>
    Object.fromEntries(
      COLUMNS.map((c) => [
        c.key,
        c.key === "name" ? name : c.money ? list.reduce((s, r) => s + Number(r[c.key]), 0) : "",
      ]),
    );
  const totals = [
    { ...totalRow("GRAND TOTAL", rows), id: "total" },
    {
      ...totalRow(
        "GRAND TOTAL EXCLUDING MD",
        rows.filter((r) => r.designation.trim().toUpperCase() !== "MD"),
      ),
      id: "total-ex-md",
    },
  ] as Row[];

  const cell = (r: Row, c: Column) => (c.money ? num(Number(r[c.key])) : r[c.key]);
  const period = `${MONTHS[month - 1]} ${year}`;
  const names = new Map(employees.map((e) => [e.id, e.full_name]));

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>Salary sheet — {period}</CardTitle>
          <div className="flex gap-2">
            <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
              <SelectTrigger className="w-24">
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
              <SelectTrigger className="w-24">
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
            <Button
              variant="outline"
              className="gap-2"
              disabled={!records.data}
              onClick={() => exportCsv(`Salary-sheet-${period}`, COLUMNS, [...rows, ...totals])}
            >
              <FileDown className="h-4 w-4" /> CSV
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {records.error ? (
            <p className="text-sm text-destructive">{records.error.message}</p>
          ) : (
            <Table className="whitespace-nowrap text-xs">
              <TableHeader>
                <TableRow>
                  {COLUMNS.map((c) => (
                    <TableHead key={c.key} className={c.money ? "text-right" : ""}>
                      {c.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...(rows as Row[]), ...totals].map((r) => (
                  <TableRow
                    key={r.id}
                    className={String(r.id).startsWith("total") ? "font-semibold" : ""}
                  >
                    {COLUMNS.map((c) => (
                      <TableCell key={c.key} className={c.money ? "text-right tabular-nums" : ""}>
                        {cell(r, c)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card className="rounded-2xl">
        <CardHeader>
          <CardTitle>Deductions, contributions and fines — {period}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Staff</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Label</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(records.data?.deductions ?? []).map((d) => (
                <TableRow key={d.id}>
                  <TableCell>{names.get(d.employee_id) ?? "—"}</TableCell>
                  <TableCell className="capitalize">{d.kind}</TableCell>
                  <TableCell>{d.label}</TableCell>
                  <TableCell className="text-right">{num(Number(d.amount))}</TableCell>
                  <TableCell className="capitalize">{d.status}</TableCell>
                </TableRow>
              ))}
              {(records.data?.deductions.length ?? 0) === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                    Nothing recorded for this month.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
