// Vista de Perfil fidel al wireframe (capçalera fosca, avatar nota musical, graella 3x3 de vinils)
import {
  bindCatalogImages,
  catalogImageMarkup,
  escapeHtml,
  genreColor,
  genreName,
  postJson,
  renderProfileAvatar,
  renderVinylSvg,
  showToast,
  state,
} from "./api.js";
import { renderSettingsView, saveProfileImage } from "./settingsView.js";

let activeProfileTab = "featured";
let viewedProfileId = null;
const publicProfileCache = new Map();
const publicProfileRequests = new Set();

export function selectWatchlistTab() {
  activeProfileTab = "watchlist";
}

export function setViewedProfile(profileId = null) {
  viewedProfileId = profileId;
}

export function renderProfileView(handlers) {
  const container = document.getElementById("view-profile");
  const data = state.bootstrap;
  if (!container || !data) return;

  const me = data.me;
  const viewedProfile = viewedProfileId
    ? data.profiles.find((profile) => profile.id === viewedProfileId)
    : null;
  if (viewedProfile && viewedProfile.id !== me.id) {
    renderPublicProfileView(container, data, viewedProfile, handlers);
    return;
  }
  viewedProfileId = null;

  const trackMap = new Map(data.tracks.map((t) => [t.mbid, t]));
  const artistMap = new Map(data.artists.map((a) => [a.mbid, a]));
  const featured = me.featured_tracks.map((id) => trackMap.get(id)).filter(Boolean);
  const watchlist = me.watchlist_tracks.map((id) => trackMap.get(id)).filter(Boolean);
  const myReviews = data.reviews.filter((r) => r.user_id === me.id);
  const followingIds = data.follows.filter((f) => f.follower_id === me.id).map((f) => f.following_id);
  const followerIds = data.follows.filter((f) => f.following_id === me.id).map((f) => f.follower_id);

  const totalKarma = Object.values(me.karma_by_genre || {}).reduce((a, b) => a + b, 0);

  let lowerHtml = "";
  if (activeProfileTab === "featured") {
    const slots = [];
    for (let i = 0; i < 9; i++) {
      const tr = featured[i];
      if (tr) {
        slots.push(`
          <div class="vinyl-card-wrap" data-track-mbid="${tr.mbid}">
            <div class="vinyl-square" title="${escapeHtml(tr.title)} — ${escapeHtml(tr.artist_name)}">
              ${renderVinylSvg(me.ui_theme?.accent || "#FAF2D8")}
              ${catalogImageMarkup("track", tr.mbid, "featured-track-image")}
            </div>
            <div class="vinyl-label-bar">${escapeHtml(tr.title)}</div>
            <div class="vinyl-sub-bar">${escapeHtml(tr.artist_name)}</div>
          </div>
        `);
      } else {
        slots.push(`
          <div class="vinyl-card-wrap vinyl-slot-empty" data-action="go-map">
            <div class="vinyl-square vinyl-empty">+</div>
            <div class="vinyl-label-bar" style="opacity:0.45">Espai lliure</div>
          </div>
        `);
      }
    }
    lowerHtml = `
      <div class="vinyl-grid">${slots.join("")}</div>
      <p style="font-size:11px; color:var(--ui-text-muted); text-align:center; margin-top:4px;">
        La posició del teu avatar al mapa es calcula automàticament amb aquests ${featured.length} vinils destacats i les teves reviews verificades.
      </p>
    `;
  } else if (activeProfileTab === "reviews") {
    if (!myReviews.length) {
      lowerHtml = `<div class="review-item">Encara no has escrit cap review. Explora el mapa i deixa notes de producció!</div>`;
    } else {
      lowerHtml = myReviews
        .map((r) => {
          const target = r.target_type === "track" ? trackMap.get(r.target_mbid) : artistMap.get(r.target_mbid);
          const title = target ? (r.target_type === "track" ? `${target.title} · ${target.artist_name}` : target.name) : r.target_mbid;
          return `
            <div class="review-item" data-open-target="${r.target_mbid}" data-open-type="${r.target_type}" style="cursor:pointer;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                <strong>${escapeHtml(title)}</strong>
                <span class="${r.is_verified ? "badge-verified" : "badge-quarantined"}">
                  ${r.is_verified ? "Verificada" : "En quarantena"}
                </span>
              </div>
              <div style="color:var(--ui-accent); font-size:11px;">${"★".repeat(r.rating)}${"☆".repeat(5 - r.rating)} · Etiquetes: ${(r.proposed_tags || []).map(genreName).join(", ") || "Cap"}</div>
              <p>${escapeHtml(r.content)}</p>
              ${r.production_notes ? `<small style="color:var(--ui-text-muted);">🎛️ ${escapeHtml(r.production_notes)}</small>` : ""}
            </div>
          `;
        })
        .join("");
    }
  } else if (activeProfileTab === "watchlist") {
    if (!watchlist.length) {
      lowerHtml = `<div class="review-item">No tens cap àlbum o cançó pendent d'escoltar. Afegeix-ne des del mapa o de Descobreix.</div>`;
    } else {
      lowerHtml = watchlist
        .map(
          (tr) => `
          <div class="review-item" style="flex-direction:row; justify-content:space-between; align-items:center;">
            <div data-track-mbid="${tr.mbid}" style="cursor:pointer;">
              <strong>${escapeHtml(tr.title)}</strong>
              <div style="font-size:11px; color:var(--ui-text-muted);">${escapeHtml(tr.artist_name)} · ${escapeHtml(tr.album)} (${tr.year})</div>
            </div>
            <div style="display:flex; gap:6px;">
              <button class="btn-secondary" data-jump-track="${tr.mbid}">Mapa</button>
              <button class="btn-secondary" data-remove-watch="${tr.mbid}">✕</button>
            </div>
          </div>
        `
        )
        .join("");
    }
  } else if (activeProfileTab === "social") {
    const profMap = new Map(data.profiles.map((p) => [p.id, p]));
    const listHtml = (ids, emptyTxt) =>
      ids.length
        ? ids
            .map((id) => {
              const p = profMap.get(id);
              if (!p) return "";
              const followsPeer = data.follows.some(
                (follow) => follow.follower_id === me.id && follow.following_id === p.id
              );
              return `
                <div class="chat-peer-card">
                  <div style="display:flex; align-items:center; gap:10px;">
                    ${renderProfileAvatar(p, 36)}
                    <div>
                      <div style="font-size:13px; font-weight:600;">@${escapeHtml(p.username)}</div>
                      <div style="font-size:11px; color:var(--ui-text-muted);">${escapeHtml(p.bio || "")}</div>
                    </div>
                  </div>
                  ${followsPeer ? `<button class="btn-secondary" data-chat-peer="${p.id}">Xat</button>` : ""}
                </div>
              `;
            })
            .join("")
        : `<div class="review-item">${emptyTxt}</div>`;

    lowerHtml = `
      <div style="display:flex; flex-direction:column; gap:10px;">
        <h4 style="font-size:12px; color:var(--ui-accent);">Seguint (${followingIds.length})</h4>
        ${listHtml(followingIds, "Encara no segueixes ningú.")}
        <h4 style="font-size:12px; color:var(--ui-accent); margin-top:6px;">Seguidors (${followerIds.length})</h4>
        ${listHtml(followerIds, "Encara no tens seguidors.")}
      </div>
    `;
  } else {
    lowerHtml = `<div id="profile-settings-content"></div>`;
  }

  container.innerHTML = `
    <div class="profile-container">
      <div class="profile-page-toolbar">
        <button type="button" class="btn-secondary profile-settings-button" id="profile-settings-toggle">
          <span aria-hidden="true">${activeProfileTab === "settings" ? "←" : "⚙"}</span>
          ${activeProfileTab === "settings" ? "Torna al perfil" : "Ajustaments"}
        </button>
      </div>
      <div class="profile-hero ${me.cover_image_url ? "has-cover" : ""}">
        ${me.cover_image_url ? `<div class="profile-cover"><img src="${escapeHtml(me.cover_image_url)}" alt="" /></div>` : ""}
        <div class="profile-avatar-wrap">
          <button type="button" class="avatar-circle-btn" id="profile-avatar-photo-trigger" aria-label="Canviar foto de perfil" title="Canviar foto de perfil">
            ${renderProfileAvatar(me, 124)}
            <span class="avatar-edit-hint">Canviar foto</span>
          </button>
          <button type="button" class="profile-photo-upload-btn" id="profile-photo-upload-btn" aria-label="Pujar una foto de perfil" title="Canviar foto de perfil">📷</button>
          <input class="profile-photo-file-input" id="profile-photo-file" type="file" accept="image/jpeg,image/png,image/webp" />
        </div>
        <button type="button" class="profile-avatar-customize-btn" id="open-avatar-customizer">Personalitzar avatar i insígnies</button>

        <div class="wire-pill-username">
          <span>@${escapeHtml(me.username)}</span>
          ${me.pronouns ? `<span class="pronouns-tag">${escapeHtml(me.pronouns)}</span>` : ""}
        </div>

        <div class="wire-pill-bio">
          ${escapeHtml(me.bio || "Sense biografia")}
        </div>

        <div class="profile-meta-row">
          <span class="meta-chip" id="prof-jump-my-pos" title="Anar al meu avatar al mapa">
            📍 Mapa (${me.pos_x.toFixed(0)}, ${me.pos_y.toFixed(0)})
          </span>
          <span class="meta-chip" id="prof-open-badges">
            🏅 ${escapeHtml(me.avatar_config?.badge || "Explorador")} · ${totalKarma} Karma
          </span>
          <span class="meta-chip">👥 ${followingIds.length} seguint · ${followerIds.length} seguidors</span>
        </div>
      </div>

      <div class="profile-lower">
        <div class="drag-handle"></div>

        ${activeProfileTab === "settings" ? "" : `
          <div class="profile-tabs">
            <button class="profile-tab ${activeProfileTab === "featured" ? "active" : ""}" data-ptab="featured">Destacades (${featured.length}/9)</button>
            <button class="profile-tab ${activeProfileTab === "reviews" ? "active" : ""}" data-ptab="reviews">Reviews (${myReviews.length})</button>
            <button class="profile-tab ${activeProfileTab === "watchlist" ? "active" : ""}" data-ptab="watchlist">Per escoltar (${watchlist.length})</button>
            <button class="profile-tab ${activeProfileTab === "social" ? "active" : ""}" data-ptab="social">Comunitat</button>
          </div>
        `}

        ${lowerHtml}
      </div>
    </div>
  `;

  bindCatalogImages(container);

  if (activeProfileTab === "settings") renderSettingsView("profile-settings-content");

  container.querySelectorAll(".profile-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeProfileTab = btn.dataset.ptab;
      renderProfileView(handlers);
    });
  });

  container.querySelector("#profile-settings-toggle")?.addEventListener("click", () => {
    activeProfileTab = activeProfileTab === "settings" ? "featured" : "settings";
    renderProfileView(handlers);
  });

  const profilePhotoInput = container.querySelector("#profile-photo-file");
  container.querySelector("#profile-avatar-photo-trigger")?.addEventListener("click", () => profilePhotoInput?.click());
  container.querySelector("#profile-photo-upload-btn")?.addEventListener("click", () => profilePhotoInput?.click());
  container.querySelector("#open-avatar-customizer")?.addEventListener("click", () => {
    handlers.openAvatarModal?.();
  });
  profilePhotoInput?.addEventListener("change", async () => {
    const file = profilePhotoInput.files?.[0];
    if (!file) return;
    profilePhotoInput.disabled = true;
    try {
      await saveProfileImage(file, "avatar");
      showToast("Foto de perfil actualitzada.", "success");
    } catch (error) {
      showToast(error.message, "warning");
      if (profilePhotoInput.isConnected) profilePhotoInput.disabled = false;
    }
  });
  container.querySelector("#prof-open-badges")?.addEventListener("click", () => {
    handlers.openAvatarModal?.();
  });
  container.querySelector("#prof-jump-my-pos")?.addEventListener("click", () => {
    handlers.jumpToMyAvatar?.();
  });

  container.querySelectorAll("[data-track-mbid]").forEach((el) => {
    el.addEventListener("click", () => handlers.openTrackModal?.(el.dataset.trackMbid));
  });
  container.querySelectorAll("[data-action='go-map']").forEach((el) => {
    el.addEventListener("click", () => handlers.switchView?.("map"));
  });
  container.querySelectorAll("[data-open-target]").forEach((el) => {
    el.addEventListener("click", () => {
      if (el.dataset.openType === "track") handlers.openTrackModal?.(el.dataset.openTarget);
      else handlers.openArtistModal?.(el.dataset.openTarget);
    });
  });
  container.querySelectorAll("[data-jump-track]").forEach((el) => {
    el.addEventListener("click", () => handlers.jumpToTrack?.(el.dataset.jumpTrack));
  });
  container.querySelectorAll("[data-remove-watch]").forEach((el) => {
    el.addEventListener("click", async () => {
      await postJson("/api/profile/toggle-watchlist", { track_mbid: el.dataset.removeWatch });
      showToast("Eliminat de Per escoltar.");
    });
  });
  container.querySelectorAll("[data-chat-peer]").forEach((el) => {
    el.addEventListener("click", () => handlers.openChatWith?.(el.dataset.chatPeer));
  });
}

