// Modals de Detall (Artista/Cançó + Reviews Anti-Troll), Customitzador d'Avatar i Calaix Comunitari (Xat/Seguits/Guia)
import {
  artistBiography,
  bindCatalogImages,
  catalogImageMarkup,
  escapeHtml,
  fetchChatMessages,
  genreColor,
  genreName,
  postJson,
  renderAvatarSvg,
  renderProfileAvatar,
  showToast,
  state,
} from "./api.js";

let chatPollTimer = null;
let chatRenderVersion = 0;
let editingMessageId = null;
let chatPickerOpen = false;

export function stopChatPolling() {
  chatRenderVersion += 1;
  if (chatPollTimer) {
    clearInterval(chatPollTimer);
    chatPollTimer = null;
  }
}

export function closeModal() {
  document.getElementById("modal-overlay")?.classList.add("hidden");
}

function openModalHtml(html, isDetail = false) {
  const overlay = document.getElementById("modal-overlay");
  const box = document.getElementById("modal-box");
  if (!overlay || !box) return;
  box.classList.toggle("detail-modal-box", isDetail);
  box.innerHTML = html;
  overlay.classList.remove("hidden");
}

export function openNodeDetailModal(type, mbid, handlers) {
  const data = state.bootstrap;
  if (!data) return;

  const isTrack = type === "track";
  const node = isTrack
    ? data.tracks.find((t) => t.mbid === mbid)
    : data.artists.find((a) => a.mbid === mbid);
  if (!node) return;

  const artist = isTrack ? data.artists.find((a) => a.mbid === node.artist_mbid) : node;
  const artistTracks = data.tracks.filter((t) => t.artist_mbid === artist?.mbid).sort((a, b) => a.year - b.year);
  const albumsByKey = new Map();
  for (const track of artistTracks) {
    const key = `${track.album}\u0000${track.year}`;
    if (!albumsByKey.has(key)) {
      albumsByKey.set(key, { title: track.album, year: track.year, tracks: [] });
    }
    albumsByKey.get(key).tracks.push(track);
  }
  const artistAlbums = [...albumsByKey.values()].sort(
    (a, b) => (a.year || Number.MAX_SAFE_INTEGER) - (b.year || Number.MAX_SAFE_INTEGER) || a.title.localeCompare(b.title)
  );
  const reviews = data.reviews.filter((r) => r.target_mbid === node.mbid);
  const l1Genres = data.genres.filter((g) => g.layer === 1);

  const isFeatured = isTrack && data.me.featured_tracks.includes(node.mbid);
  const isWatch = isTrack && data.me.watchlist_tracks.includes(node.mbid);

  // Mostra els gèneres principals per fer el perfil sonor més llegible.
  const vecEntries = data.genre_order
    .map((gid, i) => ({ gid, val: node.genre_vector[i] }))
    .filter((x) => x.val > 0.03)
    .sort((a, b) => b.val - a.val)
    .slice(0, 5);

  const credits = isTrack ? node.credits_json || {} : {};
  const albumTracks = isTrack
    ? data.tracks.filter((track) =>
        track.artist_mbid === node.artist_mbid && track.album === node.album && track.year === node.year
      )
    : [];
  const albumTrackTitles = albumTracks.slice(0, 4).map((track) => `“${track.title}”`).join(", ");
  const trackBiography = isTrack
    ? [
        `"${node.title}" forma part de l'àlbum "${node.album}"${node.year ? ` (${node.year})` : ""}.`,
        `Al catàleg de BEATLAS hi ha ${albumTracks.length} ${albumTracks.length === 1 ? "cançó" : "cançons"} disponibles d'aquest àlbum${albumTrackTitles ? `, com ara ${albumTrackTitles}` : ""}.`,
        credits.producer ? `La producció està acreditada a ${credits.producer}.` : "",
        credits.studio ? `L'enregistrament s'associa amb ${credits.studio}.` : "",
        node.bpm ? `El tempo estimat és de ${node.bpm} BPM.` : "",
        artistBiography(artist),
      ].filter(Boolean).join(" ")
    : "";
  const artistDetailBiography = !isTrack
    ? [
        artistBiography(node),
        `Al mapa de BEATLAS hi ha ${artistTracks.length} ${artistTracks.length === 1 ? "cançó" : "cançons"} d'aquest artista, agrupades en ${artistAlbums.length} ${artistAlbums.length === 1 ? "àlbum" : "àlbums"}.`,
      ].join(" ")
    : "";
  const musicSearchQuery = isTrack ? encodeURIComponent(`${node.artist_name} ${node.title}`) : "";

  openModalHtml(`
    <div class="detail-modal-content" style="--detail-accent:${genreColor(node.primary_genre_id)}">
      <header class="detail-hero">
        <div class="detail-artwork" aria-hidden="true">
          <span>${isTrack ? "♫" : "♬"}</span>
          ${catalogImageMarkup(isTrack ? "track" : "artist", node.mbid, "detail-art-image")}
        </div>
        <div class="detail-heading">
          <span class="detail-eyebrow">${isTrack ? "CANÇÓ" : "ARTISTA"} · ${escapeHtml(genreName(node.primary_subgenre_id))}</span>
          <h2 id="modal-title">${escapeHtml(isTrack ? node.title : node.name)}</h2>
          <p class="detail-byline">
            ${isTrack
              ? `${escapeHtml(node.artist_name)} · ${escapeHtml(node.album)} · ${node.year || "Any desconegut"}`
              : `${escapeHtml(node.origin_country || "Origen desconegut")} · ${node.formed_year ? `Des de ${node.formed_year}` : "Trajectòria sense data"}`
            }
          </p>
          <div class="detail-pills">
            <span>${escapeHtml(genreName(node.primary_genre_id))}</span>
            ${isTrack ? `<span>${node.bpm ? `${node.bpm} BPM` : "Ritme desconegut"}</span>` : `<span>${artistTracks.length} cançons al mapa</span>`}
          </div>
        </div>
        <button type="button" class="detail-close" id="modal-close-x" aria-label="Tanca la fitxa">✕</button>
      </header>

      <div class="detail-modal-body">
        ${isTrack ? `
          <section class="detail-section detail-context">
            <div class="detail-section-heading">
              <span class="detail-section-mark">✦</span>
              <div><h3>La història del tema</h3><p>Context de la cançó i de qui la va crear.</p></div>
            </div>
            <p class="detail-biography">${escapeHtml(trackBiography)}</p>
          </section>

          <section class="detail-section">
            <div class="detail-section-heading">
              <span class="detail-section-mark">◉</span>
              <div><h3>Com es va fer</h3><p>Crèdits i detalls tècnics disponibles.</p></div>
            </div>
            <div class="detail-stat-grid">
              <div><span>Producció</span><strong>${escapeHtml(credits.producer || "No especificada")}</strong></div>
              <div><span>Estudi / equip</span><strong>${escapeHtml(credits.studio || "No especificat")}</strong></div>
              <div><span>Tempo estimat</span><strong>${node.bpm ? `${node.bpm} BPM` : "No disponible"}</strong></div>
              <div><span>Coordenades del mapa</span><strong>${node.coord_x.toFixed(0)}, ${node.coord_y.toFixed(0)}</strong></div>
            </div>
          </section>

          <div class="detail-actions" aria-label="Accions de la cançó">
            <button type="button" class="btn-secondary" id="modal-toggle-featured">${isFeatured ? "★ A les destacades" : "☆ Afegir a destacades"}</button>
            <button type="button" class="btn-secondary" id="modal-toggle-watch">${isWatch ? "✓ A Per escoltar" : "+ Per escoltar"}</button>
            <button type="button" class="btn-secondary" id="modal-share-chat">💬 Compartir al xat</button>
            <button type="button" class="btn-secondary" id="modal-jump-map">📍 Veure al mapa</button>
          </div>
          <nav class="detail-streaming-links" aria-label="Troba la cançó en plataformes">
            <a class="btn-secondary" href="https://open.spotify.com/search/${musicSearchQuery}" target="_blank" rel="noopener noreferrer">Cerca a Spotify ↗</a>
            <a class="btn-secondary" href="https://www.youtube.com/results?search_query=${musicSearchQuery}" target="_blank" rel="noopener noreferrer">Cerca a YouTube ↗</a>
          </nav>
        ` : `
          <section class="detail-section detail-context">
            <div class="detail-section-heading">
              <span class="detail-section-mark">✦</span>
              <div><h3>Sobre l’artista</h3><p>Una pinzellada de la seva trajectòria i el seu so.</p></div>
            </div>
            <p class="detail-biography">${escapeHtml(artistDetailBiography)}</p>
            <button type="button" class="btn-secondary detail-map-button" id="modal-jump-map">📍 Veure al mapa</button>
          </section>

          <section class="detail-section">
            <div class="detail-section-heading">
              <span class="detail-section-mark">♫</span>
              <div><h3>Discografia al mapa</h3><p>${artistAlbums.length} àlbums · ${artistTracks.length} cançons disponibles</p></div>
            </div>
            <div class="artist-album-list">
              ${artistAlbums.length
                ? artistAlbums.map((album) => `
                  <section class="artist-album">
                    <div class="artist-album-artwork">
                      <span aria-hidden="true">◉</span>
                      ${catalogImageMarkup("track", album.tracks[0].mbid, "artist-album-image")}
                    </div>
                    <div class="artist-album-content">
                      <div class="artist-album-heading">
                        <strong>${escapeHtml(album.title)}</strong>
                        <span>${album.year || "Any desconegut"} · ${album.tracks.length} ${album.tracks.length === 1 ? "cançó" : "cançons"}</span>
                      </div>
                      <div class="artist-album-tracks">
                        ${album.tracks.map((tr) => `
                          <button type="button" class="artist-album-track" data-open-track="${tr.mbid}">
                            <span><strong>${escapeHtml(tr.title)}</strong><small>${escapeHtml(genreName(tr.primary_subgenre_id))}</small></span>
                            <span class="artist-track-open">Obrir →</span>
                          </button>
                        `).join("")}
                      </div>
                    </div>
                  </section>
                `).join("")
                : `<div class="detail-empty">Encara no hi ha cançons d’aquest artista al mapa.</div>`}
            </div>
          </section>
        `}

        <section class="detail-section">
          <div class="detail-section-heading">
            <span class="detail-section-mark">⌁</span>
            <div><h3>Empremta sonora</h3><p>Gèneres que defineixen el seu so.</p></div>
          </div>
          <div class="detail-vector-list">
            ${vecEntries.length
              ? vecEntries.map((entry) => `
                <div class="detail-vector-row">
                  <div class="detail-vector-label"><span>${escapeHtml(genreName(entry.gid))}</span><strong>${Math.round(entry.val * 100)}%</strong></div>
                  <div class="detail-vector-track"><span style="width:${Math.round(entry.val * 100)}%;background:${genreColor(entry.gid)}"></span></div>
                </div>
              `).join("")
              : `<p class="detail-empty">Encara no hi ha prou dades per descriure el so.</p>`}
          </div>
        </section>

        <section class="detail-section detail-review-form">
          <div class="detail-section-heading">
            <span class="detail-section-mark">✎</span>
            <div><h3>Comparteix la teva opinió</h3><p>La teva ressenya ajuda a completar el mapa musical.</p></div>
          </div>
          <div class="form-grid detail-review-fields">
            <div class="field">
              <label for="rev-rating">Valoració</label>
              <select id="rev-rating">
                <option value="5">★★★★★ · 5</option>
                <option value="4">★★★★☆ · 4</option>
                <option value="3">★★★☆☆ · 3</option>
                <option value="2">★★☆☆☆ · 2</option>
                <option value="1">★☆☆☆☆ · 1</option>
              </select>
            </div>
            <div class="field">
              <label for="rev-prod">Producció o estudi (opcional)</label>
              <input id="rev-prod" type="text" placeholder="Ex.: gravació analògica..." />
            </div>
          </div>
          <div class="field">
            <label>Gèneres que hi sents</label>
            <div class="tag-selector" id="rev-tag-selector">
              ${l1Genres
                .map((genre) => `<button type="button" class="tag-chip" data-tag="${genre.id}">${escapeHtml(genre.name)}</button>`)
                .join("")}
            </div>
          </div>
          <div class="field">
            <label for="rev-content">Ressenya</label>
            <textarea id="rev-content" rows="3" placeholder="Què t’agrada del tema o de l’artista?"></textarea>
          </div>
          <button type="button" id="submit-review-btn" class="btn-primary">Publicar ressenya</button>
        </section>

        <section class="detail-community">
          <div class="detail-section-heading">
            <span class="detail-section-mark">◎</span>
            <div><h3>Opinions de la comunitat</h3><p>${reviews.length} ressenyes</p></div>
          </div>
          ${reviews.length
            ? reviews.map((review) => `
              <article class="review-item detail-review-item">
                <div class="detail-review-author">
                  <strong>@${escapeHtml(review.username)}</strong>
                  <span class="${review.is_verified ? "badge-verified" : "badge-quarantined"}">${review.is_verified ? "Verificada" : "En revisió"}</span>
                </div>
                <div class="detail-review-stars">${"★".repeat(review.rating)}${"☆".repeat(5 - review.rating)}</div>
                <p>${escapeHtml(review.content)}</p>
                ${review.production_notes ? `<small>🎛️ ${escapeHtml(review.production_notes)}</small>` : ""}
              </article>
            `).join("")
            : `<p class="detail-empty">Encara no hi ha ressenyes. Sigues la primera persona a compartir la seva opinió.</p>`}
        </section>
      </div>
    </div>
  `, true);

  const box = document.getElementById("modal-box");
  bindCatalogImages(box);
  box.querySelector("#modal-close-x")?.addEventListener("click", closeModal);

  const selectedTags = new Set();
  box.querySelectorAll(".tag-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const t = chip.dataset.tag;
      if (selectedTags.has(t)) {
        selectedTags.delete(t);
        chip.classList.remove("selected");
      } else {
        selectedTags.add(t);
        chip.classList.add("selected");
      }
    });
  });

  box.querySelectorAll("[data-open-track]").forEach((el) => {
    el.addEventListener("click", () => openNodeDetailModal("track", el.dataset.openTrack, handlers));
  });

  box.querySelector("#modal-toggle-featured")?.addEventListener("click", async () => {
    const res = await postJson("/api/profile/toggle-featured", { track_mbid: node.mbid });
    showToast(res.added ? "Afegida al teu 3×3 i avatar recalculat!" : "Retirada del 3×3.");
    openNodeDetailModal(type, mbid, handlers);
  });

  box.querySelector("#modal-toggle-watch")?.addEventListener("click", async () => {
    const res = await postJson("/api/profile/toggle-watchlist", { track_mbid: node.mbid });
    showToast(res.added ? "Afegida a Per escoltar." : "Retirada de Per escoltar.");
    openNodeDetailModal(type, mbid, handlers);
  });

  box.querySelector("#modal-share-chat")?.addEventListener("click", () => {
    closeModal();
    handlers.shareTrackInChat?.(node.mbid);
  });

  box.querySelector("#modal-jump-map")?.addEventListener("click", () => {
    closeModal();
    if (isTrack) handlers.jumpToTrack?.(node.mbid);
    else handlers.jumpToCoords?.(node.coord_x, node.coord_y, 2.1);
  });

  box.querySelector("#submit-review-btn")?.addEventListener("click", async () => {
    const content = box.querySelector("#rev-content").value.trim();
    if (!content) {
      showToast("Escriu un breu comentari o anàlisi abans d'enviar.", "warning");
      return;
    }
    try {
      const res = await postJson("/api/reviews", {
        target_mbid: node.mbid,
        target_type: type,
        rating: Number(box.querySelector("#rev-rating").value),
        proposed_tags: Array.from(selectedTags),
        content,
        production_notes: box.querySelector("#rev-prod").value.trim(),
      });
      showToast(res.message, res.is_verified ? "success" : "warning");
      openNodeDetailModal(type, mbid, handlers);
    } catch (err) {
      showToast(err.message, "warning");
    }
  });
}

