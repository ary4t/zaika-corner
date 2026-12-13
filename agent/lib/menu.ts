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
export const dish = z.string().trim().toLowerCase().min(1).max(60);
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
export const editOp = z.object({
  action: z.enum(["add", "remove", "set", "note", "replace", "clarify"]),
  target: z.string().trim().toLowerCase().min(1).max(60).optional(),
  quantity: item.shape.qty.optional(),
  note: z.string().trim().min(1).optional(),
  lines: z.array(item).optional(),
});
export type EditOp = z.infer<typeof editOp>;
export const messageIntent = z.enum([
  "order",
  "question",
  "repeat_last",
  "cancel_ticket",
  "replace_ticket",
  "confirm",
  "status",
  "menu",
]);
export type MessageIntent = z.infer<typeof messageIntent>;
export const message = details.extend({
  intent: messageIntent.optional(),
  answer: z.string().trim().min(1).max(1000).optional(),
  replaceTarget: z.string().trim().toLowerCase().min(1).max(60).optional(),
  edit: editOp.omit({ lines: true }).optional(),
  edits: z.array(editOp).max(8).optional(),
});
export type Message = z.infer<typeof message>;

export function messageSchemaForMenu(menuNames: readonly string[] = names) {
  const validDishes = [...new Set(["seekh", ...menuNames])];
  const validTargets = [...new Set([...validDishes, "biryani"])];
  const dishEnum = z.enum(validDishes as [string, ...string[]]);
  const targetEnum = z.enum(validTargets as [string, ...string[]]);
  const menuItem = z.object({
    dish: dishEnum,
    qty: z.int().positive(),
    note: z.string().optional(),
  });
  const menuEditOp = z.object({
    action: z.enum(["add", "remove", "set", "note", "replace", "clarify"]),
    target: targetEnum.optional(),
    quantity: item.shape.qty.optional(),
    note: z.string().trim().min(1).optional(),
    lines: z.array(menuItem).optional(),
  });
  return details.extend({
    intent: messageIntent.optional(),
    answer: z.string().trim().min(1).max(1000).optional(),
    replaceTarget: targetEnum.optional(),
    lines: z.array(menuItem).optional(),
    edit: menuEditOp.omit({ lines: true }).optional(),
    edits: z.array(menuEditOp).max(8).optional(),
  });
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildTargetsPattern(menuNames: readonly string[] = names) {
  const options = [...new Set([...menuNames, "seekh", "biryani"])].sort(
    (a, b) => b.length - a.length,
  );
  return new RegExp("\\b(?:" + options.map(escapeRegex).join("|") + ")\\b", "g");
}

export const targetsPattern = buildTargetsPattern(names);

const nonMenuPattern =
  /\b(pizza|burger|pasta|noodles|chowmein|momos?|sandwich|paneer(?:\s+(?:tikka|masala|butter\s+masala))?|butter\s+naan|garlic\s+naan|naan|kulcha|paratha|tandoori\s+chicken|chicken\s+tikka|chicken\s+lollipop|korma|nihari|haleem|kebab|kabab|shawarma|rolls?|fried\s+rice|jeera\s+rice|dal(?:\s+(?:makhani|tadka))?|raita|salad|papad|samosa|chaat|dosa|idli|vada|maggi|french\s+fries|fries|cold\s+drink|coke|pepsi|sprite|soda|lassi|chai|tea|coffee|juice|milkshake|shake|water\s+bottle|gulab\s+jamun|kheer|halwa|ice\s+cream|dessert|mutton\s+curry|fish|prawns?|egg(?:\s+(?:curry|roll))?|soup|manchurian)\b/gi;
const qtyAllowedFollowWords = new Set([
  "min",
  "mins",
  "minute",
  "minutes",
  "hr",
  "hrs",
  "hour",
  "hours",
  "pm",
  "am",
  "pickup",
  "delivery",
  "takeaway",
  "gpay",
  "cash",
  "cod",
  "aur",
  "more",
  "extra",
  "kar",
  "kr",
  "karo",
  "kardo",
  "krdo",
  "karde",
  "krde",
  "dedo",
  "bhejo",
  "laga",
  "lagao",
  "mangao",
  "hata",
  "hatao",
  "remove",
  "delete",
  "plate",
  "plates",
  "piece",
  "pieces",
  "pack",
  "packs",
  "address",
  "road",
  "nagar",
  "aliganj",
  "gomti",
  "park",
  "sector",
  "block",
  "lane",
  "street",
  "house",
  "flat",
  "no",
  "less",
  "normal",
  "spicy",
  "teekha",
  "mirch",
  "onion",
  "bina",
  "hai",
  "chahiye",
  "order",
  "ticket",
  "tickets",
  "pls",
  "please",
  "bhai",
  "bhaiya",
  "and",
  "or",
  "with",
  "of",
  "to",
  "for",
  "at",
  "in",
  "on",
  "only",
  "baje",
  "note",
  "instruction",
  "seekh",
  "biryani",
]);

export function findUnavailableItems(
  text: string,
  menuNames: readonly string[] = names,
): string[] {
  const cleaned = normalize(text)
    .replace(/address\s*:\s*.+$/i, "")
    .replace(/\b(?:note|instruction)\s*:\s*.+$/i, "")
    .replace(/\bzk-[a-f0-9]+\b/gi, "")
    .replace(/\b\d{1,2}[:.]\d{2}\s*(?:am|pm)?\b/gi, "");
  const menuPattern = buildTargetsPattern(menuNames);
  const menuWords = new Set(
    menuNames.flatMap((n) => n.toLowerCase().split(/\s+/)),
  );
  const found = new Set<string>();
  for (const m of cleaned.replace(menuPattern, " ").matchAll(nonMenuPattern)) {
    found.add(m[1].trim());
  }
  for (const m of cleaned.matchAll(
    /(?:^|\s)\d+\s+(?:(?:plates?|extra|more|aur)\s+)?([a-z]{3,20})\b/g,
  )) {
    const word = m[1];
    if (!qtyAllowedFollowWords.has(word) && !menuWords.has(word)) {
      found.add(word);
    }
  }
  return [...found];
}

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

export function parse(
  text: string,
  menuNames: readonly string[] = names,
): Details {
  const value = normalize(text);
  const dishes = [...new Set(["seekh", ...menuNames])]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join("|");
  const matches = [
    ...value.matchAll(
      new RegExp(
        `(-?\\d+(?:\\.\\d+)?)\\s*(?:(?:aur|more|extra|plates?)\\s+)?(${dishes})\\b`,
        "g",
      ),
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
