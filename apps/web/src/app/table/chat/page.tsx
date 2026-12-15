import { GuestShell } from "@/components/GuestShell";
import { AiChatPanel } from "@/features/ai-chat/AiChatPanel";

export default function TableChatPage() {
  return (
    <GuestShell
      title="Menu Assistant"
      subtitle="Ask in English, Hindi, Hinglish, or Bengali"
    >
      <AiChatPanel />
    </GuestShell>
  );
}
