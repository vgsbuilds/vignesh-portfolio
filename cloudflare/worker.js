const ALLOWED_ORIGIN = "https://vigneshs.dev";
const MIN_BODY = 20;
const MAX_BODY = 500;
const ARTICLE_RE = /^[a-z0-9-]{1,100}$/;
const WORKER_ORIGIN = "https://vignesh-blog-api.vigneshsubramanian2910.workers.dev";
const ALLOWED_ORIGINS = new Set([ALLOWED_ORIGIN, WORKER_ORIGIN]);

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "null",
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
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors(origin) }
  });
}
async function digest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function validEmail(value) {
  return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
function cleanName(value) {
  return typeof value === "string" ? value.trim().replace(/[<>\u0000-\u001f]/g, "").slice(0, 60) : "";
}
function cleanBody(value) {
  return typeof value === "string" ? value.trim() : "";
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
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  if (!response.ok) return false;
  const result = await response.json();
  return result.success === true && result.hostname === "vigneshs.dev";
}
async function allowRequest(env, ip, route, article, limit) {
  const minute = Math.floor(Date.now() / 60000);
  const bucket = await hmac(`${ip || "unknown"}|${route}|${article}|${minute}`, env.TURNSTILE_SECRET);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (bucket_key, hits, created_at) VALUES (?, 1, unixepoch())
     ON CONFLICT(bucket_key) DO UPDATE SET hits = hits + 1 RETURNING hits`
  ).bind(bucket).first();
  return Number(row?.hits || 0) <= limit;
}
async function matchesSecret(a, b) {
  if (!a || !b) return false;
  const left = await digest(a);
  const right = await digest(b);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}


function adminPage(article) {
  const safeArticle = JSON.stringify(article);
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Comment admin</title>
  <style>body{font:16px system-ui;max-width:800px;margin:40px auto;padding:0 18px;color:#172033}input{padding:10px;width:min(100%,420px)}button{padding:9px 13px;cursor:pointer}.card{border:1px solid #ddd;border-radius:9px;padding:14px;margin:12px 0}.muted{color:#667085}</style></head><body>
  <h1>Comment admin</h1><p class="muted">Private moderation page. Your key is used only for admin requests and is not saved.</p>
  <label>Admin key <input id="key" type="password" autocomplete="current-password"></label> <button id="load">Load comments</button>
  <p id="status" aria-live="polite"></p><div id="comments"></div>
  <script>
  const article=${safeArticle}, key=document.getElementById("key"), status=document.getElementById("status"), list=document.getElementById("comments");
  async function load(){status.textContent="Loading…";list.replaceChildren();try{
    const r=await fetch("/comments?article="+encodeURIComponent(article),{cache:"no-store"}),d=await r.json();if(!r.ok)throw Error(d.error||"Could not load comments");
    status.textContent=d.comments.length+" comments";
    for(const item of d.comments){const card=document.createElement("div");card.className="card";const who=document.createElement("p");who.textContent=item.display_name+" · "+item.created_at;const body=document.createElement("p");body.textContent=item.body;const del=document.createElement("button");del.textContent="Delete";del.onclick=async()=>{if(!confirm("Delete this comment permanently?"))return;del.disabled=true;try{const x=await fetch("/admin/comments/"+encodeURIComponent(item.id)+"?article="+encodeURIComponent(article),{method:"DELETE",headers:{Authorization:"Bearer "+key.value}});const result=await x.json();if(!x.ok)throw Error(result.error||"Delete failed");card.remove();status.textContent="Comment deleted";}catch(e){status.textContent=e.message;del.disabled=false;}};card.append(who,body,del);list.append(card);}
  }catch(e){status.textContent=e.message;}}
  document.getElementById("load").onclick=load;
  </script></body></html>`,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}


export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed." }, 403, origin);
    if (request.method === "OPTIONS") {
      if (!ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors(origin) });
    }
    if (!env.DB || !env.TURNSTILE_SECRET) return json({ error: "Service is not configured yet." }, 503, origin);

    const url = new URL(request.url);
    const article = url.searchParams.get("article") || "";
    if (!ARTICLE_RE.test(article)) return json({ error: "Invalid article." }, 400, origin);

    try {
      if (request.method === "GET" && url.pathname === "/admin") {
        return adminPage(article);
      }

      if (request.method === "DELETE" && url.pathname.startsWith("/admin/comments/")) {
        if (!env.ADMIN_DELETE_TOKEN) return json({ error: "Admin deletion is not configured." }, 503, origin);
        const supplied = (request.headers.get("Authorization") || "").replace(/^Bearer\\s+/i, "");
        if (!(await matchesSecret(supplied, env.ADMIN_DELETE_TOKEN))) return json({ error: "Not authorized. Check your admin key." }, 403, origin);
        const id = url.pathname.slice("/admin/comments/".length);
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Invalid comment." }, 400, origin);
        const result = await env.DB.prepare("DELETE FROM comments WHERE id = ? AND article_id = ?").bind(id, article).run();
        if (!result.meta?.changes) return json({ error: "Comment not found." }, 404, origin);
        return json({ ok: true }, 200, origin);
      }

      if (request.method === "GET" && url.pathname === "/comments") {
        const { results } = await env.DB.prepare(
          `SELECT id, display_name, body, created_at, updated_at FROM comments
           WHERE article_id = ? ORDER BY created_at DESC LIMIT 100`
        ).bind(article).all();
        return json({ comments: results || [] }, 200, origin);
      }

      if (request.method === "POST" && url.pathname === "/comments") {
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        if (!(await allowRequest(env, ip, "comment", article, 5))) return json({ error: "Too many attempts. Please wait a minute and try again." }, 429, origin);
        const data = await readJson(request);
        if (!data) return json({ error: "Invalid request." }, 400, origin);
        const name = cleanName(data.name);
        const email = String(data.email || "").trim().toLowerCase();
        const body = cleanBody(data.body);
        if (!name || !validEmail(email)) return json({ error: "Enter a name and valid email address." }, 400, origin);
        if (body.length < MIN_BODY || body.length > MAX_BODY) return json({ error: "Comment must be 20–500 characters." }, 400, origin);
        if (!(await verifyTurnstile(data.turnstileToken, ip, env.TURNSTILE_SECRET))) return json({ error: "Bot check failed. Please try again." }, 400, origin);
        const emailHash = await hmac(email, env.TURNSTILE_SECRET);
        const id = crypto.randomUUID();
        const editToken = randomToken();
        const editHash = await digest(editToken);
        try {
          await env.DB.prepare(
            `INSERT INTO comments (id, article_id, display_name, email_hash, body, edit_token_hash)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).bind(id, article, name, emailHash, body, editHash).run();
        } catch {
          return json({ error: "A comment has already been submitted from this email for this article." }, 409, origin);
        }
        return json({
          comment: { id, display_name: name, body, created_at: new Date().toISOString(), updated_at: null },
          editToken
        }, 201, origin);
      }

      if (request.method === "PATCH" && url.pathname.startsWith("/comments/")) {
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        if (!(await allowRequest(env, ip, "edit", article, 10))) return json({ error: "Too many edit attempts. Please wait a minute and try again." }, 429, origin);
        const id = url.pathname.slice("/comments/".length);
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Invalid comment." }, 400, origin);
        const data = await readJson(request);
        const body = cleanBody(data?.body);
        if (!data?.editToken || body.length < MIN_BODY || body.length > MAX_BODY) return json({ error: "A valid edit token and a 20–500 character comment are required." }, 400, origin);
        if (!(await verifyTurnstile(data.turnstileToken, ip, env.TURNSTILE_SECRET))) return json({ error: "Bot check failed. Please try again." }, 400, origin);
        const tokenHash = await digest(data.editToken);
        const result = await env.DB.prepare(
          `UPDATE comments SET body = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND article_id = ? AND edit_token_hash = ?`
        ).bind(body, id, article, tokenHash).run();
        if (!result.meta?.changes) return json({ error: "Comment not found or edit permission is invalid." }, 403, origin);
        return json({ ok: true }, 200, origin);
      }

      return json({ error: "Not found." }, 404, origin);
    } catch (error) {
      return json({ error: "Something went wrong. Please try again later." }, 500, origin);
    }
  }
};
