-- ============================================================================
-- Expenses: money is deducted only after the Chairman's final approval
-- ----------------------------------------------------------------------------
-- 'approved' means the Expense Approver sent it to the Chairman; 'posted' means
-- the Chairman approved it. The Expenses cash book counted both. Safe to run
-- more than once.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.cash_book_balances(p_factory uuid)
RETURNS TABLE(payments_cash numeric, expenses_cash numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    COALESCE((SELECT sum(amount) FROM payments_received
               WHERE factory_id = p_factory AND deleted_at IS NULL
                 AND status::text NOT IN ('rejected', 'reversed')), 0)
    + COALESCE((SELECT sum(public._cash_book_effect(transaction_type, category, related_reference, amount, 'payments'))
                  FROM cash_transactions WHERE factory_id = p_factory), 0),
    COALESCE((SELECT sum(public._cash_book_effect(transaction_type, category, related_reference, amount, 'expenses'))
                FROM cash_transactions WHERE factory_id = p_factory), 0)
    - COALESCE((SELECT sum(amount) FROM expenses
                 WHERE factory_id = p_factory AND status::text = 'posted'), 0);
$$;
REVOKE ALL ON FUNCTION public.cash_book_balances(uuid) FROM PUBLIC, anon, authenticated;
