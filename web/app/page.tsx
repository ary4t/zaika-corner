"use client";
import { useEffect, useRef, useState } from "react";
import {
  ChefHat,
  Plus,
  ArrowRight,
  X,
  Send,
  RefreshCw,
  Check,
  Clock3,
  Search,
  Sparkles,
  Lock,
  BellRing,
  Trash2,
  Phone,
} from "lucide-react";
import Home from "../components/Home";
import type {
  CopilotProposal,
  CopilotResult,
} from "../../agent/lib/copilot.ts";
import type { Order, Stock } from "../../agent/lib/store.ts";
import { formatContactDisplay, rawContact } from "../lib/contact.ts";

const sections = {
  home: "Overview",
  desk: "Order desk",
  kitchen: "Kitchen",
  stock: "Stock",
};
type Section = keyof typeof sections;
type AiInfo = { configured: boolean; model: string };
type Snapshot = {
  orders: Order[];
  stock: Stock;
  reply: string;
  copilot?: CopilotResult;
  ai?: AiInfo;
  delays?: {
    thresholdMinutes: number;
    overdueIds: string[];
  };
  staffAuth?: {
    required: boolean;
    authenticated: boolean;
  };
};
type ExtractionMode = "offline" | "ai";
type Input = { contact: string; channel: string; text: string };
const initial = { contact: "", channel: "WhatsApp", text: "" };
function amount(paise: number) {
  return "₹" + (paise / 100).toLocaleString("en-IN");
}
function timestamp(iso: string) {
  return new Date(iso).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
  });
}
const closed = ["dispatched", "collected", "cancelled"];
function label(o: Order) {
  return o.change
    ? o.change.approved
      ? "Awaiting customer"
      : "Needs review"
    : o.status;
}
function next(o: Order) {
  if (o.status === "confirmed") return ["cooking", "Start cooking"];
  if (o.status === "cooking") return ["ready", "Mark ready"];
  if (o.status === "ready")
    return o.mode === "delivery"
      ? ["dispatched", "Dispatch"]
      : ["collected", "Mark collected"];
}
export default function Page() {
  const [section, setSection] = useState<Section>("home");
  const [data, setData] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("Active");
  const [search, setSearch] = useState("");
  const [input, setInput] = useState(initial);
  const [extractionMode, setExtractionMode] =
    useState<ExtractionMode>("offline");
  const [staffToken, setStaffToken] = useState("");
  const [conversation, setConversation] = useState<string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const sequence = useRef(0);
  const retry = useRef({ payload: "", event: "" });
  const [staffLocked, setStaffLocked] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copilotPrompt, setCopilotPrompt] = useState("");
  const [copilotState, setCopilotState] = useState<CopilotResult | null>(null);
  function lockDesk() {
    sequence.current++;
    setStaffToken("");
    setExtractionMode("offline");
    setConfirmDeleteId(null);
    setCopilotPrompt("");
    setCopilotState(null);
    dialog.current?.close();
    setData(undefined);
    setInput(initial);
    setConversation([]);
    setSearch("");
    setNotice("");
    setError("");
    setStaffLocked(true);
    retry.current = { payload: "", event: "" };
  }
  async function refresh() {
    const id = ++sequence.current;
    try {
      const response = await fetch("/api/desk", { cache: "no-store" });
      const result = await response.json();
      if (id !== sequence.current) return;
      if (result.staffAuth?.authenticated === false) {
        if (!staffLocked) lockDesk();
        setError(response.status === 401 ? "" : result.error);
        return;
      }
      if (!response.ok) throw Error(result.error);
      setStaffLocked(false);
      setData(result);
      setError("");
    } catch (e) {
      if (id === sequence.current)
        setError(e instanceof Error ? e.message : "Unable to load orders.");
    }
  }
  useEffect(() => {
    function navigate() {
      const key = location.hash.slice(1);
      setSection(Object.hasOwn(sections, key) ? (key as Section) : "home");
      setFilter("Active");
      setSearch("");
      setNotice("");
      setConfirmDeleteId(null);
      window.scrollTo(0, 0);
    }
    navigate();
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  useEffect(() => {
    if (busy) return;
    refresh();
    const interval = setInterval(() => {
      if (!document.hidden) refresh();
    }, 4000);
    return () => clearInterval(interval);
  }, [busy, staffLocked]);
  async function submit(payload: object) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    sequence.current++;
    const key = JSON.stringify(payload);
    if (retry.current.payload !== key)
      retry.current = { payload: key, event: crypto.randomUUID() };
    try {
      const res = await fetch("/api/desk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, event: retry.current.event }),
      });
      const result = await res.json();
      if (result.staffAuth?.authenticated === false) {
        lockDesk();
        setNotice(result.error);
        return;
      }
      if (!res.ok) throw Error(result.error);
      setData(result);
      setError("");
      retry.current = { payload: "", event: "" };
      return result as Snapshot;
    } catch (e) {
      setNotice(
        "Could not verify the update. Check the queue and retry. " +
          (e instanceof Error ? e.message : ""),
      );
    } finally {
      setBusy(false);
    }
  }
  function open(values: Partial<Input> = {}) {
    if (!data || staffLocked) return;
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setInput({ ...initial, ...values });
    setConversation([]);
    setNotice("");
    dialog.current?.showModal();
  }
  async function send(text: string) {
    if (!input.contact.trim() || !text.trim()) return;
    const mode = data?.ai?.configured ? extractionMode : "offline";
    const payload =
      input.channel === "Transcript"
        ? {
            type: "voice",
            contact: input.contact,
            transcript: text,
            mode,
          }
        : { type: "message", ...input, mode, text };
    const result = await submit(payload);
    if (!result) return;
    setConversation((prev) => [...prev, text, result.reply]);
    setInput({ ...input, text: "" });
  }
  async function signInStaff(token: string) {
    if (busy || !token.trim()) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch("/api/staff/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const body = await res.json();
      if (!res.ok) throw Error(body.error);
      setStaffToken("");
      if (location.hash === "" || location.hash === "#home") location.hash = "desk";
      setNotice("Staff session active.");
      await refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Staff sign-in failed.");
    } finally {
      setBusy(false);
    }
  }
  async function signOutStaff() {
    if (busy) return;
    setBusy(true);
    sequence.current++;
    try {
      const response = await fetch("/api/staff/session", { method: "DELETE" });
      if (!response.ok) throw Error();
      lockDesk();
      setNotice("Staff session signed out.");
    } catch {
      setNotice("Sign-out failed. Please retry before leaving the desk.");
    } finally {
      setBusy(false);
    }
  }
  async function checkKitchenDelays() {
    const result = await submit({ type: "delays" });
    if (result) setNotice(result.reply);
  }
  async function askCopilot(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    const mode = data?.ai?.configured ? extractionMode : "offline";
    const result = await submit({
      type: "copilot",
      prompt: trimmed,
      mode,
    });
    if (result) {
      setCopilotState(
        result.copilot ?? {
          answer: result.reply,
          proposals: [],
          mode,
        },
      );
      setCopilotPrompt("");
    }
  }
  async function applyProposal(proposal: CopilotProposal) {
    const result = await submit(proposal.payload);
    if (result) {
      setNotice(result.reply);
      setCopilotState(null);
    }
  }
  async function act(o: Order, command: string) {
    const result = await submit({
      type: "staff",
      id: o.id,
      revision: o.revision,
      command,
    });
    if (result) {
      setNotice(result.reply);
      if (command === "delete") setConfirmDeleteId(null);
    }
  }
  const orders = data?.orders ?? [];
  const visible = orders.filter((o) => {
    if (section === "kitchen" && o.status === "draft" && !o.change)
      return false;
    if (filter === "Active" && closed.includes(o.status)) return false;
    if (filter === "Completed" && !closed.includes(o.status)) return false;
    if (filter !== "Active" && filter !== "Completed" && label(o) !== filter)
      return false;
    const contactInfo = formatContactDisplay(o.owner);
    return [
      contactInfo.raw,
      contactInfo.label,
      o.id,
      o.address,
      ...(o.lines ?? []).map((l) => l.dish),
    ]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase());
  });
  const review = orders.filter((o) => o.change && !o.change.approved).length;
  const contact = input.contact.trim();
  const pending = orders.find(
    (o) => o.owner === "demo:" + contact && o.status === "draft",
  );
  const active = orders.find(
    (o) =>
      o.owner === "demo:" + contact &&
      !closed.includes(o.status) &&
      o.status !== "draft",
  );
  const aiConfigured = Boolean(data?.ai?.configured);
  const activeMode: ExtractionMode = aiConfigured ? extractionMode : "offline";
  const overdueSet = new Set(data?.delays?.overdueIds ?? []);
  const current = pending ?? active;
  return (
    <>
      <header>
        <div className="wrap bar">
          <a href="#home" className="brand">
            <span>
              <ChefHat size={26} />
            </span>
            Zaika Corner
          </a>
          <nav>
            {(Object.keys(sections) as Section[]).map((id) => (
              <a
                key={id}
                aria-current={section === id ? "page" : undefined}
                href={"#" + id}
              >
                {sections[id]}
                {id === "kitchen" && review > 0 ? " (" + review + ")" : ""}
              </a>
            ))}
          </nav>
          <button className="btn yellow" disabled={!data || staffLocked} onClick={() => open()}>
            <Plus size={18} />
            New order
          </button>
        </div>
      </header>
      {error && (
        <div className="alert" role="alert">
          Data unavailable or stale. {error}{" "}
          <button onClick={refresh}>Retry</button>
        </div>
      )}
      {section === "home" && !staffLocked ? (
        <Home
          start={(text, phone) =>
            open({
              text,
              channel: phone ? "Phone" : "WhatsApp",
              contact: "Sample-" + crypto.randomUUID().slice(0, 5),
            })
          }
        />
      ) : (
        <main className="wrap board">
          <div className="eyebrow flex items-center gap-2">
            <span className="dot" />
            Local sample data · Lucknow, IST
            <button className="ml-auto" onClick={refresh} aria-label="Refresh">
              <RefreshCw size={18} />
            </button>
          </div>
          <h1>
            {staffLocked ? "Staff sign-in" : sections[section]}
            <span>.</span>
          </h1>
          {notice && (
            <div role="status" aria-live="polite" className="response">
              {notice}
              <button aria-label="Dismiss" onClick={() => setNotice("")}>
                <X size={18} />
              </button>
            </div>
          )}
          {(staffLocked || data?.staffAuth?.required) && (
            <div className="mode-box mb-5">
              {staffLocked ? (
                <form
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    signInStaff(staffToken);
                  }}
                >
                  <label className="flex-1 min-w-[200px]">
                    <span className="inline-flex items-center gap-1">
                      <Lock size={14} /> Staff access token
                    </span>
                    <input
                      type="password"
                      required
                      disabled={busy}
                      placeholder="Enter cashier token"
                      value={staffToken}
                      onChange={(e) => setStaffToken(e.target.value)}
                    />
                  </label>
                  <button className="btn blue" disabled={busy || !staffToken.trim()}>
                    Sign in
                  </button>
                </form>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="tag ready">Staff session authenticated</span>
                  <button
                    type="button"
                    className="link"
                    disabled={busy}
                    onClick={signOutStaff}
                  >
                    Sign out
                  </button>
                </div>
              )}
            </div>
          )}
          {staffLocked ? null : !data ? (
            <p>{error ? "Check the local server." : "Loading…"}</p>
          ) : (
            <>
              <section
                className="mode-box mb-6"
                aria-label="Kitchen and cashier copilot"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 font-bold">
                      <Sparkles size={16} />
                      Staff Copilot
                    </span>
                    <span
                      className={
                        "tag " + (activeMode === "ai" ? "confirmed" : "")
                      }
                    >
                      {activeMode === "ai" ? "Groq AI" : "Offline"}
                    </span>
                  </div>
                  <div className="mode-switch">
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={activeMode === "offline"}
                      onClick={() => setExtractionMode("offline")}
                    >
                      Offline
                    </button>
                    <button
                      type="button"
                      disabled={busy || !aiConfigured}
                      aria-pressed={activeMode === "ai"}
                      onClick={() => setExtractionMode("ai")}
                    >
                      Groq
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {[
                    "Shift summary",
                    "Unpaid orders",
                    "Low stock",
                    "Check delays",
                  ].map((quick) => (
                    <button
                      key={quick}
                      type="button"
                      className="link text-sm"
                      disabled={busy || !!error || staffLocked}
                      onClick={() => askCopilot(quick)}
                    >
                      {quick}
                    </button>
                  ))}
                </div>
                <form
                  className="flex flex-wrap gap-2 items-center"
                  onSubmit={(e) => {
                    e.preventDefault();
                    askCopilot(copilotPrompt);
                  }}
                >
                  <input
                    type="text"
                    className="flex-1 min-w-[220px] !mt-0"
                    maxLength={600}
                    aria-label="Ask staff copilot"
                    placeholder="Ask sales, unpaid ₹, overdue tickets, or 'set chicken seekh stock 10'"
                    disabled={busy || !!error || staffLocked}
                    value={copilotPrompt}
                    onChange={(e) => setCopilotPrompt(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn blue"
                    disabled={
                      busy || !!error || staffLocked || !copilotPrompt.trim()
                    }
                  >
                    <Send size={15} />
                    Ask
                  </button>
                </form>
                {copilotState && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="copilot-reply"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span>{copilotState.answer}</span>
                      <button
                        type="button"
                        aria-label="Clear copilot response"
                        onClick={() => setCopilotState(null)}
                      >
                        <X size={16} />
                      </button>
                    </div>
                    {copilotState.proposals.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {copilotState.proposals.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className="btn yellow"
                            disabled={busy || !!error || staffLocked}
                            onClick={() => applyProposal(p)}
                          >
                            <Check size={15} />
                            {p.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
              {section === "stock" ? (
            <>
              <form
                className="card mb-6"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const formData = new FormData(form);
                  const dish = String(formData.get("dish") ?? "");
                  const price = Number(formData.get("price"));
                  const available = Number(formData.get("available"));
                  const result = await submit({
                    type: "menu",
                    dish,
                    price,
                    available,
                  });
                  if (result) {
                    setNotice(result.reply);
                    if (result.reply.startsWith("Added ")) form.reset();
                  }
                }}
              >
                <div className="flex justify-between items-center">
                  <h3>Add menu item</h3>
                  <span className="tag">Live on menu</span>
                </div>
                <div className="grid sm:grid-cols-3 gap-3">
                  <label>
                    Dish name
                    <input
                      type="text"
                      name="dish"
                      required
                      minLength={2}
                      maxLength={50}
                      placeholder="e.g. paneer tikka"
                      disabled={busy || !!error || staffLocked}
                    />
                  </label>
                  <label>
                    Price (₹)
                    <input
                      type="number"
                      name="price"
                      required
                      min="1"
                      step="1"
                      placeholder="240"
                      disabled={busy || !!error || staffLocked}
                    />
                  </label>
                  <label>
                    Initial portions
                    <input
                      type="number"
                      name="available"
                      required
                      min="0"
                      step="1"
                      defaultValue="10"
                      disabled={busy || !!error || staffLocked}
                    />
                  </label>
                </div>
                <div>
                  <button
                    disabled={busy || !!error || staffLocked}
                    className="btn blue"
                  >
                    <Plus size={16} />
                    Add to menu
                  </button>
                </div>
              </form>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {Object.entries(data.stock).map(([dish, item]) => (
                <form
                  className="card"
                  key={dish + item.available}
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const available = Number(
                      new FormData(e.currentTarget).get("count"),
                    );
                    const result = await submit({
                      type: "stock",
                      dish,
                      available,
                      expected: item.available,
                    });
                    if (result) setNotice(result.reply);
                  }}
                >
                  <div className="flex justify-between">
                    <span
                      className={"tag " + (item.available ? "ready" : "review")}
                    >
                      {item.available ? item.available + " left" : "Sold out"}
                    </span>
                    {amount(item.price)}
                  </div>
                  <h2 className="capitalize">{dish}</h2>
                  <label>
                    Available portions
                    <input
                      type="number"
                      min="0"
                      step="1"
                      name="count"
                      required
                      defaultValue={item.available}
                    />
                  </label>
                  <button
                    disabled={busy || !!error || staffLocked}
                    className="btn"
                  >
                    <Check size={16} />
                    Save stock
                  </button>
                </form>
              ))}
              </div>
            </>
          ) : (
            <>
              <div className="filters">
                <div className="flex flex-wrap gap-2">
                  {[
                    "Active",
                    ...(section === "desk" ? ["draft"] : []),
                    "Needs review",
                    "confirmed",
                    "cooking",
                    "ready",
                    "Completed",
                  ].map((key) => (
                    <button
                      key={key}
                      aria-pressed={key === filter}
                      onClick={() => setFilter(key)}
                    >
                      {key}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {section === "kitchen" && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || !!error || staffLocked}
                      onClick={checkKitchenDelays}
                    >
                      <BellRing size={16} />
                      Check delays ({overdueSet.size})
                    </button>
                  )}
                  <label className="search">
                    <Search size={18} />
                    <input
                      type="search"
                      placeholder="Search tickets"
                      aria-label="Search tickets"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </label>
                </div>
              </div>
              {!visible.length ? (
                <div className="empty">
                  <ChefHat size={46} />
                  <h2>
                    {filter === "Active" && !search
                      ? "No open tickets"
                      : "No matching tickets"}
                  </h2>
                  {filter === "Active" && !search ? (
                    <button className="btn blue" onClick={() => open()}>
                      <Plus size={17} />
                      New order
                    </button>
                  ) : (
                    <button
                      className="btn"
                      onClick={() => {
                        setSearch("");
                        setFilter("Active");
                      }}
                    >
                      Show active orders
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-5">
                  {visible.map((o) => {
                    const move = next(o);
                    const base = orders.find(
                      (item) => item.id === o.change?.target,
                    );
                    const locked = orders.some(
                      (p) => p.change?.target === o.id,
                    );
                    const contactInfo = formatContactDisplay(o.owner);
                    return (
                      <article className="card" key={o.id}>
                        <div className="flex justify-between gap-2 items-center">
                          <div className="flex flex-wrap gap-1 items-center">
                            <span
                              className={
                                "tag " + (o.change ? "review" : o.status)
                              }
                            >
                              {label(o)}
                            </span>
                            {overdueSet.has(o.id) && (
                              <span className="tag review">
                                {o.delayNotifiedAt
                                  ? "Delay recorded"
                                  : "Overdue"}
                              </span>
                            )}
                          </div>
                          <small>
                            {o.id} · v{o.revision}
                          </small>
                        </div>
                        <h2>
                          {contactInfo.isPhone ? (
                            <span className="phone-number">
                              <Phone size={18} aria-hidden="true" />
                              {contactInfo.label}
                            </span>
                          ) : (
                            contactInfo.label
                          )}
                        </h2>
                        <small>
                          {o.channel} · {o.mode ?? "Details pending"} {o.time} ·
                          Updated {timestamp(o.updated)}
                          {o.cookingStartedAt
                            ? " · Cooking since " +
                              timestamp(o.cookingStartedAt)
                            : ""}
                        </small>
                        {o.address && <p>{o.address}</p>}
                        {o.change && base?.revision !== o.change.base && (
                          <strong>
                            The original ticket changed. Discard this request
                            and ask again.
                          </strong>
                        )}
                        {o.change && (
                          <p>
                            {o.change.cancel ? "Cancel" : "Revise"}{" "}
                            {o.change.target} · Original{" "}
                            {base?.lines
                              ?.map((l) => l.qty + " × " + l.dish)
                              .join(", ")}
                          </p>
                        )}
                        <div className="items">
                          {o.lines?.map((l, i) => (
                            <div key={i}>
                              <b>{l.qty}×</b> {l.dish}{" "}
                              {l.note && <strong>({l.note})</strong>}
                            </div>
                          ))}
                        </div>
                        <div className="flex items-center justify-between">
                          <b>
                            {o.total === undefined
                              ? "Quote pending"
                              : amount(o.total)}
                          </b>
                          <small>
                            {o.payment}{" "}
                            {o.paid
                              ? "Paid"
                              : o.status === "cancelled"
                                ? "Check settlement"
                                : "Payment pending"}
                          </small>
                        </div>
                        {o.decision && <p>{o.decision}</p>}
                        {locked && (
                          <p>Change pending. Review before advancing.</p>
                        )}
                        <fieldset
                          className="flex flex-wrap gap-2"
                          disabled={busy || !!error || staffLocked}
                        >
                          {o.change && !o.change.approved && (
                            <>
                              <button
                                className="btn blue"
                                disabled={
                                  base?.revision !== o.change.base ||
                                  o.total === undefined
                                }
                                onClick={() => act(o, "approve")}
                              >
                                Approve
                              </button>
                              <button
                                className="btn"
                                onClick={() => act(o, "reject")}
                              >
                                Reject
                              </button>
                            </>
                          )}
                          {move && !locked && (
                            <button
                              className="btn blue"
                              onClick={() => act(o, move[0])}
                            >
                              {move[1]}
                              <ArrowRight size={16} />
                            </button>
                          )}
                          {!locked &&
                            o.status !== "draft" &&
                            !o.paid &&
                            o.status !== "cancelled" && (
                              <button
                                className="btn"
                                onClick={() => act(o, "paid")}
                              >
                                Mark paid
                              </button>
                            )}
                          {o.owner.startsWith("demo:") &&
                            !closed.includes(o.status) && (
                              <button
                                type="button"
                                className="link"
                                onClick={() =>
                                  open({
                                    contact: rawContact(o.owner),
                                    channel: o.channel,
                                    text: o.change ? "status" : "",
                                  })
                                }
                              >
                                {o.status === "draft" ? "Continue" : "Message"}
                              </button>
                            )}
                          {!locked &&
                            (confirmDeleteId === o.id ? (
                              <>
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => act(o, "delete")}
                                >
                                  Confirm delete
                                </button>
                                <button
                                  type="button"
                                  className="link"
                                  onClick={() => setConfirmDeleteId(null)}
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="link inline-flex items-center gap-1"
                                aria-label={`Delete ${o.id}`}
                                onClick={() => setConfirmDeleteId(o.id)}
                              >
                                <Trash2 size={15} />
                                Delete
                              </button>
                            ))}
                        </fieldset>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
            </>
          )}
        </main>
      )}
      <dialog
        ref={dialog}
        aria-labelledby="desk-dialog-title"
        onClose={() => opener.current?.focus()}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <div className="flex justify-between items-center">
          <h2 id="desk-dialog-title">Order desk</h2>
          <button
            aria-label="Close"
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
        </div>
        <p className="eyebrow">Local sample · Customer conversation</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(input.text);
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <label>
              Contact ID
              <input
                required
                maxLength={80}
                disabled={busy || conversation.length > 0}
                value={input.contact}
                placeholder="e.g. Sharma-1"
                onChange={(e) =>
                  setInput({ ...input, contact: e.target.value })
                }
              />
            </label>
            <label>
              Channel
              <select
                disabled={busy || conversation.length > 0}
                value={input.channel}
                onChange={(e) =>
                  setInput({ ...input, channel: e.target.value })
                }
              >
                <option>WhatsApp</option>
                <option>Phone</option>
                <option>Transcript</option>
              </select>
            </label>
          </div>
          {error && <p role="alert">Orders unavailable. {error}</p>}
          {current && (
            <div className="current">
              <small>
                {current.id} · {label(current)} · v{current.revision}
              </small>
              {current.change && (
                <b className="block">
                  {current.change.cancel ? "Cancel" : "Revise"}{" "}
                  {current.change.target}
                </b>
              )}
              <p>
                {current.lines
                  ?.map(
                    (l) =>
                      l.qty +
                      " × " +
                      l.dish +
                      (l.note ? " (" + l.note + ")" : ""),
                  )
                  .join(", ")}{" "}
                {current.total != null && amount(current.total)}
              </p>
              <p>
                {current.mode} {current.time} {current.address}{" "}
                {current.payment}
              </p>
              {current.decision && (
                <p>
                  <strong>{current.decision}</strong>
                </p>
              )}
            </div>
          )}
          <div aria-live="polite">
            {conversation.slice(-2).map((line, i) => (
              <p key={i} className={i ? "response" : "sent"}>
                {line}
              </p>
            ))}
          </div>
          <div className="mode-box" role="group" aria-label="Order extraction mode">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={"tag " + (activeMode === "ai" ? "confirmed" : "")}>
                {activeMode === "ai"
                  ? `Active: Groq · ${data?.ai?.model ?? "openai/gpt-oss-20b"}`
                  : "Active: Offline parser"}
              </span>
              <div className="mode-switch">
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={activeMode === "offline"}
                  onClick={() => setExtractionMode("offline")}
                >
                  Offline parser
                </button>
                <button
                  type="button"
                  disabled={busy || !aiConfigured}
                  aria-pressed={activeMode === "ai"}
                  onClick={() => setExtractionMode("ai")}
                >
                  <Sparkles size={14} />
                  Groq
                </button>
              </div>
            </div>
            <small>
              {aiConfigured
                ? activeMode === "ai"
                  ? "Free-form Hinglish via Groq. Prices, stock and confirmation stay in the order service."
                  : "Deterministic parser active. Switch to Groq for free-form Hinglish extraction."
                : "Offline parser active. Set GROQ_API_KEY in .env.local on the server to enable Groq."}
            </small>
          </div>
          {notice && <p role="alert">{notice}</p>}
          <label>
            Customer message
            <textarea
              maxLength={2000}
              rows={2}
              required
              disabled={busy}
              placeholder="2 chicken biryani pickup 8:45 pm"
              value={input.text}
              onChange={(e) => setInput({ ...input, text: e.target.value })}
            />
          </label>
          <fieldset disabled={busy || !!error} className="flex flex-wrap gap-2">
            <button
              className="btn blue"
              disabled={!contact || !input.text.trim()}
            >
              <Send size={16} />
              Send
            </button>
            {pending &&
              pending.total != null &&
              (!pending.change || pending.change.approved) &&
              !input.text && (
                <button
                  type="button"
                  className="btn yellow"
                  onClick={() =>
                    send("confirm " + pending.id + " v" + pending.revision)
                  }
                >
                  Confirm {amount(pending.total)}
                </button>
              )}
            {pending && (
              <button
                className="link"
                type="button"
                onClick={() => send("discard")}
              >
                Discard draft
              </button>
            )}
          </fieldset>
        </form>
        <a
          href="#desk"
          className="link flex gap-2 items-center"
          onClick={() => dialog.current?.close()}
        >
          <Clock3 size={16} />
          View order desk
        </a>
      </dialog>
    </>
  );
}
