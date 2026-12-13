import { createGroq } from "@ai-sdk/groq";
import { defineAgent } from "eve";
import { mockModel } from "eve/evals";
import { aiModel, resolveGroqKey } from "./lib/extract.ts";

const groqKey = resolveGroqKey();

export default defineAgent({
  modelContextWindowTokens: 64_000,
  model:
    process.env.ZAIKA_OFFLINE === "1" || !groqKey
      ? mockModel(({ toolResults, userMessageCount }) => {
          if (toolResults.length < userMessageCount)
            return { toolCalls: [{ name: "order", input: {} }] };
          return String(toolResults.at(-1)?.output);
        })
      : createGroq({ apiKey: groqKey })(aiModel()),
});