export function openAvatarCustomizerModal() {
  const me = state.bootstrap?.me;
  if (!me) return;
  const cfg = { ...(me.avatar_config || { bg: "#FAF2D8", fg: "#4A4A4A", badge: "Explorador", noteStyle: "eighth" }) };
  const karmaEntries = Object.entries(me.karma_by_genre || {}).sort((a, b) => b[1] - a[1]);

  openModalHtml(`
    <div class="modal-head">
      <div>
        <h2 style="font-family:'Space Grotesk', sans-serif; font-size:18px;">Customitzar Avatar i Insígnies</h2>
        <div style="font-size:11.5px; color:var(--ui-text-muted);">El teu avatar s'ubica automàticament al mapa segons els teus gustos</div>
      </div>
      <button class="icon-btn" id="modal-close-x">✕</button>
    </div>

    <div style="display:flex; justify-content:center; padding:8px;" id="avatar-preview-wrap">
      ${renderAvatarSvg(cfg, 118)}
    </div>

    <div class="form-grid">
      <div class="field">
        <label for="av-bg">Color del cercle</label>
        <input id="av-bg" type="color" value="${escapeHtml(cfg.bg)}" style="height:38px; padding:2px;" />
      </div>
      <div class="field">
        <label for="av-fg">Color de la silueta musical</label>
        <input id="av-fg" type="color" value="${escapeHtml(cfg.fg)}" style="height:38px; padding:2px;" />
      </div>
      <div class="field">
        <label for="av-note">Estil de nota</label>
        <select id="av-note">
          <option value="eighth" ${cfg.noteStyle === "eighth" ? "selected" : ""}>Corxera simple (Wireframe)</option>
          <option value="double" ${cfg.noteStyle === "double" ? "selected" : ""}>Doble nota connectada</option>
        </select>
      </div>
      <div class="field">
        <label for="av-badge">Insígnia activa</label>
        <input id="av-badge" type="text" value="${escapeHtml(cfg.badge || "")}" />
      </div>
    </div>

    <div>
      <div style="font-size:11.5px; color:var(--ui-accent); font-weight:600; margin-bottom:6px;">Reputació per Territori (Karma guanyat amb reviews verificades)</div>
      <div style="display:flex; flex-wrap:wrap; gap:6px;">
        ${
          karmaEntries.length
            ? karmaEntries.map(([g, pts]) => `<span class="badge-verified">${escapeHtml(genreName(g))}: ${pts} pts</span>`).join("")
            : `<span style="font-size:12px; color:var(--ui-text-muted);">Guanya karma verificant etiquetes al mapa.</span>`
        }
      </div>
    </div>

    <button id="save-avatar-btn" class="btn-primary">Desar avatar</button>
  `);

  const box = document.getElementById("modal-box");
  box.querySelector("#modal-close-x")?.addEventListener("click", closeModal);

  const updatePreview = () => {
    cfg.bg = box.querySelector("#av-bg").value;
    cfg.fg = box.querySelector("#av-fg").value;
    cfg.noteStyle = box.querySelector("#av-note").value;
    cfg.badge = box.querySelector("#av-badge").value;
    box.querySelector("#avatar-preview-wrap").innerHTML = renderAvatarSvg(cfg, 118);
  };
  ["#av-bg", "#av-fg", "#av-note", "#av-badge"].forEach((s) => box.querySelector(s)?.addEventListener("input", updatePreview));

  box.querySelector("#save-avatar-btn")?.addEventListener("click", async () => {
    await postJson("/api/profile/update", { avatar_config: cfg });
    showToast("Avatar actualitzat!", "success");
    closeModal();
  });
}

