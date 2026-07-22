import express from "express";
import crypto from "crypto";
import { Redis } from "@upstash/redis";

const app = express();
app.use(express.json({ verify: rawBodySaver }));
const rawBody = { value: Buffer.alloc(0) };

function rawBodySaver(req, res, buf) {
  rawBody.value = buf;
}

const {
  PORT = 3000,
  VERIFY_TOKEN,
  WHATSAPP_TOKEN,
  PHONE_NUMBER_ID,
  GRAPH_API_VERSION = "v21.0",
  APP_SECRET,
  UPSTASH_REDIS_REST_URL,
  UPSTASH_REDIS_REST_TOKEN,
  MAX_LISTS_PER_24H = "3",
} = process.env;

const redis = new Redis({
  url: UPSTASH_REDIS_REST_URL,
  token: UPSTASH_REDIS_REST_TOKEN,
});

const FAQ_ANSWERS = {
  faq_location:
    'Hi there! Our office and studio are located in Delhi NCR. All orders are processed for dispatch within 1-3 days. Based on your location, you should receive your order within 2-7 days of dispatch! Read more - https://www.phantomcat.shop/pages/about-us',
  faq_discount:
    'Hi there! Use code "MEOW10" during checkout for an additional 10% off! Make sure to check out our combos and BYOB deals and save upto 40%. View - https://www.phantomcat.shop/pages/sale',
  faq_order:
    'Hi there, kindly note that all orders are processed for dispatch within 1-3 days. You should receive live tracking details on your registered email as soon as your order is processed for dispatch! You may also login with your registered email to check your order status - https://shopify.com/73375154266/account/orders',
  faq_help:
    'Kindly write to us at help@phantomcat.shop and a representative will be in touch with you within 12-24 hours. Alternatively, feel free to leave a quick message on the link below: https://www.phantomcat.shop/pages/contact',
};

function verifySignature(req) {
  if (!APP_SECRET) return true;
  const signature = req.get("x-hub-signature-256");
  if (!signature) return false;
  const expected = crypto
    .createHmac("sha256", APP_SECRET)
    .update(rawBody.value)
    .digest("hex");
  return signature === `sha256=${expected}`;
}

async function sendWhatsAppMessage(to, payload) {
  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        ...payload,
      }),
    }
  );
  const data = await res.json();
  if (!res.ok) console.error("WhatsApp API error:", data);
  return data;
}

async function sendFaqList(to) {
  return sendWhatsAppMessage(to, {
    type: "interactive",
    interactive: {
      type: "list",
      header: { type: "text", text: "Phantom Cat" },
      body: {
        text: "How can we help you today? Please pick a question below.",
      },
      footer: { text: "Phantom Cat Support" },
      action: {
        button: "View questions",
        sections: [
          {
            title: "FAQs",
            rows: [
              { id: "faq_location", title: "Where are you located?" },
              { id: "faq_discount", title: "Is there any discount?" },
              { id: "faq_order", title: "Where is my order?" },
              { id: "faq_help", title: "Need more help?" },
            ],
          },
        ],
      },
    },
  });
}

async function sendFaqAnswer(to, rowId) {
  const text = FAQ_ANSWERS[rowId];
  if (!text) return;
  return sendWhatsAppMessage(to, {
    type: "text",
    text: { body: text },
  });
}

async function canSendList(waId) {
  const key = `faq:list:${waId}`;
  const count = Number((await redis.get(key)) || 0);
  const max = Number(MAX_LISTS_PER_24H);
  if (count >= max) return false;

  const newCount = await redis.incr(key);
  if (newCount === 1) await redis.expire(key, 60 * 60 * 24);
  return true;
}

app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post("/webhook", async (req, res) => {
  res.sendStatus(200);

  if (!verifySignature(req)) {
    console.error("Invalid webhook signature");
    return;
  }

  try {
    const entry = req.body?.entry?.[0];
    const change = entry?.changes?.[0];
    const value = change?.value;
    const messages = value?.messages || [];

    for (const message of messages) {
      const from = message.from;

      if (message.type === "interactive" && message.interactive?.type === "list_reply") {
        const rowId = message.interactive.list_reply.id;
        await sendFaqAnswer(from, rowId);
        continue;
      }

      // Any other inbound message (typed text, image, etc.) => try to send list
      const allowed = await canSendList(from);
      if (allowed) {
        await sendFaqList(from);
      }
    }
  } catch (err) {
    console.error("Webhook handler error:", err);
  }
});

app.get("/", (_req, res) => res.send("Phantom Cat WhatsApp FAQ bot running"));

app.listen(PORT, () => {
  console.log(`Listening on port ${PORT}`);
});
