import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";

export default defineEval({
  async test(t) {
    const start = await t.send("2 chicken biryani pickup 8:45 pm");
    t.check(start.reply, includes("₹440"));
    const add = await start.session.send("add 4 roti");
    t.check(add.reply, includes("₹500"));
    t.check(add.reply, includes("2 × chicken biryani"));
    const ambiguous = await start.session.send("make it 3");
    t.check(ambiguous.reply, includes("Kaunsi dish"));
    const edited = await start.session.send("roti teen kar do");
    t.check(edited.reply, includes("₹485"));
    const note = await start.session.send("chicken biryani spicy nahi");
    t.check(note.reply, includes("no spice"));
    const remove = await start.session.send("ek roti hata do");
    t.check(remove.reply, includes("₹470"));
    const ticket = await start.session.send("haan");
    t.check(ticket.reply, includes("confirmed"));
    t.check(ticket.reply, includes("8:45 pm"));
    t.check(ticket.reply, includes("2 × roti"));
    t.succeeded();
  },
});
