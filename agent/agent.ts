import { createGroq } from "@ai-sdk/groq";
import { defineAgent } from "eve";
import { mockModel } from "eve/evals";
import { aiModel, resolveGroqKey } from "./lib/extract.ts";

const groqKey = resolveGroqKey();

export default defineAgent({
  modelContextWindowTokens: 64_000,
  model:
    process.env.ZAIKA_OFFLINE === "1" || !groqKey
      ? mockModel(({ lastUserMessage, toolResults, userMessageCount }) => {
          if (toolResults.length < userMessageCount) {
            const lower = (lastUserMessage ?? "").toLowerCase();
            if (lower.includes("aaj veg mein kya")) {
              return { toolCalls: [{ name: "menu_stock", input: {} }] };
            }
            if (
              lower.includes("1 roti kam karo aur 2 galouti add karo")
            ) {
              return {
                toolCalls: [
                  {
                    name: "order",
                    input: {
                      edits: [
                        { action: "remove", target: "roti", quantity: 1 },
                        {
                          action: "add",
                          lines: [{ dish: "galouti", qty: 2 }],
                        },
                      ],
                    },
                  },
                ],
              };
            }
            if (lower.includes("wahi purana wala")) {
              return {
                toolCalls: [
                  {
                    name: "order",
                    input: { intent: "repeat_last", time: "9:30 pm" },
                  },
                ],
              };
            }
            return { toolCalls: [{ name: "order", input: {} }] };
          }
          const latest = toolResults.at(-1);
          if (latest?.name === "menu_stock") {
            return `Live stock check: ${String(latest.output)}`;
          }
          return String(latest?.output);
        })
      : createGroq({ apiKey: groqKey })(aiModel()),
});
