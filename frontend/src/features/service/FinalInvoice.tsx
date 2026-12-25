import { CheckCircle2, CircleAlert, Download, FileText, Loader2, Undo2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { useCurrentUser } from "@/app/guards";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Field, SectionCard } from "@/components/form/Field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api";
import { formatCents, formatDate, formatDateTime, formatQty, todayISO } from "@/lib/format";
import type { WorkOrder } from "@/lib/types";

import {
  type InvoiceAmounts,
  canInvoice,
  canVoidInvoice,
  finalInvoiceFileUrl,
  useFinalInvoice,
  useMakeFinalInvoice,
  useVoidFinalInvoice,
} from "./api";

/** The final invoice: when the job is done and every part is in, the office
 * makes it. The job's held parts leave stock and Tracie downloads a file to
 * import into QuickBooks Desktop. */
export function FinalInvoice({ wo }: { wo: WorkOrder }) {
  const user = useCurrentUser();
  const [taxExempt, setTaxExempt] = useState(false);
  const [invoiceDate, setInvoiceDate] = useState(todayISO());
  const [confirming, setConfirming] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const state = useFinalInvoice(wo.id, taxExempt, !wo.is_deleted);
  const make = useMakeFinalInvoice(wo.id);
  const office = canInvoice(user.roles);

  if (wo.is_deleted || wo.status === "cancelled") return null;
  if (state.isPending) {
    return (
      <SectionCard id="final-invoice" title="Final invoice">
        <div className="flex flex-col gap-3">
          <Skeleton className="h-6" />
          <Skeleton className="h-6" />
        </div>
      </SectionCard>
    );
  }
  if (state.isError) {
    return (
      <SectionCard id="final-invoice" title="Final invoice">
        <p className="text-destructive text-sm font-semibold">Couldn't load the final invoice.</p>
      </SectionCard>
    );
  }
  const s = state.data;
  const makeError = make.error instanceof ApiError ? make.error : null;

  if (s.invoice) {
    const inv = s.invoice;
    return (
      <SectionCard
        id="final-invoice"
        title="Final invoice"
        description={`${inv.invoice_number} · ${formatDate(inv.invoice_date)} · made ${formatDateTime(inv.created_at)}${inv.created_by ? ` by ${inv.created_by}` : ""}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {inv.has_file && office && (
              <Button asChild variant="cta">
                <a href={finalInvoiceFileUrl(wo.id)} download>
                  <Download className="size-4" /> Download for QuickBooks
                </a>
              </Button>
            )}
            {canVoidInvoice(user.roles) && (
              <Button variant="ghost" onClick={() => setVoiding(true)}>
                <Undo2 className="size-4" /> Void
              </Button>
            )}
          </div>
        }
      >
        <p className="text-success mb-4 flex items-center gap-2 text-sm font-semibold">
          <CheckCircle2 className="size-[18px]" aria-hidden="true" />
          {s.internal
            ? "Done. The parts came out of stock (our own unit, so there's no customer to bill)."
            : `Invoiced to ${inv.customer_name}. The parts came out of stock and the work order is locked.`}
        </p>
        <Amounts amounts={inv} />
        {voiding && <VoidDialog woId={wo.id} number={inv.invoice_number} onClose={() => setVoiding(false)} />}
      </SectionCard>
    );
  }

  const d = s.draft;
  if (!d) return null;
  const partCount = d.lines.filter((l) => l.kind === "part").length;
  return (
    <SectionCard
      id="final-invoice"
      title="Final invoice"
      description={
        s.ready
          ? s.internal
            ? "Ready. Our own unit: the parts come out of stock, with no QuickBooks file."
            : "Ready to invoice. Check the amounts, then make it."
          : "When the work is done and every part is in, the office makes the final invoice for QuickBooks."
      }
    >
      {s.problems.length > 0 && (
        <ul className="border-warning/40 bg-warning/10 mb-4 flex flex-col gap-1.5 rounded-lg border p-3 text-sm" aria-label="Before invoicing">
          {s.problems.map((p) => (
            <li key={p} className="flex items-start gap-2">
              <CircleAlert className="text-warning mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{p}</span>
            </li>
          ))}
          {s.waiting.map((w) => (
            <li key={`${w.invoice_id}-${w.part_number}`} className="ml-6">
              <Link to={`/parts/invoices/${w.invoice_id}`} className="text-primary font-medium hover:underline">
                {w.invoice}
              </Link>
              : {formatQty(w.outstanding)} × <span className="font-mono">{w.part_number}</span> {w.description} still to come
            </li>
          ))}
        </ul>
      )}
      <Amounts amounts={d} />
      {office && (
        <div className="mt-5 grid gap-4 border-t pt-5 sm:grid-cols-[auto_12rem_1fr] sm:items-end">
          <div className="flex min-h-11 items-center gap-3 text-sm font-medium">
            <Switch id="fi-exempt" checked={taxExempt} onCheckedChange={setTaxExempt} />
            <label htmlFor="fi-exempt">Customer is tax exempt</label>
          </div>
          <Field id="fi-date" label="Invoice date" error={makeError?.fieldError("invoice_date")}>
            <Input id="fi-date" type="date" value={invoiceDate} max={todayISO()} onChange={(e) => setInvoiceDate(e.target.value)} />
          </Field>
          <div className="flex sm:justify-end">
            <Button variant="cta" size="lg" disabled={!s.ready || make.isPending} onClick={() => setConfirming(true)}>
              {make.isPending ? <Loader2 className="size-4 animate-spin" /> : <FileText className="size-4" />} Make final invoice
            </Button>
          </div>
        </div>
      )}
      {makeError && Object.keys(makeError.fields).length === 0 && <p className="text-destructive mt-3 text-sm font-semibold">{makeError.message}</p>}
      {makeError?.fieldError("work_order") && <p className="text-destructive mt-3 text-sm font-semibold">{makeError.fieldError("work_order")}</p>}
      <ConfirmDialog
        open={confirming}
        destructive={false}
        title={`Make the final invoice for ${wo.number}?`}
        description={`${formatCents(d.total)} total. ${partCount === 0 ? "No parts to take" : `${partCount} ${partCount === 1 ? "part comes" : "parts come"}`} out of stock now, and the work order is locked. An admin can void it if something's wrong.`}
        confirmLabel="Make final invoice"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          make.mutate(
            { tax_exempt: taxExempt, invoice_date: invoiceDate },
            {
              onSuccess: (r) =>
                toast.success(r.internal ? "Done. The parts came out of stock." : "Invoice made. Download it for QuickBooks."),
            },
          );
        }}
      />
    </SectionCard>
  );
}

