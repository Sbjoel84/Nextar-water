import { createFileRoute } from "@tanstack/react-router";
import { RequireAccess } from "@/components/layout/require-access";
import { useFactoryId } from "@/lib/use-factory";
import { FinanceDocuments } from "@/components/finance/vouchers";

export const Route = createFileRoute("/_app/cash-ledger/lpo")({
  head: () => ({
    meta: [{ title: "Local Purchase Orders — FMIS" }, { name: "robots", content: "noindex" }],
  }),
  component: () => (
    <RequireAccess module="payments">
      <LpoPage />
    </RequireAccess>
  ),
});

function LpoPage() {
  const { data: factoryId } = useFactoryId();
  if (!factoryId) return null;
  return <FinanceDocuments factoryId={factoryId} kind="lpo" />;
}
