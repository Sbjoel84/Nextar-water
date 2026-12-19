import { supabase } from "@/integrations/supabase/client";
import { generateInvoicePdf, type PdfAction } from "@/lib/pdf";
import { toast } from "sonner";

type FactorySettings =
  | {
      company_name?: string | null;
      address?: string | null;
      phone?: string | null;
      email?: string | null;
      logo_url?: string | null;
      currency?: string | null;
    }
  | null
  | undefined;

// What is left of the customer's advance payment right now (the same figure
// as their account summary). null if it can't be read — the receipt then
// leaves the line out rather than print a wrong figure.
async function customerAdvance(customerId: string): Promise<number | null> {
  const { data, error } = await (supabase as any)
    .from("customer_account_summary")
    .select("available_advance")
    .eq("customer_id", customerId)
    .maybeSingle();
  if (!error && data) return Number(data.available_advance ?? 0);
  const fallback = await supabase
    .from("customers")
    .select("credit_balance")
    .eq("id", customerId)
    .maybeSingle();
  if (fallback.error || !fallback.data) return null;
  return Number((fallback.data as any).credit_balance ?? 0);
}

// Loads a sale with its lines and renders its invoice/receipt. Shared by the
// Sales page and the accountant's confirmation on the Finance page.
export async function openSaleInvoice(
  saleId: string,
  settings: FactorySettings,
  action: PdfAction,
) {
  const { data, error } = await supabase
    .from("sales")
    .select("*, sale_items(quantity,unit_price,line_total,products(name,unit))")
    .eq("id", saleId)
    .single();
  if (error) {
    toast.error(error.message);
    return;
  }
  const s = data as any;
  let advanceRemaining = s.customer_id && !s.is_pr ? await customerAdvance(s.customer_id) : null;
  // Until the accountant confirms, the advance this order will use is still
  // in the account — show what will be left once it's applied.
  if (advanceRemaining != null && s.status !== "posted") {
    advanceRemaining = Math.max(advanceRemaining - Number(s.credit_applied ?? 0), 0);
  }
  await generateInvoicePdf(
    {
      company: {
        name: settings?.company_name ?? "FMIS",
        address: settings?.address,
        phone: settings?.phone,
        email: settings?.email,
        logo_url: settings?.logo_url,
      },
      invoice_number: s.invoice_number,
      sale_id: s.id,
      recorded_at: s.created_at,
      sale_date: s.sale_date,
      customer: { name: s.customer_name, phone: s.customer_phone, address: s.customer_address },
      items: (s.sale_items ?? []).map((it: any) => ({
        name: it.products?.name ?? "-",
        quantity: Number(it.quantity),
        unit: it.products?.unit ?? "",
        unit_price: Number(it.unit_price),
        line_total: Number(it.line_total),
      })),
      subtotal: Number(s.subtotal),
      discount: Number(s.discount),
      vat: Number(s.vat),
      grand_total: Number(s.grand_total),
      amount_paid: Number(s.amount_paid),
      balance: Number(s.balance),
      credit_applied: Number(s.credit_applied ?? 0),
      advance_remaining: advanceRemaining,
      currency: settings?.currency ?? "NGN",
      remarks: s.remarks,
      sales_person: s.sales_person,
      is_pr: s.is_pr,
      awaiting_confirmation: s.status === "pending_approval",
    },
    action,
  );
}
