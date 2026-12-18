-- ============================================================================
-- PAYROLL FOLLOWS THE EMPLOYEE PAGE
-- ----------------------------------------------------------------------------
-- The month's pay is the Approved salary (basic + allowances when none is
-- entered) plus milk, bonus and weekly allowance. Saving an employee now
-- recalculates their unpaid payroll for this month and last month, including
-- days worked and bank details. Paid runs and older months never change.
-- Needs 20261218110000. Safe to run more than once.
-- ============================================================================

ALTER TABLE public.payroll ADD COLUMN IF NOT EXISTS days_deduction numeric(14,2);

CREATE OR REPLACE FUNCTION public.employee_month_pay(e public.employees)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
           NULLIF(e.proposed_salary, 0),
           COALESCE(e.basic_salary,0) + COALESCE(e.housing_allowance,0) + COALESCE(e.transport_allowance,0)
         + COALESCE(e.meal_allowance,0) + COALESCE(e.medical_allowance,0) + COALESCE(e.utilities_allowance,0)
         + COALESCE(e.other_allowances,0))
       + COALESCE(e.milk_allowance,0) + COALESCE(e.bonus,0) + COALESCE(e.weekly_allowance,0);
$$;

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
  v_pay numeric;
  v_parts numeric;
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

  -- the month's pay: approved salary (or basic + allowances) plus milk, bonus, weekly
  v_pay := public.employee_month_pay(v_emp);
  v_parts := COALESCE(v_emp.basic_salary,0) + COALESCE(v_emp.housing_allowance,0) + COALESCE(v_emp.transport_allowance,0)
           + COALESCE(v_emp.meal_allowance,0) + COALESCE(v_emp.medical_allowance,0) + COALESCE(v_emp.utilities_allowance,0);
  v_gross := v_pay + v_overtime;

  -- days not worked come off the month's pay (overtime excluded)
  IF v_emp.total_days > 0 AND v_emp.days_worked < v_emp.total_days THEN
    v_days_ded := round(v_pay * (1 - v_emp.days_worked / v_emp.total_days), 2);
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
    overtime, gross_salary, paye, pension, loans, advance, other_deductions, days_deduction, net_salary,
    payment_method, status, bank_name, account_number, submitted_by, submitted_at
  ) VALUES (
    v_factory, v_employee_id, v_month, v_year,
    v_emp.basic_salary, v_emp.housing_allowance, v_emp.transport_allowance, v_emp.meal_allowance, v_emp.medical_allowance,
    COALESCE(v_emp.utilities_allowance,0), v_pay - v_parts,
    v_overtime, v_gross, v_paye, v_pension, v_loan_ded, v_advance, v_other_total, v_days_ded, v_net,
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

CREATE OR REPLACE FUNCTION public.refresh_employee_payroll(p_employee uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  e employees%ROWTYPE;
  r payroll%ROWTYPE;
  v_pay numeric; v_parts numeric; v_gross numeric; v_days numeric; v_old_days numeric; v_other numeric;
BEGIN
  SELECT * INTO e FROM employees WHERE id = p_employee;
  IF NOT FOUND THEN RETURN; END IF;
  v_pay := public.employee_month_pay(e);
  v_parts := COALESCE(e.basic_salary,0) + COALESCE(e.housing_allowance,0) + COALESCE(e.transport_allowance,0)
           + COALESCE(e.meal_allowance,0) + COALESCE(e.medical_allowance,0) + COALESCE(e.utilities_allowance,0);

  FOR r IN
    SELECT * FROM payroll
     WHERE employee_id = p_employee AND status IN ('approved', 'pending_approval')
       AND make_date(period_year, period_month, 1)
           >= (date_trunc('month', now() AT TIME ZONE 'Africa/Lagos') - interval '1 month')::date
     FOR UPDATE
  LOOP
    v_gross := v_pay + r.overtime;
    v_days := CASE WHEN e.total_days > 0 AND e.days_worked < e.total_days
                   THEN round(v_pay * (1 - e.days_worked / e.total_days), 2) ELSE 0 END;
    -- Runs made before days_deduction was stored: what is left of the other
    -- deductions after the recorded ones, up to what the days can account for.
    v_old_days := COALESCE(r.days_deduction, LEAST(
      GREATEST(r.other_deductions - COALESCE(
        (SELECT SUM(amount) FROM staff_deductions WHERE applied_payroll_id = r.id), 0), 0),
      CASE WHEN e.total_days > 0 AND e.days_worked < e.total_days
           THEN round((r.gross_salary - r.overtime) * (1 - e.days_worked / e.total_days), 2) ELSE 0 END));
    v_other := r.other_deductions - v_old_days + v_days;

    UPDATE payroll SET
      basic_salary = COALESCE(e.basic_salary,0),
      housing_allowance = COALESCE(e.housing_allowance,0),
      transport_allowance = COALESCE(e.transport_allowance,0),
      meal_allowance = COALESCE(e.meal_allowance,0),
      medical_allowance = COALESCE(e.medical_allowance,0),
      utilities_allowance = COALESCE(e.utilities_allowance,0),
      other_allowances = v_pay - v_parts,
      gross_salary = v_gross,
      other_deductions = v_other,
      days_deduction = v_days,
      net_salary = v_gross - r.paye - r.pension - r.loans - r.advance - v_other,
      bank_name = e.bank_name,
      account_number = e.account_number
     WHERE id = r.id;
  END LOOP;
END; $$;
REVOKE ALL ON FUNCTION public.refresh_employee_payroll(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.employee_to_payroll()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.refresh_employee_payroll(NEW.id);
  RETURN NULL;
END; $$;

DROP TRIGGER IF EXISTS employee_to_payroll ON public.employees;
CREATE TRIGGER employee_to_payroll AFTER UPDATE ON public.employees
  FOR EACH ROW WHEN (
    (OLD.basic_salary, OLD.housing_allowance, OLD.transport_allowance, OLD.meal_allowance,
     OLD.medical_allowance, OLD.utilities_allowance, OLD.other_allowances, OLD.milk_allowance,
     OLD.bonus, OLD.weekly_allowance, OLD.proposed_salary, OLD.days_worked, OLD.total_days,
     OLD.bank_name, OLD.account_number)
    IS DISTINCT FROM
    (NEW.basic_salary, NEW.housing_allowance, NEW.transport_allowance, NEW.meal_allowance,
     NEW.medical_allowance, NEW.utilities_allowance, NEW.other_allowances, NEW.milk_allowance,
     NEW.bonus, NEW.weekly_allowance, NEW.proposed_salary, NEW.days_worked, NEW.total_days,
     NEW.bank_name, NEW.account_number))
  EXECUTE FUNCTION public.employee_to_payroll();

-- Unpaid runs already generated catch up now.
SELECT public.refresh_employee_payroll(employee_id)
  FROM (SELECT DISTINCT employee_id FROM public.payroll WHERE status IN ('approved', 'pending_approval')) unpaid;
