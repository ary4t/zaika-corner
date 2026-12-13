import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";

export default defineEval({
  description:
    "Verifies live menu_stock lookup, atomic compound edits, repeat_last, and off-menu rejection.",
  async test(t) {
    const q = await t.send("aaj veg mein kya available hai?");
    t.calledTool("menu_stock");
    t.check(q.reply, includes("veg biryani: ₹160"));

    const start = await q.session.send("2 chicken biryani, 4 roti pickup 8:45 pm");
    t.calledTool("order");
    t.check(start.reply, includes("₹500"));

    const compound = await q.session.send("1 roti kam karo aur 2 galouti add karo");
    t.check(compound.reply, includes("3 × roti"));
    t.check(compound.reply, includes("2 × galouti"));
    t.check(compound.reply, includes("₹805"));

    const confirmed = await q.session.send("haan");
    t.check(confirmed.reply, includes("confirmed"));
    t.check(confirmed.reply, includes("₹805"));

    const repeat = await q.session.send("wahi purana wala 9:30 pm ke liye laga do");
    t.check(repeat.reply, includes("9:30 pm"));
    t.check(repeat.reply, includes("₹805"));

    const offMenu = await (await t.session()).send("1 pizza pickup");
    t.check(offMenu.reply, includes("not available on our menu"));

    t.succeeded();
  },
});
