import {
  buildTargetsPattern,
  dish,
  names,
  normalize,
  parseNote,
  type EditOp,
  type Line,
  type Message,
} from "./menu.ts";

type Edit = NonNullable<Message["edit"]>;
const clarify =
  "Kaunsi dish aur kya change karna hai? Jaise ‘add 2 roti’, ‘roti 3 kar do’ ya ‘remove roti’.";
const wholeQuantity = "Quantity positive whole number mein bhejiye.";
const empty =
  "Last item bhi hatana hai? Draft clear karne ke liye ‘discard’ bhejiye.";

function intent(
  text: string,
  model?: Edit,
  menuNames: readonly string[] = names,
): Edit | undefined {
  const raw = text.toLowerCase().split(/address\s*:/)[0];
  const value = normalize(raw).replace(/\bzk-[a-f0-9]+\b/g, "");
  const add =
    /\b(add|jodo|jod do|aur bhi)\b|\d+\s+(aur|more|extra)\b|\baur\s+\d|aur kar do|bhi (?:de|kar) do/.test(
      value,
    );
  const remove =
    /\b(remove|delete|hata|hatao|nikal|nikalo|minus|kam kar)\b/.test(value);
  const set =
    /\b(set|make|quantity|qty|total|change to)\b|\d+\s*(?:kar|kr) do|\d+\s+[\w ]+?\s+kar do/.test(
      value,
    );
  if (model?.action === "clarify") return model;
  const replacing = /^replace all\b/.test(value);
  if (/\b(don't|dont|do not|mat)\b/.test(value) || (remove && (add || set)))
    return { action: "clarify" };
  if (add || replacing) return { action: replacing ? "replace" : "add" };
  if (
    (model?.action === "add" || model?.action === "replace") &&
    !remove &&
    !set
  )
    return { action: model.action };
  const note = parseNote(value);
  const action = remove
    ? "remove"
    : set
      ? "set"
      : note
        ? "note"
        : model?.action;
  if (!action) return;
  if (action === "replace" || action === "add") return { action };
  const pattern = buildTargetsPattern(menuNames);
  const targets = value.match(pattern) ?? [];
  if (targets.length > 1) return { action: "clarify" };
  const numbers = value.replace(/\d+:\d+/g, "").match(/-?\d+(?:\.\d+)?/g) ?? [];
  if (numbers.length > 1) return { action: "clarify" };
  const quantity = numbers.length ? Number(numbers[0]) : model?.quantity;
  if (
    quantity !== undefined &&
    (!Number.isSafeInteger(quantity) || quantity < 1)
  )
    return { action: "clarify" };

  const target =
    targets[0] === "biryani"
      ? "biryani"
      : targets.length
        ? dish.parse(targets[0])
        : model?.target;
  if (
    !target &&
    !(note && value === note) &&
    !/^(?:make it |set (?:it )?to )?\d+\s*(?:(?:kar|kr) do)?[.!]?$/.test(value)
  )
    return { action: "clarify" };
  return { action, target, quantity, note: note ?? model?.note };
}

function addLines(before: Line[], incoming: Line[]) {
  const next = before.map((line) => ({ ...line }));
  for (const line of incoming) {
    const existing = next.find(
      (l) => l.dish === line.dish && l.note === line.note,
    );
    if (!existing) next.push({ ...line });
    else {
      existing.qty += line.qty;
      if (!Number.isSafeInteger(existing.qty)) return wholeQuantity;
    }
  }
  return next;
}

function applyTargetedEdit(before: Line[], edit: Edit): Line[] | string {
  const matches = before.filter(
    (l) =>
      !edit.target ||
      l.dish === edit.target ||
      l.dish.endsWith(" " + edit.target),
  );
  if (matches.length > 1)
    return (
      clarify +
      " Options: " +
      matches
        .map((l) => l.dish + (l.note ? " (" + l.note + ")" : ""))
        .join(", ") +
      "."
    );
  if (!matches.length) return clarify;
  const line = matches[0];
  const updated = { ...line };
  if (edit.action === "note") {
    if (!edit.note) return clarify;
    updated.note = edit.note;
  } else if (edit.action === "remove") {
    const amount = edit.quantity ?? line.qty;
    if (amount > line.qty)
      return (
        "Draft mein sirf " +
        line.qty +
        " " +
        line.dish +
        " hai. Kitni hatani hain?"
      );
    if (amount === line.qty) return before.filter((l) => l !== line);
    updated.qty -= amount;
  } else {
    if (!edit.quantity) return clarify;
    updated.qty = edit.quantity;
    if (edit.note) updated.note = edit.note;
  }
  return before.map((l) => (l === line ? updated : l));
}

function applyEdits(
  before: Line[],
  ops: EditOp[],
  fallbackLines?: Line[],
): Line[] | string {
  let next = before.map((line) => ({ ...line }));
  for (const op of ops) {
    if (op.action === "clarify") return clarify;
    if (op.action === "add" || op.action === "replace") {
      const incoming = op.lines?.length
        ? op.lines
        : ops.length === 1
          ? fallbackLines
          : undefined;
      if (!incoming?.length) return clarify;
      const applied =
        op.action === "replace"
          ? incoming.map((line) => ({ ...line }))
          : addLines(next, incoming);
      if (typeof applied === "string") return applied;
      next = applied;
      continue;
    }
    const updated = applyTargetedEdit(next, op);
    if (typeof updated === "string") return updated;
    next = updated;
  }
  return next.length ? next : empty;
}

// Return a new list or a clarification. The caller saves only a complete edit.
export function revise(
  before: Line[],
  text: string,
  fields: Message,
  menuNames: readonly string[] = names,
): Line[] | string | undefined {
  if (fields.edits?.length) {
    return applyEdits(before, fields.edits, fields.lines);
  }
  const edit = intent(text, fields.edit, menuNames);
  const lines = fields.lines;
  if (!edit) {
    const kind = text
      .toLowerCase()
      .match(/^(chicken|mutton)(?: seekh)?(?:[.,! ]|$)/)?.[1];
    if (
      kind &&
      before.some((l) => l.dish === "seekh") &&
      (!lines || (lines.length === 1 && lines[0].dish === kind + " seekh"))
    ) {
      return before.map((l) =>
        l.dish === "seekh"
          ? {
              ...l,
              dish: kind === "chicken" ? "chicken seekh" : "mutton seekh",
            }
          : l,
      );
    }
    if (!lines) return;
    if (!before.length) return lines;
    return "Items add karne hain ya puri list badalni hai? ‘add 2 roti’ ya ‘replace all 2 roti’ bhejiye.";
  }
  if (edit.action === "clarify") return clarify;
  if (edit.action === "replace" || edit.action === "add") {
    if (!lines?.length) return clarify;
    // A partially parsed list could otherwise drop a dish from the requested edit.
    const items = normalize(text)
      .split(/address\s*:/)[0]
      .replace(/\bzk-[a-f0-9]+\b|\d+:\d+/g, "");
    const quantities = items.match(/\d+/g) ?? [];
    const targets = items.match(buildTargetsPattern(menuNames)) ?? [];
    if (quantities.length > lines.length || targets.length > lines.length)
      return clarify;
    return edit.action === "replace" ? lines : addLines(before, lines);
  }
  const applied = applyTargetedEdit(before, edit);
  if (typeof applied === "string") return applied;
  return applied.length ? applied : empty;
}
