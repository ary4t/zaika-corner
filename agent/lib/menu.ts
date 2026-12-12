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
export const item = z.object({
  dish: z.enum(["seekh", ...names] as const),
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
export function describe(lines: Line[]) {
  return lines
    .map((l) => l.qty + " × " + l.dish + (l.note ? " (" + l.note + ")" : ""))
    .join(", ");
}

// Small deterministic vocabulary for the offline replay and counter.
export function parse(text: string): Details {
  const value = text
    .toLowerCase()
    .replace(/\bek\b/g, "1")
    .replace(/\bdo (?=galouti|roti)/g, "2 ");
  const matches = [
    ...value.matchAll(
      /(-?\d+(?:\.\d+)?)\s*(?:plates?\s+)?((?:chicken|mutton|veg) biryani|(?:chicken |mutton )?seekh|galouti|roti)\b/g,
    ),
  ];
  const lines = matches.map((m, i) => {
    const tail = value.slice(m.index! + m[0].length, matches[i + 1]?.index);
    const note = /spicy nahi|no spice|bilkul teekha nahi/.test(tail)
      ? "no spice"
      : /normal/.test(tail)
        ? "normal"
        : undefined;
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
