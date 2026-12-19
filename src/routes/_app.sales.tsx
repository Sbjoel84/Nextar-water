import { createFileRoute } from "@tanstack/react-router";
import { RequireAccess } from "@/components/layout/require-access";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useFactoryId, useFactorySettings } from "@/lib/use-factory";
import { usePermissions, useIsSuperAdmin } from "@/lib/permissions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import {
  Plus,
  Trash2,
  FileDown,
  Printer,
  Eye,
  HandCoins,
  History,
  ShoppingCart,
  Check,
  X,
  Ban,
  Pencil,
  Search,
  Gift,
  Send,
  AlertTriangle,
} from "lucide-react";
import { money, num, fmtDateTime, fmtDate } from "@/lib/format";
import { toast } from "sonner";
import { generateInvoicePdf } from "@/lib/pdf";
import { openSaleInvoice } from "@/lib/sale-invoice";
import { SalesReportPrintDialog } from "@/components/sales/sales-report-print";
import { CreditAccountsTab } from "@/components/sales/credit-accounts-tab";
import {
  CREDIT_PAYMENT_TYPE,
  CUSTOMER_TYPES,
  ConfirmSaleDialog,
  isCreditSale,
  PAY_DIALOG_METHODS,
  PaymentLinesEditor,
  RejectSaleDialog,
  customerTypeLabel,
  type CustomerType,
  type PaymentLine,
  type PaymentMethod,
} from "@/components/sales/confirm-sale";
import { logAudit } from "@/lib/audit";
import { useRealtimeInvalidate } from "@/lib/realtime";
import { salePaymentStatus, salePosition, useCustomerAccount } from "@/lib/customer-account";
import { AccountLedgerTable, AccountStatusBadge } from "@/components/sales/account-ledger";
import { CustomerAccountDialog } from "@/components/sales/customer-account-dialog";
import { requestDelete } from "@/lib/request-delete";
import { RequestDeleteDialog } from "@/components/shared/request-delete-dialog";
import { QuickAddProductDialog, ADD_NEW_ITEM } from "@/components/shared/quick-add-item";
import { matchesSearch, useSearchQuery } from "@/lib/search";
import { fetchAll } from "@/lib/metrics";
import { RefId } from "@/components/shared/ref-id";
import { SalesRevenuePanel } from "@/components/sales/sales-revenue";
import { DateInput } from "@/components/shared/date-input";
import { defaultMinSaleQty, useProductMinSaleQty } from "@/lib/selling-limits";

export const Route = createFileRoute("/_app/sales")({
  head: () => ({ meta: [{ title: "Sales & POS — FMIS" }, { name: "robots", content: "noindex" }] }),
  component: () => (
    <RequireAccess module="sales">
      <SalesPage />
    </RequireAccess>
  ),
});

type Product = {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  unit_price: number;
  current_stock: number;
  category_id: string | null;
};
type Category = { id: string; name: string };
type Customer = {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  customer_type: string;
  // Set on the customer account of a Distribution sales rep.
  sales_rep_id: string | null;
};
// Sales-reps (stored as "marketer") and distributors are picked from their own registered list; the
// "Walk-in" entry and everyone else sit under walk-in customer / other.
const PICK_FROM_LIST: CustomerType[] = ["marketer", "distributor"];
const customerMatchesType = (c: Customer, t: CustomerType) =>
  PICK_FROM_LIST.includes(t)
    ? // Every marketer account, linked to a van (sales_reps) or not — the
      // Marketers/Distributors page lists both, so Sales does too.
      c.customer_type === t
    : !PICK_FROM_LIST.includes(c.customer_type as CustomerType);
type SaleRow = {
  id: string;
  invoice_number: string;
  sale_date: string;
  created_at: string;
  customer_id: string | null;
  customer_name: string | null;
  grand_total: number;
  // Value of the goods at their line prices. For a PR sale grand_total is
  // forced to 0, so this is the only record of what the giveaway was worth.
  subtotal: number;
  amount_paid: number;
  balance: number;
  credit_applied: number;
  payment_method: string;
  is_pr: boolean;
  // Holds the payment type; "Credit (…)" marks a credit sale.
  remarks?: string | null;
  status: string;
  // Always null here — the list query excludes soft-deleted sales.
  deleted_at: string | null;
  created_by: string | null;
  rejected_reason: string | null;
  sales_person: string | null;
  customer_type: CustomerType;
  // Only fetched for search matching — not rendered as a column.
  sales_rep_id?: string | null;
  sale_items?: {
    product_id?: string;
    quantity?: number;
    products: { name: string; unit?: string; current_stock?: number } | null;
  }[];
};

// Products on a waiting store sale that now ask for more than the store holds
// (stock can move between ordering and approval). Van sales draw on the
// rep's van stock instead, so they aren't checked against the store.
function shortStock(s: SaleRow): string[] {
  if (s.status !== "pending_approval" || s.sales_rep_id) return [];
  const need: Record<string, { name: string; qty: number; have: number }> = {};
  for (const it of s.sale_items ?? []) {
    if (!it.product_id || !it.products) continue;
    const row = (need[it.product_id] ??= {
      name: it.products.name,
      qty: 0,
      have: Number(it.products.current_stock ?? 0),
    });
    row.qty += Number(it.quantity ?? 0);
  }
  return Object.values(need)
    .filter((r) => r.qty > r.have)
    .map((r) => `${r.name}: ordered ${num(r.qty)}, store has ${num(r.have)}`);
}
// What the customer bought, one line per product.
function boughtProducts(s: SaleRow) {
  const lines: Record<string, { name: string; unit: string; qty: number }> = {};
  for (const it of s.sale_items ?? []) {
    const line = (lines[it.product_id ?? ""] ??= {
      name: it.products?.name ?? "Unknown product",
      unit: it.products?.unit ?? "",
      qty: 0,
    });
    line.qty += Number(it.quantity ?? 0);
  }
  return Object.entries(lines);
}
type CartItem = {
  product_id: string;
  name: string;
  unit: string;
  quantity: number;
  unit_price: number;
  stock: number;
};
// Full detail needed to re-open a still-pending sale in PosDialog for
// editing — a superset of SaleRow's list-view fields.
type EditingSaleData = {
  id: string;
  invoice_number: string;
  sale_date: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_address: string | null;
  discount: number;
  vat: number;
  is_pr: boolean;
  sales_person: string | null;
  sales_rep_id: string | null;
  customer_type: CustomerType;
  remarks: string | null;
  pending_payments: { amount: number; method: PaymentMethod }[] | null;
  amount_paid: number;
  payment_method: PaymentMethod;
  items: { product_id: string; quantity: number; unit_price: number }[];
  // Set when re-opening a rejected sale, so the form shows what to fix.
  rejected_reason: string | null;
};

const saleStatusBadge = (s: string): "default" | "secondary" | "outline" | "destructive" =>
  s === "posted" ? "secondary" : s === "rejected" || s === "cancelled" ? "destructive" : "outline";