function renderPublicProfileView(container, data, profile, handlers) {
  const details = publicProfileCache.get(profile.id);
  const publicProfile = details?.profile || profile;
  const isFollowing = data.follows.some(
    (follow) => follow.follower_id === data.me.id && follow.following_id === profile.id
  );
  const featuredTracks = details?.featured_tracks || [];
  const followingCount = details?.following_count ??
    data.follows.filter((follow) => follow.follower_id === profile.id).length;
  const followerCount = details?.follower_count ??
    data.follows.filter((follow) => follow.following_id === profile.id).length;
  const reviewCount = details?.review_count ??
    data.reviews.filter((review) => review.user_id === profile.id && review.is_verified).length;
  const karma = Object.values(publicProfile.karma_by_genre || {}).reduce((sum, value) => sum + value, 0);
  const featuredContent = !details
    ? `<div class="review-item public-profile-loading" role="status">Carregant les cançons destacades…</div>`
    : featuredTracks.length
      ? `<div class="vinyl-grid public-profile-vinyl-grid">
          ${featuredTracks.map((track) => `
            <div class="vinyl-card-wrap" data-track-mbid="${escapeHtml(track.mbid)}" role="button" tabindex="0" aria-label="Obre ${escapeHtml(track.title)} de ${escapeHtml(track.artist_name)}">
              <div class="vinyl-square" title="${escapeHtml(track.title)} — ${escapeHtml(track.artist_name)}">
                ${renderVinylSvg("#FAF2D8")}
                ${catalogImageMarkup("track", track.mbid, "featured-track-image")}
              </div>
              <div class="vinyl-label-bar">${escapeHtml(track.title)}</div>
              <div class="vinyl-sub-bar">${escapeHtml(track.artist_name)}</div>
            </div>
          `).join("")}
        </div>`
      : `<div class="review-item">Aquest perfil encara no té cançons destacades.</div>`;

  container.innerHTML = `
    <div class="profile-container public-profile-container">
      <div class="profile-page-toolbar public-profile-toolbar">
        <button type="button" class="btn-secondary" id="public-profile-back">← Torna al mapa</button>
        <div class="public-profile-actions">
          ${isFollowing ? `<button type="button" class="btn-secondary" id="public-profile-chat">💬 Xat</button>` : ""}
          <button type="button" class="${isFollowing ? "btn-secondary" : "btn-primary"}" id="public-profile-follow" aria-pressed="${isFollowing}">
            ${isFollowing ? "Seguint" : "Segueix"}
          </button>
        </div>
      </div>
      <div class="profile-hero public-profile-hero ${publicProfile.cover_image_url ? "has-cover" : ""}">
        ${publicProfile.cover_image_url ? `<div class="profile-cover"><img src="${escapeHtml(publicProfile.cover_image_url)}" alt="" /></div>` : ""}
        <div class="profile-avatar-wrap public-profile-avatar-wrap">
          <div class="public-profile-avatar">${renderProfileAvatar(publicProfile, 124)}</div>
        </div>
        ${publicProfile.display_name ? `<div class="public-profile-display-name">${escapeHtml(publicProfile.display_name)}</div>` : ""}
        <div class="wire-pill-username">
          <span>@${escapeHtml(publicProfile.username)}</span>
          ${publicProfile.pronouns ? `<span class="pronouns-tag">${escapeHtml(publicProfile.pronouns)}</span>` : ""}
        </div>
        <div class="wire-pill-bio">${escapeHtml(publicProfile.bio || "Sense biografia")}</div>
        <div class="profile-meta-row">
          ${publicProfile.location ? `<span class="meta-chip">📍 ${escapeHtml(publicProfile.location)}</span>` : ""}
          <span class="meta-chip">🏅 ${escapeHtml(publicProfile.avatar_config?.badge || "Explorador")} · ${karma} Karma</span>
          <span class="meta-chip">👥 ${followingCount} seguint · ${followerCount} seguidors</span>
          <span class="meta-chip">✍ ${reviewCount} reviews verificades</span>
        </div>
      </div>
      <div class="profile-lower public-profile-lower">
        <div class="public-profile-highlights-heading">
          <h2>Destacades</h2>
          <span>${details ? `${featuredTracks.length}/9` : "…"}</span>
        </div>
        ${featuredContent}
      </div>
    </div>
  `;

  bindCatalogImages(container);
  container.querySelector("#public-profile-back")?.addEventListener("click", () => {
    handlers.switchView?.("map");
  });
  container.querySelector("#public-profile-follow")?.addEventListener("click", async () => {
    try {
      const result = await postJson("/api/follows/toggle", { target_user_id: profile.id });
      showToast(result.following ? "Ara segueixes aquest perfil." : "Has deixat de seguir aquest perfil.");
      renderProfileView(handlers);
    } catch (error) {
      showToast(error.message, "warning");
    }
  });
  container.querySelector("#public-profile-chat")?.addEventListener("click", () => {
    handlers.openChatWith?.(profile.id);
  });
  container.querySelectorAll("[data-track-mbid]").forEach((el) => {
    const openTrack = () => handlers.openTrackModal?.(el.dataset.trackMbid);
    el.addEventListener("click", openTrack);
    el.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openTrack();
      }
    });
  });

  if (!details && !publicProfileRequests.has(profile.id)) {
    publicProfileRequests.add(profile.id);
    fetch(`/api/profiles/${encodeURIComponent(profile.id)}`)
      .then(async (response) => {
        let payload;
        try {
          payload = await response.json();
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          throw new Error("El servidor ha retornat una resposta invàlida.");
        }
        if (!response.ok) throw new Error(payload.error || "No s'ha pogut carregar el perfil.");
        publicProfileCache.set(profile.id, payload);
        if (viewedProfileId === profile.id && state.activeView === "profile") renderProfileView(handlers);
      })
      .catch((error) => {
        if (viewedProfileId === profile.id && state.activeView === "profile") {
          showToast(error.message, "warning");
          const loading = container.querySelector(".public-profile-loading");
          if (loading) loading.textContent = "No s'han pogut carregar les cançons destacades.";
        }
      })
      .finally(() => publicProfileRequests.delete(profile.id));
  }
}
