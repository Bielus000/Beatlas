// Vista de Configuracions (Compte, Personalització de la UI i Privacitat d'Avatars)
import { applyTheme, escapeHtml, postJson, showToast, state } from "./api.js";

const THEME_PRESETS = [
  { name: "Vinil Crema (Wireframe)", accent: "#FAF2D8", surface: "#2A2A2A", bg: "#121212" },
  { name: "Neó Cian Club", accent: "#6EE7F9", surface: "#1E262E", bg: "#0C1015" },
  { name: "Ambre Analògic", accent: "#FFB74D", surface: "#2B241D", bg: "#14100C" },
  { name: "Shoegaze Rosa", accent: "#F48FB1", surface: "#291E25", bg: "#130D11" },
  { name: "Bosc Minimal", accent: "#A5D6A7", surface: "#1E2820", bg: "#0E130F" },
];

async function prepareProfileImage(file, kind) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Fes servir una imatge JPEG, PNG o WebP.");
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error("La imatge original no pot superar els 15 MB.");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("No s'ha pogut obrir aquesta imatge."));
      img.src = objectUrl;
    });
    const maxSide = kind === "avatar" ? 512 : 1600;
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No s'ha pogut preparar la imatge.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!blob) throw new Error("No s'ha pogut comprimir la imatge.");
    if (blob.size > 4 * 1024 * 1024) {
      throw new Error("La imatge comprimida supera els 4 MB.");
    }

    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("No s'han pogut llegir les dades de la imatge."));
      reader.readAsDataURL(blob);
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function saveProfileImage(file, kind) {
  const imageData = await prepareProfileImage(file, kind);
  return postJson("/api/profile/image", { kind, image_data: imageData });
}

