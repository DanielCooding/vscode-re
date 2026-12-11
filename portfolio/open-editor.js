/* mini-code: "acordar o Render antes de abrir" — cole no seu portfólio.
 *
 * Uso:
 *   <script src="open-editor.js"></script>
 *   <a href="https://seu-mini-code.vercel.app/?server=https://seu-backend.onrender.com"
 *      data-open-editor data-backend-url="https://seu-backend.onrender.com" target="_blank">
 *      Abrir o editor
 *   </a>
 *   <script>MiniCodeWake.init();</script>
 *
 * O clique abre uma aba em branco na hora (sem bloqueio de popup), faz polling
 * no /api/ping do backend até ele responder (o Render free acorda em ~1 min)
 * e só então navega a aba para o editor. Qualquer resposta HTTP conta como
 * "acordou" (200 sem token, 401 com token — o editor pede o token depois).
 */
(function () {
  "use strict";
  var POLL_MS = 3000;
  var TIMEOUT_MS = 90000;

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function wake(backendUrl, onTick) {
    var base = String(backendUrl || "").replace(/\/$/, "");
    var deadline = Date.now() + TIMEOUT_MS;
    var started = Date.now();
    while (Date.now() < deadline) {
      try {
        await fetch(base + "/api/ping", { cache: "no-store" });
        return true; // qualquer resposta HTTP = servico acordado
      } catch (e) { /* ainda dormindo ou frio */ }
      if (onTick) onTick(Math.round((Date.now() - started) / 1000));
      await sleep(POLL_MS);
    }
    return false;
  }

  function showOverlay() {
    var el = document.getElementById("minicode-wake-overlay");
    if (el) return el;
    el = document.createElement("div");
    el.id = "minicode-wake-overlay";
    el.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(10,10,12,.72);display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif";
    el.innerHTML =
      '<div style="background:#252526;color:#d4d4d4;border:1px solid #454545;border-radius:10px;padding:26px 30px;text-align:center;max-width:360px;width:92vw">' +
      '<div style="width:34px;height:34px;margin:0 auto;border-radius:50%;border:3px solid #454545;border-top-color:#0078d4;animation:minicode-spin .8s linear infinite"></div>' +
      '<style>@keyframes minicode-spin{to{transform:rotate(360deg)}}</style>' +
      '<h3 style="margin:14px 0 6px;font-size:16px">Iniciando o editor…</h3>' +
      '<p data-role="txt" style="color:#a6a6a6;line-height:1.55;margin:0">Acordando o servidor — pode levar ~1 min.</p></div>';
    document.body.appendChild(el);
    return el;
  }

  function serverParamFromUrl(url) {
    try { return new URL(url, location.href).searchParams.get("server") || ""; }
    catch (e) { return ""; }
  }

  function init(opts) {
    opts = opts || {};
    var selector = opts.selector || "[data-open-editor]";
    document.querySelectorAll(selector).forEach(function (link) {
      link.addEventListener("click", async function (ev) {
        var editorUrl = link.getAttribute("data-editor-url") || link.href;
        var backendUrl = link.getAttribute("data-backend-url") || serverParamFromUrl(editorUrl);
        if (!backendUrl) return; // sem backend configurado: navega normal
        ev.preventDefault();
        var win = null;
        if (link.target === "_blank") {
          win = window.open("about:blank", "_blank"); // abre ja, sem popup-block depois do await
        }
        var overlay = showOverlay();
        var txt = overlay.querySelector('[data-role="txt"]');
        await wake(backendUrl, function (secs) {
          if (txt) txt.textContent = "Acordando o servidor… " + secs + "s (plano free pode levar ~1 min).";
        });
        overlay.remove();
        if (win && !win.closed) win.location.href = editorUrl;
        else location.href = editorUrl;
      });
    });
  }

  window.MiniCodeWake = { init: init, wake: wake };
})();
