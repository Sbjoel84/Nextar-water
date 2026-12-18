-- ============================================================================
-- PAYMENT VOUCHERS AND LOCAL PURCHASE ORDERS (Payments -> Vouchers & LPO)
-- ----------------------------------------------------------------------------
-- The accountant fills in and prints these; signatures are done on paper.
-- They are documents only and post nothing to the ledger. Safe to run again.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.finance_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  factory_id uuid NOT NULL REFERENCES public.factories(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('voucher', 'lpo')),
  number int,
  doc_date date NOT NULL,
  party text NOT NULL CHECK (btrim(party) <> ''),
  total numeric(14,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (factory_id, kind, number)
);

-- Numbers carry on from the paper booklets: voucher 0118, LPO 0153.
CREATE OR REPLACE FUNCTION public.number_finance_document()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.number IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('finance_documents' || NEW.factory_id::text || NEW.kind));
    SELECT COALESCE(MAX(number) + 1, CASE NEW.kind WHEN 'voucher' THEN 118 ELSE 153 END)
      INTO NEW.number
      FROM finance_documents WHERE factory_id = NEW.factory_id AND kind = NEW.kind;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS finance_documents_number ON public.finance_documents;
CREATE TRIGGER finance_documents_number BEFORE INSERT OR UPDATE ON public.finance_documents
  FOR EACH ROW EXECUTE FUNCTION public.number_finance_document();

REVOKE ALL ON public.finance_documents FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.finance_documents TO authenticated;
GRANT ALL ON public.finance_documents TO service_role;
ALTER TABLE public.finance_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "finance documents read" ON public.finance_documents;
CREATE POLICY "finance documents read" ON public.finance_documents FOR SELECT TO authenticated
  USING (public.has_permission(auth.uid(), 'payments'::module_key, 'view'::action_key)
      OR public.has_permission(auth.uid(), 'finance'::module_key, 'view'::action_key));
DROP POLICY IF EXISTS "finance documents add" ON public.finance_documents;
CREATE POLICY "finance documents add" ON public.finance_documents FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(auth.uid(), 'payments'::module_key, 'create'::action_key)
      OR public.has_permission(auth.uid(), 'debts'::module_key, 'create'::action_key));
DROP POLICY IF EXISTS "finance documents change" ON public.finance_documents;
CREATE POLICY "finance documents change" ON public.finance_documents FOR UPDATE TO authenticated
  USING (public.has_permission(auth.uid(), 'payments'::module_key, 'create'::action_key)
      OR public.has_permission(auth.uid(), 'debts'::module_key, 'create'::action_key))
  WITH CHECK (public.has_permission(auth.uid(), 'payments'::module_key, 'create'::action_key)
      OR public.has_permission(auth.uid(), 'debts'::module_key, 'create'::action_key));
