// Punt d'entrada de l'aplicació web
import {
  escapeHtml,
  genreColor,
  genreName,
  loadBootstrap,
  postJson,
  renderProfileAvatar,
  showToast,
  state,
  subscribe,
} from "./api.js";
import { LAYER_META, MusicMapEngine } from "./mapEngine.js";
import {
  closeModal,
  openAvatarCustomizerModal,
  openNodeDetailModal,
  renderDrawerContent,
  stopChatPolling,
  syncDrawerTabs,
} from "./modals.js";
import { renderProfileView, selectWatchlistTab, setViewedProfile } from "./profileView.js";
import { renderForumView } from "./forumView.js";
import { renderDiscoverView } from "./discoverView.js";
import { initializeAuthView } from "./authView.js";
import { showOnboarding } from "./onboardingView.js";

let mapEngine = null;
const MAP_PINS_STORAGE_KEY = "beatlas-map-pins-v1";
let mapPins = [];
let pendingMapPinId = null;
let selectedMapPinId = null;

function switchView(viewName) {
  if (viewName !== "profile") setViewedProfile(null);
  const contentViewName = viewName === "watchlist" ? "profile" : viewName;
  if (viewName !== "chats" && document.getElementById("drawer-overlay")?.classList.contains("hidden")) {
    stopChatPolling();
  }
  state.activeView = contentViewName;
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  document.getElementById(`view-${contentViewName}`)?.classList.add("active");

  const activeNavViewName = viewName === "watchlist" ? "profile" : viewName;
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === activeNavViewName);
  });

  const mapControls = document.getElementById("map-header-controls");
  if (mapControls) {
    mapControls.classList.toggle("hidden", contentViewName !== "map");
  }

  if (contentViewName === "map" && mapEngine) {
    setTimeout(() => mapEngine.resize(), 20);
  } else if (contentViewName === "profile") {
    if (viewName === "watchlist") selectWatchlistTab();
    renderProfileView(appHandlers);
  } else if (contentViewName === "chats") {
    state.drawerTab = "chat";
    syncDrawerTabs();
    renderDrawerContent(appHandlers, "chat-page-content");
  } else if (contentViewName === "forum") {
    renderForumView();
  } else if (contentViewName === "discover") {
    renderDiscoverView(appHandlers);
  }
}

function isValidMapPin(pin) {
  const hasPosition = (pin?.x === null && pin?.y === null) ||
    (Number.isFinite(pin?.x) && Number.isFinite(pin?.y));
  return Boolean(
    pin &&
    typeof pin.id === "string" &&
    typeof pin.name === "string" &&
    pin.name.trim().length > 0 &&
    pin.name.length <= 60 &&
    typeof pin.color === "string" &&
    /^#[0-9a-f]{6}$/i.test(pin.color) &&
    hasPosition
  );
}

function loadMapPins() {
  try {
    const stored = localStorage.getItem(MAP_PINS_STORAGE_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) throw new Error("Les pins desats no tenen un format vàlid.");
    const validPins = parsed.filter(isValidMapPin);
    if (validPins.length !== parsed.length) {
      showToast("Alguns pins desats no s'han pogut carregar.", "warning");
    }
    return validPins;
  } catch (error) {
    console.error("No s'han pogut carregar els pins del mapa.", error);
    showToast("No s'han pogut carregar els pins desats en aquest navegador.", "warning");
    return [];
  }
}

function saveMapPins() {
  try {
    localStorage.setItem(MAP_PINS_STORAGE_KEY, JSON.stringify(mapPins));
  } catch (error) {
    console.error("No s'han pogut desar els pins del mapa.", error);
    showToast("No s'han pogut desar els pins. Comprova l'espai disponible del navegador.", "warning");
  }
}

function setMapPinPanelOpen(open) {
  const drawer = document.getElementById("map-pin-drawer");
  const toggle = document.getElementById("map-pin-toggle");
  drawer?.classList.toggle("hidden", !open);
  toggle?.setAttribute("aria-expanded", String(open));
  if (open) renderMapPinList();
}

