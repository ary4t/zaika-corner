import { defineEvalConfig } from "eve/evals";
import { openDemo } from "../agent/lib/store.ts";
export default defineEvalConfig({
  maxConcurrency: 1,
  async setup() {
    if (process.env.ZAIKA_EVAL !== "1")
      throw new Error("Use npm run eval to isolate the eval database");
    const store = openDemo();
    try {
      await store.reset();
    } finally {
      await store.close();
    }
  },
});
