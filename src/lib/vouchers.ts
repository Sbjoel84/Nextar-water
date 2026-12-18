export type VoucherData = {
  bank_name: string;
  account_number: string;
  lines: { description: string; amount: number }[];
  previous_payment: number;
  deductions: number;
  category: string;
  installment: string;
  mode: string;
  cheque_number?: string;
  prepared_by: string;
};

export type LpoData = {
  requested_by: string;
  delivery_date: string;
  address: string;
  contact_person: string;
  phone: string;
  mode?: string;
  cheque_number?: string;
  items: { description: string; qty: number; uom: string; unit_price: number; amount: number }[];
  prepared_by: string;
};

export const padNumber = (n: number) => String(n).padStart(4, "0");

const ONES = [
  "",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function words(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  if (n < 1000) {
    const rest = n % 100;
    return `${ONES[Math.floor(n / 100)]} hundred${rest ? ` and ${words(rest)}` : ""}`;
  }
  const [size, name] =
    n >= 1e9 ? [1e9, "billion"] : n >= 1e6 ? [1e6, "million"] : [1e3, "thousand"];
  const rest = n % size;
  const join = rest ? (rest < 100 ? " and " : " ") : "";
  return `${words(Math.floor(n / size))} ${name}${join}${rest ? words(rest) : ""}`;
}

// 142500 -> "One hundred and forty-two thousand five hundred naira only"
export function amountInWords(amount: number): string {
  const kobo = Math.round(Math.abs(amount) * 100);
  const naira = Math.floor(kobo / 100);
  const k = kobo % 100;
  const text = `${naira ? words(naira) : "zero"} naira${k ? ` ${words(k)} kobo` : ""} only`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
