import { KitchenShell } from "@/components/KitchenShell";
import { KitchenShellPanel } from "@/features/kitchen/KitchenShellPanel";

export default function KitchenPage() {
  return (
    <KitchenShell
      title="Shared Kitchen Queue"
      subtitle="Live kitchen queue status, order progression, and prep updates."
    >
      <KitchenShellPanel />
    </KitchenShell>
  );
}
