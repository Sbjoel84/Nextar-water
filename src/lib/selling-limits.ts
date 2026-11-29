import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// The default selling limit when Product Settings → Selling Limits has none
// for a product: 20 bags for sachet water, 5 for everything else. Keep in step
// with public.min_sale_qty().
export const defaultMinSaleQty = (name: string) => (/sachet/i.test(name) ? 20 : 5);

// product id -> the selling limit set on Product Settings. Products not in the
// map use defaultMinSaleQty. Empty until 20261129090000 is applied.
export function useProductMinSaleQty(factoryId: string | null | undefined) {
  return useQuery({
    queryKey: ["product-min-sale-qty", factoryId],
    enabled: !!factoryId,
    retry: false,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("products")
        .select("id,min_sale_qty")
        .eq("factory_id", factoryId)
        .not("min_sale_qty", "is", null);
      if (error) return {} as Record<string, number>;
      return Object.fromEntries(
        ((data ?? []) as { id: string; min_sale_qty: number }[]).map((r) => [
          r.id,
          Number(r.min_sale_qty),
        ]),
      ) as Record<string, number>;
    },
  });
}
