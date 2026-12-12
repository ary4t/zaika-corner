import { defineAgent } from "eve";
import { mockModel } from "eve/evals";

export default defineAgent({
  modelContextWindowTokens: 64_000,
  model:
    process.env.ZAIKA_OFFLINE === "1"
      ? mockModel(({ toolResults, userMessageCount }) => {
          if (toolResults.length < userMessageCount)
            return { toolCalls: [{ name: "order", input: {} }] };
          return String(toolResults.at(-1)?.output);
        })
      : "openai/gpt-5-mini",
});
