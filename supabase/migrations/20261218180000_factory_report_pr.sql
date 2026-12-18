-- ============================================================================
-- FACTORY REPORT: a PR column from the PR orders
-- ----------------------------------------------------------------------------
-- Replaces get_factory_report() from 20261218130000. Safe to run more than once.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_factory_report(p_factory_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_start timestamptz := p_from::timestamp AT TIME ZONE 'Africa/Lagos';
  v_end timestamptz := (p_to + 1)::timestamp AT TIME ZONE 'Africa/Lagos';
  v_products jsonb;
  v_sales jsonb;
  v_pr jsonb;
BEGIN
  IF NOT public.has_permission(auth.uid(), 'finance'::module_key, 'view'::action_key) THEN
    RAISE EXCEPTION 'Insufficient permissions';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id, 'name', p.name, 'unit', p.unit, 'price', p.unit_price, 'active', p.active,
    -- balance at the boundary: last movement before it, else the balance the
    -- first later movement started from, else what is in store now
    'opening', COALESCE(
      (SELECT quantity_after FROM inventory_movements WHERE product_id = p.id AND created_at < v_start
        ORDER BY created_at DESC, id DESC LIMIT 1),
      (SELECT quantity_before FROM inventory_movements WHERE product_id = p.id AND created_at >= v_start
        ORDER BY created_at, id LIMIT 1),
      p.current_stock),
    'closing', COALESCE(
      (SELECT quantity_after FROM inventory_movements WHERE product_id = p.id AND created_at < v_end
        ORDER BY created_at DESC, id DESC LIMIT 1),
      (SELECT quantity_before FROM inventory_movements WHERE product_id = p.id AND created_at >= v_end
        ORDER BY created_at, id LIMIT 1),
      p.current_stock),
    -- batches received, less approved corrections to them
    'production', COALESCE((
      SELECT SUM(CASE WHEN movement_type::text = 'produced' THEN abs(quantity) ELSE quantity END)
        FROM inventory_movements
       WHERE product_id = p.id AND created_at >= v_start AND created_at < v_end
         AND (movement_type::text = 'produced'
              OR (movement_type::text = 'adjusted' AND reason LIKE 'Production %'))), 0)
  ) ORDER BY p.name), '[]'::jsonb)
  INTO v_products
  FROM products p WHERE p.factory_id = p_factory_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO v_sales
  FROM (
    SELECT si.product_id, s.sale_date AS day, SUM(si.quantity) AS qty, SUM(si.line_total) AS amount
      FROM sales s JOIN sale_items si ON si.sale_id = s.id
     WHERE s.factory_id = p_factory_id AND s.status::text = 'posted' AND s.deleted_at IS NULL
       AND NOT COALESCE(s.is_pr, false) AND s.sale_date BETWEEN p_from AND p_to
     GROUP BY si.product_id, s.sale_date
  ) t;

  -- PR orders posted by sales, confirmed or still with the accountant: the goods
  -- leave the store when the order is posted.
  SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO v_pr
  FROM (
    SELECT si.product_id, SUM(si.quantity) AS qty
      FROM sales s JOIN sale_items si ON si.sale_id = s.id
     WHERE s.factory_id = p_factory_id AND s.status::text IN ('pending_approval', 'posted')
       AND s.deleted_at IS NULL AND s.is_pr AND s.sale_date BETWEEN p_from AND p_to
     GROUP BY si.product_id
  ) t;

  RETURN jsonb_build_object('products', v_products, 'sales', v_sales, 'pr', v_pr);
END; $$;
REVOKE ALL ON FUNCTION public.get_factory_report(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_factory_report(uuid, date, date) TO authenticated;
