import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileDown, Printer } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { generateBankSchedulePdf, type PdfAction } from "@/lib/pdf";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type BankRow = { name: string; account_number: string; net_pay: number; bank: string };

// "Gtb" and "GTB " are the same bank.
const bankKey = (bank: string) => bank.trim().toUpperCase();

export function BankScheduleDialog({
  factoryId,
  company,
  period,
  rows,
}: {
  factoryId: string;
  company: Parameters<typeof generateBankSchedulePdf>[0]["company"];
  period: string;
  rows: BankRow[];
}) {
  const qc = useQueryClient();
  // Only what has been typed here; everything else shows the saved code.
  const [typed, setTyped] = useState<Record<string, string>>({});

  const saved = useQuery({
    queryKey: ["bank-sort-codes", factoryId],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bank_sort_codes")
        .select("bank_name,sort_code")
        .eq("factory_id", factoryId);
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((r) => [r.bank_name, r.sort_code]));
    },
  });

  const banks = [...new Set(rows.map((r) => bankKey(r.bank)).filter(Boolean))].sort();
  const codeFor = (bank: string) => typed[bank] ?? saved.data?.[bank] ?? "";

  const produce = useMutation({
    mutationFn: async (action: PdfAction) => {
      // Remember the codes, but print even if they can't be saved.
      const changed = Object.entries(typed).filter(
        ([b, v]) => v.trim() !== (saved.data?.[b] ?? ""),
      );
      const filled = changed.filter(([, v]) => v.trim());
      const cleared = changed.filter(([, v]) => !v.trim()).map(([b]) => b);
      let problem = "";
      if (filled.length) {
        const { error } = await supabase.from("bank_sort_codes").upsert(
          filled.map(([bank_name, v]) => ({
            factory_id: factoryId,
            bank_name,
            sort_code: v.trim(),
            updated_at: new Date().toISOString(),
          })),
        );
        if (error) problem = error.message;
      }
      if (cleared.length) {
        const { error } = await supabase
          .from("bank_sort_codes")
          .delete()
          .eq("factory_id", factoryId)
          .in("bank_name", cleared);
        if (error) problem = error.message;
      }
      if (problem) toast.warning("Sort codes were not saved", { description: problem });
      else qc.invalidateQueries({ queryKey: ["bank-sort-codes", factoryId] });

      await generateBankSchedulePdf(
        {
          company,
          period,
          rows: rows.map((r) => ({ ...r, sort_code: codeFor(bankKey(r.bank)).trim() })),
        },
        action,
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <DialogContent className="max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Bank schedule — {period}</DialogTitle>
      </DialogHeader>
      <p className="text-sm text-muted-foreground">
        Enter the sort code beside each bank. It is saved and filled in next time.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Bank name</TableHead>
            <TableHead className="text-right">Staff</TableHead>
            <TableHead>Sort code</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {banks.map((bank) => (
            <TableRow key={bank}>
              <TableCell className="font-medium">{bank}</TableCell>
              <TableCell className="text-right">
                {rows.filter((r) => bankKey(r.bank) === bank).length}
              </TableCell>
              <TableCell>
                <Input
                  className="h-8"
                  inputMode="numeric"
                  aria-label={`Sort code for ${bank}`}
                  value={codeFor(bank)}
                  disabled={saved.isLoading}
                  onChange={(e) => setTyped((t) => ({ ...t, [bank]: e.target.value }))}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <DialogFooter className="gap-2">
        <Button
          variant="outline"
          className="gap-2"
          disabled={saved.isLoading || produce.isPending}
          onClick={() => produce.mutate("download")}
        >
          <FileDown className="h-4 w-4" /> Download
        </Button>
        <Button
          className="gap-2"
          disabled={saved.isLoading || produce.isPending}
          onClick={() => produce.mutate("print")}
        >
          <Printer className="h-4 w-4" /> Print
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
