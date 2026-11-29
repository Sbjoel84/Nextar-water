import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RotateCcw, Ruler, Save } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { usePermissions } from "@/lib/permissions";
import { useRealtimeInvalidate } from "@/lib/realtime";
import { logAudit } from "@/lib/audit";
import { num } from "@/lib/format";
import { defaultMinSaleQty } from "@/lib/selling-limits";
import { matchesSearch } from "@/lib/search";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { SearchBox } from "@/components/shared/search-box";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type LimitRow = {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  min_sale_qty: number | null;
};

// The smallest quantity of each product one sale may carry. Sales & POS and
// the database (sale_items_min_quantity) both enforce it; PR orders are exempt.
export function SellingLimitsTab({ factoryId }: { factoryId: string }) {
  const qc = useQueryClient();
  const { canEdit, canApprove } = usePermissions();
  const canSet = canEdit("costing") || canApprove("costing");
  const [q, setQ] = useState("");
  // Typed but not saved, by product id. null = back to the default.
  const [draft, setDraft] = useState<Record<string, number | null>>({});

  useRealtimeInvalidate(["products"], [["selling-limits", factoryId]]);

  const products = useQuery({
    queryKey: ["selling-limits", factoryId],
    retry: false,
    queryFn: async (): Promise<LimitRow[]> => {
      const { data, error } = await (supabase as any)
        .from("products")
        .select("id,name,sku,unit,min_sale_qty")
        .eq("factory_id", factoryId)
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return (data ?? []) as LimitRow[];
    },
  });

  const rows = useMemo(
    () => (products.data ?? []).filter((p) => matchesSearch(q, p)),
    [products.data, q],
  );
  const saved = (p: LimitRow) => (p.min_sale_qty == null ? null : Number(p.min_sale_qty));
  const changed = Object.entries(draft).filter(([id, v]) => {
    const p = products.data?.find((x) => x.id === id);
    return p && saved(p) !== v;
  });
  const invalid = changed.some(([, v]) => v != null && (!(v >= 1) || !Number.isInteger(v)));

  const save = useMutation({
    mutationFn: async (items: [string, number | null][]) => {
      for (const [id, qty] of items) {
        const { error } = await (supabase as any).rpc("set_product_min_sale_qty", {
          p_product_id: id,
          p_qty: qty,
        });
        if (error) throw error;
      }
      return items;
    },
    onSuccess: (items) => {
      toast.success(`${items.length} selling limit${items.length === 1 ? "" : "s"} saved`);
      items.forEach(([id, qty]) =>
        logAudit({
          action: "update",
          entity: "products",
          entityId: id,
          factoryId,
          newValue: { min_sale_qty: qty },
        }),
      );
      setDraft({});
      qc.invalidateQueries({ queryKey: ["selling-limits", factoryId] });
      qc.invalidateQueries({ queryKey: ["product-min-sale-qty"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // The column arrives with 20261129090000; until then, say so plainly.
  const missingColumn =
    products.isError && /min_sale_qty/.test((products.error as Error)?.message ?? "");

  return (
    <Card className="rounded-2xl">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Ruler className="h-5 w-5" /> Selling Limits
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            The smallest quantity of each product a sale may carry — any number from 1. Products
            left on the default sell at a minimum of 20 (sachet water) or 5 (everything else). PR
            orders have no minimum.
          </p>
        </div>
        {canSet && (
          <Button
            className="gap-2"
            disabled={changed.length === 0 || invalid || save.isPending}
            onClick={() => save.mutate(changed)}
          >
            <Save className="h-4 w-4" />
            {save.isPending
              ? "Saving…"
              : `Save ${changed.length || ""} change${changed.length === 1 ? "" : "s"}`}
          </Button>
        )}
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <SearchBox value={q} onChange={setQ} className="mb-3" />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Product</TableHead>
              <TableHead>Unit</TableHead>
              <TableHead className="text-right">Default</TableHead>
              <TableHead className="w-44">Minimum per sale</TableHead>
              {canSet && <TableHead className="w-10"></TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {products.isLoading ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-muted-foreground">
                  Loading…
                </TableCell>
              </TableRow>
            ) : products.isError ? (
              <TableRow>
                <TableCell colSpan={5} className="text-center text-destructive">
                  {missingColumn
                    ? "Selling limits aren't set up on the database yet — apply migration 20261129090000_product_selling_limits_and_flexible_pr.sql."
                    : `Couldn't load products: ${(products.error as Error).message}`}
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                  No products found.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((p) => {
                const def = defaultMinSaleQty(p.name);
                const value = p.id in draft ? draft[p.id] : saved(p);
                const dirty = p.id in draft && draft[p.id] !== saved(p);
                const bad = value != null && (!(value >= 1) || !Number.isInteger(value));
                return (
                  <TableRow key={p.id} className={dirty ? "bg-primary/5" : undefined}>
                    <TableCell>
                      <div className="font-medium">{p.name}</div>
                      {p.sku && <div className="text-xs text-muted-foreground">{p.sku}</div>}
                    </TableCell>
                    <TableCell>{p.unit}</TableCell>
                    <TableCell className="text-right text-muted-foreground">{num(def)}</TableCell>
                    <TableCell>
                      {canSet ? (
                        <>
                          <Input
                            type="number"
                            min={1}
                            step={1}
                            inputMode="numeric"
                            placeholder={`${def} (default)`}
                            value={value ?? ""}
                            onChange={(e) =>
                              setDraft((d) => ({
                                ...d,
                                [p.id]: e.target.value === "" ? null : Number(e.target.value),
                              }))
                            }
                            className={bad ? "h-9 border-destructive" : "h-9"}
                          />
                          {bad && (
                            <div className="mt-0.5 text-[10px] text-destructive">
                              Whole number, 1 or more
                            </div>
                          )}
                        </>
                      ) : value != null ? (
                        num(value)
                      ) : (
                        <span className="text-muted-foreground">{num(def)} (default)</span>
                      )}
                    </TableCell>
                    {canSet && (
                      <TableCell>
                        {value != null ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            title="Back to the default"
                            aria-label={`Reset ${p.name} to the default`}
                            onClick={() => setDraft((d) => ({ ...d, [p.id]: null }))}
                          >
                            <RotateCcw className="h-4 w-4" />
                          </Button>
                        ) : (
                          <Badge variant="outline" className="whitespace-nowrap">
                            Default
                          </Badge>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
