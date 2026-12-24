"use strict";

const form = $("form");

function showState(hasPassword) {
  $("state").textContent = hasPassword
    ? "الموقع محمي. عند تغيير الحساب تُسجَّل كل الأجهزة الأخرى خارجاً."
    : "لا يوجد حساب بعد. أنشئ اسم مستخدم وكلمة سر قبل وضع الموقع على الإنترنت.";
  $("current-row").hidden = !hasPassword;
  form.elements.password.required = hasPassword;
  $("logout").hidden = !hasPassword;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const { username, password, new_password, repeat } = form.elements;
  if (new_password.value !== repeat.value) {
    showFieldError(form, $("error"), "كلمتا السر غير متطابقتين.", "repeat");
    return;
  }
  try {
    await api("POST", "/api/password", {
      username: username.value,
      password: password.value,
      new_password: new_password.value,
    });
    for (const input of [password, new_password, repeat]) input.value = "";
    showFieldError(form, $("error"), "");
    showState(true);
    toast("تم حفظ الحساب");
  } catch (error) {
    showFieldError(form, $("error"), error.message, error.field);
  }
});

$("logout").addEventListener("click", async () => {
  try {
    await api("POST", "/api/logout");
    location.replace("/login");
  } catch (error) {
    $("error").textContent = error.message;
  }
});

let installPrompt;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  $("install").hidden = false;
});
$("install").addEventListener("click", () => {
  installPrompt.prompt();
  $("install").hidden = true;
});

api("GET", "/api/account").then(
  (account) => {
    form.elements.username.value = account.username;
    showState(account.has_password);
  },
  (error) => { $("error").textContent = error.message; }
);
