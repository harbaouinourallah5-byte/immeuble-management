"use strict";

$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    await api("POST", "/api/login", {
      username: form.elements.username.value,
      password: form.elements.password.value,
    });
    location.replace("/");
  } catch (error) {
    showFieldError(form, $("error"), error.message, error.field);
    button.disabled = false;
  }
});
