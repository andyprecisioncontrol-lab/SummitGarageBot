// api/usage.js
// Visit yourdomain.vercel.app/api/usage?business=summit-garage-door in a browser
// to see this month's message count and real API cost so far.
//
// NOTE: this has no authentication — fine for your own testing, but before using
// this for real clients, add a simple password check or move it behind a login.

export default async function handler(req, res) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    return res.status(200).json({
      error: "Upstash Redis isn't configured yet — see the setup steps to add it.",
    });
  }

  const businessId = req.query.business || "summit-garage-door";
  const monthKey = new Date().toISOString().slice(0, 7); // e.g. "2026-07"
  const countKey = `usage:${businessId}:${monthKey}:count`;
  const costKey = `usage:${businessId}:${monthKey}:cost`;

  try {
    const [countRes, costRes] = await Promise.all([
      fetch(`${url}/get/${countKey}`, { headers: { Authorization: `Bearer ${token}` } }),
      fetch(`${url}/get/${costKey}`, { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    const countData = await countRes.json();
    const costData = await costRes.json();

    const messageCount = parseInt(countData.result || "0", 10);
    const totalCost = parseFloat(costData.result || "0");

    res.status(200).json({
      business: businessId,
      month: monthKey,
      messageCount,
      totalApiCost: `$${totalCost.toFixed(4)}`,
      note: "This is real Claude API cost based on actual tokens used — not an estimate.",
    });
  } catch (err) {
    res.status(500).json({ error: "Could not fetch usage data.", details: String(err) });
  }
}
