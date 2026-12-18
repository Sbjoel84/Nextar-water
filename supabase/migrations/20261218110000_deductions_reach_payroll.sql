-- ============================================================================
-- DEDUCTIONS ALWAYS REACH THE PAYROLL
-- ----------------------------------------------------------------------------
-- process_payroll() takes what is approved at the moment a run is generated.
-- These keep an unpaid run up to date when something changes afterwards:
--   * a fine, contribution, absence or advance approved for that month is added
--   * a newly approved loan puts its first repayment on the latest unpaid run
--   * a cancelled loan comes off it
-- A loan is also never scheduled for more than is still owed, counting
-- repayments already sitting on unpaid runs.
-- Pending (unapproved) records are not deducted. Paid runs never change.
-- Safe to run more than once.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.staff_loan_due(p_loan public.staff_loans)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT GREATEST(LEAST(
    CASE
      WHEN p_loan.repayment_type = 'one_time' THEN p_loan.principal
      WHEN p_loan.installment_mode = 'amount' THEN p_loan.installment_amount
      ELSE round(p_loan.principal / p_loan.installment_months, 2)
    END,
    p_loan.principal - p_loan.amount_repaid - COALESCE((
      SELECT SUM(amount) FROM staff_loan_repayments
       WHERE loan_id = p_loan.id AND status = 'scheduled'), 0)
  ), 0);
