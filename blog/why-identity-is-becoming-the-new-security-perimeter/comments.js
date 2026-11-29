(() => {
  "use strict";
  const API = "https://vignesh-blog-api.vigneshsubramanian2910.workers.dev";
  const ARTICLE = "why-identity-is-becoming-the-new-security-perimeter";
  const SITE_KEY = "0x4AAAAAAGYqDwb81gtCIMYy";
  const $ = (selector) => document.querySelector(selector);
  const form = $("#comment-form");
  if (!form) return;

  let commentWidget = null;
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

      if (adminToken) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "comment-action";
        remove.textContent = "Delete comment";
        remove.addEventListener("click", async () => {
          if (!window.confirm("Delete this comment permanently?")) return;
          try {
            await request("/comments/" + encodeURIComponent(comment.id) + "?article=" + ARTICLE, {
              method: "DELETE",
              headers: { Authorization: "Bearer " + adminToken }
            });
            await loadComments();
          } catch (error) {
            status("#comment-status", error.message, true);
            if (/unauthori[sz]ed|forbidden/i.test(error.message)) adminToken = null;
          }
        });
        card.append(remove);
      }

      const token = localStorage.getItem(editKey(comment.id));
      if (token) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "comment-action";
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
    cancel.className = "comment-action";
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


  // Keep owner tools out of the public page. Add ?admin=1 to the article URL
  // to reveal the control; the Worker still requires the private admin secret.
  let adminToken = null;
  if (new URLSearchParams(window.location.search).get("admin") === "1") {
    const adminToggle = document.createElement("button");
    adminToggle.type = "button";
    adminToggle.className = "comment-action";
    adminToggle.textContent = "Site owner: manage comments";
    adminToggle.addEventListener("click", () => {
      const entered = window.prompt("Enter your private comment deletion key.");
      if (entered === null) return;
      adminToken = entered.trim() || null;
      status("#comment-status", adminToken ? "Owner controls enabled for this browser session." : "Owner controls remain off.");
      loadComments();
    });
    $("#comment-list").before(adminToggle);
  }

  const turnstileTimer = window.setInterval(() => {
    if (window.turnstile) {
      window.clearInterval(turnstileTimer);
      renderTurnstile();
    }
  }, 250);
  loadComments();
})();