// ---------------- DRAWER COMUNITARI (XATS, SEGUITS, LLISTA) ----------------

export async function renderDrawerContent(handlers, targetId = "drawer-body") {
  stopChatPolling();
  const renderVersion = chatRenderVersion;
  const body = document.getElementById(targetId);
  const data = state.bootstrap;
  if (!body || !data) return;

  if (state.drawerTab === "watchlist") {
    const trackMap = new Map(data.tracks.map((track) => [track.mbid, track]));
    const tracks = data.me.watchlist_tracks.map((mbid) => trackMap.get(mbid)).filter(Boolean);
    body.classList.remove("has-active-chat");
    body.innerHTML = `
      <header class="drawer-watchlist-heading">
        <span class="eyebrow">LA TEVA MÚSICA</span>
        <h2>Per escoltar</h2>
        <p>Cançons que has guardat per escoltar més endavant.</p>
      </header>
      ${tracks.length
        ? `<div class="drawer-watchlist-items">
            ${tracks.map((track) => `
              <article class="review-item drawer-watchlist-item">
                <button type="button" class="drawer-watchlist-track" data-drawer-track="${escapeHtml(track.mbid)}">
                  <strong>${escapeHtml(track.title)}</strong>
                  <span>${escapeHtml(track.artist_name)} · ${escapeHtml(track.album)} (${track.year || "—"})</span>
                </button>
                <div class="drawer-watchlist-actions">
                  <button type="button" class="btn-secondary" data-drawer-track-map="${escapeHtml(track.mbid)}">Mapa</button>
                  <button type="button" class="btn-secondary" data-drawer-remove-watch="${escapeHtml(track.mbid)}" aria-label="Treu ${escapeHtml(track.title)} de Per escoltar">✕</button>
                </div>
              </article>
            `).join("")}
          </div>`
        : `<div class="review-item drawer-watchlist-empty">Encara no tens cançons a Per escoltar. Afegeix-ne des del mapa o de Descobreix.</div>`
      }
    `;
    body.querySelectorAll("[data-drawer-track], [data-drawer-track-map]").forEach((button) => {
      button.addEventListener("click", () => {
        document.getElementById("drawer-overlay")?.classList.add("hidden");
        handlers.jumpToTrack?.(button.dataset.drawerTrack || button.dataset.drawerTrackMap);
      });
    });
    body.querySelectorAll("[data-drawer-remove-watch]").forEach((button) => {
      button.addEventListener("click", async () => {
        await postJson("/api/profile/toggle-watchlist", { track_mbid: button.dataset.drawerRemoveWatch });
        showToast("Eliminada de Per escoltar.");
        renderDrawerContent(handlers, targetId);
      });
    });
    return;
  }

  if (state.drawerTab === "social") {
    const me = data.me;
    const followingSet = new Set(data.follows.filter((f) => f.follower_id === me.id).map((f) => f.following_id));
    const others = data.profiles.filter((p) => p.id !== me.id);
    body.innerHTML = `
      <p style="font-size:12px; color:var(--ui-text-muted);">Membres actius de la comunitat al mapa:</p>
      <input id="drawer-follow-search" class="drawer-follow-search" type="search" placeholder="Cerca perfils..." aria-label="Cerca perfils de la comunitat" />
      <p id="drawer-follow-empty" class="drawer-follow-empty hidden">No s'ha trobat cap perfil.</p>
      ${others
        .map((p) => {
          const isFol = followingSet.has(p.id);
          return `
            <div class="chat-peer-card drawer-follow-entry" data-follow-entry style="cursor:default;">
              <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                ${renderProfileAvatar(p, 40)}
                <div style="min-width:0;">
                  <div style="font-size:13px; font-weight:700;">@${escapeHtml(p.username)}</div>
                  <div style="font-size:11px; color:var(--ui-text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(p.bio)}</div>
                </div>
              </div>
              <div style="display:flex; gap:6px; flex-shrink:0;">
                <button class="btn-secondary" data-open-profile="${p.id}">Perfil</button>
                <button class="btn-secondary" data-fol="${p.id}">${isFol ? "Seguint" : "Seguir"}</button>
                ${isFol ? `<button class="btn-primary" data-open-chat="${p.id}">Xat</button>` : ""}
              </div>
            </div>
          `;
        })
        .join("")}
    `;
    body.querySelector("#drawer-follow-search")?.addEventListener("input", (event) => {
      const query = event.target.value
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLocaleLowerCase()
        .trim();
      const entries = [...body.querySelectorAll("[data-follow-entry]")];
      let visibleCount = 0;
      entries.forEach((entry) => {
        const text = entry.textContent
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLocaleLowerCase();
        const matches = !query || text.includes(query);
        entry.classList.toggle("hidden", !matches);
        if (matches) visibleCount += 1;
      });
      body.querySelector("#drawer-follow-empty")?.classList.toggle("hidden", !query || visibleCount > 0);
    });
    body.querySelectorAll("[data-fol]").forEach((b) => {
      b.addEventListener("click", async () => {
        await postJson("/api/follows/toggle", { target_user_id: b.dataset.fol });
        renderDrawerContent(handlers);
      });
    });
    body.querySelectorAll("[data-open-chat]").forEach((b) => {
      b.addEventListener("click", () => {
        handlers.openChatWith?.(b.dataset.openChat);
      });
    });
    body.querySelectorAll("[data-open-profile]").forEach((b) => {
      b.addEventListener("click", () => {
        handlers.openProfile?.(b.dataset.openProfile);
      });
    });
    return;
  }

  // La safata mostra les persones seguides i qualsevol conversa amb missatges.
  const followingIds = new Set(
    data.follows
      .filter((follow) => follow.follower_id === data.me.id)
      .map((follow) => follow.following_id)
  );
  const latestMessageByPeer = new Map();
  for (const message of data.messages) {
    const peerId = message.sender_id === data.me.id ? message.receiver_id : message.sender_id;
    const previous = latestMessageByPeer.get(peerId);
    if (!previous || message.created_at > previous.created_at) {
      latestMessageByPeer.set(peerId, message);
    }
  }
  const chatPeers = data.profiles
    .filter((profile) => profile.id !== data.me.id && (followingIds.has(profile.id) || latestMessageByPeer.has(profile.id)))
    .map((profile) => {
      return {
        ...profile,
        isFollowed: followingIds.has(profile.id),
        lastMessage: latestMessageByPeer.get(profile.id),
      };
    })
    .sort((a, b) => {
      if (a.lastMessage && b.lastMessage) {
        return b.lastMessage.created_at.localeCompare(a.lastMessage.created_at);
      }
      if (a.lastMessage) return -1;
      if (b.lastMessage) return 1;
      return a.username.localeCompare(b.username);
    });
  const chatCandidates = data.profiles
    .filter((profile) => profile.id !== data.me.id)
    .sort((a, b) => a.username.localeCompare(b.username));

  if (!chatPickerOpen && !data.profiles.some((profile) => profile.id === state.activeChatPeerId)) {
    state.activeChatPeerId = null;
  }
  if (
    !chatPickerOpen &&
    !state.activeChatPeerId &&
    chatPeers.length &&
    !window.matchMedia("(max-width: 800px)").matches
  ) {
    state.activeChatPeerId = chatPeers[0].id;
  }
  const activePeerProfile = chatPickerOpen
    ? null
    : data.profiles.find((profile) => profile.id === state.activeChatPeerId) || null;
  const activePeer = activePeerProfile
    ? {
        ...activePeerProfile,
        isFollowed: followingIds.has(activePeerProfile.id),
        lastMessage: latestMessageByPeer.get(activePeerProfile.id),
      }
    : null;
  const trackMap = new Map(data.tracks.map((t) => [t.mbid, t]));
  const thread = data.messages.filter(
    (m) =>
      (m.sender_id === data.me.id && m.receiver_id === activePeer?.id) ||
      (m.sender_id === activePeer?.id && m.receiver_id === data.me.id)
  );

  body.classList.toggle("has-active-chat", Boolean(activePeer));
  body.innerHTML = `
    <aside class="chat-matches-panel" aria-label="Safata de missatges">
      <header class="chat-list-heading">
        <div>
          <span class="eyebrow">${chatPickerOpen ? "NOVA CONVERSA" : "MISSATGES"}</span>
          <h2>${chatPickerOpen ? "Tria una persona" : "Converses"}</h2>
          <p>${chatPickerOpen ? "Pots iniciar un xat amb qualsevol membre." : "Amb les persones que segueixes i amb qui t'escriu."}</p>
        </div>
        <button type="button" class="btn-secondary chat-new-button" id="chat-new-toggle">
          ${chatPickerOpen ? "Cancel·la" : "+ Nou xat"}
        </button>
      </header>
      <div class="chat-peer-list">
        ${(chatPickerOpen ? chatCandidates : chatPeers)
          .map((peer) => `
            <button type="button" class="chat-peer-card chat-contact ${!chatPickerOpen && peer.id === activePeer?.id ? "active" : ""}" ${chatPickerOpen ? `data-new-chat-peer="${peer.id}"` : `data-peer="${peer.id}"`}>
              ${renderProfileAvatar(peer, 42)}
              <span class="chat-contact-copy">
                <strong>@${escapeHtml(peer.username)}</strong>
                ${!chatPickerOpen && !peer.isFollowed ? `<span class="chat-contact-status">No segueixes</span>` : ""}
                <span class="chat-contact-preview">${chatPickerOpen
                  ? escapeHtml(peer.bio || peer.location || "Comença una conversa")
                  : peer.lastMessage
                    ? `${peer.lastMessage.sender_id === data.me.id ? "Tu: " : ""}${escapeHtml(peer.lastMessage.content)}`
                    : escapeHtml(peer.avatar_config?.badge || peer.location || "Comença una conversa")}</span>
              </span>
              <span class="chat-contact-arrow" aria-hidden="true">›</span>
            </button>
          `).join("")}
        ${(chatPickerOpen ? chatCandidates.length : chatPeers.length) ? "" : `
          <div class="chat-empty-list">
            <p>${chatPickerOpen ? "Encara no hi ha altres membres a la comunitat." : "Els missatges entrants apareixeran aquí encara que no segueixis qui t'escriu."}</p>
            ${chatPickerOpen ? "" : `<button type="button" class="btn-primary" id="chat-find-people">Troba persones</button>`}
          </div>
        `}
      </div>
    </aside>

    ${
      activePeer
        ? `
      <section class="chat-conversation-panel" aria-label="Conversa amb @${escapeHtml(activePeer.username)}">
        <header class="chat-conversation-header">
          <button type="button" class="chat-back-to-list" id="chat-back-to-list" aria-label="Torna a la llista de xats">←</button>
          ${renderProfileAvatar(activePeer, 38)}
          <div class="chat-conversation-person">
            <strong>@${escapeHtml(activePeer.username)}</strong>
            <span>${activePeer.isFollowed ? "Segueixes aquesta persona" : "No segueixes aquesta persona"}</span>
          </div>
          <button class="btn-secondary" id="chat-locate-peer" type="button">📍 Mapa</button>
        </header>

        <div class="chat-thread" id="chat-thread-box">
          ${
            thread.length
              ? thread
                  .map((msg) => {
                    const isMe = msg.sender_id === data.me.id;
                    const isEditing = isMe && editingMessageId === msg.id;
                    const tr = msg.context_track_mbid ? trackMap.get(msg.context_track_mbid) : null;
                    return `
                    <div class="chat-bubble ${isMe ? "me" : "them"}">
                      ${
                        isEditing
                          ? `
                        <form class="chat-edit-form" data-message-edit-form="${msg.id}">
                          <textarea maxlength="4000" required aria-label="Edita el missatge">${escapeHtml(msg.content)}</textarea>
                          <div class="chat-message-actions">
                            <button type="button" class="btn-secondary" data-cancel-message-edit>Cancel·la</button>
                            <button type="submit" class="btn-primary">Desa</button>
                          </div>
                        </form>
                      `
                          : `<div class="chat-message-content">${escapeHtml(msg.content)}</div>`
                      }
                      ${
                        tr && !isEditing
                          ? `
                        <div class="chat-track-attach" data-jump-track="${tr.mbid}">
                          <span>🎵 <strong>${escapeHtml(tr.title)}</strong> · ${escapeHtml(tr.artist_name)}</span>
                          <span>Mapa →</span>
                        </div>
                      `
                          : ""
                      }
                      ${isMe && !isEditing ? `
                        <div class="chat-message-actions">
                          <button type="button" class="btn-secondary" data-edit-message="${msg.id}">Edita</button>
                          <button type="button" class="btn-secondary" data-delete-message="${msg.id}">Elimina</button>
                        </div>
                      ` : ""}
                    </div>
                  `;
                  })
                  .join("")
              : `<div style="font-size:11.5px; color:var(--ui-text-muted); text-align:center; padding:14px;">Inicia la conversa! Pots preguntar sobre producció o compartir un node del mapa.</div>`
          }
        </div>
        <div id="chat-refresh-status" class="chat-refresh-status" role="status" aria-live="polite"></div>

        <div class="chat-composer-shell">
          <label class="chat-attach-control">
            <span aria-hidden="true">♫</span>
            <select id="chat-attach-track" aria-label="Adjunta una cançó">
              <option value="">Adjunta una cançó (opcional)</option>
              ${[...data.tracks]
                .sort((a, b) => a.artist_name.localeCompare(b.artist_name) || a.year - b.year)
                .map((t) => `<option value="${t.mbid}" ${state.pendingShareTrack === t.mbid ? "selected" : ""}>${escapeHtml(t.artist_name)} — ${escapeHtml(t.title)} (${t.year || "—"})</option>`)
                .join("")}
            </select>
          </label>
          <form class="chat-compose" id="chat-compose-form">
            <textarea id="chat-input" rows="1" maxlength="4000" placeholder="Escriu un missatge..." aria-label="Missatge"></textarea>
            <button id="chat-send-btn" class="btn-primary chat-send-btn" type="submit" aria-label="Enviar missatge">
              <span>Envia</span><span class="chat-send-icon" aria-hidden="true">➤</span>
            </button>
          </form>
          <p class="chat-compose-hint">Enter per enviar · Maj+Enter per fer un salt de línia</p>
        </div>
      </section>
    `
        : `
          <section class="chat-conversation-panel chat-empty-conversation">
            <div>
              <span class="eyebrow">CONVERSA PRIVADA</span>
              <h2>${chatPickerOpen ? "Tria una persona" : chatPeers.length ? "Tria un xat" : "Comença a connectar"}</h2>
              <p>${chatPickerOpen ? "Selecciona una persona de la llista per obrir una conversa." : chatPeers.length ? "Selecciona una persona de la llista per continuar." : "Segueix persones o espera que algú t'escrigui: el missatge apareixerà aquí."}</p>
            </div>
          </section>
        `
    }
  `;

  state.pendingShareTrack = null;
  const threadBox = body.querySelector("#chat-thread-box");
  if (threadBox) threadBox.scrollTop = threadBox.scrollHeight;

  body.querySelector("#chat-find-people")?.addEventListener("click", () => {
    state.drawerTab = "social";
    syncDrawerTabs();
    document.getElementById("drawer-overlay")?.classList.remove("hidden");
    state.activeChatPeerId = null;
    renderDrawerContent(handlers);
  });

  body.querySelector("#chat-new-toggle")?.addEventListener("click", () => {
    chatPickerOpen = !chatPickerOpen;
    state.activeChatPeerId = null;
    renderDrawerContent(handlers, targetId);
  });

  body.querySelectorAll("[data-new-chat-peer]").forEach((el) => {
    el.addEventListener("click", () => {
      chatPickerOpen = false;
      state.activeChatPeerId = el.dataset.newChatPeer;
      renderDrawerContent(handlers, targetId);
    });
  });

  body.querySelectorAll("[data-peer]").forEach((el) => {
    el.addEventListener("click", () => {
      state.activeChatPeerId = el.dataset.peer;
      renderDrawerContent(handlers, targetId);
    });
  });

  body.querySelector("#chat-back-to-list")?.addEventListener("click", () => {
    state.activeChatPeerId = null;
    renderDrawerContent(handlers, targetId);
  });

  body.querySelector("#chat-locate-peer")?.addEventListener("click", () => {
    if (!activePeer) return;
    document.getElementById("drawer-overlay")?.classList.add("hidden");
    handlers.jumpToCoords?.(activePeer.pos_x, activePeer.pos_y, 2.1);
  });

  body.querySelectorAll("[data-jump-track]").forEach((el) => {
    el.addEventListener("click", () => {
      document.getElementById("drawer-overlay")?.classList.add("hidden");
      handlers.jumpToTrack?.(el.dataset.jumpTrack);
    });
  });

  body.querySelectorAll("[data-edit-message]").forEach((button) => {
    button.addEventListener("click", () => {
      editingMessageId = button.dataset.editMessage;
      renderDrawerContent(handlers, targetId);
    });
  });
  body.querySelectorAll("[data-cancel-message-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      editingMessageId = null;
      renderDrawerContent(handlers, targetId);
    });
  });
  body.querySelectorAll("[data-message-edit-form]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const content = form.querySelector("textarea").value.trim();
      try {
        await postJson("/api/messages/edit", {
          message_id: form.dataset.messageEditForm,
          content,
        });
        editingMessageId = null;
        renderDrawerContent(handlers, targetId);
      } catch (error) {
        showToast(error.message, "warning");
      }
    });
  });
  body.querySelectorAll("[data-delete-message]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!window.confirm("Vols eliminar aquest missatge?")) return;
      try {
        await postJson("/api/messages/delete", { message_id: button.dataset.deleteMessage });
        renderDrawerContent(handlers, targetId);
      } catch (error) {
        showToast(error.message, "warning");
      }
    });
  });

  const sendMsg = async (event) => {
    event?.preventDefault();
    const inp = body.querySelector("#chat-input");
    const attach = body.querySelector("#chat-attach-track");
    const text = inp?.value.trim();
    if (!text || !activePeer) return;
    const sendButton = body.querySelector("#chat-send-btn");
    if (sendButton) sendButton.disabled = true;
    try {
      await postJson("/api/messages", {
        receiver_id: activePeer.id,
        content: text,
        context_track_mbid: attach?.value || null,
      });
      renderDrawerContent(handlers, targetId);
    } catch (error) {
      showToast(error.message, "warning");
      if (sendButton) sendButton.disabled = false;
    }
  };

  body.querySelector("#chat-compose-form")?.addEventListener("submit", sendMsg);
  body.querySelector("#chat-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMsg();
    }
  });

  let requestInFlight = false;
  chatPollTimer = setInterval(async () => {
    if (requestInFlight || renderVersion !== chatRenderVersion) return;
    requestInFlight = true;
    try {
      const { messages, profiles = [] } = await fetchChatMessages();
      if (renderVersion !== chatRenderVersion) return;
      const profileMap = new Map(state.bootstrap.profiles.map((profile) => [profile.id, profile]));
      let profileAdded = false;
      for (const profile of profiles) {
        if (!profileMap.has(profile.id)) {
          profileMap.set(profile.id, profile);
          profileAdded = true;
        }
      }
      if (profileAdded) state.bootstrap.profiles = [...profileMap.values()];
      if (profileAdded || JSON.stringify(state.bootstrap.messages) !== JSON.stringify(messages)) {
        state.bootstrap.messages = messages;
        renderDrawerContent(handlers, targetId);
      }
    } catch (error) {
      const status = body.querySelector("#chat-refresh-status");
      if (status) status.textContent = error.message;
    } finally {
      requestInFlight = false;
    }
  }, 3000);
}

export function syncDrawerTabs() {
  document.querySelectorAll(".drawer-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.dtab === state.drawerTab);
  });
}