function renderMapPinList() {
  const list = document.getElementById("map-pin-list");
  const count = document.getElementById("map-pin-count");
  const instructions = document.getElementById("map-pin-instructions");
  if (count) count.textContent = String(mapPins.length);
  if (instructions) {
    instructions.textContent = pendingMapPinId
      ? "Clica al mapa per col·locar el pin seleccionat. També pots arrossegar-lo fins a una ubicació."
      : "Arrossega un pin al mapa o prem «Col·loca» i toca’n la ubicació.";
  }
  if (!list) return;

  list.innerHTML = mapPins.length
    ? mapPins.map((pin) => {
        const placed = Number.isFinite(pin.x) && Number.isFinite(pin.y);
        const isPending = pendingMapPinId === pin.id;
        return `
          <article class="map-pin-item ${selectedMapPinId === pin.id ? "selected" : ""}" data-pin-card="${escapeHtml(pin.id)}">
            <label class="map-pin-name-field">
              <span>Nom · ${placed ? "Col·locat" : "Sense ubicació"}</span>
              <input type="text" maxlength="60" value="${escapeHtml(pin.name)}" data-pin-name="${escapeHtml(pin.id)}" aria-label="Nom del pin" />
            </label>
            <input class="map-pin-color-input" type="color" value="${escapeHtml(pin.color)}" data-pin-color="${escapeHtml(pin.id)}" aria-label="Canvia el color del pin ${escapeHtml(pin.name)}" />
            <button type="button" class="map-pin-drag-handle" draggable="true" data-pin-drag="${escapeHtml(pin.id)}">
              ⠿ Arrossega aquest pin al mapa
            </button>
            <div class="map-pin-item-actions">
              <button type="button" class="btn-secondary" data-pin-place="${escapeHtml(pin.id)}" aria-pressed="${isPending}">
                ${isPending ? "Cancel·la" : placed ? "Mou al mapa" : "Col·loca"}
              </button>
              <button type="button" class="btn-secondary map-pin-delete" data-pin-delete="${escapeHtml(pin.id)}">Elimina</button>
            </div>
          </article>
        `;
      }).join("")
    : `<p class="map-pin-empty">Encara no tens pins. Crea’n un per marcar un lloc del teu mapa.</p>`;
}

function placeMapPin(pinId, x, y) {
  const pin = mapPins.find((item) => item.id === pinId);
  if (!pin) return;
  pin.x = x;
  pin.y = y;
  pendingMapPinId = null;
  mapEngine?.setPendingPin(null);
  mapEngine?.setPins(mapPins);
  saveMapPins();
  renderMapPinList();
  showToast(`«${pin.name}» col·locat al mapa.`, "success");
}