export function renderSettingsView(containerId = "view-settings") {
  const container = document.getElementById(containerId);
  const data = state.bootstrap;
  if (!container || !data) return;

  const me = data.me;
  const theme = me.ui_theme || { accent: "#FAF2D8", surface: "#2A2A2A", bg: "#121212" };
  const priv = me.privacy_settings || { show_my_avatar: true, see_other_avatars: true };

  container.innerHTML = `
    <div class="settings-container">
      <div class="settings-card">
        <h3>Ajustaments del Compte</h3>
        <div class="form-grid">
          <div class="field">
            <label for="set-username">Nom d'usuari (@)</label>
            <input id="set-username" type="text" value="${escapeHtml(me.username)}" minlength="3" maxlength="24" pattern="[A-Za-z0-9_]+" />
          </div>
          <div class="field">
            <label for="set-display">Nom visible</label>
            <input id="set-display" type="text" value="${escapeHtml(me.display_name || "")}" />
          </div>
          <div class="field">
            <label for="set-email">Correu electrònic</label>
            <input id="set-email" type="email" value="${escapeHtml(me.email || "")}" />
          </div>
          <div class="field">
            <label for="set-location">Ubicació</label>
            <input id="set-location" type="text" value="${escapeHtml(me.location || "")}" />
          </div>
          <div class="field">
            <label for="set-pronouns">Pronoms</label>
            <input id="set-pronouns" type="text" value="${escapeHtml(me.pronouns || "")}" placeholder="ex. ell/he, ella/she, elli/they" />
          </div>
        </div>
        <div class="field">
          <label for="set-bio">Biografia</label>
          <textarea id="set-bio" rows="2">${escapeHtml(me.bio || "")}</textarea>
        </div>
      </div>

      <div class="settings-card">
        <h3>Aparença del perfil</h3>
        <p class="profile-media-help">Afegeix una foto i una portada. Les imatges es redimensionen i es desen al servidor BEATLAS.</p>
        <div class="profile-media-grid">
          ${[
            { kind: "avatar", label: "Foto de perfil", url: me.avatar_image_url },
            { kind: "cover", label: "Fons del perfil", url: me.cover_image_url },
          ].map(({ kind, label, url }) => `
            <section class="profile-media-option">
              <div class="profile-image-preview profile-image-preview-${kind}">
                ${url
                  ? `<img data-profile-preview="${kind}" src="${escapeHtml(url)}" alt="${label} actual" />`
                  : `<span data-profile-preview-placeholder="${kind}">${kind === "avatar" ? "♫" : "Imatge de portada"}</span><img data-profile-preview="${kind}" class="hidden" alt="Previsualització de ${label.toLowerCase()}" />`}
              </div>
              <div class="field">
                <label for="profile-image-${kind}">${label}</label>
                <input id="profile-image-${kind}" type="file" accept="image/jpeg,image/png,image/webp" />
              </div>
              <div class="profile-media-actions">
                <button class="btn-primary" type="button" data-save-profile-image="${kind}" disabled>Desa la imatge</button>
                <button class="btn-secondary" type="button" data-remove-profile-image="${kind}" ${url ? "" : "disabled"}>Elimina</button>
              </div>
            </section>
          `).join("")}
        </div>
        <small class="profile-media-help">Formats acceptats: JPEG, PNG i WebP. Màxim 15 MB per a la imatge original.</small>
      </div>

      <div class="settings-card">
        <h3>Personalització de la Interfície (Colors UI)</h3>
        <div class="theme-presets">
          ${THEME_PRESETS.map(
            (p) => `
            <button type="button" class="theme-preset-btn ${p.accent.toLowerCase() === theme.accent.toLowerCase() ? "active" : ""}"
              data-accent="${p.accent}" data-surface="${p.surface}" data-bg="${p.bg}">
              <span class="swatch" style="background:${p.accent}"></span>
              <span>${p.name}</span>
            </button>
          `
          ).join("")}
        </div>
        <div class="form-grid" style="grid-template-columns: repeat(3, 1fr);">
          <div class="field">
            <label for="set-accent">Color d'accent</label>
            <input id="set-accent" type="color" value="${escapeHtml(theme.accent)}" style="height:38px; padding:2px;" />
          </div>
          <div class="field">
            <label for="set-surface">Capçalera / Barres</label>
            <input id="set-surface" type="color" value="${escapeHtml(theme.surface)}" style="height:38px; padding:2px;" />
          </div>
          <div class="field">
            <label for="set-bg">Fons principal</label>
            <input id="set-bg" type="color" value="${escapeHtml(theme.bg)}" style="height:38px; padding:2px;" />
          </div>
        </div>
      </div>

      <div class="settings-card">
        <h3>Privacitat d'Avatars al Mapa</h3>
        <label class="switch-row">
          <div>
            <span>Mostrar el meu avatar als altres usuaris</span>
            <small>Permet que altres investigadors vegin on t'ubiques dins del mapa musical</small>
          </div>
          <input id="set-show-mine" type="checkbox" ${priv.show_my_avatar ? "checked" : ""} />
        </label>
        <label class="switch-row">
          <div>
            <span>Veure els avatars d'altres usuaris</span>
            <small>Amaga o mostra la capa social d'avatars sobre el mapa generatiu</small>
          </div>
          <input id="set-see-others" type="checkbox" ${priv.see_other_avatars ? "checked" : ""} />
        </label>
      </div>

      <div style="display:flex; justify-content:space-between; gap:10px;">
        <button id="logout-btn" class="btn-secondary">Tancar sessió</button>
        <button id="save-settings-btn" class="btn-primary">Desar configuració</button>
      </div>
    </div>
  `;

  const accentEl = container.querySelector("#set-accent");
  const surfaceEl = container.querySelector("#set-surface");
  const bgEl = container.querySelector("#set-bg");

  const previewColors = () => {
    applyTheme({ accent: accentEl.value, surface: surfaceEl.value, bg: bgEl.value });
  };
  [accentEl, surfaceEl, bgEl].forEach((inp) => inp.addEventListener("input", previewColors));

  const previewObjectUrls = new Map();
  container.querySelectorAll("[id^='profile-image-']").forEach((input) => {
    const kind = input.id.endsWith("avatar") ? "avatar" : "cover";
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      const saveButton = container.querySelector(`[data-save-profile-image="${kind}"]`);
      const preview = container.querySelector(`[data-profile-preview="${kind}"]`);
      const placeholder = container.querySelector(`[data-profile-preview-placeholder="${kind}"]`);
      if (!file || !saveButton || !preview) return;
      const previousUrl = previewObjectUrls.get(kind);
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      const previewUrl = URL.createObjectURL(file);
      previewObjectUrls.set(kind, previewUrl);
      preview.src = previewUrl;
      preview.classList.remove("hidden");
      placeholder?.classList.add("hidden");
      saveButton.disabled = false;
    });
  });

  container.querySelectorAll("[data-save-profile-image]").forEach((button) => {
    button.addEventListener("click", async () => {
      const kind = button.dataset.saveProfileImage;
      const file = container.querySelector(`#profile-image-${kind}`)?.files?.[0];
      if (!file) return;
      button.disabled = true;
      button.textContent = "Desant…";
      try {
        await saveProfileImage(file, kind);
        const previewUrl = previewObjectUrls.get(kind);
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewObjectUrls.delete(kind);
        showToast(kind === "avatar" ? "Foto de perfil actualitzada." : "Fons del perfil actualitzat.", "success");
      } catch (error) {
        button.disabled = false;
        button.textContent = "Desa la imatge";
        showToast(error.message, "warning");
      }
    });
  });

  container.querySelectorAll("[data-remove-profile-image]").forEach((button) => {
    button.addEventListener("click", async () => {
      const kind = button.dataset.removeProfileImage;
      const label = kind === "avatar" ? "la foto de perfil" : "el fons del perfil";
      if (!window.confirm(`Vols eliminar ${label}?`)) return;
      button.disabled = true;
      try {
        await postJson("/api/profile/image", { kind, remove: true });
        showToast(kind === "avatar" ? "Foto de perfil eliminada." : "Fons del perfil eliminat.", "success");
      } catch (error) {
        button.disabled = false;
        showToast(error.message, "warning");
      }
    });
  });

  container.querySelectorAll(".theme-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      accentEl.value = btn.dataset.accent;
      surfaceEl.value = btn.dataset.surface;
      bgEl.value = btn.dataset.bg;
      previewColors();
      container.querySelectorAll(".theme-preset-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    });
  });

  container.querySelector("#logout-btn")?.addEventListener("click", async () => {
    try {
      await postJson("/api/auth/logout", {});
      window.location.reload();
    } catch (err) {
      showToast(err.message, "warning");
    }
  });

  container.querySelector("#save-settings-btn")?.addEventListener("click", async () => {
    try {
      await postJson("/api/profile/update", {
        username: container.querySelector("#set-username").value,
        display_name: container.querySelector("#set-display").value,
        email: container.querySelector("#set-email").value,
        location: container.querySelector("#set-location").value,
        pronouns: container.querySelector("#set-pronouns").value,
        bio: container.querySelector("#set-bio").value,
        ui_theme: {
          accent: accentEl.value,
          surface: surfaceEl.value,
          bg: bgEl.value,
        },
        privacy_settings: {
          show_my_avatar: container.querySelector("#set-show-mine").checked,
          see_other_avatars: container.querySelector("#set-see-others").checked,
        },
      });
      showToast("Configuració i tema UI desats!", "success");
    } catch (err) {
      showToast(err.message, "warning");
    }
  });
}
