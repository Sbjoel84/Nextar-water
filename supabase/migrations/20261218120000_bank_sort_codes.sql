-- ============================================================================
-- BANK SORT CODES for the salary bank schedule
-- One code per bank, typed by the accountant and remembered for next month.
-- Safe to run more than once.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.bank_sort_codes (
  factory_id uuid NOT NULL REFERENCES public.factories(id) ON DELETE CASCADE,
  bank_name text NOT NULL,
  sort_code text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (factory_id, bank_name)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bank_sort_codes TO authenticated;
GRANT ALL ON public.bank_sort_codes TO service_role;
ALTER TABLE public.bank_sort_codes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sort codes read" ON public.bank_sort_codes;
CREATE POLICY "sort codes read" ON public.bank_sort_codes FOR SELECT TO authenticated
  USING (public.has_permission(auth.uid(), 'payroll'::module_key, 'view'::action_key));

DROP POLICY IF EXISTS "sort codes write" ON public.bank_sort_codes;
CREATE POLICY "sort codes write" ON public.bank_sort_codes FOR ALL TO authenticated
  USING (public.has_permission(auth.uid(), 'payroll'::module_key, 'submit'::action_key))
  WITH CHECK (public.has_permission(auth.uid(), 'payroll'::module_key, 'submit'::action_key));
