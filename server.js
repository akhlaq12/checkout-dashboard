// ============================================================
//  CheckoutChamp Dashboard – Backend Server
//  Deploy this on Render.com (free tier works fine)
//
//  WHAT YOU NEED TO CHANGE:
//    1. In your Render environment variables (or .env file):
//       CHECKOUTCHAMP_LOGIN_ID = your CheckoutChamp API username
//       CHECKOUTCHAMP_PASSWORD = your CheckoutChamp API password
//       BASE_URL               = https://api.checkoutchamp.com   (or your account URL)
//       PORT                   = 3000  (Render sets this automatically)
//
//  HOW TO DEPLOY ON RENDER:
//    1. Push this folder to a GitHub repo
//    2. Go to render.com → New Web Service → connect repo
//    3. Build command:  npm install
//    4. Start command:  node server.js
//    5. Add environment variables in Render dashboard
// ============================================================

require("dotenv").config(); // Loads .env file when running locally

const express = require("express");
const axios = require("axios");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 3000;

// ── CONFIGURATION ────────────────────────────────────────────
// These values are read from environment variables.
// Set them in Render's dashboard under "Environment".
//
// IMPORTANT:
//   CheckoutChamp does not use a typical API key header.
//   Instead, it expects loginId + password in the query string.
//   Those should belong to an "Api User" created in your CRM.
const CHECKOUTCHAMP_LOGIN_ID =
  process.env.CHECKOUTCHAMP_LOGIN_ID || "PASTE_YOUR_LOGIN_ID_HERE";
const CHECKOUTCHAMP_PASSWORD =
  process.env.CHECKOUTCHAMP_PASSWORD || "PASTE_YOUR_PASSWORD_HERE";
const BASE_URL = process.env.BASE_URL || "https://api.checkoutchamp.com";

// Product name keywords to classify 1x / 2x / 3x bottles.
// Adjust these strings to match your actual product names in CheckoutChamp.
const BOTTLE_KEYWORDS = {
  "1x": ["1 bottle", "1x", "single", "starter"],
  "2x": ["2 bottle", "2x", "double", "duo"],
  "3x": ["3 bottle", "3x", "triple", "trio"],
};

// ── CORS ─────────────────────────────────────────────────────
// Allows the frontend (GitHub Pages) to call this backend.
// If you want to restrict access to your GitHub Pages URL only,
// replace the "*" below with your Pages URL, e.g.:
//   "https://yourusername.github.io"
app.use(cors({ origin: "*" }));
app.use(express.json());

// ── HELPER: date string "YYYY-MM-DD" N days ago ───────────────
function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().split("T")[0];
}

// ── HELPER: date string "YYYY-MM-DD" N days from now ─────────
function daysFromNow(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().split("T")[0];
}

// ── HELPER: today's date as "YYYY-MM-DD" ─────────────────────
function today() {
  return new Date().toISOString().split("T")[0];
}

// ── HELPER: classify a product name into 1x / 2x / 3x ────────
// Returns "1x", "2x", "3x", or "unknown"
function classifyBottleCount(productName = "") {
  const lower = productName.toLowerCase();
  for (const [key, keywords] of Object.entries(BOTTLE_KEYWORDS)) {
    if (keywords.some((kw) => lower.includes(kw))) {
      return key;
    }
  }
  return "unknown";
}

// ── HELPER: count items per bottle size from a list ──────────
// Each item must have a "productName" field.
function countByBottleSize(items) {
  const counts = { "1x": 0, "2x": 0, "3x": 0, unknown: 0 };
  for (const item of items) {
    const size = classifyBottleCount(item.productName || item.product_name || "");
    counts[size] = (counts[size] || 0) + 1;
  }
  return counts;
}

