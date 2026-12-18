-- ============================================================================
-- EMPLOYEES: the remaining columns of the monthly salary sheet
-- ----------------------------------------------------------------------------
-- Staff number, sheet order, milk, bonus, weekly allowance, proposed salary
-- and days worked. Absence and salary advance are recorded per month as staff
-- deductions, alongside fines and contributions. Payroll pays the new
-- allowances (stored under "other allowances" on the payroll row) and takes
-- off days not worked.
-- ============================================================================

-- Utility allowance comes from 20260929100000, repeated here for databases
-- where that file was never run. Don't run it after this one: it would put the
-- older process_payroll() back.
ALTER TABLE public.payroll ADD COLUMN IF NOT EXISTS utilities_allowance numeric(14,2) NOT NULL DEFAULT 0;

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS utilities_allowance numeric(14,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sheet_no integer,
  ADD COLUMN IF NOT EXISTS staff_no text,
  ADD COLUMN IF NOT EXISTS milk_allowance numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bonus numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS weekly_allowance numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS proposed_salary numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS days_worked numeric(5,2) NOT NULL DEFAULT 26,
  ADD COLUMN IF NOT EXISTS total_days numeric(5,2) NOT NULL DEFAULT 26;

ALTER TABLE public.staff_deductions DROP CONSTRAINT IF EXISTS staff_deductions_kind_check;
ALTER TABLE public.staff_deductions ADD CONSTRAINT staff_deductions_kind_check
  CHECK (kind IN ('fine','contribution','absent','advance','other'));

CREATE OR REPLACE FUNCTION public.create_staff_deduction(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_factory uuid := (payload->>'factory_id')::uuid;
  v_employee uuid := (payload->>'employee_id')::uuid;
  v_kind text := payload->>'kind';
  v_label text := payload->>'label';
  v_amount numeric := (payload->>'amount')::numeric;
  v_month integer := (payload->>'period_month')::integer;
  v_year integer := (payload->>'period_year')::integer;
  v_reason text := payload->>'reason';
  v_number text; v_id uuid; v_emp employees%ROWTYPE;
BEGIN
  IF NOT public.has_permission(v_uid, 'payroll'::module_key, 'create'::action_key) THEN
    RAISE EXCEPTION 'Insufficient permissions';
  END IF;
  IF v_factory IS NULL THEN RAISE EXCEPTION 'factory_id required'; END IF;
  IF v_kind NOT IN ('fine','contribution','absent','advance','other') THEN
    RAISE EXCEPTION 'kind must be fine, contribution, absent, advance or other';
  END IF;
  IF v_label IS NULL OR btrim(v_label) = '' THEN RAISE EXCEPTION 'A label is required'; END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN RAISE EXCEPTION 'Amount must be > 0'; END IF;
  IF v_month IS NULL OR v_month < 1 OR v_month > 12 THEN RAISE EXCEPTION 'period_month must be 1-12'; END IF;
  IF v_year IS NULL THEN RAISE EXCEPTION 'period_year required'; END IF;

  SELECT * INTO v_emp FROM employees WHERE id = v_employee AND factory_id = v_factory;
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found in this factory'; END IF;

  v_number := 'DED-' || to_char(now(),'YYYYMMDD') || '-' || lpad(((floor(random()*99999))::int)::text, 5, '0');
  INSERT INTO staff_deductions(factory_id, employee_id, reference_number, kind, label, amount, period_month, period_year, reason, submitted_by)
  VALUES (v_factory, v_employee, v_number, v_kind, v_label, v_amount, v_month, v_year, v_reason, v_uid)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('id', v_id, 'reference_number', v_number);
END; $$;
GRANT EXECUTE ON FUNCTION public.create_staff_deduction(jsonb) TO authenticated;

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
    v_this := CASE
      WHEN v_loan.repayment_type = 'one_time' THEN v_loan.outstanding
      WHEN v_loan.installment_mode = 'amount' THEN LEAST(v_loan.installment_amount, v_loan.outstanding)
      ELSE LEAST(round(v_loan.principal / v_loan.installment_months, 2), v_loan.outstanding)
    END;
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
    v_this := CASE
      WHEN v_loan.repayment_type = 'one_time' THEN v_loan.outstanding
      WHEN v_loan.installment_mode = 'amount' THEN LEAST(v_loan.installment_amount, v_loan.outstanding)
      ELSE LEAST(round(v_loan.principal / v_loan.installment_months, 2), v_loan.outstanding)
    END;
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
