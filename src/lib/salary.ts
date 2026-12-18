type Money = number | string | null | undefined;
export type PayFields = {
  basic_salary?: Money;
  housing_allowance?: Money;
  transport_allowance?: Money;
  meal_allowance?: Money;
  medical_allowance?: Money;
  utilities_allowance?: Money;
  other_allowances?: Money;
  milk_allowance?: Money;
  bonus?: Money;
  weekly_allowance?: Money;
  proposed_salary?: Money;
};

const n = (v: Money) => Number(v ?? 0);

// The month's pay, the same rule as employee_month_pay() in the database: the
// approved salary (basic + allowances when none is entered), plus milk, bonus
// and weekly allowance.
export function monthPay(e: PayFields) {
  const parts =
    n(e.basic_salary) +
    n(e.housing_allowance) +
    n(e.transport_allowance) +
    n(e.meal_allowance) +
    n(e.medical_allowance) +
    n(e.utilities_allowance) +
    n(e.other_allowances);
  return (n(e.proposed_salary) || parts) + n(e.milk_allowance) + n(e.bonus) + n(e.weekly_allowance);
}
