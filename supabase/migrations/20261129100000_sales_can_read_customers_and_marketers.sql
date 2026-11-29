-- ============================================================================
-- Sales can see every customer, marketer and distributor they sell to.
-- ----------------------------------------------------------------------------
-- On Sales & POS, "Order from: Marketer / Distributor" lists the matching
-- customer accounts, and "Marketer (van stock)" lists the marketers
-- (sales_reps). customers was readable only with Customers access and
-- sales_reps only with Distribution access, so a sales person without those
-- pages saw empty dropdowns and couldn't post to a marketer or distributor.
--
-- Same fix as 20261024110000_sales_can_read_products.sql: read-only and
-- additive -- anyone who can work in Sales may read these rows. Soft-deleted
-- customers stay hidden. Writes are unchanged.
-- ============================================================================

DROP POLICY IF EXISTS "sales read customers" ON public.customers;
CREATE POLICY "sales read customers" ON public.customers FOR SELECT TO authenticated
  USING (public.has_permission(auth.uid(), 'sales'::module_key, 'read'::action_key)
         AND deleted_at IS NULL);

DROP POLICY IF EXISTS "sales read sales reps" ON public.sales_reps;
CREATE POLICY "sales read sales reps" ON public.sales_reps FOR SELECT TO authenticated
  USING (public.has_permission(auth.uid(), 'sales'::module_key, 'read'::action_key));
