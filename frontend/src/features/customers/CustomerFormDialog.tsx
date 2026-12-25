import { Loader2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { Field, NativeSelect } from "@/components/form/Field";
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
import { Textarea } from "@/components/ui/textarea";
import { FormError } from "@/features/auth/FormError";
import { ApiError } from "@/lib/api";
import type { Customer } from "@/lib/types";

import { type CustomerInput, useSaveCustomer } from "./api";

export function CustomerFormDialog({ customer, onClose }: { customer?: Customer; onClose: () => void }) {
  const navigate = useNavigate();
  const save = useSaveCustomer(customer?.id);
  const [form, setForm] = useState<CustomerInput>(() => {
    // Older individual records only have the filing name: offer it split at the
    // last space, for the user to check.
    const split = customer?.kind === "individual" && !customer.first_name && !customer.last_name;
    const at = split ? customer.name.lastIndexOf(" ") : -1;
    return {
      name: customer?.name ?? "",
      kind: customer?.kind ?? "business",
      first_name: split ? (at > 0 ? customer.name.slice(0, at) : "") : (customer?.first_name ?? ""),
      last_name: split ? (at > 0 ? customer.name.slice(at + 1) : customer.name) : (customer?.last_name ?? ""),
      contact_first_name: "",
      contact_last_name: "",
      account_number: customer?.account_number ?? "",
      phone: customer?.phone ?? "",
      email: customer?.email ?? "",
      website: customer?.website ?? "",
      notes: customer?.notes ?? "",
    };
  });
  const [submitted, setSubmitted] = useState(false);
  const server = save.error instanceof ApiError ? save.error : null;
  const isBusiness = form.kind === "business";
  const errors = {
    name: isBusiness && submitted && !form.name.trim() ? "Enter the business name." : server?.fieldError("name"),
    first_name: !isBusiness && submitted && !form.first_name.trim() ? "Enter their first name." : server?.fieldError("first_name"),
    last_name: !isBusiness && submitted && !form.last_name.trim() ? "Enter their last name." : server?.fieldError("last_name"),
  };
  const valid = isBusiness ? !!form.name.trim() : !!form.first_name.trim() && !!form.last_name.trim();
  const set = (key: keyof CustomerInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  function body(): Partial<CustomerInput> {
    const { name, first_name, last_name, contact_first_name, contact_last_name, ...rest } = form;
    if (isBusiness) {
      return customer ? { ...rest, name } : { ...rest, name, contact_first_name, contact_last_name };
    }
    return { ...rest, first_name, last_name };
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold">{customer ? `Edit ${customer.name}` : "Add a customer"}</DialogTitle>
          <DialogDescription>Contacts and addresses can be added on the customer's page.</DialogDescription>
        </DialogHeader>
        <form
          id="customer-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(true);
            if (!valid) return;
            save.mutate(body(), {
              onSuccess: (saved) => {
                toast.success(customer ? "Changes saved" : `${saved.name} was added`);
                onClose();
                if (!customer) void navigate(`/customers/${saved.id}`);
              },
            });
          }}
        >
          {server && Object.keys(server.fields).length === 0 && <FormError error={server} />}
          <Field id="c-kind" label="Type">
            <NativeSelect
              id="c-kind"
              value={form.kind}
              onChange={(v) => setForm((f) => ({ ...f, kind: v as CustomerInput["kind"] }))}
              options={[
                { value: "business", label: "Business" },
                { value: "individual", label: "Individual" },
              ]}
            />
          </Field>
          {isBusiness ? (
            <>
              <Field id="c-name" label="Business name" error={errors.name}>
                <Input id="c-name" value={form.name} onChange={set("name")} aria-invalid={!!errors.name} autoComplete="off" />
              </Field>
              {customer ? (
                <p className="text-sm text-muted-foreground">People at this business are kept under Contacts on its page.</p>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id="c-contact-first" label="Contact first name (optional)">
                    <Input id="c-contact-first" value={form.contact_first_name} onChange={set("contact_first_name")} autoComplete="off" />
                  </Field>
                  <Field id="c-contact-last" label="Contact last name (optional)">
                    <Input id="c-contact-last" value={form.contact_last_name} onChange={set("contact_last_name")} autoComplete="off" />
                  </Field>
                </div>
              )}
            </>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="c-first" label="First name" error={errors.first_name}>
                <Input id="c-first" value={form.first_name} onChange={set("first_name")} aria-invalid={!!errors.first_name} autoComplete="off" />
              </Field>
              <Field id="c-last" label="Last name" error={errors.last_name}>
                <Input id="c-last" value={form.last_name} onChange={set("last_name")} aria-invalid={!!errors.last_name} autoComplete="off" />
              </Field>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="c-acct" label="Account number (optional)" error={server?.fieldError("account_number")}>
              <Input id="c-acct" value={form.account_number} onChange={set("account_number")} autoComplete="off" />
            </Field>
            <Field id="c-phone" label="Phone">
              <Input id="c-phone" type="tel" value={form.phone} onChange={set("phone")} autoComplete="off" />
            </Field>
            <Field id="c-email" label="Email" error={server?.fieldError("email")}>
              <Input id="c-email" type="email" value={form.email} onChange={set("email")} autoComplete="off" />
            </Field>
          </div>
          <Field id="c-web" label="Website">
            <Input id="c-web" value={form.website} onChange={set("website")} autoComplete="off" />
          </Field>
          <Field id="c-notes" label="Notes">
            <Textarea id="c-notes" rows={3} value={form.notes} onChange={set("notes")} />
          </Field>
        </form>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="customer-form" variant="cta" disabled={save.isPending}>
            {save.isPending && <Loader2 className="size-4 animate-spin" />}
            {customer ? "Save changes" : "Add customer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