function SalesPage() {
  const { data: factoryId } = useFactoryId();
  const settings = useFactorySettings(factoryId);
  const qc = useQueryClient();
  // Other users' approvals, payments and advances move a customer's account —
  // keep every open account view current without a manual refresh.
  useRealtimeInvalidate(
    ["customer_account_transactions", "sales", "payments_received"],
    [
      ["sales-list"],
      ["customer-account"],
      ["customer-sales-full"],
      ["customer-payments-full"],
      ["sales-revenue"],
      ["store-stock-awaiting-confirmation"],
    ],
  );
  const { canWrite, canApprove, canReject, canCancel, canDelete, canEdit, canPrint } =
    usePermissions();
  const write = canWrite("sales");
  const [reportOpen, setReportOpen] = useState(false);
  const [tab, setTab] = useState("sales");
  const approve = canApprove("sales");
  const reject = canReject("sales");
  const cancel = canCancel("sales");
  const canRequestDelete = canDelete("sales");
  // Editing only makes sense while nothing has taken effect yet — see
  // edit_sale()'s own guard. The next approve_sale() call reviews whatever
  // the sale looks like at that point, which is the "approval" an edit is
  // subject to; there's no separate edit-approval step.
  const canEditSale = canEdit("sales");
  // record_payment() needs payments or debts write, not sales.
  const canReceivePayment = canWrite("payments") || canWrite("debts");
  // Mirrors approve_sale()/reject_sale()'s own self-approval exception --
  // an admin (super_admin) can approve/reject a sale even if they're the
  // one who recorded it; every other approver role still can't.
  const isSuperAdmin = useIsSuperAdmin().data ?? false;
  const [posOpen, setPosOpen] = useState(false);
  const [presetCustomerId, setPresetCustomerId] = useState<string | undefined>(undefined);
  const [payTarget, setPayTarget] = useState<SaleRow | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{ id: string; name: string } | null>(null);
  const [approveTarget, setApproveTarget] = useState<SaleRow | null>(null);
  const [rejectTarget, setRejectTarget] = useState<SaleRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<SaleRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SaleRow | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editingSale, setEditingSale] = useState<EditingSaleData | null>(null);
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);

  const currentUser = useQuery({
    queryKey: ["current-user-id"],
    queryFn: async () => (await supabase.auth.getUser()).data.user?.id ?? null,
    staleTime: Infinity,
  });

  const sales = useQuery({
    queryKey: ["sales-list", factoryId],
    enabled: !!factoryId,
    // Every sale, not the latest 200, so search can find older invoices.
    queryFn: () =>
      fetchAll<SaleRow>(
        (a, b) =>
          supabase
            .from("sales")
            .select(
              "id,invoice_number,sale_date,customer_id,customer_name,grand_total,subtotal,amount_paid,balance,credit_applied,payment_method,created_at,is_pr,remarks,status,deleted_at,created_by,rejected_reason,sales_person,customer_type,sales_rep_id,sale_items(product_id,quantity,products(name,unit,current_stock))",
            )
            .eq("factory_id", factoryId!)
            // Approved deletions are soft-deleted; they live in the Recycle Bin.
            .is("deleted_at", null)
            .order("created_at", { ascending: false })
            .order("id")
            .range(a, b) as any,
      ),
  });
  const [q, setQ] = useSearchQuery();

  // Period the summary cards and the sales table cover. sale_date is a plain
  // YYYY-MM-DD string, so month/year are prefix matches.
  const [period, setPeriod] = useState<"today" | "month" | "year" | "day" | "all">("today");
  const [summaryDay, setSummaryDay] = useState(() => new Date().toLocaleDateString("en-CA"));
  const today = new Date().toLocaleDateString("en-CA");
  const inPeriod = (saleDate: string) => {
    switch (period) {
      case "today":
        return saleDate === today;
      case "month":
        return saleDate.startsWith(today.slice(0, 7));
      case "year":
        return saleDate.startsWith(today.slice(0, 4));
      case "day":
        return saleDate === summaryDay;
      default:
        return true;
    }
  };
  const periodLabel = {
    today: "Today",
    month: "This month",
    year: "This year",
    day: summaryDay,
    all: "All time",
  }[period];
  // A search looks across every sale (so an old invoice/ID can still be
  // found); otherwise the table shows only the selected period.
  const filteredSales = (sales.data ?? []).filter((s) =>
    q.trim() ? matchesSearch(q, s) : inPeriod(s.sale_date),
  );

  // Period figures: revenue and PR (complimentary) giveaways are kept
  // apart, so what went out free is visible without inflating revenue. Same
  // rule as postedSalesRows(): only approved (posted), non-deleted sales count.
  const daySummary = useMemo(() => {
    const out = {
      revenue: 0,
      salesCount: 0,
      pendingValue: 0,
      pendingCount: 0,
      prValue: 0,
      prCount: 0,
      prPendingValue: 0,
    };
    for (const s of sales.data ?? []) {
      if (s.deleted_at || !inPeriod(s.sale_date)) continue;
      if (s.is_pr) {
        if (s.status === "posted") {
          out.prValue += Number(s.subtotal ?? 0);
          out.prCount += 1;
        } else if (s.status === "pending_approval") {
          out.prPendingValue += Number(s.subtotal ?? 0);
        }
      } else if (s.status === "posted") {
        out.revenue += Number(s.grand_total ?? 0);
        out.salesCount += 1;
      } else if (s.status === "pending_approval") {
        out.pendingValue += Number(s.grand_total ?? 0);
        out.pendingCount += 1;
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sales.data, summaryDay, period, today]);

  const openInvoice = (saleId: string, action: "download" | "print") =>
    openSaleInvoice(saleId, settings.data, action);

  // Loads the full detail (including line items) a still-pending sale needs
  // to reopen in PosDialog for editing — the list row above only carries the
  // summary fields.
  const openEditSale = async (saleId: string) => {
    setLoadingEditId(saleId);
    const { data, error } = await supabase
      .from("sales")
      .select(
        "id,invoice_number,sale_date,customer_id,customer_name,customer_phone,customer_address,discount,vat,is_pr,sales_person,sales_rep_id,customer_type,remarks,pending_payments,amount_paid,payment_method,status,rejected_reason,sale_items(product_id,quantity,unit_price)",
      )
      .eq("id", saleId)
      .single();
    setLoadingEditId(null);
    if (error) {
      toast.error(error.message);
      return;
    }
    const s = data as any;
    setEditingSale({
      id: s.id,
      invoice_number: s.invoice_number,
      sale_date: s.sale_date,
      customer_id: s.customer_id,
      customer_name: s.customer_name,
      customer_phone: s.customer_phone,
      customer_address: s.customer_address,
      discount: Number(s.discount),
      vat: Number(s.vat),
      is_pr: s.is_pr,
      sales_person: s.sales_person,
      sales_rep_id: s.sales_rep_id,
      customer_type: s.customer_type ?? "walk_in",
      remarks: s.remarks,
      pending_payments: s.pending_payments,
      amount_paid: Number(s.amount_paid),
      payment_method: s.payment_method,
      items: (s.sale_items ?? []).map((it: any) => ({
        product_id: it.product_id,
        quantity: Number(it.quantity),
        unit_price: Number(it.unit_price),
      })),
      rejected_reason: s.status === "rejected" ? (s.rejected_reason ?? "") : null,
    });
    setEditOpen(true);
  };

  const pay = useMutation({
    mutationFn: async (input: {
      sale: SaleRow;
      payments: { amount: number; method: PaymentMethod }[];
      remarks: string;
    }) => {
      const { data, error } = await supabase.rpc("record_payment", {
        payload: {
          factory_id: factoryId,
          customer_id: input.sale.customer_id,
          sale_id: input.sale.id,
          payments: input.payments,
          remarks: input.remarks,
        } as any,
      });
      if (error) throw error;
      return { res: data as any, input };
    },
    onSuccess: ({ res }) => {
      const lines: { receipt_number: string; amount: number; payment_method: string }[] =
        res.payments;
      toast.success(
        lines.length > 1
          ? `${lines.length} receipts recorded`
          : `Receipt ${lines[0].receipt_number}`,
      );
      qc.invalidateQueries({ queryKey: ["sales-list"] });
      qc.invalidateQueries({ queryKey: ["customer-account"] });
      qc.invalidateQueries({ queryKey: ["customer-sales-full"] });
      qc.invalidateQueries({ queryKey: ["customer-payments-full"] });
      qc.invalidateQueries({ queryKey: ["customers"] });
      setPayTarget(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rejectSale = useMutation({
    mutationFn: async (input: { sale: SaleRow; reason: string }) => {
      const { error } = await supabase.rpc("reject_sale", {
        p_id: input.sale.id,
        p_reason: input.reason,
      });
      if (error) throw error;
      return input;
    },
    onSuccess: ({ sale }) => {
      toast.success(`Sale ${sale.invoice_number} rejected`);
      logAudit({ action: "reject", entity: "sales", entityId: sale.id, factoryId });
      qc.invalidateQueries({ queryKey: ["sales-list"] });
      qc.invalidateQueries({ queryKey: ["customer-account"] });
      qc.invalidateQueries({ queryKey: ["customer-sales-full"] });
      qc.invalidateQueries({ queryKey: ["customer-payments-full"] });
      setRejectTarget(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancelSale = useMutation({
    mutationFn: async (sale: SaleRow) => {
      const { error } = await supabase.rpc("cancel_sale", { p_id: sale.id });
      if (error) throw error;
      return sale;
    },
    onSuccess: (sale) => {
      toast.success(`Sale ${sale.invoice_number} cancelled`);
      logAudit({ action: "cancel", entity: "sales", entityId: sale.id, factoryId });
      qc.invalidateQueries({ queryKey: ["sales-list"] });
      qc.invalidateQueries({ queryKey: ["customer-account"] });
      qc.invalidateQueries({ queryKey: ["customer-sales-full"] });
      qc.invalidateQueries({ queryKey: ["customer-payments-full"] });
      setCancelTarget(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteSale = useMutation({
    mutationFn: async ({ sale, reason }: { sale: SaleRow; reason: string }) => {
      await requestDelete("sales", sale.id, reason);
    },
    onSuccess: () => {
      toast.success("Deletion requested — pending admin approval");
      setDeleteTarget(null);
      qc.invalidateQueries({ queryKey: ["sales-list"] });
      qc.invalidateQueries({ queryKey: ["customer-account"] });
      qc.invalidateQueries({ queryKey: ["customer-sales-full"] });
      qc.invalidateQueries({ queryKey: ["customer-payments-full"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Sales & POS</h1>
          <p className="text-sm text-muted-foreground">
            Sales persons capture orders from walk-in customers, marketers, distributors and others,
            then post them to the accountant. On the Finance page the accountant sets the payment,
            discount / commission and VAT, confirms the order and prints the receipt — only then
            does it decrement stock and count toward the customer's balance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canPrint("sales") && (
            <>
              <Button variant="outline" className="gap-2" onClick={() => setReportOpen(true)}>
                <Printer className="h-4 w-4" /> Print report
              </Button>
              <SalesReportPrintDialog
                open={reportOpen}
                factoryId={factoryId}
                onClose={() => setReportOpen(false)}
              />
            </>
          )}
          {write && (
            <Dialog
              open={posOpen}
              onOpenChange={(v) => {
                setPosOpen(v);
                if (!v) setPresetCustomerId(undefined);
              }}
            >
              <DialogTrigger asChild>
                <Button className="gap-2" onClick={() => setPresetCustomerId(undefined)}>
                  <Plus className="h-4 w-4" /> Sales & POS
                </Button>
              </DialogTrigger>
              {posOpen && factoryId && (
                <PosDialog
                  factoryId={factoryId}
                  presetCustomerId={presetCustomerId}
                  onDone={() => {
                    setPosOpen(false);
                    setPresetCustomerId(undefined);
                    qc.invalidateQueries({ queryKey: ["sales-list"] });
                    qc.invalidateQueries({ queryKey: ["credit-accounts"] });
                    qc.invalidateQueries({ queryKey: ["customer-account"] });
                    qc.invalidateQueries({ queryKey: ["customer-sales-full"] });
                    qc.invalidateQueries({ queryKey: ["customer-payments-full"] });
                    // A sale decrements products.current_stock — make sure the
                    // Finished Goods / Store page picks that up even if it's
                    // already mounted elsewhere, instead of relying only on
                    // realtime or a fresh navigation.
                    qc.invalidateQueries({ queryKey: ["finished-goods"] });
                    qc.invalidateQueries({ queryKey: ["store-stock-awaiting-confirmation"] });
                    qc.invalidateQueries({ queryKey: ["products-active"] });
                    qc.invalidateQueries({ queryKey: ["products-for-production"] });
                  }}
                />
              )}
            </Dialog>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">Summary · {periodLabel}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={period} onValueChange={(v) => setPeriod(v as typeof period)}>
              <SelectTrigger className="h-9 w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="today">Today</SelectItem>
                <SelectItem value="month">This month</SelectItem>
                <SelectItem value="year">This year</SelectItem>
                <SelectItem value="day">Pick a day…</SelectItem>
                <SelectItem value="all">All time</SelectItem>
              </SelectContent>
            </Select>
            {period === "day" && (
              <DateInput
                className="h-9 w-auto"
                value={summaryDay}
                onChange={(e) => e.target.value && setSummaryDay(e.target.value)}
              />
            )}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Card className="rounded-2xl">
            <CardContent className="flex items-center justify-between p-5">
              <div>
                <div className="text-xs uppercase tracking-wider text-muted-foreground">
                  Sales Revenue
                </div>
                <div className="mt-2 text-2xl font-semibold">{money(daySummary.revenue)}</div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {daySummary.salesCount} approved sale{daySummary.salesCount === 1 ? "" : "s"} ·
                  excludes PR
                  {daySummary.pendingCount > 0 &&
                    ` · ${money(daySummary.pendingValue)} awaiting confirmation (${daySummary.pendingCount})`}
                </div>
              </div>
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-primary/10 text-primary">
                <ShoppingCart className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>
          <Card className="rounded-2xl border-warning/40">
            <CardContent className="flex items-center justify-between p-5">
              <div>
                <div className="text-xs uppercase tracking-wider text-muted-foreground">
                  PR Value Given Out
                </div>
                <div className="mt-2 text-2xl font-semibold text-warning">
                  {money(daySummary.prValue)}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {daySummary.prCount} approved PR{daySummary.prCount === 1 ? "" : "s"} · not
                  counted in revenue
                  {daySummary.prPendingValue > 0 &&
                    ` · ${money(daySummary.prPendingValue)} awaiting approval`}
                </div>
              </div>
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-warning/15 text-warning">
                <Gift className="h-5 w-5" />
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {factoryId && <SalesRevenuePanel factoryId={factoryId} />}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="sales">Sales</TabsTrigger>
          <TabsTrigger value="accounts">Credit Accounts</TabsTrigger>
        </TabsList>
        <TabsContent value="sales">
          <Card className="rounded-2xl">
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <CardTitle>
                Sales · {q.trim() ? "Search results" : periodLabel}
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  ({filteredSales.length})
                </span>
              </CardTitle>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search invoice, customer, product, #ID…"
                  className="pl-8 h-9 w-64"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>ID</TableHead>
                    <TableHead>Invoice</TableHead>
                    <TableHead>Date &amp; Time</TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead>Products &amp; Qty</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="text-right">Paid</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                    <TableHead>Payment Status</TableHead>
                    <TableHead>Approval</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredSales.map((s) => {
                    const status = salePaymentStatus(s);
                    const isSelf = s.created_by === currentUser.data && !isSuperAdmin;
                    // Every transaction gets a delete button for anyone holding
                    // sales:delete — admin or not, any status. It only requests
                    // the deletion (with a required reason); nothing is actually
                    // removed until an admin approves it (request_delete /
                    // approve_delete), and approve_delete() already knows how to
                    // reverse a posted sale's stock/debt/customer effects, so
                    // there's no status this could leave in a bad state.
                    const canDeleteRow = canRequestDelete;
                    return (
                      <TableRow key={s.id}>
                        <TableCell>
                          <RefId id={s.id} />
                        </TableCell>
                        <TableCell className="font-mono text-xs">{s.invoice_number}</TableCell>
                        <TableCell className="whitespace-nowrap">
                          {fmtDateTime(s.created_at)}
                          {/* sale_date is a business/backdating field, separate
                          from when the record was actually entered — flag it
                          only when it doesn't match, instead of always
                          showing two dates for the common case. */}
                          {s.sale_date !== new Date(s.created_at).toLocaleDateString("en-CA") && (
                            <div className="text-xs text-muted-foreground">
                              Recorded for {fmtDate(s.sale_date)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          {s.customer_id ? (
                            <button
                              type="button"
                              className="text-left font-medium text-primary hover:underline"
                              title="View this customer's products & transactions"
                              onClick={() =>
                                setHistoryTarget({
                                  id: s.customer_id!,
                                  name: s.customer_name ?? "Customer",
                                })
                              }
                            >
                              {s.customer_name ?? "Customer"}
                            </button>
                          ) : (
                            (s.customer_name ?? "Walk-in")
                          )}
                          <div className="text-xs text-muted-foreground">
                            {customerTypeLabel(s.customer_type)}
                            {isCreditSale(s.remarks) && (
                              <Badge variant="outline" className="ml-1.5 px-1.5 py-0 text-[10px]">
                                Credit
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="min-w-[160px] text-sm">
                          {boughtProducts(s).map(([id, p]) => (
                            <div key={id}>
                              {p.name}{" "}
                              <span className="whitespace-nowrap font-medium">
                                × {num(p.qty)} {p.unit}
                              </span>
                            </div>
                          ))}
                        </TableCell>
                        <TableCell className="text-right">
                          {money(Number(s.grand_total))}
                          {s.is_pr && (
                            <div
                              className="text-xs text-warning"
                              title="Value of products given out — not counted in revenue"
                            >
                              PR value {money(Number(s.subtotal ?? 0))}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right">{money(Number(s.amount_paid))}</TableCell>
                        <TableCell className="text-right">
                          <span
                            className={Number(s.balance) > 0 ? "text-destructive font-medium" : ""}
                          >
                            {money(Number(s.balance))}
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={status.variant}
                            className={s.is_pr ? "text-warning" : "capitalize"}
                          >
                            {status.label}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={saleStatusBadge(s.status)} className="capitalize">
                            {s.status.replace(/_/g, " ")}
                          </Badge>
                          {shortStock(s).length > 0 && (
                            <Badge
                              variant="destructive"
                              className="mt-1 gap-1 whitespace-nowrap"
                              title={shortStock(s).join("; ")}
                            >
                              <AlertTriangle className="h-3 w-3" /> More than in store
                            </Badge>
                          )}
                          {s.status === "rejected" && s.rejected_reason && (
                            <div
                              className="mt-1 max-w-[160px] truncate text-xs text-muted-foreground"
                              title={s.rejected_reason}
                            >
                              {s.rejected_reason}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            {s.status === "pending_approval" && approve && !isSelf && (
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Confirm payment & print receipt"
                                onClick={() => setApproveTarget(s)}
                              >
                                <Check className="h-4 w-4 text-success" />
                              </Button>
                            )}
                            {s.status === "pending_approval" && reject && !isSelf && (
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Reject"
                                onClick={() => setRejectTarget(s)}
                              >
                                <X className="h-4 w-4 text-destructive" />
                              </Button>
                            )}
                            {s.status === "pending_approval" && cancel && (
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Cancel"
                                onClick={() => setCancelTarget(s)}
                              >
                                <Ban className="h-4 w-4 text-muted-foreground" />
                              </Button>
                            )}
                            {canReceivePayment &&
                              s.status === "posted" &&
                              Number(s.balance) > 0 && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="gap-1"
                                  onClick={() => setPayTarget(s)}
                                >
                                  <HandCoins className="h-4 w-4" /> Receive
                                </Button>
                              )}
                            {write && s.customer_id && (
                              <Button
                                variant="ghost"
                                size="icon"
                                title={`Add products to ${s.customer_name ?? "this customer"}'s account`}
                                onClick={() => {
                                  setPresetCustomerId(s.customer_id!);
                                  setPosOpen(true);
                                }}
                              >
                                <ShoppingCart className="h-4 w-4" />
                              </Button>
                            )}
                            {s.customer_id && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="gap-1"
                                onClick={() =>
                                  setHistoryTarget({
                                    id: s.customer_id!,
                                    name: s.customer_name ?? "Customer",
                                  })
                                }
                              >
                                <History className="h-4 w-4" /> History
                              </Button>
                            )}
                            {/* Before confirmation this is the slip the customer
                            takes to the cashier; afterwards, the receipt. */}
                            {(s.status === "posted" || s.status === "pending_approval") && (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="gap-1"
                                  onClick={() => openInvoice(s.id, "print")}
                                >
                                  <Printer className="h-4 w-4" /> Print
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="gap-1"
                                  onClick={() => openInvoice(s.id, "download")}
                                >
                                  <FileDown className="h-4 w-4" /> PDF
                                </Button>
                              </>
                            )}
                            {s.status === "pending_approval" && canEditSale && (
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Edit"
                                disabled={loadingEditId === s.id}
                                onClick={() => openEditSale(s.id)}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                            )}
                            {/* A rejected sale goes back to whoever recorded it:
                            fix it and re-post on the same invoice (edit_sale()). */}
                            {s.status === "rejected" &&
                              canEditSale &&
                              (s.created_by === currentUser.data || isSuperAdmin) && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="gap-1"
                                  title="Fix what was asked and post it again"
                                  disabled={loadingEditId === s.id}
                                  onClick={() => openEditSale(s.id)}
                                >
                                  <Pencil className="h-4 w-4" /> Fix & Re-post
                                </Button>
                              )}
                            {canDeleteRow && (
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Request deletion"
                                onClick={() => setDeleteTarget(s)}
                              >
                                <Trash2 className="h-4 w-4 text-destructive" />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {filteredSales.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={11} className="text-center text-muted-foreground py-8">
                        {q.trim() ? "No sales match your search." : "No sales yet."}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="accounts">
          {factoryId && (
            <CreditAccountsTab
              factoryId={factoryId}
              onSupply={(customerId) => {
                setPresetCustomerId(customerId);
                setPosOpen(true);
              }}
              onAccount={setHistoryTarget}
            />
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={!!payTarget} onOpenChange={(v) => !v && setPayTarget(null)}>
        {payTarget && (
          <PayDialog
            sale={payTarget}
            saving={pay.isPending}
            onSubmit={(payments, remarks) => pay.mutate({ sale: payTarget, payments, remarks })}
          />
        )}
      </Dialog>

      <Dialog open={!!historyTarget} onOpenChange={(v) => !v && setHistoryTarget(null)}>
        {historyTarget && (
          <CustomerAccountDialog customerId={historyTarget.id} customerName={historyTarget.name} />
        )}
      </Dialog>

      <Dialog open={!!approveTarget} onOpenChange={(v) => !v && setApproveTarget(null)}>
        {approveTarget && factoryId && (
          <ConfirmSaleDialog
            sale={approveTarget}
            factoryId={factoryId}
            onDone={() => setApproveTarget(null)}
          />
        )}
      </Dialog>
      <Dialog open={!!rejectTarget} onOpenChange={(v) => !v && setRejectTarget(null)}>
        {rejectTarget && (
          <RejectSaleDialog
            sale={rejectTarget}
            saving={rejectSale.isPending}
            onSubmit={(reason) => rejectSale.mutate({ sale: rejectTarget, reason })}
          />
        )}
      </Dialog>
      <Dialog open={!!cancelTarget} onOpenChange={(v) => !v && setCancelTarget(null)}>
        {cancelTarget && (
          <CancelSaleDialog
            sale={cancelTarget}
            saving={cancelSale.isPending}
            onConfirm={() => cancelSale.mutate(cancelTarget)}
          />
        )}
      </Dialog>

      <RequestDeleteDialog
        open={!!deleteTarget}
        onOpenChange={(v) => !v && setDeleteTarget(null)}
        isPending={deleteSale.isPending}
        title={
          deleteTarget
            ? `Request deletion — ${deleteTarget.invoice_number}${
                deleteTarget.status === "posted"
                  ? " (posted — approval reverses its stock and restores any advance it used; the reversal is recorded on the customer account)"
                  : ""
              }`
            : "Request deletion"
        }
        onConfirm={(reason) => deleteTarget && deleteSale.mutate({ sale: deleteTarget, reason })}
      />

      <Dialog
        open={editOpen}
        onOpenChange={(v) => {
          setEditOpen(v);
          if (!v) setEditingSale(null);
        }}
      >
        {editOpen && editingSale && factoryId && (
          <PosDialog
            factoryId={factoryId}
            editingSale={editingSale}
            onDone={() => {
              setEditOpen(false);
              setEditingSale(null);
              qc.invalidateQueries({ queryKey: ["sales-list"] });
              qc.invalidateQueries({ queryKey: ["customer-account"] });
              qc.invalidateQueries({ queryKey: ["customer-sales-full"] });
              qc.invalidateQueries({ queryKey: ["customer-payments-full"] });
            }}
          />
        )}
      </Dialog>
    </div>
  );
}

function PayDialog({
  sale,
  onSubmit,
  saving,
}: {
  sale: SaleRow;
  onSubmit: (payments: PaymentLine[], remarks: string) => void;
  saving: boolean;
}) {
  const [payments, setPayments] = useState<PaymentLine[]>([
    { amount: Number(sale.balance), method: "cash" },
  ]);
  const [remarks, setRemarks] = useState("");
  const total = payments.reduce((s, p) => s + (p.amount || 0), 0);
  const balance = Number(sale.balance);
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Receive Payment</DialogTitle>
      </DialogHeader>
      <div className="space-y-3">
        <div className="rounded-md bg-muted/30 p-3 text-sm">
          <div className="flex justify-between">
            <span>Customer</span>
            <span>{sale.customer_name ?? "Walk-in"}</span>
          </div>
          <div className="flex justify-between">
            <span>Invoice</span>
            <span className="font-mono">{sale.invoice_number}</span>
          </div>
          <div className="flex justify-between">
            <span>Outstanding</span>
            <span className="font-medium">{money(balance)}</span>
          </div>
        </div>
        <div>
          <Label>Payment{payments.length > 1 ? "s" : ""}</Label>
          <PaymentLinesEditor
            payments={payments}
            onChange={setPayments}
            methods={PAY_DIALOG_METHODS}
          />
        </div>
        <div className="flex justify-between text-sm font-medium">
          <span>Total</span>
          <span className={total > balance ? "text-destructive" : ""}>{money(total)}</span>
        </div>
        <div>
          <Label>Remarks</Label>
          <Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <Button
          disabled={saving || total <= 0 || total > balance}
          onClick={() =>
            onSubmit(
              payments.filter((p) => p.amount > 0),
              remarks,
            )
          }
        >
          {saving ? "Saving…" : "Record & Print Receipt"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function CancelSaleDialog({
  sale,
  onConfirm,
  saving,
}: {
  sale: SaleRow;
  onConfirm: () => void;
  saving: boolean;
}) {
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Cancel Sale</DialogTitle>
      </DialogHeader>
      <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">
          {sale.invoice_number} · {sale.customer_name ?? "Walk-in"} ·{" "}
          {money(Number(sale.grand_total))}
        </p>
        <p className="text-sm text-muted-foreground">
          Nothing has posted to stock or the customer's account yet, so this simply withdraws the
          pending sale.
        </p>
      </div>
      <DialogFooter>
        <Button variant="destructive" disabled={saving} onClick={onConfirm}>
          {saving ? "Cancelling…" : "Cancel Sale"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

// Shown inline once an existing (non-Walk-in) customer is picked in the New
// Sale form: the customer's real account position from the ledger — advance,
// debt, status, recent activity — so nothing has to be looked up separately.
function CustomerAccountPanel({
  customerId,
  customerName,
}: {
  customerId: string;
  customerName: string;
}) {
  const account = useCustomerAccount(customerId);
  const [historyOpen, setHistoryOpen] = useState(false);

  if (!customerId || customerId === "walkin") return null;
  if (account.isLoading || !account.data) {
    return <p className="text-xs text-muted-foreground">Loading customer account…</p>;
  }

  const { summary, ledger, pendingSales } = account.data;
  const hasHistory = ledger.length > 0 || pendingSales.length > 0;
  const hadAdvance = summary.total_advance_paid > 0 || summary.opening_credit > 0;

  return (
    <div className="space-y-2 rounded-lg border bg-muted/20 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Customer account
        </span>
        <AccountStatusBadge status={summary.account_status} />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <span className="block text-xs text-muted-foreground">Available Advance</span>
          <span
            className={`text-base font-semibold ${summary.available_advance > 0 ? "text-success" : ""}`}
          >
            {money(summary.available_advance)}
          </span>
        </div>
        <div>
          <span className="block text-xs text-muted-foreground">Outstanding Debt</span>
          <span
            className={`text-base font-semibold ${summary.outstanding_debt > 0 ? "text-destructive" : ""}`}
          >
            {money(summary.outstanding_debt)}
          </span>
        </div>
      </div>

      {summary.outstanding_debt > 0 && (
        <p className="rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive">
          {customerName} still owes {money(summary.outstanding_debt)} from earlier sales. This sale
          does not clear it.
        </p>
      )}
      {summary.available_advance === 0 && hadAdvance && summary.outstanding_debt === 0 && (
        <p className="rounded-md bg-warning/15 px-2 py-1 text-xs text-warning">
          Advance exhausted — this customer has no advance left to draw on.
        </p>
      )}
      {pendingSales.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {pendingSales.length} earlier sale{pendingSales.length === 1 ? " is" : "s are"} still
          awaiting approval and not counted above.
        </p>
      )}

      {hasHistory ? (
        <AccountLedgerTable ledger={ledger} pendingSales={pendingSales} compact limit={5} />
      ) : (
        <p className="text-xs text-muted-foreground">No prior transactions with this customer.</p>
      )}

      <div className="flex justify-end">
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0"
          onClick={() => setHistoryOpen(true)}
        >
          View Account History
        </Button>
      </div>
      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        {historyOpen && (
          <CustomerAccountDialog customerId={customerId} customerName={customerName} />
        )}
      </Dialog>
    </div>
  );
}

// Exported so the Store (Finished Goods) page can offer the exact same
// checkout flow -- same create_sale RPC, same stock/customer/debt effects --
// rather than a second, divergent way to record a sale.
export function PosDialog({
  factoryId,
  onDone,
  presetCustomerId,
  editingSale,
}: {
  factoryId: string;
  onDone: () => void;
  // Set from the Sales table's per-row "add products to account" icon, so
  // the customer is already selected instead of defaulting to Walk-in.
  presetCustomerId?: string;
  // Set from the Sales table's per-row Edit icon (pending sales only) — the
  // whole form pre-fills from this and submits to edit_sale() instead of
  // create_sale().
  editingSale?: EditingSaleData;
}) {
  const settings = useFactorySettings(factoryId);
  const products = useQuery({
    queryKey: ["products-active", factoryId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select("id,name,sku,unit,unit_price,current_stock,category_id")
        .eq("factory_id", factoryId)
        .eq("active", true)
        // Don't require a category: uncategorized finished products still sell.
        // Semi-finished items are kept out by being inactive instead.
        .order("name");
      if (error) throw error;
      return (data ?? []) as Product[];
    },
  });
  const categories = useQuery({
    queryKey: ["product-categories", factoryId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("product_categories")
        .select("id,name")
        .eq("factory_id", factoryId)
        .order("name");
      if (error) throw error;
      return (data ?? []) as Category[];
    },
  });
  const customers = useQuery({
    queryKey: ["pos-customers", factoryId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customers")
        .select("id,name,phone,address,customer_type,sales_rep_id")
        .eq("factory_id", factoryId)
        .is("deleted_at", null)
        .order("name");
      if (error) throw error;
      return (data ?? []) as Customer[];
    },
  });

  const [cart, setCart] = useState<CartItem[]>([]);
  const [saleDate, setSaleDate] = useState<string>(
    () => editingSale?.sale_date ?? new Date().toLocaleDateString("en-CA"),
  );
  const [customerId, setCustomerId] = useState<string>(
    editingSale?.customer_id ?? presetCustomerId ?? "walkin",
  );
  const [customerName, setCustomerName] = useState(editingSale?.customer_name ?? "");
  const [customerPhone, setCustomerPhone] = useState(editingSale?.customer_phone ?? "");
  const [customerAddress, setCustomerAddress] = useState(editingSale?.customer_address ?? "");

  // customers-brief loads async, so the preset id above may resolve before
  // its name/phone/address are known — fill those in as soon as the list
  // (or a still-loading customer within it) is available.
  useEffect(() => {
    if (!presetCustomerId) return;
    const c = customers.data?.find((x) => x.id === presetCustomerId);
    if (c) {
      setCustomerName(c.name);
      setCustomerPhone(c.phone ?? "");
      setCustomerAddress(c.address ?? "");
      if (CUSTOMER_TYPES.some((t) => t.value === c.customer_type)) {
        setCustomerType(c.customer_type as CustomerType);
      }
    }
  }, [presetCustomerId, customers.data]);
  const [isPr, setIsPr] = useState(editingSale?.is_pr ?? false);
  // Sold on credit: the accountant's confirmation opens with "Credit" as the
  // payment type and nothing paid; the balance goes on the customer's account.
  const [isCredit, setIsCredit] = useState(isCreditSale(editingSale?.remarks));
  // Smallest quantity of a product one sale may carry: set per product on
  // Product Settings → Selling Limits (default 20 sachet water, 5 the rest).
  // PR has no minimum. The sale_items_min_quantity trigger enforces the same.
  const sellingLimits = useProductMinSaleQty(factoryId);
  const minFor = (id: string, name: string) =>
    isPr ? 1 : (sellingLimits.data?.[id] ?? defaultMinSaleQty(name));
  const isRejected = editingSale?.rejected_reason != null;
  const [salesPerson, setSalesPerson] = useState(editingSale?.sales_person ?? "");
  const [customerType, setCustomerType] = useState<CustomerType>(
    editingSale?.customer_type ?? "walk_in",
  );
  const pickFromList = PICK_FROM_LIST.includes(customerType);
  // Only the customers of the chosen kind — plus the one already selected
  // (an older sale being edited may predate customer types).
  const customerOptions = (customers.data ?? []).filter(
    (c) => customerMatchesType(c, customerType) || c.id === customerId,
  );
  // Switching "Order from" drops a selected customer of the wrong kind.
  const changeCustomerType = (t: CustomerType) => {
    setCustomerType(t);
    // A sale TO a sales-rep comes out of the store, never off a van.
    if (t === "marketer" && salesRepId !== "none") {
      setSalesRepId("none");
      if (cart.length > 0) {
        setCart([]);
        toast.info("Cart cleared — stock source changed");
      }
    }
    const current = customers.data?.find((c) => c.id === customerId);
    if (current && customerMatchesType(current, t)) return;
    setCustomerId(PICK_FROM_LIST.includes(t) ? "" : "walkin");
    setCustomerName("");
    setCustomerPhone("");
    setCustomerAddress("");
  };
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [pickerId, setPickerId] = useState<string>("");
  const [salesRepId, setSalesRepId] = useState<string>(editingSale?.sales_rep_id ?? "none");

  const currentUserName = useQuery({
    queryKey: ["current-user-full-name"],
    queryFn: async () => {
      const { data: userData } = await supabase.auth.getUser();
      if (!userData.user) return null;
      const { data } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", userData.user.id)
        .maybeSingle();
      return data?.full_name || userData.user.email || null;
    },
    staleTime: Infinity,
  });
  useEffect(() => {
    if (!salesPerson && currentUserName.data) setSalesPerson(currentUserName.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUserName.data]);

  const reps = useQuery({
    queryKey: ["sales-reps-active", factoryId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales_reps")
        .select("id,full_name")
        .eq("factory_id", factoryId)
        .eq("status", "active")
        .order("full_name");
      if (error) throw error;
      return (data ?? []) as { id: string; full_name: string }[];
    },
  });
  const repStock = useQuery({
    queryKey: ["sales-rep-stock", salesRepId],
    enabled: salesRepId !== "none",
    queryFn: async () => {
      const { data, error } = await supabase
        .from("rep_stock")
        .select("product_id,quantity")
        .eq("sales_rep_id", salesRepId);
      if (error) throw error;
      return (data ?? []) as { product_id: string; quantity: number }[];
    },
  });
  // Store stock held by orders posted before stock started leaving at posting
  // (20261116120000); newer orders are already off current_stock. create_sale()
  // checks against the same figure.
  const awaiting = useQuery({
    queryKey: ["store-stock-awaiting-confirmation", factoryId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("store_stock_awaiting_confirmation", {
        p_factory_id: factoryId,
      });
      // Optional until 20261026090000_store_stock_awaiting_confirmation.sql is applied.
      if (error) return {} as Record<string, number>;
      return Object.fromEntries((data ?? []).map((r) => [r.product_id, Number(r.quantity)]));
    },
  });
  const repMode = salesRepId !== "none";
  // When a rep is selling, the goods left the store at dispatch time, so the
  // sellable quantity is what's on the rep's van — not products.current_stock.
  const effStock = (p: { id: string; current_stock: number }) =>
    repMode
      ? Number(repStock.data?.find((r) => r.product_id === p.id)?.quantity ?? 0)
      : Number(p.current_stock) - (awaiting.data?.[p.id] ?? 0);

  // Rebuilds the cart from the sale being edited once products (and rep
  // stock, if this was a rep sale) have loaded — runs once, not on every
  // render, so it doesn't fight with the user's own cart edits afterward.
  const editCartInitialized = useRef(false);
  useEffect(() => {
    if (!editingSale || editCartInitialized.current) return;
    if (!products.data) return;
    if (editingSale.sales_rep_id && repStock.isLoading) return;
    if (!editingSale.sales_rep_id && awaiting.isLoading) return;
    setCart(
      editingSale.items.map((it) => {
        const p = products.data?.find((x) => x.id === it.product_id);
        // The order's own goods already left the store / van when it was
        // posted, and editing puts them back before taking the new
        // quantities, so they count as available here.
        const ownQty = it.quantity;
        const avail = (p ? effStock(p) : 0) + ownQty;
        return {
          product_id: it.product_id,
          name: p?.name ?? "Unknown product",
          unit: p?.unit ?? "",
          quantity: it.quantity,
          // Re-priced from the current price list, so a sale rejected for a
          // missing/wrong price picks up the price Costing has since set.
          unit_price: p && Number(p.unit_price) > 0 ? Number(p.unit_price) : it.unit_price,
          stock: avail,
        };
      }),
    );
    editCartInitialized.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingSale, products.data, repStock.isLoading, awaiting.isLoading]);

  const visibleProducts = useMemo(() => {
    const all = products.data ?? [];
    return categoryFilter === "all" ? all : all.filter((p) => p.category_id === categoryFilter);
  }, [products.data, categoryFilter]);

  // The sales person only prices the goods. Payment, discount / commission
  // and VAT are set by the accountant in ConfirmSaleDialog (confirm_sale()).
  const subtotal = useMemo(() => cart.reduce((s, i) => s + i.quantity * i.unit_price, 0), [cart]);

  // What actually gets sold -- excludes lines the user has cleared to 0
  // while editing but hasn't removed or refilled yet.
  const sellableCart = useMemo(() => cart.filter((c) => c.quantity > 0), [cart]);
  // Lines asking for more than the store (or van) holds. They stay as typed
  // and are flagged, rather than being quietly cut down to what's available.
  const overStock = useMemo(() => cart.filter((c) => c.quantity > c.stock), [cart]);
  const underMin = useMemo(
    () => sellableCart.filter((c) => c.quantity < minFor(c.product_id, c.name)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sellableCart, isPr, sellingLimits.data],
  );

  const [addingProduct, setAddingProduct] = useState(false);
  const addProduct = (id: string) => {
    if (id === ADD_NEW_ITEM) {
      setAddingProduct(true);
      return;
    }
    const p = products.data?.find((x) => x.id === id);
    if (!p) return;
    const avail = effStock(p);
    setCart((prev) => {
      const existing = prev.find((c) => c.product_id === id);
      if (existing) {
        if (existing.quantity + 1 > avail) {
          toast.warning(`Only ${avail} ${p.unit} ${repMode ? "on the van" : "in the store"}`);
        }
        return prev.map((c) => (c.product_id === id ? { ...c, quantity: c.quantity + 1 } : c));
      }
      if (avail < 1) {
        toast.error(repMode ? "Not on the van" : "Out of stock");
        return prev;
      }
      // Prices come from Product Settings → Product Prices, never typed here.
      if (Number(p.unit_price) <= 0) {
        toast.error(`${p.name} has no price yet — set it under Product Settings → Product Prices`);
        return prev;
      }
      const min = minFor(p.id, p.name);
      if (avail < min) {
        toast.error(
          `Only ${avail} ${p.unit} ${repMode ? "on the van" : "in the store"} — minimum for ${p.name} is ${min}`,
        );
        return prev;
      }
      return [
        ...prev,
        {
          product_id: p.id,
          name: p.name,
          unit: p.unit,
          quantity: min,
          unit_price: Number(p.unit_price),
          stock: avail,
        },
      ];
    });
    setPickerId("");
  };

  // Doesn't drop lines at quantity 0 -- the quantity box goes through 0
  // while the user clears it to type a new figure, and removing the row
  // out from under them mid-edit would yank the input away. Zero-qty lines
  // are excluded where it actually matters (submit, previews, invoice) via
  // sellableCart below; an explicit trash button removes a row outright.
  const updateQty = (id: string, qty: number) => {
    setCart((prev) =>
      prev.map((c) => {
        if (c.product_id !== id) return c;
        const q = Math.max(0, qty);
        return { ...c, quantity: q };
      }),
    );
  };
  const saleRemarks =
    isCredit && !isPr
      ? CREDIT_PAYMENT_TYPE
      : isCreditSale(editingSale?.remarks)
        ? null
        : (editingSale?.remarks ?? null);
  // What this customer has paid in advance, shown on the preview receipt.
  const previewAccount = useCustomerAccount(
    customerId && customerId !== "walkin" ? customerId : undefined,
  );

  const submit = useMutation({
    mutationFn: async () => {
      if (sellableCart.length === 0) throw new Error("Cart is empty");
      const unpriced = sellableCart.filter((c) => c.unit_price <= 0);
      if (unpriced.length > 0)
        throw new Error(
          `${unpriced.map((c) => c.name).join(", ")}: no price set — set it under Product Settings → Product Prices`,
        );
      if (underMin.length > 0)
        throw new Error(
          underMin
            .map((c) => `${c.name}: minimum is ${minFor(c.product_id, c.name)} ${c.unit}`)
            .join("; "),
        );
      if (overStock.length > 0)
        throw new Error(
          `${overStock.map((c) => c.name).join(", ")}: more than ${repMode ? "is on the van" : "is in the store"}`,
        );
      if (pickFromList && (!customerId || customerId === "walkin"))
        throw new Error(`Select the ${customerTypeLabel(customerType).toLowerCase()}`);
      const finalCustomer = !customerId || customerId === "walkin" ? null : customerId;
      // A credit sale's balance has to sit on someone's account: a walk-in
      // needs at least a name (create_sale() files a named walk-in as a customer).
      if (isCredit && !isPr && !finalCustomer && !customerName.trim())
        throw new Error("Enter the customer's name — a credit sale goes on their account");
      let displayName = customerName;
      if (finalCustomer) {
        const c = customers.data?.find((x) => x.id === finalCustomer);
        displayName = c?.name ?? displayName;
      }
      const payload = {
        factory_id: factoryId,
        sale_date: saleDate,
        customer_id: finalCustomer,
        customer_name: displayName || null,
        customer_phone: customerPhone || null,
        customer_address: customerAddress || null,
        // The accountant sets these on confirmation. An edit keeps whatever an
        // order posted before that change already carried.
        discount: isPr ? 0 : (editingSale?.discount ?? 0),
        vat: isPr ? 0 : (editingSale?.vat ?? 0),
        payments: isPr ? [] : (editingSale?.pending_payments ?? []),
        sales_person: salesPerson || null,
        customer_type: customerType,
        sales_rep_id: repMode ? salesRepId : null,
        is_pr: isPr,
        // The payment type travels in remarks; the accountant's confirmation
        // starts from it (and can still change it).
        remarks: saleRemarks,
        items: sellableCart.map((c) => ({
          product_id: c.product_id,
          quantity: c.quantity,
          unit_price: c.unit_price,
        })),
      };
      if (editingSale) {
        const { data, error } = await supabase.rpc("edit_sale", {
          p_id: editingSale.id,
          payload: payload as any,
        });
        if (error) throw error;
        return data as any;
      }
      const { data, error } = await supabase.rpc("create_sale", { payload: payload as any });
      if (error) throw error;
      return data as any;
    },
    onSuccess: (res) => {
      toast.success(
        isRejected
          ? `${res.invoice_number} fixed and re-posted for approval`
          : editingSale
            ? `${res.invoice_number} updated — awaiting accountant approval`
            : `${res.invoice_number} posted to the accountant for approval`,
      );
      logAudit({
        action: editingSale ? "edit" : "sale",
        entity: "sales",
        entityId: res.sale_id,
        factoryId,
        newValue: {
          invoice_number: res.invoice_number,
          grand_total: res.grand_total,
          balance: res.balance,
        },
      });
      onDone();
      // The customer takes this printout to the cashier for confirmation.
      openSaleInvoice(res.sale_id, settings.data, "print");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const previewAdvance = Number(previewAccount.data?.summary.available_advance ?? 0);
  const previewInvoice = async () => {
    if (sellableCart.length === 0) {
      toast.error("Add at least one item to preview");
      return;
    }
    await generateInvoicePdf(
      {
        company: {
          name: settings.data?.company_name ?? "FMIS",
          address: settings.data?.address,
          phone: settings.data?.phone,
          email: settings.data?.email,
          logo_url: settings.data?.logo_url,
        },
        invoice_number: editingSale?.invoice_number ?? "PREVIEW",
        sale_id: editingSale?.id,
        sale_date: saleDate,
        customer: {
          name: customerName || customers.data?.find((c) => c.id === customerId)?.name,
          phone: customerPhone,
          address: customerAddress,
        },
        items: sellableCart.map((c) => ({
          name: c.name,
          quantity: c.quantity,
          unit: c.unit,
          unit_price: c.unit_price,
          line_total: c.quantity * c.unit_price,
        })),
        subtotal,
        discount: 0,
        vat: 0,
        grand_total: isPr ? 0 : subtotal,
        amount_paid: 0,
        // The advance is applied when the accountant confirms; the preview
        // shows what that would leave.
        credit_applied: isPr ? 0 : Math.min(previewAdvance, subtotal),
        balance: isPr ? 0 : Math.max(subtotal - previewAdvance, 0),
        advance_remaining: previewAccount.data
          ? Math.max(previewAdvance - (isPr ? 0 : subtotal), 0)
          : null,
        currency: settings.data?.currency ?? "NGN",
        remarks: saleRemarks,
        sales_person: salesPerson,
        is_pr: isPr,
      },
      "preview",
    );
  };

  return (
    <DialogContent className="flex max-h-[92vh] w-[95vw] max-w-6xl flex-col gap-0 overflow-hidden p-0">
      <DialogHeader className="shrink-0 border-b px-6 py-4">
        <DialogTitle>
          {editingSale
            ? `${isRejected ? "Fix Rejected Order" : "Edit Order"} — ${editingSale.invoice_number}`
            : "Sales & POS"}
        </DialogTitle>
        {isRejected && (
          <div className="mt-2 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <div>
              <span className="font-medium text-destructive">Rejected: </span>
              {editingSale?.rejected_reason || "No reason given"}
              <div className="text-xs text-muted-foreground">
                Make the changes asked for, then Re-post — it goes back for confirmation on the same
                invoice.
              </div>
            </div>
          </div>
        )}
      </DialogHeader>
      <div className="grid flex-1 gap-6 overflow-y-auto px-6 py-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-3">
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <div className="grid gap-1.5">
              <Label className="text-xs">Add product</Label>
              <Select value={pickerId} onValueChange={addProduct}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a product to add…" />
                </SelectTrigger>
                <SelectContent>
                  {/* Every active product is listed, in stock or not, so sales
                      can see the full range; out-of-stock lines just can't be
                      added until production posts more to the store. */}
                  {visibleProducts.map((p) => (
                    <SelectItem
                      key={p.id}
                      value={p.id}
                      disabled={effStock(p) < minFor(p.id, p.name) || Number(p.unit_price) <= 0}
                    >
                      {p.name}
                      {p.sku ? ` (${p.sku})` : ""} ·{" "}
                      {Number(p.unit_price) > 0 ? money(Number(p.unit_price)) : "no price set"} ·{" "}
                      {effStock(p) > 0
                        ? `${repMode ? "van" : "stock"} ${num(effStock(p))} ${p.unit}${
                            effStock(p) < minFor(p.id, p.name)
                              ? ` (min ${minFor(p.id, p.name)})`
                              : ""
                          }`
                        : repMode
                          ? "not on van"
                          : "out of stock"}
                    </SelectItem>
                  ))}
                  {visibleProducts.length === 0 && (
                    <div className="px-2 py-4 text-center text-sm text-muted-foreground">
                      {products.isLoading
                        ? "Loading products…"
                        : products.isError
                          ? "Couldn't load products."
                          : categoryFilter === "all"
                            ? "No products yet."
                            : "No products in this category."}
                    </div>
                  )}
                  <SelectItem value={ADD_NEW_ITEM} className="font-medium text-primary">
                    + Add new product…
                  </SelectItem>
                </SelectContent>
              </Select>
              <QuickAddProductDialog
                open={addingProduct}
                onOpenChange={setAddingProduct}
                factoryId={factoryId}
                onCreated={() => setCategoryFilter("all")}
              />
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs">Category</Label>
              <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                <SelectTrigger className="w-[150px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All categories</SelectItem>
                  {(categories.data ?? []).map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="max-h-[40vh] overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-[220px]">Item</TableHead>
                  <TableHead className="w-28">Qty</TableHead>
                  <TableHead className="w-36">Price</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="w-10"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cart.map((c) => {
                  const over = c.quantity > c.stock;
                  return (
                    <TableRow key={c.product_id} className={over ? "bg-destructive/10" : undefined}>
                      <TableCell>
                        <div className="font-medium">{c.name}</div>
                        {over ? (
                          <div className="flex items-center gap-1 text-xs font-medium text-destructive">
                            <AlertTriangle className="h-3 w-3" />
                            Only {num(c.stock)} {c.unit} {repMode ? "on the van" : "in the store"} —{" "}
                            {num(c.quantity - c.stock)} too many
                          </div>
                        ) : c.quantity > 0 && c.quantity < minFor(c.product_id, c.name) ? (
                          <div className="flex items-center gap-1 text-xs font-medium text-destructive">
                            <AlertTriangle className="h-3 w-3" />
                            Minimum {minFor(c.product_id, c.name)} {c.unit}
                          </div>
                        ) : (
                          <div className="text-xs text-muted-foreground">
                            stock {num(c.stock)} {c.unit}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <MoneyInput
                          min={0}
                          value={c.quantity}
                          onChange={(v) => updateQty(c.product_id, v)}
                          className={over ? "h-8 border-destructive text-destructive" : "h-8"}
                        />
                      </TableCell>
                      {/* Read-only: the unit price comes from Product Settings → Product Prices. */}
                      <TableCell title="Set on Product Settings (Product Prices)">
                        {c.unit_price > 0 ? (
                          money(c.unit_price)
                        ) : (
                          <span className="text-xs font-medium text-destructive">No price set</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {money(c.quantity * c.unit_price)}
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() =>
                            setCart((prev) => prev.filter((x) => x.product_id !== c.product_id))
                          }
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {cart.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-muted-foreground py-6">
                      No items yet.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </div>

        <div className="min-w-0 space-y-2.5">
          <div>
            <Label className="text-xs">Order from</Label>
            <Select
              value={customerType}
              onValueChange={(v) => changeCustomerType(v as CustomerType)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CUSTOMER_TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Sales date</Label>
              <DateInput value={saleDate} onChange={(e) => setSaleDate(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">
                {customerType === "marketer"
                  ? "Marketer"
                  : customerType === "distributor"
                    ? "Distributor"
                    : "Customer"}
              </Label>
              <Select
                value={customerId}
                onValueChange={(v) => {
                  setCustomerId(v);
                  if (v === "walkin") {
                    setCustomerName("");
                    setCustomerPhone("");
                    setCustomerAddress("");
                  } else {
                    const c = customers.data?.find((x) => x.id === v);
                    setCustomerName(c?.name ?? "");
                    setCustomerPhone(c?.phone ?? "");
                    setCustomerAddress(c?.address ?? "");
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={`Select ${customerTypeLabel(customerType).toLowerCase()}…`}
                  />
                </SelectTrigger>
                <SelectContent>
                  {!pickFromList && <SelectItem value="walkin">Walk-in</SelectItem>}
                  {customerOptions.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                      {pickFromList && c.phone ? ` · ${c.phone}` : ""}
                    </SelectItem>
                  ))}
                  {customers.isError && (
                    <div className="px-2 py-4 text-center text-sm text-destructive">
                      Couldn't load the list: {(customers.error as Error).message}
                    </div>
                  )}
                  {pickFromList && !customers.isError && customerOptions.length === 0 && (
                    <div className="px-2 py-4 text-center text-sm text-muted-foreground">
                      {customers.isLoading
                        ? "Loading…"
                        : customerType === "distributor"
                          ? "No distributors yet — add them under Distribution → Distributors."
                          : "No marketers yet — add them under Marketers/Distributors → Marketers."}
                    </div>
                  )}
                </SelectContent>
              </Select>
            </div>
          </div>
          <CustomerAccountPanel
            customerId={customerId}
            customerName={
              (customers.data ?? []).find((c) => c.id === customerId)?.name ?? "This customer"
            }
          />
          {customerId === "walkin" && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs">Customer name</Label>
                  <Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Phone</Label>
                  <Input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} />
                </div>
              </div>
              <div>
                <Label className="text-xs">Address</Label>
                <Input
                  value={customerAddress}
                  onChange={(e) => setCustomerAddress(e.target.value)}
                />
              </div>
            </>
          )}
          {/* PR (free) and Credit (pay later) are either-or. */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={isPr}
                onCheckedChange={(v) => {
                  setIsPr(!!v);
                  if (v) setIsCredit(false);
                }}
              />
              PR
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={isCredit}
                onCheckedChange={(v) => {
                  setIsCredit(!!v);
                  if (v) setIsPr(false);
                }}
              />
              Credit
            </label>
          </div>
          {isPr && (
            <p className="text-xs text-muted-foreground">
              No minimum quantity on PR — any quantity from 1.
            </p>
          )}
          {isCredit && (
            <p className="rounded-md bg-primary/10 px-2 py-1 text-xs text-primary">
              Credit sale — nothing paid now. When the accountant confirms, the balance goes on{" "}
              {customerId === "walkin"
                ? "the customer's account (enter their name)"
                : "this customer's account"}
              .
            </p>
          )}
          {customerType !== "marketer" && (
            <div>
              <Label className="text-xs">Marketer (van stock)</Label>
              <Select
                value={salesRepId}
                onValueChange={(v) => {
                  setSalesRepId(v);
                  if (cart.length > 0) {
                    setCart([]);
                    toast.info("Cart cleared — stock source changed");
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Direct from store</SelectItem>
                  {(reps.data ?? []).map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.full_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label className="text-xs">Sales person</Label>
            <Input value={salesPerson} onChange={(e) => setSalesPerson(e.target.value)} />
          </div>

          <div className="rounded-lg border p-3 text-sm space-y-1 bg-muted/30">
            {isPr && (
              <div className="mb-1 rounded-md bg-warning/15 px-2 py-1 text-xs font-medium text-warning">
                PR — complimentary. Stock value below is for record only; nothing is billed.
              </div>
            )}
            <div className="flex justify-between text-base font-semibold">
              <span>{isPr ? "Value of products issued" : "Goods total"}</span>
              <span>{money(subtotal)}</span>
            </div>
          </div>
        </div>
      </div>

      <DialogFooter className="shrink-0 border-t px-6 py-4">
        {overStock.length > 0 && (
          <p className="mr-auto flex items-center gap-1.5 text-sm font-medium text-destructive">
            <AlertTriangle className="h-4 w-4" />
            {overStock.length === 1
              ? "1 item is more than"
              : `${overStock.length} items are more than`}{" "}
            {repMode ? "the van holds" : "the store holds"} — reduce the quantity to post.
          </p>
        )}
        {overStock.length === 0 && underMin.length > 0 && (
          <p className="mr-auto flex items-center gap-1.5 text-sm font-medium text-destructive">
            <AlertTriangle className="h-4 w-4" />
            {underMin.length === 1 ? "1 item is" : `${underMin.length} items are`} below the minimum
            quantity (set on Product Settings → Selling Limits).
          </p>
        )}
        <Button
          variant="outline"
          disabled={sellableCart.length === 0}
          onClick={previewInvoice}
          className="gap-2"
        >
          <Eye className="h-4 w-4" /> Preview
        </Button>
        <Button
          disabled={
            submit.isPending ||
            sellableCart.length === 0 ||
            overStock.length > 0 ||
            underMin.length > 0 ||
            (pickFromList && (!customerId || customerId === "walkin"))
          }
          onClick={() => submit.mutate()}
          className="gap-2"
        >
          <Send className="h-4 w-4" />
          {submit.isPending
            ? "Posting…"
            : isRejected
              ? "Fix & Re-post"
              : editingSale
                ? "Save & Re-post"
                : "Post"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