$$;
REVOKE ALL ON FUNCTION public.staff_loan_due(public.staff_loans) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.process_payroll(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_factory uuid := (payload->>'factory_id')::uuid;
  v_employee_id uuid := (payload->>'employee_id')::uuid;
  v_month int := (payload->>'period_month')::int;
  v_year int := (payload->>'period_year')::int;
  v_overtime numeric := COALESCE((payload->>'overtime')::numeric, 0);
  v_paye numeric := COALESCE((payload->>'paye')::numeric, 0);
  v_pension numeric := COALESCE((payload->>'pension')::numeric, 0);
  v_advance numeric := COALESCE((payload->>'advance')::numeric, 0);
  v_manual_other numeric := COALESCE((payload->>'other_deductions')::numeric, 0);
  v_method payment_method := COALESCE((payload->>'payment_method')::payment_method, 'transfer');
  v_emp employees%ROWTYPE;
  v_gross numeric; v_net numeric; v_id uuid;
  v_loan staff_loans%ROWTYPE;
  v_this numeric;
  v_loan_ded numeric := 0;
  v_adj_ded numeric := 0;
  v_extras numeric;
  v_days_ded numeric := 0;
  v_other_total numeric;
BEGIN
  IF NOT public.has_permission(v_uid, 'payroll'::module_key, 'submit'::action_key) THEN RAISE EXCEPTION 'Insufficient permissions'; END IF;
  IF v_factory IS NULL THEN RAISE EXCEPTION 'factory_id required'; END IF;
  IF v_month IS NULL OR v_month < 1 OR v_month > 12 THEN RAISE EXCEPTION 'period_month must be 1-12'; END IF;
  IF v_year IS NULL THEN RAISE EXCEPTION 'period_year required'; END IF;

  SELECT * INTO v_emp FROM employees WHERE id = v_employee_id AND factory_id = v_factory;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found in this factory'; END IF;

  IF EXISTS (
    SELECT 1 FROM payroll
    WHERE employee_id = v_employee_id AND period_month = v_month AND period_year = v_year
      AND status IN ('pending_approval','approved','posted')
  ) THEN
    RAISE EXCEPTION 'A payroll run for this employee and period already exists';
  END IF;

  v_extras := COALESCE(v_emp.milk_allowance,0) + COALESCE(v_emp.bonus,0) + COALESCE(v_emp.weekly_allowance,0);

  v_gross := v_emp.basic_salary + COALESCE(v_emp.housing_allowance,0) + COALESCE(v_emp.transport_allowance,0)
           + COALESCE(v_emp.meal_allowance,0) + COALESCE(v_emp.medical_allowance,0) + COALESCE(v_emp.utilities_allowance,0)
           + COALESCE(v_emp.other_allowances,0) + v_extras + v_overtime;

  -- days not worked come off the month's pay (overtime excluded)
  IF v_emp.total_days > 0 AND v_emp.days_worked < v_emp.total_days THEN
    v_days_ded := round((v_gross - v_overtime) * (1 - v_emp.days_worked / v_emp.total_days), 2);
  END IF;

  -- loan repayment slice for this period (active loans with a balance)
  FOR v_loan IN
    SELECT * FROM staff_loans
    WHERE employee_id = v_employee_id AND status = 'active' AND (principal - amount_repaid) > 0
    ORDER BY disbursed_on
    FOR UPDATE
  LOOP
    v_this := public.staff_loan_due(v_loan);
    IF v_this > 0 THEN
      v_loan_ded := v_loan_ded + v_this;
    END IF;
  END LOOP;

  -- approved fines / contributions for this period
  SELECT COALESCE(SUM(amount), 0) INTO v_adj_ded
  FROM staff_deductions
  WHERE employee_id = v_employee_id AND period_month = v_month AND period_year = v_year AND status = 'approved';

  v_other_total := v_manual_other + v_adj_ded + v_days_ded;
  v_net := v_gross - v_paye - v_pension - v_loan_ded - v_advance - v_other_total;

  INSERT INTO payroll(
    factory_id, employee_id, period_month, period_year,
    basic_salary, housing_allowance, transport_allowance, meal_allowance, medical_allowance, utilities_allowance, other_allowances,
    overtime, gross_salary, paye, pension, loans, advance, other_deductions, net_salary,
    payment_method, status, bank_name, account_number, submitted_by, submitted_at
  ) VALUES (
    v_factory, v_employee_id, v_month, v_year,
    v_emp.basic_salary, v_emp.housing_allowance, v_emp.transport_allowance, v_emp.meal_allowance, v_emp.medical_allowance,
    COALESCE(v_emp.utilities_allowance,0), COALESCE(v_emp.other_allowances,0) + v_extras,
    v_overtime, v_gross, v_paye, v_pension, v_loan_ded, v_advance, v_other_total, v_net,
    v_method, 'pending_approval', v_emp.bank_name, v_emp.account_number, v_uid, now()
  ) RETURNING id INTO v_id;

  -- schedule the loan repayments against this run
  FOR v_loan IN
    SELECT * FROM staff_loans
    WHERE employee_id = v_employee_id AND status = 'active' AND (principal - amount_repaid) > 0
    ORDER BY disbursed_on
  LOOP
    v_this := public.staff_loan_due(v_loan);
    IF v_this > 0 THEN
      INSERT INTO staff_loan_repayments(loan_id, factory_id, payroll_id, period_month, period_year, amount, status, created_by)
      VALUES (v_loan.id, v_factory, v_id, v_month, v_year, v_this, 'scheduled', v_uid);
    END IF;
  END LOOP;

  -- stamp the fines / contributions applied to this run
  UPDATE staff_deductions SET status = 'applied', applied_payroll_id = v_id
  WHERE employee_id = v_employee_id AND period_month = v_month AND period_year = v_year AND status = 'approved';

  PERFORM public.record_workflow_action('payroll', v_id, 'submit', NULL, 'pending_approval', NULL);
  RETURN jsonb_build_object('id', v_id, 'gross_salary', v_gross, 'net_salary', v_net,
                            'loan_deduction', v_loan_ded, 'adjustment_deduction', v_adj_ded,
                            'manual_other_deduction', v_manual_other);
END; $$;
GRANT EXECUTE ON FUNCTION public.process_payroll(jsonb) TO authenticated;

-- ---------- fines, contributions, absences, advances ----------
CREATE OR REPLACE FUNCTION public.deduction_to_payroll()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_run uuid;
BEGIN
  IF NEW.status <> 'approved' THEN RETURN NEW; END IF;
  SELECT id INTO v_run FROM payroll
   WHERE employee_id = NEW.employee_id AND period_month = NEW.period_month
     AND period_year = NEW.period_year AND status = 'approved'
   LIMIT 1 FOR UPDATE;
  IF v_run IS NULL THEN RETURN NEW; END IF;

  UPDATE payroll SET other_deductions = other_deductions + NEW.amount,
                     net_salary = net_salary - NEW.amount
   WHERE id = v_run;
  NEW.status := 'applied';
  NEW.applied_payroll_id := v_run;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS deduction_to_payroll ON public.staff_deductions;
CREATE TRIGGER deduction_to_payroll BEFORE INSERT OR UPDATE OF status ON public.staff_deductions
  FOR EACH ROW EXECUTE FUNCTION public.deduction_to_payroll();

-- ---------- a loan approved after the run was generated ----------
CREATE OR REPLACE FUNCTION public.loan_to_payroll()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_run payroll%ROWTYPE; v_due numeric;
BEGIN
  SELECT * INTO v_run FROM payroll
   WHERE employee_id = NEW.employee_id AND status = 'approved'
     AND make_date(period_year, period_month, 1) >= date_trunc('month', NEW.disbursed_on)
   ORDER BY period_year DESC, period_month DESC
   LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  v_due := public.staff_loan_due(NEW);
  IF v_due <= 0 THEN RETURN NEW; END IF;

  INSERT INTO staff_loan_repayments(loan_id, factory_id, payroll_id, period_month, period_year, amount, status, created_by)
  VALUES (NEW.id, NEW.factory_id, v_run.id, v_run.period_month, v_run.period_year, v_due, 'scheduled', auth.uid());
  UPDATE payroll SET loans = loans + v_due, net_salary = net_salary - v_due WHERE id = v_run.id;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS loan_to_payroll ON public.staff_loans;
CREATE TRIGGER loan_to_payroll AFTER UPDATE OF status ON public.staff_loans
  FOR EACH ROW WHEN (OLD.status = 'pending' AND NEW.status = 'active')
  EXECUTE FUNCTION public.loan_to_payroll();

-- ---------- a repayment removed from a run that is still unpaid ----------
CREATE OR REPLACE FUNCTION public.repayment_off_payroll()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE payroll SET loans = loans - OLD.amount, net_salary = net_salary + OLD.amount
   WHERE id = OLD.payroll_id AND status = 'approved';
  RETURN OLD;
END; $$;

DROP TRIGGER IF EXISTS repayment_off_payroll ON public.staff_loan_repayments;
CREATE TRIGGER repayment_off_payroll AFTER DELETE ON public.staff_loan_repayments
  FOR EACH ROW EXECUTE FUNCTION public.repayment_off_payroll();

-- anything already approved that missed an unpaid run
UPDATE public.staff_deductions SET status = 'approved' WHERE status = 'approved';
