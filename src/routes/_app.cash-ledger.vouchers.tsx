import { createFileRoute } from "@tanstack/react-router";
import { RequireAccess } from "@/components/layout/require-access";
import { useFactoryId } from "@/lib/use-factory";
import { FinanceDocuments } from "@/components/finance/vouchers";

export const Route = createFileRoute("/_app/cash-ledger/vouchers")({
  head: () => ({
    meta: [{ title: "Payment Vouchers — FMIS" }, { name: "robots", content: "noindex" }],
  }),
  component: () => (
    <RequireAccess module="payments">
      <VouchersPage />
    </RequireAccess>
  ),
});

function VouchersPage() {
  const { data: factoryId } = useFactoryId();
  if (!factoryId) return null;
  return <FinanceDocuments factoryId={factoryId} kind="voucher" />;
}
