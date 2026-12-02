import { escapeHtml, postJson, showToast, state } from "./api.js";

const CATEGORIES = ["Cançons", "Artistes", "Àlbums", "Història", "Gèneres", "Descobriments"];
const CATEGORY_ICONS = {
  Tot: "⌂",
  Cançons: "♫",
  Artistes: "♬",
  Àlbums: "◉",
  Història: "◷",
  Gèneres: "◈",
  Descobriments: "✦",
};
const CATEGORY_DESCRIPTIONS = {
  Gèneres: "Parlem dels estils musicals, les seves escenes, influències i fronteres.",
};
let activeCategory = "Tot";
let sortMode = "recent";
let activePostId = null;
let editingPostId = null;
let editingCommentId = null;
let posts = [];

async function fetchJson(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "No s'han pogut carregar les converses.");
  return data;
}

function renderCommunityLinks() {
  const counts = Object.fromEntries(
    CATEGORIES.map((category) => [category, posts.filter((post) => post.category === category).length])
  );
  return ["Tot", ...CATEGORIES]
    .map(
      (category) => `
        <button class="forum-community-link ${category === activeCategory ? "active" : ""}" type="button" data-category="${escapeHtml(category)}" aria-pressed="${category === activeCategory}">
          <span class="forum-community-link-icon">${CATEGORY_ICONS[category]}</span>
          <span>${category === "Tot" ? "Tot el fòrum" : `b/${escapeHtml(category)}`}</span>
          <span class="forum-community-link-count">${category === "Tot" ? posts.length : counts[category]}</span>
        </button>
      `
    )
    .join("");
}

function renderForumAbout() {
  return `
    <aside class="forum-right-rail">
      <section class="forum-about-card">
        <div class="forum-about-cover" aria-hidden="true">♫</div>
        <div class="forum-about-copy">
          <span class="eyebrow">COMUNITAT MUSICAL</span>
          <h2>Sobre b/BEATLAS</h2>
          <p>Un lloc per compartir cançons, parlar d'artistes i descobrir històries musicals.</p>
          <div class="forum-about-stat"><strong>${posts.length}</strong><span>converses obertes</span></div>
          <button type="button" class="btn-primary" data-forum-create>＋ Nova conversa</button>
        </div>
      </section>
      <section class="forum-info-card">
        <h3>Normes de la comunitat</h3>
        <ol>
          <li>Respecta els gustos i les opinions dels altres.</li>
          <li>Afegeix context i evita els spoilers als títols.</li>
          <li>Comparteix música i dona crèdit a qui toca.</li>
        </ol>
      </section>
    </aside>
  `;
}

