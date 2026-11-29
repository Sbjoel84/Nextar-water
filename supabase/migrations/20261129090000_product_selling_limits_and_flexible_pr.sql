-- ============================================================================
-- Selling limits per product (Product Settings), and no minimum on PR.
-- ----------------------------------------------------------------------------
-- Until now the smallest quantity a sale line could carry was fixed in code:
-- 20 for sachet water, 5 for everything else (20261024150000). Now:
--
--   * products.min_sale_qty: the selling limit for that product, any whole
--     number from 1 up, set on Product Settings -> Selling Limits. NULL means
--     "use the default" (20 sachet water, 5 the rest), so nothing changes
--     until someone sets a limit.
--   * set_product_min_sale_qty(): the only way to change it (costing edit or
--     approve, same as the price list). Audit-logged.
--   * PR (complimentary) orders have no minimum: any quantity from 1.
--
-- The minimum check is now a deferred constraint trigger, run when the
-- transaction commits. edit_sale() re-inserts an order's lines before it
-- writes the order's new is_pr flag, so a check run at insert time would see
-- the old flag; at commit it sees the order as saved.
-- ============================================================================

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS min_sale_qty numeric(14,3);
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_min_sale_qty_check;
ALTER TABLE public.products ADD CONSTRAINT products_min_sale_qty_check
  CHECK (min_sale_qty IS NULL OR min_sale_qty >= 1);

-- The selling limit in force for one product.
CREATE OR REPLACE FUNCTION public.product_min_sale_qty(p_product_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(p.min_sale_qty, public.min_sale_qty(p.name))
    FROM products p
   WHERE p.id = p_product_id;
$$;
REVOKE ALL ON FUNCTION public.product_min_sale_qty(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.product_min_sale_qty(uuid) TO authenticated;

-- p_qty NULL puts the product back on the default limit.
CREATE OR REPLACE FUNCTION public.set_product_min_sale_qty(p_product_id uuid, p_qty numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_product products%ROWTYPE;
BEGIN
  IF NOT (public.has_permission(v_uid, 'costing'::module_key, 'edit'::action_key)
          OR public.has_permission(v_uid, 'costing'::module_key, 'approve'::action_key)) THEN
    RAISE EXCEPTION 'Insufficient permissions';
  END IF;
  IF p_qty IS NOT NULL AND (p_qty < 1 OR p_qty <> trunc(p_qty)) THEN
    RAISE EXCEPTION 'The selling limit must be a whole number of 1 or more';
  END IF;

  SELECT * INTO v_product FROM products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found'; END IF;
  IF v_product.min_sale_qty IS NOT DISTINCT FROM p_qty THEN
    RETURN jsonb_build_object('product_id', p_product_id, 'min_sale_qty', p_qty, 'changed', false);
  END IF;

  UPDATE products SET min_sale_qty = p_qty, updated_at = now() WHERE id = p_product_id;

  INSERT INTO audit_logs(user_id, factory_id, action, entity, entity_id, old_value, new_value)
  VALUES (v_uid, v_product.factory_id, 'set_product_min_sale_qty', 'products', p_product_id::text,
          jsonb_build_object('min_sale_qty', v_product.min_sale_qty),
          jsonb_build_object('min_sale_qty', p_qty));

  RETURN jsonb_build_object('product_id', p_product_id, 'min_sale_qty', p_qty, 'changed', true);
END;
$$;
REVOKE ALL ON FUNCTION public.set_product_min_sale_qty(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_product_min_sale_qty(uuid, numeric) TO authenticated;

-- ---------- the minimum check, at commit ----------
CREATE OR REPLACE FUNCTION public._sale_items_min_quantity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_qty numeric;
  v_is_pr boolean;
  v_name text;
  v_min numeric;
BEGIN
  -- The line as it stands at commit; an edit may have replaced it since.
  SELECT si.quantity, s.is_pr INTO v_qty, v_is_pr
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
   WHERE si.id = NEW.id;
  IF NOT FOUND OR COALESCE(v_is_pr, false) THEN
    RETURN NULL;
  END IF;

  SELECT name, COALESCE(min_sale_qty, public.min_sale_qty(name)) INTO v_name, v_min
    FROM products WHERE id = NEW.product_id;
  v_min := COALESCE(v_min, 1);
  IF v_qty < v_min THEN
    RAISE EXCEPTION '%: minimum is %', COALESCE(v_name, 'Product'), v_min;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public._sale_items_min_quantity() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sale_items_min_quantity ON public.sale_items;
CREATE CONSTRAINT TRIGGER sale_items_min_quantity
  AFTER INSERT OR UPDATE OF quantity ON public.sale_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public._sale_items_min_quantity();
