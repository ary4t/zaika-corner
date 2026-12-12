import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";
export default defineEval({
  async test(t) {
    const first = await t.send("1 chicken seekh pickup 8:45 pm GPay");
    t.calledTool("order");
    t.check(first.reply, includes("₹180"));
    const confirmed = await first.session.send("haan");
    t.check(confirmed.reply, includes("confirmed"));
    t.check(confirmed.reply, includes("payment pending"));
    const status = await first.session.send("status");
    t.check(status.reply, includes("confirmed"));
    const other = await (await t.session()).send("1 chicken seekh pickup");
    t.check(other.reply, includes("available: 0"));
    t.succeeded();
  },
});
