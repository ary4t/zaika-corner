import { z } from "zod";

export const prices = {
  "chicken biryani": 22000,
  "mutton biryani": 26000,
  "veg biryani": 16000,
  "chicken seekh": 18000,
  "mutton seekh": 21000,
  galouti: 16000,
  roti: 1500,
};
export const names = Object.keys(prices) as (keyof typeof prices)[];
export const dish = z.enum(["seekh", ...names] as const);
export const targetsPattern = new RegExp(
  "\\b(?:" +
    [...dish.options, "biryani"].sort((a, b) => b.length - a.length).join("|") +
    ")\\b",
  "g",
);
export const item = z.object({
  dish,
  qty: z.int().positive(),
  note: z.string().optional(),
});
export type Line = z.infer<typeof item>;
export const details = z.object({
  lines: z.array(item).optional(),
  mode: z.enum(["pickup", "delivery"]).optional(),
  address: z.string().trim().min(1).optional(),
  time: z.string().optional(),
  payment: z.enum(["GPay", "cash"]).optional(),
});
export type Details = z.infer<typeof details>;
export const message = details.extend({
  edit: z
    .object({
      action: z.enum(["add", "remove", "set", "note", "replace", "clarify"]),
      target: z.enum([...dish.options, "biryani"] as const).optional(),
      quantity: item.shape.qty.optional(),
      note: z.string().trim().min(1).optional(),
    })
    .optional(),
});
export type Message = z.infer<typeof message>;
export function describe(lines: Line[]) {
  return lines
    .map((l) => l.qty + " × " + l.dish + (l.note ? " (" + l.note + ")" : ""))
    .join(", ");
}

// Small deterministic vocabulary for the offline replay and counter.
export function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/\bpick[ -]up\b/g, "pickup")
    .replace(/\b(0?[1-9]|1[0-2])\.([0-5]\d)(?=\s*(?:am|pm)\b)/g, "$1:$2")
    .replace(/\brotis\b/g, "roti")
    .replace(
      /\b(ek|teen|chaar|char|paanch)\b/g,
      (word) =>
        ({ ek: "1", teen: "3", chaar: "4", char: "4", paanch: "5" })[word]!,
    )
    .replace(
      /\bdo (?=(?:aur )?(?:chicken|mutton|veg|galouti|roti|seekh|kar do)\b)/g,
      "2 ",
    );
}
export function parseNote(value: string) {
  const explicit = value
    .match(/\b(?:note|instruction)\s*:\s*(.+)/)?.[1]
    ?.trim();
  if (explicit) return explicit;
  if (/spicy nahi|no spice|bilkul teekha nahi/.test(value)) return "no spice";
  return value.match(
    /\b(less spicy|kam mirch|extra spicy|normal|no onion|without onion)\b/,
  )?.[0];
}

export function parse(text: string): Details {
  const value = normalize(text);
  const matches = [
    ...value.matchAll(
      /(-?\d+(?:\.\d+)?)\s*(?:(?:aur|more|extra|plates?)\s+)?((?:chicken|mutton|veg) biryani|(?:chicken |mutton )?seekh|galouti|roti)\b/g,
    ),
  ];
  const lines = matches.map((m, i) => {
    const tail = value.slice(m.index! + m[0].length, matches[i + 1]?.index);
    const note = parseNote(tail);
    return item.parse({ dish: m[2], qty: Number(m[1]), note });
  });
  const result: Details = {};
  if (lines.length) result.lines = lines;
  if (/pickup|takeaway/.test(value)) result.mode = "pickup";
  else if (/delivery|bhej|gomti nagar|aliganj|address/i.test(value))
    result.mode = "delivery";
  const time = value
    .match(/\b(?:[01]?\d|2[0-3]):[0-5]\d\s*(?:am|pm)?\b/)?.[0]
    .trim();
  if (time) result.time = time;
  const address = text.match(/address\s*:\s*(.+)/i)?.[1]?.trim();
  if (address) result.address = address;
  if (/gpay/i.test(text)) result.payment = "GPay";
  else if (/cash|cod\b/i.test(text)) result.payment = "cash";
  return result;
}
