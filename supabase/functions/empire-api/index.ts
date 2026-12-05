// Empire Assistant backend gateway. Provider keys stay in Supabase Edge Function secrets.
// Required secrets: TWELVE_DATA_API_KEY, GEMINI_API_KEY.
// Optional secrets: GEMINI_MODEL, APP_ALLOWED_ORIGIN.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Origin": Deno.env.get("APP_ALLOWED_ORIGIN") || "*",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: corsHeaders });
const limited = new Map<string, { count: number; start: number }>();
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 24;

function rateLimit(key: string): boolean {
  const now = Date.now();
  const current = limited.get(key);
  if (!current || now - current.start > WINDOW_MS) {
    limited.set(key, { count: 1, start: now });
    return true;
  }
  current.count += 1;
  return current.count <= MAX_REQUESTS;
}

function requireClientKey(req: Request): boolean {
  const expected = Deno.env.get("SUPABASE_ANON_KEY");
  // If configured, require the project's public anon/publishable key.
  // This is not authentication; apply platform-level rate limiting/auth before production launch.
  const provided = req.headers.get("apikey");
  return !!provided && (!expected || provided === expected);
}

async function getQuote(symbol: string, apiKey: string) {
  const url = new URL("https://api.twelvedata.com/quote");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("apikey", apiKey);
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  const data = await response.json();
  if (!response.ok || data.status === "error" || !data.close) {
    throw new Error(data.message || `No quote returned for ${symbol}`);
  }
  return {
    symbol: String(data.symbol || symbol).replace("/", "/"),
    price: Number(data.close),
    change: Number(data.percent_change || 0),
    source: "LIVE",
    timestamp: data.datetime || new Date().toISOString(),
  };
}

async function getCandles(symbol: string, interval: string, apiKey: string) {
  const allowed = new Set(["15min", "1h", "4h", "1day", "1week"]);
  if (!allowed.has(interval)) throw new Error("Unsupported candle interval");
  const url = new URL("https://api.twelvedata.com/time_series");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", interval);
  url.searchParams.set("outputsize", "100");
  url.searchParams.set("apikey", apiKey);
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  const data = await response.json();
  if (!response.ok || data.status === "error" || !Array.isArray(data.values)) {
    throw new Error(data.message || `No candle data returned for ${symbol}`);
  }
  const candles = data.values.map((v: Record<string, string>) => ({
    time: Math.floor(new Date(v.datetime).getTime() / 1000),
    open: Number(v.open), high: Number(v.high), low: Number(v.low), close: Number(v.close),
  })).filter((v: { time: number; open: number; high: number; low: number; close: number }) =>
    Number.isFinite(v.time) && [v.open, v.high, v.low, v.close].every(Number.isFinite)
  ).sort((a: { time: number }, b: { time: number }) => a.time - b.time);
  return { symbol, interval, source: "LIVE", candles };
}

async function askGemini(messages: unknown[], context: Record<string, unknown>) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("AI is not configured. Add GEMINI_API_KEY to Supabase Edge Function secrets.");
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 16) throw new Error("Provide between 1 and 16 conversation messages.");
  const clean = messages.map((m) => {
    const item = m as Record<string, unknown>;
    const role = item.role === "assistant" || item.role === "model" ? "model" : "user";
    const content = String(item.content || "").slice(0, 5000);
    return { role, parts: [{ text: content }] };
  }).filter((m) => m.parts[0].text.trim());
  while (clean.length && clean[0].role === "model") clean.shift();
  if (!clean.length) throw new Error("Message content is empty.");
  const system = `You are Empire Assistant, a research and education assistant powered by Empire Trade Markets. You do not execute trades, connect to broker accounts, or provide guaranteed signals. Your task is to explain concepts, help structure scenarios, and encourage disciplined risk management.\n\nOperating rules:\n- Do not invent current prices, chart patterns, economic releases, news, or indicator values. If verified market data was not supplied in the user's message, say that you cannot verify current conditions.\n- Treat the provided context as user-supplied context, not verified market data.\n- Separate observations, assumptions, bullish scenario, bearish scenario, and invalidation conditions where appropriate.\n- Never promise profits, win rates, or certainty. Do not pressure the user to trade.\n- Explain that leveraged forex trading can cause rapid losses. Keep risk discussion conservative and educational.\n- Do not provide automatic execution instructions, broker credentials handling, or claim to have placed an order.\n- Be clear, structured, practical, and concise. Ask for missing instrument/timeframe/context when needed. When teaching beginners, define jargon in plain English, use everyday comparisons and numerical examples, then ask one short check-for-understanding question.\n\nWorkspace context (not independently verified): ${JSON.stringify(context).slice(0, 1500)}`;
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: clean,
      generationConfig: { temperature: 0.35, maxOutputTokens: 1200 },
    }),
    signal: AbortSignal.timeout(35_000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `AI provider request failed (${response.status})`);
  const reply = data.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("\n").trim();
  if (!reply) throw new Error("The AI provider returned no text. Try again.");
  return { reply, model, provider: "Gemini" };
}