function renderPostList(container) {
  const visiblePosts = posts
    .filter((post) => activeCategory === "Tot" || post.category === activeCategory)
    .sort((a, b) => sortMode === "top"
      ? b.score - a.score || b.created_at.localeCompare(a.created_at)
      : b.created_at.localeCompare(a.created_at));

  container.innerHTML = `
    <div class="forum-mobile-communities" aria-label="Comunitats">
      ${renderCommunityLinks()}
    </div>
    <div class="forum-layout">
      <aside class="forum-left-rail">
        <div class="forum-left-rail-heading">COMUNITATS</div>
        ${renderCommunityLinks()}
        <div class="forum-left-rail-note">Comparteix música, idees i descobriments amb la comunitat.</div>
      </aside>
      <main class="forum-main-column">
        <header class="forum-community-banner">
          <div class="forum-community-avatar" aria-hidden="true">♫</div>
          <div class="forum-community-heading">
            <span class="eyebrow">COMUNITAT MUSICAL</span>
            <h1>${activeCategory === "Tot" ? "b/BEATLAS" : `b/${escapeHtml(activeCategory)}`}</h1>
            <p>${CATEGORY_DESCRIPTIONS[activeCategory] || "Parlem de cançons, artistes, àlbums i tot el que ens fa estimar la música."}</p>
          </div>
          <button class="btn-primary forum-create-toggle" type="button" data-forum-create aria-expanded="false">＋ Publica</button>
        </header>
        <form class="forum-compose hidden" id="forum-compose">
          <h2>Obre un tema de conversa</h2>
          <div class="form-grid">
            <div class="field">
              <label for="forum-category">Comunitat</label>
              <select id="forum-category">${CATEGORIES.map((category) => `<option value="${escapeHtml(category)}" ${category === (activeCategory === "Tot" ? CATEGORIES[0] : activeCategory) ? "selected" : ""}>b/${escapeHtml(category)}</option>`).join("")}</select>
            </div>
            <div class="field">
              <label for="forum-title">Títol</label>
              <input id="forum-title" maxlength="160" required placeholder="Què t'agradaria debatre?" />
            </div>
          </div>
          <div class="field">
            <label for="forum-body">El teu missatge</label>
            <textarea id="forum-body" rows="4" maxlength="5000" required placeholder="Comparteix una idea, una pregunta o un descobriment..."></textarea>
          </div>
          <div class="forum-compose-actions">
            <button type="button" class="btn-secondary" id="forum-compose-cancel">Cancel·la</button>
            <button type="submit" class="btn-primary">Publica conversa</button>
          </div>
        </form>
        <div class="forum-feed-toolbar">
          <strong>${activeCategory === "Tot" ? "Totes les converses" : `b/${escapeHtml(activeCategory)}`}</strong>
          <label class="forum-sort-control" for="forum-sort">
            <span>Ordena</span>
            <select id="forum-sort" aria-label="Ordena converses">
              <option value="recent" ${sortMode === "recent" ? "selected" : ""}>Més recents</option>
              <option value="top" ${sortMode === "top" ? "selected" : ""}>Més votades</option>
            </select>
          </label>
        </div>
        <div class="forum-post-list">
          ${visiblePosts.length ? visiblePosts.map((post) => `
            <article class="forum-post">
              <div class="forum-votes">
                <button class="forum-vote-btn ${post.voted ? "voted" : ""}" data-vote="${post.id}" aria-label="Vota a favor">▲</button>
                <strong>${post.score}</strong>
              </div>
              <div class="forum-post-copy">
                ${editingPostId === post.id ? renderPostEditForm(post) : `
                  <button class="forum-post-main" type="button" data-open-post="${post.id}">
                    <div class="forum-post-meta">
                      <span class="forum-post-community-avatar" aria-hidden="true">${CATEGORY_ICONS[post.category] || "♫"}</span>
                      <strong>b/${escapeHtml(post.category)}</strong>
                      <span>· Publicat per @${escapeHtml(post.username)} · ${escapeHtml(formatDate(post.created_at))}</span>
                    </div>
                    <h2>${escapeHtml(post.title)}</h2>
                    <p class="forum-post-excerpt">${escapeHtml(post.content)}</p>
                    <span class="forum-post-footer"><span>▤ ${post.comment_count} comentaris</span><span>Obre la conversa →</span></span>
                  </button>
                  ${post.author_id === state.bootstrap.me.id ? `
                    <div class="forum-owner-actions">
                      <button type="button" class="btn-secondary" data-edit-post="${post.id}">Edita</button>
                      <button type="button" class="btn-secondary" data-delete-post="${post.id}">Elimina</button>
                    </div>
                  ` : ""}
                `}
              </div>
            </article>`).join("") : `
              <div class="forum-empty-state">
                <span aria-hidden="true">${CATEGORY_ICONS[activeCategory] || "♫"}</span>
                <h2>Encara no hi ha converses aquí</h2>
                <p>Sigues la primera persona a iniciar la discussió.</p>
                <button type="button" class="btn-primary" data-forum-create>＋ Publica la primera conversa</button>
              </div>
            `}
        </div>
      </main>
      ${renderForumAbout()}
    </div>
  `;

  const setComposeOpen = (open) => {
    const form = container.querySelector("#forum-compose");
    form.classList.toggle("hidden", !open);
    container.querySelectorAll("[data-forum-create]").forEach((button) => {
      button.setAttribute("aria-expanded", String(open));
    });
    if (open) form.querySelector("#forum-title").focus();
  };
  container.querySelectorAll("[data-forum-create]").forEach((button) => {
    button.addEventListener("click", () => setComposeOpen(true));
  });
  container.querySelector("#forum-compose-cancel").addEventListener("click", () => setComposeOpen(false));
  container.querySelector("#forum-compose").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    try {
      await postJson("/api/forum/posts", {
        category: form.querySelector("#forum-category").value,
        title: form.querySelector("#forum-title").value.trim(),
        content: form.querySelector("#forum-body").value.trim(),
      });
      activeCategory = "Tot";
      await renderForumView();
      showToast("La conversa ja és al fòrum.", "success");
    } catch (error) {
      showToast(error.message, "warning");
      submit.disabled = false;
    }
  });
  container.querySelectorAll("[data-category]").forEach((button) => button.addEventListener("click", () => {
    activeCategory = button.dataset.category;
    renderPostList(container);
  }));
  container.querySelector("#forum-sort").addEventListener("change", (event) => {
    sortMode = event.target.value;
    renderPostList(container);
  });
  container.querySelectorAll("[data-open-post]").forEach((button) => button.addEventListener("click", () => openPost(button.dataset.openPost)));
  attachPostEditActions(container);
  attachVoteActions(container);
}