// ── HELPER: generic CheckoutChamp API caller ─────────────────
// endpoint  = e.g. "/transactions/query"
// params    = query-string object (date filters, status, etc.)
async function callCheckoutChamp(endpoint, params = {}) {
  const url = `${BASE_URL}${endpoint}`;
  const response = await axios.get(url, {
    headers: {
      "Content-Type": "application/json",
    },
    params: {
      // CheckoutChamp expects loginId + password as query params
      // for every API call. These come from your API user.
      loginId: CHECKOUTCHAMP_LOGIN_ID,
      password: CHECKOUTCHAMP_PASSWORD,
      ...params,
      // Increase limit to fetch as many records as possible in one call.
      // CheckoutChamp's max is typically 200; adjust if needed.
      limit: 200,
    },
  });
  // CheckoutChamp wraps results differently depending on the endpoint.
  // Common shapes: { data: [...] }  or  { subscriptions: [...] }  or  [...]
  return response.data;
}

// ── HELPER: safely extract array from API response ───────────
// Tries the most common response shapes CheckoutChamp returns.
function extractArray(data, fallbackKey) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.data)) return data.data;
  if (data && Array.isArray(data[fallbackKey])) return data[fallbackKey];
  if (data && Array.isArray(data.results)) return data.results;
  return [];
}

// ════════════════════════════════════════════════════════════
//  ENDPOINT: GET /metrics
//  Returns all three metric groups as a single JSON object.
// ════════════════════════════════════════════════════════════
app.get("/metrics", async (req, res) => {
  try {
    // ── 1. SCHEDULED RENEWALS – next 7 days ─────────────────
    // Fetches active subscriptions whose next billing date falls
    // within the next 7 days.
    // Adjust the query parameter names to match CheckoutChamp's
    // actual API documentation for your account.
    const scheduledRaw = await callCheckoutChamp("/subscriptions", {
      status: "active",
      next_bill_date_from: today(),
      next_bill_date_to: daysFromNow(7),
    });
    const scheduledList = extractArray(scheduledRaw, "subscriptions");
    const scheduledRenewals = countByBottleSize(scheduledList);

    // ── 2. SHIPPED RENEWALS – last 7 days ───────────────────
    // Fetches orders that have been shipped in the last 7 days.
    // "type=renewal" filters for renewal orders only.
    // Adjust status/type values to match your CheckoutChamp setup.
    const shippedRaw = await callCheckoutChamp("/orders", {
      status: "shipped",
      type: "renewal",
      date_from: daysAgo(7),
      date_to: today(),
    });
    const shippedList = extractArray(shippedRaw, "orders");
    const shippedRenewals = countByBottleSize(shippedList);

    // ── 3. NEW SUBSCRIPTIONS – last 14 days ─────────────────
    // Fetches subscriptions created in the last 14 days.
    const newSubsRaw = await callCheckoutChamp("/subscriptions", {
      created_from: daysAgo(14),
      created_to: today(),
    });
    const newSubsList = extractArray(newSubsRaw, "subscriptions");
    const newSubscriptions = countByBottleSize(newSubsList);

    // ── RETURN JSON ─────────────────────────────────────────
    res.json({
      success: true,
      lastUpdated: new Date().toISOString(),
      scheduledRenewals,
      shippedRenewals,
      newSubscriptions,
    });
  } catch (error) {
    console.error("Error fetching metrics:", error.message);

    // ── FALLBACK: return mock data so the dashboard still renders
    //    while you're setting up the real API connection.
    //    DELETE or comment out this block once your API key is working.
    res.json({
      success: false,
      lastUpdated: new Date().toISOString(),
      error: error.message,
      scheduledRenewals: { "1x": 0, "2x": 0, "3x": 0, unknown: 0 },
      shippedRenewals: { "1x": 0, "2x": 0, "3x": 0, unknown: 0 },
      newSubscriptions: { "1x": 0, "2x": 0, "3x": 0, unknown: 0 },
    });
  }
});

// ── HEALTH CHECK ─────────────────────────────────────────────
// Visit /health in browser to confirm the server is running.
app.get("/health", (req, res) => {
  res.json({ status: "ok", time: new Date().toISOString() });
});

// ── START SERVER ─────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅  Dashboard backend running on port ${PORT}`);
  console.log(`   Health check → http://localhost:${PORT}/health`);
  console.log(`   Metrics      → http://localhost:${PORT}/metrics`);
});
