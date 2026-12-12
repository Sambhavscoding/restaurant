import "dotenv/config";
import { callSarvamChatCompletion, SarvamClientError } from "./sarvam-client.js";

const TEST_PROMPTS: Array<{ language: string; message: string }> = [
  {
    language: "Hindi",
    message: "नमस्ते! आज आपके पास कौन-कौन सी शाकाहारी डिश उपलब्ध हैं?",
  },
  {
    language: "Hinglish",
    message: "Bhaiya, 2 plate paneer tikka aur ek butter naan ka kitna time lagega?",
  },
  {
    language: "Bengali",
    message: "নমস্কার! আজকের স্পেশাল খাবার কী আছে একটু বলবেন?",
  },
  {
    language: "English",
    message: "Hi! Could you recommend a popular starter and a mild main course?",
  },
];

async function main(): Promise<void> {
  const apiKey = process.env.SARVAM_API_KEY?.trim();
  if (!apiKey) {
    console.error("SARVAM_API_KEY is not set. Smoke test skipped.");
    process.exitCode = 1;
    return;
  }

  for (const item of TEST_PROMPTS) {
    console.log(`\n=== ${item.language} ===`);
    const result = await callSarvamChatCompletion(
      {
        messages: [{ role: "user", content: item.message }],
      },
      { apiKey }
    );
    console.log(`Reply: ${result.message.content ?? "(no text content)"}`);
    console.log(`Finish reason: ${result.finishReason ?? "null"}`);
    console.log(`Latency: ${result.latencyMs} ms`);
    console.log(
      `Tokens: prompt=${result.usage.promptTokens}, completion=${result.usage.completionTokens}, total=${result.usage.totalTokens}`
    );
  }
}

main().catch((err) => {
  if (err instanceof SarvamClientError) {
    console.error(`SarvamClientError [${err.code}]: ${err.message}`);
  } else {
    console.error("Unexpected smoke test error:", err instanceof Error ? err.message : err);
  }
  process.exitCode = 1;
});
