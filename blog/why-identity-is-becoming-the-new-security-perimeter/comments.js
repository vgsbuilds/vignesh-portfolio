(() => {
  "use strict";
  const API = "https://vignesh-blog-api.vigneshsubramanian2910.workers.dev";
  const ARTICLE = "why-identity-is-becoming-the-new-security-perimeter";
  const SITE_KEY = "0x4AAAAAAGYqDwb81gtCIMYy";
  const $ = (selector) => document.querySelector(selector);
  const form = $("#comment-form");
  if (!form) return;

  let selectedReaction = null;
  let commentWidget = null;
  let reactionWidget = null;
  const editKey = (id) => "blog-comment-edit:" + ARTICLE + ":" + id;

  function status(id, message, error = false) {
    const node = $(id);
    node.textContent = message;
    node.classList.toggle("error", error);
  }

  async function request(path, options = {}) {
    const response = await fetch(API + path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Request failed. Please try again.");
    return data;
  }

  function turnstileToken(widget) {
    if (widget === null || !window.turnstile) return "";
    return window.turnstile.getResponse(widget);
  }

  function renderTurnstile() {
    if (!window.turnstile || commentWidget !== null) return;
    commentWidget = window.turnstile.render("#comment-turnstile", {
      sitekey: SITE_KEY,
      theme: "light",
      callback: () => {},
      "expired-callback": () => {},
      "error-callback": () => {}
    });
    reactionWidget = window.turnstile.render("#reaction-turnstile", {
      sitekey: SITE_KEY,
      theme: "light",
      callback: () => {},
      "expired-callback": () => {},
      "error-callback": () => {}
    });
  }

  function refreshWidget(widget) {
    if (window.turnstile && widget !== null) window.turnstile.reset(widget);
  }

  function dateLabel(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, {
      year: "numeric", month: "short", day: "numeric"
    });
  }

  function renderComments(comments) {
    const list = $("#comment-list");
    list.replaceChildren();
    if (!comments.length) {
      const empty = document.createElement("p");
      empty.className = "comments-muted";
      empty.textContent = "No comments yet. You can start the conversation.";
      list.append(empty);
      return;
    }

    comments.forEach((comment) => {
      const card = document.createElement("article");
      card.className = "comment-item";
      const head = document.createElement("div");
      head.className = "comment-head";
      const author = document.createElement("span");
      author.className = "comment-author";
      author.textContent = comment.display_name || "Reader";
      const date = document.createElement("span");
      date.className = "comment-date";
      date.textContent = dateLabel(comment.updated_at || comment.created_at) +
        (comment.updated_at ? " · edited" : "");
      head.append(author, date);

      const body = document.createElement("p");
      body.className = "comment-body";
      body.textContent = comment.body || "";
      card.append(head, body);

      const token = localStorage.getItem(editKey(comment.id));
      if (token) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "reaction-button";
        edit.textContent = "Edit your comment";
        edit.addEventListener("click", () => showEditor(card, comment, token));
        card.append(edit);
      }
      list.append(card);
    });
  }

  function showEditor(card, comment, token) {
    if (card.querySelector(".comment-edit")) return;
    const wrapper = document.createElement("form");
    wrapper.className = "comment-edit";
    const textarea = document.createElement("textarea");
    textarea.minLength = 20;
    textarea.maxLength = 500;
    textarea.required = true;
    textarea.value = comment.body;
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = "Save changes";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "reaction-button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => wrapper.remove());
    const message = document.createElement("p");
    message.className = "comment-status";
    wrapper.append(textarea, save, cancel, message);
    wrapper.addEventListener("submit", async (event) => {
      event.preventDefault();
      const challenge = turnstileToken(commentWidget);
      if (!challenge) {
        message.textContent = "Please complete the bot check above first.";
        return;
      }
      save.disabled = true;
      try {
        await request("/comments/" + encodeURIComponent(comment.id) + "?article=" + ARTICLE, {
          method: "PATCH",
          body: JSON.stringify({ body: textarea.value, editToken: token, turnstileToken: challenge })
        });
        message.textContent = "Your comment was updated.";
        refreshWidget(commentWidget);
        await loadComments();
      } catch (error) {
        message.textContent = error.message;
        message.classList.add("error");
        refreshWidget(commentWidget);
      } finally {
        save.disabled = false;
      }
    });
    card.append(wrapper);
    textarea.focus();
  }

  async function loadComments() {
    try {
      const data = await request("/comments?article=" + ARTICLE);
      renderComments(Array.isArray(data.comments) ? data.comments : []);
    } catch (error) {
      const list = $("#comment-list");
      list.textContent = error.message;
    }
  }

  async function loadReactions() {
    try {
      const data = await request("/reactions?article=" + ARTICLE);
      const counts = new Map((data.reactions || []).map((item) => [item.reaction, item.count]));
      const target = $("#reaction-counts");
      target.replaceChildren();
      ["👍", "❤️", "🔥", "💡"].forEach((emoji) => {
        const pill = document.createElement("span");
        pill.className = "reaction-button";
        pill.textContent = emoji + " " + (counts.get(emoji) || 0);
        target.append(pill);
      });
    } catch (error) {
      status("#reaction-status", error.message, true);
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const values = new FormData(form);
    const token = turnstileToken(commentWidget);
    if (!token) {
      status("#comment-status", "Please complete the bot check before posting.", true);
      return;
    }
    button.disabled = true;
    status("#comment-status", "Posting your comment…");
    try {
      const data = await request("/comments?article=" + ARTICLE, {
        method: "POST",
        body: JSON.stringify({
          name: values.get("name"),
          email: values.get("email"),
          body: values.get("body"),
          turnstileToken: token
        })
      });
      if (data.editToken && data.comment && data.comment.id) {
        localStorage.setItem(editKey(data.comment.id), data.editToken);
      }
      form.reset();
      refreshWidget(commentWidget);
      status("#comment-status", "Thanks — your comment is now published.");
      await loadComments();
    } catch (error) {
      status("#comment-status", error.message, true);
      refreshWidget(commentWidget);
    } finally {
      button.disabled = false;
    }
  });

  $("#reaction-choices").addEventListener("click", (event) => {
    const button = event.target.closest("[data-reaction]");
    if (!button) return;
    selectedReaction = button.dataset.reaction;
    $("#reaction-choices").querySelectorAll("button").forEach((item) => {
      item.setAttribute("aria-pressed", String(item === button));
      item.style.borderColor = item === button ? "var(--accent)" : "";
      item.style.background = item === button ? "#f1f5ff" : "";
    });
    status("#reaction-status", "Selected " + selectedReaction + ". Enter your email and complete the bot check.");
  });

  $("#reaction-submit").addEventListener("click", async () => {
    const email = $("#reaction-email").value.trim();
    const token = turnstileToken(reactionWidget);
    if (!email || !selectedReaction) {
      status("#reaction-status", "Enter your email and choose a reaction.", true);
      return;
    }
    if (!token) {
      status("#reaction-status", "Please complete the bot check below.", true);
      return;
    }
    const button = $("#reaction-submit");
    button.disabled = true;
    try {
      await request("/reactions?article=" + ARTICLE, {
        method: "POST",
        body: JSON.stringify({ email, reaction: selectedReaction, turnstileToken: token })
      });
      status("#reaction-status", "Thanks — your reaction has been saved.");
      refreshWidget(reactionWidget);
      await loadReactions();
    } catch (error) {
      status("#reaction-status", error.message, true);
      refreshWidget(reactionWidget);
    } finally {
      button.disabled = false;
    }
  });

  const turnstileTimer = window.setInterval(() => {
    if (window.turnstile) {
      window.clearInterval(turnstileTimer);
      renderTurnstile();
    }
  }, 250);
  loadComments();
  loadReactions();
})();