import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useDebounced } from "@/hooks/useDebounced";
import { api, type Paginated } from "@/lib/api";
import { hasAnyRole } from "@/lib/roles";
import type { LaborLine, Mechanic, Role, WorkOrder, WorkOrderRow } from "@/lib/types";

const BASE = "/api/v1/work-orders";

export const woKeys = {
  all: ["work-orders"] as const,
  list: (params: string) => ["work-orders", "list", params] as const,
  detail: (id: string) => ["work-orders", "detail", id] as const,
  finalInvoice: (id: string) => ["work-orders", "final-invoice", id] as const,
};

// --- Final invoice (QuickBooks) ----------------------------------------------------------

/** Make the final invoice and download the QuickBooks file (the office). */
export const canInvoice = (roles: readonly Role[]) => hasAnyRole(roles, ["admin", "sales", "parts"]);
/** Undo a final invoice. */
export const canVoidInvoice = (roles: readonly Role[]) => hasAnyRole(roles, ["admin"]);

export interface InvoiceLineAmount {
  kind: "labor" | "part";
  description: string;
  quantity: string;
  unit_price: string;
  amount: string;
  taxable: boolean;
}

export interface InvoiceAmounts {
  labor_hours: string;
  labor_rate: string;
  labor_amount: string;
  parts_amount: string;
  tax_exempt: boolean;
  tax_rate: string;
  tax: string;
  total: string;
  lines: InvoiceLineAmount[];
}

export interface FinalInvoiceState {
  invoiced: boolean;
  /** Our own stock: no customer to bill, so no QuickBooks file. */
  internal: boolean;
  ready: boolean;
  problems: string[];
  waiting: { invoice: string; invoice_id: string; part_number: string; description: string; outstanding: string }[];
  invoice:
    | (InvoiceAmounts & {
        id: string;
        invoice_number: string;
        invoice_date: string;
        customer_name: string;
        has_file: boolean;
        created_at: string;
        created_by: string;
      })
    | null;
  draft: (InvoiceAmounts & { taxable_amount: string }) | null;
}

export function useFinalInvoice(id: string, taxExempt: boolean, enabled = true) {
  return useQuery({
    queryKey: [...woKeys.finalInvoice(id), taxExempt],
    queryFn: () => api<FinalInvoiceState>(`/api/v1/work-orders/${id}/final-invoice${taxExempt ? "?tax_exempt=1" : ""}`),
    enabled,
  });
}

function useInvoiceMutation<T>(id: string, path: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: T) => api<FinalInvoiceState>(`/api/v1/work-orders/${id}/${path}`, { method: "POST", body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: woKeys.finalInvoice(id) });
      void qc.invalidateQueries({ queryKey: woKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: ["parts"] });
      void qc.invalidateQueries({ queryKey: ["stock"] });
    },
  });
}

export const useMakeFinalInvoice = (id: string) =>
  useInvoiceMutation<{ tax_exempt: boolean; invoice_date: string }>(id, "final-invoice");
export const useVoidFinalInvoice = (id: string) => useInvoiceMutation<{ reason: string }>(id, "final-invoice/void");

export const finalInvoiceFileUrl = (id: string) => `/api/v1/work-orders/${id}/final-invoice/iif`;

// Mirrors apps/service/views.py (the server enforces it).
export const canEditWorkOrders = (roles: readonly Role[]) => hasAnyRole(roles, ["admin", "service"]);

export interface WorkOrderFilters {
  scope: "open" | "completed" | "cancelled" | "all";
  q: string;
  mine: boolean;
  unit?: string;
}

export function useWorkOrders(filters: WorkOrderFilters, page = 1, pageSize = 50) {
  const q = useDebounced(filters.q.trim());
  const params = new URLSearchParams({ scope: filters.scope, page: String(page), page_size: String(pageSize) });
  if (q) params.set("q", q);
  if (filters.mine) params.set("assigned", "me");
  if (filters.unit) params.set("unit", filters.unit);
  return useQuery({
    queryKey: woKeys.list(params.toString()),
    queryFn: () => api<Paginated<WorkOrderRow>>(`${BASE}?${params.toString()}`),
    placeholderData: keepPreviousData,
  });
}

export function useWorkOrder(id: string) {
  return useQuery({ queryKey: woKeys.detail(id), queryFn: () => api<WorkOrder>(`${BASE}/${id}`) });
}

export function useWorkOrderCounts(enabled = true) {
  return useQuery({
    queryKey: ["work-orders", "counts"],
    queryFn: () => api<{ open: number; mine: number; on_hold: number }>(`${BASE}/counts`),
    enabled,
  });
}

export function useMechanics() {
  return useQuery({
    queryKey: ["work-orders", "mechanics"],
    queryFn: () => api<Mechanic[]>(`${BASE}/mechanics`),
    staleTime: 5 * 60_000,
  });
}

function useRefresh() {
  const qc = useQueryClient();
  return (wo?: WorkOrder) => {
    if (wo) qc.setQueryData(woKeys.detail(wo.id), wo);
    void qc.invalidateQueries({ queryKey: woKeys.all });
    void qc.invalidateQueries({ queryKey: ["units"] }); // hours and service history
    void qc.invalidateQueries({ queryKey: ["maintenance-plans"] }); // completing marks a plan done
  };
}

export function useSaveWorkOrder(id?: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<WorkOrder>(id ? `${BASE}/${id}` : BASE, { method: id ? "PATCH" : "POST", body }),
    onSuccess: (wo) => refresh(wo),
  });
}

export function useSetStatus(id: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: { status: string; reason?: string }) => api<WorkOrder>(`${BASE}/${id}/status`, { method: "POST", body }),
    onSuccess: (wo) => refresh(wo),
  });
}

export function useAddLabor(id: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: { mechanic: string; work_date: string; hours: string; description: string }) =>
      api<LaborLine>(`${BASE}/${id}/labor`, { method: "POST", body }),
    onSuccess: () => refresh(),
  });
}

export function useLaborAction() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ lineId, restore }: { lineId: string; restore?: boolean }) =>
      restore
        ? api<LaborLine>(`/api/v1/labor/${lineId}/restore`, { method: "POST" })
        : api<null>(`/api/v1/labor/${lineId}`, { method: "DELETE" }),
    onSuccess: () => refresh(),
  });
}
