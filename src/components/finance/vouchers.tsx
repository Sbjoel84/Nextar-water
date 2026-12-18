import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { format, startOfMonth, startOfWeek } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { useFactorySettings } from "@/lib/use-factory";
import { useMyProfile } from "@/lib/use-my-profile";
import { usePermissions } from "@/lib/permissions";
import { logAudit } from "@/lib/audit";
import { fmtDate, num } from "@/lib/format";
import { fetchAll } from "@/lib/metrics";
import { generateLpoPdf, generateVoucherPdf } from "@/lib/voucher-pdf";
import { generateReportPdf } from "@/lib/pdf";
import { amountInWords, padNumber, type LpoData, type VoucherData } from "@/lib/vouchers";
import { DateInput } from "@/components/shared/date-input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

type Kind = "voucher" | "lpo";
type Doc = {
  id: string;
  number: number;
  kind: string;
  doc_date: string;
  party: string;
  total: number;
  data: Json;
};

const COLUMNS = "id,kind,number,doc_date,party,total,data";
const today = () => new Date().toLocaleDateString("en-CA");

// One list per tab: payment vouchers, or local purchase orders.
export function FinanceDocuments({ factoryId, kind }: { factoryId: string; kind: Kind }) {
  const qc = useQueryClient();
  const settings = useFactorySettings(factoryId);
  const { canWrite } = usePermissions();
  const canEdit = canWrite("payments") || canWrite("debts");
  const [form, setForm] = useState<{ doc?: Doc } | null>(null);
  // The period listed and printed: this month so far, until changed.
  const [fromDate, setFromDate] = useState(() => format(startOfMonth(new Date()), "yyyy-MM-dd"));
  const [toDate, setToDate] = useState(today);

  const docs = useQuery({
    queryKey: ["finance-documents", factoryId, kind],
    queryFn: async () => {
      return fetchAll<Doc>((a, b) =>
        supabase
          .from("finance_documents")
          .select(COLUMNS)
          .eq("factory_id", factoryId)
          .eq("kind", kind)
          .order("created_at", { ascending: false })
          .order("id")
          .range(a, b),
      );
    },
  });

  const print = async (d: Doc) => {
    const base = { number: d.number, date: d.doc_date, logo_url: settings.data?.logo_url };
    try {
      if (d.kind === "voucher")
        await generateVoucherPdf({
          ...(d.data as unknown as VoucherData),
          ...base,
          payee: d.party,
        });
      else await generateLpoPdf({ ...(d.data as unknown as LpoData), ...base, vendor: d.party });
      logAudit({ action: "print", entity: "finance_documents", entityId: d.id, factoryId });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const saved = (d: Doc) => {
    setForm(null);
    qc.invalidateQueries({ queryKey: ["finance-documents", factoryId] });
    print(d);
  };

  const rows = docs.data ?? [];
  const title = kind === "voucher" ? "Payment vouchers" : "Local purchase orders (LPO)";
  const partyHeading = kind === "voucher" ? "Payee" : "Vendor";

  // Money on these documents by their date: the net to pay, or the order total.
  const now = new Date();
  const activity = [
    { label: "Today", from: now },
    { label: "This week", from: startOfWeek(now) },
    { label: "This month", from: startOfMonth(now) },
    { label: "All time", from: null },
  ].map(({ label, from }) => {
    const inPeriod = from
      ? rows.filter((d) => d.doc_date >= format(from, "yyyy-MM-dd") && d.doc_date <= today())
      : rows;
    return {
      label,
      count: inPeriod.length,
      amount: inPeriod.reduce((sum, d) => sum + Number(d.total), 0),
    };
  });

  const listed = rows
    .filter((d) => d.doc_date >= fromDate && d.doc_date <= toDate)
    .sort((a, b) => b.doc_date.localeCompare(a.doc_date) || b.number - a.number);
  const listedTotal = listed.reduce((sum, d) => sum + Number(d.total), 0);

  const printPeriod = async () => {
    const details = (d: Doc) =>
      d.kind === "voucher"
        ? (d.data as unknown as VoucherData).lines.map((l) => l.description).join("; ")
        : (d.data as unknown as LpoData).items.map((it) => it.description).join("; ");
    try {
      await generateReportPdf(
        `${title}, ${fmtDate(fromDate)} to ${fmtDate(toDate)}`,
        [
          { key: "number", label: "No." },
          { key: "date", label: "Date" },
          { key: "party", label: partyHeading },
          { key: "details", label: "Details" },
          { key: "amount", label: "Amount (N)" },
        ],
        [
          // Oldest first, as in a booklet.
          ...[...listed].reverse().map((d) => ({
            number: padNumber(d.number),
            date: fmtDate(d.doc_date),
            party: d.party,
            details: details(d),
            amount: num(d.total),
          })),
          { number: "", date: "", party: "TOTAL", details: "", amount: num(listedTotal) },
        ],
        "print",
        { name: settings.data?.company_name, logo_url: settings.data?.logo_url },
      );
      logAudit({ action: "print", entity: "finance_documents", factoryId });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      {docs.error && <p className="text-sm text-destructive">{docs.error.message}</p>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {activity.map((a) => (
          <Card key={a.label} className="rounded-2xl">
            <CardContent className="p-4">
              <p className="text-sm text-muted-foreground">{a.label}</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums">
                {docs.data ? `₦${num(a.amount)}` : "…"}
              </p>
              <p className="text-xs text-muted-foreground">
                {a.count} {kind === "voucher" ? "voucher" : "LPO"}
                {a.count === 1 ? "" : "s"}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
      <Card className="rounded-2xl">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>{title}</CardTitle>
          {canEdit && (
            <Button size="sm" className="gap-2" onClick={() => setForm({})}>
              <Plus className="h-4 w-4" /> {kind === "voucher" ? "New voucher" : "New LPO"}
            </Button>
          )}
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <div className="w-44">
              <DateField label="From" value={fromDate} onChange={setFromDate} required />
            </div>
            <div className="w-44">
              <DateField label="To" value={toDate} onChange={setToDate} required />
            </div>
            <Button
              variant="outline"
              className="gap-2"
              disabled={!listed.length}
              onClick={printPeriod}
            >
              <Printer className="h-4 w-4" /> Print
            </Button>
            <p className="ml-auto text-sm font-semibold tabular-nums">
              {listed.length} listed · ₦{num(listedTotal)}
            </p>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>No.</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>{partyHeading}</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="tabular-nums">{padNumber(d.number)}</TableCell>
                  <TableCell>{d.doc_date}</TableCell>
                  <TableCell className="font-medium">{d.party}</TableCell>
                  <TableCell className="text-right tabular-nums">{num(d.total)}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    <Button variant="ghost" size="icon" title="Print" onClick={() => print(d)}>
                      <Printer className="h-4 w-4" />
                    </Button>
                    {canEdit && (
                      <Button
                        variant="ghost"
                        size="icon"
                        title="Edit"
                        onClick={() => setForm({ doc: d })}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {!listed.length && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    {docs.isLoading ? "Loading…" : "None in this period."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={!!form} onOpenChange={(open) => !open && setForm(null)}>
        {form && (
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
            {kind === "voucher" ? (
              <VoucherForm factoryId={factoryId} doc={form.doc} onSaved={saved} />
            ) : (
              <LpoForm factoryId={factoryId} doc={form.doc} onSaved={saved} />
            )}
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

type FormProps = { factoryId: string; doc?: Doc; onSaved: (d: Doc) => void };

function useSave(kind: Kind, { factoryId, doc, onSaved }: FormProps) {
  const [busy, setBusy] = useState(false);
  const save = async (values: { doc_date: string; party: string; total: number; data: Json }) => {
    setBusy(true);
    const table = supabase.from("finance_documents");
    const { data, error } = await (
      doc
        ? table.update(values).eq("id", doc.id)
        : table.insert({ ...values, factory_id: factoryId, kind })
    )
      .select(COLUMNS)
      .single();
    setBusy(false);
    if (error) return toast.error(error.message);
    logAudit({
      action: doc ? "update" : "create",
      entity: "finance_documents",
      entityId: data.id,
      factoryId,
      newValue: values,
    });
    onSaved(data as Doc);
  };
  return { save, busy };
}

function Field({
  label,
  value,
  onChange,
  ...props
}: { label: string; value: string; onChange: (v: string) => void } & Omit<
  React.ComponentProps<typeof Input>,
  "value" | "onChange"
>) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Input
        aria-label={label}
        {...props}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function DateField(props: {
  label: string;
  value: string;
  required?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label>{props.label}</Label>
      <DateInput
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        required={props.required}
      />
    </div>
  );
}

function Choice(props: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label>{props.label}</Label>
      <Select value={props.value} onValueChange={props.onChange}>
        <SelectTrigger>
          <SelectValue placeholder="Not set" />
        </SelectTrigger>
        <SelectContent>
          {props.options.map((o) => (
            <SelectItem key={o} value={o}>
              {o}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

// Every payee and company saved before, newest first, so a name is typed once.
function useSavedParties(factoryId: string) {
  return useQuery({
    queryKey: ["finance-documents", factoryId, "parties"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("finance_documents")
        .select("kind,party,data")
        .eq("factory_id", factoryId)
        .order("created_at", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return data;
    },
  });
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// A name box with a dropdown of saved names. onPick gives the details last
// used with that name on this kind of document.
function PartyField(props: {
  factoryId: string;
  kind: Kind;
  label: string;
  value: string;
  onChange: (v: string) => void;
  onPick: (data: Json) => void;
}) {
  const saved = useSavedParties(props.factoryId).data ?? [];
  const names = new Map<string, string>();
  for (const d of saved) {
    const key = d.party.trim().toLowerCase();
    if (!names.has(key)) names.set(key, d.party);
  }
  const list = `saved-${props.kind}-names`;
  return (
    <>
      <Field
        label={props.label}
        value={props.value}
        list={list}
        autoComplete="off"
        onChange={(v) => {
          props.onChange(v);
          const last = saved.find((d) => d.kind === props.kind && sameName(d.party, v));
          if (last) props.onPick(last.data);
        }}
      />
      <datalist id={list}>
        {[...names.values()].map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </>
  );
}

// The cheque number box only shows when payment is by cheque.
function PaymentMode(props: {
  mode: string;
  onMode: (v: string) => void;
  cheque: string;
  onCheque: (v: string) => void;
}) {
  return (
    <>
      <Choice
        label="Mode of payment"
        value={props.mode}
        onChange={props.onMode}
        options={["Bank Transfer", "Cash", "Cheque"]}
      />
      {props.mode === "Cheque" && (
        <Field label="Cheque number" value={props.cheque} onChange={props.onCheque} />
      )}
    </>
  );
}

function VoucherForm(props: FormProps) {
  const { doc } = props;
  const old = doc?.data as unknown as VoucherData | undefined;
  const profile = useMyProfile();
  const { save, busy } = useSave("voucher", props);
  const [date, setDate] = useState(doc?.doc_date ?? today());
  const [payee, setPayee] = useState(doc?.party ?? "");
  const [bank, setBank] = useState(old?.bank_name ?? "");
  const [account, setAccount] = useState(old?.account_number ?? "");
  const [lines, setLines] = useState(
    old?.lines.map((l) => ({ description: l.description, amount: String(l.amount) })) ?? [
      { description: "", amount: "" },
    ],
  );
  const [previous, setPrevious] = useState(String(old?.previous_payment || ""));
  const [deductions, setDeductions] = useState(String(old?.deductions || ""));
  const [category, setCategory] = useState(old?.category ?? "");
  const [installment, setInstallment] = useState(old?.installment ?? "");
  const [mode, setMode] = useState(old?.mode ?? "");
  const [cheque, setCheque] = useState(old?.cheque_number ?? "");
  const [preparedBy, setPreparedBy] = useState(old?.prepared_by);
  const prepared = preparedBy ?? profile.data?.name ?? "";

  const gross = lines.reduce((s, l) => s + Number(l.amount || 0), 0);
  const net = gross - Number(previous || 0) - Number(deductions || 0);
  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) =>
    setLines(lines.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const filled = lines.filter((l) => l.description.trim() || l.amount);
    if (!payee.trim()) return toast.error("Enter the payee name");
    if (!filled.length || filled.some((l) => !l.description.trim() || !(Number(l.amount) > 0)))
      return toast.error("Each line needs a description and an amount");
    if (net < 0) return toast.error("Deductions are more than the gross amount");
    const data: VoucherData = {
      bank_name: bank.trim(),
      account_number: account.trim(),
      lines: filled.map((l) => ({ description: l.description.trim(), amount: Number(l.amount) })),
      previous_payment: Number(previous || 0),
      deductions: Number(deductions || 0),
      category: category.trim(),
      installment,
      mode,
      cheque_number: mode === "Cheque" ? cheque.trim() : "",
      prepared_by: prepared.trim(),
    };
    save({ doc_date: date, party: payee.trim(), total: net, data });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>
          {doc ? `Payment voucher ${padNumber(doc.number)}` : "New payment voucher"}
        </DialogTitle>
        <DialogDescription>
          Audit, authorisation and the bank reference are filled in by hand on the printout.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <PartyField
          factoryId={props.factoryId}
          kind="voucher"
          label="Payee name"
          value={payee}
          onChange={setPayee}
          onPick={(data) => {
            const last = data as unknown as VoucherData;
            setBank((v) => v || last.bank_name);
            setAccount((v) => v || last.account_number);
          }}
        />
        <DateField label="Date" value={date} onChange={setDate} required />
        <Field label="Bank name" value={bank} onChange={setBank} />
        <Field label="Account number" value={account} onChange={setAccount} inputMode="numeric" />
      </div>

      <div className="space-y-2">
        <Label>Payment description and amount (₦)</Label>
        {lines.map((l, i) => (
          <div key={i} className="flex gap-2">
            <Input
              aria-label="Description"
              placeholder="Being payment for…"
              value={l.description}
              onChange={(e) => setLine(i, { description: e.target.value })}
            />
            <Input
              aria-label="Amount"
              placeholder="Amount"
              className="w-36"
              type="number"
              min="0"
              step="0.01"
              value={l.amount}
              onChange={(e) => setLine(i, { amount: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Remove line"
              disabled={lines.length === 1}
              onClick={() => setLines(lines.filter((_, n) => n !== i))}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={() => setLines([...lines, { description: "", amount: "" }])}
        >
          <Plus className="h-4 w-4" /> Add line
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Less: previous payment"
          value={previous}
          onChange={setPrevious}
          type="number"
          min="0"
          step="0.01"
        />
        <Field
          label="Less: WHT / deductions"
          value={deductions}
          onChange={setDeductions}
          type="number"
          min="0"
          step="0.01"
        />
        <Field label="Expense category / GL code" value={category} onChange={setCategory} />
        <Field label="Prepared by" value={prepared} onChange={setPreparedBy} />
        <Choice
          label="Installment"
          value={installment}
          onChange={setInstallment}
          options={["1st Installment", "2nd Installment", "3rd Installment", "Final Payment"]}
        />
        <PaymentMode mode={mode} onMode={setMode} cheque={cheque} onCheque={setCheque} />
      </div>

      <div className="rounded-lg bg-muted p-3 text-sm">
        <p>
          Gross ₦{num(gross)} · <span className="font-semibold">Net to pay ₦{num(net)}</span>
        </p>
        <p className="text-muted-foreground">{amountInWords(net)}</p>
      </div>
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save and print"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function LpoForm(props: FormProps) {
  const { doc } = props;
  const old = doc?.data as unknown as LpoData | undefined;
  const profile = useMyProfile();
  const { save, busy } = useSave("lpo", props);
  const blank = { description: "", qty: "", uom: "", unit_price: "", amount: "" };
  const [date, setDate] = useState(doc?.doc_date ?? today());
  const [requestedBy, setRequestedBy] = useState(old?.requested_by ?? "");
  const [delivery, setDelivery] = useState(old?.delivery_date ?? "");
  const [vendor, setVendor] = useState(doc?.party ?? "");
  const [address, setAddress] = useState(old?.address ?? "");
  const [contact, setContact] = useState(old?.contact_person ?? "");
  const [phone, setPhone] = useState(old?.phone ?? "");
  const [mode, setMode] = useState(old?.mode ?? "");
  const [cheque, setCheque] = useState(old?.cheque_number ?? "");
  const [items, setItems] = useState(
    old?.items.map((it) => ({
      description: it.description,
      qty: String(it.qty || ""),
      uom: it.uom,
      unit_price: String(it.unit_price || ""),
      amount: String(it.amount),
    })) ?? [blank],
  );
  const [preparedBy, setPreparedBy] = useState(old?.prepared_by);
  const prepared = preparedBy ?? profile.data?.name ?? "";
  const total = items.reduce((s, it) => s + Number(it.amount || 0), 0);

  // Quantity × unit price fills the amount; it can also be typed on its own.
  const setItem = (i: number, patch: Partial<typeof blank>) =>
    setItems(
      items.map((it, n) => {
        if (n !== i) return it;
        const next = { ...it, ...patch };
        if (("qty" in patch || "unit_price" in patch) && next.qty && next.unit_price)
          next.amount = String(Math.round(Number(next.qty) * Number(next.unit_price) * 100) / 100);
        return next;
      }),
    );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const filled = items.filter((it) => it.description.trim() || it.amount);
    if (!vendor.trim()) return toast.error("Enter the vendor's name");
    if (!filled.length || filled.some((it) => !it.description.trim() || !(Number(it.amount) > 0)))
      return toast.error("Each item needs a description and an amount");
    const data: LpoData = {
      requested_by: requestedBy.trim(),
      delivery_date: delivery,
      address: address.trim(),
      contact_person: contact.trim(),
      phone: phone.trim(),
      mode,
      cheque_number: mode === "Cheque" ? cheque.trim() : "",
      items: filled.map((it) => ({
        description: it.description.trim(),
        qty: Number(it.qty || 0),
        uom: it.uom.trim(),
        unit_price: Number(it.unit_price || 0),
        amount: Number(it.amount),
      })),
      prepared_by: prepared.trim(),
    };
    save({ doc_date: date, party: vendor.trim(), total, data });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>
          {doc ? `LPO ${padNumber(doc.number)}` : "New local purchase order"}
        </DialogTitle>
        <DialogDescription>
          Review and approval signatures are done by hand on the printout.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-3">
        <DateField label="Date" value={date} onChange={setDate} required />
        <Field label="Requested by" value={requestedBy} onChange={setRequestedBy} />
        <DateField label="Delivery date" value={delivery} onChange={setDelivery} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <PartyField
          factoryId={props.factoryId}
          kind="lpo"
          label="Company's name"
          value={vendor}
          onChange={setVendor}
          onPick={(data) => {
            const last = data as unknown as LpoData;
            setAddress((v) => v || last.address);
            setContact((v) => v || last.contact_person);
            setPhone((v) => v || last.phone);
          }}
        />
        <Field label="Address" value={address} onChange={setAddress} />
        <Field label="Contact person" value={contact} onChange={setContact} />
        <Field label="Phone" value={phone} onChange={setPhone} type="tel" />
        <PaymentMode mode={mode} onMode={setMode} cheque={cheque} onCheque={setCheque} />
      </div>

      <div className="space-y-2">
        <Label>Items to be supplied</Label>
        {items.map((it, i) => (
          <div
            key={i}
            className="grid grid-cols-4 gap-2 sm:grid-cols-[1fr_5rem_6rem_7rem_8rem_2.5rem]"
          >
            <Input
              className="col-span-4 sm:col-span-1"
              aria-label="Item description"
              placeholder="Item description"
              value={it.description}
              onChange={(e) => setItem(i, { description: e.target.value })}
            />
            <Input
              aria-label="Quantity"
              placeholder="Qty"
              type="number"
              min="0"
              step="any"
              value={it.qty}
              onChange={(e) => setItem(i, { qty: e.target.value })}
            />
            <Input
              aria-label="Unit of measure"
              placeholder="UOM"
              value={it.uom}
              onChange={(e) => setItem(i, { uom: e.target.value })}
            />
            <Input
              aria-label="Unit price"
              placeholder="Unit price"
              type="number"
              min="0"
              step="0.01"
              value={it.unit_price}
              onChange={(e) => setItem(i, { unit_price: e.target.value })}
            />
            <Input
              aria-label="Amount"
              placeholder="Amount"
              type="number"
              min="0"
              step="0.01"
              value={it.amount}
              onChange={(e) => setItem(i, { amount: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Remove item"
              disabled={items.length === 1}
              onClick={() => setItems(items.filter((_, n) => n !== i))}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={() => setItems([...items, blank])}
        >
          <Plus className="h-4 w-4" /> Add item
        </Button>
      </div>

      <Field label="Prepared by" value={prepared} onChange={setPreparedBy} />
      <div className="rounded-lg bg-muted p-3 text-sm">
        <p className="font-semibold">Total ₦{num(total)}</p>
        <p className="text-muted-foreground">{amountInWords(total)}</p>
      </div>
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save and print"}
        </Button>
      </DialogFooter>
    </form>
  );
}
