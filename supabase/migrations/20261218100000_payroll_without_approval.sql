-- ============================================================================
-- PAYROLL WITHOUT AN APPROVAL STEP
-- ----------------------------------------------------------------------------
-- The accountant generates payroll, prints the bank schedule and marks it paid.
-- Runs are stored as 'approved' (ready to pay) the moment they are created, and
-- the person who generated a run may also mark it paid.
-- Loans, fines and other staff deductions keep their own approval.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.payroll_skip_approval()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.status = 'pending_approval' THEN NEW.status := 'approved'; END IF;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS payroll_skip_approval ON public.payroll;
CREATE TRIGGER payroll_skip_approval BEFORE INSERT ON public.payroll
  FOR EACH ROW EXECUTE FUNCTION public.payroll_skip_approval();

-- runs already waiting
UPDATE public.payroll SET status = 'approved' WHERE status = 'pending_approval';

CREATE OR REPLACE FUNCTION public.post_payroll(p_id uuid, p_payment_date date DEFAULT CURRENT_DATE, p_comment text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_row payroll%ROWTYPE; v_uid uuid := auth.uid(); v_rep staff_loan_repayments%ROWTYPE;
BEGIN
  IF NOT public.has_permission(v_uid, 'payroll'::module_key, 'post'::action_key) THEN RAISE EXCEPTION 'Insufficient permissions'; END IF;
  SELECT * INTO v_row FROM payroll WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payroll record not found'; END IF;
  PERFORM public.assert_valid_transition(v_row.status, 'posted');

  UPDATE payroll SET status = 'posted', payment_date = p_payment_date, reviewed_by = v_uid, reviewed_at = now() WHERE id = p_id;
  PERFORM public.record_workflow_action('payroll', p_id, 'post', v_row.status, 'posted', p_comment);

  FOR v_rep IN SELECT * FROM staff_loan_repayments WHERE payroll_id = p_id AND status = 'scheduled' FOR UPDATE LOOP
    UPDATE staff_loan_repayments SET status = 'paid', paid_at = now() WHERE id = v_rep.id;
    UPDATE staff_loans SET amount_repaid = amount_repaid + v_rep.amount, updated_at = now() WHERE id = v_rep.loan_id;
    UPDATE staff_loans SET status = 'settled' WHERE id = v_rep.loan_id AND status = 'active' AND amount_repaid >= principal;
  END LOOP;

  INSERT INTO audit_logs(user_id, factory_id, action, entity, entity_id, old_value, new_value)
  VALUES (v_uid, v_row.factory_id, 'post_payroll', 'payroll', p_id::text,
          jsonb_build_object('status', v_row.status), jsonb_build_object('status', 'posted', 'net_salary', v_row.net_salary));
  RETURN jsonb_build_object('posted', true);
END; $function$;

INSERT INTO public.role_permissions (role, module, action)
SELECT 'accountant'::app_role, 'payroll'::module_key, a
  FROM unnest(ARRAY['view','submit','post','cancel','export','print']::action_key[]) a
UNION ALL
SELECT 'accountant'::app_role, 'employees'::module_key, 'view'::action_key
ON CONFLICT DO NOTHING;
