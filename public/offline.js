/*
 * Waiting page behaviour. It lives in its own file because the app's
 * Content-Security-Policy forbids inline scripts.
 */
(function () {
  var status = document.getElementById("status");
  var retry = document.getElementById("retry");
  var attempts = 0;
  var messages = [
    "Escalfant motors…",
    "Carregant els jocs…",
    "Col·locant cada píxel al seu lloc…",
    "Buscant el comandament perdut…",
    "Despertant la màquina d'arcade…",
    "Preparant el catàleg…",
    "Aquesta és la part avorrida, el joc ve de seguida…",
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
  }, 5500);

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
          setStatus("Ja hi som!");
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
          status.textContent = "Està trigant més del normal. Torna-ho a provar d'aquí a una estona.";
        }
        window.setTimeout(check, 3000);
      });
  }

  window.setTimeout(check, 1500);
})();
