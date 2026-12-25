import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Field, SectionCard } from "@/components/form/Field";
import { ErrorState, PageHeader } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ApiError, api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

/** Names QuickBooks Desktop knows our accounts and items by (apps/service/models.py). */
export interface QuickBooksSettings {
  labor_rate: string;
  ar_account: string;
  labor_item: string;
  labor_account: string;
  parts_item: string;
  parts_account: string;
  item_per_part: boolean;
  tax_item: string;
  tax_account: string;
  tax_agency: string;
  tax_rate: string;
  tax_parts: boolean;
  tax_labor: boolean;
  terms: string;
  qb_class: string;
  updated_at: string;
}

const KEY = ["admin", "quickbooks"];
const URL = "/api/v1/quickbooks-settings";

type TextKey = Exclude<keyof QuickBooksSettings, "item_per_part" | "tax_parts" | "tax_labor" | "updated_at">;

const SECTIONS: { title: string; description: string; fields: { key: TextKey; label: string; hint?: string; number?: boolean }[] }[] = [
  {
    title: "Labor",
    description: "What an hour of shop or field time is billed at.",
    fields: [
      { key: "labor_rate", label: "Labor rate ($ per hour)", number: true },
      { key: "labor_item", label: "QuickBooks item for labor" },
      { key: "labor_account", label: "Income account for labor" },
    ],
  },
  {
    title: "Parts",
    description: "Parts are billed at the list price when they went on the job.",
    fields: [
      { key: "parts_item", label: "QuickBooks item for parts", hint: "Used for every part unless each part is its own item (below)." },
      { key: "parts_account", label: "Income account for parts" },
    ],
  },
  {
    title: "Sales tax",
    description: "Maine sales tax, added as its own line.",
    fields: [
      { key: "tax_rate", label: "Rate (%)", number: true },
      { key: "tax_item", label: "QuickBooks sales tax item" },
      { key: "tax_account", label: "Sales tax liability account" },
      { key: "tax_agency", label: "Tax agency (vendor)" },
    ],
  },
  {
    title: "Invoice",
    description: "The rest of the invoice.",
    fields: [
      { key: "ar_account", label: "Accounts receivable account" },
      { key: "terms", label: "Terms", hint: "Must match terms set up in QuickBooks, e.g. Net 30." },
      { key: "qb_class", label: "Class (optional)", hint: "Only if you use classes in QuickBooks." },
    ],
  },
];

export function QuickBooksPage() {
  const query = useQuery({ queryKey: KEY, queryFn: () => api<QuickBooksSettings>(URL) });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="QuickBooks"
        description="The names QuickBooks Desktop knows our accounts and items by. The final invoice file for each work order uses them, so they must match the company file exactly."
      />
      {query.isPending ? (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      ) : query.isError ? (
        <ErrorState title="Couldn't load the QuickBooks settings" onRetry={() => void query.refetch()} />
      ) : (
        <SettingsForm saved={query.data} />
      )}
    </div>
  );
}

function SettingsForm({ saved }: { saved: QuickBooksSettings }) {
  const qc = useQueryClient();
  const [form, setForm] = useState(saved);
  const save = useMutation({
    mutationFn: (body: Partial<QuickBooksSettings>) => api<QuickBooksSettings>(URL, { method: "PATCH", body }),
    onSuccess: (data) => {
      qc.setQueryData(KEY, data);
      setForm(data);
      toast.success("QuickBooks settings saved");
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = (key: TextKey) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });
  const toggle = (key: "item_per_part" | "tax_parts" | "tax_labor", label: string) => (
    <div className="flex min-h-11 items-center gap-3 text-sm font-medium">
      <Switch id={`qb-${key}`} checked={form[key]} onCheckedChange={(v) => setForm({ ...form, [key]: v })} />
      <label htmlFor={`qb-${key}`}>{label}</label>
    </div>
  );
  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        const { updated_at: _skip, ...body } = form;
        save.mutate(body);
      }}
    >
      {SECTIONS.map((section) => (
        <SectionCard key={section.title} title={section.title} description={section.description}>
          <div className="grid gap-4 sm:grid-cols-2">
            {section.fields.map((f) => (
              <Field key={f.key} id={`qb-${f.key}`} label={f.label} hint={f.hint} error={err?.fieldError(f.key)}>
                <Input
                  id={`qb-${f.key}`}
                  value={form[f.key]}
                  onChange={set(f.key)}
                  aria-invalid={Boolean(err?.fieldError(f.key))}
                  {...(f.number ? { type: "number", inputMode: "decimal" as const, min: "0", step: "0.01" } : { autoComplete: "off" })}
                />
              </Field>
            ))}
          </div>
          {section.title === "Parts" && <div className="mt-3">{toggle("item_per_part", "Each part is its own QuickBooks item (its part number)")}</div>}
          {section.title === "Sales tax" && (
            <div className="mt-3 flex flex-col">
              {toggle("tax_parts", "Charge tax on parts")}
              {toggle("tax_labor", "Charge tax on labor")}
            </div>
          )}
        </SectionCard>
      ))}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className="text-muted-foreground mr-auto text-sm">Last changed {formatDateTime(saved.updated_at)}</span>
        <Button type="button" variant="outline" disabled={!dirty} onClick={() => setForm(saved)}>
          Discard
        </Button>
        <Button type="submit" variant="cta" size="lg" disabled={!dirty || save.isPending}>
          {save.isPending && <Loader2 className="size-4 animate-spin" />} Save
        </Button>
      </div>
    </form>
  );
}
