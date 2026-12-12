import {
  ArrowUpRight,
  ArrowRight,
  MessageCircle,
  CheckCheck,
  Phone,
  ChevronLeft,
  ChevronRight,
  ReceiptText,
  Play,
} from "lucide-react";
import { useState } from "react";
import { Chef, Skyline } from "./Scene";
const examples = [
  {
    name: "Sharma ji",
    text: "Bhaiya 2 chicken biryani, 4 roti. Pickup 8:45 pm",
    items: [
      ["2", "Chicken biryani", 440],
      ["4", "Roti", 60],
    ],
    time: "8:45 PM",
    phone: false,
  },
  {
    name: "Meera",
    text: "Ek veg biryani no spice aur 1 galouti, pickup 9:00 pm",
    items: [
      ["1", "Veg biryani · no spice", 160],
      ["1", "Galouti", 160],
    ],
    time: "9:00 PM",
    phone: true,
  },
  {
    name: "Armaan",
    text: "1 mutton biryani, 2 roti pickup 9:15 pm GPay",
    items: [
      ["1", "Mutton biryani", 260],
      ["2", "Roti", 30],
    ],
    time: "9:15 PM",
    phone: false,
  },
] as const;
export default function Home({
  start,
}: {
  start: (text: string, phone: boolean) => void;
}) {
  const [index, setIndex] = useState(0);
  const ex = examples[index];
  return (
    <main>
      <div className="wrap intro">
        <div>
          <p className="eyebrow flex items-center gap-2">
            <span className="dot" /> Order desk &nbsp;/&nbsp; Lucknow, IN
          </p>
          <h1>
            From chat
            <br />
            <span>to kitchen.</span>
          </h1>
        </div>
        <div className="pitch">
          <p>
            Turn WhatsApp messages and phone orders into clear kitchen tickets.
            Check stock, confirm changes and keep the{" "}
            <strong>rush under control.</strong>
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              className="btn blue"
              onClick={() => start(ex.text, ex.phone)}
            >
              <Play size={16} fill="currentColor" /> Try this order
            </button>
            <a className="btn" href="#kitchen">
              Open kitchen <ArrowUpRight size={18} />
            </a>
          </div>
        </div>
      </div>
      <div className="scene">
        <Skyline />
        <div className="wrap scene-inner">
          <Chef />
          <section className="message paper" key={"m" + index}>
            <div className="flex items-center gap-2 eyebrow">
              {ex.phone ? <Phone size={18} /> : <MessageCircle size={19} />}{" "}
              {ex.phone ? "Phone note" : "WhatsApp"}
              <span className="ml-auto">8:02 PM</span>
            </div>
            <hr />
            <b>{ex.name}</b>
            <p>{ex.text}</p>
            <CheckCheck className="ml-auto" size={20} />
          </section>
          <section className="receipt paper" key={index}>
            <div className="flex items-center gap-2 eyebrow">
              <ReceiptText size={18} />
              Kitchen ticket<span className="ml-auto">#0{42 + index}</span>
            </div>
            <hr />
            {ex.items.map(([qty, name, price]) => (
              <div key={name} className="flex gap-2">
                <b>{qty}×</b>
                <span>{name}</span>
                <span className="ml-auto">₹{price}</span>
              </div>
            ))}
            <hr />
            <div className="flex justify-between items-center">
              <small>Pickup · {ex.time}</small>
              <b>₹{ex.items.reduce((sum, item) => sum + item[2], 0)}</b>
            </div>
          </section>
        </div>
        <div className="counter">
          <div className="wrap flex items-center justify-between">
            <span className="eyebrow">
              Sample order &nbsp; 0{index + 1} / 03
            </span>
            <div className="flex gap-2">
              <button
                aria-label="Previous example"
                onClick={() => setIndex((index + 2) % 3)}
              >
                <ChevronLeft />
              </button>
              <button
                aria-label="Next example"
                onClick={() => setIndex((index + 1) % 3)}
              >
                <ChevronRight />
              </button>
            </div>
          </div>
        </div>
      </div>
      <div className="wrap steps">
        <h2>Inside the order desk</h2>
        <div className="grid md:grid-cols-3 gap-8">
          {[
            [
              "desk",
              "Take an order",
              "Review the items, pickup time and total with the customer.",
            ],
            [
              "kitchen",
              "Cook from one ticket",
              "Start cooking, mark orders ready and review late changes.",
            ],
            [
              "stock",
              "Check the menu",
              "Update the portions left before you promise the next order.",
            ],
          ].map(([href, title, desc]) => (
            <a href={"#" + href} key={href}>
              <h3>
                {title}
                <ArrowRight />
              </h3>
              <p>{desc}</p>
            </a>
          ))}
        </div>
      </div>
    </main>
  );
}
