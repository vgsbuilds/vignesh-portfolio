const ALLOWED_ORIGIN = "https://vigneshs.dev";
const MIN_BODY = 20;
const MAX_BODY = 500;

const REACTIONS = new Set(["👍", "❤️", "🔥", "💡"]);
const ARTICLE_RE = /^[a-z0-9-]{1,100}$/;

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin":
      origin === ALLOWED_ORIGIN ? ALLOWED_ORIGIN : "null",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff"
  };
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(origin)
    }
  });
}

async function sha256(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );

  return [...new Uint8Array(digest)]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashEmail(email, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(email)
  );

  return [...new Uint8Array(digest)]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));

  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function validEmail(email) {
  return (
    typeof email === "string" &&
    email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  );
}

function cleanName(name) {
  return typeof name === "string"
    ? name.trim().replace(/[<>\u0000-\u001f]/g, "").slice(0, 60)
    : "";
}

function cleanBody(body) {
  return typeof body === "string" ? body.trim() : "";
}

async function readJson(request) {
  const length = Number(request.headers.get("Content-Length") || 0);

  if (length > 12000) return null;

  return request.json().catch(() => null);
}

async function verifyTurnstile(token, ip, secret) {
  if (!token || !secret) return false;

  const form = new FormData();

  form.append("secret", secret);
  form.append("response", token);

  if (ip) form.append("remoteip", ip);

  const response = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    {
      method: "POST",
      body: form
    }
  );

  if (!response.ok) return false;

  const result = await response.json();

  return (
    result.success === true &&
    result.hostname === "vigneshs.dev"
  );
}


async function allowRequest(env, ip, route, article, limit) {
  const minute = Math.floor(Date.now() / 60000);
  const bucket = await hashEmail(`${ip || "unknown"}|${route}|${article}|${minute}`, env.TURNSTILE_SECRET);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (bucket_key, hits, created_at)
     VALUES (?, 1, unixepoch())
     ON CONFLICT(bucket_key) DO UPDATE SET hits = hits + 1
     RETURNING hits`
  ).bind(bucket).first();
  return Number(row?.hits || 0) <= limit;
}

async function sameSecret(a, b) {
  const left = await sha256(String(a || ""));
  const right = await sha256(String(b || ""));
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0 && Boolean(a) && Boolean(b);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";

    if (origin && origin !== ALLOWED_ORIGIN) {
      return json({ error: "Origin not allowed." }, 403, origin);
    }

    if (request.method === "OPTIONS") {
      if (origin !== ALLOWED_ORIGIN) {
        return new Response(null, { status: 403 });
      }

      return new Response(null, {
        status: 204,
        headers: corsHeaders(origin)
      });
    }

    if (!env.DB || !env.TURNSTILE_SECRET) {
      return json(
        { error: "Service is not configured yet." },
        503,
        origin
      );
    }

    const url = new URL(request.url);
    const article = url.searchParams.get("article") || "";

    if (!ARTICLE_RE.test(article)) {
      return json({ error: "Invalid article." }, 400, origin);
    }

    try {

      // GET COMMENTS
      if (
        request.method === "GET" &&
        url.pathname === "/comments"
      ) {
        const { results } = await env.DB.prepare(
          `SELECT id, display_name, body, created_at, updated_at
           FROM comments
           WHERE article_id = ?
           ORDER BY created_at DESC
           LIMIT 100`
        ).bind(article).all();

        return json(
          { comments: results || [] },
          200,
          origin
        );
      }

      return json({ error: "Not found." }, 404, origin);

    } catch (error) {
      return json(
        { error: "Something went wrong. Please try again later." },
        500,
        origin
      );
    }
  }
}        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        if (!(await allowRequest(env, ip, "comment", article, 5))) {
          return json({ error: "Too many attempts. Please wait a minute and try again." }, 429, origin);
        }

        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        if (!(await allowRequest(env, ip, "edit", article, 10))) {
          return json({ error: "Too many edit attempts. Please wait a minute and try again." }, 429, origin);
        }

;