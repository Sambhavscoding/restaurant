import { KitchenShell } from "@/components/KitchenShell";
import { KitchenAllergensPanel } from "@/features/kitchen/KitchenAllergensPanel";

export default function KitchenAllergensPage() {
  return (
    <KitchenShell
      title="Kitchen Allergen Verification & Availability"
      subtitle="Verify dish allergen tags before they appear in guest filters, or mark dishes sold out."
    >
      <KitchenAllergensPanel />
    </KitchenShell>
  );
}
