import { AiChatPanel } from "@/features/ai-chat/AiChatPanel";

export default function TableChatPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Menu Chat Assistant</h1>
        <p>Browse and propose dishes in English, Hindi, Hinglish, or Bengali. Every cart change requires your confirmation.</p>
      </header>
      <AiChatPanel />
    </main>
  );
}
