export async function initializeAuthView(onAuthenticated) {
  const screen = document.getElementById("auth-screen");
  const appShell = document.getElementById("app-shell");
  const message = document.getElementById("auth-message");
  const loginForm = document.getElementById("login-form");
  const registerForm = document.getElementById("register-form");
  const loginTab = document.getElementById("auth-show-login");
  const registerTab = document.getElementById("auth-show-register");
  let started = false;

  const showError = (text) => {
    message.textContent = text;
    message.classList.add("error");
  };

  const showForm = (formName) => {
    const showLogin = formName === "login";
    loginForm.classList.toggle("hidden", !showLogin);
    registerForm.classList.toggle("hidden", showLogin);
    loginTab.classList.toggle("active", showLogin);
    registerTab.classList.toggle("active", !showLogin);
    loginTab.setAttribute("aria-selected", String(showLogin));
    registerTab.setAttribute("aria-selected", String(!showLogin));
    message.textContent = "";
    message.classList.remove("error");
  };

  const enterApp = async (needsOnboarding = false) => {
    if (started) return;
    started = true;
    screen.classList.add("hidden");
    appShell.classList.remove("hidden");
    try {
      await onAuthenticated(needsOnboarding);
    } catch (error) {
      appShell.classList.add("hidden");
      screen.classList.remove("hidden");
      started = false;
      showError(error.message || "No s'han pogut carregar les dades del compte.");
      throw error;
    }
  };

  loginTab.addEventListener("click", () => showForm("login"));
  registerTab.addEventListener("click", () => showForm("register"));

  const submitAuth = (form, endpoint, getCredentials) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submitButton = form.querySelector('button[type="submit"]');
      const originalLabel = submitButton.textContent;
      message.textContent = "";
      message.classList.remove("error");
      submitButton.disabled = true;
      submitButton.textContent = "Un moment...";
      try {
        const credentials = getCredentials();
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(credentials),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "No s'ha pogut autenticar el compte.");
        await enterApp(Boolean(result.needs_onboarding));
      } catch (error) {
        showError(error.message || "No s'ha pogut contactar amb el servidor.");
      } finally {
        submitButton.disabled = false;
        submitButton.textContent = originalLabel;
      }
    });
  };

  submitAuth(loginForm, "/api/auth/login", () => ({
    username: loginForm.elements.username.value.trim(),
    password: loginForm.elements.password.value,
  }));
  submitAuth(registerForm, "/api/auth/register", () => {
    const password = registerForm.elements.password.value;
    if (password !== registerForm.elements["password-confirm"].value) {
      throw new Error("Les contrasenyes no coincideixen.");
    }
    return {
      username: registerForm.elements.username.value.trim(),
      password,
    };
  });

  try {
    const response = await fetch("/api/auth/session");
    if (!response.ok) throw new Error("No s'ha pogut comprovar la sessió.");
    const session = await response.json();
    if (session.authenticated) await enterApp(Boolean(session.needs_onboarding));
  } catch (error) {
    showError(error.message || "No s'ha pogut contactar amb el servidor.");
  }
}
