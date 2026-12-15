import { GuestShell } from "@/components/GuestShell";
import { TapMenuPanel } from "@/features/ordering/TapMenuPanel";

export default function TableMenuPage() {
  return (
    <GuestShell
      title="Menu"
      subtitle="Browse dishes, filter by dietary & verified allergens, and order"
    >
      <TapMenuPanel />
    </GuestShell>
  );
}