function attachVoteActions(container) {
  container.querySelectorAll("[data-vote]").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await postJson("/api/forum/vote", { post_id: button.dataset.vote });
        await renderForumView();
      } catch (error) {
        showToast(error.message, "warning");
        button.disabled = false;
      }
    });
  });
}

function renderPostEditForm(post) {
  return `
    <form class="forum-inline-edit-form" data-post-edit-form="${post.id}">
      <div class="field">
        <label for="post-edit-category-${post.id}">Categoria</label>
        <select id="post-edit-category-${post.id}" name="category">
          ${CATEGORIES.map((category) => `<option ${category === post.category ? "selected" : ""}>${escapeHtml(category)}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label for="post-edit-title-${post.id}">Títol</label>
        <input id="post-edit-title-${post.id}" name="title" maxlength="160" required value="${escapeHtml(post.title)}" />
      </div>
      <div class="field">
        <label for="post-edit-content-${post.id}">Missatge</label>
        <textarea id="post-edit-content-${post.id}" name="content" rows="4" maxlength="5000" required>${escapeHtml(post.content)}</textarea>
      </div>
      <div class="forum-compose-actions">
        <button type="button" class="btn-secondary" data-cancel-post-edit>Cancel·la</button>
        <button type="submit" class="btn-primary">Desa els canvis</button>
      </div>
    </form>
  `;
}

function attachPostEditActions(container) {
  container.querySelectorAll("[data-edit-post]").forEach((button) => {
    button.addEventListener("click", () => {
      editingPostId = button.dataset.editPost;
      if (activePostId) openPost(activePostId);
      else renderPostList(container);
    });
  });
  container.querySelectorAll("[data-cancel-post-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      editingPostId = null;
      if (activePostId) openPost(activePostId);
      else renderPostList(container);
    });
  });
  container.querySelectorAll("[data-post-edit-form]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = form.querySelector("[type=submit]");
      submit.disabled = true;
      try {
        await postJson("/api/forum/posts/edit", {
          post_id: form.dataset.postEditForm,
          category: form.elements.category.value,
          title: form.elements.title.value.trim(),
          content: form.elements.content.value.trim(),
        });
        editingPostId = null;
        await renderForumView();
        showToast("La conversa s'ha actualitzat.", "success");
      } catch (error) {
        showToast(error.message, "warning");
        submit.disabled = false;
      }
    });
  });
  container.querySelectorAll("[data-delete-post]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!window.confirm("Vols eliminar aquesta conversa i tots els comentaris?")) return;
      try {
        await postJson("/api/forum/posts/delete", { post_id: button.dataset.deletePost });
        activePostId = null;
        editingPostId = null;
        await renderForumView();
        showToast("La conversa s'ha eliminat.", "success");
      } catch (error) {
        showToast(error.message, "warning");
      }
    });
  });
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("ca", { day: "numeric", month: "short", year: "numeric" });
}

async function openPost(postId) {
  const container = document.getElementById("forum-content");
  if (!container) return;
  activePostId = postId;
  try {
    const { comments } = await fetchJson(`/api/forum/comments?post_id=${encodeURIComponent(postId)}`);
    const post = posts.find((item) => item.id === postId);
    if (!post) return;
    container.innerHTML = `
      <div class="forum-layout forum-detail-layout">
        <main class="forum-main-column">
          <button class="forum-back" id="forum-back">← Torna al feed</button>
          <article class="forum-detail">
            <div class="forum-votes">
              <button class="forum-vote-btn ${post.voted ? "voted" : ""}" type="button" data-vote="${post.id}" aria-label="Vota a favor">▲</button>
              <strong>${post.score}</strong>
            </div>
            <div class="forum-detail-body">
              ${editingPostId === post.id ? renderPostEditForm(post) : `
                <div class="forum-post-meta">
                  <span class="forum-post-community-avatar" aria-hidden="true">${CATEGORY_ICONS[post.category] || "♫"}</span>
                  <strong>b/${escapeHtml(post.category)}</strong>
                  <span>· Publicat per @${escapeHtml(post.username)} · ${escapeHtml(formatDate(post.created_at))}</span>
                </div>
                <h1>${escapeHtml(post.title)}</h1>
                <p>${escapeHtml(post.content)}</p>
                <div class="forum-detail-footer">${comments.length} comentaris</div>
                ${post.author_id === state.bootstrap.me.id ? `
                  <div class="forum-owner-actions">
                    <button type="button" class="btn-secondary" data-edit-post="${post.id}">Edita</button>
                    <button type="button" class="btn-secondary" data-delete-post="${post.id}">Elimina</button>
                  </div>
                ` : ""}
              `}
            </div>
          </article>
          <section class="forum-discussion">
            <h2>Comentaris <span>${comments.length}</span></h2>
            <form id="forum-comment-form" class="forum-comment-form">
              <label class="sr-only" for="forum-comment">Afegeix un comentari</label>
              <textarea id="forum-comment" rows="3" maxlength="3000" required placeholder="Afegeix la teva perspectiva..."></textarea>
              <button class="btn-primary" type="submit">Comenta</button>
            </form>
            <div class="forum-comment-list">
              ${comments.length ? comments.map((comment) => `
                <article class="forum-comment">
                  <strong>@${escapeHtml(comment.username)}</strong><span>${escapeHtml(formatDate(comment.created_at))}</span>
                  ${comment.author_id === state.bootstrap.me.id && editingCommentId !== comment.id ? `
                    <div class="forum-owner-actions">
                      <button type="button" class="btn-secondary" data-edit-comment="${comment.id}">Edita</button>
                      <button type="button" class="btn-secondary" data-delete-comment="${comment.id}">Elimina</button>
                    </div>
                  ` : ""}
                  ${editingCommentId === comment.id ? `
                    <form class="forum-comment-edit-form" data-comment-edit-form="${comment.id}">
                      <textarea maxlength="3000" required aria-label="Edita el comentari">${escapeHtml(comment.content)}</textarea>
                      <div class="forum-owner-actions">
                        <button type="button" class="btn-secondary" data-cancel-comment-edit>Cancel·la</button>
                        <button type="submit" class="btn-primary">Desa</button>
                      </div>
                    </form>
                  ` : `<p>${escapeHtml(comment.content)}</p>`}
                </article>
              `).join("") : `<div class="forum-empty-comments">Encara no hi ha comentaris. Inicia la conversa!</div>`}
            </div>
          </section>
        </main>
        ${renderForumAbout()}
      </div>
    `;
    container.querySelector("#forum-back").addEventListener("click", () => {
      activePostId = null;
      editingPostId = null;
      editingCommentId = null;
      renderPostList(container);
    });
    attachPostEditActions(container);
    attachVoteActions(container);
    container.querySelectorAll("[data-edit-comment]").forEach((button) => {
      button.addEventListener("click", () => {
        editingCommentId = button.dataset.editComment;
        openPost(activePostId);
      });
    });
    container.querySelectorAll("[data-cancel-comment-edit]").forEach((button) => {
      button.addEventListener("click", () => {
        editingCommentId = null;
        openPost(activePostId);
      });
    });
    container.querySelectorAll("[data-comment-edit-form]").forEach((form) => {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const submit = form.querySelector("[type=submit]");
        submit.disabled = true;
        try {
          await postJson("/api/forum/comments/edit", {
            comment_id: form.dataset.commentEditForm,
            content: form.querySelector("textarea").value.trim(),
          });
          editingCommentId = null;
          await openPost(activePostId);
          showToast("El comentari s'ha actualitzat.", "success");
        } catch (error) {
          showToast(error.message, "warning");
          submit.disabled = false;
        }
      });
    });
    container.querySelectorAll("[data-delete-comment]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!window.confirm("Vols eliminar aquest comentari?")) return;
        try {
          await postJson("/api/forum/comments/delete", { comment_id: button.dataset.deleteComment });
          await openPost(activePostId);
          showToast("El comentari s'ha eliminat.", "success");
        } catch (error) {
          showToast(error.message, "warning");
        }
      });
    });
    container.querySelector("#forum-comment-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const field = container.querySelector("#forum-comment");
      const submit = event.currentTarget.querySelector("[type=submit]");
      submit.disabled = true;
      try {
        await postJson("/api/forum/comments", { post_id: activePostId, content: field.value.trim() });
        await openPost(activePostId);
      } catch (error) {
        showToast(error.message, "warning");
        submit.disabled = false;
      }
    });
  } catch (error) {
    showToast(error.message, "warning");
  }
}

export async function renderForumView() {
  const container = document.getElementById("forum-content");
  if (!container || !state.bootstrap) return;
  try {
    const data = await fetchJson("/api/forum/posts");
    posts = data.posts;
    if (activePostId) {
      await openPost(activePostId);
      return;
    }
    renderPostList(container);
  } catch (error) {
    container.innerHTML = `<div class="review-item forum-load-error">${escapeHtml(error.message)}</div>`;
  }
}