async function analyzeChartImage(imageBase64: string, mimeType: string, prompt: string, context: Record<string, unknown>) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("AI is not configured. Add GEMINI_API_KEY to Supabase Edge Function secrets.");
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) throw new Error("Only JPEG, PNG and WEBP images are supported.");
  // A 5 MB image becomes roughly 6.7 MB in base64. Reject oversized payloads before forwarding.
  if (typeof imageBase64 !== "string" || imageBase64.length < 100 || imageBase64.length > 7_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) {
    throw new Error("Invalid image data or image exceeds the 5 MB limit.");
  }
  const model = Deno.env.get("GEMINI_VISION_MODEL") || Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
  const system = `You are Empire Assistant, an educational forex chart mentor. Analyze the supplied trading-platform screenshot carefully.
Rules:
- Describe only information visibly present in the image. Never invent the symbol, timeframe, current price, indicator values, account balance, or broker details. If unreadable, say so.
- Explain chart concepts in simple beginner-friendly English and define technical terms.
- Separate visible observations from interpretation and uncertainty.
- If discussing support/resistance, describe them as approximate zones only when the screenshot clearly supports that reading; do not fabricate exact levels.
- Offer balanced bullish and bearish possibilities when appropriate, plus what evidence would weaken each idea.
- Do not give guaranteed signals, profit promises, or personalized instructions to buy/sell. Never execute trades.
- If the screenshot includes account identifiers, balances, names or other private data, do not repeat them. Encourage the user to crop sensitive details in future.
- End with a short educational takeaway and one useful question the learner can investigate.
User context (not independently verified): ${JSON.stringify(context).slice(0, 1000)}`;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [
        { text: String(prompt || "Explain this MetaTrader 5 chart for a beginner. Describe visible information, uncertainty, and educational scenarios.") .slice(0, 2500) },
        { inlineData: { mimeType, data: imageBase64 } },
      ] }],
      generationConfig: { temperature: 0.25, maxOutputTokens: 1600 },
    }),
    signal: AbortSignal.timeout(45_000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `Image analysis failed (${response.status})`);
  const reply = data.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || "").join("\\n").trim();
  if (!reply) throw new Error("The AI provider returned no image analysis. Try a clearer screenshot.");
  return { reply, model, provider: "Gemini", mode: "image-analysis" };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!requireClientKey(req)) return json({ error: "Invalid project API key" }, 401);
  const client = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "anonymous";
  if (!rateLimit(client)) return json({ error: "Rate limit reached. Wait one minute and try again." }, 429);
  try {
    const body = await req.json();
    const action = String(body.action || "");
    if (action === "health") return json({ ok: true, message: "Empire Assistant backend is reachable.", timestamp: new Date().toISOString() });
    if (action === "quotes") {
      const apiKey = Deno.env.get("TWELVE_DATA_API_KEY");
      if (!apiKey) return json({ error: "Market data is not configured. Add TWELVE_DATA_API_KEY to Supabase secrets." }, 503);
      const symbols = String(body.symbols || "EUR/USD").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 8);
      if (!symbols.length || symbols.some((s) => !/^[A-Z0-9]{3,10}\/[A-Z0-9]{3,10}$/.test(s))) return json({ error: "Invalid instrument symbol list." }, 400);
      const results = await Promise.allSettled(symbols.map((s) => getQuote(s, apiKey)));
      const quotes = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof getQuote>>> => r.status === "fulfilled").map((r) => r.value);
      const errors = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => String(r.reason?.message || "Quote unavailable"));
      if (!quotes.length) return json({ error: errors[0] || "No quotes available" }, 502);
      return json({ quotes, errors });
    }
    if (action === "candles") {
      const apiKey = Deno.env.get("TWELVE_DATA_API_KEY");
      if (!apiKey) return json({ error: "Market data is not configured." }, 503);
      const symbol = String(body.symbol || "EUR/USD").trim().toUpperCase();
      if (!/^[A-Z0-9]{3,10}\/[A-Z0-9]{3,10}$/.test(symbol)) return json({ error: "Invalid instrument symbol." }, 400);
      return json(await getCandles(symbol, String(body.interval || "1h"), apiKey));
    }
    if (action === "assistant") {
      const messages = body.messages;
      const context = (body.context && typeof body.context === "object") ? body.context : {};
      return json(await askGemini(messages, context));
    }
    if (action === "image-analysis") {
      const context = (body.context && typeof body.context === "object") ? body.context : {};
      return json(await analyzeChartImage(
        String(body.imageBase64 || ""),
        String(body.mimeType || ""),
        String(body.prompt || ""),
        context,
      ));
    }
    return json({ error: "Unknown action. Supported actions: health, quotes, candles, assistant, image-analysis." }, 400);
  } catch (error) {
    console.error("Empire API error:", error);
    const message = error instanceof Error ? error.message : "Unexpected backend error";
    return json({ error: message }, 500);
  }
});
