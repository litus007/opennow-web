/*
 * Waiting page behaviour. It lives in its own file because the app's
 * Content-Security-Policy forbids inline scripts.
 */
(function () {
  var status = document.getElementById("status");
  var retry = document.getElementById("retry");
  var attempts = 0;

  retry.addEventListener("click", function () {
    status.textContent = "Tornant a carregar…";
    window.location.reload();
  });

  function check() {
    attempts += 1;
    fetch("/api/health", { cache: "no-store" })
      .then(function (response) {
        if (response.ok) {
          status.textContent = "Ja hi és. Carregant Litsnow…";
          window.location.reload();
          return true;
        }
        return false;
      })
      .catch(function () {
        return false;
      })
      .then(function (reloaded) {
        if (reloaded) return;
        if (attempts >= 20) {
          status.textContent = "Està trigant més del normal. Pots tornar-ho a provar manualment.";
        }
        window.setTimeout(check, 3000);
      });
  }

  window.setTimeout(check, 1500);
})();
