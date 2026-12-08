/*
 * Waiting page behaviour. It lives in its own file because the app's
 * Content-Security-Policy forbids inline scripts.
 */
(function () {
  var status = document.getElementById("status");
  var retry = document.getElementById("retry");
  var attempts = 0;
  var messages = [
    "S'està comprovant la connexió…",
    "El servidor s'ha adormit i s'està despertant…",
    "Això pot trigar fins a un minut…",
    "Encara hi som, gràcies per esperar…",
  ];
  var messageIndex = 0;
  var stopped = false;

  function setStatus(text) {
    status.classList.add("is-fading");
    window.setTimeout(function () {
      status.textContent = text;
      status.classList.remove("is-fading");
    }, 220);
  }

  var rotation = window.setInterval(function () {
    if (stopped || attempts >= 20) return;
    messageIndex = (messageIndex + 1) % messages.length;
    setStatus(messages[messageIndex]);
  }, 6000);

  retry.addEventListener("click", function () {
    stopped = true;
    window.clearInterval(rotation);
    status.textContent = "Tornant a carregar…";
    window.location.reload();
  });

  function check() {
    attempts += 1;
    fetch("/api/health", { cache: "no-store" })
      .then(function (response) {
        if (response.ok) {
          stopped = true;
          window.clearInterval(rotation);
          setStatus("Ja hi és. Carregant…");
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
