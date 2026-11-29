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


function adminPage(article, email) {
  const safeArticle = JSON.stringify(article);
  const safeEmail = JSON.stringify(email);
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Blog comment admin</title>
<style>
body{font:16px system-ui,sans-serif;max-width:850px;margin:40px auto;padding:0 18px;color:#172033;background:#fbfcfe}
h1{font-size:26px}p{color:#667085}.comment{border:1px solid #e3e7ef;border-radius:10px;padding:16px;margin:12px 0;background:#fff}
.meta{font-size:13px;color:#667085;margin-bottom:8px}.body{white-space:pre-wrap;overflow-wrap:anywhere}
button{background:#a32626;color:white;border:0;border-radius:7px;padding:9px 13px;cursor:pointer}
a{color:#2563eb}
</style></head><body>
<h1>Blog comment admin</h1>
<p>Signed in as <strong>${safeEmail}</strong>. You can delete comments here. Readers cannot access this page.</p>
<div id="status">Loading comments…</div><div id="comments"></div>
<script>
const article=${safeArticle};
const status=document.getElementById("status");
const list=document.getElementById("comments");
async function load(){
  status.textContent="Loading comments…"; list.replaceChildren();
  try{
    const r=await fetch("/comments?article="+encodeURIComponent(article),{cache:"no-store"});
    const data=await r.json(); if(!r.ok) throw new Error(data.error||"Could not load comments");
    status.textContent=data.comments.length ? data.comments.length+" comments" : "No comments yet.";
    for(const item of data.comments){
      const card=document.createElement("article");card.className="comment";
      const meta=document.createElement("div");meta.className="meta";meta.textContent=item.display_name+" · "+item.created_at;
      const body=document.createElement("div");body.className="body";body.textContent=item.body;
      const btn=document.createElement("button");btn.textContent="Delete comment";
      btn.addEventListener("click",async()=>{
        if(!confirm("Permanently delete this comment?")) return;
        btn.disabled=true;
        try{
          const d=await fetch("/admin/comments/"+encodeURIComponent(item.id)+"?article="+encodeURIComponent(article),{method:"DELETE"});
          const result=await d.json();if(!d.ok) throw new Error(result.error||"Delete failed");
          card.remove();status.textContent="Comment deleted.";
        }catch(e){status.textContent=e.message;btn.disabled=false;}
      });
      card.append(meta,body,document.createElement("br"),btn);list.append(card);
    }
  }catch(e){status.textContent=e.message;}
}
load();
</script></body></html>`,{status:200,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}

export default {
  async fetch(request, env, ctx) {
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
        if (!ctx?.access) return json({ error: "Cloudflare Access authentication required." }, 401, origin);
        const identity = await ctx.access.getIdentity();
        const email = String(identity?.email || "").trim().toLowerCase();
        const adminEmail = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
        if (!adminEmail || email !== adminEmail) return json({ error: "This account is not authorized to manage comments." }, 403, origin);
        return adminPage(article, email);
      }

      if (request.method === "DELETE" && url.pathname.startsWith("/admin/comments/")) {
        if (!ctx?.access) return json({ error: "Cloudflare Access authentication required." }, 401, origin);
        const identity = await ctx.access.getIdentity();
        const email = String(identity?.email || "").trim().toLowerCase();
        const adminEmail = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
        if (!adminEmail || email !== adminEmail) return json({ error: "This account is not authorized to delete comments." }, 403, origin);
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