function setupMapPins() {
  const toggle = document.getElementById("map-pin-toggle");
  const close = document.getElementById("map-pin-close");
  const form = document.getElementById("map-pin-form");
  const list = document.getElementById("map-pin-list");
  toggle?.addEventListener("click", () => {
    setMapPinPanelOpen(toggle.getAttribute("aria-expanded") !== "true");
  });
  close?.addEventListener("click", () => setMapPinPanelOpen(false));
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    const nameInput = form.querySelector("#map-pin-name");
    const colorInput = form.querySelector("#map-pin-color");
    const name = nameInput.value.trim();
    if (!name) {
      showToast("Escriu un nom per al pin.", "warning");
      nameInput.focus();
      return;
    }
    const id = window.crypto?.randomUUID
      ? window.crypto.randomUUID()
      : `pin-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const pin = { id, name, color: colorInput.value, x: null, y: null };
    mapPins.unshift(pin);
    selectedMapPinId = pin.id;
    mapEngine?.setPins(mapPins);
    saveMapPins();
    form.reset();
    colorInput.value = "#00D9C5";
    renderMapPinList();
    nameInput.focus();
  });
  list?.addEventListener("input", (event) => {
    const target = event.target;
    const pinId = target.dataset.pinName || target.dataset.pinColor;
    const pin = mapPins.find((item) => item.id === pinId);
    if (!pin) return;
    if (target.matches("[data-pin-name]") && target.value.trim()) pin.name = target.value.trim();
    else if (target.matches("[data-pin-color]") && /^#[0-9a-f]{6}$/i.test(target.value)) pin.color = target.value;
    mapEngine?.setPins(mapPins);
  });
  list?.addEventListener("change", (event) => {
    const target = event.target;
    if (target.matches("[data-pin-name]")) {
      const pin = mapPins.find((item) => item.id === target.dataset.pinName);
      if (!pin) return;
      const name = target.value.trim();
      if (!name) {
        showToast("El pin necessita un nom.", "warning");
        renderMapPinList();
        return;
      }
      pin.name = name;
      mapEngine?.setPins(mapPins);
      renderMapPinList();
    }
    if (target.matches("[data-pin-color]")) saveMapPins();
  });
  list?.addEventListener("click", (event) => {
    const placeButton = event.target.closest("[data-pin-place]");
    if (placeButton) {
      const pinId = placeButton.dataset.pinPlace;
      if (pendingMapPinId === pinId) {
        pendingMapPinId = null;
        mapEngine?.setPendingPin(null);
      } else {
        pendingMapPinId = pinId;
        selectedMapPinId = pinId;
        mapEngine?.setPendingPin(pinId);
        setMapPinPanelOpen(true);
      }
      renderMapPinList();
      return;
    }
    const deleteButton = event.target.closest("[data-pin-delete]");
    if (deleteButton) {
      const pinId = deleteButton.dataset.pinDelete;
      mapPins = mapPins.filter((pin) => pin.id !== pinId);
      if (pendingMapPinId === pinId) {
        pendingMapPinId = null;
        mapEngine?.setPendingPin(null);
      }
      if (selectedMapPinId === pinId) selectedMapPinId = null;
      mapEngine?.setPins(mapPins);
      saveMapPins();
      renderMapPinList();
    }
  });
  list?.addEventListener("dragstart", (event) => {
    const handle = event.target.closest("[data-pin-drag]");
    if (!handle || !event.dataTransfer) return;
    event.dataTransfer.setData("application/x-beatlas-pin", handle.dataset.pinDrag);
    event.dataTransfer.effectAllowed = "move";
  });
}

function updateLayerHud(layerNum) {
  const meta = LAYER_META[layerNum];
  const nameEl = document.getElementById("hud-layer-name");
  const descEl = document.getElementById("hud-layer-desc");
  if (nameEl && meta) nameEl.textContent = meta.name;
  if (descEl && meta) descEl.textContent = meta.desc;

  document.querySelectorAll(".layer-pill").forEach((pill) => {
    pill.classList.toggle("active", Number(pill.dataset.layer) === layerNum);
  });
}

function renderMapSelectionCard(hit) {
  const card = document.getElementById("map-selection-card");
  if (!card) return;
  if (!hit) {
    card.classList.add("hidden");
    return;
  }

  const { type, data } = hit;
  const bs = state.bootstrap;

  if (type === "genre" || type === "subgenre") {
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
        <div>
          <span style="font-size:10.5px; text-transform:uppercase; color:${data.color_hex}; font-weight:700;">
            ${type === "genre" ? "Gènere" : "Subgènere"}
          </span>
          <h3 style="font-size:16px; margin-top:2px;">${escapeHtml(data.name)}</h3>
        </div>
        <button class="icon-btn" id="sel-close">✕</button>
      </div>
      <p style="font-size:12px; color:var(--ui-text-muted); margin:6px 0 10px;">
        ${escapeHtml(data.description || "Zona cromàtica generada pels pesos d'etiquetes de la comunitat.")}
      </p>
      <button class="btn-primary" id="sel-zoom-in">Explorar aquesta regió →</button>
    `;
    card.classList.remove("hidden");
    card.querySelector("#sel-close")?.addEventListener("click", () => {
      state.selectedNode = null;
      card.classList.add("hidden");
    });
    card.querySelector("#sel-zoom-in")?.addEventListener("click", () => {
      mapEngine.focusOn(data.center_x, data.center_y, type === "genre" ? 1.05 : 1.95);
    });
    return;
  }

  if (type === "artist") {
    const tracks = bs.tracks.filter((t) => t.artist_mbid === data.mbid);
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start;">
        <div>
          <span style="font-size:10.5px; color:${genreColor(data.primary_genre_id)}; font-weight:700;">Artista</span>
          <h3 style="font-size:16px;">${escapeHtml(data.name)}</h3>
          <div style="font-size:11px; color:var(--ui-text-muted);">${escapeHtml(data.origin_country)} · ${data.formed_year} · ${escapeHtml(genreName(data.primary_subgenre_id))}</div>
        </div>
        <button class="icon-btn" id="sel-close">✕</button>
      </div>
      <p style="font-size:11.5px; color:var(--ui-text-muted); margin:8px 0;">${escapeHtml(data.bio)}</p>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <button class="btn-primary" id="sel-open-detail">Detalls i Reviews</button>
        <button class="btn-secondary" id="sel-zoom-tracks">Veure ${tracks.length} cançons</button>
      </div>
    `;
    card.classList.remove("hidden");
    card.querySelector("#sel-close")?.addEventListener("click", () => {
      state.selectedNode = null;
      card.classList.add("hidden");
    });
    card.querySelector("#sel-open-detail")?.addEventListener("click", () => {
      openNodeDetailModal("artist", data.mbid, appHandlers);
    });
    card.querySelector("#sel-zoom-tracks")?.addEventListener("click", () => {
      mapEngine.focusOn(data.coord_x, data.coord_y, 2.9);
    });
    return;
  }

  if (type === "track") {
    const isFeatured = bs.me.featured_tracks.includes(data.mbid);
    const isWatchlisted = bs.me.watchlist_tracks.includes(data.mbid);
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start;">
        <div>
          <span style="font-size:10.5px; color:${genreColor(data.primary_genre_id)}; font-weight:700;">Cançó · ${data.year || "Any desconegut"}</span>
          <h3 style="font-size:15.5px;">${escapeHtml(data.title)}</h3>
          <div style="font-size:11.5px; color:var(--ui-accent);">${escapeHtml(data.artist_name)} · ${escapeHtml(data.album)}</div>
        </div>
        <button class="icon-btn" id="sel-close">✕</button>
      </div>
      <div style="font-size:11px; color:var(--ui-text-muted); margin:6px 0 9px;">
        🎛️ Prod: ${escapeHtml(data.credits_json?.producer || "—")} · ${data.bpm} BPM<br/>
        Les línies vermelles connecten cançons del mateix artista.
      </div>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <button class="btn-primary" id="sel-open-detail">Fitxa & Review</button>
        <button class="btn-secondary" id="sel-feat">${isFeatured ? "★ Al 3×3" : "☆ Destacar"}</button>
        <button class="btn-secondary" id="sel-watch">${isWatchlisted ? "✓ A Per escoltar" : "+ Per escoltar"}</button>
        <button class="btn-secondary" id="sel-share">💬 Xat</button>
      </div>
    `;
    card.classList.remove("hidden");
    card.querySelector("#sel-close")?.addEventListener("click", () => {
      state.selectedNode = null;
      card.classList.add("hidden");
    });
    card.querySelector("#sel-open-detail")?.addEventListener("click", () => {
      openNodeDetailModal("track", data.mbid, appHandlers);
    });
    card.querySelector("#sel-feat")?.addEventListener("click", async () => {
      const res = await postJson("/api/profile/toggle-featured", { track_mbid: data.mbid });
      showToast(res.added ? "Afegida al teu 3×3!" : "Eliminada del 3×3.");
      renderMapSelectionCard(hit);
    });
    card.querySelector("#sel-watch")?.addEventListener("click", async () => {
      const res = await postJson("/api/profile/toggle-watchlist", { track_mbid: data.mbid });
      showToast(res.added ? "Afegida a Per escoltar." : "Retirada de Per escoltar.");
      renderMapSelectionCard(hit);
    });
    card.querySelector("#sel-share")?.addEventListener("click", () => {
      appHandlers.shareTrackInChat(data.mbid);
    });
    return;
  }

  if (type === "profile") {
    const isMe = data.id === bs.me.id;
    const isFol = bs.follows.some((f) => f.follower_id === bs.me.id && f.following_id === data.id);
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start;">
        <div style="display:flex; align-items:center; gap:9px;">
          ${renderProfileAvatar(data, 42)}
          <div>
            <h3 style="font-size:14.5px;">@${escapeHtml(data.username)} ${isMe ? "(Tu)" : ""}</h3>
            <div style="font-size:11px; color:var(--ui-accent);">${escapeHtml(data.avatar_config?.badge || "")}</div>
          </div>
        </div>
        <button class="icon-btn" id="sel-close">✕</button>
      </div>
      <p style="font-size:11.5px; color:var(--ui-text-muted); margin:8px 0;">${escapeHtml(data.bio || "")}</p>
      <div style="display:flex; gap:6px;">
        ${
          isMe
            ? `<button class="btn-primary" id="sel-go-prof">Anar al meu Perfil</button>`
              : `<button class="btn-primary" id="sel-view-profile">Veure perfil</button>
                 ${isFol ? `<button class="btn-secondary" id="sel-chat-peer">Obrir Xat</button>` : ""}
               <button class="btn-secondary" id="sel-follow-peer">${isFol ? "Seguint" : "Seguir"}</button>`
        }
      </div>
    `;
    card.classList.remove("hidden");
    card.querySelector("#sel-close")?.addEventListener("click", () => {
      state.selectedNode = null;
      card.classList.add("hidden");
    });
    card.querySelector("#sel-go-prof")?.addEventListener("click", () => appHandlers.openProfile(data.id));
    card.querySelector("#sel-view-profile")?.addEventListener("click", () => appHandlers.openProfile(data.id));
    card.querySelector("#sel-chat-peer")?.addEventListener("click", () => appHandlers.openChatWith(data.id));
    card.querySelector("#sel-follow-peer")?.addEventListener("click", async () => {
      await postJson("/api/follows/toggle", { target_user_id: data.id });
      renderMapSelectionCard(hit);
    });
  }
}

const appHandlers = {
  switchView,
  openAvatarModal: openAvatarCustomizerModal,
  openTrackModal: (mbid) => openNodeDetailModal("track", mbid, appHandlers),
  openArtistModal: (mbid) => openNodeDetailModal("artist", mbid, appHandlers),
  openProfile: (profileId) => {
    const me = state.bootstrap?.me;
    if (!me) return;
    if (profileId !== me.id && !state.bootstrap.profiles.some((profile) => profile.id === profileId)) {
      showToast("No s'ha trobat aquest perfil.", "warning");
      return;
    }
    setViewedProfile(profileId === me.id ? null : profileId);
    document.getElementById("drawer-overlay")?.classList.add("hidden");
    switchView("profile");
  },
  jumpToTrack: (mbid) => {
    const tr = state.bootstrap?.tracks.find((t) => t.mbid === mbid);
    if (!tr) return;
    switchView("map");
    state.selectedNode = { type: "track", data: tr };
    mapEngine.focusOn(tr.coord_x, tr.coord_y, 3.15);
    renderMapSelectionCard(state.selectedNode);
  },
  jumpToCoords: (x, y, scale = 2.0) => {
    switchView("map");
    mapEngine.focusOn(x, y, scale);
  },
  jumpToMyAvatar: () => {
    const me = state.bootstrap?.me;
    if (!me) return;
    switchView("map");
    mapEngine.focusOn(me.pos_x, me.pos_y, 2.0);
  },
  openChatWith: (peerId) => {
    state.drawerTab = "chat";
    state.activeChatPeerId = peerId;
    syncDrawerTabs();
    document.getElementById("drawer-overlay")?.classList.add("hidden");
    switchView("chats");
  },
  shareTrackInChat: (trackMbid) => {
    state.drawerTab = "chat";
    state.pendingShareTrack = trackMbid;
    syncDrawerTabs();
    document.getElementById("drawer-overlay")?.classList.add("hidden");
    switchView("chats");
  },
};

function setupSearch() {
  const input = document.getElementById("map-search-input");
  const resultsEl = document.getElementById("map-search-results");
  if (!input || !resultsEl) return;
  const normalize = (value) => String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase();

  input.addEventListener("input", () => {
    const rawQuery = input.value.trim();
    const q = normalize(rawQuery);
    if (!q || !state.bootstrap) {
      resultsEl.classList.add("hidden");
      return;
    }

    const matchingGenres = state.bootstrap.genres.filter((genre) => normalize(genre.name).includes(q));
    const matchingGenreIds = new Set(matchingGenres.map((genre) => genre.id));
    const profileQuery = q.startsWith("@") ? q.slice(1) : q;
    const profileMatches = state.bootstrap.profiles
      .filter((profile) => {
        const isMe = profile.id === state.bootstrap.me.id;
        const isVisible = isMe
          ? state.bootstrap.me.privacy_settings?.show_my_avatar !== false
          : state.bootstrap.me.privacy_settings?.see_other_avatars !== false && profile.visible_on_map;
        return isVisible &&
          (normalize(profile.username).includes(profileQuery) || normalize(profile.display_name).includes(profileQuery));
      })
      .slice(0, 4)
      .map((profile) => ({
        kind: "Perfil",
        label: `@${profile.username}`,
        sub: profile.display_name || profile.bio || "Perfil de la comunitat",
        x: profile.pos_x,
        y: profile.pos_y,
        scale: 2.1,
        type: "profile",
        data: profile,
      }));
    const genreMatches = matchingGenres.slice(0, 3).map((genre) => ({
        kind: genre.layer === 1 ? "Gènere" : "Subgènere",
        label: genre.name,
        sub: genre.layer === 1 ? "Gènere musical" : "Subgènere musical",
        x: genre.center_x,
        y: genre.center_y,
        scale: genre.layer === 1 ? 0.55 : 1.05,
        type: genre.layer === 1 ? "genre" : "subgenre",
        data: genre,
      }));
    const artistMatches = state.bootstrap.artists
      .filter((artist) => normalize(artist.name).includes(q) ||
        matchingGenreIds.has(artist.primary_genre_id) || matchingGenreIds.has(artist.primary_subgenre_id))
      .slice(0, 4)
      .map((artist) => ({
        kind: "Artista",
        label: artist.name,
        sub: genreName(artist.primary_subgenre_id),
        x: artist.coord_x,
        y: artist.coord_y,
        scale: 1.9,
        type: "artist",
        data: artist,
      }));
    const trackMatches = state.bootstrap.tracks
      .filter((track) => normalize(track.title).includes(q) || normalize(track.album).includes(q) ||
        matchingGenreIds.has(track.primary_genre_id) || matchingGenreIds.has(track.primary_subgenre_id))
      .slice(0, 6)
      .map((track) => ({
        kind: "Cançó",
        label: track.title,
        sub: `${track.artist_name} · ${genreName(track.primary_subgenre_id)}`,
        x: track.coord_x,
        y: track.coord_y,
        scale: 3.1,
        type: "track",
        data: track,
      }));
    const matches = [...profileMatches, ...genreMatches, ...artistMatches, ...trackMatches];

    if (!matches.length) {
      resultsEl.innerHTML = `<div class="search-result-item"><span>Cap resultat per "${escapeHtml(rawQuery)}"</span></div>`;
    } else {
      resultsEl.innerHTML = matches
        .slice(0, 10)
        .map(
          (m, idx) => `
          <div class="search-result-item" data-idx="${idx}">
            <div>
              <div style="font-weight:600;">${escapeHtml(m.label)}</div>
              <div style="font-size:10.5px; color:var(--ui-text-muted);">${escapeHtml(m.sub)}</div>
            </div>
            <span class="search-kind">${m.kind}</span>
          </div>
        `
        )
        .join("");

      resultsEl.querySelectorAll("[data-idx]").forEach((el) => {
        el.addEventListener("click", () => {
          const item = matches[Number(el.dataset.idx)];
          resultsEl.classList.add("hidden");
          input.value = "";
          state.selectedNode = { type: item.type, data: item.data };
          mapEngine.focusOn(item.x, item.y, item.scale);
          renderMapSelectionCard(state.selectedNode);
        });
      });
    }
    resultsEl.classList.remove("hidden");
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".map-search-wrap")) {
      resultsEl.classList.add("hidden");
    }
  });
}

async function initAuthenticatedApp(needsOnboarding = false) {
  const canvas = document.getElementById("map-canvas");
  mapPins = loadMapPins();
  mapEngine = new MusicMapEngine(canvas, {
    onLayerChange: updateLayerHud,
    onSelect: (hit) => {
      const current = state.selectedNode;
      const isSameSelection = hit &&
        (hit.type === "artist" || hit.type === "track") &&
        current?.type === hit.type &&
        current.data.mbid === hit.data.mbid;
      const next = isSameSelection ? null : hit;
      state.selectedNode = next;
      renderMapSelectionCard(next);
    },
    onPinPlace: placeMapPin,
    onPinMoveEnd: saveMapPins,
    onPinSelect: (pinId) => {
      selectedMapPinId = pinId;
      setMapPinPanelOpen(true);
    },
  });
  mapEngine.setPins(mapPins);
  setupMapPins();
  renderMapPinList();

  // Navegació inferior
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.id === "nav-profile") setViewedProfile(null);
      if (btn.dataset.view === "chats" && window.matchMedia("(max-width: 800px)").matches) {
        state.activeChatPeerId = null;
      }
      switchView(btn.dataset.view);
    });
  });
  document.getElementById("brand-home-btn")?.addEventListener("click", () => switchView("map"));

  // Pills de capes al header
  document.querySelectorAll(".layer-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      mapEngine.zoomToLayer(Number(pill.dataset.layer));
    });
  });

  // Gestos tàctils i roda del ratolí controlen el zoom; aquest botó només restableix la vista.
  document.getElementById("zoom-reset-btn")?.addEventListener("click", () => mapEngine.resetView());
  document.getElementById("center-my-avatar-btn")?.addEventListener("click", () => appHandlers.jumpToMyAvatar());

  document.getElementById("toggle-web-mode")?.addEventListener("click", () => {
    state.webMode = state.webMode === "all" ? "selected" : "all";
    document.getElementById("web-mode-label").textContent =
      state.webMode === "all" ? "Teranyina: Tota" : "Teranyina: Seleccionat";
    document.getElementById("toggle-web-mode")?.classList.toggle("active", state.webMode === "selected");
  });

  document.getElementById("toggle-avatars-chip")?.addEventListener("click", async () => {
    const me = state.bootstrap?.me;
    if (!me) return;
    const nextSee = !me.privacy_settings.see_other_avatars;
    await postJson("/api/profile/update", {
      privacy_settings: { ...me.privacy_settings, see_other_avatars: nextSee },
    });
    showToast(nextSee ? "Mostrant avatars comunitaris al mapa" : "Avatars d'altres usuaris ocultats");
  });

  // Menú Hamburguesa (Drawer)
  document.getElementById("hamburger-btn")?.addEventListener("click", () => {
    document.getElementById("drawer-overlay")?.classList.remove("hidden");
    renderDrawerContent(appHandlers);
  });
  document.getElementById("close-drawer-btn")?.addEventListener("click", () => {
    document.getElementById("drawer-overlay")?.classList.add("hidden");
    if (state.activeView === "chats") renderDrawerContent(appHandlers, "chat-page-content");
    else stopChatPolling();
  });
  document.getElementById("drawer-overlay")?.addEventListener("click", (e) => {
    if (e.target.id === "drawer-overlay") {
      e.target.classList.add("hidden");
      if (state.activeView === "chats") renderDrawerContent(appHandlers, "chat-page-content");
      else stopChatPolling();
    }
  });
  document.querySelectorAll(".drawer-tab").forEach((t) => {
    t.addEventListener("click", () => {
      state.drawerTab = t.dataset.dtab;
      syncDrawerTabs();
      renderDrawerContent(appHandlers);
    });
  });

  // Tancar modal en clicar fora
  document.getElementById("modal-overlay")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-overlay") closeModal();
  });

  subscribe((st) => {
    const profileAvatar = document.getElementById("nav-profile-avatar");
    if (profileAvatar && st.bootstrap?.me) {
      profileAvatar.innerHTML = renderProfileAvatar(st.bootstrap.me, 26);
    }
    const chip = document.getElementById("toggle-avatars-chip");
    if (chip && st.bootstrap?.me) {
      const seeOthers = st.bootstrap.me.privacy_settings?.see_other_avatars ?? true;
      chip.classList.toggle("active", seeOthers);
      chip.innerHTML = `<span>Avatars: ${seeOthers ? "ON" : "OFF"}</span>`;
    }
    if (st.activeView === "profile") renderProfileView(appHandlers);
    if (st.activeView === "chats") renderDrawerContent(appHandlers, "chat-page-content");
    if (st.activeView === "forum") renderForumView();
    if (st.activeView === "discover") renderDiscoverView(appHandlers);
  });

  setupSearch();
  await loadBootstrap();
  updateLayerHud(1);
  if (needsOnboarding) showOnboarding();
}

initializeAuthView(initAuthenticatedApp).catch((err) => {
  console.error(err);
  showToast("Error iniciant BEATLAS: " + err.message, "warning");
});