function Amounts({ amounts }: { amounts: InvoiceAmounts }) {
  return (
    <div className="flex flex-col gap-4">
      <ul className="-my-2 divide-y" aria-label="Invoice lines">
        {amounts.lines.map((l, i) => (
          <li key={i} className="flex items-center gap-3 py-2.5 text-sm">
            <span className="bg-muted grid h-9 min-w-14 shrink-0 place-items-center rounded-md px-2 font-semibold tabular-nums">
              {l.kind === "labor" ? `${formatQty(l.quantity)}h` : `× ${formatQty(l.quantity)}`}
            </span>
            <span className="min-w-0 flex-1 truncate">{l.description}</span>
            <span className="text-muted-foreground hidden whitespace-nowrap tabular-nums sm:block">{formatCents(l.unit_price)} each</span>
            <span className="w-24 shrink-0 text-right font-semibold tabular-nums">{formatCents(l.amount)}</span>
          </li>
        ))}
      </ul>
      <dl className="ml-auto grid w-full max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1 border-t pt-3 text-sm tabular-nums">
        <dt className="text-muted-foreground">Labor ({formatQty(amounts.labor_hours)} h at {formatCents(amounts.labor_rate)})</dt>
        <dd className="text-right">{formatCents(amounts.labor_amount)}</dd>
        <dt className="text-muted-foreground">Parts</dt>
        <dd className="text-right">{formatCents(amounts.parts_amount)}</dd>
        <dt className="text-muted-foreground">{amounts.tax_exempt ? "Sales tax (exempt)" : `Maine sales tax (${formatQty(amounts.tax_rate)}%)`}</dt>
        <dd className="text-right">{formatCents(amounts.tax)}</dd>
        <dt className="text-base font-bold">Total</dt>
        <dd className="text-right text-base font-bold">{formatCents(amounts.total)}</dd>
      </dl>
    </div>
  );
}

function VoidDialog({ woId, number, onClose }: { woId: string; number: string; onClose: () => void }) {
  const voidIt = useVoidFinalInvoice(woId);
  const [reason, setReason] = useState("");
  const error = voidIt.error instanceof ApiError ? voidIt.error : null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Void the final invoice for {number}?</DialogTitle>
          <DialogDescription>
            The parts go back to being held for the job and the work order can change again. If it was already imported into QuickBooks, void it
            there too.
          </DialogDescription>
        </DialogHeader>
        <Field id="void-reason" label="Why" error={error?.fieldError("reason")}>
          <Textarea id="void-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Keep it
          </Button>
          <Button
            variant="destructive"
            disabled={!reason.trim() || voidIt.isPending}
            onClick={() =>
              voidIt.mutate(
                { reason },
                {
                  onSuccess: () => {
                    toast.success("Final invoice voided. The parts are held for the job again.");
                    onClose();
                  },
                },
              )
            }
          >
            {voidIt.isPending && <Loader2 className="size-4 animate-spin" />} Void invoice
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
