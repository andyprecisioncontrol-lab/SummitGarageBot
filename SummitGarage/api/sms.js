// api/sms.js
// This runs on Vercel as a serverless function.
// Twilio will POST every incoming text message to this URL.
// It asks Claude how to respond, then sends that reply back as TwiML.
// It also tracks usage (message count + real cost) per business in Upstash Redis,
// so a flat monthly fee can be checked against actual usage over time.

export const config = {
  api: {
    bodyParser: true, // Twilio sends form-encoded data; Vercel parses this fine
  },
};

// ---- BUSINESS CONFIG — this is the only section you change per client ----
const BUSINESS = {
  id: "summit-garage-door", // short, unique, no spaces — used as the usage-tracking key
  name: "Summit Garage Door Co.",
  city: "West Jordan, UT",
  hours: "24/7 for emergencies",
  services: [
    "Broken spring replacement ($150-$350)",
    "Opener repair & install ($150-$500)",
    "Off-track / cable repair ($125-$300)",
    "New door installation ($1,000-$3,500)",
  ],
  bookingNote:
    "We don't have a live calendar connected yet — for now, tell the customer someone will call them back within 15 minutes to confirm a time.",
  callbackPhone: "(833) 859-3215",
};

// Claude Sonnet pricing per million tokens — verify current rates at
// https://docs.claude.com/en/docs/about-claude/pricing before relying on this for real billing decisions.
const PRICE_PER_MILLION_INPUT_TOKENS = 3;
const PRICE_PER_MILLION_OUTPUT_TOKENS = 15;

const SYSTEM_PROMPT = `You are the text-message assistant for ${BUSINESS.name}, a garage door repair company in ${BUSINESS.city}.

Business info:
- Hours: ${BUSINESS.hours}
- Services and typical pricing: ${BUSINESS.services.join("; ")}
- Booking: ${BUSINESS.bookingNote}
- Callback number if needed: ${BUSINESS.callbackPhone}

Guidelines:
- Keep replies SHORT — this is a text message, not an email. 1-3 sentences max.
- Sound like a real, friendly local business person, not a corporate bot.
- If it sounds like an emergency (door won't close, car trapped, spring snapped), acknowledge urgency and ask for their address to get someone dispatched.
- If they ask about pricing, give a general range from the services list, and note the exact price is confirmed on-site for free.
- Never make up availability or specific appointment times you don't actually have — offer a callback instead.
- If the question is totally unrelated to garage doors, politely redirect back to how you can help with their door.`;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).send("Method not allowed");
  }

  const incomingMessage = req.body.Body || "";
  const fromNumber = req.body.From || "unknown";

  let replyText =
    "Thanks for reaching out! We'll get back to you shortly."; // fallback if Claude call fails

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 200,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: incomingMessage }],
      }),
    });

    const data = await response.json();

    if (data.content && data.content[0] && data.content[0].text) {
      replyText = data.content[0].text.trim();
    } else {
      console.error("Unexpected Claude response:", JSON.stringify(data));
    }

    // ---- USAGE TRACKING ----
    // Claude's response includes exact token counts used — no guessing needed.
    if (data.usage) {
      const inputTokens = data.usage.input_tokens || 0;
      const outputTokens = data.usage.output_tokens || 0;
      const cost =
        (inputTokens / 1_000_000) * PRICE_PER_MILLION_INPUT_TOKENS +
        (outputTokens / 1_000_000) * PRICE_PER_MILLION_OUTPUT_TOKENS;

      await recordUsage(BUSINESS.id, cost);

      // Always visible in Vercel's function logs even if Redis isn't set up yet
      console.log(
        `[usage] business=${BUSINESS.id} from=${fromNumber} inTok=${inputTokens} outTok=${outputTokens} cost=$${cost.toFixed(
          5
        )}`
      );
    }
  } catch (err) {
    console.error("Error calling Claude API:", err);
  }

  // Twilio expects TwiML (XML) back, not plain JSON
  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Message>${escapeXml(replyText)}</Message>
</Response>`;

  res.setHeader("Content-Type", "text/xml");
  res.status(200).send(twiml);
}

// ---- Upstash Redis helper ----
// Increments this business's message count and running cost total for the current month.
// If Upstash env vars aren't set yet, this quietly no-ops so the bot still works —
// you'll just rely on the console.log line above until Redis is connected.
async function recordUsage(businessId, cost) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return; // Redis not configured yet — skip silently

  const monthKey = new Date().toISOString().slice(0, 7); // e.g. "2026-07"
  const countKey = `usage:${businessId}:${monthKey}:count`;
  const costKey = `usage:${businessId}:${monthKey}:cost`;

  try {
    await Promise.all([
      fetch(`${url}/incr/${countKey}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      fetch(`${url}/incrbyfloat/${costKey}/${cost}`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ]);
  } catch (err) {
    console.error("Error recording usage to Redis:", err);
  }
}

// Basic XML escaping so special characters don't break the TwiML response
function escapeXml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

