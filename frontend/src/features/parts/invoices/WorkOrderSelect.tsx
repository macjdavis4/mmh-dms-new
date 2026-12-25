import { NativeSelect } from "@/components/form/Field";
import { useWorkOrders } from "@/features/service/api";

/** Optional: which open work order a supplier invoice line was ordered for. */
export function WorkOrderSelect({
  id,
  value,
  current,
  onChange,
  invalid,
}: {
  id: string;
  value: string | null;
  /** The number of the work order already set (it may no longer be open). */
  current?: string | null;
  onChange: (id: string | null, number: string | null) => void;
  invalid?: boolean;
}) {
  const open = useWorkOrders({ scope: "open", q: "", mine: false }, 1, 200);
  const rows = open.data?.results ?? [];
  const options = rows.map((wo) => ({
    value: wo.id,
    label: [wo.number, wo.customer_name || "Our stock", `${wo.unit_summary.make} ${wo.unit_summary.model}`.trim()].filter(Boolean).join(" · "),
  }));
  if (value && current && !rows.some((wo) => wo.id === value)) options.unshift({ value, label: current });
  return (
    <NativeSelect
      id={id}
      value={value ?? ""}
      invalid={invalid}
      onChange={(v) => onChange(v || null, v ? (rows.find((wo) => wo.id === v)?.number ?? current ?? null) : null)}
      placeholder={open.isPending ? "Loading work orders…" : "None (into stock)"}
      options={options}
    />
  );
}
